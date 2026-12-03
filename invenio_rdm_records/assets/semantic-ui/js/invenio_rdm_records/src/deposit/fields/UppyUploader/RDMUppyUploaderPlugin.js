/*
 * SPDX-FileCopyrightText: 2020-2026 CERN.
 * SPDX-FileCopyrightText: 2025 CESNET.
 * SPDX-License-Identifier: MIT
 */

// NOTE: If WASM undesirable, we can use library like Crypto-JS
import { md5 } from "hash-wasm";
import { BasePlugin, EventManager } from "@uppy/core";
import {
  fetcher,
  filterFilesToEmitUploadStarted,
  filterFilesToUpload,
  TaskQueue,
} from "@uppy/core/utils";
import { humanReadableBytes } from "react-invenio-forms";

import { FileSizeError, InvalidPartNumberError, SignedUrlExpiredError } from "./error";

const defaultOptions = {
  limit: 3,
  retryDelays: [0, 1000, 3000, 5000],
  checkPartIntegrity: false,
};

const defaultLocale = {
  strings: {
    invalidPartNumber: "Invalid part number %{partNumber} for %{file}",
    signedUrlExpired: "The signed URL of part %{partNumber} of %{file} has expired",
    uploadStalled:
      "Upload has not made any progress for %{seconds} seconds. You may want to retry it.",
  },
};

/**
 * Uppy uploader for the InvenioRDM files API.
 *
 * The backend creates and completes multipart uploads itself, and hands out
 * pre-signed URLs for the parts. The plugin therefore drives the upload steps
 * (initialize, send the content, finalize) on its own instead of building on
 * `@uppy/aws-s3`, which talks to the S3 API directly.
 */
export class RDMUppyUploaderPlugin extends BasePlugin {
  #maxMultipartParts = 10_000;
  // Limits how many files are uploaded at the same time.
  #fileQueue;
  // Limits how many content requests are sent at the same time, across all files.
  #requestQueue;

  constructor(uppy, opts) {
    super(uppy, { ...defaultOptions, ...opts });
    this.type = "uploader";
    this.draftRecord = this.opts.draftRecord;
    this.id = this.opts.id || "RDMUppyUploaderPlugin";
    this.getChunkSize = this.opts.getChunkSize || this.getChunkSize;
    this.shouldUseMultipart = this.opts.shouldUseMultipart || this.shouldUseMultipart;
    this.isTransferSupported = this.opts.isTransferSupported;
    this.transferType = this.opts.transferType;
    this.#fileQueue = new TaskQueue({ concurrency: this.opts.limit });
    this.#requestQueue = new TaskQueue({ concurrency: this.opts.limit });

    this.defaultLocale = defaultLocale;
    this.i18nInit();
  }

  install() {
    // Resumable uploads are currently unsupported, as they require
    // a missing API implementation to list the uploaded parts.
    const { capabilities } = this.uppy.getState();
    this.uppy.setState({
      capabilities: {
        ...capabilities,
        resumableUploads: false,
      },
    });
    this.uppy.addUploader(this.#upload);
    this.uppy.on("upload-success", this.#removeFileOnSuccess);
    this.uppy.on("upload-progress", this.#onUploadProgress);
    this.uppy.on("file-removed", this.#onFileRemoved);
    this.uppy.addPreProcessor(this.#saveDraftBeforeUpload);
  }

  uninstall() {
    this.uppy.removeUploader(this.#upload);
    this.uppy.off("upload-success", this.#removeFileOnSuccess);
    this.uppy.off("upload-progress", this.#onUploadProgress);
    this.uppy.off("file-removed", this.#onFileRemoved);
    this.uppy.removePreProcessor(this.#saveDraftBeforeUpload);
  }

  #upload = async (fileIDs) => {
    if (fileIDs.length === 0) return;

    const files = filterFilesToUpload(this.uppy.getFilesByIds(fileIDs));
    this.uppy.emit("upload-start", filterFilesToEmitUploadStarted(files));

    await Promise.allSettled(
      files.map((file) => this.#fileQueue.add(() => this.#uploadFile(file.id)))
    );
  };

  async #uploadFile(fileID) {
    if (!this.uppy.getFile(fileID)) {
      // The file was removed while it was waiting for its turn.
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const events = new EventManager(this.uppy);
    let isCancelled = false;
    const cancel = () => {
      isCancelled = true;
      controller.abort();
    };
    events.onFileRemove(fileID, cancel);
    events.onCancelAll(fileID, cancel);

    try {
      const file = this.uppy.getFile(fileID);
      if (this.shouldUseMultipart(file)) {
        await this.#uploadMultipart(file, signal);
      } else {
        await this.#uploadSinglePart(file, signal);
      }
      signal.throwIfAborted();

      const location = await this.completeUpload(this.uppy.getFile(fileID));
      signal.throwIfAborted();

      this.uppy.emit("upload-success", this.uppy.getFile(fileID), {
        status: 200,
        body: { location },
        uploadURL: location,
      });
    } catch (error) {
      // Stop the requests of this file that are still queued or in progress.
      controller.abort();
      if (!isCancelled) {
        this.uppy.log(error);
        this.uppy.emit("upload-error", this.uppy.getFile(fileID), error);
      }
    } finally {
      events.remove();
    }
  }

  async #uploadSinglePart(file, signal) {
    const { url, method, headers } = await this.getUploadParameters(file);
    signal.throwIfAborted();

    const reportProgress = this.#createProgressReporter(file, 1);
    await this.#requestQueue.add(() => {
      signal.throwIfAborted();
      return this.uploadPartBytes({
        signature: { url, headers, method },
        body: file.data,
        onProgress: (event) => reportProgress(0, event?.loaded),
        onComplete: () => reportProgress(0, file.data.size),
        signal,
      });
    });
  }

  async #uploadMultipart(file, signal) {
    const { chunkSize, parts } = await this.createMultipartUpload(file);
    signal.throwIfAborted();

    const reportProgress = this.#createProgressReporter(file, parts);
    const uploadPart = (index) =>
      this.#requestQueue.add(() => {
        // The chunk is only sliced once its turn has come, to limit memory usage.
        const body = file.data.slice(index * chunkSize, (index + 1) * chunkSize);
        return this.#uploadPart(file, index + 1, {
          body,
          onProgress: (event) => reportProgress(index, event?.loaded),
          onComplete: () => reportProgress(index, body.size),
          signal,
        });
      });

    await Promise.all(Array.from({ length: parts }, (_, index) => uploadPart(index)));
  }

  async #uploadPart(file, partNumber, { body, onProgress, onComplete, signal }) {
    const retryDelays = this.opts.retryDelays.values();

    for (;;) {
      signal.throwIfAborted();

      let signature;
      try {
        signature = await this.signPart(this.uppy.getFile(file.id), {
          partNumber,
          signal,
        });
      } catch (error) {
        const retryDelay = retryDelays.next();
        if (!(error instanceof SignedUrlExpiredError) || retryDelay.done) {
          throw error;
        }
        // The signed URLs were refreshed, the part can be signed again.
        await new Promise((resolve) => setTimeout(resolve, retryDelay.value));
        continue;
      }

      return this.uploadPartBytes({ signature, body, onProgress, onComplete, signal });
    }
  }

  /**
   * Creates a function reporting the bytes uploaded so far for one part of a file,
   * which updates the overall upload progress of that file.
   */
  #createProgressReporter(file, parts) {
    const bytesUploaded = new Array(parts).fill(0);

    return (index, bytes) => {
      const currentFile = this.uppy.getFile(file.id);
      if (!currentFile || !Number.isFinite(bytes)) {
        return;
      }
      bytesUploaded[index] = bytes;
      this.uppy.emit("upload-progress", currentFile, {
        uploadStarted: currentFile.progress.uploadStarted ?? Date.now(),
        bytesUploaded: bytesUploaded.reduce((total, uploaded) => total + uploaded, 0),
        bytesTotal: file.size,
      });
    };
  }

  async uploadPartBytes({ signature, body, onProgress, onComplete, signal }) {
    const { headers = {} } = signature;

    if (this.opts.checkPartIntegrity) {
      headers["Content-MD5"] = await this.#getPartDigest(body);
    }

    const response = await this.opts.uploadPart({
      signature: { ...signature, headers },
      body,
      onProgress,
      onComplete,
      signal,
    });
    onProgress?.({
      loaded: body.size,
      lengthComputable: true,
    });
    onComplete?.(response.etag);
    return {
      ...response,
      ETag: response.etag,
    };
  }

  #onUploadProgress = (file, progress) => {
    const percentage =
      progress.bytesTotal > 0
        ? Math.floor((progress.bytesUploaded / progress.bytesTotal) * 100)
        : 0;
    this.opts.setUploadProgress(file, percentage);
  };

  #onFileRemoved = (file) => {
    if (file.progress?.uploadComplete) {
      return;
    }
    if (!file.meta?.links) {
      // The file was never initialized on the backend (e.g. it was added to the
      // Dashboard but the upload was never started), so there is nothing to abort.
      return;
    }
    file.links = file.meta.links;
    this.opts.abortUpload(file);
  };

  #removeFileOnSuccess = (file) => {
    // Remove successful uploads from Uppy state so they disappear from the Dashboard.
    // Failed uploads remain available for retry/removal.
    this.uppy.removeFile(file.id);
  };

  #saveDraftBeforeUpload = async (fileIDs) => {
    this.draftRecord = await this.opts.saveAndFetchDraft(this.draftRecord);
  };

  /**
   * Re-fetches the links of a file from the backend, which re-generates its signed part URLs.
   */
  async #fetchFileLinks(file, signal) {
    const response = await fetcher(file.meta.links.self, {
      signal,
      shouldRetry: this.opts.shouldRetry,
      onTimeout: (timeout) => {
        const seconds = Math.ceil(timeout / 1000);
        const error = new Error(this.i18n("uploadStalled", { seconds }));
        this.uppy.emit("upload-stalled", error, [file]);
      },
    });
    return JSON.parse(response.responseText).links;
  }

  async #getPartDigest(blob) {
    const arrayBuffer = await blob.arrayBuffer();
    const digest = await md5(new Uint8Array(arrayBuffer));
    // Convert hex digest to bytestring
    const byteString = digest
      .match(/.{2}/g)
      .map((byte) => String.fromCharCode(parseInt(byte, 16)))
      .join("");
    // Convert bytestring to base64
    return btoa(byteString);
  }

  /**
   * A function that returns a boolean which is called for each file that is uploaded with the corresponding UppyFile instance as argument.
   *
   * By default, all files with a file.size ≤ getChunkSize will be uploaded in a single chunk, all files larger than that as multipart.
   * @param {*} file the file object from Uppy’s state. The most relevant keys are file.name and file.type
   */
  shouldUseMultipart(file) {
    if (!this.isTransferSupported(this.transferType.MULTIPART)) {
      return false;
    }
    const chunkSize = this.getChunkSize(file);
    const partCount = Math.ceil(file.size / chunkSize);
    return partCount > 1;
  }

  /**
   * A function used for single-part upload initialization.
   *
   * @param {*} file UppyFile the file that will be uploaded
   * @returns object | Promise<object>
   *   - **method**: string, the HTTP method to be used for the upload.
   *   - **url**: string, the URL to which the upload request will be sent.
   *   - **headers**: object, an object with request headers to send along with the upload request.
   */
  async getUploadParameters(file) {
    file.transferOptions = {
      fileSize: file.size,
      type: this.transferType.LOCAL,
      cancelFn: () => this.uppy.removeFile(file.id),
    };

    try {
      const response = await this.opts.initializeFileUpload(this.draftRecord, file);
      this.uppy.setFileMeta(file.id, {
        file_id: response.file_id,
        links: response.links,
      });
      return {
        headers: {
          "Content-Type": "application/octet-stream",
        },
        url: response.links.content,
        method: "PUT",
      };
    } catch (error) {
      this.uppy.info(error.message, "error");
      throw error;
    }
  }

  /**
   * Calculates the optimal file part size for multipart uploads using logarithmic scaling.
   *
   * For multipart uploads, chunks are sent in batches to have presigned URLs generated with signPart() and then to be uploaded.
   *
   * The chunk sizes are distributed evenly on a logarithmic scale between the minimum
   * part size (5 MiB) and the maximum allowed part size (capped by AWS S3 limits and
   * the provided maximum file size). This means each step increases by a constant
   * multiplicative factor, resulting in more balanced and meaningful increments
   * across a wide size range.
   *
   * Logarithmic scaling is chosen because chunk sizes can vary over several orders
   * of magnitude (from megabytes to gigabytes). Using a log scale ensures that
   * smaller chunk sizes get fine-grained steps and larger chunk sizes don’t jump
   * too abruptly, providing better granularity for different file sizes.
   * This approach helps optimize multipart upload performance and retry costs,
   * since chunk sizes increase smoothly relative to file size.
   *
   * AWS S3 constraints: https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html.
   * @param {*} file the file object from Uppy’s state.
   * @param maxFileSize maximum permissible file byte size to be chunked (5 TiB by default)
   * @returns byte size of individual part chunk
   */
  getChunkSize(file, maxFileSize = 5497558138880) {
    const MiB = 1024 * 1024;
    const GiB = 1024 * MiB;
    const minPartSize = 5 * MiB;
    const maxPartSize = 5 * GiB;
    const maxParts = this.#maxMultipartParts;

    // Calculate max allowed part size based on maxFileSize and maxParts, capped by S3 limit
    const maxAllowedPartSize = Math.min(maxPartSize, Math.ceil(maxFileSize / maxParts));

    const steps = 5;
    const logMin = Math.log(minPartSize);
    const logMax = Math.log(maxAllowedPartSize);
    const stepSize = (logMax - logMin) / (steps - 1);

    const chunkSizes = Array.from({ length: steps }, (_, i) =>
      Math.round(Math.exp(logMin + i * stepSize))
    ).reverse(); // reverse to try larger chunk sizes first

    for (const chunkSize of chunkSizes) {
      if (chunkSize > file.size) continue;

      const numParts = Math.ceil(file.size / chunkSize);
      if (numParts <= maxParts) {
        return chunkSize;
      }
    }

    // File is smaller than all chunk sizes, use file size as one-part chunk
    if (file.size <= maxAllowedPartSize * maxParts) {
      return file.size;
    }

    throw new FileSizeError(
      this.i18n("exceedsSize", {
        size: humanReadableBytes(maxAllowedPartSize * maxParts),
        file: file.name ?? this.i18n("unnamed"),
      }),
      { file }
    );
  }

  /**
   * A function used for multipart upload initialization.
   * @param {*} file the file object from Uppy’s state. The most relevant keys are file.name and file.type
   * @returns a Promise for an object with keys:
   *   - **chunkSize**: The byte size of the parts the file is split into.
   *   - **parts**: The number of parts the file is split into.
   */
  async createMultipartUpload(file) {
    const chunkSize = this.getChunkSize(file);
    const parts = Math.ceil(file.size / chunkSize);

    file.transferOptions = {
      fileSize: file.size,
      parts,
      part_size: chunkSize,
      type: this.transferType.MULTIPART,
      cancelFn: () => this.uppy.removeFile(file.id),
    };
    const response = await this.opts.initializeFileUpload(this.draftRecord, file);

    // Map any links to Uppy file state for further use (e.g. to fetch signed part URLs)
    this.uppy.setFileMeta(file.id, {
      file_id: response.file_id,
      links: response.links,
    });
    return { chunkSize, parts };
  }

  /**
   * A function to obtain a signed upload URL for the given part number.
   * @param {*} file the file object from Uppy’s state. The most relevant keys are file.name and file.type
   * @param {*} partData an object with the keys:
   *   - **partNumber**: can’t be zero.
   *   - **signal**: An AbortSignal that may be used to abort an ongoing request.
   * @returns This function should return a object, or a promise that resolves to an object, with the following keys:
   *   - **url**: the pre-signed URL, as a string.
   *   - **headers**: (Optional) Custom headers to send along with the request to S3 endpoint.
   */
  async signPart(file, partData) {
    const { partNumber, signal } = partData;
    const signedPartUrls = file.meta.links.parts;
    const headers = {};

    if (partNumber < 1 || partNumber > signedPartUrls.length) {
      throw new InvalidPartNumberError(
        this.i18n("invalidPartNumber", {
          partNumber: partNumber,
          file: file.name ?? this.i18n("unnamed"),
        }),
        { file, partNumber }
      );
    }

    const { expiration, url } = signedPartUrls.find(({ part }) => part === partNumber);

    const expiryDate = new Date(expiration);
    const now = new Date();
    if (now > expiryDate) {
      // Re-fetching file metadata will re-generate signed part URLs
      const links = await this.#fetchFileLinks(file, signal);
      this.uppy.setFileMeta(file.id, { links });

      // Throw an error to let the part be signed again with fresh state
      throw new SignedUrlExpiredError(
        this.i18n("signedUrlExpired", {
          partNumber: partNumber,
          file: file.name ?? this.i18n("unnamed"),
        }),
        { file, partNumber }
      );
    }

    return { url, headers };
  }

  /**
   * A function that finalizes the upload of a file, once all its content was sent.
   * @param {*} file the file object from Uppy’s state. The most relevant keys are file.name and file.type
   * @returns a Promise for the URL of the uploaded file content.
   */
  async completeUpload(file) {
    const response = await this.opts.finalizeUpload(file);
    return response.links.content;
  }
}

export default RDMUppyUploaderPlugin;

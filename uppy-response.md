Uppy is now on v6, done as three commits on `react-19` (one per migration-guide section, not pushed). The v6 step was not mechanical: `RDMUppyUploaderPlugin` no longer extends `@uppy/aws-s3`.

| Commit     | Hop     | Changes                                                                                                                                                     |
| ---------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `2b599064` | v3 → v4 | `@uppy/aws-s3-multipart` → `@uppy/aws-s3`, `companionHeaders` → `headers`, `allowedMetaFields: true`, `close()` → `destroy()`, removed `autoOpenFileEditor` |
| `2b184d4a` | v4 → v5 | `Dashboard` from `@uppy/react/dashboard`, `fetcher` from the `@uppy/utils` root, dropped the unused `drag-drop`, `file-input` and `progress-bar` packages   |
| `cc515cd9` | v5 → v6 | `@uppy/core/utils`, standalone uploader plugin, explicit locale imports, `@uppy/aws-s3` removed                                                             |

## The v6 step
- **Why the plugin changed:** in v6, `@uppy/aws-s3` calls the S3 API itself and removed the callbacks the plugin used to route uploads through the InvenioRDM files API. The plugin keeps those steps and now schedules them itself on `BasePlugin`. If you would rather stay on v5 for now, drop `cc515cd9`.
- **Locales:** `@uppy/locales` gained an export map, so the dynamic locale import only produced a build warning and would have silently fallen back to English. `locale.js` now lists the 45 locales explicitly.
- **Behaviour differences:**
  - Single-part uploads are committed before being reported as successful, so a failed commit now shows as an upload error.
  - Files are initialised `limit` at a time instead of all up front.
  - Only an expired signed URL triggers a part re-sign; other signing errors fail immediately.
- **Fixed in passing:** the plugin's error messages `invalidPartNumber` and `signedUrlExpired` had no translation string, and `this.getI18n()` did not exist.

## Needed outside this repo
From v5 on, Uppy stylesheets moved from `dist/` to `css/`. A public code search shows `invenio-app-rdm` importing `@uppy/{core,dashboard,image-editor}/dist/style.min.css` in `file_uploader/uppy.less`; I have not opened that repo. Those imports need to become `css/style.min.css` or the build will fail.

## Verification
- **Each hop:** a webpack 5 build of the uploader entry, ESLint with the repo config, and a harness running the real plugin against mocked callbacks. Call sequences were identical from v3 through v5.
- **v6:** on top of the same checks, a DOM test mounting the Dashboard and uploading through its button passed on React 18.3.1 and 19.3.1.
- **Not run:** a real InvenioRDM instance or browser (so no real S3 multipart or axios client), and the existing Jest suite, which has no test importing the uploader.

The harness lives only in the scratchpad at `/tmp/claude-1000/-home-ptamarit-code-2026-react-19-invenio-rdm-records/bf705f5e-f6e8-4078-92f4-1b0102bac52b/scratchpad/harness`, not in the repo.
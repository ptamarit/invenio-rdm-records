/*
 * SPDX-FileCopyrightText: 2020-2025 CERN.
 * SPDX-FileCopyrightText: 2025 CESNET.
 * SPDX-License-Identifier: MIT
 */
//
// This file is an adaptation of:
// https://raw.githubusercontent.com/transloadit/uppy/refs/tags/%40uppy/locales%403.5.4/packages/%40uppy/locales/src/en_US.ts
// to integrate Uppy localization with Invenio"s i18next system.

import { useEffect, useState } from "react";
import { i18next } from "@translations/invenio_rdm_records/i18next";

function normalizeLanguageCode(code) {
  const langMapping = {
    ar: "ar_SA",
    bg: "bg_BG",
    ca: "ca_ES",
    cs: "cs_CZ",
    da: "da_DK",
    de: "de_DE",
    el: "el_GR",
    en: "en_US",
    // You can decide to map "es" to either "es_ES" or "es_MX"
    es: "es_ES",
    fa: "fa_IR",
    fi: "fi_FI",
    fr: "fr_FR",
    gl: "gl_ES",
    he: "he_IL",
    hi: "hi_IN",
    hr: "hr_HR",
    hu: "hu_HU",
    id: "id_ID",
    is: "is_IS",
    it: "it_IT",
    ja: "ja_JP",
    ko: "ko_KR",
    nb: "nb_NO",
    nl: "nl_NL",
    pl: "pl_PL",
    // You can decide to map "pt" to either "pt_BR" or "pt_PT"
    pt: "pt_BR",
    ro: "ro_RO",
    ru: "ru_RU",
    sk: "sk_SK",
    // You can decide to map "sr" to either "sr_RS_Latin" or "sr_RS_Cyrillic"
    sr: "sr_RS_Latin",
    sv: "sv_SE",
    th: "th_TH",
    tr: "tr_TR",
    uk: "uk_UA",
    uz: "uz_UZ",
    vi: "vi_VN",
    // You can decide to map "zh" to either "zh_CN" or "zh_TW"
    zh: "zh_CN",
    // Add more mappings as necessary and contribute to uppy:
    // https://uppy.io/docs/locales/#contributing-a-new-language
  };

  return code.length === 2 ? langMapping[code] : code.replace("-", "_");
}

// Each locale is imported with a literal path, as bundlers cannot resolve
// a dynamic path into a package which defines an export map.
const langPacks = {
  ar_SA: () => import("@uppy/locales/lib/ar_SA.js"),
  az_AZ: () => import("@uppy/locales/lib/az_AZ.js"),
  bg_BG: () => import("@uppy/locales/lib/bg_BG.js"),
  ca_ES: () => import("@uppy/locales/lib/ca_ES.js"),
  cs_CZ: () => import("@uppy/locales/lib/cs_CZ.js"),
  da_DK: () => import("@uppy/locales/lib/da_DK.js"),
  de_DE: () => import("@uppy/locales/lib/de_DE.js"),
  el_GR: () => import("@uppy/locales/lib/el_GR.js"),
  en_US: () => import("@uppy/locales/lib/en_US.js"),
  es_ES: () => import("@uppy/locales/lib/es_ES.js"),
  es_MX: () => import("@uppy/locales/lib/es_MX.js"),
  fa_IR: () => import("@uppy/locales/lib/fa_IR.js"),
  fi_FI: () => import("@uppy/locales/lib/fi_FI.js"),
  fr_FR: () => import("@uppy/locales/lib/fr_FR.js"),
  gl_ES: () => import("@uppy/locales/lib/gl_ES.js"),
  he_IL: () => import("@uppy/locales/lib/he_IL.js"),
  hi_IN: () => import("@uppy/locales/lib/hi_IN.js"),
  hr_HR: () => import("@uppy/locales/lib/hr_HR.js"),
  hu_HU: () => import("@uppy/locales/lib/hu_HU.js"),
  id_ID: () => import("@uppy/locales/lib/id_ID.js"),
  is_IS: () => import("@uppy/locales/lib/is_IS.js"),
  it_IT: () => import("@uppy/locales/lib/it_IT.js"),
  ja_JP: () => import("@uppy/locales/lib/ja_JP.js"),
  ko_KR: () => import("@uppy/locales/lib/ko_KR.js"),
  mn_MN: () => import("@uppy/locales/lib/mn_MN.js"),
  ms_MY: () => import("@uppy/locales/lib/ms_MY.js"),
  nb_NO: () => import("@uppy/locales/lib/nb_NO.js"),
  nl_NL: () => import("@uppy/locales/lib/nl_NL.js"),
  nn_NO: () => import("@uppy/locales/lib/nn_NO.js"),
  pl_PL: () => import("@uppy/locales/lib/pl_PL.js"),
  pt_BR: () => import("@uppy/locales/lib/pt_BR.js"),
  pt_PT: () => import("@uppy/locales/lib/pt_PT.js"),
  ro_RO: () => import("@uppy/locales/lib/ro_RO.js"),
  ru_RU: () => import("@uppy/locales/lib/ru_RU.js"),
  sk_SK: () => import("@uppy/locales/lib/sk_SK.js"),
  sr_RS_Cyrillic: () => import("@uppy/locales/lib/sr_RS_Cyrillic.js"),
  sr_RS_Latin: () => import("@uppy/locales/lib/sr_RS_Latin.js"),
  sv_SE: () => import("@uppy/locales/lib/sv_SE.js"),
  th_TH: () => import("@uppy/locales/lib/th_TH.js"),
  tr_TR: () => import("@uppy/locales/lib/tr_TR.js"),
  uk_UA: () => import("@uppy/locales/lib/uk_UA.js"),
  uz_UZ: () => import("@uppy/locales/lib/uz_UZ.js"),
  vi_VN: () => import("@uppy/locales/lib/vi_VN.js"),
  zh_CN: () => import("@uppy/locales/lib/zh_CN.js"),
  zh_TW: () => import("@uppy/locales/lib/zh_TW.js"),
};

const importLangPack = async (code) => {
  try {
    return await langPacks[code]();
  } catch (e) {
    console.warn(`No Uppy locale found for ${code}, falling back to en_US`);
    return await langPacks.en_US();
  }
};

export function useUppyLocale() {
  const [locale, setLocale] = useState(null);
  const detectedLocale = i18next.language;

  useEffect(() => {
    const normalizedLangCode = normalizeLanguageCode(detectedLocale);

    importLangPack(normalizedLangCode).then((module) => {
      const localeData = module.default ?? module;
      setLocale(localeData);
    });
  }, [detectedLocale]);

  return locale;
}

export default useUppyLocale;

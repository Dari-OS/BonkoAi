import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { SUPPORTED_LOCALES, type AppLocale } from '@/contracts/protocol';
import { I18N_NAMESPACES } from './keys';

import commonDe from './resources/de-AT/common.json';
import landingDe from './resources/de-AT/landing.json';
import workspaceDe from './resources/de-AT/workspace.json';
import workflowDe from './resources/de-AT/workflow.json';
import glossaryDe from './resources/de-AT/glossary.json';
import legalDe from './resources/de-AT/legal.json';
import voiceDe from './resources/de-AT/voice.json';
import videoDe from './resources/de-AT/video.json';
import modalsDe from './resources/de-AT/modals.json';
import errorsDe from './resources/de-AT/errors.json';
import settingsDe from './resources/de-AT/settings.json';

import commonEn from './resources/en/common.json';
import landingEn from './resources/en/landing.json';
import workspaceEn from './resources/en/workspace.json';
import workflowEn from './resources/en/workflow.json';
import glossaryEn from './resources/en/glossary.json';
import legalEn from './resources/en/legal.json';
import voiceEn from './resources/en/voice.json';
import videoEn from './resources/en/video.json';
import modalsEn from './resources/en/modals.json';
import errorsEn from './resources/en/errors.json';
import settingsEn from './resources/en/settings.json';

export { SUPPORTED_LOCALES };
export type { AppLocale };
export * from './keys';
export * from './formatters';

export const resources = {
  'de-AT': {
    common: commonDe,
    landing: landingDe,
    workspace: workspaceDe,
    workflow: workflowDe,
    glossary: glossaryDe,
    legal: legalDe,
    voice: voiceDe,
    video: videoDe,
    modals: modalsDe,
    errors: errorsDe,
    settings: settingsDe,
  },
  en: {
    common: commonEn,
    landing: landingEn,
    workspace: workspaceEn,
    workflow: workflowEn,
    glossary: glossaryEn,
    legal: legalEn,
    voice: voiceEn,
    video: videoEn,
    modals: modalsEn,
    errors: errorsEn,
    settings: settingsEn,
  },
} as const;

let languageListenerAttached = false;

function syncDocumentLang(locale: string): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
  }
}

export function initI18n(initialLocale: AppLocale = 'de-AT') {
  if (!i18n.isInitialized) {
    i18n.use(initReactI18next).init({
      resources,
      lng: initialLocale,
      fallbackLng: 'de-AT',
      supportedLngs: [...SUPPORTED_LOCALES],
      defaultNS: 'common',
      ns: [...I18N_NAMESPACES],
      interpolation: {
        escapeValue: false,
      },
      returnNull: false,
    });
  }

  if (!languageListenerAttached) {
    languageListenerAttached = true;
    syncDocumentLang(i18n.language || initialLocale);
    i18n.on('languageChanged', syncDocumentLang);
  }

  return i18n;
}

initI18n('de-AT');

export default i18n;

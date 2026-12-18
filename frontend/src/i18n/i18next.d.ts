import 'i18next';
import type commonDe from './resources/de-AT/common.json';
import type landingDe from './resources/de-AT/landing.json';
import type workspaceDe from './resources/de-AT/workspace.json';
import type workflowDe from './resources/de-AT/workflow.json';
import type glossaryDe from './resources/de-AT/glossary.json';
import type legalDe from './resources/de-AT/legal.json';
import type voiceDe from './resources/de-AT/voice.json';
import type videoDe from './resources/de-AT/video.json';
import type modalsDe from './resources/de-AT/modals.json';
import type errorsDe from './resources/de-AT/errors.json';
import type settingsDe from './resources/de-AT/settings.json';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common';
    resources: {
      common: typeof commonDe;
      landing: typeof landingDe;
      workspace: typeof workspaceDe;
      workflow: typeof workflowDe;
      glossary: typeof glossaryDe;
      legal: typeof legalDe;
      voice: typeof voiceDe;
      video: typeof videoDe;
      modals: typeof modalsDe;
      errors: typeof errorsDe;
      settings: typeof settingsDe;
    };
  }
}

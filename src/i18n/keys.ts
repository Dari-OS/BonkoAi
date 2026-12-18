import type { ParseKeys } from 'i18next';

export const I18N_NAMESPACES = [
  'common',
  'landing',
  'workspace',
  'workflow',
  'glossary',
  'legal',
  'voice',
  'video',
  'modals',
  'errors',
  'settings',
] as const;

export type I18nNamespace = (typeof I18N_NAMESPACES)[number];

export type CommonI18nKey = ParseKeys<'common'>;
export type LandingI18nKey = ParseKeys<'landing'>;
export type WorkspaceI18nKey = ParseKeys<'workspace'>;
export type WorkflowI18nKey = ParseKeys<'workflow'>;
export type GlossaryI18nKey = ParseKeys<'glossary'>;
export type LegalI18nKey = ParseKeys<'legal'>;
export type VoiceI18nKey = ParseKeys<'voice'>;
export type VideoI18nKey = ParseKeys<'video'>;
export type ModalsI18nKey = ParseKeys<'modals'>;
export type ErrorsI18nKey = ParseKeys<'errors'>;
export type SettingsI18nKey = ParseKeys<'settings'>;

export interface LocalizedMessageRef<TNs extends I18nNamespace = I18nNamespace> {
  readonly ns: TNs;
  readonly key: ParseKeys<TNs>;
  readonly params?: Readonly<Record<string, string | number>>;
}

import { create } from 'zustand';
import {
  createJSONStorage,
  devtools,
  persist,
  subscribeWithSelector,
  type StateStorage,
} from 'zustand/middleware';
import { SUPPORTED_LOCALES, type AppLocale } from '@/contracts/protocol';

export const UI_PREFS_STORAGE_KEY = 'bonko-ui-prefs-v1';

export type ThemePreference = 'light' | 'dark' | 'system';
export type VoiceInputMode = 'vad' | 'ptt';
export type MobileActiveTab = 'assistant' | 'workflow';
export type VideoStageMode = 'collapsed' | 'pip' | 'split';

export interface UiState {
  locale: AppLocale;
  syncVoiceWithUiLocale: boolean;
  theme: ThemePreference;
  voiceInputMode: VoiceInputMode;
  workflowPanelOpen: boolean;
  mobileActiveTab: MobileActiveTab;
  videoStageMode: VideoStageMode;
  composerDraft: string;
  caseProfileOpen: boolean;
  settingsOpen: boolean;
}

export interface UiActions {
  setLocale: (locale: AppLocale) => void;
  toggleLocale: () => void;
  setSyncVoiceWithUiLocale: (sync: boolean) => void;
  setTheme: (theme: ThemePreference) => void;
  setVoiceInputMode: (mode: VoiceInputMode) => void;
  setWorkflowPanelOpen: (open: boolean) => void;
  toggleWorkflowPanel: () => void;
  setMobileActiveTab: (tab: MobileActiveTab) => void;
  setVideoStageMode: (mode: VideoStageMode) => void;
  setComposerDraft: (draft: string) => void;
  clearComposerDraft: () => void;
  setCaseProfileOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  resetUiPrefs: () => void;
}

export type UiStore = UiState & UiActions;

const DEFAULT_UI_STATE: UiState = {
  locale: 'de-AT',
  syncVoiceWithUiLocale: true,
  theme: 'light',
  voiceInputMode: 'vad',
  workflowPanelOpen: true,
  mobileActiveTab: 'assistant',
  videoStageMode: 'collapsed',
  composerDraft: '',
  caseProfileOpen: false,
  settingsOpen: false,
};

function getSafeLocalStorage(): StateStorage {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Restricted browser contexts may deny localStorage access.
  }
  const memory = new Map<string, string>();
  return {
    getItem: (name) => memory.get(name) ?? null,
    setItem: (name, value) => {
      memory.set(name, value);
    },
    removeItem: (name) => {
      memory.delete(name);
    },
  };
}

function isSupportedLocale(value: unknown): value is AppLocale {
  return (
    typeof value === 'string' &&
    (SUPPORTED_LOCALES as readonly string[]).includes(value)
  );
}

function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system';
}

function isVoiceInputMode(value: unknown): value is VoiceInputMode {
  return value === 'vad' || value === 'ptt';
}

function sanitizePersistedUiState(
  persisted: unknown,
  currentState: UiStore,
): UiStore {
  if (!persisted || typeof persisted !== 'object') {
    return currentState;
  }
  const raw = persisted as Record<string, unknown>;
  return {
    ...currentState,
    locale: isSupportedLocale(raw.locale) ? raw.locale : currentState.locale,
    syncVoiceWithUiLocale:
      typeof raw.syncVoiceWithUiLocale === 'boolean'
        ? raw.syncVoiceWithUiLocale
        : currentState.syncVoiceWithUiLocale,
    theme: isThemePreference(raw.theme) ? raw.theme : currentState.theme,
    voiceInputMode: isVoiceInputMode(raw.voiceInputMode)
      ? raw.voiceInputMode
      : currentState.voiceInputMode,
    workflowPanelOpen:
      typeof raw.workflowPanelOpen === 'boolean'
        ? raw.workflowPanelOpen
        : currentState.workflowPanelOpen,
    composerDraft:
      typeof raw.composerDraft === 'string'
        ? raw.composerDraft
        : currentState.composerDraft,
  };
}

export const useUiStore = create<UiStore>()(
  devtools(
    subscribeWithSelector(
      persist(
        (set) => ({
          ...DEFAULT_UI_STATE,

          setLocale: (locale) => {
            set({ locale }, false, 'ui/setLocale');
          },

          toggleLocale: () => {
            set(
              (state) => ({
                locale: state.locale === 'de-AT' ? 'en' : 'de-AT',
              }),
              false,
              'ui/toggleLocale',
            );
          },

          setSyncVoiceWithUiLocale: (sync) => {
            set(
              { syncVoiceWithUiLocale: sync },
              false,
              'ui/setSyncVoiceWithUiLocale',
            );
          },

          setTheme: (theme) => {
            set({ theme }, false, 'ui/setTheme');
          },

          setVoiceInputMode: (voiceInputMode) => {
            set({ voiceInputMode }, false, 'ui/setVoiceInputMode');
          },

          setWorkflowPanelOpen: (workflowPanelOpen) => {
            set({ workflowPanelOpen }, false, 'ui/setWorkflowPanelOpen');
          },

          toggleWorkflowPanel: () => {
            set(
              (state) => ({ workflowPanelOpen: !state.workflowPanelOpen }),
              false,
              'ui/toggleWorkflowPanel',
            );
          },

          setMobileActiveTab: (mobileActiveTab) => {
            set({ mobileActiveTab }, false, 'ui/setMobileActiveTab');
          },

          setVideoStageMode: (videoStageMode) => {
            set({ videoStageMode }, false, 'ui/setVideoStageMode');
          },

          setComposerDraft: (composerDraft) => {
            set({ composerDraft }, false, 'ui/setComposerDraft');
          },

          clearComposerDraft: () => {
            set({ composerDraft: '' }, false, 'ui/clearComposerDraft');
          },

          setCaseProfileOpen: (caseProfileOpen) => {
            set({ caseProfileOpen }, false, 'ui/setCaseProfileOpen');
          },

          setSettingsOpen: (settingsOpen) => {
            set({ settingsOpen }, false, 'ui/setSettingsOpen');
          },

          resetUiPrefs: () => {
            set({ ...DEFAULT_UI_STATE }, false, 'ui/resetUiPrefs');
          },
        }),
        {
          name: UI_PREFS_STORAGE_KEY,
          storage: createJSONStorage(getSafeLocalStorage),
          partialize: (state) => ({
            locale: state.locale,
            syncVoiceWithUiLocale: state.syncVoiceWithUiLocale,
            theme: state.theme,
            voiceInputMode: state.voiceInputMode,
            workflowPanelOpen: state.workflowPanelOpen,
            composerDraft: state.composerDraft,
          }),
          merge: (persistedState, currentState) =>
            sanitizePersistedUiState(persistedState, currentState),
        },
      ),
    ),
    { name: 'bonko-ui-store' },
  ),
);

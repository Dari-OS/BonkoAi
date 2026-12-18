import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UI_PREFS_STORAGE_KEY, useUiStore } from '@/stores/uiStore';

describe('uiStore', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useUiStore.getState().resetUiPrefs();
  });

  it('initializes with Austrian de-AT light Operate defaults', () => {
    const state = useUiStore.getState();
    expect(state.locale).toBe('de-AT');
    expect(state.syncVoiceWithUiLocale).toBe(true);
    expect(state.theme).toBe('light');
    expect(state.voiceInputMode).toBe('vad');
    expect(state.workflowPanelOpen).toBe(true);
    expect(state.mobileActiveTab).toBe('assistant');
    expect(state.videoStageMode).toBe('collapsed');
    expect(state.composerDraft).toBe('');
    expect(state.caseProfileOpen).toBe(false);
    expect(state.settingsOpen).toBe(false);
  });

  it('persists preferences and composerDraft across reconnects/reloads under bonko-ui-prefs-v1', async () => {
    const store = useUiStore.getState();

    store.setLocale('en');
    store.setSyncVoiceWithUiLocale(false);
    store.setTheme('dark');
    store.setVoiceInputMode('ptt');
    store.setWorkflowPanelOpen(false);
    store.setComposerDraft('Ich gruende ein IT-Einzelunternehmen und brauche Infos zu Verf 24.');
    store.setCaseProfileOpen(true);
    store.setSettingsOpen(true);
    store.setVideoStageMode('split');
    store.setMobileActiveTab('workflow');

    const raw = window.localStorage.getItem(UI_PREFS_STORAGE_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!) as { state: Record<string, unknown> };
    expect(parsed.state).toEqual({
      locale: 'en',
      syncVoiceWithUiLocale: false,
      theme: 'dark',
      voiceInputMode: 'ptt',
      workflowPanelOpen: false,
      composerDraft: 'Ich gruende ein IT-Einzelunternehmen und brauche Infos zu Verf 24.',
    });

    // Ephemeral modal/stage states are intentionally excluded from persistence
    expect(parsed.state.caseProfileOpen).toBeUndefined();
    expect(parsed.state.settingsOpen).toBeUndefined();
    expect(parsed.state.videoStageMode).toBeUndefined();

    // Simulate reload: reset in-memory store, restore persisted snapshot, and rehydrate
    useUiStore.getState().resetUiPrefs();
    window.localStorage.setItem(UI_PREFS_STORAGE_KEY, raw!);

    await useUiStore.persist.rehydrate();
    const rehydrated = useUiStore.getState();
    expect(rehydrated.locale).toBe('en');
    expect(rehydrated.syncVoiceWithUiLocale).toBe(false);
    expect(rehydrated.theme).toBe('dark');
    expect(rehydrated.voiceInputMode).toBe('ptt');
    expect(rehydrated.workflowPanelOpen).toBe(false);
    expect(rehydrated.composerDraft).toBe(
      'Ich gruende ein IT-Einzelunternehmen und brauche Infos zu Verf 24.',
    );
    expect(rehydrated.caseProfileOpen).toBe(false);
    expect(rehydrated.settingsOpen).toBe(false);

    // Also verify fresh module import hydrates persisted draft and preferences from localStorage
    vi.resetModules();
    const reloadedModule = await import('@/stores/uiStore');
    const coldLoaded = reloadedModule.useUiStore.getState();
    expect(coldLoaded.locale).toBe('en');
    expect(coldLoaded.composerDraft).toBe(
      'Ich gruende ein IT-Einzelunternehmen und brauche Infos zu Verf 24.',
    );
    expect(coldLoaded.caseProfileOpen).toBe(false);
  });

  it('defensively sanitizes invalid persisted values during rehydration', async () => {
    window.localStorage.setItem(
      UI_PREFS_STORAGE_KEY,
      JSON.stringify({
        state: {
          locale: 'fr-FR',
          theme: 'neon',
          voiceInputMode: 'telepathy',
          syncVoiceWithUiLocale: 'yes',
          workflowPanelOpen: 'nope',
          composerDraft: 42,
        },
        version: 0,
      }),
    );

    await useUiStore.persist.rehydrate();
    const state = useUiStore.getState();
    expect(state.locale).toBe('de-AT');
    expect(state.theme).toBe('light');
    expect(state.voiceInputMode).toBe('vad');
    expect(state.syncVoiceWithUiLocale).toBe(true);
    expect(state.workflowPanelOpen).toBe(true);
    expect(state.composerDraft).toBe('');
  });

  it('supports toggle helpers and clearing composerDraft cleanly', () => {
    const store = useUiStore.getState();

    store.toggleLocale();
    expect(useUiStore.getState().locale).toBe('en');
    store.toggleLocale();
    expect(useUiStore.getState().locale).toBe('de-AT');

    store.toggleWorkflowPanel();
    expect(useUiStore.getState().workflowPanelOpen).toBe(false);

    store.setComposerDraft('Entwurf');
    expect(useUiStore.getState().composerDraft).toBe('Entwurf');
    store.clearComposerDraft();
    expect(useUiStore.getState().composerDraft).toBe('');
  });
});

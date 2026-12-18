import * as React from 'react';
import { vi } from 'vitest';
import { PROTOCOL_VERSION, type CreateSessionResponse } from '@/contracts';
import type {
  RealtimeSessionAdapter,
  SessionApiClient,
  TransportEvents,
} from '@/adapters/interfaces';
import { AT_EINZELUNTERNEHMEN_2026_RULES, gruendungEinzelunternehmen } from '@/domain/einzelunternehmen';
import { DEFAULT_EINZELUNTERNEHMEN_FACTS } from '@/domain/einzelunternehmen';
import { ThemeProvider } from '@/app/providers/ThemeProvider';
import { SessionMachineProvider } from '@/machines';
import i18n from '@/i18n';
import { useUiStore, useWorkflowStore } from '@/stores';

export interface MockHarness {
  readonly apiClient: SessionApiClient;
  readonly adapter: RealtimeSessionAdapter & {
    emit<K extends keyof TransportEvents>(event: K, payload: TransportEvents[K]): void;
    setAudioPlayback(canPlay: boolean): void;
  };
}

export function createTestSessionHarness(options?: {
  readonly canPlaybackAudio?: boolean;
}): MockHarness {
  const listeners = new Map<keyof TransportEvents, Set<(payload: unknown) => void>>();
  let connected = false;
  let audioOk = options?.canPlaybackAudio ?? true;

  const initialResolution = gruendungEinzelunternehmen(DEFAULT_EINZELUNTERNEHMEN_FACTS);

  const adapter: MockHarness['adapter'] = {
    connect: vi.fn(async () => {
      connected = true;
    }),
    disconnect: vi.fn(async () => {
      connected = false;
    }),
    isConnected: () => connected,
    canPlaybackAudio: () => audioOk,
    unlockAudioPlayback: vi.fn(async () => {
      audioOk = true;
      return true;
    }),
    setMicEnabled: vi.fn(async () => {}),
    setCameraEnabled: vi.fn(async () => {}),
    setScreenShareEnabled: vi.fn(async () => {}),
    setVisionPaused: vi.fn(async () => {}),
    switchDevice: vi.fn(async () => {}),
    publishControl: vi.fn(async () => {}),
    sendFrame: vi.fn(async () => {}),
    invokeRpc: vi.fn(async () => '{}'),
    registerRpcHandler: vi.fn(() => () => {}),
    getLocalAudioStream: () => null,
    getRemoteAudioStream: () => null,
    getLocalVideoStream: () => null,
    on(event, handler) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(handler as (payload: unknown) => void);
      return () => {
        set.delete(handler as (payload: unknown) => void);
      };
    },
    emit(event, payload) {
      const set = listeners.get(event);
      if (!set) return;
      for (const handler of set) {
        handler(payload);
      }
    },
    setAudioPlayback(canPlay) {
      audioOk = canPlay;
      this.emit('audioPlaybackChanged', { canPlaybackAudio: canPlay });
    },
  };

  const sessionResponse: CreateSessionResponse = {
    protocolVersion: '1.0',
    sessionId: 'sess-test-1',
    createdAt: '2026-04-01T10:00:00.000Z',
    locale: 'de-AT',
    transport: {
      provider: 'mock',
      wsUrl: 'wss://mock.local',
      roomName: 'room-test-1',
      participantIdentity: 'founder-test',
      token: 'mock-jwt',
      tokenExpiresAt: '2099-01-01T00:00:00.000Z',
    },
    timing: {
      idleWarningAfterSec: 240,
      idleTimeoutAfterSec: 300,
      maxDurationSec: 3600,
      heartbeatIntervalSec: 15,
    },
    capabilities: {
      voiceEnabled: true,
      cameraEnabled: true,
      screenShareEnabled: true,
      serverVadEnabled: true,
      bargeInEnabled: true,
      videoIngestionMode: 'webrtc_track',
      maxVideoFps: 2,
      maxFrameDimensionPx: 1280,
    },
    initialWorkflow: {
      version: 1,
      updatedAt: '2026-04-01T10:00:00.000Z',
      facts: {
        ...DEFAULT_EINZELUNTERNEHMEN_FACTS,
        rulesYear: AT_EINZELUNTERNEHMEN_2026_RULES.effectiveYear,
      },
      userLockedFacts: [],
      steps: initialResolution.steps,
      legalStatus: initialResolution.legalStatus,
      activeStepId: initialResolution.activeStepId,
    },
    latestSeq: 1,
  };

  const apiClient: SessionApiClient = {
    createSession: vi.fn(async () => sessionResponse),
    refreshToken: vi.fn(async () => ({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-test-1',
      token: 'mock-jwt-refreshed',
      tokenExpiresAt: '2099-01-01T00:00:00.000Z',
      wsUrl: 'wss://mock.local',
      requiresFullResync: false,
    })),
    extendSession: vi.fn(async () => ({
      sessionId: 'sess-test-1',
      newIdleTimeoutAt: '2099-01-01T00:00:00.000Z',
    })),
    endSession: vi.fn(async () => {}),
    endSessionBeacon: vi.fn(() => true),
  };

  return { apiClient, adapter };
}

export function resetWorkspaceStores(): void {
  window.localStorage.clear();
  useWorkflowStore.getState().resetWorkflow({ clearStorage: true, nowIso: '2026-04-10T10:00:00.000Z' });
  useUiStore.getState().resetUiPrefs();
  void i18n.changeLanguage('de-AT');
}

export function WorkspaceTestProviders({
  children,
  harness,
}: {
  readonly children: React.ReactNode;
  readonly harness?: MockHarness;
}) {
  const effectiveHarness = React.useMemo(
    () => harness ?? createTestSessionHarness(),
    [harness],
  );

  return (
    <ThemeProvider defaultPreference="light">
      <SessionMachineProvider
        input={{
          apiClient: effectiveHarness.apiClient,
          adapter: effectiveHarness.adapter,
          requestMediaPermissions: async () => ({
            audioGranted: true,
            videoGranted: false,
          }),
          resumeAudioContext: async () => {},
          enableTokenAutoRefresh: false,
        }}
      >
        {children}
      </SessionMachineProvider>
    </ThemeProvider>
  );
}

export function setViewportMatchMedia(widthPx: number): void {
  Object.defineProperty(window, 'innerWidth', {
    writable: true,
    configurable: true,
    value: widthPx,
  });

  window.matchMedia = vi.fn().mockImplementation((query: string) => {
    const minMatch = /\(min-width:\s*(\d+)px\)/.exec(query);
    let matches = false;
    if (minMatch) {
      matches = widthPx >= Number(minMatch[1]);
    }
    return {
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList;
  });
}

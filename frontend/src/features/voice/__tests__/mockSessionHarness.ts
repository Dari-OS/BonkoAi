import { vi } from 'vitest';
import {
  PROTOCOL_VERSION,
  WORKFLOW_STEP_ID_VALUES,
  type CreateSessionResponse,
  type WorkflowSnapshotPayload,
  type WorkflowStepRuntimeState,
} from '@/contracts';
import type { WorkflowStepId } from '@/domain/einzelunternehmen/types';
import type {
  RealtimeSessionAdapter,
  SessionApiClient,
  TransportEvents,
} from '@/adapters/interfaces';

export function makeTestWorkflowSnapshot(): WorkflowSnapshotPayload {
  const steps = Object.fromEntries(
    WORKFLOW_STEP_ID_VALUES.map((stepId) => [
      stepId,
      {
        stepId,
        status: 'action_required',
        updatedAt: '2026-04-01T10:00:00.000Z',
        updatedBy: 'system',
      } satisfies WorkflowStepRuntimeState,
    ]),
  ) as Record<WorkflowStepId, WorkflowStepRuntimeState>;

  return {
    version: 1,
    updatedAt: '2026-04-01T10:00:00.000Z',
    facts: {
      rulesYear: 2026,
      businessStartDate: '2026-05-01',
      citizenshipGroup: 'at',
      idAustriaStatus: 'full',
      isFirstTimeFounder: true,
      useUspEgruendungBundle: true,
      activityDescription: 'IT-Beratung',
      tradeCategory: 'freies_gewerbe',
      qualificationProof: 'not_applicable',
      expectedAnnualGrossRevenueEur: 45000,
      expectedAnnualProfitEur: 32000,
      isAlsoEmployedAsvg: false,
      vatRegime: 'kleinunternehmer',
      hasEuCrossBorderServices: false,
      finanzamtRequestedClarification: false,
      plansEmployees: false,
      wantsFantasyName: false,
    },
    userLockedFacts: [],
    steps,
    legalStatus: {
      canWork: 'not_yet',
      canIssueInvoices: 'not_yet',
      canWorkReasonKey: 'capabilities.work.notYetGisaPending',
      canIssueInvoicesReasonKey: 'capabilities.invoices.notYetCannotWorkYet',
      activeDeadlines: [],
      warningKeys: [],
    },
    activeStepId: 'activity_classification',
  };
}

export function createTestMockAdapter() {
  const listeners = new Map<keyof TransportEvents, Set<(payload: unknown) => void>>();
  let connected = false;

  const adapter: RealtimeSessionAdapter & {
    emit<K extends keyof TransportEvents>(event: K, payload: TransportEvents[K]): void;
  } = {
    connect: vi.fn(async () => {
      connected = true;
    }),
    disconnect: vi.fn(async () => {
      connected = false;
    }),
    isConnected: () => connected,
    canPlaybackAudio: () => true,
    unlockAudioPlayback: vi.fn(async () => true),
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
        set?.delete(handler as (payload: unknown) => void);
      };
    },
    emit(event, payload) {
      for (const handler of listeners.get(event) ?? []) {
        handler(payload);
      }
    },
  };

  return adapter;
}

export function createTestMockApiClient(): SessionApiClient {
  const session: CreateSessionResponse = {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 'sess-voice-test-1',
    createdAt: '2026-04-01T10:00:00.000Z',
    locale: 'de-AT',
    transport: {
      provider: 'mock',
      wsUrl: 'wss://rtc.example.at',
      roomName: 'room-voice-test-1',
      participantIdentity: 'founder-1',
      token: 'jwt-voice-test-1',
      tokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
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
    initialWorkflow: makeTestWorkflowSnapshot(),
    latestSeq: 0,
  };

  return {
    createSession: vi.fn(async () => session),
    refreshToken: vi.fn(async () => ({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-voice-test-1',
      token: 'jwt-voice-test-2',
      tokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      wsUrl: 'wss://rtc.example.at',
      requiresFullResync: false,
    })),
    extendSession: vi.fn(async () => ({
      sessionId: 'sess-voice-test-1',
      newIdleTimeoutAt: new Date(Date.now() + 600_000).toISOString(),
    })),
    endSession: vi.fn(async () => {}),
    endSessionBeacon: vi.fn(() => true),
  };
}

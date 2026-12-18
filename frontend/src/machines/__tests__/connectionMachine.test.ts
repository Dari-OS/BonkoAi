import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActor, waitFor } from 'xstate';
import {
  PROTOCOL_VERSION,
  WORKFLOW_STEP_ID_VALUES,
  type CreateSessionResponse,
  type ExtendSessionResponse,
  type RefreshTokenResponse,
  type WorkflowSnapshotPayload,
  type WorkflowStepRuntimeState,
} from '@/contracts';
import type { WorkflowStepId } from '@/domain/einzelunternehmen/types';
import {
  SessionApiError,
  type ConnectionErrorCode,
  type RealtimeSessionAdapter,
  type SessionApiClient,
  type TransportEvents,
} from '@/adapters/interfaces';
import {
  categorizeConnectionError,
  computeReconnectDelayMs,
  connectionMachine,
  isTokenExpired,
  type ConnectionMachineInput,
} from '../connectionMachine';
import { MachineActorError } from '../actors/mediaActors';

function makeWorkflowSnapshot(): WorkflowSnapshotPayload {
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
      expectedAnnualGrossRevenueEur: 42000,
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

function makeCreateSessionResponse(
  overrides: Partial<CreateSessionResponse> = {},
): CreateSessionResponse {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 'sess-test-1',
    createdAt: '2026-04-01T10:00:00.000Z',
    locale: 'de-AT',
    transport: {
      provider: 'mock',
      wsUrl: 'wss://rtc.example.at',
      roomName: 'room-1',
      participantIdentity: 'user-1',
      token: 'jwt-initial',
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
    initialWorkflow: makeWorkflowSnapshot(),
    latestSeq: 0,
    ...overrides,
  };
}

function createFakeAdapter(options?: {
  canPlaybackAudio?: boolean;
  unlockResult?: boolean;
}) {
  const listeners = new Map<keyof TransportEvents, Set<(payload: unknown) => void>>();
  let connected = false;
  let audioUnlocked = options?.canPlaybackAudio ?? true;

  const adapter: RealtimeSessionAdapter & {
    emit<K extends keyof TransportEvents>(event: K, payload: TransportEvents[K]): void;
    listenerCount(event?: keyof TransportEvents): number;
  } = {
    connect: vi.fn(async () => {
      connected = true;
    }),
    disconnect: vi.fn(async () => {
      connected = false;
    }),
    isConnected: () => connected,
    canPlaybackAudio: () => audioUnlocked,
    unlockAudioPlayback: vi.fn(async () => {
      audioUnlocked = options?.unlockResult ?? true;
      return audioUnlocked;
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
        set?.delete(handler as (payload: unknown) => void);
      };
    },
    emit(event, payload) {
      for (const handler of listeners.get(event) ?? []) {
        handler(payload);
      }
    },
    listenerCount(event) {
      if (event) {
        return listeners.get(event)?.size ?? 0;
      }
      let total = 0;
      for (const set of listeners.values()) {
        total += set.size;
      }
      return total;
    },
  };

  return adapter;
}

function createFakeApiClient(overrides: Partial<SessionApiClient> = {}): SessionApiClient {
  return {
    createSession: vi.fn(async () => makeCreateSessionResponse()),
    refreshToken: vi.fn(
      async (): Promise<RefreshTokenResponse> => ({
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-test-1',
        token: 'jwt-refreshed',
        tokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
        wsUrl: 'wss://rtc.example.at',
        requiresFullResync: false,
      }),
    ),
    extendSession: vi.fn(
      async (): Promise<ExtendSessionResponse> => ({
        sessionId: 'sess-test-1',
        newIdleTimeoutAt: new Date(Date.now() + 600_000).toISOString(),
      }),
    ),
    endSession: vi.fn(async () => {}),
    endSessionBeacon: vi.fn(() => true),
    ...overrides,
  };
}

function createConnectionHarness(inputOverrides: Partial<ConnectionMachineInput> = {}) {
  const adapter = inputOverrides.adapter ?? createFakeAdapter();
  const apiClient = inputOverrides.apiClient ?? createFakeApiClient();
  const requestMediaPermissions =
    inputOverrides.requestMediaPermissions ??
    vi.fn(async () => ({ audioGranted: true, videoGranted: false }));

  const actor = createActor(connectionMachine, {
    input: {
      adapter,
      apiClient,
      requestMediaPermissions,
      jitterFn: () => 0,
      enableTokenAutoRefresh: false,
      ...inputOverrides,
    },
  });

  return { actor, adapter, apiClient, requestMediaPermissions };
}

describe('connectionMachine helpers', () => {
  it('computes exponential backoff min(1000 * 2^attempt + jitter, 15000)', () => {
    expect(computeReconnectDelayMs(0, 0)).toBe(1000);
    expect(computeReconnectDelayMs(0, 250)).toBe(1250);
    expect(computeReconnectDelayMs(1, 0)).toBe(2000);
    expect(computeReconnectDelayMs(2, 100)).toBe(4100);
    expect(computeReconnectDelayMs(3, 500)).toBe(8500);
    expect(computeReconnectDelayMs(4, 0)).toBe(15000);
    expect(computeReconnectDelayMs(4, 999)).toBe(15000);
    expect(computeReconnectDelayMs(8, 300)).toBe(15000);
  });

  it('checks token expiry accurately', () => {
    const now = Date.UTC(2026, 4, 1, 12, 0, 0);
    expect(isTokenExpired(null, now)).toBe(true);
    expect(isTokenExpired('not-a-date', now)).toBe(true);
    expect(isTokenExpired(new Date(now - 1).toISOString(), now)).toBe(true);
    expect(isTokenExpired(new Date(now).toISOString(), now)).toBe(true);
    expect(isTokenExpired(new Date(now + 1000).toISOString(), now)).toBe(false);
  });

  it('categorizes all 17 ConnectionErrorCode variants as recoverable vs fatal', () => {
    const allCodes: Array<{
      code: ConnectionErrorCode;
      recoverable: boolean;
    }> = [
      { code: 'PERMISSION_DENIED', recoverable: true },
      { code: 'PERMISSION_DISMISSED', recoverable: true },
      { code: 'PERMISSION_BLOCKED_BY_SYSTEM', recoverable: false },
      { code: 'DEVICE_NOT_FOUND', recoverable: true },
      { code: 'DEVICE_IN_USE', recoverable: true },
      { code: 'TOKEN_EXPIRED', recoverable: true },
      { code: 'TOKEN_FETCH_FAILED', recoverable: true },
      { code: 'NETWORK_OFFLINE', recoverable: true },
      { code: 'WEBSOCKET_CLOSED', recoverable: true },
      { code: 'ICE_CONNECTION_FAILED', recoverable: true },
      { code: 'ROOM_CONNECTION_TIMEOUT', recoverable: true },
      { code: 'SERVER_SHUTDOWN', recoverable: false },
      { code: 'SESSION_EXPIRED', recoverable: false },
      { code: 'AUDIO_PLAYBACK_BLOCKED', recoverable: true },
      { code: 'SCREEN_SHARE_NOT_SUPPORTED', recoverable: false },
      { code: 'SCREEN_SHARE_CANCELLED', recoverable: true },
      { code: 'UNKNOWN_TRANSPORT_ERROR', recoverable: true },
    ];

    for (const entry of allCodes) {
      const categorized = categorizeConnectionError({ code: entry.code });
      expect(categorized.code).toBe(entry.code);
      expect(categorized.recoverable).toBe(entry.recoverable);
    }
  });
});

describe('connectionMachine lifecycle and parallel states', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-01T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('completes voice startup happy path: disconnected -> requestingPermissions -> fetchingToken -> connecting -> connected', async () => {
    const onSessionCreated = vi.fn();
    const { actor, apiClient, adapter } = createConnectionHarness({
      sinks: { onSessionCreated },
    });
    actor.start();

    expect(actor.getSnapshot().matches('disconnected')).toBe(true);
    actor.send({ type: 'START_SESSION', requestedModalities: ['text', 'voice'] });

    await waitFor(actor, (snap) => snap.matches('connected'));
    const snap = actor.getSnapshot();
    expect(snap.matches({ connected: { audioPlayback: 'audioUnlocked' } })).toBe(true);
    expect(snap.matches({ connected: { activity: 'active' } })).toBe(true);
    expect(snap.matches({ connected: { tokenHealth: 'valid' } })).toBe(true);
    expect(snap.context.sessionId).toBe('sess-test-1');
    expect(apiClient.createSession).toHaveBeenCalledTimes(1);
    expect(adapter.connect).toHaveBeenCalledTimes(1);
    expect(onSessionCreated).toHaveBeenCalledTimes(1);
  });

  it('skips requestingPermissions when started in text-only mode', async () => {
    const requestMediaPermissions = vi.fn(async () => ({
      audioGranted: false,
      videoGranted: false,
    }));
    const { actor } = createConnectionHarness({ requestMediaPermissions });
    actor.start();

    actor.send({ type: 'START_SESSION', requestedModalities: ['text'] });
    await waitFor(actor, (snap) => snap.matches('connected'));

    expect(requestMediaPermissions).not.toHaveBeenCalled();
    expect(actor.getSnapshot().context.textOnlyMode).toBe(true);
  });

  it('supports CONTINUE_TEXT_ONLY escape from requestingPermissions and from permission error', async () => {
    let rejectPermission!: (reason?: unknown) => void;
    const requestMediaPermissions = vi.fn(
      () =>
        new Promise<{ audioGranted: boolean; videoGranted: boolean }>((_resolve, reject) => {
          rejectPermission = reject;
        }),
    );

    const { actor } = createConnectionHarness({ requestMediaPermissions });
    actor.start();

    actor.send({ type: 'START_SESSION', requestedModalities: ['text', 'voice'] });
    expect(actor.getSnapshot().matches('requestingPermissions')).toBe(true);

    actor.send({ type: 'CONTINUE_TEXT_ONLY' });
    await waitFor(actor, (snap) => snap.matches('connected'));
    expect(actor.getSnapshot().context.textOnlyMode).toBe(true);

    actor.send({ type: 'END_SESSION' });
    expect(actor.getSnapshot().matches('disconnected')).toBe(true);

    // Now test permission denied -> error -> CONTINUE_TEXT_ONLY
    actor.send({ type: 'START_SESSION', requestedModalities: ['text', 'voice'] });
    rejectPermission(new DOMException('Permission denied by user', 'NotAllowedError'));

    await waitFor(actor, (snap) => snap.matches('error'));
    expect(actor.getSnapshot().context.lastError?.code).toBe('PERMISSION_DENIED');
    expect(actor.getSnapshot().context.lastError?.recoverable).toBe(true);

    actor.send({ type: 'CONTINUE_TEXT_ONLY' });
    await waitFor(actor, (snap) => snap.matches('connected'));
    expect(actor.getSnapshot().context.requestedModalities).toEqual(['text']);
  });

  it('distinguishes recoverable vs fatal errors and handles RETRY_NOW and RESET', async () => {
    const apiClient = createFakeApiClient({
      createSession: vi
        .fn()
        .mockRejectedValueOnce(
          new SessionApiError({
            code: 'SESSION_EXPIRED',
            retryable: false,
            message: 'Expired',
          }),
        )
        .mockResolvedValueOnce(makeCreateSessionResponse()),
    });

    const { actor } = createConnectionHarness({
      apiClient,
      requestMediaPermissions: vi.fn(async () => ({ audioGranted: false, videoGranted: false })),
    });
    actor.start();

    actor.send({ type: 'START_SESSION', requestedModalities: ['text'] });
    await waitFor(actor, (snap) => snap.matches('error'));
    expect(actor.getSnapshot().context.lastError?.code).toBe('SESSION_EXPIRED');
    expect(actor.getSnapshot().context.lastError?.recoverable).toBe(false);

    // Fatal error ignores RETRY_NOW
    actor.send({ type: 'RETRY_NOW' });
    expect(actor.getSnapshot().matches('error')).toBe(true);

    // RESET returns to disconnected and allows fresh session
    actor.send({ type: 'RESET' });
    expect(actor.getSnapshot().matches('disconnected')).toBe(true);

    actor.send({ type: 'START_SESSION', requestedModalities: ['text'] });
    await waitFor(actor, (snap) => snap.matches('connected'));
  });

  it('handles parallel connected regions simultaneously: audioLocked + idleWarning countdown + unlock + extend', async () => {
    const fakeAdapter = createFakeAdapter({ canPlaybackAudio: false, unlockResult: true });
    const resumeAudioContext = vi.fn(async () => {});
    const { actor, apiClient } = createConnectionHarness({
      adapter: fakeAdapter,
      resumeAudioContext,
    });
    actor.start();

    actor.send({ type: 'START_SESSION', requestedModalities: ['text', 'voice'] });
    await waitFor(actor, (snap) => snap.matches('connected'));

    // Autoplay blocked on initial connect + simultaneous idle warning
    expect(actor.getSnapshot().matches({ connected: { audioPlayback: 'audioLocked' } })).toBe(true);

    actor.send({
      type: 'IDLE_WARNING_RECEIVED',
      secondsRemaining: 3,
      expiresAt: '2026-05-01T10:05:00.000Z',
    });

    expect(actor.getSnapshot().matches({ connected: { audioPlayback: 'audioLocked' } })).toBe(true);
    expect(actor.getSnapshot().matches({ connected: { activity: 'idleWarning' } })).toBe(true);
    expect(actor.getSnapshot().context.idleSecondsRemaining).toBe(3);

    // 1000ms tick decrements countdown while audio remains locked
    await vi.advanceTimersByTimeAsync(1000);
    expect(actor.getSnapshot().context.idleSecondsRemaining).toBe(2);
    expect(actor.getSnapshot().matches({ connected: { audioPlayback: 'audioLocked' } })).toBe(true);

    // Unlock audio while idle warning is still active
    actor.send({ type: 'UNLOCK_AUDIO' });
    await waitFor(actor, (snap) =>
      snap.matches({ connected: { audioPlayback: 'audioUnlocked' } }),
    );
    expect(resumeAudioContext).toHaveBeenCalledTimes(1);
    expect(actor.getSnapshot().matches({ connected: { activity: 'idleWarning' } })).toBe(true);

    // Extend session moves activity back to active
    actor.send({ type: 'EXTEND_SESSION', extendBySec: 300 });
    await waitFor(actor, (snap) =>
      snap.matches({ connected: { activity: 'active' } }),
    );
    expect(apiClient.extendSession).toHaveBeenCalledWith(
      'sess-test-1',
      { extendBySec: 300 },
      expect.any(AbortSignal),
    );
  });

  it('transitions idleWarning -> sessionExpired -> error (SESSION_EXPIRED) when countdown reaches 0', async () => {
    const adapter = createFakeAdapter();
    const apiClient = createFakeApiClient();
    const { actor } = createConnectionHarness({ adapter, apiClient });
    actor.start();

    actor.send({ type: 'START_SESSION', requestedModalities: ['text'] });
    await waitFor(actor, (snap) => snap.matches('connected'));

    actor.send({
      type: 'IDLE_WARNING_RECEIVED',
      secondsRemaining: 2,
      expiresAt: '2026-05-01T10:05:00.000Z',
    });
    expect(actor.getSnapshot().context.idleSecondsRemaining).toBe(2);

    await vi.advanceTimersByTimeAsync(1000);
    expect(actor.getSnapshot().context.idleSecondsRemaining).toBe(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(actor.getSnapshot().matches('error')).toBe(true);
    expect(actor.getSnapshot().context.lastError?.code).toBe('SESSION_EXPIRED');
    expect(adapter.disconnect).toHaveBeenCalledWith('idle_timeout');
    expect(apiClient.endSession).toHaveBeenCalledWith('sess-test-1', 'idle_timeout');
    expect(adapter.listenerCount()).toBe(0);
  });

  it('handles tokenHealth auto-refresh and manual failure recovery inside connected', async () => {
    const expiresAt = new Date(Date.now() + 90_000).toISOString();
    let refreshCalls = 0;
    const apiClient = createFakeApiClient({
      createSession: vi.fn(async () =>
        makeCreateSessionResponse({
          transport: {
            provider: 'mock',
            wsUrl: 'wss://rtc.example.at',
            roomName: 'room-1',
            participantIdentity: 'user-1',
            token: 'jwt-short-lived',
            tokenExpiresAt: expiresAt,
          },
        }),
      ),
      refreshToken: vi.fn(async () => {
        refreshCalls += 1;
        if (refreshCalls === 1) {
          throw new MachineActorError({
            code: 'TOKEN_FETCH_FAILED',
            retryable: true,
            message: 'Temporary refresh outage',
          });
        }
        return {
          protocolVersion: PROTOCOL_VERSION,
          sessionId: 'sess-test-1',
          token: 'jwt-renewed',
          tokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
          wsUrl: 'wss://rtc.example.at',
          requiresFullResync: false,
        };
      }),
    });

    const { actor } = createConnectionHarness({
      apiClient,
      enableTokenAutoRefresh: true,
      tokenRefreshLeadMs: 60_000,
    });
    actor.start();

    actor.send({ type: 'START_SESSION', requestedModalities: ['text'] });
    await waitFor(actor, (snap) => snap.matches('connected'));

    // Auto-refresh fires at 90s - 60s = 30s
    await vi.advanceTimersByTimeAsync(30_000);
    await waitFor(actor, (snap) =>
      snap.matches({ connected: { tokenHealth: 'tokenRefreshFailed' } }),
    );
    expect(actor.getSnapshot().context.tokenRefreshError?.code).toBe('TOKEN_FETCH_FAILED');

    actor.send({ type: 'RETRY_TOKEN_REFRESH' });
    await waitFor(actor, (snap) =>
      snap.matches({ connected: { tokenHealth: 'valid' } }),
    );
    expect(actor.getSnapshot().context.transport?.token).toBe('jwt-renewed');
  });

  it('reconnects directly when token is valid, refreshes when token is expired, and stops after max 5 retries', async () => {
    const adapter = createFakeAdapter();
    let shouldFailConnect = false;
    (adapter.connect as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      if (shouldFailConnect) {
        throw new MachineActorError({
          code: 'WEBSOCKET_CLOSED',
          retryable: true,
          message: 'Simulated drop',
        });
      }
    });

    const onRequestFullResync = vi.fn();
    const apiClient = createFakeApiClient({
      refreshToken: vi.fn(async () => ({
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-test-1',
        token: 'jwt-after-expiry',
        tokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
        wsUrl: 'wss://rtc.example.at',
        requiresFullResync: true,
      })),
    });

    const { actor } = createConnectionHarness({
      adapter,
      apiClient,
      sinks: { onRequestFullResync },
    });
    actor.start();

    actor.send({ type: 'START_SESSION', requestedModalities: ['text'] });
    await waitFor(actor, (snap) => snap.matches('connected'));

    // Case 1: valid token -> TRANSPORT_DROPPED -> reconnecting -> RETRY_NOW -> connecting -> connected without refreshToken
    adapter.emit('disconnected', { reason: 'network_blip', willReconnect: false });
    expect(actor.getSnapshot().matches('reconnecting')).toBe(true);
    actor.send({ type: 'RETRY_NOW' });
    await waitFor(actor, (snap) => snap.matches('connected'));
    expect(apiClient.refreshToken).not.toHaveBeenCalled();

    // Case 2: expired token -> TRANSPORT_DROPPED -> backoff -> fetchingToken -> connecting -> connected + resync
    await vi.advanceTimersByTimeAsync(700_000);
    adapter.emit('disconnected', { reason: 'network_blip_2', willReconnect: false });
    expect(actor.getSnapshot().matches('reconnecting')).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    await waitFor(actor, (snap) => snap.matches('connected'));
    expect(apiClient.refreshToken).toHaveBeenCalledWith(
      'sess-test-1',
      { reason: 'reconnect', resumeFromSeq: 0 },
      expect.any(AbortSignal),
    );
    expect(onRequestFullResync).toHaveBeenCalledWith('sess-test-1');
    expect(adapter.publishControl).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'workflow.resync_request',
        payload: { lastKnownVersion: 0 },
      }),
    );

    // Case 3: fail 5 reconnect attempts with exponential backoff -> lands in error
    shouldFailConnect = true;
    adapter.emit('disconnected', { reason: 'hard_drop', willReconnect: false });
    expect(actor.getSnapshot().matches('reconnecting')).toBe(true);

    const expectedDelays = [1000, 2000, 4000, 8000, 15000];
    for (let attempt = 0; attempt < expectedDelays.length; attempt++) {
      expect(actor.getSnapshot().matches('reconnecting')).toBe(true);
      expect(actor.getSnapshot().context.reconnectAttempt).toBe(attempt);
      await vi.advanceTimersByTimeAsync(expectedDelays[attempt]);
      await Promise.resolve();
      await Promise.resolve();
    }

    await waitFor(actor, (snap) => snap.matches('error'));
    expect(actor.getSnapshot().context.reconnectAttempt).toBe(5);
    expect(actor.getSnapshot().context.lastError?.code).toBe('WEBSOCKET_CLOSED');
  });

  it('keeps connected on non-fatal media warnings like SCREEN_SHARE_CANCELLED', async () => {
    const adapter = createFakeAdapter();
    const { actor } = createConnectionHarness({ adapter });
    actor.start();

    actor.send({ type: 'START_SESSION', requestedModalities: ['text'] });
    await waitFor(actor, (snap) => snap.matches('connected'));

    adapter.emit('connectionError', {
      code: 'SCREEN_SHARE_CANCELLED',
      retryable: true,
    });

    expect(actor.getSnapshot().matches('connected')).toBe(true);
    expect(actor.getSnapshot().context.lastMediaWarning?.code).toBe('SCREEN_SHARE_CANCELLED');
  });

  it('recovers from permission error via RETRY_NOW -> requestingPermissions and recoverable token error -> fetchingToken', async () => {
    const requestMediaPermissions = vi
      .fn()
      .mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'))
      .mockResolvedValueOnce({ audioGranted: true, videoGranted: false });

    const apiClient = createFakeApiClient({
      createSession: vi
        .fn()
        .mockRejectedValueOnce(
          new SessionApiError({ code: 'RATE_LIMITED', retryable: true, message: '429' }),
        )
        .mockResolvedValueOnce(makeCreateSessionResponse()),
    });

    const { actor } = createConnectionHarness({
      apiClient,
      requestMediaPermissions,
    });
    actor.start();

    // 1. Permission error -> RETRY_NOW re-runs requestingPermissions -> hits rate limit -> fetchingToken error
    actor.send({ type: 'START_SESSION', requestedModalities: ['text', 'voice'] });
    await waitFor(actor, (snap) => snap.matches('error'));
    expect(actor.getSnapshot().context.lastError?.code).toBe('PERMISSION_DENIED');

    actor.send({ type: 'RETRY_NOW' });
    await waitFor(actor, (snap) => snap.matches('error'));
    expect(requestMediaPermissions).toHaveBeenCalledTimes(2);
    expect(actor.getSnapshot().context.lastError?.code).toBe('TOKEN_FETCH_FAILED');
    expect(actor.getSnapshot().context.lastError?.recoverable).toBe(true);

    // 2. Recoverable token fetch error -> RETRY_NOW goes directly to fetchingToken -> connected
    actor.send({ type: 'RETRY_NOW' });
    await waitFor(actor, (snap) => snap.matches('connected'));
    expect(requestMediaPermissions).toHaveBeenCalledTimes(2);
  });

  it('handles failed audio unlock, failed idle extend, dynamic audioPlaybackChanged, SERVER_SESSION_ENDED, and END_SESSION during reconnecting', async () => {
    const adapter = createFakeAdapter({ canPlaybackAudio: true, unlockResult: false });
    const apiClient = createFakeApiClient({
      extendSession: vi.fn().mockRejectedValueOnce(new Error('extend timeout')),
    });

    const { actor } = createConnectionHarness({ adapter, apiClient });
    actor.start();
    actor.send({ type: 'START_SESSION', requestedModalities: ['text'] });
    await waitFor(actor, (snap) => snap.matches('connected'));

    // audioPlaybackChanged false -> audioLocked -> UNLOCK_AUDIO returns false -> stays audioLocked -> true unlocks
    adapter.emit('audioPlaybackChanged', { canPlaybackAudio: false });
    expect(actor.getSnapshot().matches({ connected: { audioPlayback: 'audioLocked' } })).toBe(true);

    actor.send({ type: 'UNLOCK_AUDIO' });
    await waitFor(actor, (snap) =>
      snap.matches({ connected: { audioPlayback: 'audioLocked' } }),
    );

    adapter.emit('audioPlaybackChanged', { canPlaybackAudio: true });
    expect(actor.getSnapshot().matches({ connected: { audioPlayback: 'audioUnlocked' } })).toBe(true);

    // EXTEND_SESSION error keeps user in idleWarning with idleExtendError
    actor.send({
      type: 'IDLE_WARNING_RECEIVED',
      secondsRemaining: 10,
      expiresAt: '2026-05-01T10:05:00.000Z',
    });
    actor.send({ type: 'EXTEND_SESSION' });
    await waitFor(actor, (snap) =>
      snap.matches({ connected: { activity: 'idleWarning' } }) &&
      snap.context.idleExtendError !== null,
    );

    // END_SESSION while reconnecting cleanly disconnects and calls endSession
    adapter.emit('disconnected', { reason: 'net_loss', willReconnect: false });
    expect(actor.getSnapshot().matches('reconnecting')).toBe(true);
    actor.send({ type: 'END_SESSION', reason: 'user_ended' });
    expect(actor.getSnapshot().matches('disconnected')).toBe(true);
    expect(apiClient.endSession).toHaveBeenCalledWith('sess-test-1', 'user_ended');

    // SERVER_SESSION_ENDED server_shutdown -> fatal error; user_ended -> disconnected
    actor.send({ type: 'START_SESSION', requestedModalities: ['text'] });
    await waitFor(actor, (snap) => snap.matches('connected'));
    adapter.emit('controlEvent', {
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-test-1',
      eventId: 'ev-shutdown',
      seq: 99,
      sentAtMs: 1775037600000,
      type: 'session.ended',
      payload: { reason: 'server_shutdown' },
    });
    expect(actor.getSnapshot().matches('error')).toBe(true);
    expect(actor.getSnapshot().context.lastError?.code).toBe('SERVER_SHUTDOWN');
    expect(actor.getSnapshot().context.lastError?.recoverable).toBe(false);
  });
});

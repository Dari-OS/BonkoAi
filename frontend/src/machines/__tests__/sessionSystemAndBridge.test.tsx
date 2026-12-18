import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor as rtlWaitFor, fireEvent } from '@testing-library/react';
import { createActor, waitFor } from 'xstate';
import {
  PROTOCOL_VERSION,
  WORKFLOW_STEP_ID_VALUES,
  type CreateSessionResponse,
  type ServerControlEvent,
  type TranscriptWireEvent,
  type WorkflowSnapshotPayload,
  type WorkflowStepRuntimeState,
  type WorkflowWireEvent,
} from '@/contracts';
import type { WorkflowStepId } from '@/domain/einzelunternehmen/types';
import type {
  RealtimeSessionAdapter,
  SessionApiClient,
  TransportEvents,
} from '@/adapters/interfaces';
import {
  SessionMachineProvider,
  sessionSystemMachine,
  useAudioPlaybackState,
  useConnectionActor,
  useConnectionStatus,
  useIdleWarningState,
  useSessionActorRef,
  useTurnTakingActor,
  useTurnTakingState,
  type SessionStoreSinks,
} from '../index';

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
      activityDescription: 'Softwareentwicklung',
      tradeCategory: 'freies_gewerbe',
      qualificationProof: 'not_applicable',
      expectedAnnualGrossRevenueEur: 48000,
      expectedAnnualProfitEur: 36000,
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

function createBridgeMockAdapter(canPlaybackAudio = true) {
  const listeners = new Map<keyof TransportEvents, Set<(payload: unknown) => void>>();
  let connected = false;
  let audioOk = canPlaybackAudio;

  const adapter: RealtimeSessionAdapter & {
    emitRaw(event: keyof TransportEvents, payload: unknown): void;
    emit<K extends keyof TransportEvents>(event: K, payload: TransportEvents[K]): void;
    listenerCount(): number;
  } = {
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
        set?.delete(handler as (payload: unknown) => void);
      };
    },
    emit(event, payload) {
      for (const handler of listeners.get(event) ?? []) {
        handler(payload);
      }
    },
    emitRaw(event, payload) {
      for (const handler of listeners.get(event) ?? []) {
        handler(payload);
      }
    },
    listenerCount() {
      let total = 0;
      for (const set of listeners.values()) {
        total += set.size;
      }
      return total;
    },
  };

  return adapter;
}

function createMockApiClient(): SessionApiClient {
  const response: CreateSessionResponse = {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 'sess-sys-1',
    createdAt: '2026-04-01T10:00:00.000Z',
    locale: 'de-AT',
    transport: {
      provider: 'mock',
      wsUrl: 'wss://rtc.example.at',
      roomName: 'room-sys-1',
      participantIdentity: 'user-1',
      token: 'jwt-sys-1',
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
  };

  return {
    createSession: vi.fn(async () => response),
    refreshToken: vi.fn(async () => ({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-sys-1',
      token: 'jwt-sys-2',
      tokenExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      wsUrl: 'wss://rtc.example.at',
      requiresFullResync: false,
    })),
    extendSession: vi.fn(async () => ({
      sessionId: 'sess-sys-1',
      newIdleTimeoutAt: new Date(Date.now() + 600_000).toISOString(),
    })),
    endSession: vi.fn(async () => {}),
    endSessionBeacon: vi.fn(() => true),
  };
}

describe('sessionSystemMachine and transportBridgeActor', () => {
  it('synchronizes connection <-> turnTaking actors, routes all bridge events, validates wire envelopes, and cleans up atomically', async () => {
    const adapter = createBridgeMockAdapter(true);
    const apiClient = createMockApiClient();

    const onTranscriptEvent = vi.fn();
    const onWorkflowEvent = vi.fn();
    const onControlEvent = vi.fn();
    const onVideoAttention = vi.fn();
    const onMediaStateSync = vi.fn();
    const onMalformedWirePayload = vi.fn();
    const onConnectionLostCleanup = vi.fn();

    const sinks: SessionStoreSinks = {
      onTranscriptEvent,
      onWorkflowEvent,
      onControlEvent,
      onVideoAttention,
      onMediaStateSync,
      onMalformedWirePayload,
      onConnectionLostCleanup,
    };

    const sysActor = createActor(sessionSystemMachine, {
      input: {
        apiClient,
        adapter,
        sinks,
        enableTokenAutoRefresh: false,
        jitterFn: () => 0,
        requestMediaPermissions: async () => ({ audioGranted: true, videoGranted: false }),
      },
    });
    sysActor.start();

    const connectionActor = sysActor.system.get('connection');
    const turnTakingActor = sysActor.system.get('turnTaking');
    expect(connectionActor).toBeDefined();
    expect(turnTakingActor).toBeDefined();
    expect(turnTakingActor?.getSnapshot().matches('disabled')).toBe(true);

    sysActor.send({ type: 'START_SESSION', requestedModalities: ['text', 'voice'] });
    await waitFor(connectionActor!, (snap) => snap.matches('connected'));

    // Synchronously unlocked turnTaking upon entering connected
    expect(turnTakingActor?.getSnapshot().matches('idle')).toBe(true);
    expect(adapter.listenerCount()).toBe(13);

    const base = {
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 'sess-sys-1',
      sentAtMs: 1775037600000,
    };

    // Server VAD speech start -> listening -> speech end (hasTranscript) -> thinking
    adapter.emit('controlEvent', {
      ...base,
      eventId: 'ev-1',
      seq: 1,
      type: 'vad.speech_started',
      payload: { turnId: 'turn-voice-1' },
    } satisfies ServerControlEvent);
    expect(turnTakingActor?.getSnapshot().matches('listening')).toBe(true);

    adapter.emit('controlEvent', {
      ...base,
      eventId: 'ev-2',
      seq: 2,
      type: 'vad.speech_ended',
      payload: { turnId: 'turn-voice-1', hasTranscript: true },
    } satisfies ServerControlEvent);
    expect(turnTakingActor?.getSnapshot().matches({ thinking: 'generating' })).toBe(true);

    // Transcript tool call drives thinking.toolExecuting -> thinking.generating
    adapter.emit('transcriptEvent', {
      ...base,
      eventId: 'ev-3',
      seq: 3,
      type: 'transcript.tool_call.upsert',
      payload: {
        itemId: 'item-ai-1',
        turnId: 'turn-ai-1',
        toolCall: {
          toolCallId: 'tc-gisa-1',
          toolName: 'lookup_gisa_trade',
          status: 'running',
          startedAtMs: 1775037601000,
        },
      },
    } satisfies TranscriptWireEvent);
    expect(turnTakingActor?.getSnapshot().matches({ thinking: 'toolExecuting' })).toBe(true);
    expect(onTranscriptEvent).toHaveBeenCalledTimes(1);

    adapter.emit('workflowEvent', {
      ...base,
      eventId: 'ev-4',
      seq: 4,
      type: 'workflow.patch',
      payload: {
        baseVersion: 1,
        newVersion: 2,
        updatedAt: '2026-04-01T10:02:00.000Z',
        factChanges: { tradeCategory: 'freies_gewerbe' },
      },
    } satisfies WorkflowWireEvent);
    expect(onWorkflowEvent).toHaveBeenCalledTimes(1);
    expect(connectionActor?.getSnapshot().context.lastReceivedSeq).toBe(4);

    adapter.emit('transcriptEvent', {
      ...base,
      eventId: 'ev-5',
      seq: 5,
      type: 'transcript.tool_call.upsert',
      payload: {
        itemId: 'item-ai-1',
        turnId: 'turn-ai-1',
        toolCall: {
          toolCallId: 'tc-gisa-1',
          toolName: 'lookup_gisa_trade',
          status: 'succeeded',
          startedAtMs: 1775037601000,
          finishedAtMs: 1775037601500,
        },
      },
    } satisfies TranscriptWireEvent);
    expect(turnTakingActor?.getSnapshot().matches({ thinking: 'generating' })).toBe(true);

    // agent.turn_state speaking -> idle
    adapter.emit('controlEvent', {
      ...base,
      eventId: 'ev-6',
      seq: 6,
      type: 'agent.turn_state',
      payload: { turnId: 'turn-ai-1', state: 'speaking', activeItemId: 'item-ai-1' },
    });
    expect(turnTakingActor?.getSnapshot().matches('speaking')).toBe(true);

    // Video attention & media sync
    adapter.emit('controlEvent', {
      ...base,
      eventId: 'ev-7',
      seq: 7,
      type: 'agent.video_attention',
      payload: { observing: true, source: 'screen', lastProcessedFrameSeq: 9 },
    });
    expect(onVideoAttention).toHaveBeenCalledWith({
      observing: true,
      source: 'screen',
      lastProcessedFrameSeq: 9,
    });

    adapter.emit('localAudioTrackChanged', { stream: null, muted: true });
    adapter.emit('remoteAudioTrackChanged', { stream: null });
    adapter.emit('localVideoTrackChanged', {
      stream: null,
      source: 'screen',
      endedByBrowser: true,
    });
    expect(onMediaStateSync).toHaveBeenCalledTimes(3);

    // Malformed payloads are rejected cleanly without throwing
    adapter.emitRaw('transcriptEvent', { invalid: true });
    adapter.emitRaw('workflowEvent', { seq: -1 });
    adapter.emitRaw('controlEvent', { type: 'unknown' });
    expect(onMalformedWirePayload).toHaveBeenCalledTimes(3);
    expect(onControlEvent).toHaveBeenCalledTimes(4);

    // Generic control send works with monotonic clientSeq
    sysActor.send({
      type: 'SEND_CONTROL',
      control: {
        type: 'mic.mute',
        payload: { muted: true, reason: 'user_toggle' },
      },
    });
    expect(adapter.publishControl).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-sys-1',
        clientSeq: 1,
        type: 'mic.mute',
        payload: { muted: true, reason: 'user_toggle' },
      }),
    );

    // Dropping transport atomically sends CONNECTION_LOST to turnTaking AND stops transportBridge (0 listeners!)
    adapter.emit('disconnected', { reason: 'ws_drop', willReconnect: false });
    expect(connectionActor?.getSnapshot().matches('reconnecting')).toBe(true);
    expect(turnTakingActor?.getSnapshot().matches('disabled')).toBe(true);
    expect(onConnectionLostCleanup).toHaveBeenCalledWith({
      reason: 'ws_drop',
      activeTurnId: 'turn-ai-1',
      activeItemId: 'item-ai-1',
    });
    expect(adapter.listenerCount()).toBe(0);
  });
});

function SessionProbe() {
  const root = useSessionActorRef();
  const connStatus = useConnectionStatus();
  const audioState = useAudioPlaybackState();
  const idleWarning = useIdleWarningState();
  const turnState = useTurnTakingState();
  const connectionActor = useConnectionActor();
  const turnTakingActor = useTurnTakingActor();

  return (
    <div>
      <span data-testid="conn-status">{connStatus}</span>
      <span data-testid="audio-state">{audioState ?? 'none'}</span>
      <span data-testid="idle-warning">
        {idleWarning.isWarning ? String(idleWarning.secondsRemaining) : 'none'}
      </span>
      <span data-testid="turn-state">{turnState}</span>
      <button
        type="button"
        onClick={() => root.send({ type: 'START_SESSION', requestedModalities: ['text'] })}
      >
        Start
      </button>
      <button
        type="button"
        onClick={() => connectionActor.send({ type: 'UNLOCK_AUDIO' })}
      >
        Unlock
      </button>
      <button
        type="button"
        onClick={() =>
          turnTakingActor.send({
            type: 'TEXT_SUBMITTED',
            clientTempId: 'ui-tmp-1',
            text: 'Hallo',
            locale: 'de-AT',
          })
        }
      >
        SendText
      </button>
    </div>
  );
}

describe('SessionMachineContext React provider and hooks', () => {
  it('provides reactive connection and turn-taking selectors to React components', async () => {
    const adapter = createBridgeMockAdapter(false);
    const apiClient = createMockApiClient();

    render(
      <SessionMachineProvider
        input={{
          adapter,
          apiClient,
          enableTokenAutoRefresh: false,
        }}
      >
        <SessionProbe />
      </SessionMachineProvider>,
    );

    expect(screen.getByTestId('conn-status')).toHaveTextContent('disconnected');
    expect(screen.getByTestId('turn-state')).toHaveTextContent('disabled');

    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    await rtlWaitFor(() => {
      expect(screen.getByTestId('conn-status')).toHaveTextContent('connected');
    });
    expect(screen.getByTestId('audio-state')).toHaveTextContent('audioLocked');
    expect(screen.getByTestId('turn-state')).toHaveTextContent('idle');

    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await rtlWaitFor(() => {
      expect(screen.getByTestId('audio-state')).toHaveTextContent('audioUnlocked');
    });

    fireEvent.click(screen.getByRole('button', { name: 'SendText' }));
    expect(screen.getByTestId('turn-state')).toHaveTextContent('thinking');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionApiError } from '@/adapters/interfaces/session-api.client';
import type {
  ConnectTransportParams,
  TransportEvents,
} from '@/adapters/interfaces/realtime-session.adapter';
import {
  CreateSessionResponseSchema,
  ExtendSessionResponseSchema,
  PROTOCOL_VERSION,
  RefreshTokenResponseSchema,
  ServerControlEventSchema,
  TranscriptWireEventSchema,
  WORKFLOW_STEP_ID_VALUES,
  WorkflowWireEventSchema,
  type ClientControlEvent,
  type TranscriptWireEvent,
  type WorkflowWireEvent,
} from '@/contracts';
import { MockRealtimeSessionAdapter } from '../mock-realtime-session.adapter';
import { MockSessionApiClient } from '../mock-session-api.client';
import { createSyntheticAudioStream } from '../synthetic-audio';
import {
  SYNTHETIC_VIDEO_FPS,
  SYNTHETIC_VIDEO_HEIGHT,
  SYNTHETIC_VIDEO_WIDTH,
  createSyntheticVideoStream,
} from '../synthetic-video';

const BASE_CONNECT_PARAMS: ConnectTransportParams = {
  sessionId: 'sess-mock-test',
  wsUrl: 'wss://mock.bonko.local/rtc',
  token: 'mock-jwt-token',
  roomName: 'bonko-room-test',
  participantIdentity: 'founder-test',
  enableMic: true,
};

function makeClientEnvelope<TType extends ClientControlEvent['type']>(
  type: TType,
  payload: Extract<ClientControlEvent, { type: TType }>['payload'],
  seq = 1,
): Extract<ClientControlEvent, { type: TType }> {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: BASE_CONNECT_PARAMS.sessionId,
    commandId: `cmd-${seq}`,
    clientSeq: seq,
    sentAtMs: Date.now(),
    type,
    payload,
  } as Extract<ClientControlEvent, { type: TType }>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('synthetic-audio', () => {
  it('falls back cleanly in jsdom when AudioContext is unavailable', () => {
    const handle = createSyntheticAudioStream({ role: 'ai_speech' });

    expect(handle.isFallback).toBe(true);
    expect(handle.role).toBe('ai_speech');
    expect(handle.isSpeaking()).toBe(false);

    handle.startSpeakingEnvelope();
    expect(handle.isSpeaking()).toBe(true);

    handle.setMuted(true);
    expect(handle.isMuted()).toBe(true);
    expect(handle.isSpeaking()).toBe(false);

    handle.setMuted(false);
    expect(handle.isSpeaking()).toBe(true);

    handle.stopSpeakingEnvelope();
    expect(handle.isSpeaking()).toBe(false);

    handle.dispose();
    handle.dispose();
  });

  it('wires 135Hz/210Hz oscillators, 900Hz bandpass filter, 4.5Hz LFO envelope, and MediaStream destination when Web Audio API exists', () => {
    const createdOscillators: Array<{
      type: OscillatorType;
      frequency: { value: number };
      detune: { value: number };
      connect: ReturnType<typeof vi.fn>;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];
    const createdGains: Array<{
      gain: {
        value: number;
        cancelScheduledValues: ReturnType<typeof vi.fn>;
        setTargetAtTime: ReturnType<typeof vi.fn>;
        setValueAtTime: ReturnType<typeof vi.fn>;
      };
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];
    const createdFilters: Array<{
      type: BiquadFilterType;
      frequency: { value: number };
      Q: { value: number };
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }> = [];

    const mockTrack = { enabled: true, stop: vi.fn() };
    const mockStream = {
      getTracks: () => [mockTrack],
      getAudioTracks: () => [mockTrack],
    } as unknown as MediaStream;

    const mockDestination = {
      stream: mockStream,
      disconnect: vi.fn(),
    };

    const mockAudioContext = {
      state: 'running' as AudioContextState,
      currentTime: 1.5,
      sampleRate: 48000,
      destination: { mockedDestination: true },
      resume: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      createOscillator: vi.fn(() => {
        const osc = {
          type: 'sine' as OscillatorType,
          frequency: { value: 0 },
          detune: { value: 0 },
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          disconnect: vi.fn(),
        };
        createdOscillators.push(osc);
        return osc;
      }),
      createGain: vi.fn(() => {
        const gainNode = {
          gain: {
            value: 1,
            cancelScheduledValues: vi.fn(),
            setTargetAtTime: vi.fn(),
            setValueAtTime: vi.fn(),
          },
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        createdGains.push(gainNode);
        return gainNode;
      }),
      createBiquadFilter: vi.fn(() => {
        const filter = {
          type: 'lowpass' as BiquadFilterType,
          frequency: { value: 0 },
          Q: { value: 1 },
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
        createdFilters.push(filter);
        return filter;
      }),
      createBuffer: vi.fn((_channels: number, length: number) => ({
        getChannelData: () => new Float32Array(length),
      })),
      createBufferSource: vi.fn(() => ({
        buffer: null,
        loop: false,
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        disconnect: vi.fn(),
      })),
      createMediaStreamDestination: vi.fn(() => mockDestination),
    };

    const handle = createSyntheticAudioStream({
      role: 'user_mic',
      audioContext: mockAudioContext as unknown as AudioContext,
    });

    expect(handle.isFallback).toBe(false);
    expect(handle.stream).toBe(mockStream);

    // 2 formant oscillators (135Hz, 210Hz) + 1 4.5Hz LFO
    expect(createdOscillators).toHaveLength(3);
    expect(createdOscillators[0].frequency.value).toBe(135);
    expect(createdOscillators[1].frequency.value).toBe(210);
    expect(createdOscillators[2].frequency.value).toBe(4.5);

    expect(createdFilters).toHaveLength(1);
    expect(createdFilters[0].type).toBe('bandpass');
    expect(createdFilters[0].frequency.value).toBe(900);

    // Never connected directly to AudioContext.destination
    for (const gainNode of createdGains) {
      expect(gainNode.connect).not.toHaveBeenCalledWith(mockAudioContext.destination);
    }

    handle.startSpeakingEnvelope();
    expect(handle.isSpeaking()).toBe(true);
    // envelopeGain (index 3) and lfoDepthGain (index 4) modulated on start
    expect(createdGains[3].gain.setTargetAtTime).toHaveBeenCalled();
    expect(createdGains[4].gain.setTargetAtTime).toHaveBeenCalled();

    handle.stopSpeakingEnvelope();
    expect(handle.isSpeaking()).toBe(false);
    // Both envelopeGain and lfoDepthGain explicitly zeroed so LFO never leaks audio
    expect(createdGains[3].gain.setValueAtTime).toHaveBeenCalledWith(0, 1.5);
    expect(createdGains[4].gain.setValueAtTime).toHaveBeenCalledWith(0, 1.5);

    handle.dispose();
    expect(mockTrack.stop).toHaveBeenCalledTimes(1);
    // External AudioContext is not closed by handle disposal
    expect(mockAudioContext.close).not.toHaveBeenCalled();
  });
});

describe('synthetic-video', () => {
  it('falls back safely in jsdom and maintains frame counts and pause state', () => {
    const handle = createSyntheticVideoStream({ source: 'screen' });
    expect(handle.isFallback).toBe(true);
    expect(handle.width).toBe(SYNTHETIC_VIDEO_WIDTH);
    expect(handle.height).toBe(SYNTHETIC_VIDEO_HEIGHT);
    expect(handle.fps).toBe(SYNTHETIC_VIDEO_FPS);
    expect(handle.getFrameCount()).toBe(1);

    handle.renderFrame();
    expect(handle.getFrameCount()).toBe(2);

    handle.setPaused(true);
    expect(handle.isPaused()).toBe(true);

    handle.dispose();
  });

  it('draws Austrian USP/Verf24 & GISA forms without em dashes and exports captureStream(2)', () => {
    const drawnTexts: string[] = [];
    const mockCtx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      fillRect: vi.fn(),
      fillText: vi.fn((text: string) => {
        drawnTexts.push(text);
      }),
      stroke: vi.fn(),
      fill: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
      rect: vi.fn(),
      roundRect: vi.fn(),
      setLineDash: vi.fn(),
    };

    const mockTrack = { enabled: true, stop: vi.fn() };
    const mockStream = {
      getTracks: () => [mockTrack],
      getVideoTracks: () => [mockTrack],
    } as unknown as MediaStream;

    const captureStreamMock = vi.fn(() => mockStream);
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
      const el = originalCreateElement(tagName);
      if (tagName === 'canvas') {
        Object.defineProperty(el, 'getContext', {
          value: () => mockCtx,
        });
        Object.defineProperty(el, 'captureStream', {
          value: captureStreamMock,
        });
      }
      return el;
    });

    const screenHandle = createSyntheticVideoStream({ source: 'screen' });
    expect(screenHandle.isFallback).toBe(false);
    expect(captureStreamMock).toHaveBeenCalledWith(2);
    expect(screenHandle.stream).toBe(mockStream);
    expect(drawnTexts.some((t) => t.includes('Verf 24'))).toBe(true);

    screenHandle.setDocumentKind('gisa_auszug');
    expect(drawnTexts.some((t) => t.includes('GISA'))).toBe(true);

    screenHandle.setPaused(true);
    expect(mockTrack.enabled).toBe(false);

    const cameraHandle = createSyntheticVideoStream({ source: 'camera' });
    expect(drawnTexts.some((t) => t.includes('Mock Camera'))).toBe(true);

    for (const line of drawnTexts) {
      expect(line).not.toContain('\u2014');
    }

    screenHandle.dispose();
    cameraHandle.dispose();
    expect(mockTrack.stop).toHaveBeenCalled();
  });
});

describe('MockSessionApiClient', () => {
  it('creates valid 2026 workflow sessions, refreshes tokens, extends timeouts, and tracks beacons', async () => {
    const client = new MockSessionApiClient({ latencyMs: 0 });

    const created = await client.createSession({
      locale: 'de-AT',
      clientVersion: '0.1.0',
      requestedModalities: ['text', 'voice', 'screen'],
    });

    expect(() => CreateSessionResponseSchema.parse(created)).not.toThrow();
    expect(created.transport.provider).toBe('mock');
    expect(created.initialWorkflow.facts.rulesYear).toBe(2026);
    expect(Object.keys(created.initialWorkflow.steps)).toHaveLength(
      WORKFLOW_STEP_ID_VALUES.length,
    );

    client.requiresFullResyncNextRefresh = true;
    const refreshed = await client.refreshToken(created.sessionId, {
      reason: 'reconnect',
      resumeFromSeq: 12,
    });
    expect(() => RefreshTokenResponseSchema.parse(refreshed)).not.toThrow();
    expect(refreshed.requiresFullResync).toBe(true);

    const extended = await client.extendSession(created.sessionId, {
      extendBySec: 300,
    });
    expect(() => ExtendSessionResponseSchema.parse(extended)).not.toThrow();

    await client.endSession(created.sessionId, 'user_ended');
    expect(client.endSessionBeacon(created.sessionId, 'idle_timeout')).toBe(true);
    expect(client.endSessionBeacon('')).toBe(false);

    expect(client.getEndedSessions()).toHaveLength(2);
    expect(client.getEndedSessions()[0].viaBeacon).toBe(false);
    expect(client.getEndedSessions()[1].viaBeacon).toBe(true);
  });

  it('injects one-shot API faults and respects AbortSignal cancellation', async () => {
    const client = new MockSessionApiClient({
      latencyMs: 0,
      failNextCreateWith: 'RATE_LIMITED',
      failNextRefreshWith: 'TOKEN_EXPIRED',
      failNextExtendWith: 'INTERNAL_ERROR',
    });

    await expect(
      client.createSession({
        locale: 'en',
        clientVersion: '0.1.0',
        requestedModalities: ['text'],
      }),
    ).rejects.toMatchObject({
      name: 'SessionApiError',
      code: 'RATE_LIMITED',
      retryable: true,
      retryAfterMs: 1500,
    });

    // Retry succeeds after one-shot fault clears
    const created = await client.createSession({
      locale: 'en',
      clientVersion: '0.1.0',
      requestedModalities: ['text'],
    });
    expect(created.locale).toBe('en');

    await expect(
      client.refreshToken(created.sessionId, {
        reason: 'expiring_soon',
        resumeFromSeq: 0,
      }),
    ).rejects.toBeInstanceOf(SessionApiError);

    await expect(
      client.extendSession(created.sessionId, { extendBySec: 120 }),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR', retryable: true });

    const abortController = new AbortController();
    abortController.abort();
    await expect(
      client.createSession(
        {
          locale: 'de-AT',
          clientVersion: '0.1.0',
          requestedModalities: ['text'],
        },
        abortController.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('MockRealtimeSessionAdapter', () => {
  it('handles connect/disconnect, mutually exclusive camera/screen share, pause, and device switching', async () => {
    const adapter = new MockRealtimeSessionAdapter({ latencyMs: 0 });
    const events: string[] = [];

    adapter.on('connected', ({ roomName }) => events.push(`connected:${roomName}`));
    adapter.on('disconnected', ({ reason }) => events.push(`disconnected:${reason}`));
    adapter.on('localVideoTrackChanged', ({ source }) =>
      events.push(`video:${source}`),
    );

    expect(adapter.isConnected()).toBe(false);
    await adapter.connect(BASE_CONNECT_PARAMS);
    expect(adapter.isConnected()).toBe(true);
    expect(adapter.canPlaybackAudio()).toBe(true);

    await adapter.setCameraEnabled(true);
    await adapter.setScreenShareEnabled(true, { maxFps: 2, contentHint: 'text' });
    await adapter.setVisionPaused(true);
    expect(adapter.isVisionPaused()).toBe(true);

    await adapter.setScreenShareEnabled(false);
    await adapter.switchDevice('audiooutput', 'speaker-2');
    expect(adapter.getSelectedDevice('audiooutput')).toBe('speaker-2');

    await adapter.disconnect('user_ended');
    expect(adapter.isConnected()).toBe(false);
    expect(events).toEqual([
      'connected:bonko-room-test',
      'video:camera',
      'video:screen',
      'video:off',
      'video:off',
      'disconnected:user_ended',
    ]);
  });

  it('streams AI tokens on text.send and truncates at exact spoken character offset on turn.interrupt', async () => {
    const adapter = new MockRealtimeSessionAdapter({
      latencyMs: 0,
      streamTokenIntervalMs: 8,
      locale: 'de-AT',
    });
    const transcriptEvents: TranscriptWireEvent[] = [];
    const controlEvents: TransportEvents['controlEvent'][] = [];

    adapter.on('transcriptEvent', (evt) => {
      TranscriptWireEventSchema.parse(evt);
      transcriptEvents.push(evt);
    });
    adapter.on('controlEvent', (evt) => {
      ServerControlEventSchema.parse(evt);
      controlEvents.push(evt);
    });

    await adapter.connect(BASE_CONNECT_PARAMS);

    await adapter.publishControl(
      makeClientEnvelope('text.send', {
        clientTempId: 'temp-1',
        text: 'Was gilt bei SVS Kleinunternehmer?',
        locale: 'de-AT',
        interruptActiveTurn: false,
      }),
    );

    // Wait for a couple of delta chunks to arrive while AI is speaking
    await new Promise((resolve) => setTimeout(resolve, 26));

    const speakingState = controlEvents.find(
      (e) => e.type === 'agent.turn_state' && e.payload.state === 'speaking',
    );
    expect(speakingState).toBeDefined();
    expect(adapter.isAiAudioSpeaking()).toBe(true);

    const deltasBeforeInterrupt = transcriptEvents.filter(
      (e): e is Extract<TranscriptWireEvent, { type: 'transcript.item.delta' }> =>
        e.type === 'transcript.item.delta',
    );
    expect(deltasBeforeInterrupt.length).toBeGreaterThan(0);

    const expectedSpokenText = deltasBeforeInterrupt
      .map((d) => d.payload.deltaText)
      .join('');
    const targetTurnId = deltasBeforeInterrupt[0].payload.turnId;
    const targetItemId = deltasBeforeInterrupt[0].payload.itemId;

    await adapter.publishControl(
      makeClientEnvelope(
        'turn.interrupt',
        {
          targetTurnId,
          targetItemId,
          trigger: 'manual_button',
          clientAudioPlaybackMs: 420,
        },
        2,
      ),
    );

    // Audio envelope must halt immediately
    expect(adapter.isAiAudioSpeaking()).toBe(false);

    const interrupted = transcriptEvents.find(
      (
        e,
      ): e is Extract<TranscriptWireEvent, { type: 'transcript.item.interrupted' }> =>
        e.type === 'transcript.item.interrupted',
    );
    expect(interrupted).toBeDefined();
    expect(interrupted?.payload.reason).toBe('manual_stop');
    expect(interrupted?.payload.interruptedAtChar).toBe(expectedSpokenText.length);
    expect(interrupted?.payload.truncatedText).toBe(expectedSpokenText);
    expect(interrupted?.payload.interruptedAtAudioMs).toBe(420);

    // Confirm no further deltas leak after interrupt
    const countAfterInterrupt = transcriptEvents.length;
    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(transcriptEvents).toHaveLength(countAfterInterrupt);

    await adapter.disconnect();
  });

  it('replays missed seq envelopes cleanly via ring buffer after simulateNetworkDrop and resumeFromSeq reconnect', async () => {
    const adapter = new MockRealtimeSessionAdapter({
      latencyMs: 0,
      autoRespondToText: false,
    });
    const receivedSeqs: number[] = [];

    adapter.on('transcriptEvent', (evt) => receivedSeqs.push(evt.seq));
    adapter.on('workflowEvent', (evt) => receivedSeqs.push(evt.seq));
    adapter.on('controlEvent', (evt) => receivedSeqs.push(evt.seq));

    await adapter.connect(BASE_CONNECT_PARAMS);

    await adapter.publishControl(
      makeClientEnvelope('text.send', {
        clientTempId: 'temp-before-drop',
        text: 'Hallo',
        locale: 'de-AT',
        interruptActiveTurn: false,
      }),
    );

    expect(receivedSeqs).toEqual([1]);
    const lastSeenSeq = adapter.getLastDeliveredSeq();
    expect(lastSeenSeq).toBe(1);

    // Simulate network drop with manual reconnect (recoverAfterMs=0) + 3 missed events
    adapter.simulateNetworkDrop(0, 3);
    expect(adapter.isConnected()).toBe(false);
    expect(adapter.getServerSeq()).toBe(4);
    expect(receivedSeqs).toEqual([1]);

    // Reconnect passing resumeFromSeq
    await adapter.connect({
      ...BASE_CONNECT_PARAMS,
      resumeFromSeq: lastSeenSeq,
    });

    expect(adapter.isConnected()).toBe(true);
    expect(receivedSeqs).toEqual([1, 2, 3, 4]);

    // Also verify timer-based automatic recovery replays missed events
    adapter.simulateNetworkDrop(15, 2);
    expect(adapter.isConnected()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(adapter.isConnected()).toBe(true);
    expect(receivedSeqs).toEqual([1, 2, 3, 4, 5, 6]);

    await adapter.disconnect();
  });

  it('handles workflow.fact_override, OCC VERSION_CONFLICT rejection, step_acknowledge, and resync_request', async () => {
    const adapter = new MockRealtimeSessionAdapter({ latencyMs: 0 });
    const workflowEvents: WorkflowWireEvent[] = [];

    adapter.on('workflowEvent', (evt) => {
      WorkflowWireEventSchema.parse(evt);
      workflowEvents.push(evt);
    });

    await adapter.connect(BASE_CONNECT_PARAMS);

    // Valid override v1 -> v2
    await adapter.publishControl(
      makeClientEnvelope('workflow.fact_override', {
        mutationId: 'mut-1',
        baseVersion: 1,
        changes: { expectedAnnualGrossRevenueEur: 42000, vatRegime: 'kleinunternehmer' },
        lockFacts: true,
      }),
    );

    expect(workflowEvents[0].type).toBe('workflow.patch');
    if (workflowEvents[0].type === 'workflow.patch') {
      expect(workflowEvents[0].payload.newVersion).toBe(2);
    }
    expect(adapter.getWorkflowSnapshot().userLockedFacts).toContain(
      'expectedAnnualGrossRevenueEur',
    );

    // Arm OCC conflict -> bumps authoritative version to 3 and rejects stale client mutation
    adapter.simulateWorkflowConflict();

    await adapter.publishControl(
      makeClientEnvelope(
        'workflow.fact_override',
        {
          mutationId: 'mut-2',
          baseVersion: 2,
          changes: { plansEmployees: true },
          lockFacts: true,
        },
        2,
      ),
    );

    const rejected = workflowEvents[1];
    expect(rejected.type).toBe('workflow.mutation_rejected');
    if (rejected.type === 'workflow.mutation_rejected') {
      expect(rejected.payload.mutationId).toBe('mut-2');
      expect(rejected.payload.reason).toBe('VERSION_CONFLICT');
      expect(rejected.payload.authoritativeSnapshot.version).toBe(3);
    }

    // Retry with authoritative version 3 succeeds via step_acknowledge
    await adapter.publishControl(
      makeClientEnvelope(
        'workflow.step_acknowledge',
        {
          mutationId: 'mut-3',
          baseVersion: 3,
          stepId: 'gewerbeanmeldung_gisa',
          targetStatus: 'async_waiting',
          referenceNumber: 'GISA-38492014',
        },
        3,
      ),
    );

    const ackPatch = workflowEvents[2];
    expect(ackPatch.type).toBe('workflow.patch');
    if (ackPatch.type === 'workflow.patch') {
      expect(ackPatch.payload.newVersion).toBe(4);
      expect(ackPatch.payload.stepChanges?.[0].waitMetadata?.referenceNumber).toBe(
        'GISA-38492014',
      );
    }

    await adapter.publishControl(
      makeClientEnvelope('workflow.resync_request', { lastKnownVersion: 1 }, 4),
    );
    expect(workflowEvents[3].type).toBe('workflow.snapshot');
    if (workflowEvents[3].type === 'workflow.snapshot') {
      expect(workflowEvents[3].payload.version).toBe(4);
    }

    await adapter.disconnect();
  });

  it('simulates permission denial, autoplay lock/unlock, idle warning, hardware unplug, PTT, and malformed wire guards', async () => {
    const adapter = new MockRealtimeSessionAdapter({
      latencyMs: 0,
      autoRespondToText: false,
    });
    const errors: TransportEvents['connectionError'][] = [];
    const playbackEvents: boolean[] = [];
    const videoEvents: TransportEvents['localVideoTrackChanged'][] = [];
    const controls: TransportEvents['controlEvent'][] = [];
    const malformed: TransportEvents['malformedWirePayload'][] = [];

    adapter.on('connectionError', (e) => errors.push(e));
    adapter.on('audioPlaybackChanged', ({ canPlaybackAudio }) =>
      playbackEvents.push(canPlaybackAudio),
    );
    adapter.on('localVideoTrackChanged', (v) => videoEvents.push(v));
    adapter.on('controlEvent', (c) => controls.push(c));
    adapter.on('malformedWirePayload', (m) => malformed.push(m));

    await adapter.connect(BASE_CONNECT_PARAMS);

    adapter.simulatePermissionDenied('mic');
    expect(errors[0].code).toBe('PERMISSION_DENIED');

    adapter.simulateAutoplayBlocked();
    expect(adapter.canPlaybackAudio()).toBe(false);
    expect(playbackEvents.at(-1)).toBe(false);
    await expect(adapter.unlockAudioPlayback()).resolves.toBe(true);
    expect(adapter.canPlaybackAudio()).toBe(true);

    adapter.simulateIdleWarning(10);
    expect(
      controls.some(
        (c) => c.type === 'session.idle_warning' && c.payload.secondsRemaining === 10,
      ),
    ).toBe(true);

    await adapter.setCameraEnabled(true);
    adapter.simulateHardwareUnplug('camera');
    expect(videoEvents.at(-1)).toEqual({
      stream: null,
      source: 'off',
      endedByBrowser: true,
    });

    await adapter.publishControl(
      makeClientEnvelope('mic.ptt_start', { clientTurnId: 'ptt-1' }),
    );
    await adapter.publishControl(
      makeClientEnvelope('mic.ptt_end', { clientTurnId: 'ptt-1', holdDurationMs: 450 }),
    );
    expect(
      controls.some(
        (c) => c.type === 'vad.speech_ended' && c.payload.hasTranscript === true,
      ),
    ).toBe(true);

    // Malformed event triggers malformedWirePayload without throwing
    adapter.emitWireTranscript({ invalid: true } as unknown as TranscriptWireEvent);
    expect(malformed).toHaveLength(1);

    // video.state_changed emits agent.video_attention
    await adapter.publishControl(
      makeClientEnvelope(
        'video.state_changed',
        {
          mode: 'screen',
          paused: false,
          targetFps: 2,
          width: 1280,
          height: 720,
          reason: 'user_action',
        },
        2,
      ),
    );
    expect(
      controls.some(
        (c) =>
          c.type === 'agent.video_attention' &&
          c.payload.observing === true &&
          c.payload.source === 'screen',
      ),
    ).toBe(true);

    // text.send with interruptActiveTurn interrupts an externally emitted streaming AI item
    adapter.emitWireTranscript({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: BASE_CONNECT_PARAMS.sessionId,
      eventId: 'ext-1',
      seq: 100,
      sentAtMs: Date.now(),
      type: 'transcript.item.upsert',
      payload: {
        itemId: 'ext-ai-1',
        turnId: 'ext-turn-1',
        revision: 1,
        timestampMs: Date.now(),
        role: 'assistant',
        modality: 'voice',
        status: 'streaming',
        text: 'Hallo Gruender',
      },
    });
    adapter.emitWireControl({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: BASE_CONNECT_PARAMS.sessionId,
      eventId: 'ext-2',
      seq: 101,
      sentAtMs: Date.now(),
      type: 'agent.turn_state',
      payload: { turnId: 'ext-turn-1', state: 'speaking', activeItemId: 'ext-ai-1' },
    });
    expect(adapter.isAiAudioSpeaking()).toBe(true);

    const interruptedEvents: TranscriptWireEvent[] = [];
    adapter.on('transcriptEvent', (evt) => {
      if (evt.type === 'transcript.item.interrupted') {
        interruptedEvents.push(evt);
      }
    });

    await adapter.publishControl(
      makeClientEnvelope(
        'text.send',
        {
          clientTempId: 'temp-override',
          text: 'Stop und pruefe Verf 24',
          locale: 'de-AT',
          interruptActiveTurn: true,
        },
        3,
      ),
    );

    expect(adapter.isAiAudioSpeaking()).toBe(false);
    expect(interruptedEvents).toHaveLength(1);
    if (interruptedEvents[0].type === 'transcript.item.interrupted') {
      expect(interruptedEvents[0].payload.reason).toBe('text_override');
      expect(interruptedEvents[0].payload.interruptedAtChar).toBe('Hallo Gruender'.length);
    }

    const unregister = adapter.registerRpcHandler('ping', (p) => `pong:${p}`);
    await expect(adapter.invokeRpc('ping', 'ok')).resolves.toBe('pong:ok');
    unregister();

    await adapter.disconnect();
  });
});

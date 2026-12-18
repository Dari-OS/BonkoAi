import type {
  ConnectTransportParams,
  ConnectionErrorCode,
  FrameMetadata,
  RealtimeSessionAdapter,
  RpcHandler,
  ScreenShareOptions,
  TransportEvents,
} from '@/adapters/interfaces/realtime-session.adapter';
import {
  PROTOCOL_VERSION,
  ServerControlEventSchema,
  TranscriptWireEventSchema,
  WorkflowWireEventSchema,
  DATA_TOPICS,
  type AppLocale,
  type ClientControlEvent,
  type InterruptionReason,
  type ServerControlEvent,
  type TranscriptWireEvent,
  type WorkflowPatchPayload,
  type WorkflowSnapshotPayload,
  type WorkflowStepRuntimeState,
  type WorkflowWireEvent,
} from '@/contracts';
import type { WorkflowStepId } from '@/domain/einzelunternehmen/types';
import { createSeededInitialWorkflowSnapshot } from './mock-session-api.client';
import {
  createSyntheticAudioStream,
  type SyntheticAudioStreamHandle,
} from './synthetic-audio';
import {
  createSyntheticVideoStream,
  type SyntheticVideoStreamHandle,
} from './synthetic-video';

export type MockConnectParams = ConnectTransportParams & {
  readonly resumeFromSeq?: number;
};

export type MockWireEvent =
  | { readonly topic: 'transcript'; readonly event: TranscriptWireEvent }
  | { readonly topic: 'workflow'; readonly event: WorkflowWireEvent }
  | { readonly topic: 'control'; readonly event: ServerControlEvent };

export interface MockRealtimeAdapterOptions {
  readonly latencyMs?: number;
  readonly streamTokenIntervalMs?: number;
  readonly locale?: AppLocale;
  readonly autoRespondToText?: boolean;
  readonly maxReplayBufferSize?: number;
  readonly initialWorkflow?: WorkflowSnapshotPayload;
}

interface TrackedTranscriptItem {
  readonly itemId: string;
  readonly turnId: string;
  readonly role: 'user' | 'assistant' | 'system';
  revision: number;
  text: string;
  status: 'interim' | 'streaming' | 'final' | 'interrupted' | 'failed';
  lastAudioEndMs?: number;
}

interface ActiveAiTurn {
  readonly turnId: string;
  readonly itemId: string;
  timerId: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_REPLAY_BUFFER_SIZE = 500;

function mapTriggerToInterruptionReason(
  trigger:
    | 'manual_button'
    | 'keyboard_shortcut'
    | 'text_submit'
    | 'ptt_start'
    | 'client_vad',
): InterruptionReason {
  switch (trigger) {
    case 'manual_button':
    case 'keyboard_shortcut':
      return 'manual_stop';
    case 'text_submit':
      return 'text_override';
    case 'ptt_start':
    case 'client_vad':
      return 'user_barge_in';
  }
}

function splitIntoStreamChunks(text: string): readonly string[] {
  const words = text.split(' ');
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += 2) {
    const slice = words.slice(i, i + 2).join(' ');
    const needsTrailingSpace = i + 2 < words.length;
    chunks.push(needsTrailingSpace ? `${slice} ` : slice);
  }
  return chunks.length > 0 ? chunks : [text];
}

function buildAutoReplyText(userText: string, locale: AppLocale): string {
  const normalized = userText.toLowerCase();
  if (locale === 'en') {
    if (normalized.includes('svs') || normalized.includes('6613')) {
      return 'With expected annual profit up to 6,613.20 EUR, you may apply for the SVS Kleinunternehmer exemption while keeping the mandatory accident insurance of 12.95 EUR per month.';
    }
    if (normalized.includes('verf') || normalized.includes('finanz')) {
      return 'Understood. Please submit questionnaire Verf 24 via FinanzOnline within one month of starting your sole proprietorship and activate Databox notifications.';
    }
    return 'Understood. I have noted your Austrian sole proprietorship details and checked the active founding plan steps.';
  }

  if (normalized.includes('svs') || normalized.includes('kleinunternehmer')) {
    return 'Verstanden. Unter 55.000 EUR Umsatz und 6.613,20 EUR Gewinn pruefen wir die SVS-Ausnahme, wobei die Unfallversicherung mit 12,95 EUR pro Monat Pflicht bleibt.';
  }
  if (normalized.includes('verf') || normalized.includes('finanz')) {
    return 'Alles klar. Den Fragebogen Verf 24 reichen Sie binnen einem Monat ab Taetigkeitsbeginn elektronisch ueber FinanzOnline oder USP eGruendung ein.';
  }
  return 'Verstanden. Ich habe Ihre Angaben fuer das oesterreichische Einzelunternehmen aufgenommen und gleiche die naechsten Gruendungsschritte ab.';
}

async function waitMs(ms: number): Promise<void> {
  if (ms <= 0) {
    return;
  }
  await new Promise<void>((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

export class MockRealtimeSessionAdapter implements RealtimeSessionAdapter {
  private latencyMs: number;
  private streamTokenIntervalMs: number;
  private locale: AppLocale;
  private autoRespondToText: boolean;
  private readonly maxReplayBufferSize: number;

  private connected = false;
  private sessionId = 'mock-sess-0';
  private roomName = 'bonko-room-mock';
  private playbackAllowed = true;
  private micMuted = false;
  private visionPaused = false;

  private serverSeq = 0;
  private lastDeliveredSeq = 0;
  private eventCounter = 0;
  private turnCounter = 0;
  private itemCounter = 0;
  private pendingDropRecoverySessionId: string | null = null;
  private dropRecoveryTimerId: ReturnType<typeof setTimeout> | null = null;

  private workflowConflictArmed = false;
  private workflowSnapshot: WorkflowSnapshotPayload;

  private userMicHandle: SyntheticAudioStreamHandle | null = null;
  private aiAudioHandle: SyntheticAudioStreamHandle | null = null;
  private videoHandle: SyntheticVideoStreamHandle | null = null;

  private activeAiTurn: ActiveAiTurn | null = null;
  private readonly trackedItems = new Map<string, TrackedTranscriptItem>();
  private readonly replayBuffer: MockWireEvent[] = [];
  private readonly publishedControls: ClientControlEvent[] = [];
  private readonly rpcHandlers = new Map<string, RpcHandler>();
  private readonly selectedDevices = new Map<
    'audioinput' | 'videoinput' | 'audiooutput',
    string
  >();

  private lastSentFrame: {
    readonly byteLength: number;
    readonly metadata: FrameMetadata;
  } | null = null;

  private readonly listeners: {
    [K in keyof TransportEvents]?: Set<(payload: TransportEvents[K]) => void>;
  } = {};

  constructor(options: MockRealtimeAdapterOptions = {}) {
    this.latencyMs = Math.max(0, options.latencyMs ?? 150);
    this.streamTokenIntervalMs = Math.max(1, options.streamTokenIntervalMs ?? 30);
    this.locale = options.locale ?? 'de-AT';
    this.autoRespondToText = options.autoRespondToText ?? true;
    this.maxReplayBufferSize = Math.max(10, options.maxReplayBufferSize ?? DEFAULT_REPLAY_BUFFER_SIZE);
    this.workflowSnapshot = options.initialWorkflow ?? createSeededInitialWorkflowSnapshot();
  }

  setLatencyMs(ms: number): void {
    this.latencyMs = Math.max(0, ms);
  }

  setStreamTokenIntervalMs(ms: number): void {
    this.streamTokenIntervalMs = Math.max(1, ms);
  }

  setAutoRespondToText(enabled: boolean): void {
    this.autoRespondToText = enabled;
  }

  setLocale(locale: AppLocale): void {
    this.locale = locale;
  }

  setWorkflowSnapshot(snapshot: WorkflowSnapshotPayload): void {
    this.workflowSnapshot = snapshot;
  }

  getWorkflowSnapshot(): WorkflowSnapshotPayload {
    return this.workflowSnapshot;
  }

  getPublishedControls(): readonly ClientControlEvent[] {
    return this.publishedControls;
  }

  getReplayBuffer(): readonly MockWireEvent[] {
    return this.replayBuffer;
  }

  getServerSeq(): number {
    return this.serverSeq;
  }

  getLastDeliveredSeq(): number {
    return this.lastDeliveredSeq;
  }

  getSelectedDevice(kind: 'audioinput' | 'videoinput' | 'audiooutput'): string | undefined {
    return this.selectedDevices.get(kind);
  }

  getLastSentFrame(): { readonly byteLength: number; readonly metadata: FrameMetadata } | null {
    return this.lastSentFrame;
  }

  isAiAudioSpeaking(): boolean {
    return this.aiAudioHandle?.isSpeaking() ?? false;
  }

  isVisionPaused(): boolean {
    return this.visionPaused;
  }

  setAiSpeakingAudio(speaking: boolean): void {
    if (!this.aiAudioHandle) {
      return;
    }
    if (speaking) {
      this.aiAudioHandle.startSpeakingEnvelope();
    } else {
      this.aiAudioHandle.stopSpeakingEnvelope();
    }
  }

  async connect(params: MockConnectParams): Promise<void> {
    this.clearDropRecoveryTimer();
    await waitMs(this.latencyMs);

    const isSameSession = this.sessionId === params.sessionId;
    if (!isSameSession) {
      this.replayBuffer.length = 0;
      this.trackedItems.clear();
      this.serverSeq = 0;
      this.lastDeliveredSeq = 0;
      this.pendingDropRecoverySessionId = null;
    }

    this.sessionId = params.sessionId;
    this.roomName = params.roomName;
    this.connected = true;

    if (!this.aiAudioHandle) {
      this.aiAudioHandle = createSyntheticAudioStream({ role: 'ai_speech' });
    }
    this.emitTransport('remoteAudioTrackChanged', { stream: this.aiAudioHandle.stream });

    if (params.enableMic) {
      if (!this.userMicHandle) {
        this.userMicHandle = createSyntheticAudioStream({ role: 'user_mic' });
      }
      this.micMuted = false;
      this.userMicHandle.setMuted(false);
      this.emitTransport('localAudioTrackChanged', {
        stream: this.userMicHandle.stream,
        muted: false,
      });
    } else {
      this.micMuted = true;
      this.emitTransport('localAudioTrackChanged', {
        stream: null,
        muted: true,
      });
    }

    if (params.micDeviceId) {
      this.selectedDevices.set('audioinput', params.micDeviceId);
    }
    if (params.cameraDeviceId) {
      this.selectedDevices.set('videoinput', params.cameraDeviceId);
    }

    this.emitTransport('audioPlaybackChanged', {
      canPlaybackAudio: this.playbackAllowed,
    });
    this.emitTransport('connected', { roomName: this.roomName });

    if (params.resumeFromSeq !== undefined) {
      this.replayFromSeq(params.resumeFromSeq);
    } else if (this.pendingDropRecoverySessionId === params.sessionId) {
      this.replayFromSeq(this.lastDeliveredSeq);
    }
  }

  async disconnect(reason = 'user_ended'): Promise<void> {
    this.clearDropRecoveryTimer();
    this.cancelActiveAiTurn();
    this.pendingDropRecoverySessionId = null;

    this.connected = false;
    this.visionPaused = false;

    this.userMicHandle?.dispose();
    this.userMicHandle = null;

    this.aiAudioHandle?.dispose();
    this.aiAudioHandle = null;

    this.videoHandle?.dispose();
    this.videoHandle = null;

    this.emitTransport('localAudioTrackChanged', { stream: null, muted: true });
    this.emitTransport('remoteAudioTrackChanged', { stream: null });
    this.emitTransport('localVideoTrackChanged', { stream: null, source: 'off' });
    this.emitTransport('disconnected', { reason, willReconnect: false });
  }

  isConnected(): boolean {
    return this.connected;
  }

  canPlaybackAudio(): boolean {
    return this.playbackAllowed;
  }

  async unlockAudioPlayback(): Promise<boolean> {
    this.playbackAllowed = true;
    this.emitTransport('audioPlaybackChanged', { canPlaybackAudio: true });
    return true;
  }

  async setMicEnabled(enabled: boolean, deviceId?: string): Promise<void> {
    if (deviceId) {
      this.selectedDevices.set('audioinput', deviceId);
    }
    this.micMuted = !enabled;

    if (enabled && !this.userMicHandle) {
      this.userMicHandle = createSyntheticAudioStream({ role: 'user_mic' });
    }
    this.userMicHandle?.setMuted(this.micMuted);

    this.emitTransport('localAudioTrackChanged', {
      stream: this.userMicHandle?.stream ?? null,
      muted: this.micMuted,
    });
  }

  async setCameraEnabled(enabled: boolean, deviceId?: string): Promise<void> {
    if (deviceId) {
      this.selectedDevices.set('videoinput', deviceId);
    }

    if (enabled) {
      if (this.videoHandle && this.videoHandle.source !== 'camera') {
        this.videoHandle.dispose();
        this.videoHandle = null;
      }
      if (!this.videoHandle) {
        this.videoHandle = createSyntheticVideoStream({ source: 'camera', fps: 2 });
      }
      this.visionPaused = false;
      this.emitTransport('localVideoTrackChanged', {
        stream: this.videoHandle.stream,
        source: 'camera',
      });
      return;
    }

    if (this.videoHandle?.source === 'camera') {
      this.videoHandle.dispose();
      this.videoHandle = null;
      this.visionPaused = false;
      this.emitTransport('localVideoTrackChanged', {
        stream: null,
        source: 'off',
      });
    }
  }

  async setScreenShareEnabled(
    enabled: boolean,
    options?: ScreenShareOptions,
  ): Promise<void> {
    if (enabled) {
      if (this.videoHandle && this.videoHandle.source !== 'screen') {
        this.videoHandle.dispose();
        this.videoHandle = null;
      }
      if (!this.videoHandle) {
        this.videoHandle = createSyntheticVideoStream({
          source: 'screen',
          fps: options?.maxFps ?? 2,
        });
      }
      this.visionPaused = false;
      this.emitTransport('localVideoTrackChanged', {
        stream: this.videoHandle.stream,
        source: 'screen',
      });
      return;
    }

    if (this.videoHandle?.source === 'screen') {
      this.videoHandle.dispose();
      this.videoHandle = null;
      this.visionPaused = false;
      this.emitTransport('localVideoTrackChanged', {
        stream: null,
        source: 'off',
      });
    }
  }

  async setVisionPaused(paused: boolean): Promise<void> {
    this.visionPaused = paused;
    this.videoHandle?.setPaused(paused);
  }

  async switchDevice(
    kind: 'audioinput' | 'videoinput' | 'audiooutput',
    deviceId: string,
  ): Promise<void> {
    this.selectedDevices.set(kind, deviceId);
  }

  async publishControl(event: ClientControlEvent): Promise<void> {
    this.publishedControls.push(event);

    // Halt synthetic AI speech immediately on explicit interrupt or interrupting text send
    if (event.type === 'turn.interrupt') {
      this.handleTurnInterrupt(
        event.payload.targetTurnId,
        event.payload.targetItemId,
        mapTriggerToInterruptionReason(event.payload.trigger),
        event.payload.clientAudioPlaybackMs,
      );
      return;
    }

    if (event.type === 'text.send' && event.payload.interruptActiveTurn) {
      if (this.activeAiTurn) {
        this.handleTurnInterrupt(
          this.activeAiTurn.turnId,
          this.activeAiTurn.itemId,
          'text_override',
        );
      } else {
        const streamingAssistant = [...this.trackedItems.values()]
          .reverse()
          .find((item) => item.role === 'assistant' && item.status === 'streaming');
        if (streamingAssistant) {
          this.handleTurnInterrupt(
            streamingAssistant.turnId,
            streamingAssistant.itemId,
            'text_override',
          );
        } else {
          this.aiAudioHandle?.stopSpeakingEnvelope();
        }
      }
    }

    await waitMs(this.latencyMs);

    switch (event.type) {
      case 'text.send': {
        const userTurnId = `turn-u-${++this.turnCounter}`;
        const userItemId = `item-u-${++this.itemCounter}`;
        this.emitWireTranscript({
          protocolVersion: PROTOCOL_VERSION,
          sessionId: this.sessionId,
          eventId: this.nextEventId(),
          seq: this.nextSeq(),
          sentAtMs: Date.now(),
          type: 'transcript.item.upsert',
          payload: {
            itemId: userItemId,
            turnId: userTurnId,
            clientTempId: event.payload.clientTempId,
            revision: 1,
            timestampMs: Date.now(),
            role: 'user',
            modality: 'text',
            status: 'final',
            text: event.payload.text,
          },
        });

        if (this.autoRespondToText) {
          this.startSimulatedAiResponse(buildAutoReplyText(event.payload.text, event.payload.locale));
        }
        break;
      }

      case 'mic.mute': {
        this.micMuted = event.payload.muted;
        this.userMicHandle?.setMuted(this.micMuted);
        this.emitTransport('localAudioTrackChanged', {
          stream: this.userMicHandle?.stream ?? null,
          muted: this.micMuted,
        });
        break;
      }

      case 'mic.ptt_start': {
        if (!this.userMicHandle) {
          this.userMicHandle = createSyntheticAudioStream({ role: 'user_mic' });
        }
        this.micMuted = false;
        this.userMicHandle.setMuted(false);
        this.userMicHandle.startSpeakingEnvelope();

        this.emitWireControl({
          protocolVersion: PROTOCOL_VERSION,
          sessionId: this.sessionId,
          eventId: this.nextEventId(),
          seq: this.nextSeq(),
          sentAtMs: Date.now(),
          type: 'vad.speech_started',
          payload: { turnId: event.payload.clientTurnId },
        });
        break;
      }

      case 'mic.ptt_end': {
        this.userMicHandle?.stopSpeakingEnvelope();
        const hasTranscript = event.payload.holdDurationMs >= 150;

        this.emitWireControl({
          protocolVersion: PROTOCOL_VERSION,
          sessionId: this.sessionId,
          eventId: this.nextEventId(),
          seq: this.nextSeq(),
          sentAtMs: Date.now(),
          type: 'vad.speech_ended',
          payload: { turnId: event.payload.clientTurnId, hasTranscript },
        });

        if (hasTranscript) {
          const spokenText =
            this.locale === 'en'
              ? 'I want to register an IT consulting sole proprietorship in Austria.'
              : 'Ich moechte ein Einzelunternehmen fuer IT-Beratung anmelden.';
          const userItemId = `item-u-${++this.itemCounter}`;

          this.emitWireTranscript({
            protocolVersion: PROTOCOL_VERSION,
            sessionId: this.sessionId,
            eventId: this.nextEventId(),
            seq: this.nextSeq(),
            sentAtMs: Date.now(),
            type: 'transcript.item.upsert',
            payload: {
              itemId: userItemId,
              turnId: event.payload.clientTurnId,
              revision: 1,
              timestampMs: Date.now(),
              role: 'user',
              modality: 'voice',
              status: 'final',
              text: spokenText,
              sttConfidence: 0.96,
            },
          });

          if (this.autoRespondToText) {
            this.startSimulatedAiResponse(buildAutoReplyText(spokenText, this.locale));
          }
        }
        break;
      }

      case 'workflow.fact_override': {
        this.handleWorkflowFactOverride(event);
        break;
      }

      case 'workflow.step_acknowledge': {
        this.handleWorkflowStepAcknowledge(event);
        break;
      }

      case 'workflow.resync_request': {
        this.emitWireWorkflow({
          protocolVersion: PROTOCOL_VERSION,
          sessionId: this.sessionId,
          eventId: this.nextEventId(),
          seq: this.nextSeq(),
          sentAtMs: Date.now(),
          type: 'workflow.snapshot',
          payload: this.workflowSnapshot,
        });
        break;
      }

      case 'video.state_changed': {
        const observing = event.payload.mode !== 'off' && !event.payload.paused;
        this.visionPaused = event.payload.paused;
        this.videoHandle?.setPaused(event.payload.paused);

        this.emitWireControl({
          protocolVersion: PROTOCOL_VERSION,
          sessionId: this.sessionId,
          eventId: this.nextEventId(),
          seq: this.nextSeq(),
          sentAtMs: Date.now(),
          type: 'agent.video_attention',
          payload: {
            observing,
            source: observing ? event.payload.mode : 'none',
            lastProcessedFrameSeq: this.lastSentFrame?.metadata.frameSeq,
          },
        });
        break;
      }

      case 'session.locale_changed': {
        this.locale = event.payload.uiLocale;
        break;
      }

      case 'session.extend_timeout': {
        // Recorded in publishedControls; resets simulated idle pressure cleanly
        break;
      }

      case 'session.end': {
        await this.disconnect(event.payload.reason);
        break;
      }

      case 'workflow.verify_document_intent':
      case 'session.heartbeat': {
        break;
      }
    }
  }

  async sendFrame(blob: Blob | Uint8Array, metadata: FrameMetadata): Promise<void> {
    const byteLength = blob instanceof Blob ? blob.size : blob.byteLength;
    this.lastSentFrame = { byteLength, metadata };
  }

  async invokeRpc(
    method: string,
    payload: string,
    _timeoutMs?: number,
  ): Promise<string> {
    await waitMs(this.latencyMs);
    const handler = this.rpcHandlers.get(method);
    if (handler) {
      return await handler(payload);
    }
    return JSON.stringify({ ok: true, method, echo: payload });
  }

  registerRpcHandler(method: string, handler: RpcHandler): () => void {
    this.rpcHandlers.set(method, handler);
    return () => {
      if (this.rpcHandlers.get(method) === handler) {
        this.rpcHandlers.delete(method);
      }
    };
  }

  getLocalAudioStream(): MediaStream | null {
    return this.userMicHandle?.stream ?? null;
  }

  getRemoteAudioStream(): MediaStream | null {
    return this.aiAudioHandle?.stream ?? null;
  }

  getLocalVideoStream(): MediaStream | null {
    return this.videoHandle?.stream ?? null;
  }

  on<K extends keyof TransportEvents>(
    event: K,
    handler: (payload: TransportEvents[K]) => void,
  ): () => void {
    let set = this.listeners[event] as
      | Set<(payload: TransportEvents[K]) => void>
      | undefined;
    if (!set) {
      set = new Set();
      this.listeners[event] = set as (typeof this.listeners)[K];
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  // --- Wire emitters & deterministic simulation injectors ---

  emitWireTranscript(event: TranscriptWireEvent): void {
    const parsed = TranscriptWireEventSchema.safeParse(event);
    if (!parsed.success) {
      this.emitTransport('malformedWirePayload', {
        topic: DATA_TOPICS.TRANSCRIPT,
        raw: event,
        error: parsed.error,
      });
      return;
    }

    const valid = parsed.data;
    this.trackTranscriptEvent(valid);
    this.recordAndMaybeDeliver({ topic: 'transcript', event: valid });
  }

  emitWireWorkflow(event: WorkflowWireEvent): void {
    const parsed = WorkflowWireEventSchema.safeParse(event);
    if (!parsed.success) {
      this.emitTransport('malformedWirePayload', {
        topic: DATA_TOPICS.WORKFLOW,
        raw: event,
        error: parsed.error,
      });
      return;
    }

    const valid = parsed.data;
    this.syncWorkflowFromWire(valid);
    this.recordAndMaybeDeliver({ topic: 'workflow', event: valid });
  }

  emitWireControl(event: ServerControlEvent): void {
    const parsed = ServerControlEventSchema.safeParse(event);
    if (!parsed.success) {
      this.emitTransport('malformedWirePayload', {
        topic: DATA_TOPICS.CONTROL_S2C,
        raw: event,
        error: parsed.error,
      });
      return;
    }

    const valid = parsed.data;
    if (valid.type === 'agent.turn_state') {
      if (valid.payload.state === 'speaking') {
        this.aiAudioHandle?.startSpeakingEnvelope();
      } else {
        this.aiAudioHandle?.stopSpeakingEnvelope();
      }
    }

    this.recordAndMaybeDeliver({ topic: 'control', event: valid });
  }

  simulatePermissionDenied(kind: 'mic' | 'camera' | 'screen'): void {
    const code: ConnectionErrorCode = 'PERMISSION_DENIED';
    if (kind === 'mic') {
      this.micMuted = true;
      this.userMicHandle?.dispose();
      this.userMicHandle = null;
      this.emitTransport('localAudioTrackChanged', { stream: null, muted: true });
    } else if (this.videoHandle?.source === kind) {
      this.videoHandle.dispose();
      this.videoHandle = null;
      this.emitTransport('localVideoTrackChanged', { stream: null, source: 'off' });
    }

    this.emitTransport('connectionError', {
      code,
      retryable: true,
      cause: { kind },
    });
  }

  simulateAutoplayBlocked(): void {
    this.playbackAllowed = false;
    this.emitTransport('audioPlaybackChanged', { canPlaybackAudio: false });
  }

  /**
   * Simulates a transient network drop while buffering `dropSeqCount` server
   * envelopes in the replay ring buffer. If `recoverAfterMs > 0` and
   * `autoRecover !== false`, reconnects automatically after `recoverAfterMs`
   * and replays missed envelopes; otherwise stays dropped until `connect()`
   * (with or without `resumeFromSeq`) or `replayFromSeq()` is invoked.
   */
  simulateNetworkDrop(
    recoverAfterMs = 1500,
    dropSeqCount = 2,
    options: { readonly autoRecover?: boolean } = {},
  ): void {
    this.clearDropRecoveryTimer();
    this.cancelActiveAiTurn();
    this.pendingDropRecoverySessionId = this.sessionId;

    if (this.connected) {
      this.connected = false;
      this.emitTransport('disconnected', {
        reason: 'NETWORK_DROP_SIMULATED',
        willReconnect: true,
      });
      this.emitTransport('reconnecting', { attempt: 1 });
    }

    this.enqueueSimulatedMissedEvents(Math.max(0, dropSeqCount));

    if (options.autoRecover !== false && recoverAfterMs > 0) {
      this.dropRecoveryTimerId = globalThis.setTimeout(() => {
        this.dropRecoveryTimerId = null;
        this.connected = true;
        this.emitTransport('reconnected', { roomName: this.roomName });
        this.replayFromSeq(this.lastDeliveredSeq);
      }, recoverAfterMs);
    }
  }

  replayFromSeq(resumeFromSeq: number): number {
    this.pendingDropRecoverySessionId = null;
    const missed = this.replayBuffer
      .filter((entry) => entry.event.seq > resumeFromSeq)
      .sort((a, b) => a.event.seq - b.event.seq);

    for (const entry of missed) {
      this.deliverWireEntry(entry);
    }

    return missed.length;
  }

  simulateIdleWarning(secondsRemaining = 60): void {
    const expiresAt = new Date(
      Date.now() + Math.max(0, secondsRemaining) * 1000,
    ).toISOString();

    this.emitWireControl({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: this.sessionId,
      eventId: this.nextEventId(),
      seq: this.nextSeq(),
      sentAtMs: Date.now(),
      type: 'session.idle_warning',
      payload: {
        secondsRemaining,
        expiresAt,
      },
    });
  }

  simulateHardwareUnplug(
    kind: 'mic' | 'camera' | 'screen' | 'audioinput' | 'videoinput' | 'audiooutput',
  ): void {
    if (kind === 'mic' || kind === 'audioinput') {
      this.userMicHandle?.dispose();
      this.userMicHandle = null;
      this.micMuted = true;
      this.emitTransport('localAudioTrackChanged', { stream: null, muted: true });
      return;
    }

    if (kind === 'camera' || kind === 'screen' || kind === 'videoinput') {
      if (this.videoHandle) {
        this.videoHandle.dispose();
        this.videoHandle = null;
      }
      this.visionPaused = false;
      this.emitTransport('localVideoTrackChanged', {
        stream: null,
        source: 'off',
        endedByBrowser: true,
      });
    }
  }

  /**
   * Arms an OCC `VERSION_CONFLICT` rejection for the next `workflow.fact_override`
   * or `workflow.step_acknowledge` mutation (bumping the authoritative server
   * version to simulate a concurrent backend/AI update). Pass `{ immediate: true }`
   * to also emit `workflow.mutation_rejected` right away (e.g. DevTools trigger).
   */
  simulateWorkflowConflict(options: { readonly immediate?: boolean } = {}): void {
    this.workflowConflictArmed = true;
    this.workflowSnapshot = {
      ...this.workflowSnapshot,
      version: this.workflowSnapshot.version + 1,
      updatedAt: new Date().toISOString(),
    };

    if (options.immediate) {
      this.workflowConflictArmed = false;
      this.emitWireWorkflow({
        protocolVersion: PROTOCOL_VERSION,
        sessionId: this.sessionId,
        eventId: this.nextEventId(),
        seq: this.nextSeq(),
        sentAtMs: Date.now(),
        type: 'workflow.mutation_rejected',
        payload: {
          mutationId: `sim-occ-${Date.now()}`,
          reason: 'VERSION_CONFLICT',
          authoritativeSnapshot: this.workflowSnapshot,
        },
      });
    }
  }

  // --- Internal helpers ---

  private nextSeq(): number {
    this.serverSeq += 1;
    return this.serverSeq;
  }

  private nextEventId(): string {
    return `mock-evt-${++this.eventCounter}`;
  }

  private clearDropRecoveryTimer(): void {
    if (this.dropRecoveryTimerId !== null) {
      globalThis.clearTimeout(this.dropRecoveryTimerId);
      this.dropRecoveryTimerId = null;
    }
  }

  private cancelActiveAiTurn(): void {
    if (this.activeAiTurn?.timerId !== null && this.activeAiTurn?.timerId !== undefined) {
      globalThis.clearTimeout(this.activeAiTurn.timerId);
    }
    this.activeAiTurn = null;
    this.aiAudioHandle?.stopSpeakingEnvelope();
  }

  private emitTransport<K extends keyof TransportEvents>(
    event: K,
    payload: TransportEvents[K],
  ): void {
    const handlers = this.listeners[event] as
      | Set<(payload: TransportEvents[K]) => void>
      | undefined;
    if (!handlers) {
      return;
    }
    for (const handler of [...handlers]) {
      handler(payload);
    }
  }

  private recordAndMaybeDeliver(entry: MockWireEvent): void {
    this.serverSeq = Math.max(this.serverSeq, entry.event.seq);
    this.replayBuffer.push(entry);
    if (this.replayBuffer.length > this.maxReplayBufferSize) {
      this.replayBuffer.splice(0, this.replayBuffer.length - this.maxReplayBufferSize);
    }

    if (this.connected) {
      this.deliverWireEntry(entry);
    }
  }

  private deliverWireEntry(entry: MockWireEvent): void {
    this.lastDeliveredSeq = Math.max(this.lastDeliveredSeq, entry.event.seq);
    switch (entry.topic) {
      case 'transcript':
        this.emitTransport('transcriptEvent', entry.event);
        break;
      case 'workflow':
        this.emitTransport('workflowEvent', entry.event);
        break;
      case 'control':
        this.emitTransport('controlEvent', entry.event);
        break;
    }
  }

  private trackTranscriptEvent(event: TranscriptWireEvent): void {
    switch (event.type) {
      case 'transcript.snapshot': {
        for (const item of event.payload.items) {
          if (item.status !== 'optimistic') {
            this.trackedItems.set(item.itemId, {
              itemId: item.itemId,
              turnId: item.turnId,
              role: item.role,
              revision: item.revision,
              text: item.text,
              status: item.status,
              lastAudioEndMs: item.interruptedAtAudioMs,
            });
          }
        }
        break;
      }
      case 'transcript.item.upsert': {
        const p = event.payload;
        const existing = this.trackedItems.get(p.itemId);
        if (!existing || p.revision >= existing.revision) {
          this.trackedItems.set(p.itemId, {
            itemId: p.itemId,
            turnId: p.turnId,
            role: p.role,
            revision: p.revision,
            text: p.text,
            status: p.status,
            lastAudioEndMs: existing?.lastAudioEndMs,
          });
        }
        break;
      }
      case 'transcript.item.delta': {
        const p = event.payload;
        const existing = this.trackedItems.get(p.itemId);
        if (existing) {
          if (p.offsetChar === existing.text.length) {
            existing.text += p.deltaText;
          } else if (p.offsetChar < existing.text.length) {
            existing.text = `${existing.text.slice(0, p.offsetChar)}${p.deltaText}`;
          }
          existing.revision = Math.max(existing.revision, p.revision);
          if (p.audioEndMs !== undefined) {
            existing.lastAudioEndMs = p.audioEndMs;
          }
        } else {
          this.trackedItems.set(p.itemId, {
            itemId: p.itemId,
            turnId: p.turnId,
            role: 'assistant',
            revision: p.revision,
            text: p.deltaText,
            status: 'streaming',
            lastAudioEndMs: p.audioEndMs,
          });
        }
        break;
      }
      case 'transcript.item.interrupted': {
        const p = event.payload;
        const existing = this.trackedItems.get(p.itemId);
        if (existing) {
          existing.revision = Math.max(existing.revision, p.revision);
          existing.status = 'interrupted';
          existing.text = p.truncatedText ?? existing.text.slice(0, p.interruptedAtChar);
          if (p.interruptedAtAudioMs !== undefined) {
            existing.lastAudioEndMs = p.interruptedAtAudioMs;
          }
        }
        break;
      }
      case 'transcript.tool_call.upsert':
      case 'transcript.attachment.added':
        break;
    }
  }

  private syncWorkflowFromWire(event: WorkflowWireEvent): void {
    if (event.type === 'workflow.snapshot') {
      this.workflowSnapshot = event.payload;
      return;
    }
    if (event.type === 'workflow.mutation_rejected') {
      this.workflowSnapshot = event.payload.authoritativeSnapshot;
      return;
    }
    if (event.type === 'workflow.patch') {
      const p = event.payload;
      const nextSteps = { ...this.workflowSnapshot.steps };
      if (p.stepChanges) {
        for (const change of p.stepChanges) {
          nextSteps[change.stepId] = change;
        }
      }
      this.workflowSnapshot = {
        ...this.workflowSnapshot,
        version: p.newVersion,
        updatedAt: p.updatedAt,
        lastMutationId: p.lastMutationId ?? this.workflowSnapshot.lastMutationId,
        facts: p.factChanges
          ? { ...this.workflowSnapshot.facts, ...p.factChanges }
          : this.workflowSnapshot.facts,
        steps: nextSteps,
        legalStatus: p.legalStatus ?? this.workflowSnapshot.legalStatus,
        activeStepId:
          p.activeStepId !== undefined
            ? p.activeStepId
            : this.workflowSnapshot.activeStepId,
      };
    }
  }

  private startSimulatedAiResponse(fullText: string): void {
    this.cancelActiveAiTurn();

    const turnId = `turn-ai-${++this.turnCounter}`;
    const itemId = `item-ai-${++this.itemCounter}`;
    const chunks = splitIntoStreamChunks(fullText);

    this.emitWireControl({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: this.sessionId,
      eventId: this.nextEventId(),
      seq: this.nextSeq(),
      sentAtMs: Date.now(),
      type: 'agent.turn_state',
      payload: { turnId, state: 'thinking', activeItemId: itemId },
    });

    this.emitWireTranscript({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: this.sessionId,
      eventId: this.nextEventId(),
      seq: this.nextSeq(),
      sentAtMs: Date.now(),
      type: 'transcript.item.upsert',
      payload: {
        itemId,
        turnId,
        revision: 1,
        timestampMs: Date.now(),
        role: 'assistant',
        modality: 'voice',
        status: 'streaming',
        text: '',
      },
    });

    this.emitWireControl({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: this.sessionId,
      eventId: this.nextEventId(),
      seq: this.nextSeq(),
      sentAtMs: Date.now(),
      type: 'agent.turn_state',
      payload: { turnId, state: 'speaking', activeItemId: itemId },
    });

    const activeTurn: ActiveAiTurn = {
      turnId,
      itemId,
      timerId: null,
    };
    this.activeAiTurn = activeTurn;

    let chunkIndex = 0;
    let offsetChar = 0;
    let revision = 1;

    const scheduleNextChunk = (): void => {
      if (this.activeAiTurn !== activeTurn || !this.connected) {
        return;
      }

      if (chunkIndex < chunks.length) {
        const deltaText = chunks[chunkIndex];
        chunkIndex += 1;
        revision += 1;
        const audioEndMs = chunkIndex * 240;

        this.emitWireTranscript({
          protocolVersion: PROTOCOL_VERSION,
          sessionId: this.sessionId,
          eventId: this.nextEventId(),
          seq: this.nextSeq(),
          sentAtMs: Date.now(),
          type: 'transcript.item.delta',
          payload: {
            itemId,
            turnId,
            revision,
            offsetChar,
            deltaText,
            audioEndMs,
          },
        });

        offsetChar += deltaText.length;
        activeTurn.timerId = globalThis.setTimeout(
          scheduleNextChunk,
          this.streamTokenIntervalMs,
        );
        return;
      }

      // Stream complete
      this.activeAiTurn = null;
      this.emitWireTranscript({
        protocolVersion: PROTOCOL_VERSION,
        sessionId: this.sessionId,
        eventId: this.nextEventId(),
        seq: this.nextSeq(),
        sentAtMs: Date.now(),
        type: 'transcript.item.upsert',
        payload: {
          itemId,
          turnId,
          revision: revision + 1,
          timestampMs: Date.now(),
          role: 'assistant',
          modality: 'voice',
          status: 'final',
          text: fullText,
        },
      });

      this.emitWireControl({
        protocolVersion: PROTOCOL_VERSION,
        sessionId: this.sessionId,
        eventId: this.nextEventId(),
        seq: this.nextSeq(),
        sentAtMs: Date.now(),
        type: 'agent.turn_state',
        payload: { turnId, state: 'idle' },
      });
    };

    activeTurn.timerId = globalThis.setTimeout(
      scheduleNextChunk,
      this.streamTokenIntervalMs,
    );
  }

  private handleTurnInterrupt(
    targetTurnId: string,
    targetItemId: string | undefined,
    reason: InterruptionReason,
    clientAudioPlaybackMs?: number,
  ): void {
    // Synchronous halt of synthetic Web Audio speech envelope (< 1ms)
    this.aiAudioHandle?.stopSpeakingEnvelope();

    if (
      this.activeAiTurn &&
      (this.activeAiTurn.turnId === targetTurnId ||
        this.activeAiTurn.itemId === targetItemId)
    ) {
      if (this.activeAiTurn.timerId !== null) {
        globalThis.clearTimeout(this.activeAiTurn.timerId);
      }
      this.activeAiTurn = null;
    }

    const tracked = this.findTrackedItemForInterrupt(targetTurnId, targetItemId);
    if (!tracked || tracked.status === 'interrupted') {
      return;
    }

    const interruptedAtChar = tracked.text.length;
    const truncatedText = tracked.text.slice(0, interruptedAtChar);

    this.emitWireTranscript({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: this.sessionId,
      eventId: this.nextEventId(),
      seq: this.nextSeq(),
      sentAtMs: Date.now(),
      type: 'transcript.item.interrupted',
      payload: {
        itemId: tracked.itemId,
        turnId: tracked.turnId,
        revision: tracked.revision + 1,
        interruptedAtChar,
        interruptedAtAudioMs: clientAudioPlaybackMs ?? tracked.lastAudioEndMs,
        reason,
        truncatedText,
      },
    });

    this.emitWireControl({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: this.sessionId,
      eventId: this.nextEventId(),
      seq: this.nextSeq(),
      sentAtMs: Date.now(),
      type: 'agent.turn_state',
      payload: { turnId: tracked.turnId, state: 'idle' },
    });
  }

  private findTrackedItemForInterrupt(
    targetTurnId: string,
    targetItemId?: string,
  ): TrackedTranscriptItem | undefined {
    if (targetItemId) {
      const direct = this.trackedItems.get(targetItemId);
      if (direct) {
        return direct;
      }
    }

    let matched: TrackedTranscriptItem | undefined;
    for (const item of this.trackedItems.values()) {
      if (item.turnId === targetTurnId) {
        matched = item;
      }
    }
    return matched;
  }

  private checkAndRejectOccConflict(mutationId: string, baseVersion: number): boolean {
    if (!this.workflowConflictArmed && baseVersion === this.workflowSnapshot.version) {
      return false;
    }
    this.workflowConflictArmed = false;
    this.emitWireWorkflow({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: this.sessionId,
      eventId: this.nextEventId(),
      seq: this.nextSeq(),
      sentAtMs: Date.now(),
      type: 'workflow.mutation_rejected',
      payload: {
        mutationId,
        reason: 'VERSION_CONFLICT',
        authoritativeSnapshot: this.workflowSnapshot,
      },
    });
    return true;
  }

  private handleWorkflowFactOverride(
    event: Extract<ClientControlEvent, { type: 'workflow.fact_override' }>,
  ): void {
    const { mutationId, baseVersion, changes, lockFacts } = event.payload;
    if (this.checkAndRejectOccConflict(mutationId, baseVersion)) {
      return;
    }

    const nowIso = new Date().toISOString();
    const newVersion = baseVersion + 1;
    const lockedSet = new Set(this.workflowSnapshot.userLockedFacts);
    if (lockFacts) {
      for (const key of Object.keys(changes) as Array<keyof typeof changes>) {
        if (changes[key] !== undefined) {
          lockedSet.add(key);
        }
      }
    }

    const patchPayload: WorkflowPatchPayload = {
      baseVersion,
      newVersion,
      updatedAt: nowIso,
      lastMutationId: mutationId,
      factChanges: changes,
    };

    this.workflowSnapshot = {
      ...this.workflowSnapshot,
      version: newVersion,
      updatedAt: nowIso,
      lastMutationId: mutationId,
      userLockedFacts: [...lockedSet],
      facts: {
        ...this.workflowSnapshot.facts,
        ...changes,
      },
    };

    this.emitWireWorkflow({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: this.sessionId,
      eventId: this.nextEventId(),
      seq: this.nextSeq(),
      sentAtMs: Date.now(),
      type: 'workflow.patch',
      payload: patchPayload,
    });
  }

  private handleWorkflowStepAcknowledge(
    event: Extract<ClientControlEvent, { type: 'workflow.step_acknowledge' }>,
  ): void {
    const { mutationId, baseVersion, stepId, targetStatus, referenceNumber, submittedAt } =
      event.payload;
    if (this.checkAndRejectOccConflict(mutationId, baseVersion)) {
      return;
    }

    const nowIso = submittedAt ?? new Date().toISOString();
    const newVersion = baseVersion + 1;
    const prevStep = this.workflowSnapshot.steps[stepId];

    const updatedStep: WorkflowStepRuntimeState = {
      ...prevStep,
      stepId,
      status: targetStatus,
      updatedAt: nowIso,
      updatedBy: 'user',
      waitMetadata:
        targetStatus === 'async_waiting'
          ? {
              startedAt: nowIso,
              expectedMinDays: prevStep.waitMetadata?.expectedMinDays ?? 3,
              expectedMaxDays: prevStep.waitMetadata?.expectedMaxDays ?? 14,
              blocking: false,
              authority:
                prevStep.waitMetadata?.authority ??
                this.inferAuthorityForStep(stepId),
              documentExpectedKey:
                prevStep.waitMetadata?.documentExpectedKey ??
                'waitDocuments.gisaExtract',
              referenceNumber:
                referenceNumber ?? prevStep.waitMetadata?.referenceNumber,
            }
          : prevStep.waitMetadata,
    };

    const nextSteps = {
      ...this.workflowSnapshot.steps,
      [stepId]: updatedStep,
    };

    this.workflowSnapshot = {
      ...this.workflowSnapshot,
      version: newVersion,
      updatedAt: nowIso,
      lastMutationId: mutationId,
      steps: nextSteps,
    };

    this.emitWireWorkflow({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: this.sessionId,
      eventId: this.nextEventId(),
      seq: this.nextSeq(),
      sentAtMs: Date.now(),
      type: 'workflow.patch',
      payload: {
        baseVersion,
        newVersion,
        updatedAt: nowIso,
        lastMutationId: mutationId,
        stepChanges: [updatedStep],
      },
    });
  }

  private inferAuthorityForStep(
    stepId: WorkflowStepId,
  ): NonNullable<WorkflowStepRuntimeState['waitMetadata']>['authority'] {
    switch (stepId) {
      case 'id_austria_setup':
        return 'ID_AUSTRIA_LPD_BH';
      case 'neufog_neufoe2':
        return 'WKO';
      case 'activity_classification':
      case 'qualification_proof':
      case 'gewerbeanmeldung_gisa':
        return 'GISA_BH';
      case 'svs_registration':
        return 'SVS';
      case 'finanzonline_databox_setup':
      case 'finanzamt_verf24':
      case 'uid_and_ezustellung':
      case 'finanzamt_clarification':
        return 'FINANZAMT';
      case 'oegk_elda_employees':
        return 'OEGK_ELDA';
      case 'firmenbuch_eu':
        return 'FIRMENBUCH';
    }
  }

  private enqueueSimulatedMissedEvents(count: number): void {
    if (count <= 0) {
      return;
    }

    const turnId = `turn-replay-${++this.turnCounter}`;
    const itemId = `item-replay-${++this.itemCounter}`;

    for (let i = 0; i < count; i += 1) {
      const seq = this.nextSeq();
      const eventId = this.nextEventId();
      const nowMs = Date.now() + i;

      if (i === 0) {
        this.emitWireTranscript({
          protocolVersion: PROTOCOL_VERSION,
          sessionId: this.sessionId,
          eventId,
          seq,
          sentAtMs: nowMs,
          type: 'transcript.item.upsert',
          payload: {
            itemId,
            turnId,
            revision: 1,
            timestampMs: nowMs,
            role: 'assistant',
            modality: 'voice',
            status: count === 1 ? 'final' : 'streaming',
            text:
              this.locale === 'en'
                ? 'While offline, your session update was buffered. '
                : 'Waehrend der kurzen Unterbrechung wurde ein Hinweis gepuffert. ',
          },
        });
      } else if (i === count - 1) {
        const tracked = this.trackedItems.get(itemId);
        const currentText = tracked?.text ?? '';
        const finalAddition =
          this.locale === 'en'
            ? 'All missed sequence events are now restored.'
            : 'Alle verpassten Sequenz-Ereignisse sind wiederhergestellt.';

        this.emitWireTranscript({
          protocolVersion: PROTOCOL_VERSION,
          sessionId: this.sessionId,
          eventId,
          seq,
          sentAtMs: nowMs,
          type: 'transcript.item.upsert',
          payload: {
            itemId,
            turnId,
            revision: (tracked?.revision ?? 1) + 1,
            timestampMs: nowMs,
            role: 'assistant',
            modality: 'voice',
            status: 'final',
            text: `${currentText}${finalAddition}`,
          },
        });
      } else {
        const tracked = this.trackedItems.get(itemId);
        this.emitWireTranscript({
          protocolVersion: PROTOCOL_VERSION,
          sessionId: this.sessionId,
          eventId,
          seq,
          sentAtMs: nowMs,
          type: 'transcript.item.delta',
          payload: {
            itemId,
            turnId,
            revision: (tracked?.revision ?? 1) + 1,
            offsetChar: tracked?.text.length ?? 0,
            deltaText:
              this.locale === 'en'
                ? `Buffered chunk ${i}. `
                : `Gepufferter Abschnitt ${i}. `,
          },
        });
      }
    }
  }
}

import { HeldSpeech } from './held-speech';
import {
  ConnectionState,
  createLocalAudioTrack,
  createLocalScreenTracks,
  createLocalVideoTrack,
  DisconnectReason,
  LocalAudioTrack,
  LocalTrackPublication,
  LocalVideoTrack,
  Participant,
  ParticipantKind,
  RemoteParticipant,
  RemoteTrack,
  RemoteTrackPublication,
  Room,
  RoomConnectOptions,
  RoomEvent,
  RoomOptions,
  Track,
  TrackPublication,
  type AudioCaptureOptions,
  type ScreenShareCaptureOptions,
  type VideoCaptureOptions,
} from 'livekit-client';
import type {
  ConnectTransportParams,
  FrameMetadata,
  RealtimeSessionAdapter,
  RpcHandler,
  ScreenShareOptions,
  TransportEvents,
} from '@/adapters/interfaces';
import {
  VideoFrameController,
  STRATEGY_A_DEFAULTS,
} from '@/adapters/media/video-frame-controller';
import {
  DATA_TOPICS,
  ServerControlEventSchema,
  TranscriptWireEventSchema,
  WorkflowWireEventSchema,
  type ClientControlEvent,
} from '@/contracts';
import {
  mapDisconnectReason,
  mapLiveKitError,
  mapMediaDeviceError,
} from './livekit-error-mapper';
import { EmailEvent, FoundingSessionSchema, useFoundingStore } from '@/stores/foundingStore';
import { buildOpeningPrompt, useBonkoStore } from '@/stores/bonkoStore';
import { useWorkflowStore } from '@/stores/workflowStore';
import type { CompanyProfile } from '@/adapters/bonko';

export interface LiveKitSessionAdapterDeps {
  readonly initiallyEnableMic?: () => boolean;
  readonly roomFactory?: (options: RoomOptions) => Room;
  readonly roomOptions?: RoomOptions;
  readonly videoController?: VideoFrameController;
  readonly createAudioTrack?: (options?: AudioCaptureOptions) => Promise<LocalAudioTrack>;
  readonly createVideoTrack?: (options?: VideoCaptureOptions) => Promise<LocalVideoTrack>;
  readonly createScreenTracks?: (
    options?: ScreenShareCaptureOptions,
  ) => Promise<Array<LocalAudioTrack | LocalVideoTrack>>;
}

function wrapTrackInMediaStream(track: MediaStreamTrack | undefined): MediaStream | null {
  if (!track || typeof MediaStream === 'undefined') {
    return null;
  }
  return new MediaStream([track]);
}

async function readBlobAsUint8Array(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }

  return await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('FileReader did not produce an ArrayBuffer.'));
      }
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('Failed to read Blob via FileReader.'));
    };
    reader.readAsArrayBuffer(blob);
  });
}

function resolveRpcTargetIdentity(room: Room): string {
  const participants = Array.from(room.remoteParticipants.values());
  const agentByKind = participants.find((p) => p.kind === ParticipantKind.AGENT);
  if (agentByKind) {
    return agentByKind.identity;
  }

  const agentByIdentity = participants.find((p) => p.identity.toLowerCase().startsWith('agent'));
  if (agentByIdentity) {
    return agentByIdentity.identity;
  }

  const firstRemote = participants[0];
  if (firstRemote) {
    return firstRemote.identity;
  }

  throw new Error('No remote participant available for RPC invocation.');
}

/**
 * LiveKit v2.26.3 implementation of RealtimeSessionAdapter with Zod wire-event validation,
 * mutually exclusive low-fps screen/camera publishing, and AEC-safe track lifecycle handling.
 */
export class LiveKitSessionAdapter implements RealtimeSessionAdapter {
  private readonly deps: LiveKitSessionAdapterDeps;
  private readonly videoController: VideoFrameController;
  private readonly textEncoder = new TextEncoder();
  private readonly textDecoder = new TextDecoder();
  private readonly listeners = new Map<keyof TransportEvents, Set<(payload: unknown) => void>>();
  private readonly rpcHandlers = new Map<string, RpcHandler>();

  private room: Room | null = null;
  private roomEventCleanup: (() => void) | null = null;
  private localAudioTrack: LocalAudioTrack | null = null;
  private localCameraTrack: LocalVideoTrack | null = null;
  private localScreenTrack: LocalVideoTrack | null = null;
  private localAudioEndedCleanup: (() => void) | null = null;
  private localVideoEndedCleanup: (() => void) | null = null;

  private localAudioStream: MediaStream | null = null;
  private remoteAudioStream: MediaStream | null = null;
  private localVideoStream: MediaStream | null = null;

  private localVideoSource: 'off' | 'camera' | 'screen' = 'off';
  private visionPaused = false;
  private expectedDisconnect = false;
  private emittedDisconnectForRoom = false;
  private programmaticVideoStop = false;
  private reconnectAttempt = 0;
  private held?: HeldSpeech;
  private micOperation: Promise<void> = Promise.resolve();

  constructor(deps: LiveKitSessionAdapterDeps = {}) {
    this.deps = deps;
    this.videoController = deps.videoController ?? new VideoFrameController();
  }

  async connect(params: ConnectTransportParams): Promise<void> {
    if (this.room) {
      await this.disconnect('reconnecting_new_session');
    }

    const roomOptions: RoomOptions = {
      adaptiveStream: true,
      dynacast: true,
      stopLocalTrackOnUnpublish: true,
      disconnectOnPageLeave: false,
      publishDefaults: {
        simulcast: true,
        degradationPreference: STRATEGY_A_DEFAULTS.degradationPreference,
        screenShareEncoding: {
          maxBitrate: STRATEGY_A_DEFAULTS.maxBitrate,
          maxFramerate: STRATEGY_A_DEFAULTS.maxFramerate,
        },
      },
      ...this.deps.roomOptions,
    };

    const room = this.deps.roomFactory ? this.deps.roomFactory(roomOptions) : new Room(roomOptions);
    this.room = room;
    this.expectedDisconnect = false;
    this.emittedDisconnectForRoom = false;
    this.reconnectAttempt = 0;

    let emittedConnected = false;
    const emitConnectedOnce = (): void => {
      if (emittedConnected) {
        return;
      }
      emittedConnected = true;
      this.emit('connected', { roomName: room.name || params.roomName });
    };

    this.roomEventCleanup = this.bindRoomEvents(room, params.roomName, emitConnectedOnce, params.sessionId);
    useFoundingStore.setState({ email: null, session: null, status: 'Connecting to Bonkoai…', sendCommand: null });
    // The Python worker uses LiveKit text streams rather than the older wire envelopes.
    if (typeof room.registerTextStreamHandler === 'function') {
      room.registerTextStreamHandler('bonkoai.tree', async (reader) => {
        try {
          const state = FoundingSessionSchema.parse(JSON.parse(await reader.readAll()));
          if (this.room === room) {
            useFoundingStore.setState({ session: state });
            if (state.company && typeof state.company === 'object') {
              useBonkoStore.getState().applyCompanyProfile(state.company as unknown as CompanyProfile);
            }
          }
        } catch (error) {
          this.emit('malformedWirePayload', { topic: 'bonkoai.tree', raw: null, error });
        }
      });
      room.registerTextStreamHandler('bonkoai.email', async (reader) => {
        try {
          const email = EmailEvent.parse(JSON.parse(await reader.readAll()));
          if (this.room !== room) return;
          if (email.type === 'draft' || useFoundingStore.getState().email?.draft_id === email.draft_id) {
            useFoundingStore.setState({ email });
          }
        } catch (error) {
          this.emit('malformedWirePayload', { topic: 'bonkoai.email', raw: null, error });
        }
      });
      room.registerTextStreamHandler('bonkoai.status', async (reader) => {
        const status = await reader.readAll();
        if (this.room === room) useFoundingStore.setState({ status });
      });
    }
    this.registerPendingRpcHandlers(room);

    const connectOptions: RoomConnectOptions = {
      autoSubscribe: true,
      ...(params.iceServers?.length
        ? {
            rtcConfig: {
              iceServers: params.iceServers.map((server) => ({
                urls: typeof server.urls === 'string' ? server.urls : [...server.urls],
                ...(server.username !== undefined ? { username: server.username } : {}),
                ...(server.credential !== undefined ? { credential: server.credential } : {}),
              })),
            },
          }
        : {}),
    };

    try {
      await room.connect(params.wsUrl, params.token, connectOptions);
      useFoundingStore.setState({ sendCommand: async (command) => {
        if (this.room !== room || !this.isConnected()) throw new Error('Join the session to answer.');
        await room.localParticipant.sendText(JSON.stringify(command), { topic: 'bonkoai.command' });
      } });
      const bonkoState = useBonkoStore.getState();
      if (bonkoState.token) {
        if (bonkoState.directWsConnected) {
          bonkoState.disconnectDirectSession();
        }
        const opening = buildOpeningPrompt(bonkoState.company, useWorkflowStore.getState().facts);
        void room.localParticipant
          .sendText(
            JSON.stringify({
              type: 'auth',
              token: bonkoState.token,
              // Pass the UI-selected topic so voice follows any graph, not only founding.
              graph: bonkoState.selectedGraphId || 'auto',
              initial_prompt: opening,
              speak: true,
            }),
            { topic: 'bonkoai.command' },
          )
          .catch(() => {});
      }
      emitConnectedOnce();

      if (!room.canPlaybackAudio) {
        this.emit('audioPlaybackChanged', { canPlaybackAudio: false });
      }

      if (params.enableMic) {
        await this.setMicEnabled(this.deps.initiallyEnableMic?.() ?? true, params.micDeviceId);
      }
    } catch (error) {
      const mapped = mapLiveKitError(error, 'connect');
      this.emit('connectionError', mapped);
      await this.cleanupRoomInstance(room);
      throw error;
    }
  }

  async disconnect(reason = 'client_initiated'): Promise<void> {
    const activeRoom = this.room;
    if (!activeRoom) {
      return;
    }

    this.expectedDisconnect = true;
    await this.teardownLocalMedia();
    await this.cleanupRoomInstance(activeRoom);

    if (!this.emittedDisconnectForRoom) {
      this.emittedDisconnectForRoom = true;
      this.emit('disconnected', { reason, willReconnect: false });
    }
  }

  isConnected(): boolean {
    return this.room?.state === ConnectionState.Connected;
  }

  isVisionPaused(): boolean {
    return this.visionPaused;
  }

  canPlaybackAudio(): boolean {
    return this.room?.canPlaybackAudio ?? false;
  }

  async unlockAudioPlayback(): Promise<boolean> {
    const room = this.requireRoom();
    try {
      await room.startAudio();
      const canPlay = room.canPlaybackAudio;
      this.emit('audioPlaybackChanged', { canPlaybackAudio: canPlay });
      return canPlay;
    } catch (error) {
      this.emit('audioPlaybackChanged', { canPlaybackAudio: false });
      this.emit('connectionError', mapLiveKitError(error, 'audioplayback'));
      return false;
    }
  }

  // Keep the physical input open for the PTT session. Only a released
  // recording is published, never this stream. Reopening it on every press
  // forces Bluetooth headsets to renegotiate their call profile.
  private input?: MediaStream;
  private inputRequest?: Promise<MediaStream>;
  private inputEpoch = 0;
  private holdContext?: AudioContext;

  private closeInput() {
    this.inputEpoch++;
    this.held?.cancel();
    this.held = undefined;
    this.inputRequest = undefined;
    this.input?.getTracks().forEach(track => track.stop());
    this.input = undefined;
    void this.holdContext?.close();
    this.holdContext = undefined;
  }

  private prepareInput(room: Room, deviceId?: string): Promise<MediaStream> {
    if (this.input?.getAudioTracks()[0]?.readyState === 'live') return Promise.resolve(this.input);
    if (this.inputRequest) return this.inputRequest;
    const epoch = this.inputEpoch;
    const previous = this.localAudioTrack;
    const capture = async () => {
      let stream: MediaStream;
      if (previous && previous.mediaStreamTrack.readyState === 'live') {
        const clone = previous.mediaStreamTrack.clone();
        clone.enabled = true;
        stream = new MediaStream([clone]);
        this.clearLocalAudioState();
        previous.stop();
        void room.localParticipant.unpublishTrack(previous).catch(() => {});
      } else {
        stream = await navigator.mediaDevices.getUserMedia({ audio: {
          echoCancellation: true, noiseSuppression: true, autoGainControl: false,
          ...(deviceId ? { deviceId: { ideal: deviceId } } : {}),
        } });
      }
      if (epoch !== this.inputEpoch || this.room !== room || this.expectedDisconnect) {
        stream.getTracks().forEach(track => track.stop());
        throw new DOMException('Session ended', 'AbortError');
      }
      this.input = stream;
      this.emit('localAudioTrackChanged', { stream, muted: true });
      return stream;
    };
    this.inputRequest = capture().finally(() => {
      if (epoch === this.inputEpoch) this.inputRequest = undefined;
    });
    return this.inputRequest;
  }

  async holdSpeech(pressed: boolean, deviceId?: string): Promise<void> {
    if (!pressed) {
      this.held?.release();
      this.emit('localAudioTrackChanged', { stream: this.input ?? null, muted: true });
      return;
    }
    const room = this.requireRoom();
    this.held?.cancel();
    const context = this.holdContext ??= new AudioContext();
    const held = this.held = new HeldSpeech(context);
    void room.localParticipant.sendText('{"type":"interrupt"}', { topic: 'bonkoai.command' }).catch(() => {});
    try {
      const stream = await this.prepareInput(room, deviceId);
      if (this.held !== held || held.isReleased) return;
      this.emit('localAudioTrackChanged', { stream, muted: false });
      await held.run(room, stream);
    } finally {
      if (this.held === held) {
        this.held = undefined;
        this.emit('localAudioTrackChanged', { stream: this.input ?? null, muted: true });
      }
    }
  }

  async setMicEnabled(enabled: boolean, deviceId?: string): Promise<void> {
    const room = this.requireRoom();
    if (enabled) this.closeInput();
    const operation = this.micOperation.then(async () => {
      if (this.room !== room || this.expectedDisconnect) return;
      await this.applyMicEnabled(room, enabled, deviceId);
      if (!enabled && this.deps.initiallyEnableMic?.() === false && typeof navigator.mediaDevices?.getUserMedia === 'function') {
        await this.prepareInput(room, deviceId);
      }
    });
    this.micOperation = operation.catch(() => undefined);
    return operation;
  }

  private async applyMicEnabled(room: Room, enabled: boolean, deviceId?: string): Promise<void> {

    if (!enabled) {
      if (this.localAudioTrack) {
        await this.localAudioTrack.mute();
        this.emit('localAudioTrackChanged', { stream: this.localAudioStream, muted: true });
      } else {
        this.emit('localAudioTrackChanged', { stream: null, muted: true });
      }
      return;
    }

    let capturedTrack: LocalAudioTrack | null = null;
    try {
      if (this.localAudioTrack && !this.localAudioTrack.isStopped) {
        if (deviceId) {
          await this.localAudioTrack.setDeviceId(deviceId);
        }
        await this.localAudioTrack.unmute();
        this.localAudioStream = wrapTrackInMediaStream(this.localAudioTrack.mediaStreamTrack);
        this.emit('localAudioTrackChanged', { stream: this.localAudioStream, muted: false });
        return;
      }

      const audioFactory = this.deps.createAudioTrack ?? createLocalAudioTrack;
      const track = await audioFactory({
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false,
        ...(deviceId ? { deviceId: { ideal: deviceId } } : {}),
      });
      capturedTrack = track;
      if (this.room !== room || this.expectedDisconnect) {
        track.stop();
        return;
      }

      await room.localParticipant.publishTrack(track, {
        source: Track.Source.Microphone,
      });
      if (this.room !== room || this.expectedDisconnect) {
        await room.localParticipant.unpublishTrack(track, true);
        track.stop();
        return;
      }

      this.localAudioTrack = track;
      this.localAudioStream = wrapTrackInMediaStream(track.mediaStreamTrack);
      this.bindLocalAudioEnded(track);
      this.emit('localAudioTrackChanged', { stream: this.localAudioStream, muted: false });
    } catch (error) {
      if (capturedTrack && this.localAudioTrack !== capturedTrack) capturedTrack.stop();
      this.emit('connectionError', mapMediaDeviceError(error, 'mic'));
      throw error;
    }
  }

  async setCameraEnabled(enabled: boolean, deviceId?: string): Promise<void> {
    const room = this.requireRoom();

    if (!enabled) {
      if (this.localVideoSource === 'camera') {
        await this.disableVideoSourceInternal('camera', true);
      }
      return;
    }

    try {
      // Switching to camera stops any active screen share (mutually exclusive vision source).
      if (this.localVideoSource === 'screen') {
        await this.disableVideoSourceInternal('screen', false);
      }

      if (this.localCameraTrack && !this.localCameraTrack.isStopped) {
        if (deviceId) {
          await this.localCameraTrack.setDeviceId(deviceId);
        }
        await this.localCameraTrack.unmute();
        this.localVideoSource = 'camera';
        this.visionPaused = false;
        this.localVideoStream = wrapTrackInMediaStream(this.localCameraTrack.mediaStreamTrack);
        this.emit('localVideoTrackChanged', { stream: this.localVideoStream, source: 'camera' });
        return;
      }

      const videoFactory = this.deps.createVideoTrack ?? createLocalVideoTrack;
      const track = await videoFactory({
        facingMode: 'user',
        resolution: { width: 1280, height: 720, frameRate: 2 },
        frameRate: { ideal: 2, max: 5 },
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      });

      await room.localParticipant.publishTrack(track, {
        source: Track.Source.Camera,
        simulcast: false,
        degradationPreference: STRATEGY_A_DEFAULTS.degradationPreference,
        videoEncoding: {
          maxBitrate: STRATEGY_A_DEFAULTS.maxBitrate,
          maxFramerate: STRATEGY_A_DEFAULTS.maxFramerate,
        },
      });

      if (track.sender) {
        try {
          await this.videoController.applySenderEncodingParams(track.sender, {
            maxFramerate: STRATEGY_A_DEFAULTS.maxFramerate,
            maxBitrate: STRATEGY_A_DEFAULTS.maxBitrate,
            degradationPreference: STRATEGY_A_DEFAULTS.degradationPreference,
          });
        } catch {
          // Preserve publish success even if browser rejects optional RTCRtpSender tuning.
        }
      }

      this.localCameraTrack = track;
      this.localVideoSource = 'camera';
      this.visionPaused = false;
      this.localVideoStream = wrapTrackInMediaStream(track.mediaStreamTrack);
      this.bindLocalVideoEnded(track, 'camera');
      this.emit('localVideoTrackChanged', { stream: this.localVideoStream, source: 'camera' });
    } catch (error) {
      this.emit('connectionError', mapMediaDeviceError(error, 'camera'));
      throw error;
    }
  }

  async setScreenShareEnabled(enabled: boolean, options?: ScreenShareOptions): Promise<void> {
    const room = this.requireRoom();

    if (!enabled) {
      if (this.localVideoSource === 'screen') {
        await this.disableVideoSourceInternal('screen', true);
      }
      return;
    }

    if (!this.videoController.supportsScreenShare()) {
      const error = new Error('Screen sharing is not supported in this browser.');
      error.name = 'NotSupportedError';
      this.emit('connectionError', {
        code: 'SCREEN_SHARE_NOT_SUPPORTED',
        retryable: false,
        cause: error,
      });
      throw error;
    }

    const maxFps: 1 | 2 = options?.maxFps === 1 ? 1 : 2;
    const contentHint = options?.contentHint ?? 'text';

    try {
      const screenFactory =
        this.deps.createScreenTracks ??
        ((captureOpts?: ScreenShareCaptureOptions) => createLocalScreenTracks(captureOpts));

      const capturedTracks = await screenFactory({
        audio: false,
        video: { displaySurface: 'browser' },
        resolution: { width: 1920, height: 1080, frameRate: maxFps },
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include',
        contentHint,
      });

      const screenVideoTrack = capturedTracks.find(
        (t): t is LocalVideoTrack => t.kind === Track.Kind.Video,
      );
      if (!screenVideoTrack) {
        capturedTracks.forEach((t) => t.stop());
        throw new Error('Screen capture did not produce a video track.');
      }

      // Stop any unused audio tracks returned by custom factories.
      for (const extraTrack of capturedTracks) {
        if (extraTrack !== screenVideoTrack) {
          extraTrack.stop();
        }
      }

      // Mutually exclusive camera vs screen share: unpublish active camera once capture succeeds.
      if (this.localVideoSource === 'camera') {
        await this.disableVideoSourceInternal('camera', false);
      } else if (this.localVideoSource === 'screen') {
        await this.disableVideoSourceInternal('screen', false);
      }

      try {
        screenVideoTrack.mediaStreamTrack.contentHint = contentHint;
      } catch {
        // Ignore read-only contentHint on mock tracks.
      }

      await room.localParticipant.publishTrack(screenVideoTrack, {
        source: Track.Source.ScreenShare,
        simulcast: false,
        degradationPreference: STRATEGY_A_DEFAULTS.degradationPreference,
        screenShareEncoding: {
          maxBitrate: STRATEGY_A_DEFAULTS.maxBitrate,
          maxFramerate: maxFps,
        },
      });

      if (screenVideoTrack.sender) {
        try {
          await this.videoController.applySenderEncodingParams(screenVideoTrack.sender, {
            maxFramerate: maxFps,
            maxBitrate: STRATEGY_A_DEFAULTS.maxBitrate,
            degradationPreference: STRATEGY_A_DEFAULTS.degradationPreference,
          });
        } catch {
          // Ignore optional sender parameter rejection.
        }
      }

      this.localScreenTrack = screenVideoTrack;
      this.localVideoSource = 'screen';
      this.visionPaused = false;
      this.localVideoStream = wrapTrackInMediaStream(screenVideoTrack.mediaStreamTrack);
      this.bindLocalVideoEnded(screenVideoTrack, 'screen');
      this.emit('localVideoTrackChanged', { stream: this.localVideoStream, source: 'screen' });
    } catch (error) {
      this.emit('connectionError', mapMediaDeviceError(error, 'screenshare'));
      throw error;
    }
  }

  async setVisionPaused(paused: boolean): Promise<void> {
    this.visionPaused = paused;
    this.videoController.pauseVision(paused);

    const activeVideoTrack = this.localScreenTrack ?? this.localCameraTrack;
    if (!activeVideoTrack) {
      return;
    }

    if (paused && !activeVideoTrack.isMuted) {
      await activeVideoTrack.mute();
    } else if (!paused && activeVideoTrack.isMuted) {
      await activeVideoTrack.unmute();
    }
  }

  async switchDevice(
    kind: 'audioinput' | 'videoinput' | 'audiooutput',
    deviceId: string,
  ): Promise<void> {
    const room = this.requireRoom();
    if (kind === 'audioinput' && (this.input || this.inputRequest)) {
      this.closeInput();
      await this.prepareInput(room, deviceId);
      return;
    }
    if (kind === 'audioinput' && this.localAudioTrack) {
      await this.localAudioTrack.setDeviceId({ exact: deviceId });
    } else {
      await room.switchActiveDevice(kind, deviceId);
    }

    if (kind === 'audioinput' && this.localAudioTrack) {
      this.localAudioStream = wrapTrackInMediaStream(this.localAudioTrack.mediaStreamTrack);
      this.emit('localAudioTrackChanged', {
        stream: this.localAudioStream,
        muted: this.localAudioTrack.isMuted,
      });
    } else if (kind === 'videoinput' && this.localCameraTrack && this.localVideoSource === 'camera') {
      this.localVideoStream = wrapTrackInMediaStream(this.localCameraTrack.mediaStreamTrack);
      this.emit('localVideoTrackChanged', {
        stream: this.localVideoStream,
        source: 'camera',
      });
    }
  }

  async publishControl(event: ClientControlEvent): Promise<void> {
    const room = this.requireRoom();
    if (event.type === 'turn.interrupt') {
      await room.localParticipant.sendText(JSON.stringify({ type: 'interrupt' }), { topic: 'bonkoai.command' });
      return;
    }
    if (event.type === 'mic.ptt_start' || event.type === 'mic.ptt_end') {
      await this.setMicEnabled(event.type === 'mic.ptt_start');
      return;
    }
    if (event.type === 'text.send') {
      const foundingSession = useFoundingStore.getState().session;
      if (foundingSession?.engine === 'bonko') {
        await room.localParticipant.sendText(
          JSON.stringify({ type: 'message', text: event.payload.text }),
          { topic: 'bonkoai.command' },
        );
        return;
      }
      const current = foundingSession?.current;
      if (current?.fact) {
        await room.localParticipant.sendText(JSON.stringify({ type: 'answer', fact: current.fact, value: event.payload.text }), { topic: 'bonkoai.command' });
        return;
      }
    }
    const bytes = this.textEncoder.encode(JSON.stringify(event));
    await room.localParticipant.publishData(bytes, {
      reliable: true,
      topic: DATA_TOPICS.CONTROL_C2S,
    });
  }

  async sendFrame(blob: Blob | Uint8Array, metadata: FrameMetadata): Promise<void> {
    const room = this.requireRoom();
    const bytes = ArrayBuffer.isView(blob)
      ? new Uint8Array(blob.buffer, blob.byteOffset, blob.byteLength)
      : await readBlobAsUint8Array(blob);
    const mimeType = metadata.mimeType ?? 'image/webp';
    const extension = mimeType === 'image/jpeg' ? 'jpg' : 'webp';

    const writer = await room.localParticipant.streamBytes({
      topic: DATA_TOPICS.MEDIA_FALLBACK,
      mimeType,
      name: `frame-${metadata.frameSeq}.${extension}`,
      totalSize: bytes.byteLength,
      attributes: {
        frameSeq: String(metadata.frameSeq),
        source: metadata.source,
        width: String(metadata.width),
        height: String(metadata.height),
        capturedAtMs: String(metadata.capturedAtMs),
      },
    });

    await writer.write(bytes);
    await writer.close();
  }

  async invokeRpc(method: string, payload: string, timeoutMs?: number): Promise<string> {
    const room = this.requireRoom();
    const destinationIdentity = resolveRpcTargetIdentity(room);
    return await room.localParticipant.performRpc({
      destinationIdentity,
      method,
      payload,
      ...(timeoutMs !== undefined ? { responseTimeout: timeoutMs } : {}),
    });
  }

  registerRpcHandler(method: string, handler: RpcHandler): () => void {
    this.rpcHandlers.set(method, handler);

    if (this.room) {
      this.attachRpcHandlerToRoom(this.room, method, handler);
    }

    return () => {
      this.rpcHandlers.delete(method);
      if (this.room) {
        try {
          this.room.unregisterRpcMethod(method);
        } catch {
          // Ignore unregister errors if room already disconnected.
        }
      }
    };
  }

  getLocalAudioStream(): MediaStream | null {
    return this.localAudioStream;
  }

  getRemoteAudioStream(): MediaStream | null {
    return this.remoteAudioStream;
  }

  getLocalVideoStream(): MediaStream | null {
    return this.localVideoStream;
  }

  on<K extends keyof TransportEvents>(
    event: K,
    handler: (payload: TransportEvents[K]) => void,
  ): () => void {
    const existing = this.listeners.get(event) ?? new Set<(payload: unknown) => void>();
    const wrapped = handler as (payload: unknown) => void;
    existing.add(wrapped);
    this.listeners.set(event, existing);

    return () => {
      const current = this.listeners.get(event);
      if (!current) {
        return;
      }
      current.delete(wrapped);
      if (current.size === 0) {
        this.listeners.delete(event);
      }
    };
  }

  private emit<K extends keyof TransportEvents>(event: K, payload: TransportEvents[K]): void {
    const handlers = this.listeners.get(event);
    if (!handlers || handlers.size === 0) {
      return;
    }
    for (const handler of [...handlers]) {
      handler(payload);
    }
  }

  private requireRoom(): Room {
    if (!this.room) {
      throw new Error('LiveKit Room is not connected.');
    }
    return this.room;
  }

  private bindRoomEvents(room: Room, fallbackRoomName: string, onConnected: () => void, sessionId: string): () => void {
    let speechSeq = 0;
    let userSpeaking = false;
    let assistantSpeaking = false;
    let userTurnId = '';
    let assistantTurnId = '';
    const handleActiveSpeakersChanged = (speakers: Participant[]): void => {
      const localActive = speakers.some((speaker) => speaker === room.localParticipant);
      const remoteActive = speakers.some((speaker) => speaker !== room.localParticipant && speaker.kind === ParticipantKind.AGENT);
      const envelope = () => ({ protocolVersion: '1.0' as const, sessionId, eventId: `media-${sessionId}-${++speechSeq}`, seq: speechSeq, sentAtMs: Date.now() });
      if (localActive !== userSpeaking) {
        userSpeaking = localActive;
        if (localActive) userTurnId = `user-media-${Date.now()}`;
        this.emit('controlEvent', localActive
          ? { ...envelope(), type: 'vad.speech_started', payload: { turnId: userTurnId } }
          : { ...envelope(), type: 'vad.speech_ended', payload: { turnId: userTurnId, hasTranscript: false } });
      }
      if (remoteActive !== assistantSpeaking) {
        assistantSpeaking = remoteActive;
        if (remoteActive) assistantTurnId = `assistant-media-${Date.now()}`;
        this.emit('controlEvent', { ...envelope(), type: 'agent.turn_state', payload: { turnId: assistantTurnId, state: remoteActive ? 'speaking' : 'idle' } });
      }
    };
    const handleConnected = (): void => {
      this.reconnectAttempt = 0;
      onConnected();
    };

    const handleReconnecting = (): void => {
      this.reconnectAttempt += 1;
      this.emit('reconnecting', { attempt: this.reconnectAttempt });
    };

    const handleReconnected = (): void => {
      this.reconnectAttempt = 0;
      this.emit('reconnected', { roomName: room.name || fallbackRoomName });
    };

    const handleDisconnected = (reason?: DisconnectReason): void => {
      useFoundingStore.setState({ email: null, sendCommand: null, status: 'Session disconnected.' });
      if (this.emittedDisconnectForRoom) {
        return;
      }
      this.emittedDisconnectForRoom = true;

      const mapped = mapDisconnectReason(reason);
      const reasonLabel =
        reason !== undefined && DisconnectReason[reason]
          ? DisconnectReason[reason]
          : 'UNKNOWN_REASON';

      void this.teardownLocalMedia();
      if (this.room === room) {
        this.cleanupRoomListeners();
        this.room = null;
      }

      if (!this.expectedDisconnect && !mapped.expectedByUser && !mapped.retryable) {
        this.emit('connectionError', {
          code: mapped.code,
          retryable: mapped.retryable,
          cause: reason,
        });
      }

      this.emit('disconnected', { reason: reasonLabel, willReconnect: false });
    };

    const handleAudioPlaybackChanged = (): void => {
      this.emit('audioPlaybackChanged', { canPlaybackAudio: room.canPlaybackAudio });
    };

    const handleTrackSubscribed = (
      track: RemoteTrack,
      publication: RemoteTrackPublication,
      _participant: RemoteParticipant,
    ): void => {
      // Percept publishes ambience separately, often after its speech track.
      // Never replace roomio_audio with the near-silent background stream.
      if (publication.trackName === 'background_audio') return;
      if (track.kind === Track.Kind.Audio) {
        this.remoteAudioStream = wrapTrackInMediaStream(track.mediaStreamTrack);
        this.emit('remoteAudioTrackChanged', { stream: this.remoteAudioStream });
      }
    };

    const handleTrackUnsubscribed = (
      track: RemoteTrack,
      _publication: RemoteTrackPublication,
      _participant: RemoteParticipant,
    ): void => {
      if (track.kind === Track.Kind.Audio &&
          this.remoteAudioStream?.getTracks().includes(track.mediaStreamTrack)) {
        this.remoteAudioStream = null;
        this.emit('remoteAudioTrackChanged', { stream: null });
      }
    };

    const handleLocalTrackUnpublished = (publication: LocalTrackPublication): void => {
      if (publication.source === Track.Source.Microphone && this.localAudioTrack) {
        this.clearLocalAudioState();
        this.emit('localAudioTrackChanged', { stream: null, muted: true });
      } else if (
        (publication.source === Track.Source.ScreenShare ||
          publication.source === Track.Source.Camera) &&
        this.localVideoSource !== 'off'
      ) {
        const matchesSource =
          (publication.source === Track.Source.ScreenShare && this.localVideoSource === 'screen') ||
          (publication.source === Track.Source.Camera && this.localVideoSource === 'camera');
        if (matchesSource) {
          const endedByBrowser = !this.programmaticVideoStop;
          this.clearLocalVideoState();
          this.emit('localVideoTrackChanged', {
            stream: null,
            source: 'off',
            endedByBrowser,
          });
        }
      }
    };

    const handleTrackMuted = (publication: TrackPublication, participant: Participant): void => {
      if (
        participant === room.localParticipant &&
        publication.source === Track.Source.Microphone &&
        this.localAudioTrack
      ) {
        this.emit('localAudioTrackChanged', { stream: this.localAudioStream, muted: true });
      }
    };

    const handleTrackUnmuted = (publication: TrackPublication, participant: Participant): void => {
      if (
        participant === room.localParticipant &&
        publication.source === Track.Source.Microphone &&
        this.localAudioTrack
      ) {
        this.emit('localAudioTrackChanged', { stream: this.localAudioStream, muted: false });
      }
    };

    const handleMediaDevicesError = (error: Error, kind?: MediaDeviceKind): void => {
      const ctx = kind === 'videoinput' ? 'camera' : 'mic';
      this.emit('connectionError', mapMediaDeviceError(error, ctx));
    };

    const handleDataReceived = (
      payload: Uint8Array,
      _participant?: RemoteParticipant,
      _kind?: unknown,
      topic?: string,
    ): void => {
      this.handleIncomingDataPacket(payload, topic);
    };

    room.on(RoomEvent.Connected, handleConnected);
    room.on(RoomEvent.Reconnecting, handleReconnecting);
    room.on(RoomEvent.Reconnected, handleReconnected);
    room.on(RoomEvent.Disconnected, handleDisconnected);
    room.on(RoomEvent.AudioPlaybackStatusChanged, handleAudioPlaybackChanged);
    room.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    room.on(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);
    room.on(RoomEvent.LocalTrackUnpublished, handleLocalTrackUnpublished);
    room.on(RoomEvent.TrackMuted, handleTrackMuted);
    room.on(RoomEvent.TrackUnmuted, handleTrackUnmuted);
    room.on(RoomEvent.MediaDevicesError, handleMediaDevicesError);
    room.on(RoomEvent.DataReceived, handleDataReceived);
    room.on(RoomEvent.ActiveSpeakersChanged, handleActiveSpeakersChanged);

    return () => {
      room.off(RoomEvent.Connected, handleConnected);
      room.off(RoomEvent.Reconnecting, handleReconnecting);
      room.off(RoomEvent.Reconnected, handleReconnected);
      room.off(RoomEvent.Disconnected, handleDisconnected);
      room.off(RoomEvent.AudioPlaybackStatusChanged, handleAudioPlaybackChanged);
      room.off(RoomEvent.TrackSubscribed, handleTrackSubscribed);
      room.off(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);
      room.off(RoomEvent.LocalTrackUnpublished, handleLocalTrackUnpublished);
      room.off(RoomEvent.TrackMuted, handleTrackMuted);
      room.off(RoomEvent.TrackUnmuted, handleTrackUnmuted);
      room.off(RoomEvent.MediaDevicesError, handleMediaDevicesError);
      room.off(RoomEvent.DataReceived, handleDataReceived);
      room.off(RoomEvent.ActiveSpeakersChanged, handleActiveSpeakersChanged);
    };
  }

  private handleIncomingDataPacket(payload: Uint8Array, topic?: string): void {
    if (
      topic !== DATA_TOPICS.TRANSCRIPT &&
      topic !== DATA_TOPICS.WORKFLOW &&
      topic !== DATA_TOPICS.CONTROL_S2C
    ) {
      return;
    }

    let parsed: unknown;
    try {
      const json = this.textDecoder.decode(payload);
      parsed = JSON.parse(json) as unknown;
    } catch (error) {
      this.emit('malformedWirePayload', { topic, raw: payload, error });
      return;
    }

    if (topic === DATA_TOPICS.TRANSCRIPT) {
      const result = TranscriptWireEventSchema.safeParse(parsed);
      if (result.success) {
        this.emit('transcriptEvent', result.data);
      } else {
        this.emit('malformedWirePayload', { topic, raw: parsed, error: result.error });
      }
      return;
    }

    if (topic === DATA_TOPICS.WORKFLOW) {
      const result = WorkflowWireEventSchema.safeParse(parsed);
      if (result.success) {
        this.emit('workflowEvent', result.data);
      } else {
        this.emit('malformedWirePayload', { topic, raw: parsed, error: result.error });
      }
      return;
    }

    const result = ServerControlEventSchema.safeParse(parsed);
    if (result.success) {
      this.emit('controlEvent', result.data);
    } else {
      this.emit('malformedWirePayload', { topic, raw: parsed, error: result.error });
    }
  }

  private registerPendingRpcHandlers(room: Room): void {
    for (const [method, handler] of this.rpcHandlers.entries()) {
      this.attachRpcHandlerToRoom(room, method, handler);
    }
  }

  private attachRpcHandlerToRoom(room: Room, method: string, handler: RpcHandler): void {
    try {
      room.unregisterRpcMethod(method);
    } catch {
      // Ignore if not previously registered.
    }
    room.registerRpcMethod(method, async (data) => String(await handler(data.payload)));
  }

  private bindLocalAudioEnded(track: LocalAudioTrack): void {
    this.localAudioEndedCleanup?.();
    const mediaTrack = track.mediaStreamTrack;
    if (!mediaTrack || typeof mediaTrack.addEventListener !== 'function') {
      return;
    }

    const onEnded = (): void => {
      if (this.localAudioTrack !== track) {
        return;
      }
      this.clearLocalAudioState();
      this.emit('localAudioTrackChanged', { stream: null, muted: true });
    };

    mediaTrack.addEventListener('ended', onEnded);
    this.localAudioEndedCleanup = () => {
      mediaTrack.removeEventListener('ended', onEnded);
    };
  }

  private bindLocalVideoEnded(track: LocalVideoTrack, source: 'camera' | 'screen'): void {
    this.localVideoEndedCleanup?.();
    const mediaTrack = track.mediaStreamTrack;
    if (!mediaTrack || typeof mediaTrack.addEventListener !== 'function') {
      return;
    }

    const onEnded = (): void => {
      const currentTrack = source === 'screen' ? this.localScreenTrack : this.localCameraTrack;
      if (currentTrack !== track || this.localVideoSource !== source) {
        return;
      }

      const endedByBrowser = !this.programmaticVideoStop;
      this.clearLocalVideoState();

      if (this.room?.localParticipant) {
        try {
          void this.room.localParticipant.unpublishTrack(track, false);
        } catch {
          // Ignore unpublish failures on ended tracks.
        }
      }

      this.emit('localVideoTrackChanged', {
        stream: null,
        source: 'off',
        endedByBrowser,
      });
    };

    mediaTrack.addEventListener('ended', onEnded);
    this.localVideoEndedCleanup = () => {
      mediaTrack.removeEventListener('ended', onEnded);
    };
  }

  private async disableVideoSourceInternal(
    source: 'camera' | 'screen',
    emitOffEvent: boolean,
  ): Promise<void> {
    const track = source === 'screen' ? this.localScreenTrack : this.localCameraTrack;
    if (!track) {
      return;
    }

    this.programmaticVideoStop = true;
    try {
      this.clearLocalVideoState();
      if (this.room?.localParticipant) {
        await this.room.localParticipant.unpublishTrack(track, true);
      } else {
        track.stop();
      }
      if (emitOffEvent) {
        this.emit('localVideoTrackChanged', {
          stream: null,
          source: 'off',
          endedByBrowser: false,
        });
      }
    } finally {
      this.programmaticVideoStop = false;
    }
  }

  private clearLocalAudioState(): void {
    this.localAudioEndedCleanup?.();
    this.localAudioEndedCleanup = null;
    this.localAudioTrack = null;
    this.localAudioStream = null;
  }

  private clearLocalVideoState(): void {
    this.localVideoEndedCleanup?.();
    this.localVideoEndedCleanup = null;
    this.localCameraTrack = null;
    this.localScreenTrack = null;
    this.localVideoStream = null;
    this.localVideoSource = 'off';
    this.visionPaused = false;
    void this.videoController.stop();
  }

  private async teardownLocalMedia(): Promise<void> {
    this.closeInput();
    this.programmaticVideoStop = true;
    try {
      const audioTrack = this.localAudioTrack;
      const cameraTrack = this.localCameraTrack;
      const screenTrack = this.localScreenTrack;

      this.clearLocalAudioState();
      this.clearLocalVideoState();
      this.remoteAudioStream = null;

      audioTrack?.stop();
      cameraTrack?.stop();
      screenTrack?.stop();
    } finally {
      this.programmaticVideoStop = false;
    }
  }

  private cleanupRoomListeners(): void {
    this.roomEventCleanup?.();
    this.roomEventCleanup = null;
  }

  private async cleanupRoomInstance(room: Room): Promise<void> {
    useFoundingStore.setState({ email: null, sendCommand: null });
    for (const topic of ['bonkoai.tree', 'bonkoai.status', 'bonkoai.email']) {
      try { room.unregisterTextStreamHandler(topic); } catch { /* Already removed. */ }
    }
    if (this.room === room) {
      this.room = null;
    }

    for (const method of this.rpcHandlers.keys()) {
      try {
        room.unregisterRpcMethod(method);
      } catch {
        // Ignore if already unregistered.
      }
    }

    try {
      await room.disconnect(true);
    } finally {
      this.cleanupRoomListeners();
    }
  }
}

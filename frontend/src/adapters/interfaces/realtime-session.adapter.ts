import type {
  ClientControlEvent,
  IceServerConfig,
  ServerControlEvent,
  TranscriptWireEvent,
  WorkflowWireEvent,
} from '@/contracts';

export type ConnectionErrorCode =
  | 'PERMISSION_DENIED'
  | 'PERMISSION_DISMISSED'
  | 'PERMISSION_BLOCKED_BY_SYSTEM'
  | 'DEVICE_NOT_FOUND'
  | 'DEVICE_IN_USE'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_FETCH_FAILED'
  | 'NETWORK_OFFLINE'
  | 'WEBSOCKET_CLOSED'
  | 'ICE_CONNECTION_FAILED'
  | 'ROOM_CONNECTION_TIMEOUT'
  | 'SERVER_SHUTDOWN'
  | 'SESSION_EXPIRED'
  | 'AUDIO_PLAYBACK_BLOCKED'
  | 'SCREEN_SHARE_NOT_SUPPORTED'
  | 'SCREEN_SHARE_CANCELLED'
  | 'UNKNOWN_TRANSPORT_ERROR';

export interface ConnectTransportParams {
  readonly sessionId: string;
  readonly wsUrl: string;
  readonly token: string;
  readonly roomName: string;
  readonly participantIdentity: string;
  readonly iceServers?: readonly IceServerConfig[];
  readonly enableMic?: boolean;
  readonly micDeviceId?: string;
  readonly cameraDeviceId?: string;
}

export interface FrameMetadata {
  readonly frameSeq: number;
  readonly source: 'camera' | 'screen';
  readonly width: number;
  readonly height: number;
  readonly capturedAtMs: number;
  readonly mimeType?: 'image/webp' | 'image/jpeg';
}

export interface ScreenShareOptions {
  readonly maxFps?: 1 | 2;
  readonly contentHint?: 'text' | 'detail' | 'motion';
}

export type RpcHandler = (payload: string) => Promise<string> | string;

export interface TransportEvents {
  readonly connected: { readonly roomName: string };
  readonly disconnected: { readonly reason: string; readonly willReconnect: boolean };
  readonly reconnecting: { readonly attempt: number };
  readonly reconnected: { readonly roomName: string };
  readonly connectionError: {
    readonly code: ConnectionErrorCode;
    readonly retryable: boolean;
    readonly cause?: unknown;
  };
  readonly audioPlaybackChanged: { readonly canPlaybackAudio: boolean };
  readonly localAudioTrackChanged: {
    readonly stream: MediaStream | null;
    readonly muted: boolean;
  };
  readonly remoteAudioTrackChanged: { readonly stream: MediaStream | null };
  readonly localVideoTrackChanged: {
    readonly stream: MediaStream | null;
    readonly source: 'off' | 'camera' | 'screen';
    readonly endedByBrowser?: boolean;
  };
  readonly transcriptEvent: TranscriptWireEvent;
  readonly workflowEvent: WorkflowWireEvent;
  readonly controlEvent: ServerControlEvent;
  readonly malformedWirePayload: {
    readonly topic: string;
    readonly raw: unknown;
    readonly error: unknown;
  };
}

export interface RealtimeSessionAdapter {
  connect(params: ConnectTransportParams): Promise<void>;
  disconnect(reason?: string): Promise<void>;
  isConnected(): boolean;

  canPlaybackAudio(): boolean;
  unlockAudioPlayback(): Promise<boolean>;

  holdSpeech?(pressed: boolean, deviceId?: string): Promise<void>;
  setMicEnabled(enabled: boolean, deviceId?: string): Promise<void>;
  setCameraEnabled(enabled: boolean, deviceId?: string): Promise<void>;
  setScreenShareEnabled(enabled: boolean, options?: ScreenShareOptions): Promise<void>;
  setVisionPaused(paused: boolean): Promise<void>;
  switchDevice(
    kind: 'audioinput' | 'videoinput' | 'audiooutput',
    deviceId: string,
  ): Promise<void>;

  publishControl(event: ClientControlEvent): Promise<void>;
  sendFrame(blob: Blob | Uint8Array, metadata: FrameMetadata): Promise<void>;
  invokeRpc(method: string, payload: string, timeoutMs?: number): Promise<string>;
  registerRpcHandler(method: string, handler: RpcHandler): () => void;

  getLocalAudioStream(): MediaStream | null;
  getRemoteAudioStream(): MediaStream | null;
  getLocalVideoStream(): MediaStream | null;

  on<K extends keyof TransportEvents>(
    event: K,
    handler: (payload: TransportEvents[K]) => void,
  ): () => void;
}

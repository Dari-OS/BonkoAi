import { fromPromise } from 'xstate';
import type {
  ApiErrorCode,
  CreateSessionRequest,
  CreateSessionResponse,
  ExtendSessionResponse,
  MediaModality,
  RefreshTokenResponse,
} from '@/contracts';
import { PROTOCOL_VERSION } from '@/contracts';
import {
  SessionApiError,
  type ConnectionErrorCode,
  type ConnectTransportParams,
  type RealtimeSessionAdapter,
  type SessionApiClient,
} from '@/adapters/interfaces';

export interface PermissionGrantResult {
  readonly audioGranted: boolean;
  readonly videoGranted: boolean;
  readonly micDeviceId?: string;
  readonly cameraDeviceId?: string;
}

export type PermissionRequester = (params: {
  readonly audio: boolean;
  readonly video: boolean;
  readonly micDeviceId?: string;
  readonly cameraDeviceId?: string;
  readonly signal: AbortSignal;
}) => Promise<PermissionGrantResult>;

export interface MachineActorErrorParams {
  readonly code: ConnectionErrorCode;
  readonly retryable: boolean;
  readonly message: string;
  readonly apiErrorCode?: ApiErrorCode;
  readonly cause?: unknown;
}

export class MachineActorError extends Error {
  readonly code: ConnectionErrorCode;
  readonly retryable: boolean;
  readonly apiErrorCode?: ApiErrorCode;
  override readonly cause?: unknown;

  constructor(params: MachineActorErrorParams) {
    super(params.message);
    this.name = 'MachineActorError';
    this.code = params.code;
    this.retryable = params.retryable;
    this.apiErrorCode = params.apiErrorCode;
    this.cause = params.cause;
  }
}

const KNOWN_CONNECTION_ERROR_CODES: ReadonlySet<ConnectionErrorCode> = new Set([
  'PERMISSION_DENIED',
  'PERMISSION_DISMISSED',
  'PERMISSION_BLOCKED_BY_SYSTEM',
  'DEVICE_NOT_FOUND',
  'DEVICE_IN_USE',
  'TOKEN_EXPIRED',
  'TOKEN_FETCH_FAILED',
  'NETWORK_OFFLINE',
  'WEBSOCKET_CLOSED',
  'ICE_CONNECTION_FAILED',
  'ROOM_CONNECTION_TIMEOUT',
  'SERVER_SHUTDOWN',
  'SESSION_EXPIRED',
  'AUDIO_PLAYBACK_BLOCKED',
  'SCREEN_SHARE_NOT_SUPPORTED',
  'SCREEN_SHARE_CANCELLED',
  'UNKNOWN_TRANSPORT_ERROR',
]);

function isConnectionErrorCode(value: unknown): value is ConnectionErrorCode {
  return typeof value === 'string' && KNOWN_CONNECTION_ERROR_CODES.has(value as ConnectionErrorCode);
}

export function mapApiErrorToConnectionCode(code: ApiErrorCode): {
  readonly code: ConnectionErrorCode;
  readonly retryable: boolean;
} {
  switch (code) {
    case 'TOKEN_EXPIRED':
      return { code: 'TOKEN_EXPIRED', retryable: true };
    case 'SESSION_EXPIRED':
    case 'SESSION_NOT_FOUND':
      return { code: 'SESSION_EXPIRED', retryable: false };
    case 'UNAUTHORIZED':
    case 'CAPABILITY_UNAVAILABLE':
    case 'INVALID_REQUEST':
      return { code: 'TOKEN_FETCH_FAILED', retryable: false };
    case 'RATE_LIMITED':
    case 'INTERNAL_ERROR':
      return { code: 'TOKEN_FETCH_FAILED', retryable: true };
  }
}

function isObjectWithCode(error: unknown): error is {
  code?: unknown;
  retryable?: unknown;
  message?: unknown;
  apiErrorCode?: unknown;
  name?: unknown;
} {
  return typeof error === 'object' && error !== null;
}

export function normalizeConnectionError(
  error: unknown,
  fallbackCode: ConnectionErrorCode = 'UNKNOWN_TRANSPORT_ERROR',
): MachineActorError {
  if (error instanceof MachineActorError) {
    return error;
  }

  if (error instanceof SessionApiError) {
    const mapped = mapApiErrorToConnectionCode(error.code);
    return new MachineActorError({
      code: mapped.code,
      retryable: error.retryable && mapped.retryable,
      apiErrorCode: error.code,
      message: error.message,
      cause: error,
    });
  }

  if (isObjectWithCode(error)) {
    if (isConnectionErrorCode(error.code)) {
      const retryable =
        typeof error.retryable === 'boolean'
          ? error.retryable
          : error.code !== 'SESSION_EXPIRED' &&
            error.code !== 'SERVER_SHUTDOWN' &&
            error.code !== 'PERMISSION_BLOCKED_BY_SYSTEM' &&
            error.code !== 'SCREEN_SHARE_NOT_SUPPORTED';
      return new MachineActorError({
        code: error.code,
        retryable,
        apiErrorCode:
          typeof error.apiErrorCode === 'string'
            ? (error.apiErrorCode as ApiErrorCode)
            : undefined,
        message: typeof error.message === 'string' ? error.message : error.code,
        cause: error,
      });
    }

    const name = typeof error.name === 'string' ? error.name : '';
    const message = typeof error.message === 'string' ? error.message : String(error);

    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      const blockedBySystem = /by system/i.test(message);
      return new MachineActorError({
        code: blockedBySystem ? 'PERMISSION_BLOCKED_BY_SYSTEM' : 'PERMISSION_DENIED',
        retryable: !blockedBySystem,
        message,
        cause: error,
      });
    }

    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return new MachineActorError({
        code: 'DEVICE_NOT_FOUND',
        retryable: true,
        message,
        cause: error,
      });
    }

    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return new MachineActorError({
        code: 'DEVICE_IN_USE',
        retryable: true,
        message,
        cause: error,
      });
    }

    if (name === 'AbortError') {
      return new MachineActorError({
        code: 'PERMISSION_DISMISSED',
        retryable: true,
        message,
        cause: error,
      });
    }
  }

  const message = error instanceof Error ? error.message : String(error);
  let inferredCode = fallbackCode;
  if (/offline|network/i.test(message)) {
    inferredCode = 'NETWORK_OFFLINE';
  } else if (/timeout|timed out/i.test(message)) {
    inferredCode = 'ROOM_CONNECTION_TIMEOUT';
  } else if (/ice/i.test(message)) {
    inferredCode = 'ICE_CONNECTION_FAILED';
  } else if (/token.*expired|jwt.*expired/i.test(message)) {
    inferredCode = 'TOKEN_EXPIRED';
  }

  return new MachineActorError({
    code: inferredCode,
    retryable:
      inferredCode !== 'SESSION_EXPIRED' &&
      inferredCode !== 'SERVER_SHUTDOWN' &&
      inferredCode !== 'PERMISSION_BLOCKED_BY_SYSTEM',
    message,
    cause: error,
  });
}

function stopMediaStreamTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

async function defaultRequestMediaPermissions(params: {
  readonly audio: boolean;
  readonly video: boolean;
  readonly micDeviceId?: string;
  readonly cameraDeviceId?: string;
}): Promise<PermissionGrantResult> {
  if (!params.audio && !params.video) {
    return { audioGranted: false, videoGranted: false };
  }

  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new MachineActorError({
      code: 'DEVICE_NOT_FOUND',
      retryable: true,
      message: 'Browser mediaDevices.getUserMedia is unavailable',
    });
  }

  const constraints: MediaStreamConstraints = {
    audio: params.audio
      ? params.micDeviceId
        ? { deviceId: { exact: params.micDeviceId } }
        : true
      : false,
    video: params.video
      ? params.cameraDeviceId
        ? { deviceId: { exact: params.cameraDeviceId } }
        : true
      : false,
  };

  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    stopMediaStreamTracks(stream);
    return {
      audioGranted: params.audio,
      videoGranted: params.video,
      micDeviceId: params.micDeviceId,
      cameraDeviceId: params.cameraDeviceId,
    };
  } catch (error) {
    if (
      isObjectWithCode(error) &&
      error.name === 'OverconstrainedError' &&
      (params.micDeviceId || params.cameraDeviceId)
    ) {
      const fallbackStream = await navigator.mediaDevices.getUserMedia({
        audio: params.audio,
        video: params.video,
      });
      stopMediaStreamTracks(fallbackStream);
      return {
        audioGranted: params.audio,
        videoGranted: params.video,
      };
    }
    throw error;
  }
}

export interface RequestPermissionsActorInput {
  readonly requestedModalities: readonly MediaModality[];
  readonly requestMediaPermissions?: PermissionRequester;
  readonly micDeviceId?: string;
  readonly cameraDeviceId?: string;
}

export const requestPermissionsActor = fromPromise<
  PermissionGrantResult,
  RequestPermissionsActorInput
>(async ({ input, signal }) => {
  const needsAudio = input.requestedModalities.includes('voice');
  const needsVideo = input.requestedModalities.includes('camera');

  if (!needsAudio && !needsVideo) {
    return { audioGranted: false, videoGranted: false };
  }

  try {
    if (input.requestMediaPermissions) {
      return await input.requestMediaPermissions({
        audio: needsAudio,
        video: needsVideo,
        micDeviceId: input.micDeviceId,
        cameraDeviceId: input.cameraDeviceId,
        signal,
      });
    }

    return await defaultRequestMediaPermissions({
      audio: needsAudio,
      video: needsVideo,
      micDeviceId: input.micDeviceId,
      cameraDeviceId: input.cameraDeviceId,
    });
  } catch (error) {
    throw normalizeConnectionError(error, 'PERMISSION_DENIED');
  }
});

export type FetchSessionTokenActorInput =
  | {
      readonly mode: 'create';
      readonly apiClient?: SessionApiClient;
      readonly request: CreateSessionRequest;
    }
  | {
      readonly mode: 'refresh';
      readonly apiClient?: SessionApiClient;
      readonly sessionId: string;
      readonly reason: 'expiring_soon' | 'reconnect';
      readonly resumeFromSeq: number;
    };

export type FetchSessionTokenOutput =
  | { readonly kind: 'created'; readonly session: CreateSessionResponse }
  | { readonly kind: 'refreshed'; readonly refresh: RefreshTokenResponse };

export const fetchSessionTokenActor = fromPromise<
  FetchSessionTokenOutput,
  FetchSessionTokenActorInput
>(async ({ input, signal }) => {
  if (!input.apiClient) {
    throw new MachineActorError({
      code: 'TOKEN_FETCH_FAILED',
      retryable: false,
      message: 'SessionApiClient is not configured',
    });
  }

  try {
    if (input.mode === 'create') {
      const session = await input.apiClient.createSession(input.request, signal);
      return { kind: 'created', session };
    }

    const refresh = await input.apiClient.refreshToken(
      input.sessionId,
      {
        reason: input.reason,
        resumeFromSeq: input.resumeFromSeq,
      },
      signal,
    );
    return { kind: 'refreshed', refresh };
  } catch (error) {
    throw normalizeConnectionError(error, 'TOKEN_FETCH_FAILED');
  }
});

export interface ConnectTransportActorInput {
  readonly adapter?: RealtimeSessionAdapter;
  readonly params: ConnectTransportParams;
}

export interface ConnectTransportOutput {
  readonly roomName: string;
  readonly canPlaybackAudio: boolean;
}

export const connectTransportActor = fromPromise<
  ConnectTransportOutput,
  ConnectTransportActorInput
>(async ({ input, signal }) => {
  if (!input.adapter) {
    throw new MachineActorError({
      code: 'UNKNOWN_TRANSPORT_ERROR',
      retryable: false,
      message: 'RealtimeSessionAdapter is not configured',
    });
  }

  const onAbort = () => {
    void input.adapter?.disconnect('aborted');
  };
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    await input.adapter.connect(input.params);
    if (signal.aborted) {
      await input.adapter.disconnect('aborted');
      throw new MachineActorError({
        code: 'WEBSOCKET_CLOSED',
        retryable: true,
        message: 'Connection attempt was cancelled',
      });
    }
    return {
      roomName: input.params.roomName,
      canPlaybackAudio: input.adapter.canPlaybackAudio(),
    };
  } catch (error) {
    throw normalizeConnectionError(error, 'UNKNOWN_TRANSPORT_ERROR');
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
});

export interface UnlockAudioActorInput {
  readonly adapter?: RealtimeSessionAdapter;
  readonly resumeAudioContext?: () => Promise<void> | void;
}

export const unlockAudioActor = fromPromise<boolean, UnlockAudioActorInput>(async ({ input }) => {
  try {
    await input.resumeAudioContext?.();
    if (!input.adapter) {
      return true;
    }
    return await input.adapter.unlockAudioPlayback();
  } catch (error) {
    throw normalizeConnectionError(error, 'AUDIO_PLAYBACK_BLOCKED');
  }
});

export interface ExtendSessionActorInput {
  readonly apiClient?: SessionApiClient;
  readonly adapter?: RealtimeSessionAdapter;
  readonly sessionId: string;
  readonly extendBySec: number;
  readonly commandId: string;
  readonly clientSeq: number;
}

export const extendSessionActor = fromPromise<ExtendSessionResponse, ExtendSessionActorInput>(
  async ({ input, signal }) => {
    if (!input.apiClient) {
      throw new MachineActorError({
        code: 'UNKNOWN_TRANSPORT_ERROR',
        retryable: true,
        message: 'SessionApiClient is not configured',
      });
    }

    const result = await input.apiClient.extendSession(
      input.sessionId,
      { extendBySec: input.extendBySec },
      signal,
    );

    if (input.adapter?.isConnected()) {
      try {
        await input.adapter.publishControl({
          protocolVersion: PROTOCOL_VERSION,
          sessionId: input.sessionId,
          commandId: input.commandId,
          clientSeq: input.clientSeq,
          sentAtMs: Date.now(),
          type: 'session.extend_timeout',
          payload: { requestedExtensionSec: input.extendBySec },
        });
      } catch {
        // REST extension already succeeded; control notification is best-effort.
      }
    }

    return result;
  },
);

export interface RefreshTokenActorInput {
  readonly apiClient?: SessionApiClient;
  readonly sessionId: string;
  readonly resumeFromSeq: number;
}

export const refreshTokenActor = fromPromise<RefreshTokenResponse, RefreshTokenActorInput>(
  async ({ input, signal }) => {
    if (!input.apiClient) {
      throw new MachineActorError({
        code: 'TOKEN_FETCH_FAILED',
        retryable: false,
        message: 'SessionApiClient is not configured',
      });
    }

    try {
      return await input.apiClient.refreshToken(
        input.sessionId,
        {
          reason: 'expiring_soon',
          resumeFromSeq: input.resumeFromSeq,
        },
        signal,
      );
    } catch (error) {
      throw normalizeConnectionError(error, 'TOKEN_FETCH_FAILED');
    }
  },
);

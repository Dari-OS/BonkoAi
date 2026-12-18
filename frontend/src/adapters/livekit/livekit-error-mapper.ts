import {
  ConnectionError,
  ConnectionErrorReason,
  DeviceUnsupportedError,
  DisconnectReason,
  MediaDeviceFailure,
} from 'livekit-client';
import type { ConnectionErrorCode } from '@/adapters/interfaces';

export interface MappedConnectionError {
  readonly code: ConnectionErrorCode;
  readonly retryable: boolean;
  readonly cause?: unknown;
}

export type ErrorMappingContext =
  | 'connect'
  | 'mic'
  | 'camera'
  | 'screenshare'
  | 'audioplayback'
  | 'transport';

function getErrorName(error: unknown): string {
  if (error instanceof Error) {
    return error.name;
  }
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const name = (error as { name?: unknown }).name;
    return typeof name === 'string' ? name : '';
  }
  return '';
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const msg = (error as { message?: unknown }).message;
    return typeof msg === 'string' ? msg : '';
  }
  return '';
}

function isBrowserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function isConnectionErrorLike(
  error: unknown,
): error is {
  readonly name: string;
  readonly reason: ConnectionErrorReason;
  readonly status?: number;
  readonly context?: unknown;
  readonly message?: string;
} {
  if (error instanceof ConnectionError) {
    return true;
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'ConnectionError' &&
    'reason' in error &&
    typeof (error as { reason?: unknown }).reason === 'number'
  );
}

/**
 * Maps browser/LiveKit media capture and device errors to ConnectionErrorCode.
 */
export function mapMediaDeviceError(
  error: unknown,
  context: 'mic' | 'camera' | 'screenshare' = 'mic',
): MappedConnectionError {
  const name = getErrorName(error);
  const message = getErrorMessage(error).toLowerCase();
  const failure = MediaDeviceFailure.getFailure(error);

  if (
    error instanceof DeviceUnsupportedError ||
    name === 'DeviceUnsupportedError' ||
    name === 'NotSupportedError'
  ) {
    if (context === 'screenshare') {
      return { code: 'SCREEN_SHARE_NOT_SUPPORTED', retryable: false, cause: error };
    }
    return { code: 'DEVICE_NOT_FOUND', retryable: false, cause: error };
  }

  if (
    failure === MediaDeviceFailure.PermissionDenied ||
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError'
  ) {
    if (message.includes('by system') || message.includes('system settings')) {
      return { code: 'PERMISSION_BLOCKED_BY_SYSTEM', retryable: false, cause: error };
    }
    if (context === 'screenshare') {
      return { code: 'SCREEN_SHARE_CANCELLED', retryable: true, cause: error };
    }
    if (message.includes('dismiss') || message.includes('ignored')) {
      return { code: 'PERMISSION_DISMISSED', retryable: true, cause: error };
    }
    return { code: 'PERMISSION_DENIED', retryable: false, cause: error };
  }

  if (name === 'AbortError') {
    if (context === 'screenshare') {
      return { code: 'SCREEN_SHARE_CANCELLED', retryable: true, cause: error };
    }
    return { code: 'PERMISSION_DISMISSED', retryable: true, cause: error };
  }

  if (
    failure === MediaDeviceFailure.NotFound ||
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError'
  ) {
    return { code: 'DEVICE_NOT_FOUND', retryable: false, cause: error };
  }

  if (
    failure === MediaDeviceFailure.DeviceInUse ||
    name === 'NotReadableError' ||
    name === 'TrackStartError'
  ) {
    return { code: 'DEVICE_IN_USE', retryable: true, cause: error };
  }

  if (context === 'screenshare' && (name === 'TypeError' || message.includes('getdisplaymedia'))) {
    return { code: 'SCREEN_SHARE_NOT_SUPPORTED', retryable: false, cause: error };
  }

  return { code: 'UNKNOWN_TRANSPORT_ERROR', retryable: true, cause: error };
}

/**
 * Maps LiveKit DisconnectReason values into ConnectionErrorCode and user-intent metadata.
 */
export function mapDisconnectReason(
  reason?: DisconnectReason,
): MappedConnectionError & { readonly expectedByUser: boolean } {
  switch (reason) {
    case DisconnectReason.CLIENT_INITIATED:
      return { code: 'WEBSOCKET_CLOSED', retryable: false, expectedByUser: true };

    case DisconnectReason.SERVER_SHUTDOWN:
      return { code: 'SERVER_SHUTDOWN', retryable: true, expectedByUser: false };

    case DisconnectReason.ROOM_DELETED:
    case DisconnectReason.ROOM_CLOSED:
    case DisconnectReason.PARTICIPANT_REMOVED:
    case DisconnectReason.DUPLICATE_IDENTITY:
      return { code: 'SESSION_EXPIRED', retryable: false, expectedByUser: false };

    case DisconnectReason.STATE_MISMATCH:
      return { code: 'TOKEN_EXPIRED', retryable: true, expectedByUser: false };

    case DisconnectReason.CONNECTION_TIMEOUT:
      return { code: 'ROOM_CONNECTION_TIMEOUT', retryable: true, expectedByUser: false };

    case DisconnectReason.MEDIA_FAILURE:
      return { code: 'ICE_CONNECTION_FAILED', retryable: true, expectedByUser: false };

    case DisconnectReason.JOIN_FAILURE:
    case DisconnectReason.SIGNAL_CLOSE:
    case DisconnectReason.MIGRATION:
      return { code: 'WEBSOCKET_CLOSED', retryable: true, expectedByUser: false };

    case DisconnectReason.AGENT_ERROR:
    case DisconnectReason.UNKNOWN_REASON:
    default:
      return { code: 'UNKNOWN_TRANSPORT_ERROR', retryable: true, expectedByUser: false };
  }
}

/**
 * Maps LiveKit transport, token, ICE, audio playback, and DOMException failures cleanly.
 */
export function mapLiveKitError(
  error: unknown,
  context: ErrorMappingContext = 'transport',
): MappedConnectionError {
  if (context === 'audioplayback') {
    return { code: 'AUDIO_PLAYBACK_BLOCKED', retryable: true, cause: error };
  }

  if (context === 'mic' || context === 'camera' || context === 'screenshare') {
    const mediaMapped = mapMediaDeviceError(error, context);
    if (mediaMapped.code !== 'UNKNOWN_TRANSPORT_ERROR') {
      return mediaMapped;
    }
  }

  if (isConnectionErrorLike(error)) {
    const message = getErrorMessage(error).toLowerCase();
    switch (error.reason) {
      case ConnectionErrorReason.NotAllowed:
        if (
          error.status === 401 ||
          message.includes('expired') ||
          message.includes('token') ||
          message.includes('unauthorized')
        ) {
          return { code: 'TOKEN_EXPIRED', retryable: true, cause: error };
        }
        return { code: 'SESSION_EXPIRED', retryable: false, cause: error };

      case ConnectionErrorReason.Timeout:
        return { code: 'ROOM_CONNECTION_TIMEOUT', retryable: true, cause: error };

      case ConnectionErrorReason.WebSocket:
        return {
          code: isBrowserOffline() ? 'NETWORK_OFFLINE' : 'WEBSOCKET_CLOSED',
          retryable: true,
          cause: error,
        };

      case ConnectionErrorReason.ServerUnreachable:
        return {
          code: isBrowserOffline() ? 'NETWORK_OFFLINE' : 'WEBSOCKET_CLOSED',
          retryable: true,
          cause: error,
        };

      case ConnectionErrorReason.LeaveRequest:
        return {
          ...mapDisconnectReason(error.context as DisconnectReason | undefined),
          cause: error,
        };

      case ConnectionErrorReason.InternalError:
      case ConnectionErrorReason.ServiceNotFound:
      case ConnectionErrorReason.Cancelled:
      default:
        return {
          code: isBrowserOffline() ? 'NETWORK_OFFLINE' : 'UNKNOWN_TRANSPORT_ERROR',
          retryable: true,
          cause: error,
        };
    }
  }

  if (isBrowserOffline()) {
    return { code: 'NETWORK_OFFLINE', retryable: true, cause: error };
  }

  const message = getErrorMessage(error).toLowerCase();

  if (message.includes('timeout') || message.includes('timed out')) {
    return { code: 'ROOM_CONNECTION_TIMEOUT', retryable: true, cause: error };
  }
  if (message.includes('ice') || message.includes('peerconnection') || message.includes('dtls')) {
    return { code: 'ICE_CONNECTION_FAILED', retryable: true, cause: error };
  }
  if (message.includes('autoplay') || message.includes('audio playback')) {
    return { code: 'AUDIO_PLAYBACK_BLOCKED', retryable: true, cause: error };
  }
  if (message.includes('websocket') || message.includes('signal')) {
    return { code: 'WEBSOCKET_CLOSED', retryable: true, cause: error };
  }
  if (
    message.includes('token') ||
    message.includes('jwt') ||
    message.includes('expired') ||
    message.includes('401')
  ) {
    return { code: 'TOKEN_EXPIRED', retryable: true, cause: error };
  }

  return { code: 'UNKNOWN_TRANSPORT_ERROR', retryable: true, cause: error };
}

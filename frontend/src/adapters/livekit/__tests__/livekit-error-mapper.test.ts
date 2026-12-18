import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ConnectionError,
  DeviceUnsupportedError,
  DisconnectReason,
  MediaDeviceFailure,
} from 'livekit-client';
import {
  mapDisconnectReason,
  mapLiveKitError,
  mapMediaDeviceError,
} from '../livekit-error-mapper';

describe('livekit-error-mapper', () => {
  const originalNavigator = globalThis.navigator;

  afterEach(() => {
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
    });
  });

  it('maps media device DOMExceptions and MediaDeviceFailure variants accurately', () => {
    const sysBlocked = new DOMException('Permission denied by system', 'NotAllowedError');
    expect(mapMediaDeviceError(sysBlocked, 'mic')).toMatchObject({
      code: 'PERMISSION_BLOCKED_BY_SYSTEM',
      retryable: false,
    });

    const dismissed = new DOMException('Permission dismissed', 'NotAllowedError');
    expect(mapMediaDeviceError(dismissed, 'camera')).toMatchObject({
      code: 'PERMISSION_DISMISSED',
      retryable: true,
    });

    const denied = new DOMException('User denied permission', 'NotAllowedError');
    expect(mapMediaDeviceError(denied, 'mic')).toMatchObject({
      code: 'PERMISSION_DENIED',
      retryable: false,
    });

    expect(mapMediaDeviceError(denied, 'screenshare')).toMatchObject({
      code: 'SCREEN_SHARE_CANCELLED',
      retryable: true,
    });

    expect(
      mapMediaDeviceError(new DeviceUnsupportedError('no display media'), 'screenshare'),
    ).toMatchObject({
      code: 'SCREEN_SHARE_NOT_SUPPORTED',
      retryable: false,
    });

    expect(mapMediaDeviceError(new DOMException('No mic', 'NotFoundError'), 'mic')).toMatchObject({
      code: 'DEVICE_NOT_FOUND',
      retryable: false,
    });

    expect(
      mapMediaDeviceError(new DOMException('Camera busy', 'NotReadableError'), 'camera'),
    ).toMatchObject({
      code: 'DEVICE_IN_USE',
      retryable: true,
    });

    const spy = vi
      .spyOn(MediaDeviceFailure, 'getFailure')
      .mockReturnValueOnce(MediaDeviceFailure.DeviceInUse);
    expect(mapMediaDeviceError(new Error('opaque'), 'mic')).toMatchObject({
      code: 'DEVICE_IN_USE',
      retryable: true,
    });
    spy.mockRestore();
  });

  it('maps DisconnectReason variants cleanly', () => {
    expect(mapDisconnectReason(DisconnectReason.CLIENT_INITIATED)).toMatchObject({
      expectedByUser: true,
      retryable: false,
    });
    expect(mapDisconnectReason(DisconnectReason.SERVER_SHUTDOWN)).toMatchObject({
      code: 'SERVER_SHUTDOWN',
      retryable: true,
      expectedByUser: false,
    });
    expect(mapDisconnectReason(DisconnectReason.ROOM_DELETED)).toMatchObject({
      code: 'SESSION_EXPIRED',
      retryable: false,
      expectedByUser: false,
    });
    expect(mapDisconnectReason(DisconnectReason.STATE_MISMATCH)).toMatchObject({
      code: 'TOKEN_EXPIRED',
      retryable: true,
    });
    expect(mapDisconnectReason(DisconnectReason.MEDIA_FAILURE)).toMatchObject({
      code: 'ICE_CONNECTION_FAILED',
      retryable: true,
    });
    expect(mapDisconnectReason(DisconnectReason.CONNECTION_TIMEOUT)).toMatchObject({
      code: 'ROOM_CONNECTION_TIMEOUT',
      retryable: true,
    });
  });

  it('maps ConnectionError, offline status, and autoplay failures', () => {
    expect(mapLiveKitError(ConnectionError.notAllowed('unauthorized', 401), 'connect')).toMatchObject(
      {
        code: 'TOKEN_EXPIRED',
        retryable: true,
      },
    );
    expect(mapLiveKitError(ConnectionError.notAllowed('forbidden', 403), 'connect')).toMatchObject({
      code: 'SESSION_EXPIRED',
      retryable: false,
    });
    expect(mapLiveKitError(ConnectionError.timeout('timed out'), 'connect')).toMatchObject({
      code: 'ROOM_CONNECTION_TIMEOUT',
      retryable: true,
    });
    expect(mapLiveKitError(ConnectionError.websocket('ws closed', 1006), 'connect')).toMatchObject({
      code: 'WEBSOCKET_CLOSED',
      retryable: true,
    });
    expect(mapLiveKitError(new Error('blocked'), 'audioplayback')).toMatchObject({
      code: 'AUDIO_PLAYBACK_BLOCKED',
      retryable: true,
    });

    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: false },
      configurable: true,
    });
    expect(mapLiveKitError(new Error('network fail'), 'connect')).toMatchObject({
      code: 'NETWORK_OFFLINE',
      retryable: true,
    });
  });
});

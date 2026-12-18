import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bindTrackLifecycle,
  DEVICE_CHANGE_DEBOUNCE_MS,
  enumerateNormalizedDevices,
  MediaDeviceService,
  probePermission,
  requestMediaAccess,
  subscribeDeviceChanges,
} from '../media-device.service';

function createMockTrack(kind: 'audio' | 'video' = 'audio'): {
  track: MediaStreamTrack;
  stopSpy: ReturnType<typeof vi.fn>;
  dispatch: (eventName: 'ended' | 'mute' | 'unmute') => void;
} {
  const target = new EventTarget();
  const stopSpy = vi.fn();

  const track = {
    id: `${kind}-track-1`,
    kind,
    stop: stopSpy,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  } as unknown as MediaStreamTrack;

  return {
    track,
    stopSpy,
    dispatch: (eventName) => target.dispatchEvent(new Event(eventName)),
  };
}

function createMockStream(tracks: MediaStreamTrack[]): MediaStream {
  return {
    id: 'mock-media-stream',
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
  } as unknown as MediaStream;
}

describe('MediaDeviceService', () => {
  const originalPermissions = Object.getOwnPropertyDescriptor(
    navigator,
    'permissions',
  );
  const originalMediaDevices = Object.getOwnPropertyDescriptor(
    navigator,
    'mediaDevices',
  );

  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    if (originalPermissions) {
      Object.defineProperty(navigator, 'permissions', originalPermissions);
    } else {
      delete (navigator as unknown as { permissions?: unknown }).permissions;
    }

    if (originalMediaDevices) {
      Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
    } else {
      delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
    }

    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('probePermission()', () => {
    it('returns granted/denied/prompt when navigator.permissions.query succeeds', async () => {
      const querySpy = vi
        .fn()
        .mockResolvedValueOnce({ state: 'granted' })
        .mockResolvedValueOnce({ state: 'denied' })
        .mockResolvedValueOnce({ state: 'prompt' });

      Object.defineProperty(navigator, 'permissions', {
        value: { query: querySpy },
        configurable: true,
      });

      expect(await probePermission('microphone')).toBe('granted');
      expect(await probePermission('camera')).toBe('denied');
      expect(await probePermission('microphone')).toBe('prompt');
      expect(querySpy).toHaveBeenCalledWith({ name: 'microphone' });
      expect(querySpy).toHaveBeenCalledWith({ name: 'camera' });
    });

    it('returns unknown cleanly when Firefox throws TypeError or API is unavailable', async () => {
      Object.defineProperty(navigator, 'permissions', {
        value: {
          query: vi
            .fn()
            .mockRejectedValue(
              new TypeError(
                "'microphone' is not a valid value for enumeration PermissionName",
              ),
            ),
        },
        configurable: true,
      });

      expect(await probePermission('microphone')).toBe('unknown');

      Object.defineProperty(navigator, 'permissions', {
        value: undefined,
        configurable: true,
      });
      expect(await probePermission('camera')).toBe('unknown');
    });
  });

  describe('requestMediaAccess()', () => {
    it('acquires stream and stops all temporary tracks cleanly on release()', async () => {
      const audioTrack = createMockTrack('audio');
      const videoTrack = createMockTrack('video');
      const stream = createMockStream([audioTrack.track, videoTrack.track]);
      const getUserMedia = vi.fn().mockResolvedValue(stream);

      Object.defineProperty(navigator, 'mediaDevices', {
        value: { getUserMedia },
        configurable: true,
      });

      const result = await requestMediaAccess({ audio: true, video: true });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.stream).toBe(stream);
        expect(result.downgradedConstraints).toBe(false);
        result.release();
        result.release(); // idempotent
        expect(audioTrack.stopSpy).toHaveBeenCalledTimes(1);
        expect(videoTrack.stopSpy).toHaveBeenCalledTimes(1);
      }
    });

    it('maps NotAllowedError ("by system" vs dismissed vs denied), NotFoundError, and NotReadableError', async () => {
      const getUserMedia = vi
        .fn()
        .mockRejectedValueOnce(
          new DOMException('Permission denied by system', 'NotAllowedError'),
        )
        .mockRejectedValueOnce(
          new DOMException('Permission dismissed', 'NotAllowedError'),
        )
        .mockRejectedValueOnce(
          new DOMException('Permission denied', 'NotAllowedError'),
        )
        .mockRejectedValueOnce(
          new DOMException('Requested device not found', 'NotFoundError'),
        )
        .mockRejectedValueOnce(
          new DOMException('Could not start audio source', 'NotReadableError'),
        );

      Object.defineProperty(navigator, 'mediaDevices', {
        value: { getUserMedia },
        configurable: true,
      });

      const sysBlocked = await requestMediaAccess({ audio: true });
      expect(sysBlocked).toMatchObject({
        ok: false,
        code: 'PERMISSION_BLOCKED_BY_SYSTEM',
        retryable: false,
      });

      const dismissed = await requestMediaAccess({ audio: true });
      expect(dismissed).toMatchObject({
        ok: false,
        code: 'PERMISSION_DISMISSED',
        retryable: true,
      });

      const denied = await requestMediaAccess({ audio: true });
      expect(denied).toMatchObject({
        ok: false,
        code: 'PERMISSION_DENIED',
        retryable: false,
      });

      const notFound = await requestMediaAccess({ video: true });
      expect(notFound).toMatchObject({
        ok: false,
        code: 'DEVICE_NOT_FOUND',
        retryable: false,
      });

      const inUse = await requestMediaAccess({ audio: true });
      expect(inUse).toMatchObject({
        ok: false,
        code: 'DEVICE_IN_USE',
        retryable: true,
      });
    });

    it('auto-retries once with bare { audio: true } / { video: true } on OverconstrainedError', async () => {
      const fallbackTrack = createMockTrack('audio');
      const fallbackStream = createMockStream([fallbackTrack.track]);
      const getUserMedia = vi
        .fn()
        .mockRejectedValueOnce(
          new DOMException('Overconstrained', 'OverconstrainedError'),
        )
        .mockResolvedValueOnce(fallbackStream);

      Object.defineProperty(navigator, 'mediaDevices', {
        value: { getUserMedia },
        configurable: true,
      });

      const result = await requestMediaAccess({
        audio: { deviceId: { exact: 'stale-usb-mic' } },
        video: { width: { exact: 3840 } },
      });

      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(getUserMedia).toHaveBeenNthCalledWith(2, {
        audio: true,
        video: true,
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.downgradedConstraints).toBe(true);
        expect(result.stream).toBe(fallbackStream);
        result.release();
        expect(fallbackTrack.stopSpy).toHaveBeenCalledTimes(1);
      }

      // If retry also fails, does not retry infinitely
      getUserMedia
        .mockReset()
        .mockRejectedValueOnce(
          new DOMException('Overconstrained', 'OverconstrainedError'),
        )
        .mockRejectedValueOnce(
          new DOMException('No device', 'NotFoundError'),
        );

      const secondFail = await requestMediaAccess({
        audio: { deviceId: { exact: 'bad' } },
      });
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(secondFail).toMatchObject({
        ok: false,
        code: 'DEVICE_NOT_FOUND',
      });
    });
  });

  describe('enumerateNormalizedDevices()', () => {
    it('omits blank-label pre-grant quirks and marks hasGrantedLabels=false', async () => {
      Object.defineProperty(navigator, 'mediaDevices', {
        value: {
          enumerateDevices: vi.fn().mockResolvedValue([
            { deviceId: '', kind: 'audioinput', label: '', groupId: '' },
            { deviceId: 'default', kind: 'audiooutput', label: '   ', groupId: '' },
            { deviceId: '', kind: 'videoinput', label: 'Camera', groupId: '' },
          ]),
        },
        configurable: true,
      });

      const result = await enumerateNormalizedDevices();
      expect(result).toEqual({
        audioInputs: [],
        audioOutputs: [],
        videoInputs: [],
        hasGrantedLabels: false,
      });
    });

    it('normalizes and deduplicates granted devices by kind', async () => {
      Object.defineProperty(navigator, 'mediaDevices', {
        value: {
          enumerateDevices: vi.fn().mockResolvedValue([
            {
              deviceId: 'mic-1',
              kind: 'audioinput',
              label: 'Built-in Mic',
              groupId: 'g1',
            },
            {
              deviceId: 'mic-1',
              kind: 'audioinput',
              label: 'Built-in Mic',
              groupId: 'g1',
            },
            {
              deviceId: 'spk-1',
              kind: 'audiooutput',
              label: 'Headphones',
              groupId: 'g2',
            },
            {
              deviceId: 'cam-1',
              kind: 'videoinput',
              label: 'FaceTime HD',
              groupId: 'g3',
            },
          ]),
        },
        configurable: true,
      });

      const service = new MediaDeviceService();
      const result = await service.enumerateNormalizedDevices();
      expect(result.hasGrantedLabels).toBe(true);
      expect(result.audioInputs).toHaveLength(1);
      expect(result.audioOutputs).toHaveLength(1);
      expect(result.videoInputs).toHaveLength(1);
      expect(result.audioInputs[0].label).toBe('Built-in Mic');
    });
  });

  describe('subscribeDeviceChanges() and bindTrackLifecycle()', () => {
    it('debounces devicechange bursts by 300ms and cleans up on unsubscribe', () => {
      vi.useFakeTimers();
      const target = new EventTarget();

      Object.defineProperty(navigator, 'mediaDevices', {
        value: {
          addEventListener: target.addEventListener.bind(target),
          removeEventListener: target.removeEventListener.bind(target),
        },
        configurable: true,
      });

      const cb = vi.fn();
      const unsubscribe = subscribeDeviceChanges(cb);

      // Burst of 3 rapid hardware events
      target.dispatchEvent(new Event('devicechange'));
      vi.advanceTimersByTime(100);
      target.dispatchEvent(new Event('devicechange'));
      vi.advanceTimersByTime(200);
      expect(cb).not.toHaveBeenCalled();

      target.dispatchEvent(new Event('devicechange'));
      vi.advanceTimersByTime(DEVICE_CHANGE_DEBOUNCE_MS - 1);
      expect(cb).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(cb).toHaveBeenCalledTimes(1);

      // Unsubscribe cancels pending debounce and removes listener
      target.dispatchEvent(new Event('devicechange'));
      unsubscribe();
      vi.advanceTimersByTime(500);
      target.dispatchEvent(new Event('devicechange'));
      vi.advanceTimersByTime(500);
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it('binds ended, mute, and unmute track lifecycle handlers with clean unsubscribe', () => {
      const { track, dispatch } = createMockTrack('audio');
      const onEnded = vi.fn();
      const onMute = vi.fn();
      const onUnmute = vi.fn();

      const unbind = bindTrackLifecycle(track, { onEnded, onMute, onUnmute });

      dispatch('mute');
      dispatch('unmute');
      dispatch('ended');

      expect(onMute).toHaveBeenCalledWith(track);
      expect(onUnmute).toHaveBeenCalledWith(track);
      expect(onEnded).toHaveBeenCalledWith(track);

      unbind();
      unbind(); // idempotent
      dispatch('mute');
      dispatch('unmute');
      dispatch('ended');

      expect(onMute).toHaveBeenCalledTimes(1);
      expect(onUnmute).toHaveBeenCalledTimes(1);
      expect(onEnded).toHaveBeenCalledTimes(1);
    });
  });
});

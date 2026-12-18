import type { ConnectionErrorCode } from '@/adapters/interfaces/realtime-session.adapter';

export const DEVICE_CHANGE_DEBOUNCE_MS = 300;

export type MediaPermissionKind = 'microphone' | 'camera';
export type MediaPermissionState = PermissionState | 'unknown';

export interface MediaAccessRequestOptions {
  readonly audio?: boolean | MediaTrackConstraints;
  readonly video?: boolean | MediaTrackConstraints;
}

export type MediaAccessResult =
  | {
      readonly ok: true;
      readonly stream: MediaStream;
      readonly downgradedConstraints: boolean;
      readonly release: () => void;
    }
  | {
      readonly ok: false;
      readonly code: ConnectionErrorCode;
      readonly retryable: boolean;
      readonly cause: unknown;
    };

export interface NormalizedMediaDevice {
  readonly deviceId: string;
  readonly label: string;
  readonly kind: MediaDeviceKind;
  readonly groupId: string;
}

export interface EnumeratedDevicesResult {
  readonly audioInputs: readonly NormalizedMediaDevice[];
  readonly audioOutputs: readonly NormalizedMediaDevice[];
  readonly videoInputs: readonly NormalizedMediaDevice[];
  readonly hasGrantedLabels: boolean;
}

export interface TrackLifecycleHandlers {
  readonly onEnded?: (track: MediaStreamTrack) => void;
  readonly onMute?: (track: MediaStreamTrack) => void;
  readonly onUnmute?: (track: MediaStreamTrack) => void;
}

function getErrorNameAndMessage(err: unknown): { name: string; message: string } {
  if (err && typeof err === 'object') {
    const record = err as { name?: unknown; message?: unknown };
    return {
      name: typeof record.name === 'string' ? record.name : '',
      message: typeof record.message === 'string' ? record.message : '',
    };
  }
  return { name: '', message: '' };
}

function isOverconstrainedError(err: unknown): boolean {
  const { name } = getErrorNameAndMessage(err);
  return name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError';
}

export function mapMediaAccessError(err: unknown): {
  readonly code: ConnectionErrorCode;
  readonly retryable: boolean;
} {
  const { name, message } = getErrorNameAndMessage(err);
  const lowerMessage = message.toLowerCase();

  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      if (lowerMessage.includes('by system')) {
        return { code: 'PERMISSION_BLOCKED_BY_SYSTEM', retryable: false };
      }
      if (lowerMessage.includes('dismiss')) {
        return { code: 'PERMISSION_DISMISSED', retryable: true };
      }
      return { code: 'PERMISSION_DENIED', retryable: false };

    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return { code: 'DEVICE_NOT_FOUND', retryable: false };

    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return { code: 'DEVICE_IN_USE', retryable: true };

    default:
      return { code: 'UNKNOWN_TRANSPORT_ERROR', retryable: false };
  }
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream || typeof stream.getTracks !== 'function') {
    return;
  }
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore tracks that are already stopped or invalidated.
    }
  }
}

/**
 * Safely probes browser permission state for microphone or camera.
 * Wraps `navigator.permissions.query()` in `try/catch` because Firefox throws
 * `TypeError` for `'microphone'` / `'camera'` permission names.
 */
export async function probePermission(
  kind: MediaPermissionKind,
): Promise<MediaPermissionState> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.permissions ||
    typeof navigator.permissions.query !== 'function'
  ) {
    return 'unknown';
  }

  try {
    const status = await navigator.permissions.query({
      name: kind as PermissionName,
    });
    if (
      status.state === 'granted' ||
      status.state === 'denied' ||
      status.state === 'prompt'
    ) {
      return status.state;
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Requests user media with categorized error mapping (`NotAllowedError` including
 * macOS `"by system"` blocks, `NotFoundError`, `NotReadableError`) and automatic
 * single retry with bare `{ audio: true }` / `{ video: true }` on `OverconstrainedError`.
 */
export async function requestMediaAccess(
  options: MediaAccessRequestOptions,
): Promise<MediaAccessResult> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    return {
      ok: false,
      code: 'UNKNOWN_TRANSPORT_ERROR',
      retryable: false,
      cause: new Error('navigator.mediaDevices.getUserMedia is not available'),
    };
  }

  const wantsAudio = Boolean(options.audio);
  const wantsVideo = Boolean(options.video);
  if (!wantsAudio && !wantsVideo) {
    return {
      ok: false,
      code: 'UNKNOWN_TRANSPORT_ERROR',
      retryable: false,
      cause: new Error('At least one of audio or video must be requested'),
    };
  }

  const constraints: MediaStreamConstraints = {};
  if (options.audio !== undefined) {
    constraints.audio = options.audio;
  }
  if (options.video !== undefined) {
    constraints.video = options.video;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    let released = false;
    return {
      ok: true,
      stream,
      downgradedConstraints: false,
      release: () => {
        if (!released) {
          released = true;
          stopMediaStream(stream);
        }
      },
    };
  } catch (err) {
    if (isOverconstrainedError(err)) {
      const bareConstraints: MediaStreamConstraints = {
        ...(wantsAudio ? { audio: true } : {}),
        ...(wantsVideo ? { video: true } : {}),
      };
      try {
        const retryStream = await navigator.mediaDevices.getUserMedia(bareConstraints);
        let released = false;
        return {
          ok: true,
          stream: retryStream,
          downgradedConstraints: true,
          release: () => {
            if (!released) {
              released = true;
              stopMediaStream(retryStream);
            }
          },
        };
      } catch (retryErr) {
        const mapped = mapMediaAccessError(retryErr);
        return {
          ok: false,
          code: mapped.code,
          retryable: mapped.retryable,
          cause: retryErr,
        };
      }
    }

    const mapped = mapMediaAccessError(err);
    return {
      ok: false,
      code: mapped.code,
      retryable: mapped.retryable,
      cause: err,
    };
  }
}

/**
 * Enumerates media devices while omitting pre-grant blank-label/empty-id
 * placeholder quirks across Chromium, Firefox, and Safari.
 */
export async function enumerateNormalizedDevices(): Promise<EnumeratedDevicesResult> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.enumerateDevices !== 'function'
  ) {
    return {
      audioInputs: [],
      audioOutputs: [],
      videoInputs: [],
      hasGrantedLabels: false,
    };
  }

  try {
    const rawDevices = await navigator.mediaDevices.enumerateDevices();
    const audioInputs: NormalizedMediaDevice[] = [];
    const audioOutputs: NormalizedMediaDevice[] = [];
    const videoInputs: NormalizedMediaDevice[] = [];
    const seenKeys = new Set<string>();
    let hasGrantedLabels = false;

    for (const device of rawDevices) {
      const deviceId = typeof device.deviceId === 'string' ? device.deviceId.trim() : '';
      const label = typeof device.label === 'string' ? device.label.trim() : '';
      if (!deviceId || !label) {
        continue;
      }

      hasGrantedLabels = true;
      const dedupeKey = `${device.kind}:${deviceId}`;
      if (seenKeys.has(dedupeKey)) {
        continue;
      }
      seenKeys.add(dedupeKey);

      const normalized: NormalizedMediaDevice = {
        deviceId,
        label,
        kind: device.kind,
        groupId: typeof device.groupId === 'string' ? device.groupId : '',
      };

      if (device.kind === 'audioinput') {
        audioInputs.push(normalized);
      } else if (device.kind === 'audiooutput') {
        audioOutputs.push(normalized);
      } else if (device.kind === 'videoinput') {
        videoInputs.push(normalized);
      }
    }

    return {
      audioInputs,
      audioOutputs,
      videoInputs,
      hasGrantedLabels,
    };
  } catch {
    return {
      audioInputs: [],
      audioOutputs: [],
      videoInputs: [],
      hasGrantedLabels: false,
    };
  }
}

/**
 * Subscribes to `navigator.mediaDevices` `'devicechange'` events debounced by 300ms
 * so USB headset hot-plug bursts trigger a single clean refresh.
 */
export function subscribeDeviceChanges(
  cb: () => void,
  debounceMs = DEVICE_CHANGE_DEBOUNCE_MS,
): () => void {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.addEventListener !== 'function'
  ) {
    return () => {};
  }

  const mediaDevices = navigator.mediaDevices;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let unsubscribed = false;

  const handleDeviceChange = (): void => {
    if (unsubscribed) {
      return;
    }
    if (timerId !== null) {
      globalThis.clearTimeout(timerId);
    }
    timerId = globalThis.setTimeout(() => {
      timerId = null;
      if (!unsubscribed) {
        cb();
      }
    }, debounceMs);
  };

  mediaDevices.addEventListener('devicechange', handleDeviceChange);

  return () => {
    if (unsubscribed) {
      return;
    }
    unsubscribed = true;
    if (timerId !== null) {
      globalThis.clearTimeout(timerId);
      timerId = null;
    }
    mediaDevices.removeEventListener('devicechange', handleDeviceChange);
  };
}

/**
 * Binds hardware unplug (`ended`) and OS mute (`mute` / `unmute`) listeners
 * on a `MediaStreamTrack` with an idempotent unsubscribe handle.
 */
export function bindTrackLifecycle(
  track: MediaStreamTrack,
  handlers: TrackLifecycleHandlers,
): () => void {
  let unbound = false;

  const onEndedListener = (): void => {
    if (!unbound) {
      handlers.onEnded?.(track);
    }
  };
  const onMuteListener = (): void => {
    if (!unbound) {
      handlers.onMute?.(track);
    }
  };
  const onUnmuteListener = (): void => {
    if (!unbound) {
      handlers.onUnmute?.(track);
    }
  };

  if (handlers.onEnded) {
    track.addEventListener('ended', onEndedListener);
  }
  if (handlers.onMute) {
    track.addEventListener('mute', onMuteListener);
  }
  if (handlers.onUnmute) {
    track.addEventListener('unmute', onUnmuteListener);
  }

  return () => {
    if (unbound) {
      return;
    }
    unbound = true;
    if (handlers.onEnded) {
      track.removeEventListener('ended', onEndedListener);
    }
    if (handlers.onMute) {
      track.removeEventListener('mute', onMuteListener);
    }
    if (handlers.onUnmute) {
      track.removeEventListener('unmute', onUnmuteListener);
    }
  };
}

/**
 * Class wrapper for dependency injection via ServiceProvider alongside the
 * standalone helper exports.
 */
export class MediaDeviceService {
  probePermission(kind: MediaPermissionKind): Promise<MediaPermissionState> {
    return probePermission(kind);
  }

  requestMediaAccess(options: MediaAccessRequestOptions): Promise<MediaAccessResult> {
    return requestMediaAccess(options);
  }

  stopMediaStream(stream: MediaStream | null | undefined): void {
    stopMediaStream(stream);
  }

  enumerateNormalizedDevices(): Promise<EnumeratedDevicesResult> {
    return enumerateNormalizedDevices();
  }

  subscribeDeviceChanges(
    cb: () => void,
    debounceMs = DEVICE_CHANGE_DEBOUNCE_MS,
  ): () => void {
    return subscribeDeviceChanges(cb, debounceMs);
  }

  bindTrackLifecycle(
    track: MediaStreamTrack,
    handlers: TrackLifecycleHandlers,
  ): () => void {
    return bindTrackLifecycle(track, handlers);
  }
}

import { create } from 'zustand';
import {
  createJSONStorage,
  devtools,
  persist,
  subscribeWithSelector,
  type StateStorage,
} from 'zustand/middleware';

export const MEDIA_DEVICES_STORAGE_KEY = 'bonko-media-devices-v1';

export type MediaDeviceKind = 'audioinput' | 'audiooutput' | 'videoinput';

export interface MediaDeviceItem {
  readonly deviceId: string;
  readonly label: string;
  readonly kind: MediaDeviceKind;
}

export interface SelectedDeviceIds {
  readonly audioinput: string | null;
  readonly audiooutput: string | null;
  readonly videoinput: string | null;
}

export type VideoMode = 'off' | 'camera' | 'screen';
export type TargetFps = 0 | 1 | 2;
export type AiObservationSource = 'camera' | 'screen' | 'none';

export interface AiObservingState {
  readonly observing: boolean;
  readonly source: AiObservationSource;
  readonly lastProcessedFrameSeq: number | null;
}

export interface MediaState {
  audioInputs: MediaDeviceItem[];
  audioOutputs: MediaDeviceItem[];
  videoInputs: MediaDeviceItem[];
  selectedDeviceIds: SelectedDeviceIds;
  micMuted: boolean;
  micLevelStatus: boolean;
  videoMode: VideoMode;
  videoPaused: boolean;
  targetFps: TargetFps;
  aiObserving: AiObservingState;
  localVideoStream: MediaStream | null;
  remoteAudioActive: boolean;
  speakerSelectionSupported: boolean;
  screenShareSupported: boolean;
  hardwareWarningKey: string | null;
}

export interface SetVideoModeOptions {
  readonly paused?: boolean;
  readonly targetFps?: TargetFps;
}

export interface SetAiObservingInput {
  readonly observing: boolean;
  readonly source: AiObservationSource;
  readonly lastProcessedFrameSeq?: number | null;
}

export interface MediaActions {
  setDevices: (devices: readonly MediaDeviceItem[]) => void;
  setDeviceLists: (lists: {
    readonly audioInputs?: readonly MediaDeviceItem[];
    readonly audioOutputs?: readonly MediaDeviceItem[];
    readonly videoInputs?: readonly MediaDeviceItem[];
  }) => void;
  selectDevice: (kind: MediaDeviceKind, deviceId: string | null) => void;
  setMicMuted: (muted: boolean) => void;
  setMicLevelStatus: (active: boolean) => void;
  setVideoMode: (mode: VideoMode, options?: SetVideoModeOptions) => void;
  setVideoPaused: (paused: boolean) => void;
  setTargetFps: (fps: TargetFps) => void;
  setAiObserving: (next: SetAiObservingInput) => void;
  setLocalVideoStream: (stream: MediaStream | null) => void;
  setRemoteAudioActive: (active: boolean) => void;
  setSupportFlags: (flags: {
    readonly speakerSelectionSupported?: boolean;
    readonly screenShareSupported?: boolean;
  }) => void;
  setHardwareWarning: (warningKey: string | null) => void;
  resetSessionMedia: () => void;
}

export type MediaStore = MediaState & MediaActions;

const DEFAULT_SELECTED_DEVICE_IDS: SelectedDeviceIds = {
  audioinput: null,
  audiooutput: null,
  videoinput: null,
};

const DEFAULT_AI_OBSERVING: AiObservingState = {
  observing: false,
  source: 'none',
  lastProcessedFrameSeq: null,
};

function detectSpeakerSelectionSupport(): boolean {
  const hasSetSinkId =
    typeof HTMLMediaElement !== 'undefined' &&
    'setSinkId' in HTMLMediaElement.prototype;
  const mediaDevices =
    typeof navigator !== 'undefined'
      ? (navigator.mediaDevices as (MediaDevices & { selectAudioOutput?: unknown }) | undefined)
      : undefined;
  const hasSelectAudioOutput = typeof mediaDevices?.selectAudioOutput === 'function';
  return hasSetSinkId || hasSelectAudioOutput;
}

function detectScreenShareSupport(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function'
  );
}

function getSafeLocalStorage(): StateStorage {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Restricted browser contexts may deny localStorage access.
  }
  const memory = new Map<string, string>();
  return {
    getItem: (name) => memory.get(name) ?? null,
    setItem: (name, value) => {
      memory.set(name, value);
    },
    removeItem: (name) => {
      memory.delete(name);
    },
  };
}

function sanitizeSelectedDeviceId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function sanitizePersistedDeviceIds(persisted: unknown): SelectedDeviceIds {
  if (!persisted || typeof persisted !== 'object') {
    return DEFAULT_SELECTED_DEVICE_IDS;
  }
  const candidate = (persisted as { selectedDeviceIds?: unknown }).selectedDeviceIds;
  if (!candidate || typeof candidate !== 'object') {
    return DEFAULT_SELECTED_DEVICE_IDS;
  }
  const record = candidate as Record<string, unknown>;
  return {
    audioinput: sanitizeSelectedDeviceId(record.audioinput),
    audiooutput: sanitizeSelectedDeviceId(record.audiooutput),
    videoinput: sanitizeSelectedDeviceId(record.videoinput),
  };
}

export const useMediaStore = create<MediaStore>()(
  devtools(
    subscribeWithSelector(
      persist(
        (set) => ({
          audioInputs: [],
          audioOutputs: [],
          videoInputs: [],
          selectedDeviceIds: DEFAULT_SELECTED_DEVICE_IDS,
          micMuted: false,
          micLevelStatus: false,
          videoMode: 'off',
          videoPaused: false,
          targetFps: 0,
          aiObserving: DEFAULT_AI_OBSERVING,
          localVideoStream: null,
          remoteAudioActive: false,
          speakerSelectionSupported: detectSpeakerSelectionSupport(),
          screenShareSupported: detectScreenShareSupport(),
          hardwareWarningKey: null,

          setDevices: (devices) => {
            const audioInputs: MediaDeviceItem[] = [];
            const audioOutputs: MediaDeviceItem[] = [];
            const videoInputs: MediaDeviceItem[] = [];

            for (const device of devices) {
              if (device.kind === 'audioinput') {
                audioInputs.push(device);
              } else if (device.kind === 'audiooutput') {
                audioOutputs.push(device);
              } else if (device.kind === 'videoinput') {
                videoInputs.push(device);
              }
            }

            set(
              { audioInputs, audioOutputs, videoInputs },
              false,
              'media/setDevices',
            );
          },

          setDeviceLists: (lists) => {
            set(
              (state) => ({
                audioInputs: lists.audioInputs ? [...lists.audioInputs] : state.audioInputs,
                audioOutputs: lists.audioOutputs
                  ? [...lists.audioOutputs]
                  : state.audioOutputs,
                videoInputs: lists.videoInputs ? [...lists.videoInputs] : state.videoInputs,
              }),
              false,
              'media/setDeviceLists',
            );
          },

          selectDevice: (kind, deviceId) => {
            const normalized = deviceId && deviceId.length > 0 ? deviceId : null;
            set(
              (state) => ({
                selectedDeviceIds: {
                  ...state.selectedDeviceIds,
                  [kind]: normalized,
                },
              }),
              false,
              'media/selectDevice',
            );
          },

          setMicMuted: (muted) => {
            set(
              (state) => ({
                micMuted: muted,
                micLevelStatus: muted ? false : state.micLevelStatus,
              }),
              false,
              'media/setMicMuted',
            );
          },

          setMicLevelStatus: (active) => {
            set(
              (state) => ({
                micLevelStatus: state.micMuted ? false : active,
              }),
              false,
              'media/setMicLevelStatus',
            );
          },

          setVideoMode: (mode, options) => {
            set(
              (state) => {
                if (mode === 'off') {
                  return {
                    videoMode: 'off',
                    videoPaused: false,
                    targetFps: 0,
                    localVideoStream: null,
                    aiObserving: DEFAULT_AI_OBSERVING,
                  };
                }
                const nextTargetFps: TargetFps =
                  options?.targetFps ?? (state.targetFps === 0 ? 2 : state.targetFps);
                return {
                  videoMode: mode,
                  videoPaused: options?.paused ?? false,
                  targetFps: nextTargetFps,
                };
              },
              false,
              'media/setVideoMode',
            );
          },

          setVideoPaused: (paused) => {
            set({ videoPaused: paused }, false, 'media/setVideoPaused');
          },

          setTargetFps: (fps) => {
            set({ targetFps: fps }, false, 'media/setTargetFps');
          },

          setAiObserving: (next) => {
            set(
              {
                aiObserving: {
                  observing: next.observing,
                  source: next.source,
                  lastProcessedFrameSeq: next.lastProcessedFrameSeq ?? null,
                },
              },
              false,
              'media/setAiObserving',
            );
          },

          setLocalVideoStream: (stream) => {
            set({ localVideoStream: stream }, false, 'media/setLocalVideoStream');
          },

          setRemoteAudioActive: (active) => {
            set({ remoteAudioActive: active }, false, 'media/setRemoteAudioActive');
          },

          setSupportFlags: (flags) => {
            set(
              (state) => ({
                speakerSelectionSupported:
                  flags.speakerSelectionSupported ?? state.speakerSelectionSupported,
                screenShareSupported:
                  flags.screenShareSupported ?? state.screenShareSupported,
              }),
              false,
              'media/setSupportFlags',
            );
          },

          setHardwareWarning: (warningKey) => {
            set({ hardwareWarningKey: warningKey }, false, 'media/setHardwareWarning');
          },

          resetSessionMedia: () => {
            set(
              {
                micMuted: false,
                micLevelStatus: false,
                videoMode: 'off',
                videoPaused: false,
                targetFps: 0,
                aiObserving: DEFAULT_AI_OBSERVING,
                localVideoStream: null,
                remoteAudioActive: false,
                hardwareWarningKey: null,
              },
              false,
              'media/resetSessionMedia',
            );
          },
        }),
        {
          name: MEDIA_DEVICES_STORAGE_KEY,
          storage: createJSONStorage(getSafeLocalStorage),
          partialize: (state) => ({
            selectedDeviceIds: state.selectedDeviceIds,
          }),
          merge: (persistedState, currentState) => ({
            ...currentState,
            selectedDeviceIds: sanitizePersistedDeviceIds(persistedState),
          }),
        },
      ),
    ),
    { name: 'bonko-media-store' },
  ),
);

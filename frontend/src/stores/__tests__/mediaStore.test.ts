import { beforeEach, describe, expect, it } from 'vitest';
import {
  MEDIA_DEVICES_STORAGE_KEY,
  useMediaStore,
  type MediaDeviceItem,
} from '@/stores/mediaStore';

describe('mediaStore', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useMediaStore.getState().resetSessionMedia();
    useMediaStore.setState({
      audioInputs: [],
      audioOutputs: [],
      videoInputs: [],
      selectedDeviceIds: {
        audioinput: null,
        audiooutput: null,
        videoinput: null,
      },
      speakerSelectionSupported: false,
      screenShareSupported: false,
    });
  });

  it('partitions normalized devices and persists ONLY selectedDeviceIds under bonko-media-devices-v1', () => {
    const store = useMediaStore.getState();
    const devices: MediaDeviceItem[] = [
      { deviceId: 'mic-1', label: 'Built-in Microphone', kind: 'audioinput' },
      { deviceId: 'mic-2', label: 'USB Headset Mic', kind: 'audioinput' },
      { deviceId: 'spk-1', label: 'Built-in Speakers', kind: 'audiooutput' },
      { deviceId: 'cam-1', label: 'FaceTime HD Camera', kind: 'videoinput' },
    ];

    store.setDevices(devices);
    expect(useMediaStore.getState().audioInputs).toHaveLength(2);
    expect(useMediaStore.getState().audioOutputs).toHaveLength(1);
    expect(useMediaStore.getState().videoInputs).toHaveLength(1);

    // Attach mock MediaStream and runtime flags to verify they are NEVER serialized into localStorage
    const fakeStream = { id: 'mock-stream-1' } as unknown as MediaStream;
    store.setLocalVideoStream(fakeStream);
    store.setVideoMode('camera', { targetFps: 2 });
    store.setMicMuted(false);
    store.setMicLevelStatus(true);
    store.selectDevice('audioinput', 'mic-2');
    store.selectDevice('audiooutput', 'spk-1');
    store.selectDevice('videoinput', 'cam-1');

    const rawPersisted = window.localStorage.getItem(MEDIA_DEVICES_STORAGE_KEY);
    expect(rawPersisted).not.toBeNull();
    const parsed = JSON.parse(rawPersisted!) as { state: Record<string, unknown> };
    expect(Object.keys(parsed.state)).toEqual(['selectedDeviceIds']);
    expect(parsed.state.selectedDeviceIds).toEqual({
      audioinput: 'mic-2',
      audiooutput: 'spk-1',
      videoinput: 'cam-1',
    });
    expect(rawPersisted).not.toContain('mock-stream-1');
    expect(rawPersisted).not.toContain('audioInputs');
    expect(rawPersisted).not.toContain('micLevelStatus');
  });

  it('rehydrates selectedDeviceIds safely while ignoring corrupted or extra storage fields', async () => {
    window.localStorage.setItem(
      MEDIA_DEVICES_STORAGE_KEY,
      JSON.stringify({
        state: {
          selectedDeviceIds: {
            audioinput: 'mic-persisted',
            audiooutput: '',
            videoinput: 123,
          },
          localVideoStream: 'should-not-hydrate',
          micMuted: true,
        },
        version: 0,
      }),
    );

    await useMediaStore.persist.rehydrate();
    const state = useMediaStore.getState();
    expect(state.selectedDeviceIds).toEqual({
      audioinput: 'mic-persisted',
      audiooutput: null,
      videoinput: null,
    });
    expect(state.localVideoStream).toBeNull();
    expect(state.micMuted).toBe(false);
  });

  it('clears micLevelStatus when muted and manages mutually exclusive video modes + AI observation', () => {
    const store = useMediaStore.getState();

    store.setMicLevelStatus(true);
    expect(useMediaStore.getState().micLevelStatus).toBe(true);

    store.setMicMuted(true);
    expect(useMediaStore.getState().micMuted).toBe(true);
    expect(useMediaStore.getState().micLevelStatus).toBe(false);

    // Cannot show active mic level while muted
    store.setMicLevelStatus(true);
    expect(useMediaStore.getState().micLevelStatus).toBe(false);

    store.setVideoMode('screen', { targetFps: 2 });
    store.setAiObserving({ observing: true, source: 'screen', lastProcessedFrameSeq: 14 });
    store.setVideoPaused(true);

    let state = useMediaStore.getState();
    expect(state.videoMode).toBe('screen');
    expect(state.targetFps).toBe(2);
    expect(state.videoPaused).toBe(true);
    expect(state.aiObserving).toEqual({
      observing: true,
      source: 'screen',
      lastProcessedFrameSeq: 14,
    });

    // Turning video off clears stream, pause flag, targetFps, and aiObserving
    store.setVideoMode('off');
    state = useMediaStore.getState();
    expect(state.videoMode).toBe('off');
    expect(state.videoPaused).toBe(false);
    expect(state.targetFps).toBe(0);
    expect(state.localVideoStream).toBeNull();
    expect(state.aiObserving).toEqual({
      observing: false,
      source: 'none',
      lastProcessedFrameSeq: null,
    });
  });

  it('updates capability flags and hardware warnings and preserves device selection across session reset', () => {
    const store = useMediaStore.getState();

    store.selectDevice('audioinput', 'usb-mic-9');
    store.setSupportFlags({
      speakerSelectionSupported: true,
      screenShareSupported: true,
    });
    store.setRemoteAudioActive(true);
    store.setHardwareWarning('status.hardwareLost');

    expect(useMediaStore.getState().speakerSelectionSupported).toBe(true);
    expect(useMediaStore.getState().screenShareSupported).toBe(true);
    expect(useMediaStore.getState().remoteAudioActive).toBe(true);
    expect(useMediaStore.getState().hardwareWarningKey).toBe('status.hardwareLost');

    store.resetSessionMedia();
    const state = useMediaStore.getState();
    expect(state.remoteAudioActive).toBe(false);
    expect(state.hardwareWarningKey).toBeNull();
    expect(state.selectedDeviceIds.audioinput).toBe('usb-mic-9');
  });
});

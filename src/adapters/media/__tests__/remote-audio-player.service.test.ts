import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RemoteAudioPlayerService,
  supportsNativeOutputPicker,
  supportsSinkSelection,
  type SinkCapableAudioElement,
} from '../remote-audio-player.service';

interface MockControlledAudio {
  element: HTMLAudioElement;
  playSpy: ReturnType<typeof vi.fn>;
  pauseSpy: ReturnType<typeof vi.fn>;
  setSinkIdSpy: ReturnType<typeof vi.fn>;
  setMockPaused: (paused: boolean) => void;
  setMockError: (error: MediaError | null) => void;
}

function createControlledAudioElement(withSinkId = true): MockControlledAudio {
  const el = document.createElement('audio') as HTMLAudioElement & {
    setSinkId?: (id: string) => Promise<void>;
  };

  let mockPaused = true;
  let mockError: MediaError | null = null;

  Object.defineProperty(el, 'paused', {
    get: () => mockPaused,
    configurable: true,
  });

  Object.defineProperty(el, 'error', {
    get: () => mockError,
    configurable: true,
  });

  const playSpy = vi.fn(async () => {
    mockPaused = false;
    el.dispatchEvent(new Event('playing'));
  });

  const pauseSpy = vi.fn(() => {
    mockPaused = true;
    el.dispatchEvent(new Event('pause'));
  });

  const setSinkIdSpy = vi.fn(async (_deviceId: string) => {});

  el.play = playSpy;
  el.pause = pauseSpy;
  if (withSinkId) {
    Object.defineProperty(el, 'setSinkId', {
      value: setSinkIdSpy,
      configurable: true,
      writable: true,
    });
  }

  return {
    element: el,
    playSpy,
    pauseSpy,
    setSinkIdSpy,
    setMockPaused: (paused: boolean) => {
      mockPaused = paused;
    },
    setMockError: (error: MediaError | null) => {
      mockError = error;
    },
  };
}

function createFakeStream(): MediaStream {
  return {
    id: 'remote-audio-stream',
    getTracks: () => [],
  } as unknown as MediaStream;
}

describe('RemoteAudioPlayerService', () => {
  const originalSetSinkId = Object.getOwnPropertyDescriptor(
    HTMLMediaElement.prototype,
    'setSinkId',
  );
  const originalMediaDevices = Object.getOwnPropertyDescriptor(
    navigator,
    'mediaDevices',
  );

  afterEach(() => {
    if (originalSetSinkId) {
      Object.defineProperty(
        HTMLMediaElement.prototype,
        'setSinkId',
        originalSetSinkId,
      );
    } else {
      delete (HTMLMediaElement.prototype as unknown as { setSinkId?: unknown })
        .setSinkId;
    }

    if (originalMediaDevices) {
      Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
    } else {
      delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
    }

    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('mounts an unmuted <audio autoplay playsInline> element hidden cleanly in the DOM', () => {
    const controlled = createControlledAudioElement();
    const player = new RemoteAudioPlayerService({
      createAudioElement: () => controlled.element,
    });

    const el = player.getAudioElement();
    expect(el).toBe(controlled.element);
    expect(el?.parentElement).toBe(document.body);
    expect(el?.autoplay).toBe(true);
    expect((el as SinkCapableAudioElement | null)?.playsInline).toBe(true);
    expect(el?.muted).toBe(false);
    expect(el?.defaultMuted).toBe(false);
    expect(el?.getAttribute('playsinline')).toBe('');
    expect(el?.getAttribute('aria-hidden')).toBe('true');

    player.dispose();
    expect(el?.parentElement).toBeNull();
  });

  it('attaches remote stream, detects autoplay block, and unlocks playback on user gesture', async () => {
    const controlled = createControlledAudioElement();
    const blockedEvents: boolean[] = [];
    const player = new RemoteAudioPlayerService({
      createAudioElement: () => controlled.element,
      onPlaybackBlockedChange: (blocked) => blockedEvents.push(blocked),
    });

    controlled.playSpy.mockRejectedValueOnce(
      new DOMException('Autoplay blocked', 'NotAllowedError'),
    );

    const stream = createFakeStream();
    const attached = await player.attachStream(stream);
    expect(attached).toBe(false);
    expect(controlled.element.srcObject).toBe(stream);
    expect(player.isPlaybackBlocked()).toBe(true);
    expect(player.isPlaying()).toBe(false);
    expect(blockedEvents).toEqual([true]);

    // User clicks "Enable audio" -> unlockPlayback() calls audioEl.play() and succeeds
    const unlocked = await player.unlockPlayback();
    expect(unlocked).toBe(true);
    expect(player.isPlaybackBlocked()).toBe(false);
    expect(player.isPlaying()).toBe(true);
    expect(blockedEvents).toEqual([true, false]);

    // Returns false if audio element reports a media error after play()
    controlled.setMockError({ code: 4, message: 'MEDIA_ERR_SRC_NOT_SUPPORTED' } as MediaError);
    expect(await player.unlockPlayback()).toBe(false);
    expect(player.isPlaying()).toBe(false);

    player.dispose();
  });

  it('mutes synchronously on barge-in without ever calling audioEl.pause()', async () => {
    const controlled = createControlledAudioElement();
    const player = new RemoteAudioPlayerService({
      createAudioElement: () => controlled.element,
    });

    await player.attachStream(createFakeStream());
    expect(player.isPlaying()).toBe(true);
    expect(player.isMuted()).toBe(false);

    // Barge-in must silence via muted = true and NEVER call pause()
    controlled.pauseSpy.mockClear();
    player.muteForBargeIn();

    expect(controlled.element.muted).toBe(true);
    expect(player.isMuted()).toBe(true);
    expect(controlled.pauseSpy).not.toHaveBeenCalled();
    expect(player.isPlaying()).toBe(true);

    // Next AI speaking turn unmutes cleanly
    player.unmuteForSpeech();
    expect(controlled.element.muted).toBe(false);
    expect(player.isMuted()).toBe(false);

    // Detaching stream clears srcObject cleanly
    await player.attachStream(null);
    expect(controlled.element.srcObject).toBeNull();
    expect(player.isPlaying()).toBe(false);

    player.dispose();
    expect(controlled.pauseSpy).toHaveBeenCalledTimes(1);
  });

  it('feature-detects setSinkId and Firefox selectAudioOutput and switches output devices safely', async () => {
    // Unsupported by default in jsdom
    delete (HTMLMediaElement.prototype as unknown as { setSinkId?: unknown })
      .setSinkId;
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {},
      configurable: true,
    });

    expect(supportsSinkSelection()).toBe(false);
    expect(supportsNativeOutputPicker()).toBe(false);

    const unsupportedAudio = createControlledAudioElement(false);
    const unsupportedPlayer = new RemoteAudioPlayerService({
      createAudioElement: () => unsupportedAudio.element,
    });
    expect(unsupportedPlayer.supportsSinkSelection()).toBe(false);
    expect(await unsupportedPlayer.setOutputDevice('speaker-2')).toBe(false);
    expect(await unsupportedPlayer.selectOutputDeviceNative()).toBeNull();
    unsupportedPlayer.dispose();

    // Chromium/Safari 18.4+ with setSinkId
    Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', {
      value: vi.fn(async () => {}),
      configurable: true,
      writable: true,
    });
    const selectAudioOutputSpy = vi.fn(
      async () =>
        ({
          deviceId: 'ff-speaker-1',
          kind: 'audiooutput',
          label: 'Studio Monitor',
          groupId: 'g1',
        }) as MediaDeviceInfo,
    );
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { selectAudioOutput: selectAudioOutputSpy },
      configurable: true,
    });

    expect(supportsSinkSelection()).toBe(true);
    expect(supportsNativeOutputPicker()).toBe(true);

    const controlled = createControlledAudioElement(true);
    const player = new RemoteAudioPlayerService({
      createAudioElement: () => controlled.element,
    });

    expect(await player.setOutputDevice('speaker-usb')).toBe(true);
    expect(controlled.setSinkIdSpy).toHaveBeenCalledWith('speaker-usb');
    expect(player.getOutputDeviceId()).toBe('speaker-usb');

    // Rejection in setSinkId is handled safely
    controlled.setSinkIdSpy.mockRejectedValueOnce(new Error('Device unplugged'));
    expect(await player.setOutputDevice('missing-speaker')).toBe(false);

    // Firefox native picker selects and applies device
    const selected = await player.selectOutputDeviceNative();
    expect(selected?.deviceId).toBe('ff-speaker-1');
    expect(controlled.setSinkIdSpy).toHaveBeenCalledWith('ff-speaker-1');

    player.dispose();
  });
});

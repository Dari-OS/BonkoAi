export interface SinkCapableAudioElement extends HTMLAudioElement {
  playsInline?: boolean;
}

interface NativeOutputPickerMediaDevices extends MediaDevices {
  selectAudioOutput?: (options?: { deviceId?: string }) => Promise<MediaDeviceInfo>;
}

export interface RemoteAudioPlayerOptions {
  readonly container?: HTMLElement;
  readonly createAudioElement?: () => HTMLAudioElement;
  readonly onPlaybackBlockedChange?: (blocked: boolean) => void;
}

/**
 * Feature-detects standard/Chromium/Safari 18.4+ `HTMLMediaElement.prototype.setSinkId`.
 */
export function supportsSinkSelection(): boolean {
  if (typeof HTMLMediaElement === 'undefined') {
    return false;
  }
  const proto = HTMLMediaElement.prototype as unknown as { setSinkId?: unknown };
  return 'setSinkId' in HTMLMediaElement.prototype && typeof proto.setSinkId === 'function';
}

/**
 * Feature-detects Firefox Desktop `navigator.mediaDevices.selectAudioOutput`.
 */
export function supportsNativeOutputPicker(): boolean {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices) {
    return false;
  }
  const mediaDevices = navigator.mediaDevices as NativeOutputPickerMediaDevices;
  return typeof mediaDevices.selectAudioOutput === 'function';
}

/**
 * Manages remote AI WebRTC audio playback via an unmuted `<audio autoplay playsInline>`
 * element in the DOM so Chromium AEC keeps its speaker reference signal and
 * parallel AnalyserNodes do not flatline (Chromium Bugs 687574 & 933677).
 *
 * Barge-in silencing uses synchronous `audioEl.muted = true` (<16ms) and never
 * calls `audioEl.pause()`, keeping WebRTC audio decoding continuously active.
 */
export class RemoteAudioPlayerService {
  private readonly audioEl: SinkCapableAudioElement | null;
  private readonly onPlaybackBlockedChange?: (blocked: boolean) => void;

  private speakerContext?: AudioContext;
  private speakerSource?: MediaStreamAudioSourceNode;

  private routeSpeaker() {
    this.speakerSource?.disconnect();
    this.speakerSource = undefined;
    if (!this.audioEl) return;
    if (this.speakerContext?.state === 'running' && this.attachedStream) {
      this.speakerSource = this.speakerContext.createMediaStreamSource(this.attachedStream);
      this.speakerSource.connect(this.speakerContext.destination);
      this.audioEl.muted = true;
    } else {
      this.audioEl.muted = this.bargeInMuted;
    }
  }

  async testSpeaker() {
    const ctx = this.speakerContext ??= new AudioContext();
    await ctx.resume();
    this.routeSpeaker();
    const tone = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.055, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    tone.connect(gain).connect(ctx.destination);
    tone.start();
    tone.stop(ctx.currentTime + 0.36);
    this.setPlaybackBlocked(false);
  }

  private attachedStream: MediaStream | null = null;
  private playbackBlocked = false;
  private bargeInMuted = false;
  private playAttemptSucceeded = false;
  private elementControlsPaused = false;
  private currentSinkId = '';
  private disposed = false;

  private readonly handleElementPause = (): void => {
    this.playAttemptSucceeded = false;
  };

  private readonly handleElementPlaying = (): void => {
    this.playAttemptSucceeded = true;
    if (this.audioEl && this.audioEl.paused === false) {
      this.elementControlsPaused = true;
    }
    this.setPlaybackBlocked(false);
  };

  private readonly handleElementEnded = (): void => {
    this.playAttemptSucceeded = false;
  };

  constructor(options?: RemoteAudioPlayerOptions) {
    this.onPlaybackBlockedChange = options?.onPlaybackBlockedChange;

    if (options?.createAudioElement) {
      this.audioEl = options.createAudioElement() as SinkCapableAudioElement;
    } else if (typeof document !== 'undefined') {
      this.audioEl = document.createElement('audio') as SinkCapableAudioElement;
    } else {
      this.audioEl = null;
    }

    if (this.audioEl) {
      this.configureAudioElement(this.audioEl, options?.container);
    }
  }

  async attachStream(stream: MediaStream | null): Promise<boolean> {
    if (this.disposed || !this.audioEl) {
      return false;
    }

    this.speakerSource?.disconnect();
    if (stream === null) {
      this.attachedStream = null;
      this.audioEl.srcObject = null;
      this.bargeInMuted = false;
      this.audioEl.muted = false;
      this.playAttemptSucceeded = false;
      this.setPlaybackBlocked(false);
      return true;
    }

    this.attachedStream = stream;
    this.audioEl.srcObject = stream;
    this.routeSpeaker();
    return this.attemptPlay();
  }

  /**
   * Must be invoked inside a user-gesture handler when autoplay is blocked.
   */
  async unlockPlayback(): Promise<boolean> {
    if (this.disposed || !this.audioEl) {
      return false;
    }
    return this.attemptPlay();
  }

  /**
   * Immediate (<16ms) local silence on user barge-in without pausing WebRTC decoding.
   */
  muteForBargeIn(): void {
    if (this.disposed || !this.audioEl) {
      return;
    }
    this.bargeInMuted = true;
    this.audioEl.muted = true;
  }

  /**
   * Restores speaker output when the next AI speaking turn starts.
   */
  unmuteForSpeech(): void {
    if (this.disposed || !this.audioEl) {
      return;
    }
    this.bargeInMuted = false;
    this.audioEl.muted = Boolean(this.speakerSource);
  }

  isMuted(): boolean {
    if (!this.audioEl) {
      return this.bargeInMuted;
    }
    return this.bargeInMuted || this.audioEl.muted;
  }

  isPlaybackBlocked(): boolean {
    return this.playbackBlocked;
  }

  isPlaying(): boolean {
    if (this.disposed || !this.audioEl || !this.attachedStream) {
      return false;
    }
    if (this.playbackBlocked || this.audioEl.ended || this.audioEl.error !== null) {
      return false;
    }
    if (this.elementControlsPaused) {
      return !this.audioEl.paused;
    }
    return !this.audioEl.paused || this.playAttemptSucceeded;
  }

  supportsSinkSelection(): boolean {
    if (supportsSinkSelection()) {
      return true;
    }
    return Boolean(this.audioEl && typeof this.audioEl.setSinkId === 'function');
  }

  supportsNativeOutputPicker(): boolean {
    return supportsNativeOutputPicker();
  }

  getOutputDeviceId(): string {
    if (this.audioEl && typeof this.audioEl.sinkId === 'string' && this.audioEl.sinkId) {
      return this.audioEl.sinkId;
    }
    return this.currentSinkId;
  }

  /**
   * Safely switches audio output speaker on browsers supporting `setSinkId`.
   * Returns `false` cleanly when unsupported or rejected.
   */
  async setOutputDevice(deviceId: string): Promise<boolean> {
    if (this.disposed || !this.audioEl) {
      return false;
    }
    if (!this.supportsSinkSelection() || typeof this.audioEl.setSinkId !== 'function') {
      return false;
    }
    try {
      await this.audioEl.setSinkId(deviceId);
      this.speakerSource?.disconnect();
      this.speakerSource = undefined;
      void this.speakerContext?.close();
      this.speakerContext = undefined;
      this.audioEl.muted = this.bargeInMuted;
      this.currentSinkId = deviceId;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Invokes Firefox Desktop's native `navigator.mediaDevices.selectAudioOutput()`
   * picker when available, then applies the chosen device if `setSinkId` exists.
   */
  async selectOutputDeviceNative(): Promise<MediaDeviceInfo | null> {
    if (this.disposed || !supportsNativeOutputPicker()) {
      return null;
    }
    const mediaDevices = navigator.mediaDevices as NativeOutputPickerMediaDevices;
    try {
      const selected = await mediaDevices.selectAudioOutput?.();
      if (!selected) {
        return null;
      }
      if (selected.deviceId && this.supportsSinkSelection()) {
        await this.setOutputDevice(selected.deviceId);
      } else if (selected.deviceId) {
        this.currentSinkId = selected.deviceId;
      }
      return selected;
    } catch {
      return null;
    }
  }

  getAudioElement(): HTMLAudioElement | null {
    return this.audioEl;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.speakerSource?.disconnect();
    void this.speakerContext?.close();
    this.attachedStream = null;
    this.playAttemptSucceeded = false;
    this.bargeInMuted = false;

    if (this.audioEl) {
      this.audioEl.removeEventListener('pause', this.handleElementPause);
      this.audioEl.removeEventListener('playing', this.handleElementPlaying);
      this.audioEl.removeEventListener('ended', this.handleElementEnded);
      try {
        this.audioEl.pause();
      } catch {
        // Ignore unimplemented pause() in minimal test DOMs.
      }
      this.audioEl.srcObject = null;
      this.audioEl.remove();
    }
  }

  private configureAudioElement(
    el: SinkCapableAudioElement,
    container?: HTMLElement,
  ): void {
    el.autoplay = true;
    el.playsInline = true;
    el.defaultMuted = false;
    el.muted = false;
    el.volume = 1;
    el.tabIndex = -1;

    el.setAttribute('autoplay', '');
    el.setAttribute('playsinline', '');
    el.setAttribute('webkit-playsinline', '');
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('data-bonko-remote-audio', 'true');

    el.style.position = 'fixed';
    el.style.width = '0';
    el.style.height = '0';
    el.style.opacity = '0';
    el.style.pointerEvents = 'none';

    el.addEventListener('pause', this.handleElementPause);
    el.addEventListener('playing', this.handleElementPlaying);
    el.addEventListener('ended', this.handleElementEnded);

    const targetContainer =
      container ?? (typeof document !== 'undefined' ? document.body : null);
    if (targetContainer && el.parentNode !== targetContainer) {
      targetContainer.appendChild(el);
    }
  }

  private async attemptPlay(): Promise<boolean> {
    if (!this.audioEl) {
      return false;
    }
    try {
      const playResult = this.audioEl.play() as Promise<void> | undefined;
      if (playResult && typeof playResult.then === 'function') {
        await playResult;
      }
      if (this.audioEl.error !== null) {
        this.playAttemptSucceeded = false;
        this.setPlaybackBlocked(true);
        return false;
      }
      if (this.audioEl.paused === false) {
        this.elementControlsPaused = true;
      }
      this.playAttemptSucceeded = true;
      this.setPlaybackBlocked(false);
      return true;
    } catch (err) {
      this.playAttemptSucceeded = false;
      const errName =
        err && typeof err === 'object' && 'name' in err
          ? String((err as { name: unknown }).name)
          : '';
      if (this.attachedStream !== null || errName !== 'NotSupportedError') {
        this.setPlaybackBlocked(true);
      }
      return false;
    }
  }

  private setPlaybackBlocked(blocked: boolean): void {
    if (this.playbackBlocked === blocked) {
      return;
    }
    this.playbackBlocked = blocked;
    this.onPlaybackBlockedChange?.(blocked);
  }
}

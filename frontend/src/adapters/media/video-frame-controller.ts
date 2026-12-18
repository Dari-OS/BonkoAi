import type { FrameMetadata, ScreenShareOptions } from '@/adapters/interfaces';

export const STRATEGY_A_DEFAULTS = {
  degradationPreference: 'maintain-resolution' as RTCDegradationPreference,
  maxFramerate: 2 as const,
  maxBitrate: 450_000,
} as const;

export const STRATEGY_B_DEFAULTS = {
  maxWidth: 1280,
  minFps: 0.5,
  maxFps: 1,
  defaultFps: 1,
  diffWidth: 32,
  diffHeight: 18,
  pixelDeltaThreshold: 10,
  changedCellRatioThreshold: 0.005,
  meanDiffThreshold: 0.015,
  quality: 0.8,
} as const;

export type VideoSourceKind = 'off' | 'camera' | 'screen';

export interface StartCameraOptions {
  readonly deviceId?: string;
}

export interface SenderEncodingOptions {
  readonly maxFramerate?: 1 | 2;
  readonly maxBitrate?: number;
  readonly degradationPreference?: RTCDegradationPreference;
}

export interface SnapshotSamplerOptions {
  readonly fps?: number;
  readonly maxWidth?: number;
  readonly quality?: number;
  readonly pixelDeltaThreshold?: number;
  readonly changedCellRatioThreshold?: number;
  readonly meanDiffThreshold?: number;
}

export interface CapturedFrame {
  readonly blob: Blob;
  readonly mimeType: 'image/webp' | 'image/jpeg';
  readonly metadata: FrameMetadata;
}

export interface TrackEndedEvent {
  readonly source: 'camera' | 'screen';
  readonly endedByBrowser: boolean;
}

export interface AttachTrackOptions {
  readonly stopTrackOnDispose?: boolean;
}

interface ScreenTrackConstraints extends MediaTrackConstraints {
  displaySurface?: 'browser' | 'window' | 'monitor';
}

interface ScreenDisplayMediaOptions extends DisplayMediaStreamOptions {
  video: boolean | ScreenTrackConstraints;
  selfBrowserSurface?: 'include' | 'exclude';
  surfaceSwitching?: 'include' | 'exclude';
}

export interface CanvasLike2DContext {
  drawImage(image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number): void;
  getImageData(sx: number, sy: number, sw: number, sh: number): ImageData;
}

export interface CanvasLike {
  width: number;
  height: number;
  getContext(contextId: '2d'): CanvasLike2DContext | null;
  convertToBlob?: (options?: { type?: string; quality?: number }) => Promise<Blob>;
  toBlob?: (callback: BlobCallback, type?: string, quality?: number) => void;
}

export interface FrameSourceSnapshot {
  readonly drawable: CanvasImageSource;
  readonly width: number;
  readonly height: number;
}

export interface VideoFrameControllerDeps {
  readonly mediaDevices?: Pick<MediaDevices, 'getUserMedia' | 'getDisplayMedia'>;
  readonly createCanvas?: (width: number, height: number) => CanvasLike;
  readonly grabFrame?: (track: MediaStreamTrack) => Promise<FrameSourceSnapshot | null>;
  readonly now?: () => number;
}

/**
 * Computes an 8-bit grayscale luminance buffer from RGBA pixel bytes.
 */
export function computeGrayscaleLuma(rgba: Uint8ClampedArray): Uint8Array {
  const pixelCount = Math.floor(rgba.length / 4);
  const luma = new Uint8Array(pixelCount);

  for (let i = 0; i < pixelCount; i += 1) {
    const offset = i * 4;
    const r = rgba[offset] ?? 0;
    const g = rgba[offset + 1] ?? 0;
    const b = rgba[offset + 2] ?? 0;
    luma[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }

  return luma;
}

/**
 * Compares two 32x18 grayscale buffers to decide whether a meaningful visual change occurred.
 */
export function hasSignificantPixelDiff(
  previousLuma: Uint8Array | null,
  currentLuma: Uint8Array,
  options?: {
    readonly pixelDeltaThreshold?: number;
    readonly changedCellRatioThreshold?: number;
    readonly meanDiffThreshold?: number;
  },
): boolean {
  if (!previousLuma || previousLuma.length !== currentLuma.length || currentLuma.length === 0) {
    return true;
  }

  const pixelDeltaThreshold =
    options?.pixelDeltaThreshold ?? STRATEGY_B_DEFAULTS.pixelDeltaThreshold;
  const changedCellRatioThreshold =
    options?.changedCellRatioThreshold ?? STRATEGY_B_DEFAULTS.changedCellRatioThreshold;
  const meanDiffThreshold = options?.meanDiffThreshold ?? STRATEGY_B_DEFAULTS.meanDiffThreshold;

  let changedCells = 0;
  let totalDiff = 0;

  for (let i = 0; i < currentLuma.length; i += 1) {
    const diff = Math.abs((currentLuma[i] ?? 0) - (previousLuma[i] ?? 0));
    totalDiff += diff;
    if (diff >= pixelDeltaThreshold) {
      changedCells += 1;
    }
  }

  const changedRatio = changedCells / currentLuma.length;
  const meanNormalizedDiff = totalDiff / (currentLuma.length * 255);

  return changedRatio >= changedCellRatioThreshold || meanNormalizedDiff >= meanDiffThreshold;
}

/**
 * Applies Strategy A WebRTC sender parameters prioritizing crisp text over framerate.
 */
export async function applyStrategyASenderEncodingParams(
  sender: RTCRtpSender,
  options?: SenderEncodingOptions,
): Promise<void> {
  const params = sender.getParameters();
  if (!params.encodings?.length) {
    params.encodings = [{}];
  }

  const maxFramerate: 1 | 2 = options?.maxFramerate === 1 ? 1 : 2;
  const maxBitrate = options?.maxBitrate ?? STRATEGY_A_DEFAULTS.maxBitrate;
  params.degradationPreference =
    options?.degradationPreference ?? STRATEGY_A_DEFAULTS.degradationPreference;

  params.encodings = params.encodings.map((encoding) => {
    const next: RTCRtpEncodingParameters = {
      ...encoding,
      maxFramerate,
      maxBitrate,
    };

    if (next.scaleResolutionDownBy !== undefined && next.scaleResolutionDownBy < 1) {
      next.scaleResolutionDownBy = 1;
    }

    return next;
  });

  await sender.setParameters(params);
}

function defaultCreateCanvas(width: number, height: number): CanvasLike {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height) as unknown as CanvasLike;
  }

  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas as unknown as CanvasLike;
  }

  throw new Error('No Canvas implementation available in this environment.');
}

async function encodeCanvasWithFallback(
  canvas: CanvasLike,
  quality: number,
): Promise<{ readonly blob: Blob; readonly mimeType: 'image/webp' | 'image/jpeg' }> {
  const encodeSingle = async (mimeType: 'image/webp' | 'image/jpeg'): Promise<Blob | null> => {
    if (typeof canvas.convertToBlob === 'function') {
      try {
        return await canvas.convertToBlob({ type: mimeType, quality });
      } catch {
        return null;
      }
    }

    if (typeof canvas.toBlob === 'function') {
      return await new Promise<Blob | null>((resolve) => {
        canvas.toBlob?.((blob) => resolve(blob), mimeType, quality);
      });
    }

    return null;
  };

  const webpBlob = await encodeSingle('image/webp');
  if (webpBlob && webpBlob.type === 'image/webp') {
    return { blob: webpBlob, mimeType: 'image/webp' };
  }

  const jpegBlob = await encodeSingle('image/jpeg');
  if (jpegBlob) {
    return { blob: jpegBlob, mimeType: 'image/jpeg' };
  }

  throw new Error('Failed to encode video frame as WebP or JPEG.');
}

function computeTargetDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
): { readonly width: number; readonly height: number } {
  const safeWidth = Math.max(1, Math.round(sourceWidth));
  const safeHeight = Math.max(1, Math.round(sourceHeight));

  if (safeWidth <= maxWidth) {
    return { width: safeWidth, height: safeHeight };
  }

  const scale = maxWidth / safeWidth;
  return {
    width: maxWidth,
    height: Math.max(1, Math.round(safeHeight * scale)),
  };
}

/**
 * Manages camera/screen capture, Strategy A RTCRtpSender tuning, and Strategy B adaptive
 * grayscale-diff WebP/JPEG snapshot sampling without dropping grants on pause.
 */
export class VideoFrameController {
  private readonly deps: VideoFrameControllerDeps;
  private source: VideoSourceKind = 'off';
  private activeStream: MediaStream | null = null;
  private activeTrack: MediaStreamTrack | null = null;
  private stopTrackOnDispose = true;
  private paused = false;
  private frameSeq = 0;
  private lastFrame: CapturedFrame | null = null;
  private previousLuma: Uint8Array | null = null;
  private samplerTimerId: ReturnType<typeof setInterval> | null = null;
  private samplerOptions: SnapshotSamplerOptions = {};
  private captureInFlight = false;
  private videoElement: HTMLVideoElement | null = null;
  private captureCanvas: CanvasLike | null = null;
  private diffCanvas: CanvasLike | null = null;
  private endedListener: (() => void) | null = null;

  private readonly frameListeners = new Set<(frame: CapturedFrame) => void>();
  private readonly trackEndedListeners = new Set<(event: TrackEndedEvent) => void>();

  constructor(deps: VideoFrameControllerDeps = {}) {
    this.deps = deps;
  }

  supportsScreenShare(): boolean {
    const mediaDevices = this.resolveMediaDevices();
    return Boolean(
      mediaDevices &&
        'getDisplayMedia' in mediaDevices &&
        typeof mediaDevices.getDisplayMedia === 'function',
    );
  }

  getSource(): VideoSourceKind {
    return this.source;
  }

  isPaused(): boolean {
    return this.paused;
  }

  getActiveStream(): MediaStream | null {
    return this.activeStream;
  }

  getActiveTrack(): MediaStreamTrack | null {
    return this.activeTrack;
  }

  getLastFrame(): CapturedFrame | null {
    return this.lastFrame;
  }

  async startCamera(options?: StartCameraOptions): Promise<MediaStream> {
    const mediaDevices = this.resolveMediaDevices();
    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
      const error = new Error('Camera capture is not supported in this environment.');
      error.name = 'NotSupportedError';
      throw error;
    }

    // Stop an active camera first so re-opening the same physical device never throws NotReadableError.
    if (this.source === 'camera') {
      await this.stop();
    }

    const videoConstraints: MediaTrackConstraints = {
      facingMode: 'user',
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 2, max: 5 },
      ...(options?.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
    };

    const stream = await mediaDevices.getUserMedia({
      video: videoConstraints,
      audio: false,
    });

    const track = stream.getVideoTracks()[0];
    if (!track) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('Camera MediaStream did not contain a video track.');
    }

    await this.replaceActiveMedia(stream, track, 'camera', true);
    return stream;
  }

  async startScreenShare(options?: ScreenShareOptions): Promise<MediaStream> {
    if (!this.supportsScreenShare()) {
      const error = new Error('Screen sharing is not supported in this browser.');
      error.name = 'NotSupportedError';
      throw error;
    }

    const mediaDevices = this.resolveMediaDevices();
    const displayOptions: ScreenDisplayMediaOptions = {
      video: {
        displaySurface: 'browser',
        frameRate: { ideal: 2, max: 5 },
        width: { ideal: 1920, max: 1920 },
        height: { ideal: 1080, max: 1080 },
      },
      audio: false,
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include',
    };

    const stream = await mediaDevices!.getDisplayMedia(displayOptions);
    const track = stream.getVideoTracks()[0];
    if (!track) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('Screen share MediaStream did not contain a video track.');
    }

    const contentHint = options?.contentHint ?? 'text';
    try {
      track.contentHint = contentHint;
    } catch {
      // Some environments expose read-only contentHint descriptors on mocked tracks.
    }

    await this.replaceActiveMedia(stream, track, 'screen', true);
    return stream;
  }

  /**
   * Attaches an externally managed track (e.g., from LiveKit) for Strategy B sampling and
   * native track.ended detection without taking stop ownership unless requested.
   */
  async attachExternalTrack(
    track: MediaStreamTrack,
    source: 'camera' | 'screen',
    options?: AttachTrackOptions,
  ): Promise<MediaStream> {
    if (source === 'screen') {
      try {
        if (!track.contentHint) {
          track.contentHint = 'text';
        }
      } catch {
        // Ignore read-only contentHint in mock environments.
      }
    }

    const stream =
      typeof MediaStream !== 'undefined' ? new MediaStream([track]) : ({} as MediaStream);
    await this.replaceActiveMedia(stream, track, source, options?.stopTrackOnDispose ?? false);
    return stream;
  }

  async applySenderEncodingParams(
    sender: RTCRtpSender,
    options?: SenderEncodingOptions,
  ): Promise<void> {
    await applyStrategyASenderEncodingParams(sender, options);
  }

  pauseVision(paused: boolean): void {
    this.paused = paused;
  }

  startSnapshotSampler(options: SnapshotSamplerOptions = {}): void {
    this.stopSnapshotSampler();
    this.samplerOptions = options;

    const requestedFps = options.fps ?? STRATEGY_B_DEFAULTS.defaultFps;
    const clampedFps = Math.min(
      STRATEGY_B_DEFAULTS.maxFps,
      Math.max(STRATEGY_B_DEFAULTS.minFps, requestedFps),
    );
    const intervalMs = Math.round(1000 / clampedFps);

    this.samplerTimerId = setInterval(() => {
      if (this.paused || !this.activeTrack || this.source === 'off') {
        return;
      }
      void this.captureFrameInternal(false, this.samplerOptions);
    }, intervalMs);
  }

  stopSnapshotSampler(): void {
    if (this.samplerTimerId !== null) {
      clearInterval(this.samplerTimerId);
      this.samplerTimerId = null;
    }
  }

  async captureNow(options?: SnapshotSamplerOptions): Promise<CapturedFrame | null> {
    if (this.paused || !this.activeTrack || this.source === 'off') {
      return null;
    }
    return await this.captureFrameInternal(true, options ?? this.samplerOptions);
  }

  async stop(): Promise<void> {
    this.stopSnapshotSampler();
    this.detachEndedListener();
    this.teardownVideoPreviewElement();

    if (this.stopTrackOnDispose && this.activeTrack) {
      this.activeTrack.stop();
    }

    this.activeTrack = null;
    this.activeStream = null;
    this.source = 'off';
    this.paused = false;
    this.previousLuma = null;
    this.stopTrackOnDispose = true;
  }

  async dispose(): Promise<void> {
    await this.stop();
    this.frameListeners.clear();
    this.trackEndedListeners.clear();
    this.captureCanvas = null;
    this.diffCanvas = null;
    this.lastFrame = null;
  }

  onFrame(handler: (frame: CapturedFrame) => void): () => void {
    this.frameListeners.add(handler);
    return () => {
      this.frameListeners.delete(handler);
    };
  }

  onTrackEnded(handler: (event: TrackEndedEvent) => void): () => void {
    this.trackEndedListeners.add(handler);
    return () => {
      this.trackEndedListeners.delete(handler);
    };
  }

  private resolveMediaDevices(): Pick<MediaDevices, 'getUserMedia' | 'getDisplayMedia'> | undefined {
    if (this.deps.mediaDevices) {
      return this.deps.mediaDevices;
    }
    if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
      return navigator.mediaDevices;
    }
    return undefined;
  }

  private async replaceActiveMedia(
    stream: MediaStream,
    track: MediaStreamTrack,
    source: 'camera' | 'screen',
    stopOnDispose: boolean,
  ): Promise<void> {
    const wasRunningSampler = this.samplerTimerId !== null;
    const savedSamplerOptions = this.samplerOptions;

    await this.stop();

    this.activeStream = stream;
    this.activeTrack = track;
    this.source = source;
    this.stopTrackOnDispose = stopOnDispose;
    this.paused = false;
    this.previousLuma = null;

    const handleNativeTrackEnded = (): void => {
      if (this.activeTrack !== track) {
        return;
      }
      const endedSource = this.source === 'camera' || this.source === 'screen' ? this.source : source;
      this.stopSnapshotSampler();
      this.detachEndedListener();
      this.teardownVideoPreviewElement();
      this.activeTrack = null;
      this.activeStream = null;
      this.source = 'off';
      this.paused = false;
      this.previousLuma = null;

      for (const listener of [...this.trackEndedListeners]) {
        listener({ source: endedSource, endedByBrowser: true });
      }
    };

    this.endedListener = handleNativeTrackEnded;
    track.addEventListener('ended', handleNativeTrackEnded);

    if (wasRunningSampler) {
      this.startSnapshotSampler(savedSamplerOptions);
    }
  }

  private detachEndedListener(): void {
    if (this.activeTrack && this.endedListener) {
      this.activeTrack.removeEventListener('ended', this.endedListener);
    }
    this.endedListener = null;
  }

  private teardownVideoPreviewElement(): void {
    if (this.videoElement) {
      try {
        this.videoElement.pause();
      } catch {
        // Ignore non-implemented pause() in headless test DOMs.
      }
      this.videoElement.srcObject = null;
      this.videoElement = null;
    }
  }

  private async captureFrameInternal(
    force: boolean,
    options: SnapshotSamplerOptions,
  ): Promise<CapturedFrame | null> {
    if (this.captureInFlight || !this.activeTrack || this.source === 'off' || this.paused) {
      return null;
    }

    const activeSource = this.source;
    const activeTrack = this.activeTrack;
    this.captureInFlight = true;

    try {
      const snapshot = await this.grabFrameSnapshot(activeTrack);
      if (!snapshot || snapshot.width <= 0 || snapshot.height <= 0) {
        return null;
      }

      const diffCanvas = this.ensureDiffCanvas();
      const diffCtx = diffCanvas.getContext('2d');
      if (!diffCtx) {
        return null;
      }

      diffCtx.drawImage(
        snapshot.drawable,
        0,
        0,
        STRATEGY_B_DEFAULTS.diffWidth,
        STRATEGY_B_DEFAULTS.diffHeight,
      );
      const imageData = diffCtx.getImageData(
        0,
        0,
        STRATEGY_B_DEFAULTS.diffWidth,
        STRATEGY_B_DEFAULTS.diffHeight,
      );
      const currentLuma = computeGrayscaleLuma(imageData.data);

      const changed =
        force ||
        hasSignificantPixelDiff(this.previousLuma, currentLuma, {
          pixelDeltaThreshold: options.pixelDeltaThreshold,
          changedCellRatioThreshold: options.changedCellRatioThreshold,
          meanDiffThreshold: options.meanDiffThreshold,
        });

      if (!changed) {
        return null;
      }

      const maxWidth = options.maxWidth ?? STRATEGY_B_DEFAULTS.maxWidth;
      const target = computeTargetDimensions(snapshot.width, snapshot.height, maxWidth);
      const captureCanvas = this.ensureCaptureCanvas(target.width, target.height);
      const captureCtx = captureCanvas.getContext('2d');
      if (!captureCtx) {
        return null;
      }

      captureCtx.drawImage(snapshot.drawable, 0, 0, target.width, target.height);
      const quality = options.quality ?? STRATEGY_B_DEFAULTS.quality;
      const encoded = await encodeCanvasWithFallback(captureCanvas, quality);

      // Re-check lifecycle in case stop() or pauseVision(true) occurred while encoding.
      if (this.paused || this.activeTrack !== activeTrack || this.source !== activeSource) {
        return null;
      }

      this.previousLuma = currentLuma;
      this.frameSeq += 1;

      const capturedAtMs = this.deps.now ? this.deps.now() : Date.now();
      const frame: CapturedFrame = {
        blob: encoded.blob,
        mimeType: encoded.mimeType,
        metadata: {
          frameSeq: this.frameSeq,
          source: activeSource,
          width: target.width,
          height: target.height,
          capturedAtMs,
          mimeType: encoded.mimeType,
        },
      };

      this.lastFrame = frame;
      for (const listener of [...this.frameListeners]) {
        listener(frame);
      }

      return frame;
    } finally {
      this.captureInFlight = false;
    }
  }

  private async grabFrameSnapshot(track: MediaStreamTrack): Promise<FrameSourceSnapshot | null> {
    if (this.deps.grabFrame) {
      return await this.deps.grabFrame(track);
    }

    if (typeof document === 'undefined') {
      return null;
    }

    if (!this.videoElement) {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.srcObject = this.activeStream ?? new MediaStream([track]);
      try {
        await video.play();
      } catch {
        // Drawing from a video frame may still succeed once metadata is loaded.
      }
      this.videoElement = video;
    }

    const settings = track.getSettings?.() ?? {};
    const width = this.videoElement.videoWidth || settings.width || 0;
    const height = this.videoElement.videoHeight || settings.height || 0;
    if (width <= 0 || height <= 0) {
      return null;
    }

    return {
      drawable: this.videoElement,
      width,
      height,
    };
  }

  private ensureCaptureCanvas(width: number, height: number): CanvasLike {
    const factory = this.deps.createCanvas ?? defaultCreateCanvas;
    if (!this.captureCanvas) {
      this.captureCanvas = factory(width, height);
    } else {
      this.captureCanvas.width = width;
      this.captureCanvas.height = height;
    }
    return this.captureCanvas;
  }

  private ensureDiffCanvas(): CanvasLike {
    const factory = this.deps.createCanvas ?? defaultCreateCanvas;
    if (!this.diffCanvas) {
      this.diffCanvas = factory(STRATEGY_B_DEFAULTS.diffWidth, STRATEGY_B_DEFAULTS.diffHeight);
    }
    return this.diffCanvas;
  }
}

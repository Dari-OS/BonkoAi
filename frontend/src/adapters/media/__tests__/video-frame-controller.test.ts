import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyStrategyASenderEncodingParams,
  computeGrayscaleLuma,
  hasSignificantPixelDiff,
  VideoFrameController,
  type CanvasLike,
  type CanvasLike2DContext,
} from '../video-frame-controller';

class FakeMediaStreamTrack extends EventTarget {
  kind = 'video';
  id = 'track-1';
  contentHint = '';
  enabled = true;
  readyState: MediaStreamTrackState = 'live';
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });

  getSettings(): MediaTrackSettings {
    return { width: 1920, height: 1080 };
  }
}

class FakeMediaStream {
  private readonly tracks: MediaStreamTrack[];

  constructor(tracks: MediaStreamTrack[]) {
    this.tracks = tracks;
  }

  getTracks(): MediaStreamTrack[] {
    return this.tracks;
  }

  getVideoTracks(): MediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }
}

function createFakeCanvas(options: {
  width: number;
  height: number;
  getRgba: () => Uint8ClampedArray;
  webpSupported?: boolean;
}): CanvasLike & {
  lastDrawArgs: Array<{ dw: number; dh: number }>;
  encodeCalls: Array<{ type?: string; quality?: number }>;
} {
  const lastDrawArgs: Array<{ dw: number; dh: number }> = [];
  const encodeCalls: Array<{ type?: string; quality?: number }> = [];
  const webpSupported = options.webpSupported ?? true;

  const ctx: CanvasLike2DContext = {
    drawImage: (_img, _dx, _dy, dw, dh) => {
      lastDrawArgs.push({ dw, dh });
    },
    getImageData: (_sx, _sy, sw, sh) =>
      ({
        width: sw,
        height: sh,
        data: options.getRgba(),
      }) as ImageData,
  };

  return {
    width: options.width,
    height: options.height,
    lastDrawArgs,
    encodeCalls,
    getContext: (id) => (id === '2d' ? ctx : null),
    convertToBlob: async (opts) => {
      encodeCalls.push({ type: opts?.type, quality: opts?.quality });
      if (opts?.type === 'image/webp' && !webpSupported) {
        return new Blob(['png-fallback'], { type: 'image/png' });
      }
      return new Blob([opts?.type ?? 'blob'], { type: opts?.type ?? 'image/webp' });
    },
  };
}

function fillRgba(value: number, length = 32 * 18 * 4): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(length);
  for (let i = 0; i < length; i += 4) {
    buf[i] = value;
    buf[i + 1] = value;
    buf[i + 2] = value;
    buf[i + 3] = 255;
  }
  return buf;
}

describe('VideoFrameController', () => {
  const originalMediaStream = globalThis.MediaStream;

  beforeEach(() => {
    globalThis.MediaStream = FakeMediaStream as unknown as typeof MediaStream;
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.MediaStream = originalMediaStream;
  });

  it('feature-detects getDisplayMedia support cleanly', () => {
    const withSupport = new VideoFrameController({
      mediaDevices: {
        getUserMedia: vi.fn(),
        getDisplayMedia: vi.fn(),
      },
    });
    expect(withSupport.supportsScreenShare()).toBe(true);

    const withoutGetDisplayMedia = new VideoFrameController({
      mediaDevices: {
        getUserMedia: vi.fn(),
      } as unknown as Pick<MediaDevices, 'getUserMedia' | 'getDisplayMedia'>,
    });
    expect(withoutGetDisplayMedia.supportsScreenShare()).toBe(false);
  });

  it('starts camera with exact low-fps constraints and mutually switches from screen share', async () => {
    const screenTrack = new FakeMediaStreamTrack();
    const cameraTrack = new FakeMediaStreamTrack();
    cameraTrack.id = 'cam-1';

    const getDisplayMedia = vi.fn().mockResolvedValue(
      new FakeMediaStream([screenTrack as unknown as MediaStreamTrack]),
    );
    const getUserMedia = vi.fn().mockResolvedValue(
      new FakeMediaStream([cameraTrack as unknown as MediaStreamTrack]),
    );

    const controller = new VideoFrameController({
      mediaDevices: { getUserMedia, getDisplayMedia },
    });

    await controller.startScreenShare();
    expect(controller.getSource()).toBe('screen');
    expect(screenTrack.contentHint).toBe('text');
    expect(getDisplayMedia).toHaveBeenCalledWith({
      video: {
        displaySurface: 'browser',
        frameRate: { ideal: 2, max: 5 },
        width: { ideal: 1920, max: 1920 },
        height: { ideal: 1080, max: 1080 },
      },
      audio: false,
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include',
    });

    await controller.startCamera({ deviceId: 'usb-cam-1' });
    expect(controller.getSource()).toBe('camera');
    expect(screenTrack.stop).toHaveBeenCalledTimes(1);
    expect(getUserMedia).toHaveBeenCalledWith({
      video: {
        facingMode: 'user',
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 2, max: 5 },
        deviceId: { exact: 'usb-cam-1' },
      },
      audio: false,
    });
  });

  it('enforces Strategy A sender encoding parameters preserving transactionId and clamping scaleResolutionDownBy', async () => {
    const params: RTCRtpSendParameters = {
      transactionId: 'tx-42',
      codecs: [],
      headerExtensions: [],
      rtcp: { cname: 'bonko', reducedSize: true },
      encodings: [],
    };
    const setParameters = vi.fn().mockResolvedValue(undefined);
    const sender = {
      getParameters: vi.fn(() => params),
      setParameters,
    } as unknown as RTCRtpSender;

    await applyStrategyASenderEncodingParams(sender, { maxFramerate: 2 });

    expect(setParameters).toHaveBeenCalledTimes(1);
    const applied = setParameters.mock.calls[0]?.[0] as RTCRtpSendParameters;
    expect(applied.transactionId).toBe('tx-42');
    expect(applied.degradationPreference).toBe('maintain-resolution');
    expect(applied.encodings).toEqual([
      {
        maxFramerate: 2,
        maxBitrate: 450_000,
      },
    ]);

    const paramsWithSubOneScale: RTCRtpSendParameters = {
      transactionId: 'tx-99',
      codecs: [],
      headerExtensions: [],
      rtcp: {},
      encodings: [{ rid: 'f', scaleResolutionDownBy: 0.5, active: true }],
    };
    const sender2 = {
      getParameters: vi.fn(() => paramsWithSubOneScale),
      setParameters: vi.fn().mockResolvedValue(undefined),
    } as unknown as RTCRtpSender;

    const controller = new VideoFrameController();
    await controller.applySenderEncodingParams(sender2, { maxFramerate: 1 });
    const applied2 = (sender2.setParameters as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as RTCRtpSendParameters;
    expect(applied2.transactionId).toBe('tx-99');
    expect(applied2.encodings[0]?.maxFramerate).toBe(1);
    expect(applied2.encodings[0]?.scaleResolutionDownBy).toBe(1);
  });

  it('computes 32x18 grayscale diff gating, respects maxWidth 1280, and supports captureNow()', async () => {
    vi.useFakeTimers();

    let currentRgba = fillRgba(40);
    const createdCanvases: ReturnType<typeof createFakeCanvas>[] = [];
    const screenTrack = new FakeMediaStreamTrack();

    let fakeNow = 10_000;
    const controller = new VideoFrameController({
      mediaDevices: {
        getUserMedia: vi.fn(),
        getDisplayMedia: vi
          .fn()
          .mockResolvedValue(new FakeMediaStream([screenTrack as unknown as MediaStreamTrack])),
      },
      now: () => {
        fakeNow += 1000;
        return fakeNow;
      },
      grabFrame: async () => ({
        drawable: {} as CanvasImageSource,
        width: 1920,
        height: 1080,
      }),
      createCanvas: (width, height) => {
        const c = createFakeCanvas({
          width,
          height,
          getRgba: () => currentRgba,
          webpSupported: true,
        });
        createdCanvases.push(c);
        return c;
      },
    });

    const emittedFrames: Array<{ seq: number; width: number; height: number; mimeType?: string }> = [];
    controller.onFrame((frame) => {
      emittedFrames.push({
        seq: frame.metadata.frameSeq,
        width: frame.metadata.width,
        height: frame.metadata.height,
        mimeType: frame.metadata.mimeType,
      });
    });

    await controller.startScreenShare();
    controller.startSnapshotSampler({ fps: 1 });

    // Tick 1: first frame always emitted
    await vi.advanceTimersByTimeAsync(1000);
    expect(emittedFrames).toEqual([
      { seq: 1, width: 1280, height: 720, mimeType: 'image/webp' },
    ]);

    // Tick 2: identical pixels -> suppressed
    await vi.advanceTimersByTimeAsync(1000);
    expect(emittedFrames).toHaveLength(1);

    // Tick 3: minor jitter (+2 luma) -> suppressed
    currentRgba = fillRgba(42);
    await vi.advanceTimersByTimeAsync(1000);
    expect(emittedFrames).toHaveLength(1);

    // Tick 4: significant UI change in several cells -> emitted
    const updated = new Uint8ClampedArray(currentRgba);
    for (let i = 0; i < 20; i += 1) {
      const idx = i * 4;
      updated[idx] = 240;
      updated[idx + 1] = 240;
      updated[idx + 2] = 240;
    }
    currentRgba = updated;
    await vi.advanceTimersByTimeAsync(1000);
    expect(emittedFrames).toHaveLength(2);
    expect(emittedFrames[1]?.seq).toBe(2);

    // Manual captureNow() emits even when pixels are unchanged
    const forced = await controller.captureNow();
    expect(forced?.metadata.frameSeq).toBe(3);
    expect(forced?.mimeType).toBe('image/webp');
    expect(emittedFrames).toHaveLength(3);

    // Verify WebP quality 0.80 was requested
    const captureCanvas = createdCanvases.find((c) => c.width === 1280);
    expect(captureCanvas?.encodeCalls[0]).toEqual({ type: 'image/webp', quality: 0.8 });

    await controller.dispose();
  });

  it('falls back to JPEG when WebP encoding is unsupported', async () => {
    const screenTrack = new FakeMediaStreamTrack();
    const controller = new VideoFrameController({
      mediaDevices: {
        getUserMedia: vi.fn(),
        getDisplayMedia: vi
          .fn()
          .mockResolvedValue(new FakeMediaStream([screenTrack as unknown as MediaStreamTrack])),
      },
      grabFrame: async () => ({
        drawable: {} as CanvasImageSource,
        width: 800,
        height: 600,
      }),
      createCanvas: (width, height) =>
        createFakeCanvas({
          width,
          height,
          getRgba: () => fillRgba(120),
          webpSupported: false,
        }),
    });

    await controller.startScreenShare();
    const frame = await controller.captureNow();
    expect(frame).not.toBeNull();
    expect(frame?.mimeType).toBe('image/jpeg');
    expect(frame?.metadata.mimeType).toBe('image/jpeg');
    expect(frame?.metadata.width).toBe(800);
    expect(frame?.metadata.height).toBe(600);

    await controller.dispose();
  });

  it('pauses and resumes vision without killing the MediaStreamTrack', async () => {
    vi.useFakeTimers();

    let lumaValue = 10;
    const screenTrack = new FakeMediaStreamTrack();
    const controller = new VideoFrameController({
      mediaDevices: {
        getUserMedia: vi.fn(),
        getDisplayMedia: vi
          .fn()
          .mockResolvedValue(new FakeMediaStream([screenTrack as unknown as MediaStreamTrack])),
      },
      grabFrame: async () => ({
        drawable: {} as CanvasImageSource,
        width: 1280,
        height: 720,
      }),
      createCanvas: (width, height) =>
        createFakeCanvas({
          width,
          height,
          getRgba: () => fillRgba(lumaValue),
        }),
    });

    const frames: number[] = [];
    controller.onFrame((f) => frames.push(f.metadata.frameSeq));

    await controller.startScreenShare();
    controller.startSnapshotSampler({ fps: 1 });

    await vi.advanceTimersByTimeAsync(1000);
    expect(frames).toEqual([1]);

    controller.pauseVision(true);
    expect(controller.isPaused()).toBe(true);
    expect(screenTrack.stop).not.toHaveBeenCalled();
    expect(screenTrack.readyState).toBe('live');

    lumaValue = 220;
    await vi.advanceTimersByTimeAsync(2000);
    expect(frames).toEqual([1]);
    expect(await controller.captureNow()).toBeNull();

    controller.pauseVision(false);
    expect(controller.isPaused()).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(frames).toEqual([1, 2]);

    await controller.dispose();
  });

  it('notifies listeners immediately when browser native Stop sharing triggers track.ended', async () => {
    const screenTrack = new FakeMediaStreamTrack();
    const controller = new VideoFrameController({
      mediaDevices: {
        getUserMedia: vi.fn(),
        getDisplayMedia: vi
          .fn()
          .mockResolvedValue(new FakeMediaStream([screenTrack as unknown as MediaStreamTrack])),
      },
    });

    const endedEvents: Array<{ source: string; endedByBrowser: boolean }> = [];
    controller.onTrackEnded((evt) => endedEvents.push(evt));

    await controller.startScreenShare();
    expect(controller.getSource()).toBe('screen');

    screenTrack.dispatchEvent(new Event('ended'));

    expect(endedEvents).toEqual([{ source: 'screen', endedByBrowser: true }]);
    expect(controller.getSource()).toBe('off');
    expect(controller.getActiveTrack()).toBeNull();

    // Programmatic stop should not emit endedByBrowser
    await controller.startScreenShare();
    await controller.stop();
    expect(endedEvents).toHaveLength(1);
  });

  it('computes grayscale luma and pixel diff helpers accurately', () => {
    const white = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]);
    const luma = computeGrayscaleLuma(white);
    expect(Array.from(luma)).toEqual([255, 0]);

    const prev = new Uint8Array(576).fill(100);
    const same = new Uint8Array(576).fill(100);
    expect(hasSignificantPixelDiff(null, same)).toBe(true);
    expect(hasSignificantPixelDiff(prev, same)).toBe(false);

    const changed = new Uint8Array(576).fill(100);
    changed[0] = 200;
    changed[1] = 200;
    changed[2] = 200;
    expect(hasSignificantPixelDiff(prev, changed)).toBe(true);
  });
});

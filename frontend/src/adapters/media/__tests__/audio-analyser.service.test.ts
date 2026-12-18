import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUDIO_ANALYSER_FFT_SIZE,
  AUDIO_ANALYSER_SMOOTHING_TIME_CONSTANT,
  AUDIO_ATTACK_ALPHA,
  AUDIO_DECAY_ALPHA,
  AudioAnalyserService,
  disposeSessionAudioContext,
  ensureAudioContextRunning,
  getSessionAudioContext,
  type AudioAnalyserSnapshot,
  type ExtendedAudioContextState,
} from '../audio-analyser.service';

interface MockSourceNode {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

interface MockAnalyserNode {
  fftSize: number;
  smoothingTimeConstant: number;
  frequencyBinCount: number;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  getByteFrequencyData: ReturnType<typeof vi.fn>;
  setNextBytes: (fillValue: number) => void;
  setNextPattern: (fn: (index: number) => number) => void;
}

interface MockAudioContextInstance {
  state: ExtendedAudioContextState;
  destination: object;
  resume: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  createMediaStreamSource: ReturnType<typeof vi.fn>;
  createAnalyser: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  emitStateChange: (nextState: ExtendedAudioContextState) => void;
  sources: MockSourceNode[];
  analysers: MockAnalyserNode[];
}

function createMockStream(audioTrackCount = 1): MediaStream {
  const tracks = Array.from({ length: audioTrackCount }, (_, idx) => ({
    id: `audio-track-${idx}`,
    kind: 'audio',
    stop: vi.fn(),
  }));
  return {
    id: `stream-${Math.random().toString(36).slice(2)}`,
    getAudioTracks: () => tracks,
    getTracks: () => tracks,
  } as unknown as MediaStream;
}

function installMockAudioContext() {
  const instances: MockAudioContextInstance[] = [];

  class MockAudioContext {
    state: ExtendedAudioContextState = 'suspended';
    destination = { kind: 'destination' };
    sources: MockSourceNode[] = [];
    analysers: MockAnalyserNode[] = [];
    private listeners = new Map<string, Set<() => void>>();

    resume = vi.fn(async () => {
      this.state = 'running';
      this.emitStateChange('running');
    });

    close = vi.fn(async () => {
      this.state = 'closed';
      this.emitStateChange('closed');
    });

    createMediaStreamSource = vi.fn((_stream: MediaStream) => {
      const node: MockSourceNode = {
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      this.sources.push(node);
      return node as unknown as MediaStreamAudioSourceNode;
    });

    createAnalyser = vi.fn(() => {
      let generator: (index: number) => number = () => 0;
      const node: MockAnalyserNode = {
        fftSize: 2048,
        smoothingTimeConstant: 0.8,
        frequencyBinCount: 128,
        connect: vi.fn(),
        disconnect: vi.fn(),
        getByteFrequencyData: vi.fn((arr: Uint8Array) => {
          for (let i = 0; i < arr.length; i++) {
            arr[i] = generator(i);
          }
        }),
        setNextBytes: (fillValue: number) => {
          generator = () => fillValue;
        },
        setNextPattern: (fn: (index: number) => number) => {
          generator = fn;
        },
      };
      this.analysers.push(node);
      return node as unknown as AnalyserNode;
    });

    addEventListener = vi.fn((type: string, cb: () => void) => {
      const set = this.listeners.get(type) ?? new Set<() => void>();
      set.add(cb);
      this.listeners.set(type, set);
    });

    removeEventListener = vi.fn((type: string, cb: () => void) => {
      this.listeners.get(type)?.delete(cb);
    });

    emitStateChange = (nextState: ExtendedAudioContextState) => {
      this.state = nextState;
      const set = this.listeners.get('statechange');
      if (set) {
        for (const cb of Array.from(set)) {
          cb();
        }
      }
    };

    constructor() {
      instances.push(this as unknown as MockAudioContextInstance);
    }
  }

  vi.stubGlobal('AudioContext', MockAudioContext);
  return { instances, MockAudioContext };
}

describe('AudioAnalyserService', () => {
  beforeEach(() => {
    installMockAudioContext();
  });

  afterEach(async () => {
    await disposeSessionAudioContext();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('creates one shared AudioContext lazily and keeps it alive across StrictMode unmount/remount', async () => {
    const { instances } = installMockAudioContext();
    expect(getSessionAudioContext()).toBeNull();

    const service1 = new AudioAnalyserService();
    const micStream1 = createMockStream();
    service1.attachLocalStream(micStream1);

    expect(instances).toHaveLength(1);
    const ctx = instances[0];
    expect(getSessionAudioContext()).toBe(ctx);
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.analysers).toHaveLength(1);

    // Simulate React 19 StrictMode unmount: detaches nodes without closing shared AudioContext
    service1.dispose();
    expect(ctx.sources[0].disconnect).toHaveBeenCalledTimes(1);
    expect(ctx.analysers[0].disconnect).toHaveBeenCalledTimes(1);
    expect(ctx.close).not.toHaveBeenCalled();
    expect(getSessionAudioContext()).toBe(ctx);

    // Simulate StrictMode remount with new service instance
    const service2 = new AudioAnalyserService();
    const micStream2 = createMockStream();
    service2.attachLocalStream(micStream2);

    expect(instances).toHaveLength(1);
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.analysers).toHaveLength(2);

    // Only explicit session disposal closes the shared AudioContext
    await disposeSessionAudioContext();
    expect(ctx.close).toHaveBeenCalledTimes(1);
    expect(ctx.sources[1].disconnect).toHaveBeenCalledTimes(1);
    expect(ctx.analysers[1].disconnect).toHaveBeenCalledTimes(1);
    expect(getSessionAudioContext()).toBeNull();
  });

  it('configures AnalyserNodes properly and never connects them to AudioContext.destination', () => {
    const { instances } = installMockAudioContext();
    const service = new AudioAnalyserService();
    const localStream = createMockStream();
    const remoteStream = createMockStream();

    service.attachLocalStream(localStream);
    service.attachRemoteStream(remoteStream);

    const ctx = instances[0];
    expect(ctx.analysers).toHaveLength(2);

    for (let i = 0; i < 2; i++) {
      expect(ctx.analysers[i].fftSize).toBe(AUDIO_ANALYSER_FFT_SIZE);
      expect(ctx.analysers[i].smoothingTimeConstant).toBe(
        AUDIO_ANALYSER_SMOOTHING_TIME_CONSTANT,
      );
      expect(ctx.sources[i].connect).toHaveBeenCalledTimes(1);
      expect(ctx.sources[i].connect).toHaveBeenCalledWith(ctx.analysers[i]);
      expect(ctx.analysers[i].connect).not.toHaveBeenCalled();
    }

    // Replacing a stream disconnects the previous nodes cleanly
    const replacementStream = createMockStream();
    service.attachLocalStream(replacementStream);
    expect(ctx.sources[0].disconnect).toHaveBeenCalledTimes(1);
    expect(ctx.analysers[0].disconnect).toHaveBeenCalledTimes(1);
    expect(service.hasLocalStream()).toBe(true);
    expect(service.hasRemoteStream()).toBe(true);

    // Null or trackless stream detaches cleanly without throwing
    service.attachLocalStream(createMockStream(0));
    expect(service.hasLocalStream()).toBe(false);
    service.attachRemoteStream(null);
    expect(service.hasRemoteStream()).toBe(false);
    service.dispose();
  });

  it('handles Safari/iOS interrupted state via statechange and ensureAudioContextRunning()', async () => {
    const { instances } = installMockAudioContext();
    const stateEvents: ExtendedAudioContextState[] = [];
    const service = new AudioAnalyserService({
      onStateChange: (state) => stateEvents.push(state),
    });

    const resumed = await service.ensureAudioContextRunning();
    expect(resumed).toBe(true);
    expect(service.getContextState()).toBe('running');

    const ctx = instances[0];
    // Simulate iOS interruption while resume initially fails until gesture/end of call
    ctx.resume.mockRejectedValueOnce(new Error('Audio interruption active'));
    ctx.emitStateChange('interrupted');

    await Promise.resolve();
    expect(stateEvents).toContain('interrupted');
    expect(ctx.resume).toHaveBeenCalledTimes(2);

    // Subsequent explicit unlock / recovery succeeds
    ctx.resume.mockImplementationOnce(async () => {
      ctx.state = 'running';
      ctx.emitStateChange('running');
    });
    const recovered = await ensureAudioContextRunning();
    expect(recovered).toBe(true);
    expect(service.getContextState()).toBe('running');

    service.dispose();
  });

  it('returns false from ensureAudioContextRunning() when AudioContext is unavailable or resume stays blocked', async () => {
    const { instances } = installMockAudioContext();
    const service = new AudioAnalyserService();
    service.attachLocalStream(createMockStream());
    const ctx = instances[0];

    ctx.resume.mockImplementationOnce(async () => {
      ctx.state = 'suspended';
    });
    expect(await service.ensureAudioContextRunning()).toBe(false);

    await disposeSessionAudioContext();
    vi.stubGlobal('AudioContext', undefined);
    vi.stubGlobal('webkitAudioContext', undefined);
    expect(await ensureAudioContextRunning()).toBe(false);
    service.dispose();
  });

  it('computes asymmetric EMA smoothed RMS and frequency bands without per-frame allocations', () => {
    const { instances } = installMockAudioContext();
    const service = new AudioAnalyserService();
    service.attachLocalStream(createMockStream());
    service.attachRemoteStream(createMockStream());

    const ctx = instances[0];
    ctx.state = 'running';
    const localAnalyser = ctx.analysers[0];
    const remoteAnalyser = ctx.analysers[1];

    const out: AudioAnalyserSnapshot = {
      localRms: 0,
      remoteRms: 0,
      bands: new Float32Array(16),
    };

    // Frame 1: local full scale (255 -> 1.0), remote half scale (~127.5)
    localAnalyser.setNextBytes(255);
    remoteAnalyser.setNextBytes(0);
    service.readSnapshot(out);

    expect(out.localRms).toBeCloseTo(AUDIO_ATTACK_ALPHA * 1.0, 5);
    expect(out.remoteRms).toBe(0);
    for (let i = 0; i < out.bands.length; i++) {
      expect(out.bands[i]).toBeCloseTo(AUDIO_ATTACK_ALPHA * 1.0, 5);
    }

    // Frame 2: local drops to silence (0), remote rises to 255
    localAnalyser.setNextBytes(0);
    remoteAnalyser.setNextBytes(255);
    service.readSnapshot(out);

    const expectedLocalDecay = AUDIO_ATTACK_ALPHA * (1 - AUDIO_DECAY_ALPHA);
    expect(out.localRms).toBeCloseTo(expectedLocalDecay, 5);
    expect(out.remoteRms).toBeCloseTo(AUDIO_ATTACK_ALPHA * 1.0, 5);

    // Frame 3: distinct spectral distribution mapped cleanly into bands
    localAnalyser.setNextBytes(0);
    remoteAnalyser.setNextPattern((idx) => (idx < 64 ? 255 : 0));
    service.readSnapshot(out);
    expect(out.bands[0]).toBeGreaterThan(out.bands[15]);

    // Verify Uint8Array constructor is not called inside readSnapshot hot loop
    const uint8Spy = vi.spyOn(globalThis, 'Uint8Array');
    const float32Spy = vi.spyOn(globalThis, 'Float32Array');
    for (let frame = 0; frame < 60; frame++) {
      service.readSnapshot(out);
    }
    expect(uint8Spy).not.toHaveBeenCalled();
    expect(float32Spy).not.toHaveBeenCalled();

    service.dispose();
  });
});

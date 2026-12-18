export const AUDIO_ANALYSER_FFT_SIZE = 256;
export const AUDIO_ANALYSER_SMOOTHING_TIME_CONSTANT = 0.75;
export const AUDIO_ATTACK_ALPHA = 0.35;
export const AUDIO_DECAY_ALPHA = 0.12;

const DEFAULT_FREQUENCY_BIN_COUNT = AUDIO_ANALYSER_FFT_SIZE / 2;

export type ExtendedAudioContextState = AudioContextState | 'interrupted';

export interface AudioAnalyserSnapshot {
  localRms: number;
  remoteRms: number;
  bands: Float32Array;
}

export type AudioContextStateListener = (state: ExtendedAudioContextState) => void;

export interface AudioAnalyserServiceOptions {
  readonly contextFactory?: () => AudioContext;
  readonly onStateChange?: AudioContextStateListener;
}

interface AttachedStreamNodes {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  frequencyData: Uint8Array<ArrayBuffer>;
}

let sharedAudioContext: AudioContext | null = null;
let sharedStateChangeHandler: (() => void) | null = null;
let interruptionResumeAttempted = false;
const stateListeners = new Set<AudioContextStateListener>();
const activeAttachmentCleanups = new Set<() => void>();

function resolveAudioContextConstructor(): typeof AudioContext | null {
  const scope = globalThis as typeof globalThis & {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

function detachSharedContextListener(): void {
  if (sharedAudioContext && sharedStateChangeHandler) {
    sharedAudioContext.removeEventListener('statechange', sharedStateChangeHandler);
  }
  sharedStateChangeHandler = null;
}

function clearSharedContextState(): void {
  detachSharedContextListener();
  sharedAudioContext = null;
  interruptionResumeAttempted = false;
}

function notifyStateListeners(state: ExtendedAudioContextState): void {
  for (const listener of stateListeners) {
    listener(state);
  }
}

function getOrCreateSharedAudioContext(
  contextFactory?: () => AudioContext,
): AudioContext | null {
  if (sharedAudioContext) {
    const currentState = sharedAudioContext.state as ExtendedAudioContextState;
    if (currentState !== 'closed') {
      return sharedAudioContext;
    }
    clearSharedContextState();
  }

  let nextContext: AudioContext | null = null;
  if (contextFactory) {
    nextContext = contextFactory();
  } else {
    const AudioContextCtor = resolveAudioContextConstructor();
    if (!AudioContextCtor) {
      return null;
    }
    nextContext = new AudioContextCtor();
  }

  sharedAudioContext = nextContext;
  interruptionResumeAttempted = false;

  sharedStateChangeHandler = (): void => {
    if (!sharedAudioContext) {
      return;
    }
    const nextState = sharedAudioContext.state as ExtendedAudioContextState;
    if (nextState === 'running') {
      interruptionResumeAttempted = false;
    } else if (nextState === 'interrupted' && !interruptionResumeAttempted) {
      interruptionResumeAttempted = true;
      void tryResumeSafely(sharedAudioContext);
    }

    notifyStateListeners(nextState);

    if (nextState === 'closed') {
      clearSharedContextState();
    }
  };

  sharedAudioContext.addEventListener('statechange', sharedStateChangeHandler);
  return sharedAudioContext;
}

async function tryResumeSafely(ctx: AudioContext): Promise<boolean> {
  const currentState = ctx.state as ExtendedAudioContextState;
  if (currentState === 'running') {
    return true;
  }
  if (currentState === 'closed') {
    return false;
  }
  try {
    await ctx.resume();
    return (ctx.state as ExtendedAudioContextState) === 'running';
  } catch {
    return false;
  }
}

/**
 * Returns the module-level shared AudioContext if initialized and not closed.
 */
export function getSessionAudioContext(): AudioContext | null {
  if (!sharedAudioContext) {
    return null;
  }
  if ((sharedAudioContext.state as ExtendedAudioContextState) === 'closed') {
    clearSharedContextState();
    return null;
  }
  return sharedAudioContext;
}

/**
 * Lazily initializes the shared AudioContext if needed and resumes it safely,
 * handling both standard `'suspended'` and Safari/iOS `'interrupted'` states.
 */
export async function ensureAudioContextRunning(
  contextFactory?: () => AudioContext,
): Promise<boolean> {
  const ctx = getOrCreateSharedAudioContext(contextFactory);
  if (!ctx) {
    return false;
  }
  return tryResumeSafely(ctx);
}

/**
 * Explicitly tears down all active stream attachments and closes the shared
 * session AudioContext. Should only be called when the entire session ends,
 * never inside component unmount effects (to remain React 19 StrictMode safe).
 */
export async function disposeSessionAudioContext(): Promise<void> {
  for (const cleanup of Array.from(activeAttachmentCleanups)) {
    cleanup();
  }

  const ctx = sharedAudioContext;
  clearSharedContextState();

  if (!ctx) {
    return;
  }

  if ((ctx.state as ExtendedAudioContextState) !== 'closed') {
    try {
      await ctx.close();
    } catch {
      // Ignore close failures on already-torn-down audio contexts.
    }
  }
  notifyStateListeners('closed');
}

function safeDisconnectNode(node: AudioNode): void {
  try {
    node.disconnect();
  } catch {
    // Ignore errors when nodes were already disconnected.
  }
}

function hasUsableAudioTrack(stream: MediaStream): boolean {
  if (typeof stream.getAudioTracks === 'function') {
    return stream.getAudioTracks().length > 0;
  }
  return true;
}

function smoothAsymmetricEma(previous: number, target: number): number {
  const alpha = target > previous ? AUDIO_ATTACK_ALPHA : AUDIO_DECAY_ALPHA;
  return previous + alpha * (target - previous);
}

function computeNormalizedRms(frequencyData: Uint8Array): number {
  const length = frequencyData.length;
  if (length === 0) {
    return 0;
  }
  let sumSquares = 0;
  for (let i = 0; i < length; i++) {
    const normalized = frequencyData[i] / 255;
    sumSquares += normalized * normalized;
  }
  return Math.sqrt(sumSquares / length);
}

/**
 * Manages local microphone and remote AI audio analysis over a single shared
 * session AudioContext without ever routing either AnalyserNode to speakers.
 */
export class AudioAnalyserService {
  private readonly contextFactory?: () => AudioContext;
  private readonly instanceListeners = new Set<AudioContextStateListener>();
  private readonly cleanupHook: () => void;

  private localNodes: AttachedStreamNodes | null = null;
  private remoteNodes: AttachedStreamNodes | null = null;

  private smoothedLocalRms = 0;
  private smoothedRemoteRms = 0;
  private smoothedBins = new Float32Array(DEFAULT_FREQUENCY_BIN_COUNT);

  constructor(options?: AudioAnalyserServiceOptions) {
    this.contextFactory = options?.contextFactory;
    if (options?.onStateChange) {
      this.onContextStateChange(options.onStateChange);
    }
    this.cleanupHook = (): void => {
      this.detachLocalStream();
      this.detachRemoteStream();
    };
    activeAttachmentCleanups.add(this.cleanupHook);
  }

  attachLocalStream(stream: MediaStream | null): void {
    this.detachLocalStream();
    if (!stream || !hasUsableAudioTrack(stream)) {
      return;
    }
    const nodes = this.createAnalyserNodes(stream);
    if (nodes) {
      this.localNodes = nodes;
    }
  }

  attachRemoteStream(stream: MediaStream | null): void {
    this.detachRemoteStream();
    if (!stream || !hasUsableAudioTrack(stream)) {
      return;
    }
    const nodes = this.createAnalyserNodes(stream);
    if (nodes) {
      this.remoteNodes = nodes;
    }
  }

  detachLocalStream(): void {
    if (this.localNodes) {
      safeDisconnectNode(this.localNodes.source);
      safeDisconnectNode(this.localNodes.analyser);
      this.localNodes = null;
    }
    this.smoothedLocalRms = 0;
    if (!this.remoteNodes) {
      this.smoothedBins.fill(0);
    }
  }

  detachRemoteStream(): void {
    if (this.remoteNodes) {
      safeDisconnectNode(this.remoteNodes.source);
      safeDisconnectNode(this.remoteNodes.analyser);
      this.remoteNodes = null;
    }
    this.smoothedRemoteRms = 0;
    if (!this.localNodes) {
      this.smoothedBins.fill(0);
    }
  }

  /**
   * Detaches local and remote analyser nodes and instance state listeners
   * without closing the shared AudioContext (React 19 StrictMode safe).
   */
  dispose(): void {
    this.detachLocalStream();
    this.detachRemoteStream();
    activeAttachmentCleanups.delete(this.cleanupHook);
    for (const listener of this.instanceListeners) {
      stateListeners.delete(listener);
    }
    this.instanceListeners.clear();
  }

  ensureAudioContextRunning(): Promise<boolean> {
    return ensureAudioContextRunning(this.contextFactory);
  }

  getAudioContext(): AudioContext | null {
    return getSessionAudioContext();
  }

  getContextState(): ExtendedAudioContextState | 'uninitialized' {
    const ctx = getSessionAudioContext();
    if (!ctx) {
      return 'uninitialized';
    }
    return ctx.state as ExtendedAudioContextState;
  }

  microphoneLevel(samples: Float32Array<ArrayBuffer>): number {
    if (!this.localNodes) return 0;
    this.localNodes.analyser.getFloatTimeDomainData(samples);
    let peak = 0;
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
    return Math.min(1, Math.sqrt(peak * 4));
  }

  hasLocalStream(): boolean {
    return this.localNodes !== null;
  }

  hasRemoteStream(): boolean {
    return this.remoteNodes !== null;
  }

  onContextStateChange(listener: AudioContextStateListener): () => void {
    stateListeners.add(listener);
    this.instanceListeners.add(listener);
    return () => {
      stateListeners.delete(listener);
      this.instanceListeners.delete(listener);
    };
  }

  /**
   * Zero-allocation 60fps read API for Canvas visualizers.
   * Updates `outLevels.localRms`, `outLevels.remoteRms`, and `outLevels.bands`
   * in-place with asymmetric EMA smoothing (attack 0.35, decay 0.12).
   */
  readSnapshot(outLevels: AudioAnalyserSnapshot): void {
    const ctx = getSessionAudioContext();
    const contextOpen =
      ctx !== null && (ctx.state as ExtendedAudioContextState) !== 'closed';

    const localBuf =
      contextOpen && this.localNodes ? this.localNodes.frequencyData : null;
    if (contextOpen && this.localNodes && localBuf) {
      this.localNodes.analyser.getByteFrequencyData(localBuf);
      const rawLocal = computeNormalizedRms(localBuf);
      this.smoothedLocalRms = smoothAsymmetricEma(this.smoothedLocalRms, rawLocal);
    } else {
      this.smoothedLocalRms = 0;
    }

    const remoteBuf =
      contextOpen && this.remoteNodes ? this.remoteNodes.frequencyData : null;
    if (contextOpen && this.remoteNodes && remoteBuf) {
      this.remoteNodes.analyser.getByteFrequencyData(remoteBuf);
      const rawRemote = computeNormalizedRms(remoteBuf);
      this.smoothedRemoteRms = smoothAsymmetricEma(
        this.smoothedRemoteRms,
        rawRemote,
      );
    } else {
      this.smoothedRemoteRms = 0;
    }

    outLevels.localRms = this.smoothedLocalRms;
    outLevels.remoteRms = this.smoothedRemoteRms;

    const bandCount = outLevels.bands.length;
    if (bandCount === 0) {
      return;
    }

    const binCount = this.smoothedBins.length;
    const localLen = localBuf ? localBuf.length : 0;
    const remoteLen = remoteBuf ? remoteBuf.length : 0;

    for (let i = 0; i < binCount; i++) {
      const localBin = localBuf && i < localLen ? localBuf[i] / 255 : 0;
      const remoteBin = remoteBuf && i < remoteLen ? remoteBuf[i] / 255 : 0;
      const rawBin = localBin > remoteBin ? localBin : remoteBin;
      this.smoothedBins[i] = smoothAsymmetricEma(this.smoothedBins[i], rawBin);
    }

    if (bandCount <= binCount) {
      for (let b = 0; b < bandCount; b++) {
        const start = Math.floor((b * binCount) / bandCount);
        const end = Math.max(
          start + 1,
          Math.floor(((b + 1) * binCount) / bandCount),
        );
        let sum = 0;
        for (let i = start; i < end; i++) {
          sum += this.smoothedBins[i];
        }
        outLevels.bands[b] = sum / (end - start);
      }
      return;
    }

    for (let b = 0; b < bandCount; b++) {
      const srcIdx = Math.min(binCount - 1, Math.floor((b * binCount) / bandCount));
      outLevels.bands[b] = this.smoothedBins[srcIdx];
    }
  }

  private createAnalyserNodes(stream: MediaStream): AttachedStreamNodes | null {
    const ctx = getOrCreateSharedAudioContext(this.contextFactory);
    if (!ctx) {
      return null;
    }

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = AUDIO_ANALYSER_FFT_SIZE;
    analyser.smoothingTimeConstant = AUDIO_ANALYSER_SMOOTHING_TIME_CONSTANT;

    // Connect source -> analyser only. Never connect to ctx.destination to
    // avoid acoustic feedback loops and preserve Chromium WebRTC AEC.
    source.connect(analyser);

    const binCount = analyser.frequencyBinCount || DEFAULT_FREQUENCY_BIN_COUNT;
    if (this.smoothedBins.length !== binCount) {
      this.smoothedBins = new Float32Array(binCount);
    }

    return {
      stream,
      source,
      analyser,
      frequencyData: new Uint8Array(new ArrayBuffer(binCount)),
    };
  }
}

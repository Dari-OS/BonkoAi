export type SyntheticAudioRole = 'user_mic' | 'ai_speech';

export interface CreateSyntheticAudioOptions {
  readonly role?: SyntheticAudioRole;
  readonly audioContext?: AudioContext;
  readonly baseFreqHz?: number;
  readonly secondaryFreqHz?: number;
  readonly envelopeFreqHz?: number;
}

export interface SyntheticAudioStreamHandle {
  readonly role: SyntheticAudioRole;
  readonly stream: MediaStream | null;
  readonly isFallback: boolean;
  isSpeaking(): boolean;
  isMuted(): boolean;
  startSpeakingEnvelope(): void;
  stopSpeakingEnvelope(): void;
  setMuted(muted: boolean): void;
  dispose(): void;
}

type AudioContextConstructor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextConstructor | null {
  if (typeof globalThis === 'undefined') {
    return null;
  }

  const candidate =
    (globalThis as { AudioContext?: AudioContextConstructor }).AudioContext ??
    (globalThis as { webkitAudioContext?: AudioContextConstructor }).webkitAudioContext;

  return typeof candidate === 'function' ? candidate : null;
}

function createEmptyMediaStream(): MediaStream | null {
  if (typeof MediaStream === 'function') {
    try {
      return new MediaStream();
    } catch {
      return null;
    }
  }
  return null;
}

function createNoiseBuffer(ctx: AudioContext, durationSec = 2): AudioBuffer {
  const frameCount = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, frameCount, ctx.sampleRate);
  const channel = buffer.getChannelData(0);

  // Subtle pink-leaning noise for consonant breath energy
  let prev = 0;
  for (let i = 0; i < frameCount; i += 1) {
    const white = Math.random() * 2 - 1;
    prev = (prev + 0.08 * white) / 1.08;
    channel[i] = prev * 2.5;
  }

  return buffer;
}

/**
 * Produces a browser-native MediaStream synthesized via Web Audio API formant
 * oscillators (135 Hz / 210 Hz), bandpass-filtered noise (900 Hz), and a
 * 4.5 Hz syllable-rate amplitude envelope. Falls back cleanly in jsdom or
 * environments without Web Audio API support.
 */
export function createSyntheticAudioStream(
  options: CreateSyntheticAudioOptions = {},
): SyntheticAudioStreamHandle {
  const role: SyntheticAudioRole = options.role ?? 'ai_speech';
  const defaultBaseFreq = role === 'user_mic' ? 135 : 142;
  const defaultSecondaryFreq = role === 'user_mic' ? 210 : 220;

  const baseFreqHz = options.baseFreqHz ?? defaultBaseFreq;
  const secondaryFreqHz = options.secondaryFreqHz ?? defaultSecondaryFreq;
  const envelopeFreqHz = options.envelopeFreqHz ?? 4.5;

  let speaking = false;
  let muted = false;
  let disposed = false;

  const createFallback = (): SyntheticAudioStreamHandle => {
    const fallbackStream = createEmptyMediaStream();

    return {
      role,
      stream: fallbackStream,
      isFallback: true,
      isSpeaking: () => speaking && !muted && !disposed,
      isMuted: () => muted,
      startSpeakingEnvelope: () => {
        if (!disposed) {
          speaking = true;
        }
      },
      stopSpeakingEnvelope: () => {
        speaking = false;
      },
      setMuted: (nextMuted: boolean) => {
        muted = nextMuted;
      },
      dispose: () => {
        if (disposed) {
          return;
        }
        disposed = true;
        speaking = false;
        if (fallbackStream) {
          for (const track of fallbackStream.getTracks()) {
            track.stop();
          }
        }
      },
    };
  };

  let ctx: AudioContext | null = options.audioContext ?? null;
  let ownsContext = false;

  if (!ctx) {
    const AudioCtxCtor = getAudioContextConstructor();
    if (!AudioCtxCtor) {
      return createFallback();
    }
    try {
      ctx = new AudioCtxCtor();
      ownsContext = true;
    } catch {
      return createFallback();
    }
  }

  if (typeof ctx.createMediaStreamDestination !== 'function') {
    if (ownsContext) {
      void ctx.close().catch(() => {});
    }
    return createFallback();
  }

  try {
    const destination = ctx.createMediaStreamDestination();

    const oscPrimary = ctx.createOscillator();
    oscPrimary.type = 'sawtooth';
    oscPrimary.frequency.value = baseFreqHz;
    oscPrimary.detune.value = -7;

    const oscSecondary = ctx.createOscillator();
    oscSecondary.type = 'triangle';
    oscSecondary.frequency.value = secondaryFreqHz;
    oscSecondary.detune.value = 9;

    const oscPrimaryGain = ctx.createGain();
    oscPrimaryGain.gain.value = 0.24;

    const oscSecondaryGain = ctx.createGain();
    oscSecondaryGain.gain.value = 0.18;

    const noiseSource = ctx.createBufferSource();
    noiseSource.buffer = createNoiseBuffer(ctx);
    noiseSource.loop = true;

    const noiseGain = ctx.createGain();
    noiseGain.gain.value = 0.08;

    const vocalBandpass = ctx.createBiquadFilter();
    vocalBandpass.type = 'bandpass';
    vocalBandpass.frequency.value = 900;
    vocalBandpass.Q.value = 1.4;

    const envelopeGain = ctx.createGain();
    envelopeGain.gain.value = 0;

    // 4.5 Hz LFO modulates envelopeGain.gain only while speaking is active;
    // both envelopeGain.gain and lfoDepthGain.gain drop to 0 on stop so
    // negative LFO half-cycles cannot leak audio during silence.
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = envelopeFreqHz;

    const lfoDepthGain = ctx.createGain();
    lfoDepthGain.gain.value = 0;

    const muteGain = ctx.createGain();
    muteGain.gain.value = 1;

    oscPrimary.connect(oscPrimaryGain);
    oscSecondary.connect(oscSecondaryGain);
    noiseSource.connect(noiseGain);

    oscPrimaryGain.connect(vocalBandpass);
    oscSecondaryGain.connect(vocalBandpass);
    noiseGain.connect(vocalBandpass);

    vocalBandpass.connect(envelopeGain);
    lfo.connect(lfoDepthGain);
    lfoDepthGain.connect(envelopeGain.gain);

    envelopeGain.connect(muteGain);
    muteGain.connect(destination);

    oscPrimary.start();
    oscSecondary.start();
    noiseSource.start();
    lfo.start();

    const activeCtx = ctx;

    const applyEnvelopeState = (): void => {
      if (disposed) {
        return;
      }
      const now = activeCtx.currentTime;
      envelopeGain.gain.cancelScheduledValues(now);
      lfoDepthGain.gain.cancelScheduledValues(now);

      if (speaking && !muted) {
        envelopeGain.gain.setTargetAtTime(0.3, now, 0.015);
        lfoDepthGain.gain.setTargetAtTime(0.22, now, 0.015);
      } else {
        envelopeGain.gain.setValueAtTime(0, now);
        lfoDepthGain.gain.setValueAtTime(0, now);
      }
    };

    const applyMuteState = (): void => {
      if (disposed) {
        return;
      }
      const now = activeCtx.currentTime;
      muteGain.gain.cancelScheduledValues(now);
      muteGain.gain.setValueAtTime(muted ? 0 : 1, now);
      for (const track of destination.stream.getAudioTracks()) {
        track.enabled = !muted;
      }
      applyEnvelopeState();
    };

    return {
      role,
      stream: destination.stream,
      isFallback: false,
      isSpeaking: () => speaking && !muted && !disposed,
      isMuted: () => muted,
      startSpeakingEnvelope: () => {
        if (disposed) {
          return;
        }
        speaking = true;
        if (activeCtx.state === 'suspended') {
          void activeCtx.resume().catch(() => {});
        }
        applyEnvelopeState();
      },
      stopSpeakingEnvelope: () => {
        if (disposed) {
          return;
        }
        speaking = false;
        applyEnvelopeState();
      },
      setMuted: (nextMuted: boolean) => {
        if (disposed) {
          return;
        }
        muted = nextMuted;
        applyMuteState();
      },
      dispose: () => {
        if (disposed) {
          return;
        }
        disposed = true;
        speaking = false;

        try {
          oscPrimary.stop();
        } catch {
          // Ignore already stopped oscillator
        }
        try {
          oscSecondary.stop();
        } catch {
          // Ignore already stopped oscillator
        }
        try {
          noiseSource.stop();
        } catch {
          // Ignore already stopped buffer source
        }
        try {
          lfo.stop();
        } catch {
          // Ignore already stopped LFO
        }

        oscPrimary.disconnect();
        oscSecondary.disconnect();
        oscPrimaryGain.disconnect();
        oscSecondaryGain.disconnect();
        noiseSource.disconnect();
        noiseGain.disconnect();
        vocalBandpass.disconnect();
        lfo.disconnect();
        lfoDepthGain.disconnect();
        envelopeGain.disconnect();
        muteGain.disconnect();
        destination.disconnect();

        for (const track of destination.stream.getTracks()) {
          track.stop();
        }

        if (ownsContext && activeCtx.state !== 'closed') {
          void activeCtx.close().catch(() => {});
        }
      },
    };
  } catch {
    if (ownsContext && ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
    return createFallback();
  }
}

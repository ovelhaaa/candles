/**
 * Deterministic Excitation Generator Library — Candles M1.3.1
 *
 * Generates reproducible stereo test stimuli completely independent of live audio input:
 *   - unitImpulse, scaledImpulse
 *   - sine, toneBurst
 *   - whiteNoise, noiseBurstSilence, pinkNoise
 *   - logSineSweep (explicitly tagged as experimental excitation; does not claim full deconvolution)
 *   - multitone
 *
 * M1.3.1 additions:
 *   - Explicit `getExcitationTimingInfo()` exposing `activeSamples`, `activeDurationSec`,
 *     `isProlonged`, and `isContinuous` so adaptive capture (M1.3.1-E) and Schroeder decay
 *     origin/interpretation (M1.3.1-F) never stop during excitation or mislabel continuous
 *     stimuli as impulse RT60.
 */

import { AnalysisChannelMode, ExcitationConfig } from '../types';

export interface ExcitationTimingInfo {
  activeSamples: number;
  activeDurationSec: number;
  isProlonged: boolean;
  isContinuous: boolean;
}

export interface GeneratedExcitation {
  inL: Float32Array;
  inR: Float32Array;
  sampleRate: number;
  totalSamples: number;
  activeSamples: number;
  activeDurationSec: number;
  isProlonged: boolean;
  isContinuous: boolean;
  peakAmplitude: number;
  energyL: number;
  energyR: number;
  notes: string[];
}

/** Deterministic Mulberry32 PRNG */
export function createSeededPrng(seed: number): () => number {
  let a = (seed >>> 0) || 1337;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Computes the exact active sample span of an excitation within `totalSamples`.
 */
export function getExcitationTimingInfo(
  config: ExcitationConfig,
  sampleRate: number,
  totalSamples: number,
): ExcitationTimingInfo {
  let activeSamples = totalSamples;
  let isProlonged = true;
  let isContinuous = false;

  switch (config.kind) {
    case 'unitImpulse':
    case 'scaledImpulse': {
      activeSamples = Math.min(1, totalSamples);
      isProlonged = false;
      isContinuous = false;
      break;
    }
    case 'sine': {
      if (config.activeDurationSec !== undefined) {
        activeSamples = Math.min(totalSamples, Math.max(1, Math.round(config.activeDurationSec * sampleRate)));
        isContinuous = activeSamples >= totalSamples;
      } else {
        activeSamples = totalSamples;
        isContinuous = true;
      }
      isProlonged = activeSamples > 1;
      break;
    }
    case 'toneBurst': {
      const activeSec = config.activeDurationSec ?? 0.25;
      activeSamples = Math.min(totalSamples, Math.max(1, Math.round(activeSec * sampleRate)));
      isProlonged = true;
      isContinuous = activeSamples >= totalSamples;
      break;
    }
    case 'whiteNoise': {
      if (config.activeDurationSec !== undefined) {
        activeSamples = Math.min(totalSamples, Math.max(1, Math.round(config.activeDurationSec * sampleRate)));
        isContinuous = activeSamples >= totalSamples;
      } else {
        activeSamples = totalSamples;
        isContinuous = true;
      }
      isProlonged = true;
      break;
    }
    case 'noiseBurstSilence': {
      const activeSec = config.activeDurationSec ?? 0.5;
      activeSamples = Math.min(totalSamples, Math.max(1, Math.round(activeSec * sampleRate)));
      isProlonged = true;
      isContinuous = activeSamples >= totalSamples;
      break;
    }
    case 'pinkNoise': {
      if (config.activeDurationSec !== undefined) {
        activeSamples = Math.min(totalSamples, Math.max(1, Math.round(config.activeDurationSec * sampleRate)));
        isContinuous = activeSamples >= totalSamples;
      } else {
        activeSamples = totalSamples;
        isContinuous = true;
      }
      isProlonged = true;
      break;
    }
    case 'logSineSweep': {
      const activeSec = config.activeDurationSec ?? Math.min(2.0, (totalSamples / sampleRate) * 0.5);
      activeSamples = Math.min(totalSamples, Math.max(16, Math.round(activeSec * sampleRate)));
      isProlonged = true;
      isContinuous = activeSamples >= totalSamples;
      break;
    }
    case 'multitone': {
      const activeSec = config.activeDurationSec ?? Math.min(1.0, totalSamples / sampleRate);
      activeSamples = Math.min(totalSamples, Math.max(1, Math.round(activeSec * sampleRate)));
      isProlonged = true;
      isContinuous = activeSamples >= totalSamples;
      break;
    }
  }

  return {
    activeSamples,
    activeDurationSec: activeSamples / sampleRate,
    isProlonged,
    isContinuous,
  };
}

function applyFadeEnvelope(
  buf: Float32Array,
  activeSamples: number,
  sampleRate: number,
  fadeInMs = 0,
  fadeOutMs = 0,
): void {
  const n = Math.min(activeSamples, buf.length);
  const fadeInSamples = Math.min(n, Math.max(0, Math.round((fadeInMs / 1000) * sampleRate)));
  const fadeOutSamples = Math.min(n, Math.max(0, Math.round((fadeOutMs / 1000) * sampleRate)));

  for (let i = 0; i < fadeInSamples; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / fadeInSamples));
    buf[i] *= w;
  }
  for (let i = 0; i < fadeOutSamples; i++) {
    const idx = n - 1 - i;
    if (idx >= 0) {
      const w = 0.5 * (1 - Math.cos((Math.PI * i) / fadeOutSamples));
      buf[idx] *= w;
    }
  }
}

/**
 * Generates a mono excitation signal of `totalSamples` samples.
 */
export function generateMonoExcitation(
  config: ExcitationConfig,
  sampleRate: number,
  totalSamples: number,
): { signal: Float32Array; notes: string[]; timing: ExcitationTimingInfo } {
  const out = new Float32Array(totalSamples);
  const notes: string[] = [];
  const amp = Number.isFinite(config.amplitude) ? config.amplitude : 1.0;
  const seed = config.seed ?? 1337;
  const timing = getExcitationTimingInfo(config, sampleRate, totalSamples);
  const active = timing.activeSamples;

  switch (config.kind) {
    case 'unitImpulse': {
      if (totalSamples > 0) out[0] = 1.0;
      notes.push('Unit Kronecker impulse delta[0] = 1.0.');
      break;
    }
    case 'scaledImpulse': {
      if (totalSamples > 0) out[0] = amp;
      notes.push(`Scaled Kronecker impulse delta[0] = ${amp}.`);
      break;
    }
    case 'sine': {
      const freq = Math.max(1, Math.min(sampleRate * 0.45, config.frequencyHz ?? 1000));
      const omega = (2 * Math.PI * freq) / sampleRate;
      for (let i = 0; i < active; i++) {
        out[i] = amp * Math.sin(omega * i);
      }
      if (config.fadeInMs || config.fadeOutMs) {
        applyFadeEnvelope(out, active, sampleRate, config.fadeInMs, config.fadeOutMs);
      }
      notes.push(`Deterministic sinusoid at ${freq} Hz (amp=${amp}, active=${timing.activeDurationSec.toFixed(2)}s).`);
      break;
    }
    case 'toneBurst': {
      const freq = Math.max(1, Math.min(sampleRate * 0.45, config.frequencyHz ?? 1000));
      const omega = (2 * Math.PI * freq) / sampleRate;
      for (let i = 0; i < active; i++) {
        out[i] = amp * Math.sin(omega * i);
      }
      applyFadeEnvelope(out, active, sampleRate, config.fadeInMs ?? 5, config.fadeOutMs ?? 5);
      notes.push(`Tone burst at ${freq} Hz for ${timing.activeDurationSec.toFixed(2)}s followed by silence.`);
      break;
    }
    case 'whiteNoise': {
      const rng = createSeededPrng(seed);
      for (let i = 0; i < active; i++) {
        out[i] = (rng() * 2 - 1) * amp;
      }
      if (config.fadeInMs || config.fadeOutMs) {
        applyFadeEnvelope(out, active, sampleRate, config.fadeInMs, config.fadeOutMs);
      }
      notes.push(`Deterministic uniform white noise (seed=${seed}, amp=${amp}).`);
      break;
    }
    case 'noiseBurstSilence': {
      const rng = createSeededPrng(seed);
      for (let i = 0; i < active; i++) {
        out[i] = (rng() * 2 - 1) * amp;
      }
      applyFadeEnvelope(out, active, sampleRate, config.fadeInMs ?? 5, config.fadeOutMs ?? 10);
      notes.push(
        `Interrupted white-noise burst (${timing.activeDurationSec.toFixed(2)}s, seed=${seed}, amp=${amp}) followed by silence.`,
      );
      break;
    }
    case 'pinkNoise': {
      // Paul Kellet's refined 7-stage Voss-McCartney IIR pinking filter
      const rng = createSeededPrng(seed);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      let maxAbs = 1e-12;
      for (let i = 0; i < active; i++) {
        const white = rng() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
        b6 = white * 0.115926;
        out[i] = pink;
        const a = Math.abs(pink);
        if (a > maxAbs) maxAbs = a;
      }
      const scale = amp / maxAbs;
      for (let i = 0; i < active; i++) out[i] *= scale;
      applyFadeEnvelope(out, active, sampleRate, config.fadeInMs ?? 5, config.fadeOutMs ?? 10);
      notes.push(`Deterministic pink noise (Kellet filter, seed=${seed}, peak=${amp}).`);
      break;
    }
    case 'logSineSweep': {
      const f1 = Math.max(10, config.startFreqHz ?? 20);
      const f2 = Math.min(sampleRate * 0.45, Math.max(f1 * 1.5, config.endFreqHz ?? 20000));
      const T = active / sampleRate;
      const lnRatio = Math.log(f2 / f1);
      const k = (2 * Math.PI * f1 * T) / lnRatio;
      for (let i = 0; i < active; i++) {
        const t = i / sampleRate;
        const phase = k * (Math.exp((t / T) * lnRatio) - 1);
        out[i] = amp * Math.sin(phase);
      }
      applyFadeEnvelope(out, active, sampleRate, config.fadeInMs ?? 5, config.fadeOutMs ?? 10);
      notes.push(
        `Experimental logarithmic sine sweep (${f1} Hz -> ${f2} Hz over ${T.toFixed(2)}s). Note: provided as an excitation probe only; full Farina inverse-filter deconvolution is not claimed.`,
      );
      break;
    }
    case 'multitone': {
      const freqs =
        config.frequenciesHz && config.frequenciesHz.length > 0
          ? config.frequenciesHz
          : [125, 250, 500, 1000, 2000, 4000, 8000];
      const scale = amp / Math.max(1, freqs.length);
      for (let fIdx = 0; fIdx < freqs.length; fIdx++) {
        const f = freqs[fIdx];
        if (f <= 0 || f >= sampleRate * 0.48) continue;
        const omega = (2 * Math.PI * f) / sampleRate;
        const phi = (Math.PI * fIdx * (fIdx + 1)) / freqs.length;
        for (let i = 0; i < active; i++) {
          out[i] += scale * Math.sin(omega * i + phi);
        }
      }
      applyFadeEnvelope(out, active, sampleRate, config.fadeInMs ?? 5, config.fadeOutMs ?? 10);
      notes.push(`Phase-staggered multitone (${freqs.join(', ')} Hz, amp=${amp}).`);
      break;
    }
  }

  return { signal: out, notes, timing };
}

export function generateStereoExcitation(
  config: ExcitationConfig,
  channelMode: Exclude<AnalysisChannelMode, 'stereo-matrix'>,
  sampleRate: number,
  totalSamples: number,
): GeneratedExcitation {
  const { signal, notes, timing } = generateMonoExcitation(config, sampleRate, totalSamples);
  const inL = new Float32Array(totalSamples);
  const inR = new Float32Array(totalSamples);

  if (channelMode === 'left') {
    inL.set(signal);
  } else if (channelMode === 'right') {
    inR.set(signal);
  } else {
    inL.set(signal);
    inR.set(signal);
  }

  let peakAmplitude = 0;
  let energyL = 0;
  let energyR = 0;
  for (let i = 0; i < totalSamples; i++) {
    const aL = Math.abs(inL[i]);
    const aR = Math.abs(inR[i]);
    if (aL > peakAmplitude) peakAmplitude = aL;
    if (aR > peakAmplitude) peakAmplitude = aR;
    energyL += inL[i] * inL[i];
    energyR += inR[i] * inR[i];
  }

  return {
    inL,
    inR,
    sampleRate,
    totalSamples,
    activeSamples: timing.activeSamples,
    activeDurationSec: timing.activeDurationSec,
    isProlonged: timing.isProlonged,
    isContinuous: timing.isContinuous,
    peakAmplitude,
    energyL,
    energyR,
    notes,
  };
}

/**
 * Shared DSP Numerical & Parameter Policy Constants — Candles M2.2
 *
 * Pure TypeScript, zero DOM/WebAudio/React dependencies, C++-translatable.
 * Kept in strict mathematical parity with `src/dsp/runtime/reverbKernel.js`
 * and `src/dsp/params/parameterPolicy.ts`.
 */

import { DspNodeType } from '../contract/types';

export const DSP_PRECISION_POLICY = 'float64_intermediates_float32_buffers' as const;
export type DspPrecisionPolicy = typeof DSP_PRECISION_POLICY;

export const DSP_POLICY = {
  interpolatorGuardSamples: 8,
  overflowLimit: 1e6,
  nyquistRatio: 0.485,
  maxCutoffHz: 20000,
  minCutoffHz: 10,
  delayFeedback: [-0.9995, 0.9995] as const,
  combFeedback: [-0.9995, 0.9995] as const,
  combDamping: [0, 0.999] as const,
  allpassGain: [-0.995, 0.995] as const,
  biquadQ: [0.05, 30] as const,
  biquadGainDb: [-36, 36] as const,
  fdnDecay: [-1.5, 1.5] as const,
  pitchSemitones: [-36, 36] as const,
  pitchWindowMs: [2, 200] as const,
  pitchMix: [0, 1] as const,
  clampDrive: [0, 50] as const,
  clampThreshold: [1e-4, 10.0] as const,
  chorusRate: [0, 40] as const,
  chorusDepthMs: [0, 19.5] as const,
  phaserFeedback: [-0.98, 0.98] as const,
  mixerGain: [-4, 4] as const,
  audioOutGain: [0, 4] as const,
  diffusionGain: [-0.9899, 0.9899] as const,
  modAllpassRateHz: [0, 20] as const,
  modAllpassDepthMs: [0, 8] as const,
  stereoFdnFeedbackGain: [-1.05, 1.05] as const,
  stereoFdnDamping: [0, 0.98] as const,
  stereoFdnMix: [0, 2] as const,
  stereoFdnRt60Sec: [0.05, 60.0] as const,
  stereoFdnHfDecayRatio: [0.05, 2.0] as const,
  stereoFdnLfDecayRatio: [0.1, 2.5] as const,
  stereoFdnLfCrossoverHz: [40, 2000] as const,
  stereoFdnHfCrossoverHz: [500, 16000] as const,
  stereoFdnSizeScale: [0.25, 4.0] as const,
  smoothingConvergenceEps: 1e-7,
  maxFaultLogEntries: 256,
  maxBufferLimitEvents: 64,
} as const;

export const SMOOTHING_MS_BY_NODE_TYPE: Partial<Record<DspNodeType, Readonly<Record<string, number>>>> = {
  delay: { delayMs: 12, feedback: 8 },
  modDelay: { delayMs: 12, feedback: 8 },
  allpass: { delayMs: 10, gain: 8 },
  comb: { delayMs: 10, feedback: 8, damping: 8 },
  lpf: { cutoff: 10 },
  hpf: { cutoff: 10 },
  damping: { cutoff: 10 },
  biquad: { freq: 10, q: 10, gain: 10 },
  fdn4: { decay: 8 },
  fdn8: { decay: 8 },
  pitchShift: { semitones: 10, mix: 6 },
  lfo: { depth: 8 },
  clamp: { threshold: 6, drive: 6 },
  mixer: { gain1: 6, gain2: 6, gain3: 6, gain4: 6, masterGain: 6 },
  audioOut: { gain: 6 },
  chorus: { depth: 8, mix: 6 },
  phaser: { depth: 8, feedback: 8, mix: 6 },
  tremolo: { depth: 6 },
  stereoWidth: { width: 6 },
  panner: { pan: 6 },
  diffuserBank: { gain: 8 },
  nestedAllpass: { outerGain: 8, midGain: 8, innerGain: 8 },
  modAllpass: { delayMs: 10, gain: 8, modDepthMs: 8 },
  stereoRotate: { angleDeg: 6 },
  stereoFdn: {
    feedbackGain: 8,
    damping: 8,
    dryMix: 6,
    wetMix: 6,
    rt60Sec: 12,
    hfDecayRatio: 12,
    lfDecayRatio: 12,
    lfCrossoverHz: 12,
    hfCrossoverHz: 12,
    modDepthMs: 10,
    modRateHz: 8,
  },
};

export function clampVal(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

export function computeSmoothingCoeff(ms: number, sampleRate: number): number {
  if (ms <= 0 || sampleRate <= 0) return 1.0;
  const tauSamples = ms * 0.001 * sampleRate;
  return 1.0 - Math.exp(-1.0 / (tauSamples < 1 ? 1 : tauSamples));
}

export function computeNyquistSafeCutoff(sampleRate: number): number {
  return Math.max(100, Math.min(DSP_POLICY.maxCutoffHz, sampleRate * DSP_POLICY.nyquistRatio));
}

export function getSmoothingTimeMs(nodeType: DspNodeType, paramKey: string): number {
  const map = SMOOTHING_MS_BY_NODE_TYPE[nodeType];
  if (!map) return 0;
  return map[paramKey] ?? 0;
}

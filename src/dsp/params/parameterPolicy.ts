/**
 * Centralized DSP Parameter Validation & Smoothing Policy — M1.2.5 / M1.2.10
 *
 * Enforces explicit mathematical bounds AFTER CV modulation (`baseValue + modulationValue`),
 * separates mandatory safety limits from recommended creative ranges, and defines
 * smoothing behavior that distinguishes UI edits from audio-rate CV signals.
 */

import { DspNodeType } from '../contract/types';

export type SmoothingMode = 'none' | 'exponential' | 'linear' | 'delay-glide';
export type OutOfRangePolicy = 'clamp' | 'clamp-with-diagnostic';
export type NonFinitePolicy = 'fallback-default';

export interface ParameterPolicyRule {
  paramName: string;
  unit: string;
  defaultValue: number;
  nominalMin: number;
  nominalMax: number;
  /** Mandatory mathematical safety lower bound (enforced post-CV) */
  safeMin: number | ((sampleRate: number) => number);
  /** Mandatory mathematical safety upper bound (enforced post-CV) */
  safeMax: number | ((sampleRate: number) => number);
  /** Policy applied to UI/parametric updates (`UPDATE_PARAMS`); audio-rate CV is never smoothed */
  uiSmoothing: SmoothingMode;
  /** Smoothing time constant in milliseconds (when uiSmoothing !== 'none') */
  smoothingMs: number;
  outOfRangePolicy: OutOfRangePolicy;
  nonFinitePolicy: NonFinitePolicy;
  /** True if exceeding nominal bounds (while inside safe bounds) can amplify loop energy */
  experimentalAmplifyingAllowed?: boolean;
}

export interface EvaluatedParameter {
  baseValue: number;
  modulationValue: number;
  effectiveValue: number;
  validatedValue: number;
  clamped: boolean;
  wasNonFinite: boolean;
  experimentalRange: boolean;
}

const NYQUIST_CAP = (sr: number) => Math.max(100, Math.min(20000, sr * 0.485));

export function getNyquistSafeCeiling(sampleRate: number): number {
  return NYQUIST_CAP(sampleRate);
}

export const PARAMETER_POLICIES: Record<string, Record<string, ParameterPolicyRule>> = {
  delay: {
    delayMs: {
      paramName: 'delayMs',
      unit: 'ms',
      defaultValue: 50,
      nominalMin: 0.1,
      nominalMax: 2000,
      safeMin: (sr) => (1 / sr) * 1000,
      safeMax: 2000,
      uiSmoothing: 'delay-glide',
      smoothingMs: 12,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
    feedback: {
      paramName: 'feedback',
      unit: 'linear',
      defaultValue: 0,
      nominalMin: -0.99,
      nominalMax: 0.99,
      safeMin: -0.9995,
      safeMax: 0.9995,
      uiSmoothing: 'exponential',
      smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic',
      nonFinitePolicy: 'fallback-default',
      experimentalAmplifyingAllowed: false,
    },
  },
  modDelay: {
    delayMs: {
      paramName: 'delayMs',
      unit: 'ms',
      defaultValue: 20,
      nominalMin: 0.1,
      nominalMax: 2000,
      safeMin: (sr) => (1 / sr) * 1000,
      safeMax: 2000,
      uiSmoothing: 'delay-glide',
      smoothingMs: 12,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
    feedback: {
      paramName: 'feedback',
      unit: 'linear',
      defaultValue: 0.5,
      nominalMin: -0.99,
      nominalMax: 0.99,
      safeMin: -0.9995,
      safeMax: 0.9995,
      uiSmoothing: 'exponential',
      smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic',
      nonFinitePolicy: 'fallback-default',
    },
  },
  allpass: {
    delayMs: {
      paramName: 'delayMs',
      unit: 'ms',
      defaultValue: 5,
      nominalMin: 0.1,
      nominalMax: 100,
      safeMin: (sr) => (1 / sr) * 1000,
      safeMax: 100,
      uiSmoothing: 'delay-glide',
      smoothingMs: 10,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
    gain: {
      paramName: 'gain',
      unit: 'linear',
      defaultValue: 0.7,
      nominalMin: -0.99,
      nominalMax: 0.99,
      safeMin: -0.995,
      safeMax: 0.995,
      uiSmoothing: 'exponential',
      smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic',
      nonFinitePolicy: 'fallback-default',
    },
  },
  comb: {
    delayMs: {
      paramName: 'delayMs',
      unit: 'ms',
      defaultValue: 30,
      nominalMin: 0.1,
      nominalMax: 200,
      safeMin: (sr) => (1 / sr) * 1000,
      safeMax: 200,
      uiSmoothing: 'delay-glide',
      smoothingMs: 10,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
    feedback: {
      paramName: 'feedback',
      unit: 'linear',
      defaultValue: 0.8,
      nominalMin: -0.99,
      nominalMax: 0.99,
      safeMin: -0.9995,
      safeMax: 0.9995,
      uiSmoothing: 'exponential',
      smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic',
      nonFinitePolicy: 'fallback-default',
    },
    damping: {
      paramName: 'damping',
      unit: 'normalized',
      defaultValue: 0.2,
      nominalMin: 0,
      nominalMax: 1,
      safeMin: 0,
      safeMax: 0.999,
      uiSmoothing: 'exponential',
      smoothingMs: 8,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
  },
  lpf: {
    cutoff: {
      paramName: 'cutoff',
      unit: 'Hz',
      defaultValue: 5000,
      nominalMin: 20,
      nominalMax: 20000,
      safeMin: 10,
      safeMax: NYQUIST_CAP,
      uiSmoothing: 'exponential',
      smoothingMs: 10,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
  },
  hpf: {
    cutoff: {
      paramName: 'cutoff',
      unit: 'Hz',
      defaultValue: 100,
      nominalMin: 20,
      nominalMax: 20000,
      safeMin: 10,
      safeMax: NYQUIST_CAP,
      uiSmoothing: 'exponential',
      smoothingMs: 10,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
  },
  damping: {
    cutoff: {
      paramName: 'cutoff',
      unit: 'Hz',
      defaultValue: 5000,
      nominalMin: 20,
      nominalMax: 20000,
      safeMin: 10,
      safeMax: NYQUIST_CAP,
      uiSmoothing: 'exponential',
      smoothingMs: 10,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
  },
  biquad: {
    freq: {
      paramName: 'freq',
      unit: 'Hz',
      defaultValue: 1000,
      nominalMin: 20,
      nominalMax: 20000,
      safeMin: 10,
      safeMax: NYQUIST_CAP,
      uiSmoothing: 'exponential',
      smoothingMs: 10,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
    q: {
      paramName: 'q',
      unit: 'Q',
      defaultValue: 0.707,
      nominalMin: 0.1,
      nominalMax: 10,
      safeMin: 0.05,
      safeMax: 30,
      uiSmoothing: 'exponential',
      smoothingMs: 10,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
    gain: {
      paramName: 'gain',
      unit: 'dB',
      defaultValue: 0,
      nominalMin: -24,
      nominalMax: 24,
      safeMin: -36,
      safeMax: 36,
      uiSmoothing: 'exponential',
      smoothingMs: 10,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
  },
  fdn4: {
    decay: {
      paramName: 'decay',
      unit: 'linear',
      defaultValue: 0.8,
      nominalMin: 0,
      nominalMax: 1.0,
      safeMin: -1.5,
      safeMax: 1.5,
      uiSmoothing: 'exponential',
      smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic',
      nonFinitePolicy: 'fallback-default',
      experimentalAmplifyingAllowed: true,
    },
  },
  fdn8: {
    decay: {
      paramName: 'decay',
      unit: 'linear',
      defaultValue: 0.8,
      nominalMin: 0,
      nominalMax: 1.0,
      safeMin: -1.5,
      safeMax: 1.5,
      uiSmoothing: 'exponential',
      smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic',
      nonFinitePolicy: 'fallback-default',
      experimentalAmplifyingAllowed: true,
    },
  },
  pitchShift: {
    semitones: {
      paramName: 'semitones',
      unit: 'semitones',
      defaultValue: 12,
      nominalMin: -24,
      nominalMax: 24,
      safeMin: -36,
      safeMax: 36,
      uiSmoothing: 'exponential',
      smoothingMs: 10,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
    windowMs: {
      paramName: 'windowMs',
      unit: 'ms',
      defaultValue: 50,
      nominalMin: 10,
      nominalMax: 200,
      safeMin: 2,
      safeMax: 200,
      uiSmoothing: 'none',
      smoothingMs: 0,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
    mix: {
      paramName: 'mix',
      unit: 'normalized',
      defaultValue: 1.0,
      nominalMin: 0,
      nominalMax: 1,
      safeMin: 0,
      safeMax: 1,
      uiSmoothing: 'exponential',
      smoothingMs: 6,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
  },
  lfo: {
    rate: {
      paramName: 'rate',
      unit: 'Hz',
      defaultValue: 1.0,
      nominalMin: 0,
      nominalMax: 20,
      safeMin: 0,
      safeMax: (sr) => sr * 0.25,
      uiSmoothing: 'none',
      smoothingMs: 0,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
    depth: {
      paramName: 'depth',
      unit: 'scalar',
      defaultValue: 1.0,
      nominalMin: 0,
      nominalMax: 100,
      safeMin: -200,
      safeMax: 200,
      uiSmoothing: 'exponential',
      smoothingMs: 8,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
  },
  clamp: {
    threshold: {
      paramName: 'threshold',
      unit: 'linear',
      defaultValue: 1.0,
      nominalMin: 0.01,
      nominalMax: 2.0,
      safeMin: 1e-4,
      safeMax: 10.0,
      uiSmoothing: 'exponential',
      smoothingMs: 6,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
    drive: {
      paramName: 'drive',
      unit: 'linear',
      defaultValue: 1.0,
      nominalMin: 0.0,
      nominalMax: 10.0,
      safeMin: 0.0,
      safeMax: 50.0,
      uiSmoothing: 'exponential',
      smoothingMs: 6,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
  },
  envelope: {
    attack: {
      paramName: 'attack',
      unit: 'ms',
      defaultValue: 10,
      nominalMin: 1,
      nominalMax: 500,
      safeMin: 0.1,
      safeMax: 5000,
      uiSmoothing: 'none',
      smoothingMs: 0,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
    release: {
      paramName: 'release',
      unit: 'ms',
      defaultValue: 100,
      nominalMin: 1,
      nominalMax: 2000,
      safeMin: 0.1,
      safeMax: 10000,
      uiSmoothing: 'none',
      smoothingMs: 0,
      outOfRangePolicy: 'clamp',
      nonFinitePolicy: 'fallback-default',
    },
  },
  mixer: {
    gain1: {
      paramName: 'gain1', unit: 'linear', defaultValue: 1, nominalMin: 0, nominalMax: 2,
      safeMin: -4, safeMax: 4, uiSmoothing: 'exponential', smoothingMs: 6,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default', experimentalAmplifyingAllowed: true,
    },
    gain2: {
      paramName: 'gain2', unit: 'linear', defaultValue: 1, nominalMin: 0, nominalMax: 2,
      safeMin: -4, safeMax: 4, uiSmoothing: 'exponential', smoothingMs: 6,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default', experimentalAmplifyingAllowed: true,
    },
    gain3: {
      paramName: 'gain3', unit: 'linear', defaultValue: 1, nominalMin: 0, nominalMax: 2,
      safeMin: -4, safeMax: 4, uiSmoothing: 'exponential', smoothingMs: 6,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default', experimentalAmplifyingAllowed: true,
    },
    gain4: {
      paramName: 'gain4', unit: 'linear', defaultValue: 1, nominalMin: 0, nominalMax: 2,
      safeMin: -4, safeMax: 4, uiSmoothing: 'exponential', smoothingMs: 6,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default', experimentalAmplifyingAllowed: true,
    },
    masterGain: {
      paramName: 'masterGain', unit: 'linear', defaultValue: 1, nominalMin: 0, nominalMax: 2,
      safeMin: -4, safeMax: 4, uiSmoothing: 'exponential', smoothingMs: 6,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default', experimentalAmplifyingAllowed: true,
    },
  },
  audioOut: {
    gain: {
      paramName: 'gain', unit: 'linear', defaultValue: 1, nominalMin: 0, nominalMax: 2,
      safeMin: 0, safeMax: 4, uiSmoothing: 'exponential', smoothingMs: 6,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
  },
  chorus: {
    rate: {
      paramName: 'rate', unit: 'Hz', defaultValue: 1.5, nominalMin: 0.1, nominalMax: 10,
      safeMin: 0, safeMax: 40, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    depth: {
      paramName: 'depth', unit: 'ms', defaultValue: 3.0, nominalMin: 0, nominalMax: 20,
      safeMin: 0, safeMax: 19.5, uiSmoothing: 'exponential', smoothingMs: 8,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    mix: {
      paramName: 'mix', unit: 'normalized', defaultValue: 0.5, nominalMin: 0, nominalMax: 1,
      safeMin: 0, safeMax: 1, uiSmoothing: 'exponential', smoothingMs: 6,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
  },
  phaser: {
    rate: {
      paramName: 'rate', unit: 'Hz', defaultValue: 0.5, nominalMin: 0.01, nominalMax: 10,
      safeMin: 0, safeMax: 40, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    depth: {
      paramName: 'depth', unit: 'normalized', defaultValue: 0.8, nominalMin: 0, nominalMax: 1,
      safeMin: 0, safeMax: 1, uiSmoothing: 'exponential', smoothingMs: 8,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    feedback: {
      paramName: 'feedback', unit: 'linear', defaultValue: 0.4, nominalMin: -0.9, nominalMax: 0.9,
      safeMin: -0.98, safeMax: 0.98, uiSmoothing: 'exponential', smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic', nonFinitePolicy: 'fallback-default',
    },
    mix: {
      paramName: 'mix', unit: 'normalized', defaultValue: 0.5, nominalMin: 0, nominalMax: 1,
      safeMin: 0, safeMax: 1, uiSmoothing: 'exponential', smoothingMs: 6,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
  },
  tremolo: {
    rate: {
      paramName: 'rate', unit: 'Hz', defaultValue: 4.0, nominalMin: 0.1, nominalMax: 20,
      safeMin: 0, safeMax: 100, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    depth: {
      paramName: 'depth', unit: 'normalized', defaultValue: 0.8, nominalMin: 0, nominalMax: 1,
      safeMin: 0, safeMax: 1, uiSmoothing: 'exponential', smoothingMs: 6,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
  },
  diffuserBank: {
    gain: {
      paramName: 'gain', unit: 'linear', defaultValue: 0.65, nominalMin: -0.95, nominalMax: 0.95,
      safeMin: -0.9899, safeMax: 0.9899, uiSmoothing: 'exponential', smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic', nonFinitePolicy: 'fallback-default',
    },
    stages: {
      paramName: 'stages', unit: 'count', defaultValue: 4, nominalMin: 2, nominalMax: 8,
      safeMin: 2, safeMax: 8, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    minDelayMs: {
      paramName: 'minDelayMs', unit: 'ms', defaultValue: 3.2, nominalMin: 0.5, nominalMax: 50,
      safeMin: (sr) => (1 / sr) * 1000, safeMax: 50, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    maxDelayMs: {
      paramName: 'maxDelayMs', unit: 'ms', defaultValue: 18.5, nominalMin: 1.0, nominalMax: 100,
      safeMin: (sr) => (2 / sr) * 1000, safeMax: 100, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
  },
  nestedAllpass: {
    outerGain: {
      paramName: 'outerGain', unit: 'linear', defaultValue: 0.62, nominalMin: -0.95, nominalMax: 0.95,
      safeMin: -0.9899, safeMax: 0.9899, uiSmoothing: 'exponential', smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic', nonFinitePolicy: 'fallback-default',
    },
    midGain: {
      paramName: 'midGain', unit: 'linear', defaultValue: 0.55, nominalMin: -0.95, nominalMax: 0.95,
      safeMin: -0.9899, safeMax: 0.9899, uiSmoothing: 'exponential', smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic', nonFinitePolicy: 'fallback-default',
    },
    innerGain: {
      paramName: 'innerGain', unit: 'linear', defaultValue: 0.68, nominalMin: -0.95, nominalMax: 0.95,
      safeMin: -0.9899, safeMax: 0.9899, uiSmoothing: 'exponential', smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic', nonFinitePolicy: 'fallback-default',
    },
  },
  modAllpass: {
    delayMs: {
      paramName: 'delayMs', unit: 'ms', defaultValue: 11.7, nominalMin: 1.0, nominalMax: 100,
      safeMin: (sr) => (2 / sr) * 1000, safeMax: 100, uiSmoothing: 'delay-glide', smoothingMs: 10,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    gain: {
      paramName: 'gain', unit: 'linear', defaultValue: 0.65, nominalMin: -0.95, nominalMax: 0.95,
      safeMin: -0.9899, safeMax: 0.9899, uiSmoothing: 'exponential', smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic', nonFinitePolicy: 'fallback-default',
    },
    modRateHz: {
      paramName: 'modRateHz', unit: 'Hz', defaultValue: 0.55, nominalMin: 0, nominalMax: 10,
      safeMin: 0, safeMax: 20, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    modDepthMs: {
      paramName: 'modDepthMs', unit: 'ms', defaultValue: 0.65, nominalMin: 0, nominalMax: 8,
      safeMin: 0, safeMax: 8, uiSmoothing: 'exponential', smoothingMs: 8,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    stereoPhaseDeg: {
      paramName: 'stereoPhaseDeg', unit: 'deg', defaultValue: 90, nominalMin: 0, nominalMax: 360,
      safeMin: -360, safeMax: 360, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
  },
  stereoRotate: {
    angleDeg: {
      paramName: 'angleDeg', unit: 'deg', defaultValue: 35, nominalMin: -180, nominalMax: 180,
      safeMin: -360, safeMax: 360, uiSmoothing: 'exponential', smoothingMs: 6,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
  },
  stereoFdn: {
    feedbackGain: {
      paramName: 'feedbackGain', unit: 'linear', defaultValue: 0.84, nominalMin: -0.999, nominalMax: 0.999,
      safeMin: -1.05, safeMax: 1.05, uiSmoothing: 'exponential', smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic', nonFinitePolicy: 'fallback-default',
    },
    damping: {
      paramName: 'damping', unit: 'coeff', defaultValue: 0.18, nominalMin: 0, nominalMax: 0.95,
      safeMin: 0, safeMax: 0.98, uiSmoothing: 'exponential', smoothingMs: 8,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    dryMix: {
      paramName: 'dryMix', unit: 'linear', defaultValue: 0, nominalMin: 0, nominalMax: 1,
      safeMin: 0, safeMax: 2, uiSmoothing: 'exponential', smoothingMs: 6,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    wetMix: {
      paramName: 'wetMix', unit: 'linear', defaultValue: 1, nominalMin: 0, nominalMax: 1.5,
      safeMin: 0, safeMax: 2, uiSmoothing: 'exponential', smoothingMs: 6,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    freeze: {
      paramName: 'freeze', unit: 'flag', defaultValue: 0, nominalMin: 0, nominalMax: 1,
      safeMin: 0, safeMax: 1, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    absorptionMode: {
      paramName: 'absorptionMode', unit: 'enum', defaultValue: 0, nominalMin: 0, nominalMax: 3,
      safeMin: 0, safeMax: 3, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    absorptionTopology: {
      paramName: 'absorptionTopology', unit: 'enum', defaultValue: 0, nominalMin: 0, nominalMax: 2,
      safeMin: 0, safeMax: 2, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    rt60Sec: {
      paramName: 'rt60Sec', unit: 's', defaultValue: 2.0, nominalMin: 0.05, nominalMax: 60.0,
      safeMin: 0.05, safeMax: 60.0, uiSmoothing: 'exponential', smoothingMs: 12,
      outOfRangePolicy: 'clamp-with-diagnostic', nonFinitePolicy: 'fallback-default',
    },
    hfDecayRatio: {
      paramName: 'hfDecayRatio', unit: 'ratio', defaultValue: 0.5, nominalMin: 0.05, nominalMax: 2.0,
      safeMin: 0.05, safeMax: 2.0, uiSmoothing: 'exponential', smoothingMs: 12,
      outOfRangePolicy: 'clamp-with-diagnostic', nonFinitePolicy: 'fallback-default',
    },
    lfDecayRatio: {
      paramName: 'lfDecayRatio', unit: 'ratio', defaultValue: 1.0, nominalMin: 0.1, nominalMax: 2.5,
      safeMin: 0.1, safeMax: 2.5, uiSmoothing: 'exponential', smoothingMs: 12,
      outOfRangePolicy: 'clamp-with-diagnostic', nonFinitePolicy: 'fallback-default',
    },
    lfCrossoverHz: {
      paramName: 'lfCrossoverHz', unit: 'Hz', defaultValue: 250, nominalMin: 40, nominalMax: 2000,
      safeMin: 40, safeMax: 2000, uiSmoothing: 'exponential', smoothingMs: 12,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    hfCrossoverHz: {
      paramName: 'hfCrossoverHz', unit: 'Hz', defaultValue: 3500, nominalMin: 500, nominalMax: 16000,
      safeMin: 500, safeMax: 16000, uiSmoothing: 'exponential', smoothingMs: 12,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    sizeScale: {
      paramName: 'sizeScale', unit: 'x', defaultValue: 1.0, nominalMin: 0.25, nominalMax: 4.0,
      safeMin: 0.25, safeMax: 4.0, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    modulationEnabled: {
      paramName: 'modulationEnabled', unit: 'flag', defaultValue: 0, nominalMin: 0, nominalMax: 1,
      safeMin: 0, safeMax: 1, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    modulationMode: {
      paramName: 'modulationMode', unit: 'enum', defaultValue: 0, nominalMin: 0, nominalMax: 3,
      safeMin: 0, safeMax: 3, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    modDepthMs: {
      paramName: 'modDepthMs', unit: 'ms', defaultValue: 0, nominalMin: 0, nominalMax: 4.0,
      safeMin: 0, safeMax: 8.0, uiSmoothing: 'exponential', smoothingMs: 10,
      outOfRangePolicy: 'clamp-with-diagnostic', nonFinitePolicy: 'fallback-default',
    },
    modRateHz: {
      paramName: 'modRateHz', unit: 'Hz', defaultValue: 0.45, nominalMin: 0.02, nominalMax: 6.0,
      safeMin: 0.02, safeMax: 12.0, uiSmoothing: 'exponential', smoothingMs: 8,
      outOfRangePolicy: 'clamp-with-diagnostic', nonFinitePolicy: 'fallback-default',
    },
    modRateSpread: {
      paramName: 'modRateSpread', unit: 'ratio', defaultValue: 0.25, nominalMin: 0, nominalMax: 0.85,
      safeMin: 0, safeMax: 0.85, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    modPhaseMode: {
      paramName: 'modPhaseMode', unit: 'enum', defaultValue: 1, nominalMin: 0, nominalMax: 5,
      safeMin: 0, safeMax: 5, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    modSeed: {
      paramName: 'modSeed', unit: 'seed', defaultValue: 1337, nominalMin: 1, nominalMax: 999999,
      safeMin: 1, safeMax: 999999, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    modInterpolation: {
      paramName: 'modInterpolation', unit: 'enum', defaultValue: 2, nominalMin: 0, nominalMax: 3,
      safeMin: 0, safeMax: 3, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    modulationSafetyPolicy: {
      paramName: 'modulationSafetyPolicy', unit: 'enum', defaultValue: 1, nominalMin: 0, nominalMax: 2,
      safeMin: 0, safeMax: 2, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    modLineMask: {
      paramName: 'modLineMask', unit: 'mask', defaultValue: 0, nominalMin: 0, nominalMax: 255,
      safeMin: 0, safeMax: 255, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
    modSmoothCurve: {
      paramName: 'modSmoothCurve', unit: 'enum', defaultValue: 0, nominalMin: 0, nominalMax: 3,
      safeMin: 0, safeMax: 3, uiSmoothing: 'none', smoothingMs: 0,
      outOfRangePolicy: 'clamp', nonFinitePolicy: 'fallback-default',
    },
  },
};

export function evaluateParameterPostCV(
  nodeType: DspNodeType,
  paramName: string,
  rawBase: number,
  rawMod: number,
  sampleRate: number,
): EvaluatedParameter {
  const rule = PARAMETER_POLICIES[nodeType]?.[paramName];
  const defVal = rule ? rule.defaultValue : 0;

  let wasNonFinite = false;
  const baseValue = Number.isFinite(rawBase) ? rawBase : ((wasNonFinite = true), defVal);
  const modulationValue = Number.isFinite(rawMod) ? rawMod : ((wasNonFinite = true), 0);
  const effectiveValue = baseValue + modulationValue;

  if (!Number.isFinite(effectiveValue)) {
    return {
      baseValue,
      modulationValue,
      effectiveValue: defVal,
      validatedValue: defVal,
      clamped: true,
      wasNonFinite: true,
      experimentalRange: false,
    };
  }

  if (!rule) {
    return {
      baseValue,
      modulationValue,
      effectiveValue,
      validatedValue: effectiveValue,
      clamped: false,
      wasNonFinite,
      experimentalRange: false,
    };
  }

  const lo = typeof rule.safeMin === 'function' ? rule.safeMin(sampleRate) : rule.safeMin;
  const hi = typeof rule.safeMax === 'function' ? rule.safeMax(sampleRate) : rule.safeMax;

  let validatedValue = effectiveValue;
  let clamped = false;
  if (validatedValue < lo) {
    validatedValue = lo;
    clamped = true;
  } else if (validatedValue > hi) {
    validatedValue = hi;
    clamped = true;
  }

  const experimentalRange =
    validatedValue < rule.nominalMin || validatedValue > rule.nominalMax;

  return {
    baseValue,
    modulationValue,
    effectiveValue,
    validatedValue,
    clamped,
    wasNonFinite,
    experimentalRange,
  };
}

/**
 * Exponential smoothing coefficient for one-pole parameter zipper-noise suppression:
 *   y[n] = y[n-1] + coeff * (target - y[n-1])
 * where `coeff = 1 - exp(-1 / (tauSec * sampleRate))` reaches ~63.2% in tau and ~99.3% in 5*tau.
 */
export function computeSmoothingCoeff(smoothingMs: number, sampleRate: number): number {
  if (smoothingMs <= 0 || !Number.isFinite(smoothingMs) || sampleRate <= 0) return 1.0;
  const tauSamples = (smoothingMs * 0.001) * sampleRate;
  return 1.0 - Math.exp(-1.0 / Math.max(1, tauSamples));
}

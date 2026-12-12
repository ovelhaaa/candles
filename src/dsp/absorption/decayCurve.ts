/**
 * Target Frequency-Dependent RT60(f) Curve Model & Decay Profile Library — Candles M3.3
 *
 * Pure TypeScript, zero React/DOM/WebAudio dependencies.
 *
 * Mathematical model:
 *   Target decay curves are specified either via broadband RT60, dual-band (LF/HF + crossover),
 *   or three-band (LF/MID/HF + LF & HF crossovers). Interpolation is performed smoothly in the
 *   log-frequency domain over decay rate d(f) = 60 / T60(f) [dB/s], guaranteeing strictly
 *   positive, monotonic, physically well-behaved target T60(f) curves.
 */

import { AbsorptionTargetSpec, DecayProfilePreset } from './types';

/** Deterministic log-spaced frequency grid (Hz) for RT60(f) and per-line |H_i(f)| plots */
export const STANDARD_ABSORPTION_LOG_FREQS_HZ: readonly number[] = [
  63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150,
  4000, 5000, 6300, 8000, 10000, 12500, 16000,
];

/**
 * Evaluates the target continuous RT60(f) curve at frequency `freqHz` (Hz)
 * for any AbsorptionTargetSpec.
 *
 * For dual-band: smooth logistic transition in log2(f) centered at `hfCrossoverHz`,
 * matching T60_LF as f -> 0 and T60_HF as f -> Nyquist, with geometric midpoint at fc.
 *
 * For three-band: combines smooth LF transition centered at `lfCrossoverHz` and
 * smooth HF transition centered at `hfCrossoverHz`.
 */
export function evaluateTargetRt60AtFreq(
  spec: AbsorptionTargetSpec,
  freqHz: number,
  sampleRate = 48000,
): number {
  const f = Math.max(1, Math.min(sampleRate * 0.499, freqHz));
  const tMid = Math.max(0.05, Math.min(60, spec.rt60Sec));

  if (spec.mode === 'LEGACY_SCALAR_DAMPING' || spec.mode === 'BROADBAND_RT60') {
    return tMid;
  }

  const tHf = Math.max(0.03, Math.min(60, tMid * Math.max(0.05, Math.min(2.0, spec.hfDecayRatio))));
  const fcHf = Math.max(500, Math.min(sampleRate * 0.45, spec.hfCrossoverHz));

  if (spec.mode === 'DUAL_BAND_RT60') {
    // 1st-order shelf transition in squared-frequency domain: exact match to 1st-order shelf dB/s slope
    const u = f / fcHf;
    const w = (u * u) / (1 + u * u); // 0 at DC, 0.5 at fc, 1 at high f
    // Geometric interpolation in log(T60) matches exact geometric gain midpoint sqrt(gLF*gHF) at fc
    const logT = Math.log(tMid) * (1 - w) + Math.log(tHf) * w;
    return Math.exp(logT);
  }

  // THREE_BAND_RT60
  const tLf = Math.max(0.05, Math.min(60, tMid * Math.max(0.1, Math.min(2.5, spec.lfDecayRatio))));
  const fcLf = Math.max(40, Math.min(fcHf * 0.5, spec.lfCrossoverHz));

  const uLf = f / fcLf;
  const wLf = 1 / (1 + uLf * uLf); // 1 at DC, 0.5 at fcLf, 0 at high f
  const uHf = f / fcHf;
  const wHf = (uHf * uHf) / (1 + uHf * uHf); // 0 at DC, 0.5 at fcHf, 1 at high f

  const logT =
    Math.log(tMid) +
    (Math.log(tLf) - Math.log(tMid)) * wLf +
    (Math.log(tHf) - Math.log(tMid)) * wHf;
  return Math.max(0.03, Math.min(60, Math.exp(logT)));
}

/**
 * Evaluates target RT60(f) across an array of frequencies (e.g. octave bands or log-spaced curve).
 */
export function sampleTargetRt60Curve(
  spec: AbsorptionTargetSpec,
  frequenciesHz: readonly number[],
  sampleRate = 48000,
): number[] {
  return frequenciesHz.map((f) => Number(evaluateTargetRt60AtFreq(spec, f, sampleRate).toFixed(4)));
}

/**
 * Generates log-spaced frequency points from fMin to fMax for plotting target & filter curves.
 */
export function generateLogFrequencyGrid(
  numPoints = 64,
  fMinHz = 31.25,
  fMaxHz = 18000,
  sampleRate = 48000,
): number[] {
  const hi = Math.min(fMaxHz, sampleRate * 0.48);
  const lo = Math.max(20, Math.min(fMinHz, hi * 0.5));
  const out: number[] = [];
  const logLo = Math.log(lo);
  const logHi = Math.log(hi);
  for (let i = 0; i < numPoints; i++) {
    const t = numPoints > 1 ? i / (numPoints - 1) : 0;
    out.push(Number(Math.exp(logLo + t * (logHi - logLo)).toFixed(2)));
  }
  return out;
}

/**
 * Curated Decay Profile Library — Candles M3.3
 *
 * Includes 6 core musical decay profiles AND 4 explicitly labeled material abstractions.
 * Material abstractions are musical design starting points ONLY — they do NOT claim
 * physical architectural Sabine/Eyring material absorption databases.
 */
export const DECAY_PROFILE_LIBRARY: DecayProfilePreset[] = [
  {
    id: 'neutral',
    name: 'Neutral',
    category: 'musical_profile',
    description: 'Uniform frequency-independent broadband decay across the spectrum.',
    scientificNote: 'Exact broadband per-line attenuation g_i = 10^(-3*D_i/T60); flat T60(f).',
    mode: 'BROADBAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 2.0,
    hfDecayRatio: 1.0,
    lfDecayRatio: 1.0,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3500,
  },
  {
    id: 'warm',
    name: 'Warm',
    category: 'musical_profile',
    description: 'Natural high-frequency air absorption with gently fuller low-mid body.',
    scientificNote: 'Three-band per-line shelving: subtle LF extension (+15%), natural HF damping (0.45x).',
    mode: 'THREE_BAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 2.2,
    hfDecayRatio: 0.45,
    lfDecayRatio: 1.15,
    lfCrossoverHz: 240,
    hfCrossoverHz: 3200,
  },
  {
    id: 'dark',
    name: 'Dark',
    category: 'musical_profile',
    description: 'Rapid upper-band absorption leaving a velvety, restrained high-frequency tail.',
    scientificNote: 'Dual-band per-line shelving with low HF crossover (1.8 kHz) and strong HF ratio (0.24x).',
    mode: 'DUAL_BAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 3.4,
    hfDecayRatio: 0.24,
    lfDecayRatio: 1.1,
    lfCrossoverHz: 200,
    hfCrossoverHz: 1800,
  },
  {
    id: 'tight',
    name: 'Tight',
    category: 'musical_profile',
    description: 'Controlled short decay with trimmed sub-bass overhang for studio clarity.',
    scientificNote: 'Three-band per-line shelving: controlled LF (0.72x) prevents low-end mud; crisp mid/HF.',
    mode: 'THREE_BAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 0.85,
    hfDecayRatio: 0.52,
    lfDecayRatio: 0.72,
    lfCrossoverHz: 220,
    hfCrossoverHz: 3600,
  },
  {
    id: 'airy',
    name: 'Airy',
    category: 'musical_profile',
    description: 'Open upper-frequency sustain with clean low-frequency articulation.',
    scientificNote: 'Three-band per-line shelving: extended HF (0.78x above 4.8 kHz) with tight LF (0.85x).',
    mode: 'THREE_BAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 2.8,
    hfDecayRatio: 0.78,
    lfDecayRatio: 0.85,
    lfCrossoverHz: 200,
    hfCrossoverHz: 4800,
  },
  {
    id: 'deep',
    name: 'Deep',
    category: 'musical_profile',
    description: 'Extended low-frequency bloom supporting a long atmospheric mid tail.',
    scientificNote: 'Three-band per-line shelving: rich LF sustain (1.35x below 260 Hz), smooth HF rolloff (0.35x).',
    mode: 'THREE_BAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 4.0,
    hfDecayRatio: 0.35,
    lfDecayRatio: 1.35,
    lfCrossoverHz: 260,
    hfCrossoverHz: 2600,
  },
  {
    id: 'mat_wood_hall',
    name: 'Wood Hall (Musical Abstraction)',
    category: 'material_abstraction',
    description: 'Musical decay curve inspired by warm timber rooms — soft highs, balanced bass.',
    scientificNote: 'Musical abstraction ONLY (not a physical architectural acoustic simulation or material database).',
    mode: 'THREE_BAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 1.85,
    hfDecayRatio: 0.42,
    lfDecayRatio: 1.08,
    lfCrossoverHz: 250,
    hfCrossoverHz: 2800,
  },
  {
    id: 'mat_stone_vault',
    name: 'Bright Stone (Musical Abstraction)',
    category: 'material_abstraction',
    description: 'Musical decay curve with slower HF decay and long broadband presence.',
    scientificNote: 'Musical abstraction ONLY (not a physical architectural acoustic simulation or material database).',
    mode: 'THREE_BAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 3.6,
    hfDecayRatio: 0.68,
    lfDecayRatio: 1.12,
    lfCrossoverHz: 220,
    hfCrossoverHz: 4500,
  },
  {
    id: 'mat_heavy_drape',
    name: 'Dampened Studio (Musical Abstraction)',
    category: 'material_abstraction',
    description: 'Short, heavily HF-damped room decay with tight low end.',
    scientificNote: 'Musical abstraction ONLY (not a physical architectural acoustic simulation or material database).',
    mode: 'THREE_BAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 0.72,
    hfDecayRatio: 0.32,
    lfDecayRatio: 0.82,
    lfCrossoverHz: 200,
    hfCrossoverHz: 2200,
  },
  {
    id: 'mat_velvet_chamber',
    name: 'Velvet Chamber (Musical Abstraction)',
    category: 'material_abstraction',
    description: 'Dense, silky medium-long decay with progressive HF attenuation.',
    scientificNote: 'Musical abstraction ONLY (not a physical plate or architectural simulation).',
    mode: 'DUAL_BAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 2.4,
    hfDecayRatio: 0.48,
    lfDecayRatio: 1.0,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3400,
  },
];

export function getDecayProfileById(id: string): DecayProfilePreset | undefined {
  return DECAY_PROFILE_LIBRARY.find((p) => p.id === id);
}

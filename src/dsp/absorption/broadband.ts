/**
 * Exact Per-Line Broadband RT60 Gain Calculation — Candles M3.3
 *
 * Mathematical basis (Jot 1991, Rocchesso & Smith 1997, Schlecht 2020):
 *   For a unitary/orthogonal feedback matrix A (A^T A = I) and per-line effective delay
 *   D_i = m_i / fs (in seconds, strictly from effective sample delay m_i, NEVER buffer capacity):
 *
 *     g_i = 10^(-3 * D_i / T60) = exp(-3 * ln(10) * D_i / T60)
 *
 *   Each round-trip through delay line i attenuates energy by 20*log10(g_i) = -60 * D_i / T60 dB,
 *   producing uniform -60 dB decay after exactly T60 seconds across all modal frequencies.
 *
 * Coherent Cross-Line Smoothing:
 *   When RT60 changes at runtime, smoothing the dissipation rate
 *     gamma = -3 * ln(10) / T60  (Nepers / second)
 *   rather than individual gains keeps g_i = exp(gamma * D_i) proportionally locked across
 *   lines of different lengths!
 */

import { PerLineAbsorptionCoeffs, SosSectionCoeffs } from './types';

export const LN10 = Math.LN10;
export const THREE_LN10 = 3 * Math.LN10; // ≈ 6.907755278982137 (exact -60 dB amplitude decay constant)

export const IDENTITY_SOS: SosSectionCoeffs = {
  b0: 1,
  b1: 0,
  b2: 0,
  a1: 0,
  a2: 0,
};

/**
 * Computes the exact per-line amplitude gain g_i = 10^(-3 * D_i / T60).
 * Clamps T60 to [0.02, 1000] s for numerical safety, and strictly bounds g_i in (0, 1).
 */
export function computePerLineBroadbandGain(
  effectiveDelaySamples: number,
  sampleRate: number,
  rt60Sec: number,
): number {
  const m = Math.max(1, Math.round(effectiveDelaySamples));
  const sr = Math.max(8000, sampleRate);
  const t60 = Math.max(0.02, Math.min(1000, Number.isFinite(rt60Sec) ? rt60Sec : 2.0));
  const delaySec = m / sr;
  const g = Math.exp((-THREE_LN10 * delaySec) / t60);
  // Guarantee strict passivity (< 1.0) and positive non-zero gain
  return Math.max(1e-7, Math.min(0.9999999, g));
}

/**
 * Converts target RT60 (seconds) to continuous dissipation rate gamma = -3*ln(10)/T60 (Np/s).
 * Smoothing gamma instead of T60 ensures smooth, monotonic, cross-line coherent gain updates.
 */
export function rt60ToDissipationRate(rt60Sec: number): number {
  const t60 = Math.max(0.02, Math.min(1000, Number.isFinite(rt60Sec) ? rt60Sec : 2.0));
  return -THREE_LN10 / t60;
}

/**
 * Converts a negative dissipation rate gamma (Np/s) back to RT60 (seconds).
 */
export function dissipationRateToRt60(gammaNpPerSec: number): number {
  if (!Number.isFinite(gammaNpPerSec) || gammaNpPerSec >= -1e-6) return 1000;
  return Math.max(0.02, Math.min(1000, -THREE_LN10 / gammaNpPerSec));
}

/**
 * Computes Float32 quantization gain error in dB and resulting RT60 drift for a single line.
 * Critical for very long RT60 (e.g. 20–60 s) with short delay lines where g_i approaches 1.0.
 */
export function estimateFloat32GainQuantizationError(
  gainFloat64: number,
  effectiveDelaySec: number,
): {
  gainFloat32: number;
  absGainError: number;
  gainErrorDb: number;
  effectiveRt60Float32Sec: number | null;
} {
  const gainFloat32 = Math.fround(gainFloat64);
  const absGainError = Math.abs(gainFloat32 - gainFloat64);
  const gainErrorDb =
    gainFloat64 > 1e-12 && gainFloat32 > 1e-12
      ? Math.abs(20 * Math.log10(gainFloat32 / gainFloat64))
      : 0;
  const effectiveRt60Float32Sec =
    gainFloat32 > 1e-12 && gainFloat32 < 1.0
      ? (-THREE_LN10 * effectiveDelaySec) / Math.log(gainFloat32)
      : null;

  return {
    gainFloat32,
    absGainError,
    gainErrorDb,
    effectiveRt60Float32Sec,
  };
}

/**
 * Designs exact broadband per-line absorption coefficients for a single delay line.
 */
export function designBroadbandLineAbsorption(
  lineIndex: number,
  effectiveDelaySamples: number,
  sampleRate: number,
  rt60Sec: number,
): PerLineAbsorptionCoeffs {
  const m = Math.max(1, Math.round(effectiveDelaySamples));
  const sr = Math.max(8000, sampleRate);
  const delaySec = m / sr;
  const g = computePerLineBroadbandGain(m, sr, rt60Sec);
  const qErr = estimateFloat32GainQuantizationError(g, delaySec);
  const warnings: string[] = [];

  if (rt60Sec > 20 && g > 0.999) {
    warnings.push(
      `Line ${lineIndex} (m=${m} samples, D=${(delaySec * 1000).toFixed(2)} ms): g_i=${g.toFixed(6)} is very close to 1.0; Float64 filter arithmetic is required to avoid RT60 quantization drift.`,
    );
  }
  if (rt60Sec < 0.15 && g < 0.1) {
    warnings.push(
      `Line ${lineIndex}: very short RT60=${rt60Sec.toFixed(3)}s produces strong per-roundtrip attenuation (g_i=${g.toFixed(4)}).`,
    );
  }

  return {
    lineIndex,
    effectiveDelaySamples: m,
    effectiveDelaySec: delaySec,
    broadbandGain: g,
    targetGainDc: g,
    targetGainMid: g,
    targetGainNyq: g,
    sectionCount: 0,
    sec1: { ...IDENTITY_SOS },
    sec2: { ...IDENTITY_SOS },
    maxPoleRadius: 0,
    actualGainDc: g,
    actualGainNyq: g,
    peakMagnitude: g,
    peakMagnitudeFreqHz: 0,
    strictlyPassive: Number.isFinite(g) && g > 0 && g < 1.0,
    float32GainErrorDb: Number(qErr.gainErrorDb.toFixed(8)),
    warnings,
  };
}

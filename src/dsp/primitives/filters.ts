/**
 * Shared Filter & Coefficient Primitives — Candles M2.2
 *
 * Pure numeric DSP math routines (1-pole LPF/HPF, Audio EQ Cookbook biquad,
 * first-order phaser allpass coefficient). Zero heap allocations in hot loop.
 * Exact mathematical parity with `src/dsp/runtime/reverbKernel.js`.
 */

import { clampVal, computeNyquistSafeCutoff, DSP_POLICY } from './numericalPolicy';

export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export function computeOnePoleLpfAlpha(cutoffHz: number, sampleRate: number): number {
  const nyquistSafe = computeNyquistSafeCutoff(sampleRate);
  const cutoff = clampVal(cutoffHz, DSP_POLICY.minCutoffHz, nyquistSafe);
  const dt = 1.0 / sampleRate;
  const rc = 1.0 / (2.0 * Math.PI * cutoff);
  return dt / (rc + dt);
}

export function computeOnePoleHpfAlpha(cutoffHz: number, sampleRate: number): number {
  const nyquistSafe = computeNyquistSafeCutoff(sampleRate);
  const cutoff = clampVal(cutoffHz, DSP_POLICY.minCutoffHz, nyquistSafe);
  const dt = 1.0 / sampleRate;
  const rc = 1.0 / (2.0 * Math.PI * cutoff);
  return rc / (rc + dt);
}

/**
 * Computes normalized Audio EQ Cookbook biquad coefficients directly into flat
 * `out` Float64Array at `offset` (`[b0, b1, b2, a1, a2]`) with zero allocations.
 */
export function computeBiquadCoeffsInto(
  out: Float64Array,
  offset: number,
  filterType: number,
  rawFreq: number,
  rawQ: number,
  rawDbGain: number,
  sampleRate: number,
): void {
  const nyquistSafe = computeNyquistSafeCutoff(sampleRate);
  const freq = clampVal(rawFreq, DSP_POLICY.minCutoffHz, nyquistSafe);
  const Q = clampVal(rawQ, DSP_POLICY.biquadQ[0], DSP_POLICY.biquadQ[1]);
  const dbGain = clampVal(rawDbGain, DSP_POLICY.biquadGainDb[0], DSP_POLICY.biquadGainDb[1]);

  const A = Math.pow(10, dbGain / 40);
  const w0 = (2 * Math.PI * freq) / sampleRate;
  const sinW0 = Math.sin(w0);
  const cosW0 = Math.cos(w0);
  const alpha = sinW0 / (2 * Q);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (filterType === 0) {
    // LPF
    const omc = 1 - cosW0;
    b0 = omc * 0.5;
    b1 = omc;
    b2 = b0;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (filterType === 1) {
    // HPF
    const opc = 1 + cosW0;
    b0 = opc * 0.5;
    b1 = -opc;
    b2 = b0;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (filterType === 2) {
    // BPF
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (filterType === 3) {
    // Low Shelf
    const sqrtA = Math.sqrt(Math.max(1e-6, A));
    const twoSqrtAAlpha = 2 * sqrtA * alpha;
    b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = -2 * (A - 1 + (A + 1) * cosW0);
    a2 = A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha;
  } else if (filterType === 4) {
    // High Shelf
    const sqrtA = Math.sqrt(Math.max(1e-6, A));
    const twoSqrtAAlpha = 2 * sqrtA * alpha;
    b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha);
    b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
    b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha);
    a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
    a1 = 2 * (A - 1 - (A + 1) * cosW0);
    a2 = A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha;
  } else if (filterType === 5) {
    // Peaking EQ
    const safeA = Math.max(1e-6, A);
    b0 = 1 + alpha * safeA;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * safeA;
    a0 = 1 + alpha / safeA;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / safeA;
  } else if (filterType === 6) {
    // Notch
    b0 = 1;
    b1 = -2 * cosW0;
    b2 = 1;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  }

  if (!Number.isFinite(a0) || Math.abs(a0) < 1e-12) a0 = 1;
  const invA0 = 1.0 / a0;
  out[offset] = b0 * invA0;
  out[offset + 1] = b1 * invA0;
  out[offset + 2] = b2 * invA0;
  out[offset + 3] = a1 * invA0;
  out[offset + 4] = a2 * invA0;
}

export function computeBiquadCoeffs(
  filterType: number,
  rawFreq: number,
  rawQ: number,
  rawDbGain: number,
  sampleRate: number,
): BiquadCoeffs {
  const buf = new Float64Array(5);
  computeBiquadCoeffsInto(buf, 0, filterType, rawFreq, rawQ, rawDbGain, sampleRate);
  return { b0: buf[0], b1: buf[1], b2: buf[2], a1: buf[3], a2: buf[4] };
}

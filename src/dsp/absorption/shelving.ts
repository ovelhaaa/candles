/**
 * Per-Line Dual-Band Absorption Filters — Candles M3.3
 *
 * Implements three strictly causal, analytically verified per-line absorption filter
 * topologies for frequency-dependent FDN decay:
 *
 *   1. `firstOrderShelf` (Primary / Jot / Schlecht-Habets Proportional Shelf):
 *        H(z) = (b0 + b1 z^-1) / (1 + a1 z^-1)
 *      Properties (proven analytically):
 *        - Exact DC gain:      H(1)  = g_LF = 10^(-3 * D_i / T60_LF)
 *        - Exact Nyquist gain: H(-1) = g_HF = 10^(-3 * D_i / T60_HF)
 *        - Exact crossover:    |H(e^{j*2*pi*fc/fs})| = sqrt(g_LF * g_HF)
 *        - Pole p = -a1 = (1 - u)/(1 + u) strictly inside (-1, 1) for all u > 0
 *        - Strictly monotonic magnitude: min(g_LF, g_HF) <= |H(e^{j\omega})| <= max(g_LF, g_HF)
 *        - ZERO overshoot, ZERO instability, only 1 state variable per delay line!
 *
 *   2. `biquadShelf` (2nd-Order Butterworth Shelf, S = 1.0 / Q = 1/sqrt(2)):
 *        H(z) = g_LF * H_highshelf(z; ratio = g_HF / g_LF, fc, S = 1.0)
 *      Properties:
 *        - Steeper transition slope around crossover fc than 1st-order shelf
 *        - Butterworth slope S = 1.0 guarantees monotonic response with ZERO resonant peaking
 *        - Explicit pole radius verification (max |p| < 1) and dense-grid peak gain check!
 *
 *   3. `onePole` (Classic 1-Pole Low-Pass Absorber):
 *        H(z) = g_LF * (1 - p) / (1 - p z^-1),  p in [0, 0.992]
 *      Properties:
 *        - Exact DC gain = g_LF
 *        - Can ONLY attenuate high frequencies (g_HF <= g_LF); if g_HF > g_LF, emits explicit
 *          warning and clamps to flat broadband gain g_LF (NEVER silently boosts!).
 */

import {
  computePerLineBroadbandGain,
  estimateFloat32GainQuantizationError,
  IDENTITY_SOS,
} from './broadband';
import {
  AbsorptionFilterTopology,
  PerLineAbsorptionCoeffs,
  SosSectionCoeffs,
} from './types';

/**
 * Evaluates complex frequency response H(e^{j\omega}) of a single SOS section.
 */
export function evaluateSosComplex(
  sec: SosSectionCoeffs,
  omegaRad: number,
): { re: number; im: number; mag: number } {
  const c1 = Math.cos(omegaRad);
  const s1 = -Math.sin(omegaRad); // e^{-j\omega}
  const c2 = Math.cos(2 * omegaRad);
  const s2 = -Math.sin(2 * omegaRad); // e^{-j2\omega}

  const numRe = sec.b0 + sec.b1 * c1 + sec.b2 * c2;
  const numIm = sec.b1 * s1 + sec.b2 * s2;
  const denRe = 1 + sec.a1 * c1 + sec.a2 * c2;
  const denIm = sec.a1 * s1 + sec.a2 * s2;

  const denSq = denRe * denRe + denIm * denIm;
  if (denSq <= 1e-30) return { re: 0, im: 0, mag: 0 };

  const re = (numRe * denRe + numIm * denIm) / denSq;
  const im = (numIm * denRe - numRe * denIm) / denSq;
  return { re, im, mag: Math.hypot(re, im) };
}

/**
 * Computes the exact maximum pole radius of a 1st-order or 2nd-order denominator
 * 1 + a1 z^-1 + a2 z^-2 = 0  <=>  z^2 + a1 z + a2 = 0.
 */
export function computeSosMaxPoleRadius(sec: SosSectionCoeffs): number {
  const { a1, a2 } = sec;
  if (!Number.isFinite(a1) || !Number.isFinite(a2)) return Number.POSITIVE_INFINITY;
  if (Math.abs(a2) <= 1e-15) {
    // 1st-order pole z = -a1
    return Math.abs(a1);
  }
  const disc = a1 * a1 - 4 * a2;
  if (disc < 0) {
    // Complex conjugate pair: |p| = sqrt(a2)
    return a2 > 0 ? Math.sqrt(a2) : Number.POSITIVE_INFINITY;
  }
  const sqrtD = Math.sqrt(disc);
  const p1 = (-a1 + sqrtD) * 0.5;
  const p2 = (-a1 - sqrtD) * 0.5;
  return Math.max(Math.abs(p1), Math.abs(p2));
}

/**
 * Scans |H(e^{j\omega})| over a dense grid (including exact DC and Nyquist) to measure
 * DC gain, Nyquist gain, and exact peak magnitude for stability/passivity verification.
 */
export function inspectCascadedSosResponse(
  sec1: SosSectionCoeffs,
  sec2: SosSectionCoeffs | null,
  sampleRate: number,
  gridPoints = 256,
): {
  gainDc: number;
  gainNyq: number;
  peakMagnitude: number;
  peakFreqHz: number;
  maxPoleRadius: number;
} {
  const maxPoleRadius = sec2
    ? Math.max(computeSosMaxPoleRadius(sec1), computeSosMaxPoleRadius(sec2))
    : computeSosMaxPoleRadius(sec1);

  let peakMagnitude = 0;
  let peakFreqHz = 0;
  let gainDc = 0;
  let gainNyq = 0;

  for (let k = 0; k <= gridPoints; k++) {
    const frac = k / gridPoints;
    const omega = frac * Math.PI;
    const h1 = evaluateSosComplex(sec1, omega);
    const mag = sec2 ? h1.mag * evaluateSosComplex(sec2, omega).mag : h1.mag;
    if (k === 0) gainDc = mag;
    if (k === gridPoints) gainNyq = mag;
    if (mag > peakMagnitude) {
      peakMagnitude = mag;
      peakFreqHz = frac * (sampleRate * 0.5);
    }
  }

  return { gainDc, gainNyq, peakMagnitude, peakFreqHz, maxPoleRadius };
}

/**
 * Designs a 1st-order exact DC/Nyquist shelving filter matching gDc at DC, gNyq at Nyquist,
 * and geometric midpoint sqrt(gDc * gNyq) at crossover frequency fcHz.
 */
export function designFirstOrderShelfSos(
  gDc: number,
  gNyq: number,
  fcHz: number,
  sampleRate: number,
): SosSectionCoeffs {
  const gd = Math.max(1e-7, Math.min(10, gDc));
  const gn = Math.max(1e-7, Math.min(10, gNyq));
  const sr = Math.max(8000, sampleRate);
  const fc = Math.max(20, Math.min(sr * 0.48, fcHz));

  // If gains are virtually equal, return exact flat scalar gain with zero pole
  if (Math.abs(gd - gn) <= 1e-12 * Math.max(gd, gn)) {
    return { b0: gd, b1: 0, b2: 0, a1: 0, a2: 0 };
  }

  const K = Math.tan((Math.PI * fc) / sr);
  const u = K * Math.sqrt(gn / gd);
  const invDen = 1 / (u + 1);

  return {
    b0: (gd * u + gn) * invDen,
    b1: (gd * u - gn) * invDen,
    b2: 0,
    a1: (u - 1) * invDen,
    a2: 0,
  };
}

/**
 * Designs a 2nd-order Butterworth High-Shelf biquad (S = 1.0, zero resonant overshoot)
 * matching gDc at DC and gNyq at Nyquist with crossover at fcHz.
 */
export function designBiquadHighShelfSos(
  gDc: number,
  gNyq: number,
  fcHz: number,
  sampleRate: number,
): SosSectionCoeffs {
  const gd = Math.max(1e-7, Math.min(10, gDc));
  const gn = Math.max(1e-7, Math.min(10, gNyq));
  const sr = Math.max(8000, sampleRate);
  const fc = Math.max(20, Math.min(sr * 0.46, fcHz));

  const ratio = gn / gd;
  if (Math.abs(ratio - 1) <= 1e-9) {
    return { b0: gd, b1: 0, b2: 0, a1: 0, a2: 0 };
  }

  // RBJ High-Shelf with shelf slope S = 1.0 (Butterworth, maximally flat, strictly monotonic!)
  const A = Math.sqrt(ratio);
  const w0 = (2 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  // For S = 1.0: alpha = sin(w0) / sqrt(2) * sqrt(1) = sin(w0) * sqrt(0.5)
  const alpha = sinW0 * Math.SQRT1_2;
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;

  const a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
  const invA0 = 1 / a0;

  const b0 = gd * (A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha)) * invA0;
  const b1 = gd * (-2 * A * (A - 1 + (A + 1) * cosW0)) * invA0;
  const b2 = gd * (A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha)) * invA0;
  const a1 = (2 * (A - 1 - (A + 1) * cosW0)) * invA0;
  const a2 = (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha) * invA0;

  return { b0, b1, b2, a1, a2 };
}

/**
 * Designs a 2nd-order Butterworth Low-Shelf biquad (S = 1.0, zero resonant overshoot)
 * matching gDc at DC and gNyq (1.0 when normalized) at Nyquist with crossover at fcHz.
 */
export function designBiquadLowShelfSos(
  gDc: number,
  gNyq: number,
  fcHz: number,
  sampleRate: number,
): SosSectionCoeffs {
  const gd = Math.max(1e-7, Math.min(10, gDc));
  const gn = Math.max(1e-7, Math.min(10, gNyq));
  const sr = Math.max(8000, sampleRate);
  const fc = Math.max(20, Math.min(sr * 0.46, fcHz));

  const ratio = gd / gn; // DC / Nyquist ratio
  if (Math.abs(ratio - 1) <= 1e-9) {
    return { b0: gn, b1: 0, b2: 0, a1: 0, a2: 0 };
  }

  const A = Math.sqrt(ratio);
  const w0 = (2 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 * Math.SQRT1_2;
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;

  const a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
  const invA0 = 1 / a0;

  const b0 = gn * (A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha)) * invA0;
  const b1 = gn * (2 * A * (A - 1 - (A + 1) * cosW0)) * invA0;
  const b2 = gn * (A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha)) * invA0;
  const a1 = (-2 * (A - 1 + (A + 1) * cosW0)) * invA0;
  const a2 = (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha) * invA0;

  return { b0, b1, b2, a1, a2 };
}

/**
 * Designs a 1-pole low-pass absorption filter H(z) = gDc * (1 - p) / (1 - p z^-1).
 * Matches exact DC gain = gDc and Nyquist gain = gDc * (1 - p) / (1 + p) = gNyq
 * when gNyq <= gDc.
 */
export function designOnePoleAbsorptionSos(
  gDc: number,
  gNyq: number,
): { sos: SosSectionCoeffs; warnings: string[] } {
  const warnings: string[] = [];
  const gd = Math.max(1e-7, Math.min(0.9999999, gDc));
  const gn = Math.max(1e-7, Math.min(0.9999999, gNyq));

  if (gn >= gd) {
    if (gn > gd * 1.001) {
      warnings.push(
        `One-pole low-pass absorption cannot realize T60_HF > T60_LF (gNyq=${gn.toFixed(5)} > gDc=${gd.toFixed(5)}); clamped to flat broadband gain gDc. Use firstOrderShelf or biquadShelf for brighter HF decay.`,
      );
    }
    return {
      sos: { b0: gd, b1: 0, b2: 0, a1: 0, a2: 0 },
      warnings,
    };
  }

  // Exact Nyquist match: r = gNyq / gDc = (1 - p) / (1 + p)  =>  p = (1 - r) / (1 + r)
  const r = gn / gd;
  const p = Math.max(0, Math.min(0.992, (1 - r) / (1 + r)));
  return {
    sos: {
      b0: gd * (1 - p),
      b1: 0,
      b2: 0,
      a1: -p,
      a2: 0,
    },
    warnings,
  };
}

/**
 * Designs dual-band per-line absorption coefficients (T60_LF = rt60Sec, T60_HF = rt60Sec * hfDecayRatio)
 * for a single delay line of effective sample length `effectiveDelaySamples`.
 */
export function designDualBandLineAbsorption(
  lineIndex: number,
  effectiveDelaySamples: number,
  sampleRate: number,
  rt60LfSec: number,
  hfDecayRatio: number,
  hfCrossoverHz: number,
  topology: AbsorptionFilterTopology = 'firstOrderShelf',
): PerLineAbsorptionCoeffs {
  const m = Math.max(1, Math.round(effectiveDelaySamples));
  const sr = Math.max(8000, sampleRate);
  const delaySec = m / sr;

  const tLf = Math.max(0.05, Math.min(60, rt60LfSec));
  const tHf = Math.max(0.03, Math.min(60, tLf * Math.max(0.05, Math.min(2.0, hfDecayRatio))));

  const gDc = computePerLineBroadbandGain(m, sr, tLf);
  const gNyq = computePerLineBroadbandGain(m, sr, tHf);
  const warnings: string[] = [];

  let sec1: SosSectionCoeffs;
  if (topology === 'biquadShelf') {
    sec1 = designBiquadHighShelfSos(gDc, gNyq, hfCrossoverHz, sr);
  } else if (topology === 'onePole') {
    const res = designOnePoleAbsorptionSos(gDc, gNyq);
    sec1 = res.sos;
    warnings.push(...res.warnings);
  } else {
    sec1 = designFirstOrderShelfSos(gDc, gNyq, hfCrossoverHz, sr);
  }

  const resp = inspectCascadedSosResponse(sec1, null, sr, 256);
  const qErr = estimateFloat32GainQuantizationError(Math.max(gDc, gNyq), delaySec);

  const allFinite =
    Number.isFinite(sec1.b0) &&
    Number.isFinite(sec1.b1) &&
    Number.isFinite(sec1.b2) &&
    Number.isFinite(sec1.a1) &&
    Number.isFinite(sec1.a2);
  const strictlyPassive =
    allFinite && resp.maxPoleRadius < 0.999999 && resp.peakMagnitude <= 1.0 + 1e-9;

  if (!strictlyPassive) {
    warnings.push(
      `Line ${lineIndex} dual-band filter failed strict passivity check (max|H|=${resp.peakMagnitude.toFixed(6)}, max|p|=${resp.maxPoleRadius.toFixed(6)}).`,
    );
  }

  return {
    lineIndex,
    effectiveDelaySamples: m,
    effectiveDelaySec: delaySec,
    broadbandGain: gDc,
    targetGainDc: gDc,
    targetGainMid: Math.sqrt(gDc * gNyq),
    targetGainNyq: gNyq,
    sectionCount: 1,
    sec1,
    sec2: { ...IDENTITY_SOS },
    maxPoleRadius: Number(resp.maxPoleRadius.toFixed(8)),
    actualGainDc: resp.gainDc,
    actualGainNyq: resp.gainNyq,
    peakMagnitude: resp.peakMagnitude,
    peakMagnitudeFreqHz: Number(resp.peakFreqHz.toFixed(1)),
    strictlyPassive,
    float32GainErrorDb: Number(qErr.gainErrorDb.toFixed(8)),
    warnings,
  };
}

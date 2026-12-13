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
 * M3.4.0-A: Computes the EXACT global maximum magnitude sup_{omega in [0, pi]} |H(e^{j*omega})|
 * of a single 1st- or 2nd-order real SOS section analytically by solving the exact quadratic
 * derivative equation d/dx |H(e^{j*acos(x)})|^2 = 0 on x = cos(omega) in [-1, 1].
 *
 * Never misses narrow resonant peaks between discrete frequency-grid samples!
 */
export function computeExactSosPeakMagnitude(
  sec: SosSectionCoeffs,
  sampleRate: number,
): {
  gainDc: number;
  gainNyq: number;
  peakMagnitude: number;
  peakFreqHz: number;
  stationaryOmegas: number[];
} {
  const { b0, b1, b2, a1, a2 } = sec;
  const maxPole = computeSosMaxPoleRadius(sec);
  if (
    !Number.isFinite(b0) ||
    !Number.isFinite(b1) ||
    !Number.isFinite(b2) ||
    !Number.isFinite(a1) ||
    !Number.isFinite(a2) ||
    maxPole >= 1.0
  ) {
    return {
      gainDc: Number.POSITIVE_INFINITY,
      gainNyq: Number.POSITIVE_INFINITY,
      peakMagnitude: Number.POSITIVE_INFINITY,
      peakFreqHz: 0,
      stationaryOmegas: [],
    };
  }

  // |N(e^{j*w})|^2 = N0 + N1*x + N2*x^2,  x = cos(w) in [-1, 1]
  const n0 = (b0 - b2) * (b0 - b2) + b1 * b1;
  const n1 = 2 * b1 * (b0 + b2);
  const n2 = 4 * b0 * b2;

  // |D(e^{j*w})|^2 = D0 + D1*x + D2*x^2
  const d0 = (1 - a2) * (1 - a2) + a1 * a1;
  const d1 = 2 * a1 * (1 + a2);
  const d2 = 4 * a2;

  const evalAtX = (x: number): number => {
    const num = n0 + n1 * x + n2 * x * x;
    const den = d0 + d1 * x + d2 * x * x;
    if (den <= 1e-30) return Number.POSITIVE_INFINITY;
    return Math.sqrt(Math.max(0, num / den));
  };

  const gainDc = evalAtX(1);
  const gainNyq = evalAtX(-1);
  let peakMagnitude = gainDc;
  let peakFreqHz = 0;
  if (gainNyq > peakMagnitude) {
    peakMagnitude = gainNyq;
    peakFreqHz = sampleRate * 0.5;
  }

  // Stationary points of N(x)/D(x): (N2*D1 - N1*D2)*x^2 + 2*(N2*D0 - N0*D2)*x + (N1*D0 - N0*D1) = 0
  const A = n2 * d1 - n1 * d2;
  const B = 2 * (n2 * d0 - n0 * d2);
  const C = n1 * d0 - n0 * d1;

  const stationaryOmegas: number[] = [];
  const checkRoot = (x: number): void => {
    if (!Number.isFinite(x) || x <= -1 + 1e-12 || x >= 1 - 1e-12) return;
    const omega = Math.acos(Math.max(-1, Math.min(1, x)));
    stationaryOmegas.push(omega);
    const mag = evalAtX(x);
    if (mag > peakMagnitude) {
      peakMagnitude = mag;
      peakFreqHz = (omega / Math.PI) * (sampleRate * 0.5);
    }
  };

  if (Math.abs(A) <= 1e-18) {
    if (Math.abs(B) > 1e-18) {
      checkRoot(-C / B);
    }
  } else {
    const disc = B * B - 4 * A * C;
    if (disc >= 0) {
      const sqrtDisc = Math.sqrt(disc);
      checkRoot((-B + sqrtDisc) / (2 * A));
      checkRoot((-B - sqrtDisc) / (2 * A));
    }
  }

  return { gainDc, gainNyq, peakMagnitude, peakFreqHz, stationaryOmegas };
}

/**
 * Scans |H(e^{j\omega})| over a dense grid PLUS exact analytical SOS stationary points,
 * and computes a mathematically proven analytical upper bound on sup_omega |H_1(w) * H_2(w)|.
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
  peakMagnitudeAnalyticalUpperBound: number;
  peakFreqHz: number;
  maxPoleRadius: number;
} {
  const maxPoleRadius = sec2
    ? Math.max(computeSosMaxPoleRadius(sec1), computeSosMaxPoleRadius(sec2))
    : computeSosMaxPoleRadius(sec1);

  const exact1 = computeExactSosPeakMagnitude(sec1, sampleRate);
  const exact2 = sec2 ? computeExactSosPeakMagnitude(sec2, sampleRate) : null;

  // Rigorous analytical upper bound: sup |H1 * H2| <= (sup |H1|) * (sup |H2|)
  const peakMagnitudeAnalyticalUpperBound = exact2
    ? exact1.peakMagnitude * exact2.peakMagnitude
    : exact1.peakMagnitude;

  let peakMagnitude = 0;
  let peakFreqHz = 0;
  let gainDc = 0;
  let gainNyq = 0;

  if (!sec2) {
    return {
      gainDc: exact1.gainDc,
      gainNyq: exact1.gainNyq,
      peakMagnitude: exact1.peakMagnitude,
      peakMagnitudeAnalyticalUpperBound: exact1.peakMagnitude,
      peakFreqHz: exact1.peakFreqHz,
      maxPoleRadius,
    };
  }

  const evalOmega = (omega: number): number => {
    return evaluateSosComplex(sec1, omega).mag * evaluateSosComplex(sec2, omega).mag;
  };

  for (let k = 0; k <= gridPoints; k++) {
    const frac = k / gridPoints;
    const omega = frac * Math.PI;
    const mag = evalOmega(omega);
    if (k === 0) gainDc = mag;
    if (k === gridPoints) gainNyq = mag;
    if (mag > peakMagnitude) {
      peakMagnitude = mag;
      peakFreqHz = frac * (sampleRate * 0.5);
    }
  }

  // Also check exact stationary frequencies of each individual section
  for (const omega of exact1.stationaryOmegas) {
    const mag = evalOmega(omega);
    if (mag > peakMagnitude) {
      peakMagnitude = mag;
      peakFreqHz = (omega / Math.PI) * (sampleRate * 0.5);
    }
  }
  if (exact2) {
    for (const omega of exact2.stationaryOmegas) {
      const mag = evalOmega(omega);
      if (mag > peakMagnitude) {
        peakMagnitude = mag;
        peakFreqHz = (omega / Math.PI) * (sampleRate * 0.5);
      }
    }
  }

  return {
    gainDc,
    gainNyq,
    peakMagnitude,
    peakMagnitudeAnalyticalUpperBound,
    peakFreqHz,
    maxPoleRadius,
  };
}

/**
 * M3.4.0-C: Zero-allocation in-place writer for 1st-order exact DC/Nyquist shelving filter.
 * Writes directly into pre-allocated SoA Float64Arrays at slot `idx` with ZERO heap allocations!
 */
export function writeFirstOrderShelfInto(
  outB0: Float64Array,
  outB1: Float64Array,
  outB2: Float64Array,
  outA1: Float64Array,
  outA2: Float64Array,
  idx: number,
  gDc: number,
  gNyq: number,
  fcHz: number,
  sampleRate: number,
): void {
  const gd = Math.max(1e-7, Math.min(10, gDc));
  const gn = Math.max(1e-7, Math.min(10, gNyq));
  const sr = Math.max(8000, sampleRate);
  const fc = Math.max(20, Math.min(sr * 0.48, fcHz));

  if (Math.abs(gd - gn) <= 1e-12 * Math.max(gd, gn)) {
    outB0[idx] = gd;
    outB1[idx] = 0;
    outB2[idx] = 0;
    outA1[idx] = 0;
    outA2[idx] = 0;
    return;
  }

  const K = Math.tan((Math.PI * fc) / sr);
  const u = K * Math.sqrt(gn / gd);
  const invDen = 1 / (u + 1);

  outB0[idx] = (gd * u + gn) * invDen;
  outB1[idx] = (gd * u - gn) * invDen;
  outB2[idx] = 0;
  outA1[idx] = (u - 1) * invDen;
  outA2[idx] = 0;
}

/**
 * M3.4.0-C: Zero-allocation in-place writer for 2nd-order Butterworth High-Shelf biquad (S = 1.0).
 */
export function writeBiquadHighShelfInto(
  outB0: Float64Array,
  outB1: Float64Array,
  outB2: Float64Array,
  outA1: Float64Array,
  outA2: Float64Array,
  idx: number,
  gDc: number,
  gNyq: number,
  fcHz: number,
  sampleRate: number,
): void {
  const gd = Math.max(1e-7, Math.min(10, gDc));
  const gn = Math.max(1e-7, Math.min(10, gNyq));
  const sr = Math.max(8000, sampleRate);
  const fc = Math.max(20, Math.min(sr * 0.46, fcHz));

  const ratio = gn / gd;
  if (Math.abs(ratio - 1) <= 1e-9) {
    outB0[idx] = gd;
    outB1[idx] = 0;
    outB2[idx] = 0;
    outA1[idx] = 0;
    outA2[idx] = 0;
    return;
  }

  const A = Math.sqrt(ratio);
  const w0 = (2 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 * Math.SQRT1_2;
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;

  const a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
  const invA0 = 1 / a0;

  outB0[idx] = gd * (A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha)) * invA0;
  outB1[idx] = gd * (-2 * A * (A - 1 + (A + 1) * cosW0)) * invA0;
  outB2[idx] = gd * (A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha)) * invA0;
  outA1[idx] = (2 * (A - 1 - (A + 1) * cosW0)) * invA0;
  outA2[idx] = (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha) * invA0;
}

/**
 * M3.4.0-C: Zero-allocation in-place writer for 2nd-order Butterworth Low-Shelf biquad (S = 1.0).
 */
export function writeBiquadLowShelfInto(
  outB0: Float64Array,
  outB1: Float64Array,
  outB2: Float64Array,
  outA1: Float64Array,
  outA2: Float64Array,
  idx: number,
  gDc: number,
  gNyq: number,
  fcHz: number,
  sampleRate: number,
): void {
  const gd = Math.max(1e-7, Math.min(10, gDc));
  const gn = Math.max(1e-7, Math.min(10, gNyq));
  const sr = Math.max(8000, sampleRate);
  const fc = Math.max(20, Math.min(sr * 0.46, fcHz));

  const ratio = gd / gn;
  if (Math.abs(ratio - 1) <= 1e-9) {
    outB0[idx] = gn;
    outB1[idx] = 0;
    outB2[idx] = 0;
    outA1[idx] = 0;
    outA2[idx] = 0;
    return;
  }

  const A = Math.sqrt(ratio);
  const w0 = (2 * Math.PI * fc) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 * Math.SQRT1_2;
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;

  const a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
  const invA0 = 1 / a0;

  outB0[idx] = gn * (A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha)) * invA0;
  outB1[idx] = gn * (2 * A * (A - 1 - (A + 1) * cosW0)) * invA0;
  outB2[idx] = gn * (A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha)) * invA0;
  outA1[idx] = (-2 * (A - 1 + (A + 1) * cosW0)) * invA0;
  outA2[idx] = (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha) * invA0;
}

/**
 * M3.4.0-C: Zero-allocation in-place writer for 1-pole low-pass absorption filter.
 */
export function writeOnePoleAbsorptionInto(
  outB0: Float64Array,
  outB1: Float64Array,
  outB2: Float64Array,
  outA1: Float64Array,
  outA2: Float64Array,
  idx: number,
  gDc: number,
  gNyq: number,
): void {
  const gd = Math.max(1e-7, Math.min(0.9999999, gDc));
  const gn = Math.max(1e-7, Math.min(0.9999999, gNyq));

  if (gn >= gd) {
    outB0[idx] = gd;
    outB1[idx] = 0;
    outB2[idx] = 0;
    outA1[idx] = 0;
    outA2[idx] = 0;
    return;
  }

  const r = gn / gd;
  const p = Math.max(0, Math.min(0.992, (1 - r) / (1 + r)));
  outB0[idx] = gd * (1 - p);
  outB1[idx] = 0;
  outB2[idx] = 0;
  outA1[idx] = -p;
  outA2[idx] = 0;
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
    allFinite &&
    resp.maxPoleRadius < 0.999999 &&
    resp.peakMagnitudeAnalyticalUpperBound <= 1.0 + 1e-9;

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
    peakMagnitudeAnalyticalUpperBound: resp.peakMagnitudeAnalyticalUpperBound,
    peakMagnitudeFreqHz: Number(resp.peakFreqHz.toFixed(1)),
    strictlyPassive,
    float32GainErrorDb: Number(qErr.gainErrorDb.toFixed(8)),
    warnings,
  };
}

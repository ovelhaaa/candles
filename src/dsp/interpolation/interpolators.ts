/**
 * Fractional Delay Line Interpolation & Boundary Policy — M1.2.2 / M1.2.3
 *
 * Provides mathematically sound, reusable delay-line read routines with explicit
 * safety bounds that prevent reading unwritten write-pointer slots or stale
 * wrapped buffer regions.
 *
 * Circular buffer conventions (capacity = N, write pointer = ptr):
 *
 * 1. Read-before-write (`delay`, `modDelay`, `comb`, `allpass`):
 *    - Before writing `buf[ptr] = x[n]`, slot `ptr` holds the oldest (stale) sample
 *      of age N, while slots `(ptr - 1) .. (ptr - (N - 1))` hold valid ages `1 .. N - 1`.
 *    - Linear interpolation (2 points: idx, idx+1) is strictly safe for `d in [1, N - 1]`.
 *      At integer `d = 1`, `frac = 0` returns `buf[ptr - 1]` directly (does not touch `ptr`).
 *    - 4-point Cubic Catmull-Rom (idx-1, idx, idx+1, idx+2) is strictly safe for
 *      `d in [2, N - 2]` (exact integer `frac = 0` returns `buf[idx]` directly).
 *    - For `d in [1, 2)` or `d in (N - 2, N - 1]`, cubic falls back explicitly to Linear.
 *
 * 2. Write-before-read (`multitap`, `chorus`, `pitchShift`):
 *    - After writing `buf[ptr] = x[n]`, slot `ptr` holds valid age `0`, and valid ages
 *      span `0 .. N - 1`.
 *    - Linear is strictly safe for `d in [0, N - 1]`.
 *    - 4-point Cubic Catmull-Rom is strictly safe for `d in [1, N - 2]`.
 *    - For `d in [0, 1)` or `d in (N - 2, N - 1]`, cubic falls back explicitly to Linear.
 */

export type InterpolationMode = 'linear' | 'cubic';
export type BufferAccessOrder = 'read-before-write' | 'write-before-read';

export interface DelayBounds {
  minSafeDelay: number;
  maxSafeDelay: number;
  cubicMinSafeDelay: number;
  cubicMaxSafeDelay: number;
  guardSamples: number;
}

export function getDelayBounds(
  capacity: number,
  accessOrder: BufferAccessOrder = 'read-before-write',
): DelayBounds {
  if (capacity < 4) {
    return {
      minSafeDelay: accessOrder === 'read-before-write' ? 1 : 0,
      maxSafeDelay: Math.max(1, capacity - 1),
      cubicMinSafeDelay: 2,
      cubicMaxSafeDelay: Math.max(1, capacity - 2),
      guardSamples: 4,
    };
  }
  if (accessOrder === 'read-before-write') {
    return {
      minSafeDelay: 1,
      maxSafeDelay: capacity - 1,
      cubicMinSafeDelay: 2,
      cubicMaxSafeDelay: capacity - 2,
      guardSamples: 4,
    };
  }
  return {
    minSafeDelay: 0,
    maxSafeDelay: capacity - 1,
    cubicMinSafeDelay: 1,
    cubicMaxSafeDelay: capacity - 2,
    guardSamples: 4,
  };
}

export function clampDelaySamples(
  requestedDelay: number,
  capacity: number,
  accessOrder: BufferAccessOrder = 'read-before-write',
): { effectiveDelay: number; clamped: boolean } {
  const bounds = getDelayBounds(capacity, accessOrder);
  if (!Number.isFinite(requestedDelay)) {
    return { effectiveDelay: bounds.minSafeDelay, clamped: true };
  }
  if (requestedDelay < bounds.minSafeDelay) {
    return { effectiveDelay: bounds.minSafeDelay, clamped: true };
  }
  if (requestedDelay > bounds.maxSafeDelay) {
    return { effectiveDelay: bounds.maxSafeDelay, clamped: true };
  }
  return { effectiveDelay: requestedDelay, clamped: false };
}

/**
 * Exact 2-point linear interpolation on circular buffer `buf` at `ptr - delaySamples`.
 */
export function readDelayLinear(
  buffer: Float32Array,
  writePtr: number,
  delaySamples: number,
  accessOrder: BufferAccessOrder = 'read-before-write',
): number {
  const len = buffer.length;
  if (len === 0) return 0;
  const { effectiveDelay } = clampDelaySamples(delaySamples, len, accessOrder);

  let readPtr = writePtr - effectiveDelay;
  if (readPtr < 0) readPtr += len;
  if (readPtr >= len) readPtr -= len;

  const idx = Math.floor(readPtr);
  const frac = readPtr - idx;
  const i1 = idx >= len ? idx - len : idx;
  if (frac === 0) return buffer[i1];

  const i2 = i1 + 1 >= len ? 0 : i1 + 1;
  return buffer[i1] + frac * (buffer[i2] - buffer[i1]);
}

/**
 * Safe 4-point Cubic Hermite / Catmull-Rom interpolation on circular buffer `buf`.
 * Automatically falls back to Linear when `delaySamples` lies in the boundary margin
 * (`[1, 2)` or `(len-2, len-1]` for read-before-write; `[0, 1)` or `(len-2, len-1]`
 * for write-before-read), guaranteeing zero stale/unwritten reads.
 */
export function readDelayCubicSafe(
  buffer: Float32Array,
  writePtr: number,
  delaySamples: number,
  accessOrder: BufferAccessOrder = 'read-before-write',
): number {
  const len = buffer.length;
  if (len === 0) return 0;
  const bounds = getDelayBounds(len, accessOrder);
  const { effectiveDelay } = clampDelaySamples(delaySamples, len, accessOrder);

  let readPtr = writePtr - effectiveDelay;
  if (readPtr < 0) readPtr += len;
  if (readPtr >= len) readPtr -= len;

  const idx = Math.floor(readPtr);
  const frac = readPtr - idx;
  const i1 = idx >= len ? idx - len : idx;
  if (frac === 0) return buffer[i1];

  // Explicit boundary fallback to Linear when 4-point stencil would touch writePtr or stale wrap
  if (effectiveDelay < bounds.cubicMinSafeDelay || effectiveDelay > bounds.cubicMaxSafeDelay) {
    const i2 = i1 + 1 >= len ? 0 : i1 + 1;
    return buffer[i1] + frac * (buffer[i2] - buffer[i1]);
  }

  const i0 = i1 === 0 ? len - 1 : i1 - 1;
  const i2 = i1 + 1 >= len ? 0 : i1 + 1;
  const i3 = i2 + 1 >= len ? 0 : i2 + 1;

  const y0 = buffer[i0];
  const y1 = buffer[i1];
  const y2 = buffer[i2];
  const y3 = buffer[i3];

  const a = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
  const b = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
  const c = -0.5 * y0 + 0.5 * y2;
  const d = y1;

  return ((a * frac + b) * frac + c) * frac + d;
}

/**
 * Analytical frequency response H(e^{j*omega}) of the fractional delay kernel
 * for delay `D = k + frac` (where `frac in [0, 1)` represents delay offset toward older sample):
 *
 * Notice in our circular buffer indexing:
 *   readPtr = writePtr - (k + frac) = (writePtr - k - 1) + (1 - frac)
 *   Let mu = 1 - frac in (0, 1].
 *   - Linear: y(mu) = (1 - mu) * x[n - k - 1] + mu * x[n - k]
 *             = frac * x[n - k - 1] + (1 - frac) * x[n - k]
 *   - Catmull-Rom: weights on [x[n-k-2], x[n-k-1], x[n-k], x[n-k+1]] evaluated at mu = 1 - frac.
 */
export function getInterpolatorKernelWeights(
  mode: InterpolationMode,
  fracDelay: number,
): { offsetsFromBaseK: number[]; weights: number[] } {
  const f = fracDelay - Math.floor(fracDelay);
  if (f === 0) {
    return { offsetsFromBaseK: [0], weights: [1] };
  }
  const mu = 1 - f;
  if (mode === 'linear') {
    // x[n - k] weight = mu = 1 - f; x[n - k - 1] weight = 1 - mu = f
    return {
      offsetsFromBaseK: [0, 1],
      weights: [mu, 1 - mu],
    };
  }
  // Catmull-Rom evaluated at mu = 1 - f on y0=x[n-k-2], y1=x[n-k-1], y2=x[n-k], y3=x[n-k+1]
  const mu2 = mu * mu;
  const mu3 = mu2 * mu;
  const w0 = -0.5 * mu3 + mu2 - 0.5 * mu; // offset k + 2
  const w1 = 1.5 * mu3 - 2.5 * mu2 + 1.0; // offset k + 1
  const w2 = -1.5 * mu3 + 2.0 * mu2 + 0.5 * mu; // offset k
  const w3 = 0.5 * mu3 - 0.5 * mu2; // offset k - 1
  return {
    offsetsFromBaseK: [-1, 0, 1, 2],
    weights: [w3, w2, w1, w0],
  };
}

export interface InterpolatorCharacterization {
  mode: InterpolationMode;
  fracDelay: number;
  maxMagnitude: number;
  minMagnitude: number;
  magnitudeAtQuarterNyquist: number;
  magnitudeAtHalfNyquist: number;
  magnitudeAtThreeQuarterNyquist: number;
  phaseDelayErrorAtQuarterNyquist: number;
  exceedsUnityGain: boolean;
}

/**
 * Characterizes magnitude response, peak gain (>1 detection!), and phase-delay error
 * across omega in (0, pi * 0.95] for a given interpolation mode and fractional delay.
 */
export function characterizeInterpolator(
  mode: InterpolationMode,
  fracDelay: number,
  numFreqPoints = 256,
): InterpolatorCharacterization {
  const { offsetsFromBaseK, weights } = getInterpolatorKernelWeights(mode, fracDelay);
  const f = fracDelay - Math.floor(fracDelay);

  let maxMag = 0;
  let minMag = Infinity;

  const evalAt = (normFreq: number) => {
    // normFreq in (0, 1] where 1.0 = Nyquist (omega = pi)
    const omega = normFreq * Math.PI;
    let re = 0;
    let im = 0;
    for (let i = 0; i < offsetsFromBaseK.length; i++) {
      const ang = -omega * offsetsFromBaseK[i];
      re += weights[i] * Math.cos(ang);
      im += weights[i] * Math.sin(ang);
    }
    const mag = Math.hypot(re, im);
    // Relative phase vs ideal e^{-j*omega*f}: H(w) * e^{+j*omega*f}
    const idealRe = Math.cos(omega * f);
    const idealIm = Math.sin(omega * f);
    const errRe = re * idealRe - im * idealIm;
    const errIm = re * idealIm + im * idealRe;
    const phaseErr = Math.atan2(errIm, errRe);
    const phaseDelayErr = omega > 1e-9 ? -phaseErr / omega : 0;
    return { mag, phaseDelayErr };
  };

  for (let i = 0; i <= numFreqPoints; i++) {
    const nf = (i / numFreqPoints) * 0.98;
    const { mag } = evalAt(nf);
    if (mag > maxMag) maxMag = mag;
    if (mag < minMag) minMag = mag;
  }

  const q1 = evalAt(0.25);
  const q2 = evalAt(0.5);
  const q3 = evalAt(0.75);

  return {
    mode,
    fracDelay: f,
    maxMagnitude: Number(maxMag.toFixed(6)),
    minMagnitude: Number(minMag.toFixed(6)),
    magnitudeAtQuarterNyquist: Number(q1.mag.toFixed(6)),
    magnitudeAtHalfNyquist: Number(q2.mag.toFixed(6)),
    magnitudeAtThreeQuarterNyquist: Number(q3.mag.toFixed(6)),
    phaseDelayErrorAtQuarterNyquist: Number(q1.phaseDelayErr.toFixed(6)),
    exceedsUnityGain: maxMag > 1.00001,
  };
}

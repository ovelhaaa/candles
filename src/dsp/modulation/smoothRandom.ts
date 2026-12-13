/**
 * Deterministic Smooth Random Modulation Generator — Candles M3.4 (Part D: M3.4.18–M3.4.21)
 *
 * Pure TypeScript, zero React/DOM/WebAudio dependencies, ZERO Math.random(), zero steady-state allocations.
 *
 * Mathematical properties:
 *   - Explicit deterministic per-line 32-bit PRNG (SplitMix32 / Mulberry32) derived from `modSeed` and `lineIndex`.
 *   - Generates strictly bounded targets T_k in [-1, +1] at deterministic target interval 1 / rateHz.
 *   - Smoothly interpolates from previous target T_{k-1} to next target T_k using selectable C^1/C^2 curves:
 *       * `smoothstep`:   s(u) = 3u^2 - 2u^3          -> max |s'(u)| = 1.5,  C^1 continuous, zero overshoot, 0 trig!
 *       * `cubicHermite`: s(u) = 6u^5 - 15u^4 + 10u^3 -> max |s'(u)| = 1.875, C^2 continuous, zero overshoot, 0 trig!
 *       * `raisedCosine`: s(u) = 0.5 - 0.5*cos(pi*u)  -> max |s'(u)| = pi/2 ≈ 1.5708, C^1 continuous, via LUT (0 trig!)
 *       * `linear`:       s(u) = u                    -> max |s'(u)| = 1.0,  C^0 continuous (lowest peak velocity)
 *   - Strict excursion bound: |q[n]| <= 1.0 ALWAYS (convex combination of T_{k-1}, T_k in [-1, 1]!).
 *   - Strict analytical velocity bound:
 *       max |dq/dt| <= 2 * maxSlope(curve) * rateHz  (since |T_k - T_{k-1}| <= 2)
 *       => max |dm_i/dn| <= depthSamples * 2 * maxSlope(curve) * (rateHz / sampleRate)
 */

import { lookupCosineNormPhase } from './oscillators';
import type { SmoothRandomCurveName } from './types';

export const SMOOTH_RANDOM_CURVE_INDEX: Record<SmoothRandomCurveName, number> = {
  smoothstep: 0,
  raisedCosine: 1,
  cubicHermite: 2,
  linear: 3,
};

/**
 * Maximum derivative sup_{u in [0,1]} |s'(u)| of the unit-interval easing curve.
 */
export function getSmoothRandomCurveMaxSlope(curve: SmoothRandomCurveName): number {
  switch (curve) {
    case 'linear':
      return 1.0;
    case 'smoothstep':
      return 1.5;
    case 'raisedCosine':
      return Math.PI * 0.5;
    case 'cubicHermite':
      return 1.875;
    default:
      return 1.5;
  }
}

/**
 * Deterministic 32-bit PRNG step (Mulberry32 / SplitMix32 hybrid) — ZERO Math.random()!
 * Mutates `stateArr[lineIdx]` in-place and returns a deterministic float in [-1, +1].
 */
export function nextDeterministicBipolar(stateArr: Uint32Array, lineIdx: number): number {
  let z = (stateArr[lineIdx] + 0x9e3779b9) >>> 0;
  stateArr[lineIdx] = z;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  z = (z ^ (z >>> 16)) >>> 0;
  // Map [0, 2^32 - 1] cleanly into [-1, +1]
  return (z / 4294967295) * 2.0 - 1.0;
}

/**
 * Derives a deterministic, non-zero per-line initial PRNG state from master seed and line index.
 */
export function deriveLinePrngSeed(masterSeed: number, lineIndex: number): number {
  let h = ((Math.trunc(masterSeed) ^ Math.imul(lineIndex + 1, 0x9e3779b1)) >>> 0) || 1;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h === 0 ? 0x6d2b79f5 : h;
}

/**
 * Evaluates unit-interval easing curve s(u) in [0, 1] for u in [0, 1], with ZERO transcendentals!
 */
export function evaluateSmoothCurve(u: number, curveIndex: number): number {
  const t = u <= 0 ? 0 : u >= 1 ? 1 : u;
  if (curveIndex === 0) {
    // smoothstep: 3t^2 - 2t^3 (C^1, max slope 1.5, zero trig)
    return t * t * (3.0 - 2.0 * t);
  }
  if (curveIndex === 1) {
    // raisedCosine: 0.5 - 0.5 * cos(pi * t) via zero-trig LUT (phaseNorm = 0.5 * t)
    return 0.5 - 0.5 * lookupCosineNormPhase(0.5 * t);
  }
  if (curveIndex === 2) {
    // quintic C^2 Hermite: 6t^5 - 15t^4 + 10t^3 (C^2 smooth acceleration, zero trig)
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  }
  return t;
}

/**
 * Initializes SoA TypedArray state for a smooth random modulator line with deterministic seed
 * and initial phase offset so lines start decorrelated at t = 0.
 */
export function initSmoothRandomLineState(
  prngStateArr: Uint32Array,
  startValArr: Float64Array,
  targetValArr: Float64Array,
  stepPosArr: Float64Array,
  lineIdx: number,
  seed: number,
  initialPhaseNorm: number,
): void {
  prngStateArr[lineIdx] = deriveLinePrngSeed(seed, lineIndexOffset(lineIdx));
  startValArr[lineIdx] = nextDeterministicBipolar(prngStateArr, lineIdx);
  targetValArr[lineIdx] = nextDeterministicBipolar(prngStateArr, lineIdx);
  let p = initialPhaseNorm - Math.floor(initialPhaseNorm);
  if (p < 0) p += 1;
  stepPosArr[lineIdx] = p;
}

function lineIndexOffset(lineIdx: number): number {
  return Math.max(0, Math.trunc(lineIdx));
}

/**
 * Advances one smooth random line by one sample in-place (ZERO allocations, ZERO trig)
 * and returns a strictly bounded smooth excursion q[n] in [-1, +1].
 */
export function stepSmoothRandomLine(
  prngStateArr: Uint32Array,
  startValArr: Float64Array,
  targetValArr: Float64Array,
  stepPosArr: Float64Array,
  stepIncArr: Float64Array,
  lineIdx: number,
  curveIndex = 0,
): number {
  const pos = stepPosArr[lineIdx];
  const s = evaluateSmoothCurve(pos, curveIndex);
  const startV = startValArr[lineIdx];
  const targV = targetValArr[lineIdx];
  const out = startV + s * (targV - startV);

  let nextPos = pos + stepIncArr[lineIdx];
  if (nextPos >= 1.0) {
    // Advance target deterministically (handle rare high-rate wrap cleanly)
    const wraps = Math.floor(nextPos);
    nextPos -= wraps;
    for (let w = 0; w < wraps; w++) {
      startValArr[lineIdx] = targetValArr[lineIdx];
      targetValArr[lineIdx] = nextDeterministicBipolar(prngStateArr, lineIdx);
    }
  }
  stepPosArr[lineIdx] = nextPos;
  return out;
}

/**
 * Computes the strict analytical peak velocity (samples/sample) and RMS velocity estimate
 * for a smooth random modulator.
 */
export function estimateSmoothRandomVelocity(
  depthSamples: number,
  rateHz: number,
  sampleRate: number,
  curve: SmoothRandomCurveName = 'smoothstep',
): {
  peakVelocitySamplesPerSample: number;
  rmsVelocitySamplesPerSample: number;
} {
  const maxSlope = getSmoothRandomCurveMaxSlope(curve);
  const rateNorm = Math.max(0, rateHz) / Math.max(1, sampleRate);
  // Worst-case jump |T_k - T_{k-1}| = 2 (from -1 to +1)
  const peakVelocitySamplesPerSample = Math.abs(depthSamples) * 2.0 * maxSlope * rateNorm;
  // For uniform T_k in [-1, 1], E[(T_k - T_{k-1})^2] = 2/3, and for smoothstep E[s'(u)^2] = 1.2
  // => RMS(dq/du) = sqrt((2/3) * 1.2) ≈ 0.8944
  const curveRmsSlopeSq =
    curve === 'linear' ? 1.0 : curve === 'raisedCosine' ? (Math.PI * Math.PI) / 8 : curve === 'cubicHermite' ? 10 / 7 : 1.2;
  const rmsVelocitySamplesPerSample =
    Math.abs(depthSamples) * Math.sqrt((2 / 3) * curveRmsSlopeSq) * rateNorm;
  return { peakVelocitySamplesPerSample, rmsVelocitySamplesPerSample };
}

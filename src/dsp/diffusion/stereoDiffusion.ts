/**
 * Stereo Diffusion Building Blocks & 2x2 Stereo Decorrelation Analyzer — Candles M3.1 (M3.1.13 & M3.1.14)
 *
 * Implements:
 *   1. Orthogonal Stereo Rotation Matrix (exact lossless energy preservation: L^2 + R^2 invariant):
 *        yL = cos(theta) * xL - sin(theta) * xR
 *        yR = sin(theta) * xL + cos(theta) * xR
 *   2. Six canonical Stereo Diffusion architectures:
 *        - `dualMono`           : identical L/R cascades (baseline correlation = +1.0)
 *        - `distinctGains`      : same delays, opposite/asymmetric gain polarity between L and R
 *        - `distinctDelays`     : distinct prime/decorrelated delay lengths for L and R
 *        - `independentMod`     : independent quadrature LFO phases on L and R modulated cascades
 *        - `crossDiffusion`     : inter-stage orthogonal cross-coupling between L and R cascades
 *        - `orthogonalRotation` : multi-stage all-pass cascade interleaved with orthogonal rotations
 *   3. Comprehensive 2x2 Stereo Qualification Evaluator:
 *        - LL, LR, RL, RR impulse energies & crosstalk
 *        - Zero-lag & peak cross-correlation / IACC (Early 0–80ms, Late 80–500ms)
 *        - Mono-sum compatibility (energy retention ratio `E(L+R) / (E(L)+E(R))` & dB drop)
 *        - Testable across mono, L-only, R-only, anti-phase (L = -R), and independent stereo inputs.
 */

import { generateCoefficientPattern, CoefficientPattern } from './coefficientPatterns';
import {
  DelayDistributionStrategy,
  generateDelayDistribution,
} from './delayDistribution';
import { computeSignalEnergy, simulateCascadeAllpassRef } from './allpassMath';
import { simulateModulatedAllpassRef } from './modAllpass';

export type StereoDiffusionMode =
  | 'dualMono'
  | 'distinctGains'
  | 'distinctDelays'
  | 'independentMod'
  | 'crossDiffusion'
  | 'orthogonalRotation';

export interface StereoDiffuserConfig {
  mode: StereoDiffusionMode;
  stages: number;
  sampleRate: number;
  strategy: DelayDistributionStrategy;
  minDelayMs: number;
  maxDelayMs: number;
  pattern: CoefficientPattern;
  baseGain: number;
  seed?: number;
  /** Rotation angle in degrees for crossDiffusion / orthogonalRotation (default 35 deg) */
  rotationDeg?: number;
  /** Optional modulation for independentMod mode */
  modRateHz?: number;
  modDepthMs?: number;
}

export interface StereoRenderOutput {
  left: Float32Array;
  right: Float32Array;
  delaysSamplesL: number[];
  delaysSamplesR: number[];
  gainsL: number[];
  gainsR: number[];
  totalDelayBytesF32: number;
}

export interface StereoQualificationReport {
  mode: StereoDiffusionMode;
  inputKind: 'mono' | 'leftOnly' | 'rightOnly' | 'antiPhase' | 'independentStereo';
  energyL: number;
  energyR: number;
  totalOutputEnergy: number;
  totalInputEnergy: number;
  energyConservationRatio: number;
  lrBalanceDb: number;
  zeroLagCorrelation: number;
  earlyIacc: number;
  lateIacc: number;
  monoSumRetentionRatio: number;
  monoSumDropDb: number;
  crosstalkLrDb: number | null;
  crosstalkRlDb: number | null;
}

export function applyOrthogonalRotation(
  xL: number,
  xR: number,
  thetaRad: number,
): [number, number] {
  const c = Math.cos(thetaRad);
  const s = Math.sin(thetaRad);
  return [c * xL - s * xR, s * xL + c * xR];
}

/**
 * Computes exact normalized Pearson correlation between two equal-length buffers.
 */
export function computeCorrelation(a: Float32Array, b: Float32Array, start = 0, end = a.length): number {
  const lo = Math.max(0, start);
  const hi = Math.min(a.length, b.length, end);
  if (hi <= lo) return 0;
  let num = 0;
  let eA = 0;
  let eB = 0;
  for (let i = lo; i < hi; i++) {
    num += a[i] * b[i];
    eA += a[i] * a[i];
    eB += b[i] * b[i];
  }
  const denom = Math.sqrt(eA * eB);
  return denom > 1e-18 ? Math.max(-1, Math.min(1, num / denom)) : 0;
}

/**
 * Computes IACC (max |normalized cross-correlation| over +-1 ms interaural lag window).
 */
export function computeIaccWindow(
  l: Float32Array,
  r: Float32Array,
  sampleRate: number,
  startMs: number,
  endMs: number,
): number {
  const lo = Math.max(0, Math.round((startMs / 1000) * sampleRate));
  const hi = Math.min(l.length, r.length, Math.round((endMs / 1000) * sampleRate));
  const maxLag = Math.max(1, Math.round(0.001 * sampleRate));
  if (hi - lo <= maxLag * 2) return Math.abs(computeCorrelation(l, r, lo, hi));

  let eL = 0;
  let eR = 0;
  for (let i = lo; i < hi; i++) {
    eL += l[i] * l[i];
    eR += r[i] * r[i];
  }
  const denom = Math.sqrt(eL * eR);
  if (denom < 1e-18) return 0;

  let maxAbs = 0;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let sum = 0;
    const iStart = Math.max(lo, lo - lag);
    const iEnd = Math.min(hi, hi - lag);
    for (let i = iStart; i < iEnd; i++) {
      sum += l[i] * r[i + lag];
    }
    const c = Math.abs(sum) / denom;
    if (c > maxAbs) maxAbs = c;
  }
  return Math.min(1, maxAbs);
}

/**
 * Renders any of the 6 canonical stereo diffusion architectures deterministically.
 */
export function renderStereoDiffuser(
  inL: Float32Array,
  inR: Float32Array,
  config: StereoDiffuserConfig,
): StereoRenderOutput {
  const n = Math.min(inL.length, inR.length);
  const seed = config.seed ?? 1337;
  const distL = generateDelayDistribution({
    strategy: config.strategy,
    stages: config.stages,
    sampleRate: config.sampleRate,
    minDelayMs: config.minDelayMs,
    maxDelayMs: config.maxDelayMs,
    seed,
    channelOffset: 0,
  });

  const needDistinctR =
    config.mode === 'distinctDelays' ||
    config.mode === 'crossDiffusion' ||
    config.mode === 'orthogonalRotation' ||
    config.mode === 'independentMod';

  const distR = needDistinctR
    ? generateDelayDistribution({
        strategy: config.strategy === 'linear' || config.strategy === 'geometric' ? 'primeOriented' : config.strategy,
        stages: config.stages,
        sampleRate: config.sampleRate,
        minDelayMs: config.minDelayMs * 1.07,
        maxDelayMs: config.maxDelayMs * 1.11,
        seed: seed + 104729,
        channelOffset: 3,
      })
    : distL;

  const coeffL = generateCoefficientPattern({
    pattern: config.pattern,
    stages: config.stages,
    baseGain: config.baseGain,
  });
  const coeffR =
    config.mode === 'distinctGains'
      ? generateCoefficientPattern({
          pattern: config.pattern === 'allPositive' ? 'allNegative' : 'alternating',
          stages: config.stages,
          baseGain: config.baseGain * 0.94,
        })
      : coeffL;

  const dL = distL.effectiveSamples;
  const dR = distR.effectiveSamples;
  const gL = coeffL.gains;
  const gR = coeffR.gains;

  let outL: Float64Array;
  let outR: Float64Array;

  if (config.mode === 'independentMod') {
    let sigL: Float64Array = Float64Array.from(inL.subarray(0, n));
    let sigR: Float64Array = Float64Array.from(inR.subarray(0, n));
    const rate = config.modRateHz ?? 0.65;
    const depth = config.modDepthMs ?? 0.8;
    for (let s = 0; s < config.stages; s++) {
      sigL = simulateModulatedAllpassRef(sigL, {
        delayMs: (dL[s] / config.sampleRate) * 1000,
        gain: gL[s],
        modRateHz: rate * (1 + s * 0.13),
        modDepthMs: depth,
        initialPhaseRad: (s * Math.PI) / 2,
        interpolationMode: 'cubic',
        sampleRate: config.sampleRate,
      }).output;
      sigR = simulateModulatedAllpassRef(sigR, {
        delayMs: (dR[s] / config.sampleRate) * 1000,
        gain: gR[s],
        modRateHz: rate * (1.17 + s * 0.11),
        modDepthMs: depth,
        initialPhaseRad: (s * Math.PI) / 2 + Math.PI * 0.5,
        interpolationMode: 'cubic',
        sampleRate: config.sampleRate,
      }).output;
    }
    outL = sigL;
    outR = sigR;
  } else if (config.mode === 'crossDiffusion' || config.mode === 'orthogonalRotation') {
    // Stage-by-stage all-pass cascade interleaved with exact lossless orthogonal rotation
    const thetaRad = (((config.rotationDeg ?? 35) * Math.PI) / 180) * (config.mode === 'crossDiffusion' ? 0.6 : 1.0);
    const cosT = Math.cos(thetaRad);
    const sinT = Math.sin(thetaRad);
    let sigL: Float64Array = Float64Array.from(inL.subarray(0, n));
    let sigR: Float64Array = Float64Array.from(inR.subarray(0, n));

    for (let s = 0; s < config.stages; s++) {
      sigL = simulateCascadeAllpassRef(sigL, [dL[s]], [gL[s]]);
      sigR = simulateCascadeAllpassRef(sigR, [dR[s]], [gR[s]]);
      // Alternate rotation direction per stage so stereo image stays centered on average
      const sign = s % 2 === 0 ? 1 : -1;
      const sT = sign * sinT;
      for (let i = 0; i < n; i++) {
        const l = sigL[i];
        const r = sigR[i];
        sigL[i] = cosT * l - sT * r;
        sigR[i] = sT * l + cosT * r;
      }
    }
    outL = sigL;
    outR = sigR;
  } else {
    // dualMono, distinctGains, distinctDelays
    outL = simulateCascadeAllpassRef(inL.subarray(0, n), dL, gL);
    outR = simulateCascadeAllpassRef(inR.subarray(0, n), dR, gR);
  }

  const totalDelayBytesF32 =
    dL.reduce((s, d) => s + (d + 8) * 4, 0) + dR.reduce((s, d) => s + (d + 8) * 4, 0);

  return {
    left: Float32Array.from(outL),
    right: Float32Array.from(outR),
    delaysSamplesL: dL,
    delaysSamplesR: dR,
    gainsL: gL,
    gainsR: gR,
    totalDelayBytesF32,
  };
}

/**
 * Evaluates stereo energy conservation, IACC, correlation, crosstalk, and mono compatibility.
 */
export function evaluateStereoQualification(
  inL: Float32Array,
  inR: Float32Array,
  outL: Float32Array,
  outR: Float32Array,
  sampleRate: number,
  mode: StereoDiffusionMode,
  inputKind: StereoQualificationReport['inputKind'],
): StereoQualificationReport {
  const n = Math.min(inL.length, inR.length, outL.length, outR.length);
  const inEnergy = computeSignalEnergy(inL.subarray(0, n)) + computeSignalEnergy(inR.subarray(0, n));
  const energyL = computeSignalEnergy(outL.subarray(0, n));
  const energyR = computeSignalEnergy(outR.subarray(0, n));
  const totalOutputEnergy = energyL + energyR;

  let monoSumEnergy = 0;
  for (let i = 0; i < n; i++) {
    const m = (outL[i] + outR[i]) * Math.SQRT1_2;
    monoSumEnergy += m * m;
  }
  // Mono-sum retention ratio: 1.0 = fully correlated (+3 dB sum normalized), 0.5 = perfectly decorrelated, 0 = full cancellation
  const monoSumRetentionRatio =
    totalOutputEnergy > 1e-18 ? monoSumEnergy / totalOutputEnergy : 0;
  const monoSumDropDb =
    monoSumRetentionRatio > 1e-12 ? 10 * Math.log10(monoSumRetentionRatio) : -120;

  const lrBalanceDb =
    energyL > 1e-18 && energyR > 1e-18 ? 10 * Math.log10(energyL / energyR) : 0;

  const zeroLagCorrelation = computeCorrelation(outL, outR, 0, n);
  const earlyIacc = computeIaccWindow(outL, outR, sampleRate, 0, 80);
  const lateIacc = computeIaccWindow(outL, outR, sampleRate, 80, Math.min(500, (n / sampleRate) * 1000));

  const crosstalkLrDb =
    inputKind === 'leftOnly' && energyL > 1e-18
      ? Number((10 * Math.log10(Math.max(1e-18, energyR) / energyL)).toFixed(3))
      : null;
  const crosstalkRlDb =
    inputKind === 'rightOnly' && energyR > 1e-18
      ? Number((10 * Math.log10(Math.max(1e-18, energyL) / energyR)).toFixed(3))
      : null;

  return {
    mode,
    inputKind,
    energyL: Number(energyL.toFixed(6)),
    energyR: Number(energyR.toFixed(6)),
    totalOutputEnergy: Number(totalOutputEnergy.toFixed(6)),
    totalInputEnergy: Number(inEnergy.toFixed(6)),
    energyConservationRatio:
      inEnergy > 1e-18 ? Number((totalOutputEnergy / inEnergy).toFixed(6)) : 0,
    lrBalanceDb: Number(lrBalanceDb.toFixed(4)),
    zeroLagCorrelation: Number(zeroLagCorrelation.toFixed(5)),
    earlyIacc: Number(earlyIacc.toFixed(5)),
    lateIacc: Number(lateIacc.toFixed(5)),
    monoSumRetentionRatio: Number(monoSumRetentionRatio.toFixed(5)),
    monoSumDropDb: Number(monoSumDropDb.toFixed(3)),
    crosstalkLrDb,
    crosstalkRlDb,
  };
}

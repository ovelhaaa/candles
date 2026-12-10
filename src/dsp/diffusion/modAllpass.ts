/**
 * Modulated All-Pass & Decorrelated Multi-Stage LFO Support — Candles M3.1 (M3.1.10–M3.1.12)
 *
 * Implements:
 *   - Decorrelated multi-stage LFO rate & initial-phase allocation:
 *       * `independent`  : explicit distinct rates & phases
 *       * `quadrature`   : 90° phase offsets (0, pi/2, pi, 3pi/2, ...)
 *       * `alternating`  : alternating polarity / 180° phase flips
 *       * `seeded`       : deterministic PRNG phase & slight rate spread
 *       * `rateSpread`   : incommensurate irrational-ratio LFO rate ratios to prevent beating
 *   - Pre-allocated headroom calculation for fractional delay excursion
 *     (baseDelaySamples + depthSamples + cubic guard margin >= 4 samples, min read >= 1.0)
 *   - Independent linear vs cubic (4-point Hermite / Catmull-Rom) fractional-delay reference
 *     simulation for LTV modulated all-pass qualification across multiple initial phases/seeds.
 */

import { createSeededPrng } from './delayDistribution';
import { clampAllpassGain } from './coefficientPatterns';
import { computeCrestFactor, computeSignalEnergy } from './allpassMath';

export type LfoDecorrelationMode =
  | 'independent'
  | 'quadrature'
  | 'alternating'
  | 'seeded'
  | 'rateSpread';

export type ModInterpolationMode = 'linear' | 'cubic';

export interface StageLfoParams {
  stageIndex: number;
  rateHz: number;
  depthMs: number;
  phaseRadL: number;
  phaseRadR: number;
}

export interface ModulatedAllpassConfig {
  delayMs: number;
  gain: number;
  modRateHz: number;
  modDepthMs: number;
  initialPhaseRad?: number;
  interpolationMode?: ModInterpolationMode;
  sampleRate: number;
}

export interface ModulatedExcursionBounds {
  baseDelaySamples: number;
  requestedDepthSamples: number;
  effectiveDepthSamples: number;
  minDelaySamples: number;
  maxDelaySamples: number;
  requiredCapacitySamples: number;
  depthClampedToPreventUnderflow: boolean;
}

/**
 * Generates decorrelated per-stage LFO rates and L/R stereo phases so multi-stage modulated
 * diffusers avoid synchronized pitch-warble ("seasick" coherent beating).
 */
export function generateDecorrelatedLfoStages(params: {
  stages: number;
  baseRateHz: number;
  baseDepthMs: number;
  mode: LfoDecorrelationMode;
  seed?: number;
  stereoPhaseOffsetRad?: number;
}): StageLfoParams[] {
  const n = Math.max(1, Math.min(16, Math.trunc(params.stages)));
  const baseRate = Math.max(0.02, Math.min(10, params.baseRateHz));
  const baseDepth = Math.max(0, Math.min(10, params.baseDepthMs));
  const stereoOffset = params.stereoPhaseOffsetRad ?? Math.PI * 0.5;
  const rand = createSeededPrng(params.seed ?? 4242);

  // Irrational-inspired ratios minimizing low-order beating across up to 8 stages
  const spreadRatios = [1.0, 1.173, 0.841, 1.329, 0.737, 1.487, 0.919, 1.241];

  const out: StageLfoParams[] = [];
  for (let i = 0; i < n; i++) {
    let rateHz = baseRate;
    let phaseL = 0;
    let phaseR = stereoOffset;

    if (params.mode === 'quadrature') {
      phaseL = (i * Math.PI * 0.5) % (2 * Math.PI);
      phaseR = (phaseL + stereoOffset) % (2 * Math.PI);
      rateHz = baseRate * (1 + (i % 4) * 0.03);
    } else if (params.mode === 'alternating') {
      phaseL = (i % 2) * Math.PI;
      phaseR = (phaseL + stereoOffset) % (2 * Math.PI);
      rateHz = baseRate * (i % 2 === 0 ? 1.0 : 1.07);
    } else if (params.mode === 'seeded') {
      phaseL = rand() * 2 * Math.PI;
      phaseR = (phaseL + stereoOffset + (rand() - 0.5) * 0.4) % (2 * Math.PI);
      rateHz = baseRate * (0.78 + rand() * 0.48);
    } else if (params.mode === 'rateSpread') {
      const ratio = spreadRatios[i % spreadRatios.length];
      rateHz = baseRate * ratio;
      phaseL = (i * 1.6180339887 * Math.PI) % (2 * Math.PI);
      phaseR = (phaseL + stereoOffset) % (2 * Math.PI);
    } else {
      // independent
      rateHz = baseRate * spreadRatios[i % spreadRatios.length];
      phaseL = (i * (2 * Math.PI)) / n;
      phaseR = (phaseL + stereoOffset) % (2 * Math.PI);
    }

    out.push({
      stageIndex: i,
      rateHz: Number(rateHz.toFixed(5)),
      depthMs: baseDepth,
      phaseRadL: Number(phaseL.toFixed(5)),
      phaseRadR: Number(phaseR.toFixed(5)),
    });
  }
  return out;
}

/**
 * Computes exact pre-allocated buffer headroom for a modulated all-pass so runtime
 * modulation NEVER underflows (< 1.0 sample) and NEVER overflows or triggers allocations!
 */
export function computeModulatedExcursionBounds(
  delayMs: number,
  depthMs: number,
  sampleRate: number,
  maxAllowedDelayMs = 200,
): ModulatedExcursionBounds {
  const sr = Math.max(8000, sampleRate);
  const baseDelaySamples = Math.max(2, (Math.max(0.2, delayMs) * sr) / 1000);
  const requestedDepthSamples = Math.max(0, (Math.max(0, depthMs) * sr) / 1000);
  // Keep delay >= 1.5 samples so cubic interpolation always remains strictly causal (>= 1 sample)
  const maxSafeDepth = Math.max(0, baseDelaySamples - 1.5);
  const effectiveDepthSamples = Math.min(requestedDepthSamples, maxSafeDepth);
  const minDelaySamples = baseDelaySamples - effectiveDepthSamples;
  const maxDelaySamples = baseDelaySamples + effectiveDepthSamples;

  const maxCapBase = Math.ceil(((maxAllowedDelayMs + Math.max(depthMs, 10)) * sr) / 1000);
  const requiredCapacitySamples = Math.max(
    Math.ceil(maxDelaySamples) + 16,
    Math.min(maxCapBase + 16, Math.ceil(maxDelaySamples) + 256),
  );

  return {
    baseDelaySamples,
    requestedDepthSamples,
    effectiveDepthSamples,
    minDelaySamples,
    maxDelaySamples,
    requiredCapacitySamples,
    depthClampedToPreventUnderflow: requestedDepthSamples > maxSafeDepth + 1e-9,
  };
}

function readFractionalDelay(
  buf: Float64Array,
  writePtr: number,
  delaySamples: number,
  mode: ModInterpolationMode,
): number {
  const cap = buf.length;
  const clamped = Math.max(1.0, Math.min(cap - 4, delaySamples));
  const readPos = writePtr - clamped;
  const idx0 = Math.floor(readPos);
  const frac = readPos - idx0;

  const at = (idx: number) => {
    let w = idx % cap;
    if (w < 0) w += cap;
    return buf[w];
  };

  if (mode === 'linear') {
    const y0 = at(idx0);
    const y1 = at(idx0 + 1);
    return y0 + frac * (y1 - y0);
  }

  // 4-point Catmull-Rom / cubic Hermite interpolation (matches CandlesCausalExecutor cubic)
  const xm1 = at(idx0 - 1);
  const x0 = at(idx0);
  const x1 = at(idx0 + 1);
  const x2 = at(idx0 + 2);
  const c0 = x0;
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2.0 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * frac + c2) * frac + c1) * frac + c0;
}

/**
 * Independent reference LTV modulated all-pass simulator (continuous LFO phase updated once/sample).
 */
export function simulateModulatedAllpassRef(
  input: Float32Array | Float64Array,
  config: ModulatedAllpassConfig,
): {
  output: Float64Array;
  excursion: ModulatedExcursionBounds;
  minObservedDelaySamples: number;
  maxObservedDelaySamples: number;
  impulseEnergy: number;
  crestFactorLinear: number;
} {
  const sr = Math.max(8000, config.sampleRate);
  const g = clampAllpassGain(config.gain, true).value;
  const mode: ModInterpolationMode = config.interpolationMode ?? 'cubic';
  const excursion = computeModulatedExcursionBounds(config.delayMs, config.modDepthMs, sr);
  const buf = new Float64Array(excursion.requiredCapacitySamples);
  const out = new Float64Array(input.length);
  const phaseInc = (2 * Math.PI * Math.max(0, config.modRateHz)) / sr;

  let writePtr = 0;
  let phase = config.initialPhaseRad ?? 0;
  let minObs = Infinity;
  let maxObs = -Infinity;

  for (let n = 0; n < input.length; n++) {
    const modDelay = excursion.baseDelaySamples + excursion.effectiveDepthSamples * Math.sin(phase);
    if (modDelay < minObs) minObs = modDelay;
    if (modDelay > maxObs) maxObs = modDelay;

    const delayed = readFractionalDelay(buf, writePtr, modDelay, mode);
    const v = input[n] + g * delayed;
    const y = delayed - g * v;
    buf[writePtr] = v;
    writePtr = writePtr + 1 >= buf.length ? 0 : writePtr + 1;
    phase += phaseInc;
    if (phase >= 2 * Math.PI) phase -= 2 * Math.PI;
    out[n] = y;
  }

  return {
    output: out,
    excursion,
    minObservedDelaySamples: Number.isFinite(minObs) ? minObs : excursion.baseDelaySamples,
    maxObservedDelaySamples: Number.isFinite(maxObs) ? maxObs : excursion.baseDelaySamples,
    impulseEnergy: computeSignalEnergy(out),
    crestFactorLinear: computeCrestFactor(out),
  };
}

/**
 * Delay Trajectory Generator & Statistical Inspector — Candles M3.4 (M3.4.21, M3.4.60)
 *
 * Pure TypeScript, deterministic, zero React/DOM dependencies.
 * Generates exact sample-accurate per-line delay excursion trajectories delta_m_i[n]
 * matching the runtime oscillators and smooth random generators, and computes:
 *   - Per-line min/max/RMS excursion (ms)
 *   - Per-line RMS & peak instantaneous velocity (samples/sample) & ideal pitch deviation (cents)
 *   - Global excursion sum sum_i delta_m_i[n] (RMS & peak — measures net delay breathing!)
 *   - Pairwise cross-correlation matrix across active lines
 */

import { stepLutSineOscillator } from './oscillators';
import { computePitchDeviationFromVelocity } from './pitchAnalysis';
import {
  initSmoothRandomLineState,
  SMOOTH_RANDOM_CURVE_INDEX,
  stepSmoothRandomLine,
} from './smoothRandom';
import type { ModulationTrajectorySummary, ResolvedModulationPlan } from './types';

/**
 * Simulates the exact deterministic modulation trajectory of a ResolvedModulationPlan
 * over `durationSec` seconds, returning downsampled curves for inspection plus exact
 * full-rate statistics (velocity, excursion sum, pairwise correlation).
 */
export function generateModulationTrajectoryPreview(
  plan: ResolvedModulationPlan,
  durationSec = 4.0,
  maxPointsPerLine = 400,
): ModulationTrajectorySummary {
  const sr = plan.sampleRate;
  const srMs = sr / 1000;
  const n = plan.dimension;
  const totalSamples = Math.max(64, Math.round(Math.max(0.25, Math.min(20, durationSec)) * sr));
  const stride = Math.max(1, Math.floor(totalSamples / Math.max(32, maxPointsPerLine)));
  const curveIdx = SMOOTH_RANDOM_CURVE_INDEX[plan.smoothRandomCurve] ?? 0;

  // Allocate local typed arrays identical to runtime SoA layout
  const phase = new Float64Array(n);
  const phaseInc = new Float64Array(n);
  const prngState = new Uint32Array(n);
  const startVal = new Float64Array(n);
  const targetVal = new Float64Array(n);
  const stepPos = new Float64Array(n);
  const stepInc = new Float64Array(n);
  const depthMsArr = new Float64Array(n);
  const depthSampArr = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const line = plan.lines[i];
    phase[i] = line.initialPhaseNorm;
    phaseInc[i] = line.rateHz / sr;
    stepInc[i] = line.rateHz / sr;
    depthMsArr[i] = line.active ? line.depthMs : 0;
    depthSampArr[i] = line.active ? line.depthSamples : 0;
    initSmoothRandomLineState(prngState, startVal, targetVal, stepPos, i, line.seed, line.initialPhaseNorm);
  }

  const timeSec: number[] = [];
  const perLineDeltaMs: number[][] = Array.from({ length: n }, () => []);

  const minMs = new Float64Array(n).fill(Number.POSITIVE_INFINITY);
  const maxMs = new Float64Array(n).fill(Number.NEGATIVE_INFINITY);
  const sumSqMs = new Float64Array(n);
  const sumValMs = new Float64Array(n);
  const prevSamp = new Float64Array(n);
  const sumVelSq = new Float64Array(n);
  const peakVel = new Float64Array(n);

  // Pairwise covariance accumulators (upper triangle)
  const crossSum = new Float64Array(n * n);
  let sumExcursionSq = 0;
  let peakExcursionAbs = 0;

  const curDeltaMs = new Float64Array(n);

  for (let t = 0; t < totalSamples; t++) {
    let excSumMs = 0;
    for (let i = 0; i < n; i++) {
      let q = 0;
      if (plan.lines[i].active) {
        if (plan.mode === 'smoothRandom') {
          q = stepSmoothRandomLine(prngState, startVal, targetVal, stepPos, stepInc, i, curveIdx);
        } else if (plan.mode === 'sine' || plan.mode === 'multiRateSine') {
          q = stepLutSineOscillator(phase, phaseInc, i);
        }
      }
      const dMs = q * depthMsArr[i];
      const dSamp = q * depthSampArr[i];
      curDeltaMs[i] = dMs;
      excSumMs += dMs;

      if (dMs < minMs[i]) minMs[i] = dMs;
      if (dMs > maxMs[i]) maxMs[i] = dMs;
      sumSqMs[i] += dMs * dMs;
      sumValMs[i] += dMs;

      if (t > 0) {
        const vel = Math.abs(dSamp - prevSamp[i]);
        sumVelSq[i] += vel * vel;
        if (vel > peakVel[i]) peakVel[i] = vel;
      }
      prevSamp[i] = dSamp;
    }

    sumExcursionSq += excSumMs * excSumMs;
    if (Math.abs(excSumMs) > peakExcursionAbs) peakExcursionAbs = Math.abs(excSumMs);

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        crossSum[i * n + j] += curDeltaMs[i] * curDeltaMs[j];
      }
    }

    if (t % stride === 0) {
      timeSec.push(Number((t / sr).toFixed(4)));
      for (let i = 0; i < n; i++) {
        perLineDeltaMs[i].push(Number(curDeltaMs[i].toFixed(5)));
      }
    }
  }

  const perLineStats = plan.lines.map((line, i) => {
    const rmsMs = Math.sqrt(sumSqMs[i] / totalSamples);
    const rmsVel = Math.sqrt(sumVelSq[i] / Math.max(1, totalSamples - 1));
    const pVel = peakVel[i];
    const pitch = computePitchDeviationFromVelocity(pVel, rmsVel);
    return {
      lineIndex: i,
      active: line.active,
      minDeltaMs: Number((Number.isFinite(minMs[i]) ? minMs[i] : 0).toFixed(5)),
      maxDeltaMs: Number((Number.isFinite(maxMs[i]) ? maxMs[i] : 0).toFixed(5)),
      rmsDeltaMs: Number(rmsMs.toFixed(5)),
      rmsVelocity: Number(rmsVel.toFixed(8)),
      peakVelocity: Number(pVel.toFixed(8)),
      peakPitchCents: pitch.peakPitchCentsAbs,
    };
  });

  // Compute pairwise Pearson correlation across active pairs
  let maxPairCorr = 0;
  let sumAbsCorr = 0;
  let pairCount = 0;
  for (let i = 0; i < n; i++) {
    if (!plan.lines[i].active) continue;
    const meanI = sumValMs[i] / totalSamples;
    const varI = Math.max(0, sumSqMs[i] / totalSamples - meanI * meanI);
    for (let j = i + 1; j < n; j++) {
      if (!plan.lines[j].active) continue;
      const meanJ = sumValMs[j] / totalSamples;
      const varJ = Math.max(0, sumSqMs[j] / totalSamples - meanJ * meanJ);
      if (varI > 1e-16 && varJ > 1e-16) {
        const cov = crossSum[i * n + j] / totalSamples - meanI * meanJ;
        const corr = Math.max(-1, Math.min(1, cov / Math.sqrt(varI * varJ)));
        const absC = Math.abs(corr);
        if (absC > maxPairCorr) maxPairCorr = absC;
        sumAbsCorr += absC;
        pairCount++;
      }
    }
  }

  void srMs;
  return {
    source: 'THEORETICAL_PREVIEW',
    durationSec: Number((totalSamples / sr).toFixed(3)),
    sampleRate: sr,
    downsampleStride: stride,
    timeSec,
    perLineDeltaMs,
    perLineStats,
    excursionSumRmsMs: Number(Math.sqrt(sumExcursionSq / totalSamples).toFixed(5)),
    excursionSumPeakMs: Number(peakExcursionAbs.toFixed(5)),
    maxPairwiseCorrelation: Number(maxPairCorr.toFixed(4)),
    meanAbsPairwiseCorrelation: Number((pairCount > 0 ? sumAbsCorr / pairCount : 0).toFixed(4)),
  };
}

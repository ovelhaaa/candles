/**
 * Abel & Huang (2006) Normalized Echo Density (NED) & Mixing Time Estimator — Candles M1.3
 *
 * Reference:
 *   J. S. Abel and P. Huang, "A Simple, Robust Measure of Reverberation Echo Density,"
 *   Audio Engineering Society Convention 121, Paper 6985, Oct. 2006.
 *
 * Definition:
 *   For a sliding analysis window w[m] centered at sample n:
 *     sigma(n) = sqrt( sum_m w[m] * h[n + m]^2 )          (with sum_m w[m] = 1)
 *     eta(n)   = (1 / erfc(1 / sqrt(2))) * sum_m w[m] * 1(|h[n + m]| > sigma(n))
 *
 *   where erfc(1 / sqrt(2)) ≈ 0.3173105078629141 is the probability that a zero-mean
 *   Gaussian random variable exceeds one standard deviation in magnitude.
 *
 * Important properties preserved here:
 *   - Sparse isolated impulses give eta << 1.
 *   - Dense Gaussian noise converges toward eta ≈ 1.0 (and may fluctuate slightly above 1.0;
 *     we NEVER artificially cap NED at 1.0!).
 *   - Mixing time is estimated using an explicit, configurable criterion: earliest time
 *     (relative to onset) where NED >= mixingThreshold (default 0.9) and remains >= threshold
 *     for at least mixingPersistenceMs (default 20 ms).
 */

import { EchoDensityResult } from '../types';

/** Exact reference constant: erfc(1 / sqrt(2)) = P(|Z| > 1) for Z ~ N(0, 1) */
export const GAUSSIAN_EXCEEDANCE_PROB = 0.3173105078629141;

export interface EchoDensityOptions {
  windowMs?: number; // default 20 ms
  hopMs?: number; // default 2.5 ms
  maxAnalysisSec?: number; // default 2.0 s (mixing happens in early-to-mid tail)
  mixingThreshold?: number; // default 0.9
  mixingPersistenceMs?: number; // default 20 ms
  measurementValidity?: import('../types').MeasurementValidity;
  validityReasons?: string[];
}

export function analyzeEchoDensity(
  signal: Float32Array,
  sampleRate: number,
  options: EchoDensityOptions = {},
): EchoDensityResult {
  const windowMs = options.windowMs ?? 20;
  const hopMs = options.hopMs ?? 2.5;
  const maxAnalysisSec = options.maxAnalysisSec ?? Math.min(2.5, signal.length / sampleRate);
  const mixingThreshold = options.mixingThreshold ?? 0.9;
  const mixingPersistenceMs = options.mixingPersistenceMs ?? 20;

  const warnings: string[] = [];
  const n = signal.length;

  // Find onset (first sample >= 10% of peak) so pre-delay does not bias mixing time
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(signal[i]);
    if (Number.isFinite(a) && a > peak) peak = a;
  }

  if (peak < 1e-9 || n < 32) {
    return {
      windowMs,
      mixingThreshold,
      mixingPersistenceMs,
      gaussianNormalizationConstant: GAUSSIAN_EXCEEDANCE_PROB,
      measurementValidity: 'invalid',
      validityReasons: Array.from(new Set([...(options.validityReasons ?? []), 'Signal is silent or too short for echo density estimation.'])),
      timesSec: new Float32Array(0),
      ned: new Float32Array(0),
      peakNed: 0,
      meanLateNed: 0,
      mixingTimeMs: null,
      mixingConfidence: 'unreached',
      mixingDefinition: `Earliest post-onset time where NED >= ${mixingThreshold} persistently for ${mixingPersistenceMs} ms (Abel & Huang 2006, ${windowMs} ms Hann window).`,
      warnings: ['Signal is silent or too short for echo density estimation.'],
    };
  }

  let onsetIdx = 0;
  const onsetThresh = peak * 0.1;
  for (let i = 0; i < n; i++) {
    if (Math.abs(signal[i]) >= onsetThresh) {
      onsetIdx = i;
      break;
    }
  }

  const winSamples = Math.max(17, Math.round((windowMs / 1000) * sampleRate) | 1); // odd length
  const halfWin = (winSamples - 1) >> 1;
  const hopSamples = Math.max(1, Math.round((hopMs / 1000) * sampleRate));
  const analyzeEnd = Math.min(n, onsetIdx + Math.round(maxAnalysisSec * sampleRate));

  // Normalized Hann window (sum = 1.0)
  const w = new Float64Array(winSamples);
  let wSum = 0;
  for (let k = 0; k < winSamples; k++) {
    const val = 0.5 * (1 - Math.cos((2 * Math.PI * (k + 0.5)) / winSamples));
    w[k] = val;
    wSum += val;
  }
  for (let k = 0; k < winSamples; k++) w[k] /= wSum;

  const numFrames = Math.max(1, Math.floor((analyzeEnd - onsetIdx) / hopSamples));
  const timesSec = new Float32Array(numFrames);
  const ned = new Float32Array(numFrames);
  const invNorm = 1 / GAUSSIAN_EXCEEDANCE_PROB;

  let peakNed = 0;
  const noiseFloor = peak * 1e-6;

  for (let f = 0; f < numFrames; f++) {
    const center = onsetIdx + f * hopSamples;
    timesSec[f] = (center - onsetIdx) / sampleRate;

    let varSum = 0;
    let wActiveSum = 0;
    for (let k = 0; k < winSamples; k++) {
      const idx = center - halfWin + k;
      if (idx >= 0 && idx < n) {
        const s = signal[idx];
        varSum += w[k] * s * s;
        wActiveSum += w[k];
      }
    }

    if (wActiveSum <= 1e-12) {
      ned[f] = 0;
      continue;
    }

    const sigma = Math.sqrt(varSum / wActiveSum);
    if (sigma <= noiseFloor) {
      ned[f] = 0;
      continue;
    }

    let exceedWeight = 0;
    for (let k = 0; k < winSamples; k++) {
      const idx = center - halfWin + k;
      if (idx >= 0 && idx < n) {
        if (Math.abs(signal[idx]) > sigma) {
          exceedWeight += w[k];
        }
      }
    }

    // Do NOT artificially cap at 1.0! Values > 1.0 are valid for sub-Gaussian / heavy-shoulder frames
    const eta = (exceedWeight / wActiveSum) * invNorm;
    ned[f] = eta;
    if (eta > peakNed) peakNed = eta;
  }

  // Late mean NED (from 30% to 80% of analyzed window, among non-silent frames)
  const lateStart = Math.floor(numFrames * 0.3);
  const lateEnd = Math.max(lateStart + 1, Math.floor(numFrames * 0.8));
  let lateSum = 0;
  let lateCount = 0;
  for (let f = lateStart; f < lateEnd; f++) {
    if (ned[f] > 0) {
      lateSum += ned[f];
      lateCount++;
    }
  }
  const meanLateNed = lateCount > 0 ? lateSum / lateCount : 0;

  // Estimate mixing time: earliest frame where NED >= mixingThreshold for >= persistenceFrames
  const persistenceFrames = Math.max(1, Math.round(mixingPersistenceMs / hopMs));
  let mixingFrame = -1;
  let streak = 0;
  for (let f = 0; f < numFrames; f++) {
    if (ned[f] >= mixingThreshold) {
      streak++;
      if (streak >= persistenceFrames) {
        mixingFrame = f - persistenceFrames + 1;
        break;
      }
    } else {
      streak = 0;
    }
  }

  let mixingTimeMs: number | null = null;
  let mixingConfidence: EchoDensityResult['mixingConfidence'] = 'unreached';

  if (mixingFrame >= 0) {
    mixingTimeMs = timesSec[mixingFrame] * 1000;
    // Check stability after mixing time (fraction of subsequent active frames staying >= 0.8 * threshold)
    let afterCount = 0;
    let stayHigh = 0;
    for (let f = mixingFrame; f < numFrames; f++) {
      if (ned[f] > 0) {
        afterCount++;
        if (ned[f] >= mixingThreshold * 0.85) stayHigh++;
      }
    }
    const stabilityFrac = afterCount > 0 ? stayHigh / afterCount : 0;
    if (stabilityFrac >= 0.8 && meanLateNed >= 0.85) {
      mixingConfidence = 'high';
    } else if (stabilityFrac >= 0.55) {
      mixingConfidence = 'medium';
    } else {
      mixingConfidence = 'low';
      warnings.push(
        `NED briefly crossed ${mixingThreshold} at ${mixingTimeMs.toFixed(1)} ms but dropped afterward (stability ${(stabilityFrac * 100).toFixed(0)}%).`,
      );
    }
  } else {
    warnings.push(
      `NED did not reach sustained threshold ${mixingThreshold} within ${maxAnalysisSec.toFixed(2)}s (peak NED = ${peakNed.toFixed(2)}).`,
    );
  }

  const validityReasons = Array.from(new Set([...(options.validityReasons ?? [])]));
  const measurementValidity = options.measurementValidity ?? 'valid';

  return {
    windowMs,
    mixingThreshold,
    mixingPersistenceMs,
    gaussianNormalizationConstant: GAUSSIAN_EXCEEDANCE_PROB,
    measurementValidity,
    validityReasons,
    timesSec,
    ned,
    peakNed,
    meanLateNed,
    mixingTimeMs,
    mixingConfidence,
    mixingDefinition: `Earliest post-onset time where NED >= ${mixingThreshold} persistently for ${mixingPersistenceMs} ms (Abel & Huang 2006, ${windowMs} ms Hann window).`,
    warnings,
  };
}

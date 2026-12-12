/**
 * Mixing-Time Validity Guard, Spectral Integrity Coloration & Multi-Objective Pareto Analysis
 * — Candles M3.1 / M3.2 (M3.2.0-D, M3.2.0-E, M3.2.0-F)
 *
 * Upgraded in M3.2 Part A:
 *   1. M3.2.0-D (Spectral Integrity): Reuses the qualified M1.3/M1.3.1 FFT engine
 *      (`computeRealMagnitudeSpectrumWithGain`, `nextPowerOfTwo`, up to 2^20 samples —
 *      ZERO silent 32,768-sample truncation) and reports analyzed duration, truncation
 *      flag, coverage ratio, and residual tail energy outside the analyzed window.
 *   2. M3.2.0-E (System Classification Preservation): Supports full conservative classes
 *      `'LTI' | 'LTV' | 'NONLINEAR' | 'LTV+NONLINEAR' | 'UNKNOWN'` and NEVER downgrades
 *      `UNKNOWN` into `LTI`.
 *   3. M3.2.0-F (Separated NED Metrics & Missing-Metric Pareto Policy):
 *      - Separates instantaneous NED (`instantNed50ms`, `instantNed100ms`) from
 *        window-averaged NED (`meanNed0to50ms`, `meanNed0to100ms`, `meanLateNed`),
 *        plus `validWindowCoverage` and `analyzedEnergyRegion`.
 *      - Preserves `null` for unavailable metrics (never silently converts `null` to `0`).
 *      - Enforces an explicit Pareto missing-metric policy so candidates with invalid or
 *        missing required metrics can NEVER dominate valid candidates.
 */

import { analyzeEchoDensity } from '../analysis/density/echoDensity';
import { computeRealMagnitudeSpectrumWithGain, nextPowerOfTwo } from '../analysis/spectral/fft';
import { SystemClass } from '../analysis/types';

export type ExtendedSystemClass = SystemClass | 'LTV+NONLINEAR';

export interface AnalyzedEnergyRegion {
  startMs: number | null;
  endMs: number | null;
  totalEnergy: number;
  aboveFloorWindowCount: number;
  totalWindowCount: number;
}

export interface GuardedMixingTimeResult {
  valid: boolean;
  mixingTimeMs: number | null;
  invalidReason: string | null;
  threshold: number;
  persistenceWindows: number;
  energyFloorDb: number;
  /** Instantaneous NED at the window centered closest to 50 ms (null if below floor or unavailable) */
  instantNed50ms: number | null;
  /** Instantaneous NED at the window centered closest to 100 ms (null if below floor or unavailable) */
  instantNed100ms: number | null;
  /** Mean NED over valid above-floor windows in [0, 50 ms] */
  meanNed0to50ms: number | null;
  /** Mean NED over valid above-floor windows in [0, 100 ms] */
  meanNed0to100ms: number | null;
  /** Backwards-compatible alias for meanNed0to50ms */
  earlyNed50ms: number | null;
  /** Backwards-compatible alias for meanNed0to100ms */
  earlyNed100ms: number | null;
  /** Mean NED over valid above-floor windows >= 100 ms */
  meanLateNed: number | null;
  /** Fraction [0, 1] of NED windows whose RMS energy exceeds the energy floor */
  validWindowCoverage: number;
  analyzedEnergyRegion: AnalyzedEnergyRegion;
  peakNed: number;
  nedCurve: number[];
  timesMs: number[];
}

export interface ColorationMetrics {
  systemClass: ExtendedSystemClass;
  dftSize: number;
  originalSamples: number;
  analyzedSamples: number;
  originalDurationSec: number;
  analyzedDurationSec: number;
  coverageRatio: number;
  isTruncated: boolean;
  residualTailEnergyRatio: number;
  residualTailEnergyDb: number | null;
  magnitudeRippleDb: number | null;
  spectralFlatnessDb: number;
  periodicityIndex: number;
  peakAutocorrelationLagMs: number | null;
  crestFactorLinear: number;
  crestFactorDb: number;
  bandBalanceDb: {
    lowDb: number;
    midDb: number;
    highDb: number;
    highMinusLowDb: number;
  };
  notes: string[];
}

export interface ParetoCandidateMetrics {
  id: string;
  label: string;
  mixingTimeMs: number | null;
  earlyNed100ms: number | null;
  meanLateNed: number | null;
  delayMemoryBytes: number;
  totalMemoryBytes: number;
  opsPerSample: number;
  colorationPeriodicity: number | null;
  crestFactorDb: number | null;
  stereoDecorrelation?: number | null; // 1 - |corr| in [0, 1]
  t30ErrorSec?: number | null;
}

export type ParetoMissingMetricPolicy = 'exclude_invalid_from_dominance' | 'penalize_worst_non_dominating';

export interface ParetoFrontResult<T extends ParetoCandidateMetrics> {
  paretoFront: T[];
  dominated: T[];
  invalidMetricCandidates: T[];
  missingMetricPolicy: ParetoMissingMetricPolicy;
  objectives: Array<{ key: string; direction: 'min' | 'max' }>;
}

const DEFAULT_MAX_FULL_FFT = 1_048_576; // Matches M1.3.1 spectralAnalysis.ts (2^20)

/**
 * M3.1.18 + M3.2.0-F — Guarded Mixing-Time & Separated NED Evaluator.
 * Validates signal energy floor, NED threshold crossing, and consecutive-window persistence.
 * Never coerces missing windows into 0.
 */
export function evaluateGuardedMixingTime(
  ir: Float32Array,
  sampleRate: number,
  options: {
    threshold?: number;
    persistenceWindows?: number;
    energyFloorDb?: number;
    windowMs?: number;
    hopMs?: number;
  } = {},
): GuardedMixingTimeResult {
  const threshold = options.threshold ?? 0.9;
  const persistenceWindows = Math.max(1, Math.trunc(options.persistenceWindows ?? 3));
  const energyFloorDb = options.energyFloorDb ?? -60;
  const windowMs = options.windowMs ?? 20;
  const hopMs = options.hopMs ?? 2.5;

  let peak = 0;
  let totalEnergy = 0;
  for (let i = 0; i < ir.length; i++) {
    const a = Math.abs(ir[i]);
    if (a > peak) peak = a;
    totalEnergy += ir[i] * ir[i];
  }

  if (ir.length === 0 || peak < 1e-9 || totalEnergy < 1e-15) {
    return {
      valid: false,
      mixingTimeMs: null,
      invalidReason: 'INSUFFICIENT_SIGNAL_ENERGY',
      threshold,
      persistenceWindows,
      energyFloorDb,
      instantNed50ms: null,
      instantNed100ms: null,
      meanNed0to50ms: null,
      meanNed0to100ms: null,
      earlyNed50ms: null,
      earlyNed100ms: null,
      meanLateNed: null,
      validWindowCoverage: 0,
      analyzedEnergyRegion: {
        startMs: null,
        endMs: null,
        totalEnergy: 0,
        aboveFloorWindowCount: 0,
        totalWindowCount: 0,
      },
      peakNed: 0,
      nedCurve: [],
      timesMs: [],
    };
  }

  const ed = analyzeEchoDensity(ir, sampleRate, { windowMs, hopMs });
  const times = Array.from(ed.timesSec).map((t) => t * 1000);
  const ned = Array.from(ed.ned);
  const winHalfSamples = Math.max(1, Math.round(((windowMs * 0.5) / 1000) * sampleRate));
  const peakPower = peak * peak;
  const minWindowMeanPower = peakPower * Math.pow(10, energyFloorDb / 10);

  let aboveFloorCount = 0;
  let firstAboveMs: number | null = null;
  let lastAboveMs: number | null = null;

  const windowAboveFloor: boolean[] = times.map((tMs) => {
    const center = Math.round((tMs / 1000) * sampleRate);
    const lo = Math.max(0, center - winHalfSamples);
    const hi = Math.min(ir.length, center + winHalfSamples);
    if (hi <= lo) return false;
    let sumSq = 0;
    for (let i = lo; i < hi; i++) sumSq += ir[i] * ir[i];
    const ok = sumSq / (hi - lo) >= minWindowMeanPower;
    if (ok) {
      aboveFloorCount++;
      if (firstAboveMs === null) firstAboveMs = Number(tMs.toFixed(3));
      lastAboveMs = Number(tMs.toFixed(3));
    }
    return ok;
  });

  // Require threshold crossing with `persistenceWindows` consecutive windows above both threshold & energy floor
  let mixingTimeMs: number | null = null;
  let streak = 0;
  for (let i = 0; i < ned.length; i++) {
    if (windowAboveFloor[i] && ned[i] >= threshold) {
      streak++;
      if (streak >= persistenceWindows) {
        const startIdx = i - persistenceWindows + 1;
        mixingTimeMs = Number(times[startIdx].toFixed(3));
        break;
      }
    } else {
      streak = 0;
    }
  }

  const sampleMeanNedUpTo = (targetMs: number): number | null => {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < times.length; i++) {
      if (times[i] <= targetMs && windowAboveFloor[i]) {
        sum += ned[i];
        count++;
      }
    }
    return count > 0 ? Number((sum / count).toFixed(5)) : null;
  };

  const sampleInstantNedAt = (targetMs: number): number | null => {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < times.length; i++) {
      const dist = Math.abs(times[i] - targetMs);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    // Must be within one hop of target and above energy floor
    if (bestIdx < 0 || bestDist > Math.max(hopMs * 1.5, 5.0) || !windowAboveFloor[bestIdx]) {
      return null;
    }
    return Number(ned[bestIdx].toFixed(5));
  };

  let peakNed = 0;
  let lateSum = 0;
  let lateCount = 0;
  for (let i = 0; i < ned.length; i++) {
    if (windowAboveFloor[i] && ned[i] > peakNed) peakNed = ned[i];
    if (times[i] >= 100 && windowAboveFloor[i]) {
      lateSum += ned[i];
      lateCount++;
    }
  }

  const meanLateNed = lateCount > 0 ? Number((lateSum / lateCount).toFixed(5)) : null;
  const meanNed0to50ms = sampleMeanNedUpTo(50);
  const meanNed0to100ms = sampleMeanNedUpTo(100);
  const instantNed50ms = sampleInstantNedAt(50);
  const instantNed100ms = sampleInstantNedAt(100);
  const validWindowCoverage = times.length > 0 ? Number((aboveFloorCount / times.length).toFixed(5)) : 0;

  let invalidReason: string | null = null;
  if (mixingTimeMs === null) {
    const anyAboveFloor = aboveFloorCount > 0;
    invalidReason = !anyAboveFloor
      ? 'SIGNAL_BELOW_ENERGY_FLOOR'
      : peakNed < threshold
        ? 'THRESHOLD_NOT_REACHED'
        : 'PERSISTENCE_CRITERION_NOT_MET';
  }

  return {
    valid: mixingTimeMs !== null,
    mixingTimeMs,
    invalidReason,
    threshold,
    persistenceWindows,
    energyFloorDb,
    instantNed50ms,
    instantNed100ms,
    meanNed0to50ms,
    meanNed0to100ms,
    earlyNed50ms: meanNed0to50ms,
    earlyNed100ms: meanNed0to100ms,
    meanLateNed,
    validWindowCoverage,
    analyzedEnergyRegion: {
      startMs: firstAboveMs,
      endMs: lastAboveMs,
      totalEnergy: Number(totalEnergy.toFixed(8)),
      aboveFloorWindowCount: aboveFloorCount,
      totalWindowCount: times.length,
    },
    peakNed: Number(peakNed.toFixed(5)),
    nedCurve: ned,
    timesMs: times,
  };
}

/**
 * M3.1.19 + M3.2.0-D + M3.2.0-E — Evaluates coloration, spectral balance, crest factor,
 * and periodicity/flutter index using the qualified M1.3/M1.3.1 spectral FFT engine with
 * full coverage accounting (NO silent 32,768-sample truncation!).
 */
export function evaluateColorationMetrics(
  ir: Float32Array,
  sampleRate: number,
  systemClass: ExtendedSystemClass = 'UNKNOWN',
  options: { maxFftSize?: number } = {},
): ColorationMetrics {
  const notes: string[] = [];
  if (systemClass !== 'LTI') {
    notes.push(
      `System classified as ${systemClass}: DFT magnitude reflects a finite realization snapshot, not a certified time-invariant transfer function.`,
    );
  }

  const originalSamples = ir.length;
  const originalDurationSec = sampleRate > 0 ? originalSamples / sampleRate : 0;
  const maxFftSize = Math.max(1024, Math.min(DEFAULT_MAX_FULL_FFT, nextPowerOfTwo(options.maxFftSize ?? DEFAULT_MAX_FULL_FFT)));

  // Active window crest factor (first 500 ms or full IR if shorter)
  const activeLen = Math.min(ir.length, Math.max(1, Math.round(sampleRate * 0.5)));
  let peak = 0;
  let activeSumSq = 0;
  for (let i = 0; i < activeLen; i++) {
    const v = ir[i];
    const a = Math.abs(v);
    if (a > peak) peak = a;
    activeSumSq += v * v;
  }
  const rms = activeLen > 0 ? Math.sqrt(activeSumSq / activeLen) : 0;
  const crestFactorLinear = rms > 1e-12 ? peak / rms : 0;
  const crestFactorDb = crestFactorLinear > 1e-12 ? 20 * Math.log10(crestFactorLinear) : 0;

  // Full-IR FFT via M1.3/M1.3.1 qualified FFT engine (up to maxFftSize = 2^20 by default)
  const analyzedSamples = Math.min(originalSamples, maxFftSize);
  const analyzedDurationSec = sampleRate > 0 ? analyzedSamples / sampleRate : 0;
  const isTruncated = analyzedSamples < originalSamples;
  const coverageRatio = originalSamples > 0 ? analyzedSamples / originalSamples : 0;

  // Compute exact residual tail energy if truncated
  let totalEnergy = 0;
  let residualTailEnergy = 0;
  for (let i = 0; i < originalSamples; i++) {
    const e = ir[i] * ir[i];
    totalEnergy += e;
    if (i >= analyzedSamples) residualTailEnergy += e;
  }
  const residualTailEnergyRatio = totalEnergy > 1e-18 ? residualTailEnergy / totalEnergy : 0;
  const residualTailEnergyDb =
    residualTailEnergyRatio > 1e-15 ? Number((10 * Math.log10(residualTailEnergyRatio)).toFixed(3)) : null;

  if (isTruncated) {
    notes.push(
      `Global FFT truncated at ${analyzedSamples}/${originalSamples} samples (${analyzedDurationSec.toFixed(3)}s/${originalDurationSec.toFixed(3)}s); residual tail energy ratio = ${(residualTailEnergyRatio * 100).toFixed(4)}%.`,
    );
  }

  const dftSize = Math.min(maxFftSize, Math.max(1024, nextPowerOfTwo(Math.max(1, analyzedSamples))));
  const slice = analyzedSamples === originalSamples ? ir : ir.subarray(0, analyzedSamples);
  const { magnitude } = computeRealMagnitudeSpectrumWithGain(slice, dftSize, false);
  const numBins = magnitude.length;

  let minMagSq = Infinity;
  let maxMagSq = 0;
  let arithSum = 0;
  let logSum = 0;
  let validBins = 0;

  let lowE = 0;
  let midE = 0;
  let highE = 0;
  let lowN = 0;
  let midN = 0;
  let highN = 0;

  for (let k = 1; k < numBins - 1; k++) {
    const freq = (k * sampleRate) / dftSize;
    const magSq = magnitude[k] * magnitude[k];
    const safeMagSq = Math.max(1e-24, magSq);
    if (freq >= 40 && freq <= Math.min(18000, sampleRate * 0.45)) {
      if (safeMagSq < minMagSq) minMagSq = safeMagSq;
      if (safeMagSq > maxMagSq) maxMagSq = safeMagSq;
      arithSum += safeMagSq;
      logSum += Math.log(safeMagSq);
      validBins++;
    }
    if (freq < 250) {
      lowE += magSq;
      lowN++;
    } else if (freq < 2000) {
      midE += magSq;
      midN++;
    } else if (freq <= sampleRate * 0.45) {
      highE += magSq;
      highN++;
    }
  }

  const magnitudeRippleDb =
    systemClass === 'LTI' && validBins > 0 && minMagSq > 1e-22 && maxMagSq > 1e-22
      ? Number((10 * Math.log10(maxMagSq / minMagSq)).toFixed(4))
      : null;

  const geomMean = validBins > 0 ? Math.exp(logSum / validBins) : 1e-24;
  const arithMean = validBins > 0 ? arithSum / validBins : 1e-24;
  const spectralFlatnessDb = Number((10 * Math.log10(Math.max(1e-12, geomMean / Math.max(1e-24, arithMean)))).toFixed(4));

  const toBandDb = (e: number, n: number) =>
    Number((10 * Math.log10(Math.max(1e-20, n > 0 ? e / n : 1e-20))).toFixed(3));
  const lowDb = toBandDb(lowE, lowN);
  const midDb = toBandDb(midE, midN);
  const highDb = toBandDb(highE, highN);

  // Normalized autocorrelation periodicity in 1 ms .. 80 ms lag range
  const acLen = Math.min(ir.length, Math.round(sampleRate * 0.25));
  const minLag = Math.max(1, Math.round(sampleRate * 0.001));
  const maxLag = Math.min(Math.floor(acLen * 0.5), Math.round(sampleRate * 0.08));
  let zeroLagEnergy = 0;
  for (let i = 0; i < acLen; i++) zeroLagEnergy += ir[i] * ir[i];

  let maxNormAc = 0;
  let peakLagSamples: number | null = null;
  if (zeroLagEnergy > 1e-14 && maxLag > minLag) {
    for (let lag = minLag; lag <= maxLag; lag += lag > 480 ? 2 : 1) {
      let acc = 0;
      const limit = acLen - lag;
      for (let i = 0; i < limit; i++) {
        acc += ir[i] * ir[i + lag];
      }
      const norm = Math.abs(acc) / zeroLagEnergy;
      if (norm > maxNormAc) {
        maxNormAc = norm;
        peakLagSamples = lag;
      }
    }
  }

  return {
    systemClass,
    dftSize,
    originalSamples,
    analyzedSamples,
    originalDurationSec: Number(originalDurationSec.toFixed(5)),
    analyzedDurationSec: Number(analyzedDurationSec.toFixed(5)),
    coverageRatio: Number(coverageRatio.toFixed(6)),
    isTruncated,
    residualTailEnergyRatio: Number(residualTailEnergyRatio.toFixed(8)),
    residualTailEnergyDb,
    magnitudeRippleDb,
    spectralFlatnessDb,
    periodicityIndex: Number(maxNormAc.toFixed(5)),
    peakAutocorrelationLagMs:
      peakLagSamples !== null ? Number(((peakLagSamples / sampleRate) * 1000).toFixed(3)) : null,
    crestFactorLinear: Number(crestFactorLinear.toFixed(4)),
    crestFactorDb: Number(crestFactorDb.toFixed(3)),
    bandBalanceDb: {
      lowDb,
      midDb,
      highDb,
      highMinusLowDb: Number((highDb - lowDb).toFixed(3)),
    },
    notes,
  };
}

/**
 * M3.1.20 + M3.2.0-F — Computes exact non-dominated Pareto front with explicit missing-metric policy.
 *
 * Policy (`exclude_invalid_from_dominance` by default):
 *   - Candidates missing required metrics (`earlyNed100ms`, `meanLateNed`, `colorationPeriodicity`,
 *     or `t30ErrorSec` when `includeT30Error` is enabled) are placed in `invalidMetricCandidates`
 *     and NEVER allowed to dominate or displace valid candidates on the Pareto front!
 *   - Valid candidates with `mixingTimeMs === null` (unmixed) receive worst penalty (`+Infinity`)
 *     on the mixing-time axis so they can never dominate an otherwise equal mixed candidate.
 */
export function computeParetoFront<T extends ParetoCandidateMetrics>(
  candidates: T[],
  options: {
    includeStereoDecorrelation?: boolean;
    includeT30Error?: boolean;
    missingMetricPolicy?: ParetoMissingMetricPolicy;
  } = {},
): ParetoFrontResult<T> {
  const includeStereo = Boolean(options.includeStereoDecorrelation);
  const includeT30Error = Boolean(options.includeT30Error);
  const missingMetricPolicy: ParetoMissingMetricPolicy =
    options.missingMetricPolicy ?? 'exclude_invalid_from_dominance';

  const objectives: Array<{ key: string; direction: 'min' | 'max' }> = [
    { key: 'mixingTimeMs', direction: 'min' },
    { key: 'earlyNed100ms', direction: 'max' },
    { key: 'meanLateNed', direction: 'max' },
    { key: 'delayMemoryBytes', direction: 'min' },
    { key: 'opsPerSample', direction: 'min' },
    { key: 'colorationPeriodicity', direction: 'min' },
  ];
  if (includeStereo) {
    objectives.push({ key: 'stereoDecorrelation', direction: 'max' });
  }
  if (includeT30Error) {
    objectives.push({ key: 't30ErrorSec', direction: 'min' });
  }

  const isFiniteNum = (v: number | null | undefined): v is number =>
    typeof v === 'number' && Number.isFinite(v);

  const hasValidRequiredMetrics = (c: T): boolean => {
    if (!isFiniteNum(c.earlyNed100ms) || !isFiniteNum(c.meanLateNed)) return false;
    if (!isFiniteNum(c.colorationPeriodicity)) return false;
    if (!isFiniteNum(c.delayMemoryBytes) || !isFiniteNum(c.opsPerSample)) return false;
    if (includeStereo && !isFiniteNum(c.stereoDecorrelation)) return false;
    if (includeT30Error && !isFiniteNum(c.t30ErrorSec)) return false;
    return true;
  };

  const validCandidates: T[] = [];
  const invalidMetricCandidates: T[] = [];
  for (const c of candidates) {
    if (hasValidRequiredMetrics(c)) {
      validCandidates.push(c);
    } else {
      invalidMetricCandidates.push(c);
    }
  }

  const pool =
    missingMetricPolicy === 'exclude_invalid_from_dominance' ? validCandidates : candidates;

  const getVec = (c: T): number[] => {
    // Lower is strictly better on every coordinate
    const mixVal = isFiniteNum(c.mixingTimeMs) ? c.mixingTimeMs : 1e9;
    const earlyNed = isFiniteNum(c.earlyNed100ms) ? -c.earlyNed100ms : 1e9;
    const lateNed = isFiniteNum(c.meanLateNed) ? -c.meanLateNed : 1e9;
    const per = isFiniteNum(c.colorationPeriodicity) ? c.colorationPeriodicity : 1e9;
    const vec = [mixVal, earlyNed, lateNed, c.delayMemoryBytes, c.opsPerSample, per];
    if (includeStereo) {
      vec.push(isFiniteNum(c.stereoDecorrelation) ? -c.stereoDecorrelation : 1e9);
    }
    if (includeT30Error) {
      vec.push(isFiniteNum(c.t30ErrorSec) ? c.t30ErrorSec : 1e9);
    }
    return vec;
  };

  const dominates = (a: number[], b: number[]): boolean => {
    let strictlyBetter = false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] > b[i] + 1e-9) return false;
      if (a[i] < b[i] - 1e-9) strictlyBetter = true;
    }
    return strictlyBetter;
  };

  const vecs = pool.map(getVec);
  const paretoFront: T[] = [];
  const dominated: T[] = [];

  for (let i = 0; i < pool.length; i++) {
    let isDominated = false;
    for (let j = 0; j < pool.length; j++) {
      if (i === j) continue;
      // Under penalize_worst_non_dominating, invalid candidates cannot dominate valid ones
      if (
        missingMetricPolicy === 'penalize_worst_non_dominating' &&
        !hasValidRequiredMetrics(pool[j]) &&
        hasValidRequiredMetrics(pool[i])
      ) {
        continue;
      }
      if (dominates(vecs[j], vecs[i])) {
        isDominated = true;
        break;
      }
    }
    if (isDominated) dominated.push(pool[i]);
    else paretoFront.push(pool[i]);
  }

  return {
    paretoFront,
    dominated,
    invalidMetricCandidates,
    missingMetricPolicy,
    objectives,
  };
}

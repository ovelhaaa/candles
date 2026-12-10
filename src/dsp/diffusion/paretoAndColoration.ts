/**
 * Mixing-Time Validity Guard, Coloration Metrics & Multi-Objective Pareto Analysis — Candles M3.1 (M3.1.18–M3.1.20)
 *
 * Implements:
 *   1. Strict Mixing-Time Validity Guard (M3.1.18):
 *      Never reports a bogus mixing time on silent, truncated, or sub-floor impulse responses!
 *      Requires: non-zero energy above floor (-60 dB relative to peak), NED crossing threshold
 *      (default 0.90), AND persistence over at least `persistenceWindows` consecutive windows.
 *   2. Coloration & Temporal Smoothness Metrics (M3.1.19):
 *      - LTI DFT magnitude ripple & spectral flatness (for LTI systems)
 *      - Band energy balance (Low <250 Hz, Mid 250–2000 Hz, High >2000 Hz)
 *      - Autocorrelation periodicity index (metallic flutter/comb-ringing indicator)
 *      - Crest factor (peak / RMS in active energy window)
 *      - Peak-to-mean spectral deviation
 *   3. Multi-Objective Non-Dominated Pareto Front (M3.1.20):
 *      Balances mixing time, early/late NED, memory footprint, CPU cost, coloration, and
 *      stereo decorrelation without collapsing distinct trade-offs into a single arbitrary score.
 */

import { analyzeEchoDensity } from '../analysis/density/echoDensity';

export interface GuardedMixingTimeResult {
  valid: boolean;
  mixingTimeMs: number | null;
  invalidReason: string | null;
  threshold: number;
  persistenceWindows: number;
  energyFloorDb: number;
  earlyNed50ms: number | null;
  earlyNed100ms: number | null;
  meanLateNed: number | null;
  peakNed: number;
  nedCurve: number[];
  timesMs: number[];
}

export interface ColorationMetrics {
  systemClass: 'LTI' | 'LTV' | 'NONLINEAR';
  dftSize: number;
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
  earlyNed100ms: number;
  meanLateNed: number;
  delayMemoryBytes: number;
  totalMemoryBytes: number;
  opsPerSample: number;
  colorationPeriodicity: number;
  crestFactorDb: number;
  stereoDecorrelation?: number; // 1 - |corr| in [0, 1]
}

export interface ParetoFrontResult<T extends ParetoCandidateMetrics> {
  paretoFront: T[];
  dominated: T[];
  objectives: Array<{ key: string; direction: 'min' | 'max' }>;
}

/**
 * M3.1.18 — Guarded Mixing-Time Evaluator.
 * Validates signal energy floor, NED threshold crossing, and consecutive-window persistence.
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
      earlyNed50ms: null,
      earlyNed100ms: null,
      meanLateNed: null,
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

  // Check per-window RMS energy against floor
  const windowAboveFloor: boolean[] = times.map((tMs) => {
    const center = Math.round((tMs / 1000) * sampleRate);
    const lo = Math.max(0, center - winHalfSamples);
    const hi = Math.min(ir.length, center + winHalfSamples);
    if (hi <= lo) return false;
    let sumSq = 0;
    for (let i = lo; i < hi; i++) sumSq += ir[i] * ir[i];
    return sumSq / (hi - lo) >= minWindowMeanPower;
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

  const sampleEarlyNed = (targetMs: number): number | null => {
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
  const earlyNed50ms = sampleEarlyNed(50);
  const earlyNed100ms = sampleEarlyNed(100);

  let invalidReason: string | null = null;
  if (mixingTimeMs === null) {
    const anyAboveFloor = windowAboveFloor.some(Boolean);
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
    earlyNed50ms,
    earlyNed100ms,
    meanLateNed,
    peakNed: Number(peakNed.toFixed(5)),
    nedCurve: ned,
    timesMs: times,
  };
}

/** Radix-2 in-place iterative FFT for real-valued IR coloration analysis. */
function radix2Fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextWRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextWRe;
      }
    }
  }
}

/**
 * M3.1.19 — Evaluates coloration, spectral balance, crest factor, and periodicity/flutter index.
 */
export function evaluateColorationMetrics(
  ir: Float32Array,
  sampleRate: number,
  systemClass: 'LTI' | 'LTV' | 'NONLINEAR' = 'LTI',
): ColorationMetrics {
  const notes: string[] = [];
  if (systemClass !== 'LTI') {
    notes.push(
      `System classified as ${systemClass}: DFT magnitude ripple reflects a single realization snapshot, not a time-invariant transfer function.`,
    );
  }

  // Active window crest factor (first 500 ms or full IR if shorter)
  const activeLen = Math.min(ir.length, Math.max(1, Math.round(sampleRate * 0.5)));
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < activeLen; i++) {
    const v = ir[i];
    const a = Math.abs(v);
    if (a > peak) peak = a;
    sumSq += v * v;
  }
  const rms = activeLen > 0 ? Math.sqrt(sumSq / activeLen) : 0;
  const crestFactorLinear = rms > 1e-12 ? peak / rms : 0;
  const crestFactorDb = crestFactorLinear > 1e-12 ? 20 * Math.log10(crestFactorLinear) : 0;

  // FFT magnitude spectrum (next power of 2 up to 32768)
  let dftSize = 1024;
  while (dftSize < Math.min(ir.length, 32768)) dftSize <<= 1;
  const re = new Float64Array(dftSize);
  const im = new Float64Array(dftSize);
  const copyLen = Math.min(ir.length, dftSize);
  for (let i = 0; i < copyLen; i++) re[i] = ir[i];
  radix2Fft(re, im);

  const half = dftSize >> 1;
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

  for (let k = 1; k < half; k++) {
    const freq = (k * sampleRate) / dftSize;
    const magSq = re[k] * re[k] + im[k] * im[k];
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

  // Normalized envelope/waveform autocorrelation periodicity in 1 ms .. 80 ms lag range
  // Detects metallic comb ringing & flutter echoes!
  const acLen = Math.min(ir.length, Math.round(sampleRate * 0.25));
  const minLag = Math.max(1, Math.round(sampleRate * 0.001));
  const maxLag = Math.min(Math.floor(acLen * 0.5), Math.round(sampleRate * 0.08));
  let zeroLagEnergy = 0;
  for (let i = 0; i < acLen; i++) zeroLagEnergy += ir[i] * ir[i];

  let maxNormAc = 0;
  let peakLagSamples: number | null = null;
  if (zeroLagEnergy > 1e-14 && maxLag > minLag) {
    // Subsample lag stride = 1 up to 480 samples (10 ms), then stride 2 for fast deterministic scan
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
 * M3.1.20 — Computes exact non-dominated Pareto front across explicit multi-objective criteria:
 *   - Minimize: mixingTimeMs (valid < invalid), delayMemoryBytes, opsPerSample, colorationPeriodicity
 *   - Maximize: earlyNed100ms, meanLateNed, (optional) stereoDecorrelation
 */
export function computeParetoFront<T extends ParetoCandidateMetrics>(
  candidates: T[],
  options: { includeStereoDecorrelation?: boolean } = {},
): ParetoFrontResult<T> {
  const includeStereo = Boolean(options.includeStereoDecorrelation);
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

  const getVec = (c: T): number[] => {
    // Convert all objectives to "lower is better" for clean dominance check
    const mixVal = c.mixingTimeMs !== null && Number.isFinite(c.mixingTimeMs) ? c.mixingTimeMs : 1e9;
    const vec = [
      mixVal,
      -c.earlyNed100ms,
      -c.meanLateNed,
      c.delayMemoryBytes,
      c.opsPerSample,
      c.colorationPeriodicity,
    ];
    if (includeStereo) {
      vec.push(-(c.stereoDecorrelation ?? 0));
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

  const vecs = candidates.map(getVec);
  const paretoFront: T[] = [];
  const dominated: T[] = [];

  for (let i = 0; i < candidates.length; i++) {
    let isDominated = false;
    for (let j = 0; j < candidates.length; j++) {
      if (i === j) continue;
      if (dominates(vecs[j], vecs[i])) {
        isDominated = true;
        break;
      }
    }
    if (isDominated) dominated.push(candidates[i]);
    else paretoFront.push(candidates[i]);
  }

  return { paretoFront, dominated, objectives };
}

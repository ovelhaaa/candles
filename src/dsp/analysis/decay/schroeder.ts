/**
 * Schroeder Reverse Integration, Linear Regression Decay (EDT / T20 / T30),
 * Truncation Detection & Clarity Metrics — Candles M1.3
 *
 * Key mathematical guarantees:
 *   1. All reverse-cumulative energy sums and dB conversions run in full-resolution Float64
 *      (NEVER derived from decimated UI curves).
 *   2. EDT (0..-10 dB), T20 (-5..-25 dB), and T30 (-5..-35 dB) use Ordinary Least Squares
 *      linear regression: RT60 = -60 / slopeDbPerSecond.
 *   3. Invalid, silent, non-decaying, diverging, non-finite, or severely insufficient-range
 *      estimates explicitly return `valueSec: null` (NEVER `0.00s`) with clear diagnostics.
 *   4. Onset/pre-delay alignment: regression & clarity windows anchor to direct-sound onset
 *      (first sample reaching -20 dB of peak amplitude) so pre-delay does not corrupt EDT/C50/C80.
 */

import {
  ClarityAndEnergyMetrics,
  DecayMetric,
  SchroederEdcResult,
  SignalEnergyStatus,
  TemporalEnergyBand,
  TruncationDiagnostics,
} from '../types';

const EPS_ENERGY = 1e-30;
const SILENCE_ENERGY_THRESHOLD = 1e-16;
const PLOT_POINTS = 512;

function makeInvalidDecayMetric(
  label: 'EDT' | 'T20' | 'T30',
  dynamicRangeDb: number,
  warning: string,
): DecayMetric {
  return {
    label,
    valueSec: null,
    slopeDbPerSecond: null,
    interceptDb: null,
    rSquared: null,
    sampleCount: 0,
    timeRangeSec: null,
    dynamicRangeDb,
    residualErrorDb: null,
    valid: false,
    warnings: [warning],
  };
}

/**
 * Ordinary Least Squares linear regression of EDC(t) in dB between [upperDb, lowerDb]
 * starting from `onsetIdx` (the arrival of direct sound / impulse onset).
 */
export function fitDecayRegression(
  edcDb: Float64Array,
  sampleRate: number,
  onsetIdx: number,
  label: 'EDT' | 'T20' | 'T30',
  upperDb: number,
  lowerDb: number,
  overallDynamicRangeDb: number,
  minUsableDynamicRangeDb: number,
  isTruncated: boolean,
): DecayMetric {
  const n = edcDb.length;
  const warnings: string[] = [];

  if (n < 16 || onsetIdx >= n - 4) {
    return makeInvalidDecayMetric(label, overallDynamicRangeDb, `${label}: signal too short after onset.`);
  }

  // Normalize EDC relative to onset level so pre-delay silence (EDC == 0 dB flat) does not skew EDT
  const refDb = edcDb[onsetIdx];
  const targetHigh = refDb + upperDb;
  const targetLow = refDb + lowerDb;

  let startIdx = -1;
  let endIdx = -1;

  for (let i = onsetIdx; i < n; i++) {
    const v = edcDb[i];
    if (startIdx === -1 && v <= targetHigh) {
      startIdx = i;
    }
    if (startIdx !== -1 && v <= targetLow) {
      endIdx = i;
      break;
    }
  }

  if (startIdx === -1) {
    return makeInvalidDecayMetric(
      label,
      overallDynamicRangeDb,
      `${label}: EDC never reached ${upperDb} dB threshold.`,
    );
  }

  if (endIdx === -1) {
    return makeInvalidDecayMetric(
      label,
      overallDynamicRangeDb,
      `${label}: insufficient decay range (EDC never reached ${lowerDb} dB; achieved ${overallDynamicRangeDb.toFixed(1)} dB).`,
    );
  }

  const count = endIdx - startIdx + 1;
  if (count < 4) {
    return makeInvalidDecayMetric(
      label,
      overallDynamicRangeDb,
      `${label}: decay interval too short (${count} samples) for reliable linear regression.`,
    );
  }

  // Warn if the end of the fit window lands right at the truncated end of the buffer
  // (Schroeder integral always drops sharply to -inf at the final samples of a truncated buffer!)
  if (isTruncated && endIdx >= Math.floor(n * 0.92)) {
    warnings.push(
      `${label}: fit range [${upperDb}..${lowerDb} dB] extends into the truncated tail end (>=92% of buffer); result may underestimate true RT60. Increase capture duration.`,
    );
  }

  if (overallDynamicRangeDb < minUsableDynamicRangeDb) {
    warnings.push(
      `${label}: available dynamic range (${overallDynamicRangeDb.toFixed(1)} dB) is below recommended ${minUsableDynamicRangeDb} dB.`,
    );
  }

  // Ordinary Least Squares regression y = slope * t + intercept (shifted t for numerical conditioning)
  const invSr = 1 / sampleRate;
  const t0 = startIdx * invSr;
  let sumT = 0;
  let sumY = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    const t = i * invSr - t0;
    const y = edcDb[i] - refDb;
    sumT += t;
    sumY += y;
  }
  const meanT = sumT / count;
  const meanY = sumY / count;

  let sTT = 0;
  let sTY = 0;
  let sYY = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    const dt = i * invSr - t0 - meanT;
    const dy = edcDb[i] - refDb - meanY;
    sTT += dt * dt;
    sTY += dt * dy;
    sYY += dy * dy;
  }

  if (sTT <= 1e-18) {
    return makeInvalidDecayMetric(label, overallDynamicRangeDb, `${label}: zero time span in regression.`);
  }

  const slope = sTY / sTT; // dB / second (must be strictly negative for a decaying signal)
  if (!Number.isFinite(slope) || slope >= -1e-6) {
    return makeInvalidDecayMetric(
      label,
      overallDynamicRangeDb,
      `${label}: non-negative regression slope (${slope.toFixed(4)} dB/s); signal is not decaying.`,
    );
  }

  const interceptLocal = meanY - slope * meanT;
  const interceptGlobal = interceptLocal - slope * t0; // y(t) = slope * t + interceptGlobal (for t in seconds)

  let sse = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    const t = i * invSr - t0;
    const y = edcDb[i] - refDb;
    const pred = slope * t + interceptLocal;
    const err = y - pred;
    sse += err * err;
  }

  const rSquared = sYY > 1e-18 ? Math.max(0, Math.min(1, 1 - sse / sYY)) : 1;
  const residualErrorDb = Math.sqrt(sse / count);
  const valueSec = -60.0 / slope;

  if (!Number.isFinite(valueSec) || valueSec <= 0 || valueSec > 600) {
    return makeInvalidDecayMetric(
      label,
      overallDynamicRangeDb,
      `${label}: unphysical extrapolated RT60 (${valueSec}).`,
    );
  }

  if (rSquared < 0.85) {
    warnings.push(
      `${label}: low linearity (R^2 = ${rSquared.toFixed(3)}); decay may be double-sloped, sparse, or noisy.`,
    );
  }

  // If truncated AND endIdx is at the very last 2% of the buffer where Schroeder curve artificially plunges,
  // mark invalid rather than returning a severely biased artifactual value.
  const severelyCorruptedByTruncation = isTruncated && endIdx >= Math.floor(n * 0.985) && rSquared < 0.97;
  if (severelyCorruptedByTruncation) {
    warnings.push(`${label}: invalidated because tail truncation dominates the regression window.`);
  }

  return {
    label,
    valueSec: severelyCorruptedByTruncation ? null : valueSec,
    slopeDbPerSecond: slope,
    interceptDb: interceptGlobal,
    rSquared,
    sampleCount: count,
    timeRangeSec: [startIdx * invSr, endIdx * invSr],
    dynamicRangeDb: overallDynamicRangeDb,
    residualErrorDb,
    valid: !severelyCorruptedByTruncation,
    warnings,
  };
}

function computeClarityAndTemporalBands(
  signal: Float32Array,
  sampleRate: number,
  onsetIdx: number,
  peakIdx: number,
  totalEnergy: number,
): ClarityAndEnergyMetrics {
  const n = signal.length;
  const bandDefs: { label: string; startMs: number; endMs: number | null }[] = [
    { label: '0–20 ms', startMs: 0, endMs: 20 },
    { label: '20–50 ms', startMs: 20, endMs: 50 },
    { label: '50–100 ms', startMs: 50, endMs: 100 },
    { label: '100–500 ms', startMs: 100, endMs: 500 },
    { label: '500–1000 ms', startMs: 500, endMs: 1000 },
    { label: '>1000 ms', startMs: 1000, endMs: null },
  ];

  const temporalBands: TemporalEnergyBand[] = bandDefs.map((b) => {
    const sIdx = Math.min(n, onsetIdx + Math.round((b.startMs / 1000) * sampleRate));
    const eIdx = b.endMs === null ? n : Math.min(n, onsetIdx + Math.round((b.endMs / 1000) * sampleRate));
    let e = 0;
    for (let i = sIdx; i < eIdx; i++) {
      const v = signal[i];
      e += v * v;
    }
    const frac = totalEnergy > EPS_ENERGY ? e / totalEnergy : 0;
    const db = frac > 1e-12 ? 10 * Math.log10(frac) : -120;
    return {
      label: b.label,
      startMs: b.startMs,
      endMs: b.endMs,
      energy: e,
      fraction: frac,
      dbRelativeToTotal: db,
    };
  });

  if (totalEnergy <= SILENCE_ENERGY_THRESHOLD) {
    return {
      c50Db: null,
      c80Db: null,
      d50: null,
      centerTimeMs: null,
      directPeakSampleIndex: peakIdx,
      directPeakTimeMs: (peakIdx / sampleRate) * 1000,
      preDelayMs: (onsetIdx / sampleRate) * 1000,
      temporalBands,
    };
  }

  const idx50 = Math.min(n, onsetIdx + Math.round(0.05 * sampleRate));
  const idx80 = Math.min(n, onsetIdx + Math.round(0.08 * sampleRate));

  let e0_50 = 0;
  let e50_end = 0;
  let e0_80 = 0;
  let e80_end = 0;
  let weightedTimeSum = 0;
  let activeEnergy = 0;

  for (let i = onsetIdx; i < n; i++) {
    const v = signal[i];
    const sq = v * v;
    activeEnergy += sq;
    weightedTimeSum += ((i - onsetIdx) / sampleRate) * sq;
    if (i < idx50) e0_50 += sq;
    else e50_end += sq;
    if (i < idx80) e0_80 += sq;
    else e80_end += sq;
  }

  const c50Db = e0_50 > EPS_ENERGY && e50_end > EPS_ENERGY ? 10 * Math.log10(e0_50 / e50_end) : null;
  const c80Db = e0_80 > EPS_ENERGY && e80_end > EPS_ENERGY ? 10 * Math.log10(e0_80 / e80_end) : null;
  const d50 = activeEnergy > EPS_ENERGY ? e0_50 / activeEnergy : null;
  const centerTimeMs = activeEnergy > EPS_ENERGY ? (weightedTimeSum / activeEnergy) * 1000 : null;

  return {
    c50Db,
    c80Db,
    d50,
    centerTimeMs,
    directPeakSampleIndex: peakIdx,
    directPeakTimeMs: (peakIdx / sampleRate) * 1000,
    preDelayMs: (onsetIdx / sampleRate) * 1000,
    temporalBands,
  };
}

/**
 * Computes full-resolution Float64 Schroeder EDC, EDT/T20/T30 linear regressions,
 * truncation diagnostics, and clarity/temporal energy metrics for a mono channel.
 */
export function analyzeSchroederDecay(
  signal: Float32Array,
  sampleRate: number,
  options: { plotPoints?: number } = {},
): SchroederEdcResult {
  const n = signal.length;
  const plotPoints = options.plotPoints ?? PLOT_POINTS;
  const warnings: string[] = [];

  // 1. Finite check, peak detection, total energy, and non-decay / divergence checks
  let peak = 0;
  let peakIdx = 0;
  let hasNonFinite = false;
  let totalEnergy = 0;

  for (let i = 0; i < n; i++) {
    const v = signal[i];
    if (!Number.isFinite(v)) {
      hasNonFinite = true;
      break;
    }
    const a = Math.abs(v);
    if (a > peak) {
      peak = a;
      peakIdx = i;
    }
    totalEnergy += v * v;
  }

  const emptyCurve = new Float32Array(plotPoints).fill(-120);
  const emptyTimes = new Float32Array(plotPoints);
  for (let i = 0; i < plotPoints; i++) {
    emptyTimes[i] = ((i / Math.max(1, plotPoints - 1)) * n) / sampleRate;
  }

  if (hasNonFinite) {
    const msg = 'Signal contains NaN or Infinity samples; decay analysis aborted.';
    return {
      status: 'non_finite',
      totalEnergy: NaN,
      peakAmplitude: NaN,
      dynamicRangeDb: 0,
      edcCurveDb: emptyCurve,
      edcTimesSec: emptyTimes,
      edt: makeInvalidDecayMetric('EDT', 0, msg),
      t20: makeInvalidDecayMetric('T20', 0, msg),
      t30: makeInvalidDecayMetric('T30', 0, msg),
      truncation: {
        isTruncated: false,
        tailEnergyRatio: NaN,
        endLevelDb: NaN,
        finalEdcDb: NaN,
        tailSlopeDbPerSec: null,
        recommendedMinDurationSec: null,
        warnings: [msg],
      },
      clarity: computeClarityAndTemporalBands(new Float32Array(0), sampleRate, 0, 0, 0),
      warnings: [msg],
    };
  }

  if (n < 16 || totalEnergy <= SILENCE_ENERGY_THRESHOLD || peak < 1e-9) {
    const msg = 'Signal is silent or below numerical noise floor; no valid decay metrics exist.';
    return {
      status: 'silent',
      totalEnergy,
      peakAmplitude: peak,
      dynamicRangeDb: 0,
      edcCurveDb: emptyCurve,
      edcTimesSec: emptyTimes,
      edt: makeInvalidDecayMetric('EDT', 0, msg),
      t20: makeInvalidDecayMetric('T20', 0, msg),
      t30: makeInvalidDecayMetric('T30', 0, msg),
      truncation: {
        isTruncated: false,
        tailEnergyRatio: 0,
        endLevelDb: -120,
        finalEdcDb: -120,
        tailSlopeDbPerSec: null,
        recommendedMinDurationSec: null,
        warnings: [msg],
      },
      clarity: computeClarityAndTemporalBands(signal, sampleRate, 0, peakIdx, totalEnergy),
      warnings: [msg],
    };
  }

  // Detect onset: first sample reaching -20 dB of peak amplitude (0.1 * peak)
  let onsetIdx = peakIdx;
  const onsetThresh = peak * 0.1;
  for (let i = 0; i <= peakIdx; i++) {
    if (Math.abs(signal[i]) >= onsetThresh) {
      onsetIdx = i;
      break;
    }
  }

  // 2. Check segment energy trajectory to distinguish diverging / non-decaying signals BEFORE Schroeder!
  //    (Schroeder reverse integration of a constant/growing signal looks monotonically decreasing even though
  //    the underlying signal is NOT decaying — we MUST catch that explicitly!)
  const activeLen = n - onsetIdx;
  const segLen = Math.max(16, Math.floor(activeLen * 0.1));
  let firstSegEnergy = 0;
  let midSegEnergy = 0;
  let lastSegEnergy = 0;
  let peakSegEnergy = 0;

  const numSegs = Math.max(2, Math.floor(activeLen / segLen));
  for (let s = 0; s < numSegs; s++) {
    const sStart = onsetIdx + s * segLen;
    const sEnd = Math.min(n, sStart + segLen);
    let e = 0;
    for (let i = sStart; i < sEnd; i++) e += signal[i] * signal[i];
    const avgPower = e / Math.max(1, sEnd - sStart);
    if (avgPower > peakSegEnergy) peakSegEnergy = avgPower;
    if (s === 0) firstSegEnergy = avgPower;
    if (s === Math.floor(numSegs / 2)) midSegEnergy = avgPower;
    if (s === numSegs - 1) lastSegEnergy = avgPower;
  }

  const isDiverging =
    lastSegEnergy > firstSegEnergy * 2.0 &&
    lastSegEnergy > midSegEnergy * 1.3 &&
    lastSegEnergy > 1e-12;
  const isNonDecaying =
    !isDiverging &&
    numSegs >= 4 &&
    lastSegEnergy >= peakSegEnergy * 0.5 &&
    lastSegEnergy >= firstSegEnergy * 0.6;

  // 3. Full-resolution Float64 reverse Schroeder cumulative energy
  const revEnergy = new Float64Array(n);
  let cum = 0;
  for (let i = n - 1; i >= 0; i--) {
    const v = signal[i];
    cum += v * v;
    revEnergy[i] = cum;
  }

  const maxEdc = revEnergy[0];
  const edcDb = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const ratio = revEnergy[i] / maxEdc;
    edcDb[i] = ratio > 1e-15 ? 10 * Math.log10(ratio) : -150;
  }

  // Build decimated plotting curve strictly from full-resolution edcDb
  const edcCurveDb = new Float32Array(plotPoints);
  const edcTimesSec = new Float32Array(plotPoints);
  for (let i = 0; i < plotPoints; i++) {
    const idx = Math.min(n - 1, Math.round((i / Math.max(1, plotPoints - 1)) * (n - 1)));
    edcCurveDb[i] = Math.max(-120, edcDb[idx]);
    edcTimesSec[i] = idx / sampleRate;
  }

  // Compute physical dynamic range from peak 5% RMS vs final 5% RMS (unaffected by Schroeder tail plunge)
  const endWindow = Math.max(16, Math.floor(activeLen * 0.05));
  let final5Power = 0;
  for (let i = n - endWindow; i < n; i++) final5Power += signal[i] * signal[i];
  final5Power /= endWindow;
  const endLevelDb = peakSegEnergy > EPS_ENERGY
    ? 10 * Math.log10(Math.max(1e-15, final5Power / peakSegEnergy))
    : -120;
  const physicalDynamicRangeDb = Math.max(0, -endLevelDb);

  const tail10Start = Math.max(onsetIdx, Math.floor(n - activeLen * 0.1));
  let tail10Energy = 0;
  for (let i = tail10Start; i < n; i++) tail10Energy += signal[i] * signal[i];
  const tailEnergyRatio = totalEnergy > EPS_ENERGY ? tail10Energy / totalEnergy : 0;

  const idx95 = Math.min(n - 1, Math.floor(n * 0.95));
  const finalEdcDb = edcDb[idx95];

  // Clarity metrics always computed on valid finite signal
  const clarity = computeClarityAndTemporalBands(signal, sampleRate, onsetIdx, peakIdx, totalEnergy);

  if (isDiverging) {
    const msg = 'Signal energy is growing over time (diverging / unstable); RT60 is undefined.';
    warnings.push(msg);
    return {
      status: 'diverging',
      totalEnergy,
      peakAmplitude: peak,
      dynamicRangeDb: 0,
      edcCurveDb,
      edcTimesSec,
      edt: makeInvalidDecayMetric('EDT', 0, msg),
      t20: makeInvalidDecayMetric('T20', 0, msg),
      t30: makeInvalidDecayMetric('T30', 0, msg),
      truncation: {
        isTruncated: false,
        tailEnergyRatio,
        endLevelDb,
        finalEdcDb,
        tailSlopeDbPerSec: null,
        recommendedMinDurationSec: null,
        warnings: [msg],
      },
      clarity,
      warnings,
    };
  }

  if (isNonDecaying) {
    const msg = 'Signal energy does not decay significantly across the capture window (sustained/oscillating); RT60 is undefined.';
    warnings.push(msg);
    return {
      status: 'non_decaying',
      totalEnergy,
      peakAmplitude: peak,
      dynamicRangeDb: physicalDynamicRangeDb,
      edcCurveDb,
      edcTimesSec,
      edt: makeInvalidDecayMetric('EDT', physicalDynamicRangeDb, msg),
      t20: makeInvalidDecayMetric('T20', physicalDynamicRangeDb, msg),
      t30: makeInvalidDecayMetric('T30', physicalDynamicRangeDb, msg),
      truncation: {
        isTruncated: true,
        tailEnergyRatio,
        endLevelDb,
        finalEdcDb,
        tailSlopeDbPerSec: 0,
        recommendedMinDurationSec: null,
        warnings: [msg],
      },
      clarity,
      warnings,
    };
  }

  // 4. Truncation diagnostics
  // A signal is meaningfully truncated if significant energy remains at the end of the buffer
  // (e.g., final 5% RMS is still above -40 dB of peak window OR last 10% holds > 1% of total energy)
  const truncWarnings: string[] = [];
  const isTruncated = endLevelDb > -38 || tailEnergyRatio > 0.01;
  if (isTruncated) {
    truncWarnings.push(
      `Tail appears truncated at ${(n / sampleRate).toFixed(2)}s (final 5% power is ${endLevelDb.toFixed(1)} dB rel. peak; last 10% holds ${(tailEnergyRatio * 100).toFixed(2)}% of total energy).`,
    );
  }

  // 5. Fit EDT (0..-10 dB), T20 (-5..-25 dB), T30 (-5..-35 dB)
  const edt = fitDecayRegression(edcDb, sampleRate, onsetIdx, 'EDT', 0, -10, physicalDynamicRangeDb, 15, isTruncated);
  const t20 = fitDecayRegression(edcDb, sampleRate, onsetIdx, 'T20', -5, -25, physicalDynamicRangeDb, 30, isTruncated);
  const t30 = fitDecayRegression(edcDb, sampleRate, onsetIdx, 'T30', -5, -35, physicalDynamicRangeDb, 40, isTruncated);

  // Recommend minimum capture duration (~1.25 * estimated RT60) when truncated
  const estRt = t30.valueSec ?? t20.valueSec ?? edt.valueSec;
  const recommendedMinDurationSec =
    isTruncated && estRt !== null ? Math.min(60, Math.ceil(estRt * 1.35)) : null;

  const truncation: TruncationDiagnostics = {
    isTruncated,
    tailEnergyRatio,
    endLevelDb,
    finalEdcDb,
    tailSlopeDbPerSec: t20.slopeDbPerSecond ?? edt.slopeDbPerSecond,
    recommendedMinDurationSec,
    warnings: truncWarnings,
  };

  let status: SignalEnergyStatus = 'valid';
  if (!edt.valid && !t20.valid && !t30.valid) {
    status = 'insufficient_dynamic_range';
    warnings.push('No valid EDT, T20, or T30 regression could be fitted within the available dynamic range.');
  } else if (isTruncated) {
    status = 'truncated';
    warnings.push(...truncWarnings);
  }

  return {
    status,
    totalEnergy,
    peakAmplitude: peak,
    dynamicRangeDb: physicalDynamicRangeDb,
    edcCurveDb,
    edcTimesSec,
    edt,
    t20,
    t30,
    truncation,
    clarity,
    warnings,
  };
}

/**
 * Schroeder Reverse Integration, Linear Regression Decay (EDT / T20 / T30),
 * Truncation Detection & Clarity Metrics — Candles M1.3.1 (M1.3.1-F)
 *
 * Key mathematical & scientific guarantees:
 *   1. All reverse-cumulative energy sums and dB conversions run in full-resolution Float64
 *      (NEVER derived from decimated UI curves).
 *   2. EDT (0..-10 dB), T20 (-5..-25 dB), and T30 (-5..-35 dB) use Ordinary Least Squares
 *      linear regression: RT60 = -60 / slopeDbPerSecond.
 *   3. Invalid, silent, non-decaying, diverging, non-finite, or severely insufficient-range
 *      estimates explicitly return `valueSec: null` (NEVER `0.00s`) with clear diagnostics.
 *   4. Temporal origin consistency: explicitly documents excitation start/end, onset arrival,
 *      direct peak, and decay analysis start sample.
 *   5. Prolonged / non-impulsive excitations (M1.3.1-F):
 *        - Interrupted bursts (toneBurst, noiseBurstSilence, logSineSweep, multitone): analyzes
 *          observed decay strictly AFTER excitation ends, labels `interrupted_observed_decay`,
 *          and sets `measurementValidity = 'valid_with_caveats'`.
 *        - Continuous excitations (whiteNoise/sine/pinkNoise spanning full capture): refuses to
 *          report conventional RT60 (`valid: false`, `valueSec: null`, `measurementValidity: 'invalid'`).
 *   6. Truncation audit & runtime fault propagation: silence at the end of the buffer is NOT
 *      proof of completeness if internal delay buffers still hold residual energy; runtime
 *      non-finite / recovery / buffer-limit diagnostics propagate into `measurementValidity`.
 */

import {
  ClarityAndEnergyMetrics,
  DecayMetric,
  DecayOriginMetadata,
  ExcitationKind,
  MeasurementValidity,
  SchroederEdcResult,
  SignalEnergyStatus,
  TemporalEnergyBand,
  TruncationDiagnostics,
} from '../types';

const EPS_ENERGY = 1e-30;
const SILENCE_ENERGY_THRESHOLD = 1e-16;
const PLOT_POINTS = 512;

export interface SchroederAnalysisOptions {
  plotPoints?: number;
  excitationKind?: ExcitationKind;
  excitationActiveSamples?: number;
  excitationIsContinuous?: boolean;
  internalBufferResidualEnergy?: number;
  runtimeFaultCount?: number;
  runtimeNonFiniteDetected?: boolean;
  runtimeRecoveryCount?: number;
  bufferLimitHitCount?: number;
}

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
 * starting from `analysisStartIdx`.
 */
export function fitDecayRegression(
  edcDb: Float64Array,
  sampleRate: number,
  analysisStartIdx: number,
  label: 'EDT' | 'T20' | 'T30',
  upperDb: number,
  lowerDb: number,
  overallDynamicRangeDb: number,
  minUsableDynamicRangeDb: number,
  isTruncated: boolean,
): DecayMetric {
  const n = edcDb.length;
  const warnings: string[] = [];

  if (n < 16 || analysisStartIdx >= n - 4) {
    return makeInvalidDecayMetric(label, overallDynamicRangeDb, `${label}: signal too short after decay start.`);
  }

  // Normalize EDC relative to analysisStartIdx level so pre-delay silence does not skew EDT
  const refDb = edcDb[analysisStartIdx];
  const targetHigh = refDb + upperDb;
  const targetLow = refDb + lowerDb;

  let startIdx = -1;
  let endIdx = -1;

  for (let i = analysisStartIdx; i < n; i++) {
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

  const slope = sTY / sTT;
  if (!Number.isFinite(slope) || slope >= -1e-6) {
    return makeInvalidDecayMetric(
      label,
      overallDynamicRangeDb,
      `${label}: non-negative regression slope (${slope.toFixed(4)} dB/s); signal is not decaying.`,
    );
  }

  const interceptLocal = meanY - slope * meanT;
  const interceptGlobal = interceptLocal - slope * t0;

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
 * temporal origin metadata, truncation diagnostics, clarity metrics, and validity propagation.
 */
export function analyzeSchroederDecay(
  signal: Float32Array,
  sampleRate: number,
  options: SchroederAnalysisOptions = {},
): SchroederEdcResult {
  const n = signal.length;
  const plotPoints = options.plotPoints ?? PLOT_POINTS;
  const excitationKind: ExcitationKind = options.excitationKind ?? 'unitImpulse';
  const isImpulsive = excitationKind === 'unitImpulse' || excitationKind === 'scaledImpulse';
  const excitationActiveSamples =
    options.excitationActiveSamples ?? (isImpulsive ? Math.min(1, n) : n);
  const excitationIsContinuous =
    options.excitationIsContinuous ?? (!isImpulsive && excitationActiveSamples >= n - 32);

  const warnings: string[] = [];
  const validityReasons: string[] = [];
  let measurementValidity: MeasurementValidity = 'valid';

  // Propagate runtime fault / recovery / saturation context
  if (options.runtimeNonFiniteDetected) {
    measurementValidity = 'invalid';
    validityReasons.push('DSP runtime emitted non-finite samples during capture.');
  }
  if ((options.runtimeRecoveryCount ?? 0) > 0) {
    measurementValidity = 'invalid';
    validityReasons.push(
      `DSP runtime triggered ${options.runtimeRecoveryCount} numerical overflow/NaN state recovery reset(s), altering signal continuity.`,
    );
  }
  if ((options.runtimeFaultCount ?? 0) > 0 && measurementValidity === 'valid') {
    measurementValidity = 'valid_with_caveats';
    validityReasons.push(`DSP runtime recorded ${options.runtimeFaultCount} fault(s) during capture.`);
  }
  if ((options.bufferLimitHitCount ?? 0) > 0 && measurementValidity === 'valid') {
    measurementValidity = 'valid_with_caveats';
    validityReasons.push(`Delay buffer capacity clamping occurred (${options.bufferLimitHitCount} hits).`);
  }

  // 1. Finite check, peak detection, total energy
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

  const makeOrigin = (onsetIdx: number, decayStartIdx: number): DecayOriginMetadata => {
    const decayInterpretation: DecayOriginMetadata['decayInterpretation'] = isImpulsive
      ? 'impulse_rt60'
      : excitationIsContinuous
        ? 'continuous_excitation_not_rt60'
        : 'interrupted_observed_decay';
    const note = isImpulsive
      ? `Impulse response anchored at detected onset sample ${onsetIdx} (${((onsetIdx / sampleRate) * 1000).toFixed(2)} ms; includes scheduler hop latency and pre-delay).`
      : excitationIsContinuous
        ? `Continuous excitation (${excitationKind}) spans entire capture; conventional Schroeder RT60 is undefined.`
        : `Prolonged interrupted excitation (${excitationKind}, active 0..${(excitationActiveSamples / sampleRate).toFixed(3)}s); Schroeder decay evaluated strictly after excitation end at sample ${decayStartIdx} (${(decayStartIdx / sampleRate).toFixed(3)}s) as observed post-excitation decay, NOT conventional impulse RT60.`;
    return {
      excitationKind,
      excitationStartSample: 0,
      excitationEndSample: Math.max(0, excitationActiveSamples - 1),
      excitationEndSec: excitationActiveSamples / sampleRate,
      onsetSample: onsetIdx,
      onsetTimeMs: (onsetIdx / sampleRate) * 1000,
      directPeakSample: peakIdx,
      directPeakTimeMs: (peakIdx / sampleRate) * 1000,
      decayAnalysisStartSample: decayStartIdx,
      decayAnalysisStartSec: decayStartIdx / sampleRate,
      isProlongedExcitation: !isImpulsive,
      decayInterpretation,
      note,
    };
  };

  if (hasNonFinite) {
    const msg = 'Signal contains NaN or Infinity samples; decay analysis aborted.';
    return {
      status: 'non_finite',
      measurementValidity: 'invalid',
      validityReasons: Array.from(new Set([...validityReasons, msg])),
      origin: makeOrigin(0, 0),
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
        internalBufferResidualEnergy: options.internalBufferResidualEnergy,
        warnings: [msg],
      },
      clarity: computeClarityAndTemporalBands(new Float32Array(0), sampleRate, 0, 0, 0),
      warnings: [msg],
    };
  }

  if (n < 16 || totalEnergy <= SILENCE_ENERGY_THRESHOLD || peak < 1e-9) {
    const msg = 'Signal is silent or below numerical noise floor; no valid decay metrics exist.';
    const internalResidual = options.internalBufferResidualEnergy ?? 0;
    const residualActive = internalResidual > 1e-12;
    if (residualActive) {
      warnings.push(
        `Output is silent at capture end, but internal DSP delay buffers still hold residual energy (${internalResidual.toExponential(2)}); capture duration may be shorter than system pre-delay.`,
      );
    }
    return {
      status: 'silent',
      measurementValidity: 'invalid',
      validityReasons: Array.from(new Set([...validityReasons, msg])),
      origin: makeOrigin(0, 0),
      totalEnergy,
      peakAmplitude: peak,
      dynamicRangeDb: 0,
      edcCurveDb: emptyCurve,
      edcTimesSec: emptyTimes,
      edt: makeInvalidDecayMetric('EDT', 0, msg),
      t20: makeInvalidDecayMetric('T20', 0, msg),
      t30: makeInvalidDecayMetric('T30', 0, msg),
      truncation: {
        isTruncated: residualActive,
        tailEnergyRatio: 0,
        endLevelDb: -120,
        finalEdcDb: -120,
        tailSlopeDbPerSec: null,
        recommendedMinDurationSec: null,
        internalBufferResidualEnergy: options.internalBufferResidualEnergy,
        warnings: [msg, ...warnings],
      },
      clarity: computeClarityAndTemporalBands(signal, sampleRate, 0, peakIdx, totalEnergy),
      warnings: [msg, ...warnings],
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

  // Determine decay analysis start sample:
  // For impulses -> onsetIdx. For interrupted prolonged excitations -> max(onsetIdx, excitationActiveSamples).
  const decayStartIdx = isImpulsive
    ? onsetIdx
    : Math.min(n - 1, Math.max(onsetIdx, excitationActiveSamples));
  const origin = makeOrigin(onsetIdx, decayStartIdx);

  // Full-resolution Float64 reverse Schroeder cumulative energy
  const revEnergy = new Float64Array(n);
  let cum = 0;
  for (let i = n - 1; i >= 0; i--) {
    const v = signal[i];
    cum += v * v;
    revEnergy[i] = cum;
  }

  const refEdcEnergy = Math.max(EPS_ENERGY, revEnergy[decayStartIdx] || revEnergy[0]);
  const edcDb = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const ratio = revEnergy[i] / Math.max(EPS_ENERGY, revEnergy[0]);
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

  const clarity = computeClarityAndTemporalBands(signal, sampleRate, onsetIdx, peakIdx, totalEnergy);

  // Continuous non-impulsive excitation: conventional RT60 is strictly undefined!
  if (excitationIsContinuous) {
    const msg = `Continuous excitation (${excitationKind}) spans the entire capture; conventional Schroeder RT60 is undefined.`;
    warnings.push(msg);
    validityReasons.push(msg);
    return {
      status: 'non_decaying',
      measurementValidity: 'invalid',
      validityReasons: Array.from(new Set(validityReasons)),
      origin,
      totalEnergy,
      peakAmplitude: peak,
      dynamicRangeDb: 0,
      edcCurveDb,
      edcTimesSec,
      edt: makeInvalidDecayMetric('EDT', 0, msg),
      t20: makeInvalidDecayMetric('T20', 0, msg),
      t30: makeInvalidDecayMetric('T30', 0, msg),
      truncation: {
        isTruncated: true,
        tailEnergyRatio: 0.1,
        endLevelDb: 0,
        finalEdcDb: edcDb[Math.min(n - 1, Math.floor(n * 0.95))],
        tailSlopeDbPerSec: 0,
        recommendedMinDurationSec: null,
        internalBufferResidualEnergy: options.internalBufferResidualEnergy,
        warnings: [msg],
      },
      clarity,
      warnings,
    };
  }

  // If prolonged interrupted excitation, add explicit caveat
  if (!isImpulsive) {
    const msg =
      `Prolonged excitation (${excitationKind}, active ${(excitationActiveSamples / sampleRate).toFixed(2)}s): ` +
      'decay metrics represent observed post-excitation decay starting after stimulus end, NOT conventional impulse-response RT60.';
    warnings.push(msg);
    validityReasons.push(msg);
    if (measurementValidity === 'valid') measurementValidity = 'valid_with_caveats';
  }

  // 2. Segment energy trajectory after decayStartIdx to catch diverging / non-decaying signals
  const activeLen = Math.max(1, n - decayStartIdx);
  const segLen = Math.max(16, Math.floor(activeLen * 0.1));
  let firstSegEnergy = 0;
  let midSegEnergy = 0;
  let lastSegEnergy = 0;
  let peakSegEnergy = 0;

  const numSegs = Math.max(2, Math.floor(activeLen / segLen));
  for (let s = 0; s < numSegs; s++) {
    const sStart = decayStartIdx + s * segLen;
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

  // Compute physical dynamic range from peak segment vs final 5% RMS
  const endWindow = Math.max(16, Math.floor(activeLen * 0.05));
  let final5Power = 0;
  for (let i = Math.max(decayStartIdx, n - endWindow); i < n; i++) final5Power += signal[i] * signal[i];
  final5Power /= endWindow;
  const endLevelDb = peakSegEnergy > EPS_ENERGY
    ? 10 * Math.log10(Math.max(1e-15, final5Power / peakSegEnergy))
    : -120;
  const physicalDynamicRangeDb = Math.max(0, -endLevelDb);

  const tail10Start = Math.max(decayStartIdx, Math.floor(n - activeLen * 0.1));
  let tail10Energy = 0;
  for (let i = tail10Start; i < n; i++) tail10Energy += signal[i] * signal[i];
  const tailEnergyRatio = refEdcEnergy > EPS_ENERGY ? tail10Energy / refEdcEnergy : 0;

  const idx95 = Math.min(n - 1, Math.floor(n * 0.95));
  const finalEdcDb = edcDb[idx95];

  if (isDiverging) {
    const msg = 'Signal energy is growing over time (diverging / unstable); RT60 is undefined.';
    warnings.push(msg);
    validityReasons.push(msg);
    return {
      status: 'diverging',
      measurementValidity: 'invalid',
      validityReasons: Array.from(new Set(validityReasons)),
      origin,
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
        internalBufferResidualEnergy: options.internalBufferResidualEnergy,
        warnings: [msg],
      },
      clarity,
      warnings,
    };
  }

  if (isNonDecaying) {
    const msg = 'Signal energy does not decay significantly across the capture window (sustained/oscillating); RT60 is undefined.';
    warnings.push(msg);
    validityReasons.push(msg);
    return {
      status: 'non_decaying',
      measurementValidity: 'invalid',
      validityReasons: Array.from(new Set(validityReasons)),
      origin,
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
        internalBufferResidualEnergy: options.internalBufferResidualEnergy,
        warnings: [msg],
      },
      clarity,
      warnings,
    };
  }

  // 4. Truncation diagnostics (output tail energy AND internal DSP buffer residual energy!)
  const truncWarnings: string[] = [];
  const internalResidual = options.internalBufferResidualEnergy ?? 0;
  const internalResidualRatio = totalEnergy > EPS_ENERGY ? internalResidual / totalEnergy : 0;
  const hasSignificantInternalResidual = internalResidual > 1e-10 && internalResidualRatio > 0.005;

  const isTruncated = endLevelDb > -38 || tailEnergyRatio > 0.01 || hasSignificantInternalResidual;
  if (endLevelDb > -38 || tailEnergyRatio > 0.01) {
    truncWarnings.push(
      `Tail appears truncated at ${(n / sampleRate).toFixed(2)}s (final 5% power is ${endLevelDb.toFixed(1)} dB rel. peak; last 10% holds ${(tailEnergyRatio * 100).toFixed(2)}% of total energy).`,
    );
  }
  if (hasSignificantInternalResidual) {
    truncWarnings.push(
      `Silence at output end is not proof of completeness: internal DSP delay buffers still retain ${(internalResidualRatio * 100).toFixed(2)}% residual energy at capture end.`,
    );
  }

  // 5. Fit EDT (0..-10 dB), T20 (-5..-25 dB), T30 (-5..-35 dB) from decayStartIdx
  const edt = fitDecayRegression(edcDb, sampleRate, decayStartIdx, 'EDT', 0, -10, physicalDynamicRangeDb, 15, isTruncated);
  const t20 = fitDecayRegression(edcDb, sampleRate, decayStartIdx, 'T20', -5, -25, physicalDynamicRangeDb, 30, isTruncated);
  const t30 = fitDecayRegression(edcDb, sampleRate, decayStartIdx, 'T30', -5, -35, physicalDynamicRangeDb, 40, isTruncated);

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
    internalBufferResidualEnergy: options.internalBufferResidualEnergy,
    warnings: truncWarnings,
  };

  let status: SignalEnergyStatus = 'valid';
  if (!edt.valid && !t20.valid && !t30.valid) {
    status = 'insufficient_dynamic_range';
    const msg = 'No valid EDT, T20, or T30 regression could be fitted within the available dynamic range.';
    warnings.push(msg);
    validityReasons.push(msg);
    measurementValidity = 'invalid';
  } else if (isTruncated) {
    status = 'truncated';
    warnings.push(...truncWarnings);
    validityReasons.push(...truncWarnings);
    if (measurementValidity === 'valid') measurementValidity = 'valid_with_caveats';
  }

  return {
    status,
    measurementValidity,
    validityReasons: Array.from(new Set(validityReasons)),
    origin,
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

/**
 * Explicit M3.3 decay regression status taxonomy (M3.3.0-E).
 */
export type DecayRegressionStatus =
  | 'VALID'
  | 'CALCULABLE'
  | 'TRUNCATED'
  | 'INDETERMINATE'
  | 'INSUFFICIENT_FOR_CALIBRATION';

export function classifyDecayRegressionStatus(res: SchroederEdcResult): DecayRegressionStatus {
  if (
    res.status === 'silent' ||
    res.status === 'non_finite' ||
    res.status === 'diverging' ||
    res.status === 'non_decaying'
  ) {
    return 'INDETERMINATE';
  }
  if (res.status === 'insufficient_dynamic_range' || (!res.t30.valid && !res.t20.valid && !res.edt.valid)) {
    return 'INSUFFICIENT_FOR_CALIBRATION';
  }
  if (res.status === 'truncated' || res.truncation.isTruncated) {
    return 'TRUNCATED';
  }
  if (res.t30.valid && (res.t30.rSquared ?? 0) >= 0.95) {
    return 'VALID';
  }
  if (res.t20.valid && (res.t20.rSquared ?? 0) >= 0.92) {
    return 'VALID';
  }
  return 'CALCULABLE';
}

export interface MultichannelStereoDecayResult {
  left: SchroederEdcResult;
  right: SchroederEdcResult;
  /** Energy-summed stereo envelope sqrt(yL[n]^2 + yR[n]^2) — never cancels anti-phase L/R! */
  stereoEnergy: SchroederEdcResult;
  /** Mid = (L + R) / sqrt(2) */
  mid: SchroederEdcResult;
  /** Side = (L - R) / sqrt(2) */
  side: SchroederEdcResult;
  statusLeft: DecayRegressionStatus;
  statusRight: DecayRegressionStatus;
  statusStereoEnergy: DecayRegressionStatus;
  statusMid: DecayRegressionStatus;
  statusSide: DecayRegressionStatus;
  /** Primary RT60 estimate taken from stereoEnergy (T30 -> T20 -> EDT), null if invalid */
  primaryRt60Sec: number | null;
  primaryMetricUsed: 'T30' | 'T20' | 'EDT' | 'NONE';
  /** Double-slope indicator: |EDT - T30| / T30 when both valid */
  doubleSlopeRatio: number | null;
}

/**
 * Evaluates Schroeder decay across all 5 stereo representations (L, R, Energy-summed Stereo, Mid, Side)
 * without ever averaging across an invalid channel (M3.3.0-C, M3.3.32).
 */
export function analyzeMultichannelStereoDecay(
  signalL: Float32Array,
  signalR: Float32Array,
  sampleRate: number,
  options: SchroederAnalysisOptions = {},
): MultichannelStereoDecayResult {
  const n = Math.min(signalL.length, signalR.length);
  const stereoEnv = new Float32Array(n);
  const mid = new Float32Array(n);
  const side = new Float32Array(n);
  const invSqrt2 = Math.SQRT1_2;

  for (let i = 0; i < n; i++) {
    const l = signalL[i];
    const r = signalR[i];
    // Energy-summed amplitude: stereoEnv[i]^2 === l^2 + r^2 exactly (never cancels out-of-phase L=-R!)
    stereoEnv[i] = Math.sqrt(l * l + r * r);
    mid[i] = (l + r) * invSqrt2;
    side[i] = (l - r) * invSqrt2;
  }

  const leftRes = analyzeSchroederDecay(signalL, sampleRate, options);
  const rightRes = analyzeSchroederDecay(signalR, sampleRate, options);
  const stereoEnergyRes = analyzeSchroederDecay(stereoEnv, sampleRate, options);
  const midRes = analyzeSchroederDecay(mid, sampleRate, options);
  const sideRes = analyzeSchroederDecay(side, sampleRate, options);

  let primaryRt60Sec: number | null = null;
  let primaryMetricUsed: 'T30' | 'T20' | 'EDT' | 'NONE' = 'NONE';
  if (stereoEnergyRes.t30.valid && stereoEnergyRes.t30.valueSec !== null) {
    primaryRt60Sec = stereoEnergyRes.t30.valueSec;
    primaryMetricUsed = 'T30';
  } else if (stereoEnergyRes.t20.valid && stereoEnergyRes.t20.valueSec !== null) {
    primaryRt60Sec = stereoEnergyRes.t20.valueSec;
    primaryMetricUsed = 'T20';
  } else if (stereoEnergyRes.edt.valid && stereoEnergyRes.edt.valueSec !== null) {
    primaryRt60Sec = stereoEnergyRes.edt.valueSec;
    primaryMetricUsed = 'EDT';
  }

  const doubleSlopeRatio =
    stereoEnergyRes.edt.valid &&
    stereoEnergyRes.t30.valid &&
    stereoEnergyRes.edt.valueSec !== null &&
    stereoEnergyRes.t30.valueSec !== null &&
    stereoEnergyRes.t30.valueSec > 1e-6
      ? Number(
          (
            Math.abs(stereoEnergyRes.edt.valueSec - stereoEnergyRes.t30.valueSec) /
            stereoEnergyRes.t30.valueSec
          ).toFixed(4),
        )
      : null;

  return {
    left: leftRes,
    right: rightRes,
    stereoEnergy: stereoEnergyRes,
    mid: midRes,
    side: sideRes,
    statusLeft: classifyDecayRegressionStatus(leftRes),
    statusRight: classifyDecayRegressionStatus(rightRes),
    statusStereoEnergy: classifyDecayRegressionStatus(stereoEnergyRes),
    statusMid: classifyDecayRegressionStatus(midRes),
    statusSide: classifyDecayRegressionStatus(sideRes),
    primaryRt60Sec,
    primaryMetricUsed,
    doubleSlopeRatio,
  };
}

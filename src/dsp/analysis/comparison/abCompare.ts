/**
 * Quantitative A/B Acoustic Comparison — Candles M1.3.1 (M1.3.1-J)
 *
 * Compares two AnalysisSnapshots (A = baseline, B = candidate) with:
 *   - Exhaustive methodological compatibility checks across:
 *       * sampleRate, excitation.kind, excitation.amplitude, limiterMode, channelMode
 *       * primaryResponseMethod (e.g. simultaneous vs single pass vs lti_superposition)
 *       * system.classification (LTI vs LTV vs NONLINEAR vs UNKNOWN)
 *       * decay temporal origin / prolonged excitation interpretation
 *       * spectral coverage mode, truncation status, and region bounds
 *       * capture duration, temporalSemantics, memoryProfile
 *       * runtime faults / numerical recovery / invalid measurementValidity
 *       * delay buffer capacity saturation hits
 *       * acousticMetricsVersion / snapshot schema lineage
 *   - Explicit `exploratoryOnly` flag whenever compatibility warnings exist
 *   - Guarded absolute & percentage deltas (never dividing by ~0, never showing misleading `%`
 *     for dB/correlation/width/near-zero values or invalid metrics)
 */

import { ABComparisonResult, AnalysisSnapshot, MetricDelta } from '../types';

const PCT_BASELINE_MIN_ABS = 1e-3;

function makeDelta(
  label: string,
  unit: string,
  a: number | null,
  b: number | null,
  options: { allowPct?: boolean; note?: string; forceIncomparable?: boolean } = {},
): MetricDelta {
  const validA = a !== null && Number.isFinite(a);
  const validB = b !== null && Number.isFinite(b);
  if (options.forceIncomparable || !validA || !validB) {
    return {
      label,
      unit,
      a: validA ? a : null,
      b: validB ? b : null,
      deltaAbs: null,
      deltaPct: null,
      comparable: false,
      note:
        options.note ??
        'One or both snapshots lack a valid estimate for this metric.',
    };
  }
  const deltaAbs = b! - a!;
  const allowPct = options.allowPct ?? true;
  const deltaPct =
    allowPct && Math.abs(a!) >= PCT_BASELINE_MIN_ABS
      ? (deltaAbs / Math.abs(a!)) * 100
      : null;
  return {
    label,
    unit,
    a,
    b,
    deltaAbs,
    deltaPct,
    comparable: true,
    note: options.note,
  };
}

export function compareAnalysisSnapshots(
  snapshotA: AnalysisSnapshot,
  snapshotB: AnalysisSnapshot,
): ABComparisonResult {
  const warnings: string[] = [];
  const cfgA = snapshotA.provenance.config;
  const cfgB = snapshotB.provenance.config;
  const diagA = snapshotA.diagnostics;
  const diagB = snapshotB.diagnostics;

  // 1. Core render / excitation / runtime parameters
  if (cfgA.sampleRate !== cfgB.sampleRate) {
    warnings.push(
      `Sample rate mismatch: A=${cfgA.sampleRate} Hz vs B=${cfgB.sampleRate} Hz.`,
    );
  }
  if (cfgA.excitation.kind !== cfgB.excitation.kind) {
    warnings.push(
      `Excitation type mismatch: A=${cfgA.excitation.kind} vs B=${cfgB.excitation.kind}.`,
    );
  }
  if (Math.abs(cfgA.excitation.amplitude - cfgB.excitation.amplitude) > 1e-6) {
    warnings.push(
      `Excitation amplitude mismatch: A=${cfgA.excitation.amplitude} vs B=${cfgB.excitation.amplitude} (significant for nonlinear systems).`,
    );
  }
  if (cfgA.limiterMode !== cfgB.limiterMode) {
    warnings.push(
      `Limiter mode mismatch: A=${cfgA.limiterMode} vs B=${cfgB.limiterMode}.`,
    );
  }
  if (cfgA.channelMode !== cfgB.channelMode) {
    warnings.push(
      `Channel excitation mode mismatch: A=${cfgA.channelMode} vs B=${cfgB.channelMode}.`,
    );
  }
  if (cfgA.memoryProfile !== cfgB.memoryProfile) {
    warnings.push(
      `Memory profile mismatch: A=${cfgA.memoryProfile} vs B=${cfgB.memoryProfile}.`,
    );
  }

  // 2. Stereo primary response acquisition method
  const methodA = diagA?.primaryResponseMethod ?? snapshotA.provenance.primaryResponseMethod;
  const methodB = diagB?.primaryResponseMethod ?? snapshotB.provenance.primaryResponseMethod;
  if (methodA && methodB && methodA !== methodB) {
    warnings.push(
      `Stereo primary response method differs: A=${methodA} vs B=${methodB}.`,
    );
  }

  // 3. System classification mismatch
  if (snapshotA.system.classification !== snapshotB.system.classification) {
    warnings.push(
      `System classification differs: A=${snapshotA.system.classification} vs B=${snapshotB.system.classification}.`,
    );
  }

  // 4. Temporal decay origin / prolonged excitation interpretation
  const originA = diagA?.decayOriginL;
  const originB = diagB?.decayOriginL;
  if (originA && originB) {
    if (originA.decayInterpretation !== originB.decayInterpretation) {
      warnings.push(
        `Decay interpretation differs: A=${originA.decayInterpretation} vs B=${originB.decayInterpretation}.`,
      );
    } else if (Math.abs(originA.decayAnalysisStartSec - originB.decayAnalysisStartSec) > 0.05) {
      warnings.push(
        `Decay temporal origin differs: A starts at ${originA.decayAnalysisStartSec.toFixed(3)}s vs B at ${originB.decayAnalysisStartSec.toFixed(3)}s.`,
      );
    }
  }

  // 5. Spectral coverage mode / truncation / region mismatch
  const covA = diagA?.spectralCoverage;
  const covB = diagB?.spectralCoverage;
  if (covA && covB) {
    if (covA.mode !== covB.mode) {
      warnings.push(
        `Spectral coverage mode differs: A=${covA.mode} vs B=${covB.mode}.`,
      );
    }
    if (covA.isTruncated !== covB.isTruncated) {
      warnings.push(
        `Spectral truncation differs: A=${covA.isTruncated ? 'truncated' : 'full'} vs B=${covB.isTruncated ? 'truncated' : 'full'}.`,
      );
    }
    if (
      covA.mode === 'region' &&
      covB.mode === 'region' &&
      (Math.abs(covA.regionStartSec - covB.regionStartSec) > 1e-3 ||
        Math.abs(covA.regionEndSec - covB.regionEndSec) > 1e-3)
    ) {
      warnings.push(
        `Spectral region differs: A=[${covA.regionStartSec.toFixed(2)}s, ${covA.regionEndSec.toFixed(2)}s] vs B=[${covB.regionStartSec.toFixed(2)}s, ${covB.regionEndSec.toFixed(2)}s].`,
      );
    }
  } else if ((cfgA.spectralMode ?? 'full') !== (cfgB.spectralMode ?? 'full')) {
    warnings.push(
      `Spectral mode differs: A=${cfgA.spectralMode ?? 'full'} vs B=${cfgB.spectralMode ?? 'full'}.`,
    );
  }

  // 6. Duration, temporal semantics, and metrics version
  if (Math.abs(snapshotA.summary.durationSec - snapshotB.summary.durationSec) > 0.25) {
    warnings.push(
      `Capture duration differs: A=${snapshotA.summary.durationSec.toFixed(2)}s vs B=${snapshotB.summary.durationSec.toFixed(2)}s.`,
    );
  }
  if (snapshotA.provenance.temporalSemantics !== snapshotB.provenance.temporalSemantics) {
    warnings.push(
      `Temporal semantics differ: A=${snapshotA.provenance.temporalSemantics} vs B=${snapshotB.provenance.temporalSemantics}.`,
    );
  }

  const metricsVerA = snapshotA.acousticMetricsVersion ?? snapshotA.provenance.acousticMetricsVersion ?? 'm1.3.0';
  const metricsVerB = snapshotB.acousticMetricsVersion ?? snapshotB.provenance.acousticMetricsVersion ?? 'm1.3.0';
  if (metricsVerA !== metricsVerB) {
    warnings.push(
      `Acoustic metrics version differs: A=${metricsVerA} vs B=${metricsVerB}.`,
    );
  }

  // 7. Runtime faults, invalid validity, and delay buffer limit saturation
  const invalidA =
    diagA?.measurementValidity === 'invalid' ||
    diagA?.nonFiniteDetected === true ||
    (diagA?.recoveryCount ?? 0) > 0;
  const invalidB =
    diagB?.measurementValidity === 'invalid' ||
    diagB?.nonFiniteDetected === true ||
    (diagB?.recoveryCount ?? 0) > 0;

  if (invalidA || invalidB) {
    warnings.push(
      `Measurement validity is INVALID on ${invalidA && invalidB ? 'both snapshots' : invalidA ? 'snapshot A' : 'snapshot B'} (runtime non-finite/recovery or continuous non-decaying capture).`,
    );
  }
  if (snapshotA.summary.faultCount > 0 || snapshotB.summary.faultCount > 0) {
    warnings.push(
      `Runtime numerical faults present: A=${snapshotA.summary.faultCount}, B=${snapshotB.summary.faultCount}.`,
    );
  }
  if (snapshotA.summary.bufferLimitHitCount > 0 || snapshotB.summary.bufferLimitHitCount > 0) {
    warnings.push(
      `Delay buffer saturation hits present: A=${snapshotA.summary.bufferLimitHitCount}, B=${snapshotB.summary.bufferLimitHitCount}.`,
    );
  }

  const sA = snapshotA.summary;
  const sB = snapshotB.summary;
  const forceIncomparable = invalidA || invalidB;
  const invalidNote = forceIncomparable
    ? 'Comparison suppressed because one or both snapshots have invalid measurement validity.'
    : undefined;

  const deltas: MetricDelta[] = [
    makeDelta('EDT (L)', 's', sA.edtL.valid ? sA.edtL.valueSec : null, sB.edtL.valid ? sB.edtL.valueSec : null, { forceIncomparable, note: invalidNote }),
    makeDelta('T20 (L)', 's', sA.t20L.valid ? sA.t20L.valueSec : null, sB.t20L.valid ? sB.t20L.valueSec : null, { forceIncomparable, note: invalidNote }),
    makeDelta('T30 (L)', 's', sA.t30L.valid ? sA.t30L.valueSec : null, sB.t30L.valid ? sB.t30L.valueSec : null, { forceIncomparable, note: invalidNote }),
    makeDelta('T20 (R)', 's', sA.t20R.valid ? sA.t20R.valueSec : null, sB.t20R.valid ? sB.t20R.valueSec : null, { forceIncomparable, note: invalidNote }),
    makeDelta('C50 (L)', 'dB', sA.c50DbL, sB.c50DbL, { allowPct: false, forceIncomparable, note: invalidNote }),
    makeDelta('C80 (L)', 'dB', sA.c80DbL, sB.c80DbL, { allowPct: false, forceIncomparable, note: invalidNote }),
    makeDelta('D50 (L)', '%', sA.d50L !== null ? sA.d50L * 100 : null, sB.d50L !== null ? sB.d50L * 100 : null, { allowPct: false, forceIncomparable, note: invalidNote }),
    makeDelta('Center Time Ts (L)', 'ms', sA.centerTimeMsL, sB.centerTimeMsL, { forceIncomparable, note: invalidNote }),
    makeDelta('Mixing Time (L)', 'ms', sA.mixingTimeMsL, sB.mixingTimeMsL, { forceIncomparable, note: invalidNote }),
    makeDelta('L/R Correlation (Global)', '', sA.globalCorrelation, sB.globalCorrelation, { allowPct: false, forceIncomparable, note: invalidNote }),
    makeDelta('L/R Correlation (Late)', '', sA.lateCorrelation, sB.lateCorrelation, { allowPct: false, forceIncomparable, note: invalidNote }),
    makeDelta('Stereo Width Index (S/(M+S))', '', sA.stereoWidthIndex, sB.stereoWidthIndex, { allowPct: false, forceIncomparable, note: invalidNote }),
    makeDelta('Peak Amplitude (L)', '', sA.peakL, sB.peakL, { forceIncomparable, note: invalidNote }),
  ];

  // Match octave bands by center frequency
  const mapB = new Map<number, number | null>();
  for (const b of snapshotB.curves.octaveBandsL) {
    mapB.set(b.centerFreqHz, b.t20Sec);
  }
  const octaveBandDeltas = snapshotA.curves.octaveBandsL.map((bandA) => {
    const t20A = forceIncomparable ? null : bandA.t20Sec;
    const t20B = forceIncomparable
      ? null
      : mapB.has(bandA.centerFreqHz)
        ? mapB.get(bandA.centerFreqHz)!
        : null;
    const deltaAbsSec = t20A !== null && t20B !== null ? t20B - t20A : null;
    const deltaPct =
      deltaAbsSec !== null && t20A !== null && Math.abs(t20A) >= PCT_BASELINE_MIN_ABS
        ? (deltaAbsSec / Math.abs(t20A)) * 100
        : null;
    return {
      centerFreqHz: bandA.centerFreqHz,
      t20A,
      t20B,
      deltaAbsSec,
      deltaPct,
    };
  });

  const compatible = warnings.length === 0;

  return {
    snapshotA,
    snapshotB,
    compatible,
    compatibilityWarnings: warnings,
    exploratoryOnly: !compatible,
    sameGraphSignature: snapshotA.graphSignature === snapshotB.graphSignature,
    deltas,
    octaveBandDeltas,
  };
}

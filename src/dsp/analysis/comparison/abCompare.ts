/**
 * Quantitative A/B Acoustic Comparison — Candles M1.3
 *
 * Compares two AnalysisSnapshots (A = baseline, B = candidate) with:
 *   - Explicit methodological compatibility checks (sample rate, excitation, amplitude,
 *     limiter mode, duration, temporal semantics)
 *   - Guarded absolute & percentage deltas (never dividing by zero or comparing invalid nulls)
 *   - Per-octave-band T20 delta table
 */

import { ABComparisonResult, AnalysisSnapshot, MetricDelta } from '../types';

function makeDelta(
  label: string,
  unit: string,
  a: number | null,
  b: number | null,
  options: { allowPct?: boolean; note?: string } = {},
): MetricDelta {
  const validA = a !== null && Number.isFinite(a);
  const validB = b !== null && Number.isFinite(b);
  if (!validA || !validB) {
    return {
      label,
      unit,
      a: validA ? a : null,
      b: validB ? b : null,
      deltaAbs: null,
      deltaPct: null,
      comparable: false,
      note: options.note ?? 'One or both snapshots lack a valid estimate for this metric.',
    };
  }
  const deltaAbs = b! - a!;
  const allowPct = options.allowPct ?? true;
  const deltaPct = allowPct && Math.abs(a!) > 1e-6 ? (deltaAbs / Math.abs(a!)) * 100 : null;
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

  const sA = snapshotA.summary;
  const sB = snapshotB.summary;

  const deltas: MetricDelta[] = [
    makeDelta('EDT (L)', 's', sA.edtL.valid ? sA.edtL.valueSec : null, sB.edtL.valid ? sB.edtL.valueSec : null),
    makeDelta('T20 (L)', 's', sA.t20L.valid ? sA.t20L.valueSec : null, sB.t20L.valid ? sB.t20L.valueSec : null),
    makeDelta('T30 (L)', 's', sA.t30L.valid ? sA.t30L.valueSec : null, sB.t30L.valid ? sB.t30L.valueSec : null),
    makeDelta('T20 (R)', 's', sA.t20R.valid ? sA.t20R.valueSec : null, sB.t20R.valid ? sB.t20R.valueSec : null),
    makeDelta('C50 (L)', 'dB', sA.c50DbL, sB.c50DbL, { allowPct: false }),
    makeDelta('C80 (L)', 'dB', sA.c80DbL, sB.c80DbL, { allowPct: false }),
    makeDelta('D50 (L)', '%', sA.d50L !== null ? sA.d50L * 100 : null, sB.d50L !== null ? sB.d50L * 100 : null, { allowPct: false }),
    makeDelta('Center Time Ts (L)', 'ms', sA.centerTimeMsL, sB.centerTimeMsL),
    makeDelta('Mixing Time (L)', 'ms', sA.mixingTimeMsL, sB.mixingTimeMsL),
    makeDelta('L/R Correlation (Global)', '', sA.globalCorrelation, sB.globalCorrelation, { allowPct: false }),
    makeDelta('L/R Correlation (Late)', '', sA.lateCorrelation, sB.lateCorrelation, { allowPct: false }),
    makeDelta('Stereo Width Index (S/(M+S))', '', sA.stereoWidthIndex, sB.stereoWidthIndex, { allowPct: false }),
    makeDelta('Peak Amplitude (L)', '', sA.peakL, sB.peakL),
  ];

  // Match octave bands by center frequency
  const mapB = new Map<number, number | null>();
  for (const b of snapshotB.curves.octaveBandsL) {
    mapB.set(b.centerFreqHz, b.t20Sec);
  }
  const octaveBandDeltas = snapshotA.curves.octaveBandsL.map((bandA) => {
    const t20A = bandA.t20Sec;
    const t20B = mapB.has(bandA.centerFreqHz) ? mapB.get(bandA.centerFreqHz)! : null;
    const deltaAbsSec = t20A !== null && t20B !== null ? t20B - t20A : null;
    const deltaPct =
      deltaAbsSec !== null && t20A !== null && Math.abs(t20A) > 1e-6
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

  return {
    snapshotA,
    snapshotB,
    compatible: warnings.length === 0,
    compatibilityWarnings: warnings,
    sameGraphSignature: snapshotA.graphSignature === snapshotB.graphSignature,
    deltas,
    octaveBandDeltas,
  };
}

/**
 * Direct Legacy vs Causal Acoustic Comparison — Candles M2.3 (M2.3.13 & M2.3.14)
 *
 * Runs the EXACT same normalized graph and AnalysisConfig under both
 * `legacy_jacobi_1sample` and `causal_topological_v1` in deterministic offline
 * isolation, returning:
 *   - Full `AnalysisResult` + reproducible `AnalysisSnapshot` for both engines
 *   - Structured `ABComparisonResult` metric deltas
 *   - Sample-accurate onset arrival delta (samples & ms)
 *   - Total energy & RMS differences + exact RMS level-match gain in dB
 *     (for honest Original-Gain vs Level-Matched Audible A/B playback)
 */

import { compileDspGraph } from '../../compiler';
import { normalizeDspGraph } from '../../graph/normalizeGraph';
import { runAcousticAnalysisOnNormalizedGraph } from '../index';
import { ABComparisonResult, AnalysisConfig, AnalysisResult, AnalysisSnapshot, VisualGraphInput } from '../types';
import { compareAnalysisSnapshots } from './abCompare';
import { createAnalysisSnapshot } from './snapshots';

export interface LegacyVsCausalSummary {
  onsetLegacySample: number;
  onsetCausalSample: number;
  onsetDeltaSamples: number;
  onsetDeltaMs: number;
  energyLegacy: number;
  energyCausal: number;
  energyDeltaPct: number | null;
  rmsLegacy: number;
  rmsCausal: number;
  /** Exact gain (dB) to apply to Causal so its stereo RMS matches Legacy (explicitly displayed when level-matching is toggled ON). */
  levelMatchCausalGainDb: number;
  peakLegacy: number;
  peakCausal: number;
  maxSampleAbsDiff: number;
}

export interface LegacyVsCausalComparison {
  ok: true;
  legacyResult: AnalysisResult;
  causalResult: AnalysisResult;
  legacySnapshot: AnalysisSnapshot;
  causalSnapshot: AnalysisSnapshot;
  abComparison: ABComparisonResult;
  summary: LegacyVsCausalSummary;
}

export interface LegacyVsCausalError {
  ok: false;
  reason: string;
  algebraicCycleCount: number;
  diagnostics: Array<{ code: string; severity: string; message: string }>;
}

function findFirstActiveSample(bufL: Float32Array, bufR: Float32Array, threshold = 1e-7): number {
  const n = Math.min(bufL.length, bufR.length);
  for (let i = 0; i < n; i++) {
    if (Math.abs(bufL[i]) > threshold || Math.abs(bufR[i]) > threshold) return i;
  }
  return -1;
}

function computeStereoEnergy(bufL: Float32Array, bufR: Float32Array): { energy: number; rms: number; peak: number } {
  const n = Math.min(bufL.length, bufR.length);
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const l = bufL[i];
    const r = bufR[i];
    sumSq += 0.5 * (l * l + r * r);
    const p = Math.max(Math.abs(l), Math.abs(r));
    if (p > peak) peak = p;
  }
  const rms = n > 0 ? Math.sqrt(sumSq / n) : 0;
  return { energy: sumSq, rms, peak };
}

export function compareLegacyVsCausal(
  input: VisualGraphInput,
  baseConfig: Partial<AnalysisConfig> = {},
): LegacyVsCausalComparison | LegacyVsCausalError {
  const normalized = normalizeDspGraph(input.nodes, input.edges, input.macros ?? {});
  if (normalized.hasErrors) {
    const msgs = normalized.diagnostics
      .filter((d) => d.severity === 'ERROR')
      .map((d) => d.message);
    return {
      ok: false,
      reason: `Cannot compare invalid DSP graph: ${msgs.join('; ')}`,
      algebraicCycleCount: 0,
      diagnostics: normalized.diagnostics.map((d) => ({
        code: d.code,
        severity: d.severity,
        message: d.message,
      })),
    };
  }

  const sampleRate = baseConfig.sampleRate ?? 48000;
  const compiledCheck = compileDspGraph(normalized.graph, {
    sampleRate,
    memoryProfile: baseConfig.memoryProfile ?? 'flexible',
    conservativeCausality: Boolean(baseConfig.conservativeCausality),
  });
  if (!compiledCheck.ok || !compiledCheck.ir) {
    const cycleCount = compiledCheck.ir?.dependencyAnalysis.algebraicCycles.length ?? 0;
    const errMsgs = compiledCheck.diagnostics
      .filter((d) => d.severity === 'error')
      .map((d) => `[${d.code}] ${d.message}`)
      .join('; ');
    return {
      ok: false,
      reason:
        cycleCount > 0
          ? `Graph contains ${cycleCount} algebraic cycle(s) under causal_topological_v1: ${errMsgs}`
          : `Causal compilation failed: ${errMsgs}`,
      algebraicCycleCount: cycleCount,
      diagnostics: compiledCheck.diagnostics.map((d) => ({
        code: d.code,
        severity: d.severity,
        message: d.message,
      })),
    };
  }

  const legacyResult = runAcousticAnalysisOnNormalizedGraph(
    normalized.graph,
    normalized.diagnostics,
    {
      ...baseConfig,
      temporalSemantics: 'legacy_jacobi_1sample',
    },
    { presetName: input.presetName },
  );

  const causalResult = runAcousticAnalysisOnNormalizedGraph(
    normalized.graph,
    normalized.diagnostics,
    {
      ...baseConfig,
      temporalSemantics: 'causal_topological_v1',
    },
    { presetName: input.presetName },
  );

  const labelBase = input.presetName || 'Current Graph';
  const legacySnapshot = createAnalysisSnapshot(legacyResult, `${labelBase} [Legacy]`);
  const causalSnapshot = createAnalysisSnapshot(causalResult, `${labelBase} [Causal]`);
  const abComparison = compareAnalysisSnapshots(legacySnapshot, causalSnapshot);

  const onsetLegacySample = findFirstActiveSample(legacyResult.render.channelL, legacyResult.render.channelR);
  const onsetCausalSample = findFirstActiveSample(causalResult.render.channelL, causalResult.render.channelR);
  const onsetDeltaSamples =
    onsetLegacySample >= 0 && onsetCausalSample >= 0 ? onsetCausalSample - onsetLegacySample : 0;
  const onsetDeltaMs = (onsetDeltaSamples / legacyResult.render.sampleRate) * 1000;

  const legStats = computeStereoEnergy(legacyResult.render.channelL, legacyResult.render.channelR);
  const cauStats = computeStereoEnergy(causalResult.render.channelL, causalResult.render.channelR);
  const energyDeltaPct =
    legStats.energy > 1e-18 ? ((cauStats.energy - legStats.energy) / legStats.energy) * 100 : null;
  const levelMatchCausalGainDb =
    legStats.rms > 1e-9 && cauStats.rms > 1e-9
      ? 20 * Math.log10(legStats.rms / cauStats.rms)
      : 0;

  const nMin = Math.min(legacyResult.render.channelL.length, causalResult.render.channelL.length);
  let maxSampleAbsDiff = 0;
  for (let i = 0; i < nMin; i++) {
    const dL = Math.abs(legacyResult.render.channelL[i] - causalResult.render.channelL[i]);
    const dR = Math.abs(legacyResult.render.channelR[i] - causalResult.render.channelR[i]);
    const d = Math.max(dL, dR);
    if (d > maxSampleAbsDiff) maxSampleAbsDiff = d;
  }

  return {
    ok: true,
    legacyResult,
    causalResult,
    legacySnapshot,
    causalSnapshot,
    abComparison,
    summary: {
      onsetLegacySample,
      onsetCausalSample,
      onsetDeltaSamples,
      onsetDeltaMs,
      energyLegacy: legStats.energy,
      energyCausal: cauStats.energy,
      energyDeltaPct,
      rmsLegacy: legStats.rms,
      rmsCausal: cauStats.rms,
      levelMatchCausalGainDb,
      peakLegacy: legStats.peak,
      peakCausal: cauStats.peak,
      maxSampleAbsDiff,
    },
  };
}

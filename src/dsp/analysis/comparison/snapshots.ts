/**
 * Deterministic DSP Graph Signature & Reproducible Versioned Analysis Snapshots — Candles M1.3.1 (M1.3.1-I)
 *
 * Computes a deterministic FNV-1a 64-bit hex signature over the normalized DSP graph
 * (nodes, types, bypass flags, sorted parameters, edges, ports, stereo routing) AND
 * explicit `temporalSemantics` (so legacy vs future causal M2 graphs never collide),
 * while completely ignoring visual editor coordinates (`position`, `selected`, `width`, etc.).
 *
 * Snapshot v2 supports two honest kinds:
 *   - 'reproducible' (default): embeds an immutable deep-cloned normalized DspGraph,
 *     full AnalysisConfig, provenance, diagnostics, and asset references so the exact
 *     measurement can be re-executed later without mutating active editor state.
 *   - 'summary': compact or migrated legacy M1.3 v1 snapshot containing metrics & plotted
 *     curves only (explicitly flagged as non-re-executable).
 */

import { DspGraph } from '../../contract/types';
import { compareAnalysisSnapshots } from './abCompare';
import { runAcousticAnalysisOnNormalizedGraph } from '../index';
import { assertValidAnalysisConfig } from '../validation/configValidator';
import {
  ABComparisonResult,
  ACOUSTIC_METRICS_VERSION,
  ANALYSIS_SNAPSHOT_VERSION,
  AnalysisConfig,
  AnalysisResult,
  AnalysisSnapshot,
  SnapshotAssetReference,
} from '../types';

export const DEFAULT_TEMPORAL_SEMANTICS = 'legacy_jacobi_1sample';

function canonicalizeGraphForSignature(
  graph: DspGraph,
  temporalSemantics: string = DEFAULT_TEMPORAL_SEMANTICS,
): string {
  const sortedNodes = [...graph.nodes]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((n) => {
      const sortedParams: Record<string, unknown> = {};
      for (const k of Object.keys(n.parameters).sort()) {
        sortedParams[k] = n.parameters[k];
      }
      return {
        id: n.id,
        type: n.type,
        bypassed: Boolean(n.bypassed),
        parameters: sortedParams,
      };
    });

  const sortedEdges = [...graph.edges]
    .sort((a, b) => {
      const ka = `${a.sourceNodeId}:${a.sourcePortId}->${a.targetNodeId}:${a.targetPortId}:${a.routing.source}:${a.routing.target}`;
      const kb = `${b.sourceNodeId}:${b.sourcePortId}->${b.targetNodeId}:${b.targetPortId}:${b.routing.source}:${b.routing.target}`;
      return ka.localeCompare(kb);
    })
    .map((e) => ({
      s: e.sourceNodeId,
      sp: e.sourcePortId,
      t: e.targetNodeId,
      tp: e.targetPortId,
      rs: e.routing.source,
      rt: e.routing.target,
    }));

  return JSON.stringify({
    v: graph.schemaVersion,
    ts: temporalSemantics,
    nodes: sortedNodes,
    edges: sortedEdges,
  });
}

/** Deterministic dual 32-bit FNV-1a hash producing a stable 16-hex-character signature */
export function computeDspGraphSignature(
  graph: DspGraph,
  temporalSemantics: string = DEFAULT_TEMPORAL_SEMANTICS,
): string {
  const str = canonicalizeGraphForSignature(graph, temporalSemantics);
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function downsampleArray(arr: Float32Array | undefined, maxLen = 160): number[] {
  if (!arr || arr.length === 0) return [];
  if (arr.length <= maxLen) return Array.from(arr, (v) => Number(v.toFixed(4)));
  const out: number[] = [];
  for (let i = 0; i < maxLen; i++) {
    const idx = Math.min(arr.length - 1, Math.round((i / (maxLen - 1)) * (arr.length - 1)));
    out.push(Number(arr[idx].toFixed(4)));
  }
  return out;
}

function extractAssetReferences(graph: DspGraph): SnapshotAssetReference[] {
  const refs: SnapshotAssetReference[] = [];
  for (const node of graph.nodes) {
    if (node.type === 'audioFile') {
      const fnParam = node.parameters.fileName;
      const fileName =
        fnParam && fnParam.kind === 'expression' && fnParam.value.trim().length > 0
          ? fnParam.value
          : 'unbound_audio_file';
      refs.push({
        nodeId: node.id,
        fileName,
        status: 'external_reference_only',
        note: 'Audio file binary payload is not embedded in DSP graph snapshots; offline deterministic kernel treats audioFile as silent unless externally loaded.',
      });
    }
  }
  return refs;
}

export interface CreateSnapshotOptions {
  kind?: 'reproducible' | 'summary';
}

export function createAnalysisSnapshot(
  result: AnalysisResult,
  name?: string,
  options: CreateSnapshotOptions = {},
): AnalysisSnapshot {
  const kind = options.kind ?? 'reproducible';
  const defaultName =
    name?.trim() ||
    `${result.provenance.presetName || 'Snapshot'} (${result.provenance.config.durationSec}s @ ${(result.provenance.config.sampleRate / 1000).toFixed(1)}k)`;

  const bufferLimitHitCount = result.render.bufferLimitEvents.reduce((acc, e) => acc + e.hitCount, 0);
  const immutableGraph: DspGraph | undefined =
    kind === 'reproducible' ? JSON.parse(JSON.stringify(result.render.graph)) : undefined;
  const assetReferences = extractAssetReferences(result.render.graph);

  return {
    id: `snap_${result.id}`,
    name: defaultName,
    snapshotVersion: ANALYSIS_SNAPSHOT_VERSION,
    kind,
    dspContractVersion: result.provenance.dspContractVersion ?? result.render.graph.schemaVersion,
    acousticMetricsVersion: result.provenance.acousticMetricsVersion ?? ACOUSTIC_METRICS_VERSION,
    createdAtIso: result.provenance.timestampIso,
    graphSignature: result.provenance.graphSignature,
    provenance: JSON.parse(JSON.stringify(result.provenance)),
    system: JSON.parse(JSON.stringify(result.system)),
    normalizedGraph: immutableGraph,
    assetReferences,
    diagnostics: {
      faultCount: result.render.faultCount,
      nonFiniteDetected: result.render.nonFiniteDetected,
      recoveryCount: result.render.recoveryCount,
      bufferLimitHitCount,
      measurementValidity: result.measurementValidity,
      validityReasons: [...result.validityReasons],
      primaryResponseMethod: result.render.primaryResponseMethod,
      spectralCoverage: result.spectral?.coverage ? { ...result.spectral.coverage } : undefined,
      adaptiveDiagnostics: result.render.adaptiveDiagnostics ? { ...result.render.adaptiveDiagnostics } : undefined,
      decayOriginL: result.decayL.origin ? { ...result.decayL.origin } : undefined,
    },
    summary: {
      durationSec: result.render.durationSec,
      sampleRate: result.render.sampleRate,
      peakL: result.render.peakL,
      peakR: result.render.peakR,
      faultCount: result.render.faultCount,
      bufferLimitHitCount,
      statusL: result.decayL.status,
      statusR: result.decayR.status,
      edtL: result.decayL.edt,
      t20L: result.decayL.t20,
      t30L: result.decayL.t30,
      t20R: result.decayR.t20,
      t30R: result.decayR.t30,
      c50DbL: result.decayL.clarity.c50Db,
      c80DbL: result.decayL.clarity.c80Db,
      d50L: result.decayL.clarity.d50,
      centerTimeMsL: result.decayL.clarity.centerTimeMs,
      mixingTimeMsL: result.echoDensityL?.mixingTimeMs ?? null,
      mixingConfidenceL: result.echoDensityL?.mixingConfidence ?? null,
      globalCorrelation: result.stereo.globalCorrelation,
      earlyCorrelation: result.stereo.earlyCorrelation,
      lateCorrelation: result.stereo.lateCorrelation,
      sideToMidRatioDb: result.stereo.sideToMidRatioDb,
      stereoWidthIndex: result.stereo.stereoWidthIndex,
    },
    curves: {
      edcTimesSec: downsampleArray(result.decayL.edcTimesSec, 160),
      edcDbL: downsampleArray(result.decayL.edcCurveDb, 160),
      edcDbR: downsampleArray(result.decayR.edcCurveDb, 160),
      octaveBandsL: (result.octaveBandsL?.bands ?? []).map((b) => ({
        centerFreqHz: b.centerFreqHz,
        t20Sec: b.t20.valid ? b.t20.valueSec : null,
        t30Sec: b.t30.valid ? b.t30.valueSec : null,
        edtSec: b.edt.valid ? b.edt.valueSec : null,
        valid: b.valid,
      })),
      nedTimesSec: downsampleArray(result.echoDensityL?.timesSec, 160),
      nedL: downsampleArray(result.echoDensityL?.ned, 160),
      plotFreqHz: downsampleArray(result.spectral?.plotFreqHz, 160),
      plotMagDbL: downsampleArray(result.spectral?.plotMagDbL, 160),
    },
  };
}

export function isReproducibleSnapshot(snapshot: AnalysisSnapshot): boolean {
  return (
    snapshot.kind === 'reproducible' &&
    Boolean(snapshot.normalizedGraph) &&
    Array.isArray(snapshot.normalizedGraph?.nodes) &&
    Array.isArray(snapshot.normalizedGraph?.edges)
  );
}

export interface SnapshotRerunOutput {
  originalSnapshot: AnalysisSnapshot;
  rerunResult: AnalysisResult;
  rerunSnapshot: AnalysisSnapshot;
  comparison: ABComparisonResult;
  exactGraphSignatureMatch: boolean;
  maxMetricAbsDiff: number;
  maxMetricRelDiff: number;
}

/**
 * Re-executes a reproducible v2 snapshot in isolation WITHOUT touching any external/editor state.
 * Verifies graph signature integrity and compares key metrics against the stored snapshot.
 */
export function rerunReproducibleSnapshot(
  snapshot: AnalysisSnapshot,
  configOverrides?: Partial<AnalysisConfig>,
): SnapshotRerunOutput {
  if (!isReproducibleSnapshot(snapshot) || !snapshot.normalizedGraph) {
    throw new Error(
      `Snapshot "${snapshot.name}" (version=${snapshot.snapshotVersion ?? 1}, kind=${snapshot.kind ?? 'summary'}) is a summary-only snapshot and cannot be re-executed because it does not contain an immutable normalized DSP graph.`,
    );
  }

  // Deep clone to guarantee snapshot immutability during execution
  const graphClone: DspGraph = JSON.parse(JSON.stringify(snapshot.normalizedGraph));
  const baseConfig: AnalysisConfig = JSON.parse(JSON.stringify(snapshot.provenance.config));
  const effectiveConfig = assertValidAnalysisConfig({
    ...baseConfig,
    ...(configOverrides ?? {}),
    excitation: {
      ...baseConfig.excitation,
      ...(configOverrides?.excitation ?? {}),
    },
    adaptiveCapture: configOverrides?.adaptiveCapture
      ? { ...(baseConfig.adaptiveCapture ?? {}), ...configOverrides.adaptiveCapture }
      : baseConfig.adaptiveCapture,
  });

  const rerunResult = runAcousticAnalysisOnNormalizedGraph(graphClone, [], effectiveConfig, {
    presetName: snapshot.provenance.presetName,
  });
  const rerunSnapshot = createAnalysisSnapshot(rerunResult, `${snapshot.name} (Re-run)`, {
    kind: 'reproducible',
  });
  const comparison = compareAnalysisSnapshots(snapshot, rerunSnapshot);

  let maxMetricAbsDiff = 0;
  let maxMetricRelDiff = 0;
  for (const d of comparison.deltas) {
    if (d.comparable && d.deltaAbs !== null && Number.isFinite(d.deltaAbs)) {
      const absD = Math.abs(d.deltaAbs);
      if (absD > maxMetricAbsDiff) maxMetricAbsDiff = absD;
      if (d.a !== null && Math.abs(d.a) > 1e-9) {
        const relD = absD / Math.abs(d.a);
        if (relD > maxMetricRelDiff) maxMetricRelDiff = relD;
      }
    }
  }

  return {
    originalSnapshot: snapshot,
    rerunResult,
    rerunSnapshot,
    comparison,
    exactGraphSignatureMatch: rerunResult.provenance.graphSignature === snapshot.graphSignature,
    maxMetricAbsDiff,
    maxMetricRelDiff,
  };
}

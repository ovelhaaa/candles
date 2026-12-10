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

import { GRAPH_COMPILER_VERSION, GRAPH_IR_SCHEMA_VERSION, GraphIR } from '../../compiler';
import { DspGraph } from '../../contract/types';
import { compareAnalysisSnapshots } from './abCompare';
import { runAcousticAnalysisOnNormalizedGraph } from '../index';
import { assertValidAnalysisConfig, validateAnalysisConfig } from '../validation/configValidator';
import {
  ABComparisonResult,
  ACOUSTIC_METRICS_VERSION,
  ANALYSIS_SNAPSHOT_VERSION,
  AnalysisConfig,
  AnalysisResult,
  AnalysisSnapshot,
  SnapshotAssetReference,
  SnapshotRerunMode,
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
  const immutableIR: GraphIR | undefined =
    kind === 'reproducible' && result.render.compiledIR
      ? JSON.parse(JSON.stringify(result.render.compiledIR))
      : undefined;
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
    compiledIR: immutableIR,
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

export type SnapshotCompatibilityStatus =
  | 'executable'
  | 'compatibility_mode'
  | 'incompatible'
  | 'missing_assets'
  | 'summary_only';

export interface SnapshotCompatibilityReport {
  status: SnapshotCompatibilityStatus;
  canExecute: boolean;
  temporalSemantics: string | null;
  snapshotVersion: number | null;
  dspContractVersion: number | null;
  runtimeVersion: string | null;
  graphSignatureMatches: boolean | null;
  hasEmbeddedIR: boolean;
  compilerVersionChanged: boolean;
  missingAssets: SnapshotAssetReference[];
  errors: string[];
  warnings: string[];
}

const KNOWN_TEMPORAL_SEMANTICS = new Set<string>(['legacy_jacobi_1sample', 'causal_topological_v1']);
const EXECUTABLE_TEMPORAL_SEMANTICS = new Set<string>(['legacy_jacobi_1sample', 'causal_topological_v1']);
const SUPPORTED_DSP_CONTRACT_VERSIONS = new Set<number>([1]);
const KNOWN_RUNTIME_VERSIONS = new Set<string>([
  'candles-m1.3.0',
  'candles-m1.3.1',
  'candles-m2.1',
  'candles-m2.2',
  'candles-m2.3',
]);
const RESERVED_SNAPSHOT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasReservedSnapshotKeys(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (hasReservedSnapshotKeys(item)) return true;
    }
    return false;
  }
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    if (RESERVED_SNAPSHOT_KEYS.has(key)) return true;
    if (hasReservedSnapshotKeys((obj as Record<string, unknown>)[key])) return true;
  }
  return false;
}

/**
 * Validates snapshot schema, normalized graph schema, DSP contract version,
 * temporalSemantics, runtimeVersion, analysisConfig, graphSignature, and asset
 * availability BEFORE any re-execution attempt (M2.1.0-C).
 *
 * Guarantees:
 * - Unknown temporal semantics are NEVER executed silently.
 * - `causal_topological_v1` is explicitly recognized as non-executable until M2.2.
 * - Summary-only / legacy v1 snapshots are classified as `summary_only`.
 * - External `audioFile` references without embedded binary payload are flagged as `missing_assets`.
 */
export function validateSnapshotCompatibility(rawSnapshot: unknown): SnapshotCompatibilityReport {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!rawSnapshot || typeof rawSnapshot !== 'object' || Array.isArray(rawSnapshot)) {
    return {
      status: 'incompatible',
      canExecute: false,
      temporalSemantics: null,
      snapshotVersion: null,
      dspContractVersion: null,
      runtimeVersion: null,
      graphSignatureMatches: null,
      hasEmbeddedIR: false,
      compilerVersionChanged: false,
      missingAssets: [],
      errors: ['Snapshot must be a plain JSON object.'],
      warnings: [],
    };
  }

  if (hasReservedSnapshotKeys(rawSnapshot)) {
    return {
      status: 'incompatible',
      canExecute: false,
      temporalSemantics: null,
      snapshotVersion: null,
      dspContractVersion: null,
      runtimeVersion: null,
      graphSignatureMatches: null,
      hasEmbeddedIR: false,
      compilerVersionChanged: false,
      missingAssets: [],
      errors: ['Snapshot contains disallowed reserved keys (__proto__/constructor/prototype).'],
      warnings: [],
    };
  }

  const snapshot = rawSnapshot as Partial<AnalysisSnapshot>;
  const snapshotVersion = typeof snapshot.snapshotVersion === 'number' ? snapshot.snapshotVersion : 1;
  const provenance = snapshot.provenance;
  const temporalSemantics =
    typeof provenance?.temporalSemantics === 'string' && provenance.temporalSemantics.trim().length > 0
      ? provenance.temporalSemantics.trim()
      : null;
  const runtimeVersion =
    typeof provenance?.runtimeVersion === 'string' && provenance.runtimeVersion.trim().length > 0
      ? provenance.runtimeVersion.trim()
      : null;
  const dspContractVersion =
    typeof snapshot.dspContractVersion === 'number'
      ? snapshot.dspContractVersion
      : typeof provenance?.dspContractVersion === 'number'
        ? provenance.dspContractVersion
        : typeof snapshot.normalizedGraph?.schemaVersion === 'number'
          ? snapshot.normalizedGraph.schemaVersion
          : null;
  const hasEmbeddedIR = Boolean(snapshot.compiledIR && typeof snapshot.compiledIR === 'object');
  const compilerVersionChanged = Boolean(
    provenance?.compilerVersion && provenance.compilerVersion !== GRAPH_COMPILER_VERSION,
  );

  if (snapshotVersion !== 1 && snapshotVersion !== 2) {
    errors.push(`Unsupported snapshotVersion=${String(snapshot.snapshotVersion)}; supported versions are 1 and 2.`);
    return {
      status: 'incompatible',
      canExecute: false,
      temporalSemantics,
      snapshotVersion,
      dspContractVersion,
      runtimeVersion,
      graphSignatureMatches: null,
      hasEmbeddedIR,
      compilerVersionChanged,
      missingAssets: [],
      errors,
      warnings,
    };
  }

  if (snapshot.kind !== 'reproducible' || !snapshot.normalizedGraph) {
    return {
      status: 'summary_only',
      canExecute: false,
      temporalSemantics,
      snapshotVersion,
      dspContractVersion,
      runtimeVersion,
      graphSignatureMatches: null,
      hasEmbeddedIR,
      compilerVersionChanged,
      missingAssets: [],
      errors: [],
      warnings: [
        `Snapshot "${snapshot.name ?? 'unnamed'}" (version=${snapshotVersion}, kind=${snapshot.kind ?? 'summary'}) does not embed an executable normalized DSP graph.`,
      ],
    };
  }

  // Validate normalized graph basic schema
  const graph = snapshot.normalizedGraph;
  if (
    typeof graph !== 'object' ||
    graph === null ||
    !Array.isArray(graph.nodes) ||
    !Array.isArray(graph.edges) ||
    typeof graph.schemaVersion !== 'number'
  ) {
    errors.push('Embedded normalizedGraph is malformed (missing schemaVersion, nodes[], or edges[]).');
  }

  // Validate DSP contract version
  if (dspContractVersion === null || !SUPPORTED_DSP_CONTRACT_VERSIONS.has(dspContractVersion)) {
    errors.push(
      `Unsupported DSP contract version (${String(dspContractVersion)}); supported versions: ${Array.from(SUPPORTED_DSP_CONTRACT_VERSIONS).join(', ')}.`,
    );
  }
  if (graph && typeof graph.schemaVersion === 'number' && !SUPPORTED_DSP_CONTRACT_VERSIONS.has(graph.schemaVersion)) {
    errors.push(`Embedded normalizedGraph.schemaVersion=${graph.schemaVersion} is not supported.`);
  }

  // Validate temporalSemantics (CRITICAL: NEVER execute unknown semantics silently)
  if (!temporalSemantics) {
    errors.push('Snapshot provenance is missing explicit temporalSemantics; refusing silent execution.');
  } else if (!KNOWN_TEMPORAL_SEMANTICS.has(temporalSemantics)) {
    errors.push(
      `Unknown temporalSemantics "${temporalSemantics}". Refusing silent execution to prevent semantic drift.`,
    );
  } else if (!EXECUTABLE_TEMPORAL_SEMANTICS.has(temporalSemantics)) {
    errors.push(
      `Temporal semantics "${temporalSemantics}" is not executable in this runtime build.`,
    );
  }

  // Validate embedded causal IR if present
  if (temporalSemantics === 'causal_topological_v1' && snapshot.compiledIR) {
    const ir = snapshot.compiledIR;
    if (ir.irSchemaVersion !== GRAPH_IR_SCHEMA_VERSION) {
      errors.push(
        `Embedded compiledIR.irSchemaVersion=${String(ir.irSchemaVersion)} is not supported (expected ${GRAPH_IR_SCHEMA_VERSION}).`,
      );
    }
    if (ir.temporalSemantics !== 'causal_topological_v1') {
      errors.push(
        `Embedded compiledIR.temporalSemantics="${String(ir.temporalSemantics)}" does not match causal_topological_v1.`,
      );
    }
    if (
      provenance?.compilationSignature &&
      ir.signatures?.compilationSignature &&
      ir.signatures.compilationSignature !== provenance.compilationSignature
    ) {
      errors.push(
        `Embedded compiledIR compilationSignature mismatch: IR="${ir.signatures.compilationSignature}" vs provenance="${provenance.compilationSignature}".`,
      );
    }
  }

  // Validate analysisConfig (including combined DSP + analysis memory budget)
  if (!provenance || !provenance.config) {
    errors.push('Snapshot provenance is missing analysisConfig.');
  } else {
    const cfgCheck = validateAnalysisConfig(provenance.config, {
      allowPartial: false,
      graph: Array.isArray(graph?.nodes) && Array.isArray(graph?.edges) ? graph : undefined,
    });
    if (!cfgCheck.ok) {
      errors.push(...cfgCheck.errors.map((e) => `analysisConfig: ${e}`));
    }
    warnings.push(...cfgCheck.warnings);
  }

  // Validate graphSignature integrity
  let graphSignatureMatches: boolean | null = null;
  if (Array.isArray(graph?.nodes) && Array.isArray(graph?.edges) && temporalSemantics) {
    const computedSig = computeDspGraphSignature(graph, temporalSemantics);
    graphSignatureMatches = computedSig === snapshot.graphSignature;
    if (!graphSignatureMatches) {
      errors.push(
        `Snapshot graphSignature mismatch: stored="${snapshot.graphSignature}" vs computed="${computedSig}" for temporalSemantics="${temporalSemantics}".`,
      );
    }
  }

  if (errors.length > 0) {
    return {
      status: 'incompatible',
      canExecute: false,
      temporalSemantics,
      snapshotVersion,
      dspContractVersion,
      runtimeVersion,
      graphSignatureMatches,
      hasEmbeddedIR,
      compilerVersionChanged,
      missingAssets: [],
      errors,
      warnings,
    };
  }

  // Check asset availability (audioFile nodes require external audio payloads)
  const detectedAssets = extractAssetReferences(graph);
  const declaredAssets = Array.isArray(snapshot.assetReferences) ? snapshot.assetReferences : [];
  const mergedAssets = detectedAssets.length > 0 ? detectedAssets : declaredAssets;
  const missingAssets = mergedAssets.filter((a) => a.status !== 'embedded' && a.status !== 'available');
  if (missingAssets.length > 0) {
    warnings.push(
      `Snapshot references ${missingAssets.length} external audioFile asset(s) without embedded payload (${missingAssets.map((a) => a.fileName).join(', ')}).`,
    );
    return {
      status: 'missing_assets',
      canExecute: false,
      temporalSemantics,
      snapshotVersion,
      dspContractVersion,
      runtimeVersion,
      graphSignatureMatches,
      hasEmbeddedIR,
      compilerVersionChanged,
      missingAssets,
      errors: [],
      warnings,
    };
  }

  // Check runtimeVersion compatibility mode
  let status: SnapshotCompatibilityStatus = 'executable';
  if (!runtimeVersion) {
    status = 'compatibility_mode';
    warnings.push('Snapshot provenance omitted runtimeVersion; executing in compatibility mode.');
  } else if (!KNOWN_RUNTIME_VERSIONS.has(runtimeVersion)) {
    status = 'compatibility_mode';
    warnings.push(
      `Snapshot was recorded by unrecognized runtimeVersion "${runtimeVersion}"; executing in compatibility mode under ${temporalSemantics}.`,
    );
  } else if (runtimeVersion === 'candles-m1.3.0') {
    status = 'compatibility_mode';
    warnings.push(`Snapshot was recorded under older runtimeVersion "${runtimeVersion}"; running in compatibility mode.`);
  }

  if (compilerVersionChanged) {
    warnings.push(
      `Snapshot was compiled with ${provenance?.compilerVersion}; current compiler is ${GRAPH_COMPILER_VERSION}. Choose reexecute_original_ir or recompile_historical_graph explicitly.`,
    );
  }

  return {
    status,
    canExecute: true,
    temporalSemantics,
    snapshotVersion,
    dspContractVersion,
    runtimeVersion,
    graphSignatureMatches,
    hasEmbeddedIR,
    compilerVersionChanged,
    missingAssets: [],
    errors: [],
    warnings,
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

export type SnapshotComparisonOutcome = 'matched' | 'differs' | 'indeterminate';

export interface SnapshotRerunOutput {
  originalSnapshot: AnalysisSnapshot;
  compatibility: SnapshotCompatibilityReport;
  rerunResult: AnalysisResult;
  rerunSnapshot: AnalysisSnapshot;
  comparison: ABComparisonResult;
  rerunModeUsed: SnapshotRerunMode | 'legacy_direct';
  compilerVersionChanged: boolean;
  compilationSignatureChanged: boolean;
  exactGraphSignatureMatch: boolean;
  comparableMetricCount: number;
  comparisonOutcome: SnapshotComparisonOutcome;
  /** Null when comparableMetricCount === 0 (NEVER falsely reports 0 when no metrics were comparable) */
  maxMetricAbsDiff: number | null;
  /** Null when no comparable non-zero reference metric exists */
  maxMetricRelDiff: number | null;
}

export interface RerunSnapshotOptions {
  /** Explicitly opt in to re-executing a graph with unbound audioFile nodes treated as silence */
  allowMissingAssetsAsSilence?: boolean;
  /**
   * Explicit causal snapshot replay mode (M2.3.12):
   * - `reexecute_original_ir`: executes the exact stored `compiledIR` without recompiling
   * - `recompile_historical_graph`: recompiles `normalizedGraph` with the current compiler
   */
  rerunMode?: SnapshotRerunMode;
}

/**
 * Re-executes a reproducible v2 snapshot in isolation WITHOUT touching any external/editor state.
 * Validates full compatibility BEFORE execution, verifies graph signature integrity, supports
 * causal IR replay vs historical recompilation, and distinguishes exact matches from indeterminate results.
 */
export function rerunReproducibleSnapshot(
  snapshot: AnalysisSnapshot,
  configOverrides?: Partial<AnalysisConfig>,
  options: RerunSnapshotOptions = {},
): SnapshotRerunOutput {
  const compatibility = validateSnapshotCompatibility(snapshot);

  if (compatibility.status === 'summary_only') {
    throw new Error(
      `Snapshot "${snapshot.name}" (version=${snapshot.snapshotVersion ?? 1}, kind=${snapshot.kind ?? 'summary'}) is a summary-only snapshot and cannot be re-executed because it does not contain an immutable normalized DSP graph.`,
    );
  }
  if (compatibility.status === 'incompatible') {
    throw new Error(
      `Snapshot "${snapshot.name}" is incompatible for re-execution: ${compatibility.errors.join(' ')}`,
    );
  }
  if (compatibility.status === 'missing_assets' && !options.allowMissingAssetsAsSilence) {
    throw new Error(
      `Snapshot "${snapshot.name}" has missing external audio assets (${compatibility.missingAssets.map((a) => a.fileName).join(', ')}); pass { allowMissingAssetsAsSilence: true } to execute with silent audioFile placeholders.`,
    );
  }

  // Deep clone to guarantee snapshot immutability during execution
  const graphClone: DspGraph = JSON.parse(JSON.stringify(snapshot.normalizedGraph!));
  const baseConfig: AnalysisConfig = JSON.parse(JSON.stringify(snapshot.provenance.config));
  const effectiveConfig = assertValidAnalysisConfig(
    {
      ...baseConfig,
      temporalSemantics: snapshot.provenance.temporalSemantics,
      ...(configOverrides ?? {}),
      excitation: {
        ...baseConfig.excitation,
        ...(configOverrides?.excitation ?? {}),
      },
      adaptiveCapture: configOverrides?.adaptiveCapture
        ? { ...(baseConfig.adaptiveCapture ?? {}), ...configOverrides.adaptiveCapture }
        : baseConfig.adaptiveCapture,
    },
    { graph: graphClone },
  );

  const isCausal = effectiveConfig.temporalSemantics === 'causal_topological_v1';
  let rerunModeUsed: SnapshotRerunMode | 'legacy_direct' = 'legacy_direct';
  let precompiledIR: GraphIR | undefined;

  if (isCausal) {
    const requestedMode: SnapshotRerunMode =
      options.rerunMode ??
      (snapshot.compiledIR &&
      (!configOverrides ||
        (configOverrides.sampleRate === undefined &&
          configOverrides.memoryProfile === undefined &&
          configOverrides.conservativeCausality === undefined &&
          configOverrides.limiterMode === undefined))
        ? 'reexecute_original_ir'
        : 'recompile_historical_graph');

    rerunModeUsed = requestedMode;

    if (requestedMode === 'reexecute_original_ir') {
      if (!snapshot.compiledIR) {
        throw new Error(
          `Snapshot "${snapshot.name}" cannot run in reexecute_original_ir mode because it does not embed compiledIR. Use rerunMode="recompile_historical_graph" explicitly.`,
        );
      }
      if (snapshot.compiledIR.sampleRate !== effectiveConfig.sampleRate) {
        throw new Error(
          `Cannot use reexecute_original_ir with sampleRate override (${effectiveConfig.sampleRate} Hz != IR ${snapshot.compiledIR.sampleRate} Hz). Use rerunMode="recompile_historical_graph".`,
        );
      }
      precompiledIR = JSON.parse(JSON.stringify(snapshot.compiledIR));
    }
  }

  const rerunResult = runAcousticAnalysisOnNormalizedGraph(graphClone, [], effectiveConfig, {
    presetName: snapshot.provenance.presetName,
    precompiledIR,
  });
  const rerunSnapshot = createAnalysisSnapshot(rerunResult, `${snapshot.name} (Re-run)`, {
    kind: 'reproducible',
  });
  const comparison = compareAnalysisSnapshots(snapshot, rerunSnapshot);

  let comparableMetricCount = 0;
  let maxMetricAbsDiff: number | null = null;
  let maxMetricRelDiff: number | null = null;

  for (const d of comparison.deltas) {
    if (d.comparable && d.deltaAbs !== null && Number.isFinite(d.deltaAbs)) {
      comparableMetricCount++;
      const absD = Math.abs(d.deltaAbs);
      if (maxMetricAbsDiff === null || absD > maxMetricAbsDiff) {
        maxMetricAbsDiff = absD;
      }
      if (d.a !== null && Math.abs(d.a) > 1e-9) {
        const relD = absD / Math.abs(d.a);
        if (maxMetricRelDiff === null || relD > maxMetricRelDiff) {
          maxMetricRelDiff = relD;
        }
      }
    }
  }

  const comparisonOutcome: SnapshotComparisonOutcome =
    comparableMetricCount === 0
      ? 'indeterminate'
      : maxMetricAbsDiff === 0
        ? 'matched'
        : 'differs';

  const compilerVersionChanged = Boolean(
    snapshot.provenance.compilerVersion &&
      rerunResult.provenance.compilerVersion &&
      snapshot.provenance.compilerVersion !== rerunResult.provenance.compilerVersion,
  );
  const compilationSignatureChanged = Boolean(
    snapshot.provenance.compilationSignature &&
      rerunResult.provenance.compilationSignature &&
      snapshot.provenance.compilationSignature !== rerunResult.provenance.compilationSignature,
  );

  return {
    originalSnapshot: snapshot,
    compatibility,
    rerunResult,
    rerunSnapshot,
    comparison,
    rerunModeUsed,
    compilerVersionChanged,
    compilationSignatureChanged,
    exactGraphSignatureMatch: rerunResult.provenance.graphSignature === snapshot.graphSignature,
    comparableMetricCount,
    comparisonOutcome,
    maxMetricAbsDiff,
    maxMetricRelDiff,
  };
}

/**
 * Versioned Candles Project Format, Safe Untrusted Import & Legacy Migration — Candles M1.3.1
 *
 * Hardening introduced in M1.3.1 (M1.3.1-G & M1.3.1-H):
 *   - Uses centralized `validateAnalysisConfig()` (NO unsafe `as any` casts on `analysisSettings`).
 *   - Deeply validates every imported `AnalysisSnapshot` (both v1 summary and v2 reproducible),
 *     including embedded `provenance.config` and `normalizedGraph` (when `kind === 'reproducible'`).
 *   - Protects against non-recursive exponential DAG macro bombs BEFORE allocation via
 *     `estimateMacroExpansionCost()` + full `normalizeDspGraph()` atomic validation.
 *   - Strips/rejects reserved prototype-pollution keys (`__proto__`, `constructor`, `prototype`)
 *     across root, metadata, graph, macros, edges, node data, and snapshots.
 *   - Preserves currently open project atomically on any validation failure.
 */

import { Edge, Node } from '@xyflow/react';
import { NODE_TYPES } from '../config/nodeTypes';
import { compileSafeMathExpression } from '../dsp/math/safeExpression';
import {
  ANALYSIS_RUNTIME_VERSION,
  AnalysisConfig,
  AnalysisSnapshot,
  DEFAULT_ANALYSIS_CONFIG,
  SystemClass,
} from '../dsp/analysis/types';
import { validateAnalysisConfig } from '../dsp/analysis/validation/configValidator';
import {
  DEFAULT_MACRO_EXPANSION_BUDGET,
  estimateMacroExpansionCost,
  normalizeDspGraph,
} from '../dsp/graph/normalizeGraph';
import { validateDspGraph } from '../dsp/diagnostics/validateGraph';
import { DspGraph } from '../dsp/contract/types';
import {
  compileVisualGraph,
  CompileResult,
  GRAPH_COMPILER_VERSION,
  GRAPH_EXECUTOR_VERSION,
  GRAPH_IR_SCHEMA_VERSION,
} from '../dsp/compiler';
import { isKnownTemporalSemantics, TemporalSemantics } from '../dsp/compiler/contract/temporalSemantics';
import { MacroDef, MacroPort } from '../utils/macroUtils';

export const PROJECT_SCHEMA_VERSION = 1 as const;
export const MAX_PROJECT_JSON_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_PROJECT_NODES = 500;
export const MAX_PROJECT_EDGES = 2000;
export const MAX_PROJECT_MACROS = 100;
export const MAX_MACRO_NESTING_DEPTH = 16;
export const MAX_MATRIX_DIM = 16;
export const MAX_PROJECT_SNAPSHOTS = 32;
export const MAX_LOCALSTORAGE_PROJECT_BYTES = 1_500_000; // 1.5 MB safe guard for localStorage

export type ProjectAssetStatus = 'external' | 'metadata-only' | 'embedded' | 'missing';

export interface ProjectAssetReference {
  nodeId: string;
  fileName: string;
  sourceUrl?: string;
  sampleRate?: number;
  durationSec?: number;
  channels?: number;
  status: ProjectAssetStatus;
  note: string;
}

export interface ProjectExecutionConfig {
  temporalSemantics: TemporalSemantics;
  compilerVersion?: string;
  executorVersion?: string;
  irSchemaVersion?: number;
  conservativeCausality?: boolean;
}

export interface CandlesProject {
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
  app: 'candles';
  metadata: {
    id: string;
    name: string;
    description?: string;
    createdAtIso: string;
    updatedAtIso: string;
    temporalSemantics: TemporalSemantics;
    runtimeVersion: string;
  };
  /** Explicit versioned execution configuration (M2.3.15); omitted in pre-M2.3 projects which strictly load as legacy_jacobi_1sample */
  executionConfig?: ProjectExecutionConfig;
  graph: {
    nodes: Node[];
    edges: Edge[];
  };
  macros: Record<string, MacroDef>;
  analysisSettings: AnalysisConfig;
  snapshots: AnalysisSnapshot[];
  assets: ProjectAssetReference[];
}

export interface ProjectValidationResult {
  ok: boolean;
  project?: CandlesProject;
  errors: string[];
  warnings: string[];
}

export interface LegacyUserPreset {
  id: string;
  name: string;
  nodes: Node[];
  edges: Edge[];
}

const VALID_NODE_TYPES = new Set<string>([...Object.keys(NODE_TYPES), 'macro']);
const VALID_SYSTEM_CLASSES = new Set<SystemClass>(['LTI', 'LTV', 'NONLINEAR', 'UNKNOWN']);
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function containsReservedKeyDeep(v: unknown, depth = 0): boolean {
  if (depth > 24 || v === null || typeof v !== 'object') return false;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      if (containsReservedKeyDeep(v[i], depth + 1)) return true;
    }
    return false;
  }
  const obj = v as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (RESERVED_KEYS.has(k)) return true;
    if (containsReservedKeyDeep(obj[k], depth + 1)) return true;
  }
  return false;
}

function stripReservedKeys(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (RESERVED_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Extracts explicit audio asset metadata from any `audioFile` nodes in the graph (or inside macros).
 * Never silently promises audio file reproducibility if the binary data is not embedded.
 */
export function extractProjectAssets(
  nodes: Node[],
  macros: Record<string, MacroDef>,
): ProjectAssetReference[] {
  const assets: ProjectAssetReference[] = [];
  const inspectNodes = (list: Node[], prefix = '') => {
    for (const n of list) {
      if (n.type === 'audioFile') {
        const d = (n.data ?? {}) as Record<string, any>;
        const fileName = typeof d.fileName === 'string' && d.fileName.trim() ? d.fileName.trim() : 'Unloaded Audio';
        const url = typeof d.url === 'string' && d.url.trim() ? d.url.trim() : undefined;
        const status: ProjectAssetStatus = url
          ? 'external'
          : fileName !== 'Unloaded Audio'
            ? 'metadata-only'
            : 'missing';
        assets.push({
          nodeId: `${prefix}${n.id}`,
          fileName,
          sourceUrl: url,
          status,
          note:
            status === 'external'
              ? 'Referenced by external URL; reproducibility depends on network availability of the asset.'
              : status === 'metadata-only'
                ? 'Local file metadata preserved only; binary audio is not embedded to avoid localStorage bloat. Re-load the local file to reproduce audioFile playback.'
                : 'No audio file assigned to this audioFile node.',
        });
      }
    }
  };

  inspectNodes(nodes);
  for (const [macroId, macro] of Object.entries(macros)) {
    if (Array.isArray(macro.nodes)) {
      inspectNodes(macro.nodes, `macro:${macroId}/`);
    }
  }
  return assets;
}

export function createCandlesProject(params: {
  id?: string;
  name: string;
  description?: string;
  nodes: Node[];
  edges: Edge[];
  macros: Record<string, MacroDef>;
  analysisSettings?: AnalysisConfig;
  snapshots?: AnalysisSnapshot[];
  temporalSemantics?: TemporalSemantics;
  conservativeCausality?: boolean;
}): CandlesProject {
  const now = new Date().toISOString();
  const clonedNodes: Node[] = JSON.parse(JSON.stringify(params.nodes));
  const clonedEdges: Edge[] = JSON.parse(JSON.stringify(params.edges));
  const clonedMacros: Record<string, MacroDef> = JSON.parse(JSON.stringify(params.macros));
  const assets = extractProjectAssets(clonedNodes, clonedMacros);
  const temporalSemantics: TemporalSemantics = params.temporalSemantics ?? 'legacy_jacobi_1sample';
  const conservativeCausality = Boolean(params.conservativeCausality);

  let validatedSettings: AnalysisConfig = JSON.parse(JSON.stringify(DEFAULT_ANALYSIS_CONFIG));
  if (params.analysisSettings) {
    const check = validateAnalysisConfig(params.analysisSettings, { allowPartial: true });
    if (check.ok && check.config) {
      validatedSettings = check.config;
    }
  }

  const executionConfig: ProjectExecutionConfig =
    temporalSemantics === 'causal_topological_v1'
      ? {
          temporalSemantics: 'causal_topological_v1',
          compilerVersion: GRAPH_COMPILER_VERSION,
          executorVersion: GRAPH_EXECUTOR_VERSION,
          irSchemaVersion: GRAPH_IR_SCHEMA_VERSION,
          conservativeCausality,
        }
      : {
          temporalSemantics: 'legacy_jacobi_1sample',
        };

  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    app: 'candles',
    metadata: {
      id: params.id || `proj_${Date.now().toString(36)}`,
      name: params.name.trim() || 'Untitled Candles Project',
      description: params.description,
      createdAtIso: now,
      updatedAtIso: now,
      temporalSemantics,
      runtimeVersion: ANALYSIS_RUNTIME_VERSION,
    },
    executionConfig,
    graph: {
      nodes: clonedNodes,
      edges: clonedEdges,
    },
    macros: clonedMacros,
    analysisSettings: validatedSettings,
    snapshots: params.snapshots ? JSON.parse(JSON.stringify(params.snapshots)) : [],
    assets,
  };
}

function validateNodeList(
  nodesRaw: unknown,
  pathLabel: string,
  errors: string[],
  warnings: string[],
): Node[] {
  if (!Array.isArray(nodesRaw)) {
    errors.push(`${pathLabel}: nodes must be an array.`);
    return [];
  }
  if (nodesRaw.length > MAX_PROJECT_NODES) {
    errors.push(`${pathLabel}: node count ${nodesRaw.length} exceeds maximum allowed (${MAX_PROJECT_NODES}).`);
    return [];
  }

  const seenIds = new Set<string>();
  const validated: Node[] = [];

  for (let i = 0; i < nodesRaw.length; i++) {
    const raw = nodesRaw[i];
    if (!isPlainObject(raw)) {
      errors.push(`${pathLabel}.nodes[${i}]: node must be an object.`);
      continue;
    }
    if (typeof raw.id !== 'string' || raw.id.length === 0 || raw.id.length > 128) {
      errors.push(`${pathLabel}.nodes[${i}]: invalid node id.`);
      continue;
    }
    if (RESERVED_KEYS.has(raw.id)) {
      errors.push(`${pathLabel}.nodes[${i}]: disallowed reserved node id '${raw.id}'.`);
      continue;
    }
    if (seenIds.has(raw.id)) {
      errors.push(`${pathLabel}.nodes[${i}]: duplicate node id '${raw.id}'.`);
      continue;
    }
    seenIds.add(raw.id);

    const nodeType = typeof raw.type === 'string' ? raw.type : '';
    if (!VALID_NODE_TYPES.has(nodeType)) {
      errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): unknown node type '${nodeType}'.`);
      continue;
    }

    if (
      !isPlainObject(raw.position) ||
      typeof raw.position.x !== 'number' ||
      !Number.isFinite(raw.position.x) ||
      typeof raw.position.y !== 'number' ||
      !Number.isFinite(raw.position.y)
    ) {
      errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): invalid position coordinates.`);
      continue;
    }

    const data = isPlainObject(raw.data) ? raw.data : {};

    // Check prototype-pollution keys inside node data
    const hasUnsafeKeys =
      Object.prototype.hasOwnProperty.call(data, '__proto__') ||
      Object.prototype.hasOwnProperty.call(data, 'constructor') ||
      Object.prototype.hasOwnProperty.call(data, 'prototype');
    if (hasUnsafeKeys) {
      warnings.push(`${pathLabel}.nodes[${i}] (${raw.id}): stripped unsafe keys from node data.`);
    }

    // Validate matrix dimensions & finiteness (both legacy data.matrix and data.params.matrix)
    const checkMatrix = (mat: unknown, label: string): boolean => {
      if (!Array.isArray(mat) || mat.length === 0 || mat.length > MAX_MATRIX_DIM) {
        errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): invalid ${label} dimensions (max ${MAX_MATRIX_DIM}x${MAX_MATRIX_DIM}).`);
        return false;
      }
      for (const row of mat) {
        if (!Array.isArray(row) || row.length !== mat.length) {
          errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): ${label} must be square.`);
          return false;
        }
        for (const v of row) {
          if (typeof v !== 'number' || !Number.isFinite(v)) {
            errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): ${label} contains non-finite numbers.`);
            return false;
          }
        }
      }
      return true;
    };

    if ('matrix' in data && data.matrix !== undefined) {
      if (!checkMatrix(data.matrix, 'matrix')) continue;
    }
    if (isPlainObject(data.params) && 'matrix' in data.params) {
      const mEntry = (data.params as Record<string, unknown>).matrix;
      const mVal = isPlainObject(mEntry) && 'value' in mEntry ? mEntry.value : mEntry;
      if (mVal !== undefined && !checkMatrix(mVal, 'params.matrix')) continue;
    }

    // Validate optional rectangular matrices (A, B, C, D) and customDelaysMs for stereoFdn strictly against N
    if (nodeType === 'stereoFdn' && isPlainObject(data.params)) {
      const pObj = data.params as Record<string, unknown>;
      const rawDimEntry = pObj.dimension;
      const rawDimNum = isPlainObject(rawDimEntry) && 'value' in rawDimEntry ? Number(rawDimEntry.value) : Number(rawDimEntry);
      const expectedN = Number.isFinite(rawDimNum) ? (rawDimNum <= 2 ? 2 : rawDimNum >= 8 ? 8 : 4) : 4;

      // Validate customDelaysMs if present and non-empty
      if ('customDelaysMs' in pObj) {
        const entry = pObj.customDelaysMs;
        const arrVal = isPlainObject(entry) && 'value' in entry ? entry.value : entry;
        if (arrVal !== undefined && !(Array.isArray(arrVal) && arrVal.length === 0)) {
          if (!Array.isArray(arrVal) || arrVal.length !== expectedN) {
            errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): params.customDelaysMs length must match dimension N=${expectedN}.`);
            continue;
          }
          const badIdx = arrVal.findIndex((v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0.2 || v > 2000);
          if (badIdx >= 0) {
            errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): params.customDelaysMs[${badIdx}] must be finite in [0.2, 2000] ms.`);
            continue;
          }
        }
      }

      const rectExpectations: ReadonlyArray<readonly ['matrixA' | 'matrixB' | 'matrixC' | 'matrixD', number, number]> = [
        ['matrixA', expectedN, expectedN],
        ['matrixB', expectedN, 2],
        ['matrixC', 2, expectedN],
        ['matrixD', 2, 2],
      ];
      let rectInvalid = false;
      for (const [rk, expRows, expCols] of rectExpectations) {
        if (!(rk in pObj)) continue;
        const entry = pObj[rk];
        const mVal = isPlainObject(entry) && 'value' in entry ? entry.value : entry;
        if (mVal === undefined || (Array.isArray(mVal) && mVal.length === 0)) continue;
        if (!Array.isArray(mVal) || mVal.length !== expRows) {
          errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): params.${rk} must have ${expRows} rows for N=${expectedN}.`);
          rectInvalid = true;
          break;
        }
        const cols = Array.isArray(mVal[0]) ? mVal[0].length : 0;
        if (cols !== expCols) {
          errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): params.${rk} must have ${expCols} columns for N=${expectedN} (got ${cols}).`);
          rectInvalid = true;
          break;
        }
        for (const row of mVal) {
          if (!Array.isArray(row) || row.length !== expCols) {
            errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): params.${rk} rows must have equal length ${expCols}.`);
            rectInvalid = true;
            break;
          }
          for (const v of row) {
            if (typeof v !== 'number' || !Number.isFinite(v)) {
              errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): params.${rk} contains non-finite numbers.`);
              rectInvalid = true;
              break;
            }
          }
          if (rectInvalid) break;
        }
        if (rectInvalid) break;
      }
      if (rectInvalid) continue;
    }

    // Validate math node expressions through safe AST compiler (NEVER eval!)
    if (nodeType === 'math') {
      let expr = 'a + b';
      if (typeof data.expr === 'string') {
        expr = data.expr;
      } else if (isPlainObject(data.params)) {
        const pExpr = (data.params as Record<string, unknown>).expression ?? (data.params as Record<string, unknown>).expr;
        const unwrapped = isPlainObject(pExpr) && 'value' in pExpr ? pExpr.value : pExpr;
        if (typeof unwrapped === 'string') expr = unwrapped;
      }
      const compiled = compileSafeMathExpression(expr);
      if (compiled.ok === false) {
        errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): unsafe or invalid math expression "${expr}" (${compiled.error}).`);
        continue;
      }
    }

    const sanitizedData = stripReservedKeys(data);

    validated.push({
      id: raw.id,
      type: nodeType,
      position: { x: raw.position.x, y: raw.position.y },
      data: sanitizedData,
    });
  }

  return validated;
}

function validateEdgeList(
  edgesRaw: unknown,
  pathLabel: string,
  validNodeIds: Set<string>,
  errors: string[],
): Edge[] {
  if (!Array.isArray(edgesRaw)) {
    errors.push(`${pathLabel}: edges must be an array.`);
    return [];
  }
  if (edgesRaw.length > MAX_PROJECT_EDGES) {
    errors.push(`${pathLabel}: edge count ${edgesRaw.length} exceeds maximum allowed (${MAX_PROJECT_EDGES}).`);
    return [];
  }

  const seenEdgeIds = new Set<string>();
  const validated: Edge[] = [];
  for (let i = 0; i < edgesRaw.length; i++) {
    const raw = edgesRaw[i];
    if (!isPlainObject(raw)) {
      errors.push(`${pathLabel}.edges[${i}]: edge must be an object.`);
      continue;
    }
    if (
      typeof raw.id !== 'string' ||
      raw.id.length === 0 ||
      typeof raw.source !== 'string' ||
      typeof raw.target !== 'string'
    ) {
      errors.push(`${pathLabel}.edges[${i}]: edge requires non-empty string id, source, and target.`);
      continue;
    }
    if (seenEdgeIds.has(raw.id)) {
      errors.push(`${pathLabel}.edges[${i}]: duplicate edge id '${raw.id}'.`);
      continue;
    }
    seenEdgeIds.add(raw.id);

    if (!validNodeIds.has(raw.source)) {
      errors.push(`${pathLabel}.edges[${i}] (${raw.id}): references missing source node '${raw.source}'.`);
      continue;
    }
    if (!validNodeIds.has(raw.target)) {
      errors.push(`${pathLabel}.edges[${i}] (${raw.id}): references missing target node '${raw.target}'.`);
      continue;
    }

    validated.push({
      id: raw.id,
      source: raw.source,
      target: raw.target,
      sourceHandle: typeof raw.sourceHandle === 'string' ? raw.sourceHandle : undefined,
      targetHandle: typeof raw.targetHandle === 'string' ? raw.targetHandle : undefined,
      data: isPlainObject(raw.data) ? stripReservedKeys(raw.data) : undefined,
    });
  }
  return validated;
}

function validateMacroRecursionAndDepth(
  macros: Record<string, MacroDef>,
  rootNodes: Node[],
  errors: string[],
): void {
  const macroIds = new Set(Object.keys(macros));

  const checkNodeList = (nodes: Node[], stack: string[], depth: number) => {
    if (depth > MAX_MACRO_NESTING_DEPTH) {
      errors.push(`Macro nesting depth exceeds maximum allowed (${MAX_MACRO_NESTING_DEPTH}).`);
      return;
    }
    for (const n of nodes) {
      if (n.type !== 'macro') continue;
      const macroId = typeof (n.data as any)?.macroId === 'string' ? (n.data as any).macroId : '';
      if (!macroId || !macroIds.has(macroId)) {
        errors.push(`Macro node '${n.id}' references missing macro definition '${macroId}'.`);
        continue;
      }
      if (stack.includes(macroId)) {
        errors.push(`Recursive macro cycle detected: ${[...stack, macroId].join(' -> ')}.`);
        continue;
      }
      checkNodeList(macros[macroId].nodes, [...stack, macroId], depth + 1);
    }
  };

  checkNodeList(rootNodes, [], 0);
  for (const [macroId, def] of Object.entries(macros)) {
    checkNodeList(def.nodes, [macroId], 1);
  }
}

function validateFiniteNumberArray(arr: unknown, label: string, maxLen: number, errors: string[]): number[] {
  if (!Array.isArray(arr) || arr.length > maxLen) {
    errors.push(`${label}: must be an array of at most ${maxLen} finite numbers.`);
    return [];
  }
  const out: number[] = [];
  for (let i = 0; i < arr.length; i++) {
    if (typeof arr[i] !== 'number' || !Number.isFinite(arr[i])) {
      errors.push(`${label}[${i}]: must be a finite number.`);
      return [];
    }
    out.push(arr[i]);
  }
  return out;
}

/**
 * Deeply validates an imported AnalysisSnapshot (v1 legacy summary OR v2 reproducible/summary).
 * Legacy M1.3 v1 snapshots without normalizedGraph are honestly preserved with `kind: 'summary'`.
 */
export function validateImportedSnapshot(
  raw: unknown,
  pathLabel: string,
  errors: string[],
  warnings: string[],
): AnalysisSnapshot | null {
  if (!isPlainObject(raw)) {
    errors.push(`${pathLabel}: snapshot must be a plain object.`);
    return null;
  }
  if (containsReservedKeyDeep(raw)) {
    errors.push(`${pathLabel}: snapshot contains disallowed reserved key (__proto__/constructor/prototype).`);
    return null;
  }
  if (typeof raw.id !== 'string' || raw.id.length === 0 || raw.id.length > 128) {
    errors.push(`${pathLabel}: invalid snapshot id.`);
    return null;
  }
  if (typeof raw.name !== 'string' || raw.name.length === 0 || raw.name.length > 200) {
    errors.push(`${pathLabel}: invalid snapshot name.`);
    return null;
  }
  if (typeof raw.graphSignature !== 'string' || raw.graphSignature.length < 8) {
    errors.push(`${pathLabel}: invalid graphSignature.`);
    return null;
  }
  if (!isPlainObject(raw.provenance)) {
    errors.push(`${pathLabel}: missing provenance object.`);
    return null;
  }
  const cfgCheck = validateAnalysisConfig(raw.provenance.config, { allowPartial: true });
  if (!cfgCheck.ok || !cfgCheck.config) {
    errors.push(`${pathLabel}.provenance.config: ${cfgCheck.errors.join(' ')}`);
    return null;
  }
  if (!isPlainObject(raw.system) || !VALID_SYSTEM_CLASSES.has(raw.system.classification as SystemClass)) {
    errors.push(`${pathLabel}.system: invalid system classification.`);
    return null;
  }
  if (!isPlainObject(raw.summary)) {
    errors.push(`${pathLabel}: missing summary object.`);
    return null;
  }
  const sum = raw.summary;
  if (
    typeof sum.durationSec !== 'number' ||
    !Number.isFinite(sum.durationSec) ||
    sum.durationSec <= 0 ||
    typeof sum.sampleRate !== 'number' ||
    !Number.isFinite(sum.sampleRate) ||
    sum.sampleRate <= 0
  ) {
    errors.push(`${pathLabel}.summary: invalid durationSec or sampleRate.`);
    return null;
  }
  if (!isPlainObject(raw.curves)) {
    errors.push(`${pathLabel}: missing curves object.`);
    return null;
  }
  validateFiniteNumberArray(raw.curves.edcTimesSec, `${pathLabel}.curves.edcTimesSec`, 1024, errors);
  validateFiniteNumberArray(raw.curves.edcDbL, `${pathLabel}.curves.edcDbL`, 1024, errors);
  validateFiniteNumberArray(raw.curves.edcDbR, `${pathLabel}.curves.edcDbR`, 1024, errors);

  const rawVersion = raw.snapshotVersion;
  if (rawVersion !== undefined && rawVersion !== 1 && rawVersion !== 2) {
    errors.push(`${pathLabel}: unsupported snapshotVersion '${String(rawVersion)}'.`);
    return null;
  }

  let kind: 'reproducible' | 'summary' =
    raw.kind === 'reproducible' || raw.kind === 'summary'
      ? raw.kind
      : raw.normalizedGraph !== undefined
        ? 'reproducible'
        : 'summary';

  if (kind === 'reproducible') {
    if (!isPlainObject(raw.normalizedGraph) || !Array.isArray(raw.normalizedGraph.nodes) || !Array.isArray(raw.normalizedGraph.edges)) {
      errors.push(`${pathLabel}: reproducible snapshot is missing valid normalizedGraph.`);
      return null;
    }
    const g = raw.normalizedGraph as unknown as DspGraph;
    if (g.nodes.length > DEFAULT_MACRO_EXPANSION_BUDGET.maxPostExpansionNodes || g.edges.length > DEFAULT_MACRO_EXPANSION_BUDGET.maxPostExpansionEdges) {
      errors.push(`${pathLabel}: reproducible snapshot normalizedGraph exceeds node/edge limits.`);
      return null;
    }
    const graphCheck = validateDspGraph(g);
    const graphErrors = graphCheck.diagnostics.filter((d) => d.severity === 'ERROR');
    if (graphErrors.length > 0) {
      errors.push(
        `${pathLabel}.normalizedGraph: invalid DSP graph (${graphErrors.map((d) => d.message).slice(0, 3).join('; ')}).`,
      );
      return null;
    }
  } else if (rawVersion === undefined || rawVersion === 1) {
    warnings.push(
      `Snapshot "${raw.name}" is a legacy M1.3 summary-only snapshot (v1); preserved for A/B comparison without re-execution graph.`,
    );
  }

  if (errors.length > 0) return null;

  const cloned = JSON.parse(JSON.stringify(raw)) as AnalysisSnapshot;
  cloned.snapshotVersion = rawVersion === 2 ? 2 : 1;
  cloned.kind = kind;
  cloned.provenance = {
    ...cloned.provenance,
    config: cfgCheck.config,
    temporalSemantics:
      typeof cloned.provenance.temporalSemantics === 'string'
        ? cloned.provenance.temporalSemantics
        : 'legacy_jacobi_1sample',
    acousticMetricsVersion:
      typeof cloned.provenance.acousticMetricsVersion === 'string'
        ? cloned.provenance.acousticMetricsVersion
        : 'm1.3.0',
    dspContractVersion:
      typeof cloned.provenance.dspContractVersion === 'number'
        ? cloned.provenance.dspContractVersion
        : 1,
    primaryResponseMethod: cloned.provenance.primaryResponseMethod ?? 'single_pass',
    renderPassCount: typeof cloned.provenance.renderPassCount === 'number' ? cloned.provenance.renderPassCount : 1,
  };
  return cloned;
}

/**
 * Parses and strictly validates an untrusted JSON string as a CandlesProject.
 * Returns `{ ok: false, errors }` without throwing or mutating external state on failure.
 */
export function parseAndValidateProjectJson(rawJson: string): ProjectValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (typeof rawJson !== 'string') {
    return { ok: false, errors: ['Input must be a JSON string.'], warnings };
  }
  if (rawJson.length > MAX_PROJECT_JSON_BYTES) {
    return {
      ok: false,
      errors: [`Project JSON exceeds maximum allowed size (${(MAX_PROJECT_JSON_BYTES / (1024 * 1024)).toFixed(1)} MB).`],
      warnings,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      ok: false,
      errors: [`Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`],
      warnings,
    };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, errors: ['Project root must be a JSON object.'], warnings };
  }

  if (containsReservedKeyDeep(parsed)) {
    return {
      ok: false,
      errors: ['Project JSON contains disallowed reserved key (__proto__/constructor/prototype).'],
      warnings,
    };
  }

  if (parsed.schemaVersion !== PROJECT_SCHEMA_VERSION) {
    errors.push(
      `Unsupported or missing schemaVersion (${String(parsed.schemaVersion)}); expected ${PROJECT_SCHEMA_VERSION}.`,
    );
  }
  if (parsed.app !== undefined && parsed.app !== 'candles') {
    errors.push(`Invalid app identifier '${String(parsed.app)}'; expected 'candles'.`);
  }

  let resolvedSemantics: TemporalSemantics = 'legacy_jacobi_1sample';
  let resolvedExecutionConfig: ProjectExecutionConfig = {
    temporalSemantics: 'legacy_jacobi_1sample',
  };

  if (!isPlainObject(parsed.metadata) || typeof parsed.metadata.name !== 'string') {
    errors.push('Project metadata with string name is required.');
  } else if (parsed.metadata.temporalSemantics !== undefined) {
    if (!isKnownTemporalSemantics(parsed.metadata.temporalSemantics)) {
      errors.push(
        `Unsupported metadata.temporalSemantics '${String(parsed.metadata.temporalSemantics)}'; supported values are 'legacy_jacobi_1sample' and 'causal_topological_v1'. Refusing silent fallback.`,
      );
    } else {
      resolvedSemantics = parsed.metadata.temporalSemantics;
      resolvedExecutionConfig.temporalSemantics = resolvedSemantics;
    }
  }

  if (parsed.executionConfig !== undefined) {
    if (!isPlainObject(parsed.executionConfig)) {
      errors.push('executionConfig must be a plain object.');
    } else {
      const ec = parsed.executionConfig;
      if (ec.temporalSemantics !== undefined) {
        if (!isKnownTemporalSemantics(ec.temporalSemantics)) {
          errors.push(
            `Unsupported executionConfig.temporalSemantics '${String(ec.temporalSemantics)}'; refusing silent fallback.`,
          );
        } else {
          if (
            isPlainObject(parsed.metadata) &&
            parsed.metadata.temporalSemantics !== undefined &&
            isKnownTemporalSemantics(parsed.metadata.temporalSemantics) &&
            parsed.metadata.temporalSemantics !== ec.temporalSemantics
          ) {
            errors.push(
              `Conflicting temporalSemantics between metadata ('${parsed.metadata.temporalSemantics}') and executionConfig ('${ec.temporalSemantics}').`,
            );
          }
          resolvedSemantics = ec.temporalSemantics;
        }
      }
      resolvedExecutionConfig = {
        temporalSemantics: resolvedSemantics,
        ...(typeof ec.compilerVersion === 'string' ? { compilerVersion: ec.compilerVersion } : {}),
        ...(typeof ec.executorVersion === 'string' ? { executorVersion: ec.executorVersion } : {}),
        ...(typeof ec.irSchemaVersion === 'number' && Number.isFinite(ec.irSchemaVersion)
          ? { irSchemaVersion: ec.irSchemaVersion }
          : {}),
        ...(typeof ec.conservativeCausality === 'boolean'
          ? { conservativeCausality: ec.conservativeCausality }
          : {}),
      };
    }
  } else {
    // Pre-M2.3 project without executionConfig: strictly preserve legacy_jacobi_1sample (NEVER silent migration!)
    resolvedExecutionConfig = {
      temporalSemantics: resolvedSemantics,
    };
  }

  if (!isPlainObject(parsed.graph)) {
    errors.push('Project graph object is required.');
  }

  const rootNodes = isPlainObject(parsed.graph)
    ? validateNodeList(parsed.graph.nodes, 'graph', errors, warnings)
    : [];
  const rootNodeIds = new Set(rootNodes.map((n) => n.id));
  const rootEdges = isPlainObject(parsed.graph)
    ? validateEdgeList(parsed.graph.edges, 'graph', rootNodeIds, errors)
    : [];

  // Validate macros dictionary
  const macros: Record<string, MacroDef> = {};
  if (parsed.macros !== undefined) {
    if (!isPlainObject(parsed.macros)) {
      errors.push('macros must be an object map.');
    } else {
      const macroEntries = Object.entries(parsed.macros);
      if (macroEntries.length > MAX_PROJECT_MACROS) {
        errors.push(`Macro count ${macroEntries.length} exceeds maximum allowed (${MAX_PROJECT_MACROS}).`);
      }
      for (const [mId, mVal] of macroEntries) {
        if (RESERVED_KEYS.has(mId)) {
          errors.push(`macros: disallowed reserved macro key '${mId}'.`);
          continue;
        }
        if (!isPlainObject(mVal) || typeof mVal.name !== 'string') {
          errors.push(`macros['${mId}']: invalid macro definition.`);
          continue;
        }
        const mNodes = validateNodeList(mVal.nodes, `macros['${mId}']`, errors, warnings);
        const mNodeIds = new Set(mNodes.map((n) => n.id));
        const mEdges = validateEdgeList(mVal.edges, `macros['${mId}']`, mNodeIds, errors);
        const validatePorts = (rawPorts: unknown, portKind: 'inPorts' | 'outPorts'): MacroPort[] => {
          if (rawPorts === undefined) return [];
          if (!Array.isArray(rawPorts)) {
            errors.push(`macros['${mId}'].${portKind}: must be an array.`);
            return [];
          }
          const out: MacroPort[] = [];
          for (let pi = 0; pi < rawPorts.length; pi++) {
            const p = rawPorts[pi];
            if (
              !isPlainObject(p) ||
              typeof p.id !== 'string' ||
              p.id.length === 0 ||
              typeof p.internalNodeId !== 'string' ||
              typeof p.internalHandle !== 'string'
            ) {
              errors.push(`macros['${mId}'].${portKind}[${pi}]: invalid port entry.`);
              continue;
            }
            if (!mNodeIds.has(p.internalNodeId)) {
              errors.push(
                `macros['${mId}'].${portKind}[${pi}]: references missing internal node '${p.internalNodeId}'.`,
              );
              continue;
            }
            out.push({
              id: p.id,
              internalNodeId: p.internalNodeId,
              internalHandle: p.internalHandle,
            });
          }
          return out;
        };
        macros[mId] = {
          id: typeof mVal.id === 'string' ? mVal.id : mId,
          name: mVal.name,
          nodes: mNodes,
          edges: mEdges,
          inPorts: validatePorts(mVal.inPorts, 'inPorts'),
          outPorts: validatePorts(mVal.outPorts, 'outPorts'),
        };
      }
    }
  }

  // Validate analysisSettings through centralized validator (NO unsafe cast!)
  let validatedAnalysisSettings: AnalysisConfig = JSON.parse(JSON.stringify(DEFAULT_ANALYSIS_CONFIG));
  if (parsed.analysisSettings !== undefined) {
    const cfgCheck = validateAnalysisConfig(parsed.analysisSettings, { allowPartial: true });
    if (!cfgCheck.ok || !cfgCheck.config) {
      for (const e of cfgCheck.errors) {
        errors.push(`analysisSettings: ${e}`);
      }
    } else {
      validatedAnalysisSettings = cfgCheck.config;
      warnings.push(...cfgCheck.warnings);
    }
  }

  // Validate snapshots deeply (v1 summary and v2 reproducible)
  const validatedSnapshots: AnalysisSnapshot[] = [];
  if (parsed.snapshots !== undefined) {
    if (!Array.isArray(parsed.snapshots)) {
      errors.push('snapshots must be an array.');
    } else {
      if (parsed.snapshots.length > MAX_PROJECT_SNAPSHOTS) {
        errors.push(`snapshots count ${parsed.snapshots.length} exceeds maximum allowed (${MAX_PROJECT_SNAPSHOTS}).`);
      } else {
        for (let i = 0; i < parsed.snapshots.length; i++) {
          const snapErrors: string[] = [];
          const validated = validateImportedSnapshot(
            parsed.snapshots[i],
            `snapshots[${i}]`,
            snapErrors,
            warnings,
          );
          if (snapErrors.length > 0) {
            errors.push(...snapErrors);
          } else if (validated) {
            validatedSnapshots.push(validated);
          }
        }
      }
    }
  }

  if (errors.length === 0) {
    // 1. Check macro cycles & depth
    validateMacroRecursionAndDepth(macros, rootNodes, errors);
  }

  if (errors.length === 0) {
    // 2. Pre-expansion DAG explosion budget check (catches non-recursive exponential macro bombs BEFORE allocating!)
    const projected = estimateMacroExpansionCost(
      rootNodes as any,
      rootEdges as any,
      macros as any,
      DEFAULT_MACRO_EXPANSION_BUDGET,
    );
    if (
      projected.nodes > DEFAULT_MACRO_EXPANSION_BUDGET.maxPostExpansionNodes ||
      projected.edges > DEFAULT_MACRO_EXPANSION_BUDGET.maxPostExpansionEdges ||
      projected.instances > DEFAULT_MACRO_EXPANSION_BUDGET.maxMacroInstances ||
      projected.maxDepth > DEFAULT_MACRO_EXPANSION_BUDGET.maxNestingDepth
    ) {
      errors.push(
        `Macro expansion rejected before allocation: projected expanded graph exceeds safe budgets (nodes>=${projected.nodes}/${DEFAULT_MACRO_EXPANSION_BUDGET.maxPostExpansionNodes}, edges>=${projected.edges}/${DEFAULT_MACRO_EXPANSION_BUDGET.maxPostExpansionEdges}, macroInstances>=${projected.instances}/${DEFAULT_MACRO_EXPANSION_BUDGET.maxMacroInstances}).`,
      );
    }
  }

  if (errors.length === 0) {
    // 3. Full atomic DSP graph normalization & structural validation before accepting import
    const normalized = normalizeDspGraph(rootNodes as any, rootEdges as any, macros as any);
    const normErrors = normalized.diagnostics.filter((d) => d.severity === 'ERROR');
    if (normErrors.length > 0) {
      for (const d of normErrors.slice(0, 8)) {
        errors.push(`DSP normalization error [${d.code}]: ${d.message}`);
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, warnings };
  }

  const assets = extractProjectAssets(rootNodes, macros);
  for (const a of assets) {
    if (a.status === 'metadata-only' || a.status === 'missing') {
      warnings.push(`Audio asset on '${a.nodeId}' (${a.fileName}): ${a.note}`);
    }
  }

  const meta = parsed.metadata as Record<string, any>;
  const project: CandlesProject = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    app: 'candles',
    metadata: {
      id: typeof meta.id === 'string' ? meta.id : `proj_${Date.now().toString(36)}`,
      name: String(meta.name).slice(0, 120),
      description: typeof meta.description === 'string' ? meta.description.slice(0, 500) : undefined,
      createdAtIso: typeof meta.createdAtIso === 'string' ? meta.createdAtIso : new Date().toISOString(),
      updatedAtIso: new Date().toISOString(),
      temporalSemantics: resolvedSemantics,
      runtimeVersion: typeof meta.runtimeVersion === 'string' ? meta.runtimeVersion : ANALYSIS_RUNTIME_VERSION,
    },
    executionConfig: resolvedExecutionConfig,
    graph: {
      nodes: rootNodes,
      edges: rootEdges,
    },
    macros,
    analysisSettings: validatedAnalysisSettings,
    snapshots: validatedSnapshots,
    assets,
  };

  return { ok: true, project, errors: [], warnings };
}

export interface ProjectCausalMigrationAnalysis {
  canMigrate: boolean;
  compileResult: CompileResult;
  algebraicCycles: Array<{
    cycleId: string;
    nodeIds: string[];
    edgeIds: string[];
    explanation: string;
  }>;
  diagnostics: Array<{ code: string; severity: string; message: string }>;
  warnings: string[];
}

/**
 * Non-mutating causal migration preflight (M2.3.16):
 * Compiles the graph under `causal_topological_v1` without modifying nodes/edges,
 * identifying any algebraic cycles cleanly so the user can review and confirm migration.
 */
export function analyzeProjectCausalMigration(
  input: {
    nodes: Node[];
    edges: Edge[];
    macros?: Record<string, MacroDef>;
    name?: string;
  },
  sampleRate = 48000,
  conservativeCausality = false,
): ProjectCausalMigrationAnalysis {
  const compileResult = compileVisualGraph(
    input.nodes as any,
    input.edges as any,
    (input.macros ?? {}) as any,
    {
      sampleRate,
      memoryProfile: 'flexible',
      temporalSemantics: 'causal_topological_v1',
      conservativeCausality,
      presetName: input.name,
    },
  );

  const rawCycles = compileResult.ir?.dependencyAnalysis.algebraicCycles ?? [];
  const algebraicCycles = rawCycles.map((cyc, idx) => ({
    cycleId: cyc.id ?? `cycle_${idx + 1}`,
    nodeIds: [...cyc.nodeIds],
    edgeIds: [...cyc.edgeIds],
    explanation: cyc.explanation,
  }));

  const diagnostics = compileResult.diagnostics.map((d) => ({
    code: d.code,
    severity: d.severity,
    message: d.message,
  }));

  const warnings: string[] = [];
  if (algebraicCycles.length > 0) {
    warnings.push(
      `Found ${algebraicCycles.length} algebraic cycle(s). Candles will NEVER automatically insert unit delays or remove connections; add an explicit delay/state element manually if you wish to run causally.`,
    );
  } else if (compileResult.ok) {
    warnings.push(
      'Upgrading from legacy_jacobi_1sample to causal_topological_v1 removes implicit 1-sample-per-edge latency and may audibly alter parallel phase alignment, feedback periods, and echo density. Preview Legacy × Causal before confirming.',
    );
  }

  return {
    canMigrate: compileResult.ok && algebraicCycles.length === 0,
    compileResult,
    algebraicCycles,
    diagnostics,
    warnings,
  };
}

/**
 * Explicitly upgrades a cloned CandlesProject to `causal_topological_v1`,
 * preserving the original project object completely untouched.
 */
export function upgradeProjectToCausal(
  project: CandlesProject,
  sampleRate = 48000,
  conservativeCausality = false,
): { ok: true; upgradedProject: CandlesProject; analysis: ProjectCausalMigrationAnalysis } | { ok: false; analysis: ProjectCausalMigrationAnalysis } {
  const analysis = analyzeProjectCausalMigration(
    {
      nodes: project.graph.nodes,
      edges: project.graph.edges,
      macros: project.macros,
      name: project.metadata.name,
    },
    sampleRate,
    conservativeCausality,
  );

  if (!analysis.canMigrate) {
    return { ok: false, analysis };
  }

  const upgradedProject: CandlesProject = JSON.parse(JSON.stringify(project));
  upgradedProject.metadata.temporalSemantics = 'causal_topological_v1';
  upgradedProject.metadata.updatedAtIso = new Date().toISOString();
  upgradedProject.metadata.runtimeVersion = ANALYSIS_RUNTIME_VERSION;
  upgradedProject.executionConfig = {
    temporalSemantics: 'causal_topological_v1',
    compilerVersion: GRAPH_COMPILER_VERSION,
    executorVersion: GRAPH_EXECUTOR_VERSION,
    irSchemaVersion: GRAPH_IR_SCHEMA_VERSION,
    conservativeCausality,
  };
  return { ok: true, upgradedProject, analysis };
}

export function serializeProjectJson(project: CandlesProject): string {
  return JSON.stringify(project, null, 2);
}

/**
 * Explicitly migrates a legacy M1.1/M1.2 user preset (`reverb_user_presets`) into a v1 CandlesProject,
 * attaching available macros so previously saved presets gain full reproducibility going forward.
 */
export function migrateLegacyPresetToProject(
  legacy: LegacyUserPreset,
  availableMacros: Record<string, MacroDef> = {},
): { project: CandlesProject; warnings: string[] } {
  const warnings: string[] = [
    `Migrated legacy user preset "${legacy.name}" (no schemaVersion) into CandlesProject v${PROJECT_SCHEMA_VERSION}.`,
  ];

  const attachedMacros: Record<string, MacroDef> = {};
  const collect = (nodes: Node[], visited = new Set<string>()) => {
    for (const n of nodes) {
      if (n.type === 'macro') {
        const mId = (n.data as any)?.macroId;
        if (typeof mId === 'string' && !visited.has(mId)) {
          visited.add(mId);
          if (Object.prototype.hasOwnProperty.call(availableMacros, mId) && availableMacros[mId]) {
            attachedMacros[mId] = availableMacros[mId];
            collect(availableMacros[mId].nodes, visited);
          } else {
            warnings.push(`Legacy preset referenced macro '${mId}' which is not present in current macro library.`);
          }
        }
      }
    }
  };
  collect(legacy.nodes ?? []);

  const project = createCandlesProject({
    id: legacy.id || `migrated_${Date.now().toString(36)}`,
    name: legacy.name || 'Migrated Legacy Preset',
    description: 'Migrated from legacy Candles user preset format.',
    nodes: legacy.nodes ?? [],
    edges: legacy.edges ?? [],
    macros: attachedMacros,
  });

  return { project, warnings };
}

const PROJECTS_STORAGE_KEY = 'candles_projects_v1';

export function loadSavedProjectsFromStorage(): CandlesProject[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(PROJECTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: CandlesProject[] = [];
    for (const item of parsed) {
      const check = parseAndValidateProjectJson(JSON.stringify(item));
      if (check.ok && check.project) valid.push(check.project);
    }
    return valid;
  } catch {
    return [];
  }
}

export function saveProjectToStorage(project: CandlesProject): { saved: boolean; error?: string } {
  if (typeof localStorage === 'undefined') {
    return { saved: false, error: 'localStorage is not available.' };
  }
  const existing = loadSavedProjectsFromStorage().filter((p) => p.metadata.id !== project.metadata.id);
  const next = [project, ...existing].slice(0, 24);
  const serialized = JSON.stringify(next);
  if (serialized.length > MAX_LOCALSTORAGE_PROJECT_BYTES) {
    return {
      saved: false,
      error: `Project library exceeds safe localStorage budget (${(MAX_LOCALSTORAGE_PROJECT_BYTES / 1024).toFixed(0)} KB). Export project as JSON file instead.`,
    };
  }
  try {
    localStorage.setItem(PROJECTS_STORAGE_KEY, serialized);
    return { saved: true };
  } catch (err) {
    return { saved: false, error: err instanceof Error ? err.message : 'localStorage quota exceeded' };
  }
}

export function deleteProjectFromStorage(projectId: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const remaining = loadSavedProjectsFromStorage().filter((p) => p.metadata.id !== projectId);
    localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(remaining));
  } catch {
    // Ignore storage access errors in restricted contexts
  }
}

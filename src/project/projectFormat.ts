/**
 * Versioned Candles Project Format, Safe Untrusted Import & Legacy Migration — Candles M1.3
 *
 * Solves M1.2's persistence gaps:
 *   - Saves COMPLETE visual graph + ALL macros (including nested macros) + stereo routing +
 *     bypass states + custom matrices + analysis settings + snapshots + explicit audio asset policy.
 *   - Validates every imported JSON file as UNTRUSTED INPUT (per securecoder guidelines):
 *       * Maximum payload size (10 MB)
 *       * Strict schema version & structural type validation
 *       * Bounds on node count (<= 500), edge count (<= 2000), macro count (<= 100),
 *         matrix size (<= 16x16), and macro nesting depth (<= 16) + recursion cycle rejection
 *       * Safe math expression validation via compileSafeMathExpression() — ZERO eval/Function execution
 *       * Atomicity: validation fails cleanly without mutating the currently loaded project!
 *   - Explicit Audio Asset Policy: external audio files are NEVER silently lost or blindly stuffed
 *     into localStorage; each audioFile node records an explicit `ProjectAssetReference` with
 *     `status: 'external' | 'metadata-only' | 'embedded' | 'missing'`.
 *   - Explicit Legacy User Preset Migration (`reverb_user_presets` -> `CandlesProject`).
 */

import { Edge, Node } from '@xyflow/react';
import { NODE_TYPES } from '../config/nodeTypes';
import { compileSafeMathExpression } from '../dsp/math/safeExpression';
import { AnalysisConfig, AnalysisSnapshot, DEFAULT_ANALYSIS_CONFIG } from '../dsp/analysis/types';
import { MacroDef, MacroPort } from '../utils/macroUtils';

export const PROJECT_SCHEMA_VERSION = 1 as const;
export const MAX_PROJECT_JSON_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_PROJECT_NODES = 500;
export const MAX_PROJECT_EDGES = 2000;
export const MAX_PROJECT_MACROS = 100;
export const MAX_MACRO_NESTING_DEPTH = 16;
export const MAX_MATRIX_DIM = 16;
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

export interface CandlesProject {
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
  app: 'candles';
  metadata: {
    id: string;
    name: string;
    description?: string;
    createdAtIso: string;
    updatedAtIso: string;
    temporalSemantics: 'legacy_jacobi_1sample';
    runtimeVersion: string;
  };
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

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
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
}): CandlesProject {
  const now = new Date().toISOString();
  const clonedNodes: Node[] = JSON.parse(JSON.stringify(params.nodes));
  const clonedEdges: Edge[] = JSON.parse(JSON.stringify(params.edges));
  const clonedMacros: Record<string, MacroDef> = JSON.parse(JSON.stringify(params.macros));
  const assets = extractProjectAssets(clonedNodes, clonedMacros);

  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    app: 'candles',
    metadata: {
      id: params.id || `proj_${Date.now().toString(36)}`,
      name: params.name.trim() || 'Untitled Candles Project',
      description: params.description,
      createdAtIso: now,
      updatedAtIso: now,
      temporalSemantics: 'legacy_jacobi_1sample',
      runtimeVersion: 'candles-m1.3.0',
    },
    graph: {
      nodes: clonedNodes,
      edges: clonedEdges,
    },
    macros: clonedMacros,
    analysisSettings: params.analysisSettings
      ? JSON.parse(JSON.stringify(params.analysisSettings))
      : JSON.parse(JSON.stringify(DEFAULT_ANALYSIS_CONFIG)),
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

    // Validate matrix dimensions & finiteness
    if ('matrix' in data && data.matrix !== undefined) {
      const mat = data.matrix;
      if (!Array.isArray(mat) || mat.length === 0 || mat.length > MAX_MATRIX_DIM) {
        errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): invalid matrix dimensions (max ${MAX_MATRIX_DIM}x${MAX_MATRIX_DIM}).`);
        continue;
      }
      let matBad = false;
      for (const row of mat) {
        if (!Array.isArray(row) || row.length !== mat.length) {
          matBad = true;
          break;
        }
        for (const v of row) {
          if (typeof v !== 'number' || !Number.isFinite(v)) {
            matBad = true;
            break;
          }
        }
      }
      if (matBad) {
        errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): matrix must be square with finite numbers.`);
        continue;
      }
    }

    // Validate math node expressions through safe AST compiler (NEVER eval!)
    if (nodeType === 'math') {
      const expr = typeof data.expr === 'string' ? data.expr : 'a + b';
      const compiled = compileSafeMathExpression(expr);
      if (compiled.ok === false) {
        errors.push(`${pathLabel}.nodes[${i}] (${raw.id}): unsafe or invalid math expression "${expr}" (${compiled.error}).`);
        continue;
      }
    }

    // Check prototype-pollution keys
    if ('__proto__' in data || 'constructor' in data || 'prototype' in data) {
      warnings.push(`${pathLabel}.nodes[${i}] (${raw.id}): stripped unsafe keys from node data.`);
    }

    const sanitizedData: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      sanitizedData[k] = v;
    }

    validated.push({
      id: raw.id,
      type: nodeType,
      position: { x: raw.position.x, y: raw.position.y },
      data: sanitizedData,
    });
  }

  return validated;
}

function validateEdgeList(edgesRaw: unknown, pathLabel: string, errors: string[]): Edge[] {
  if (!Array.isArray(edgesRaw)) {
    errors.push(`${pathLabel}: edges must be an array.`);
    return [];
  }
  if (edgesRaw.length > MAX_PROJECT_EDGES) {
    errors.push(`${pathLabel}: edge count ${edgesRaw.length} exceeds maximum allowed (${MAX_PROJECT_EDGES}).`);
    return [];
  }

  const validated: Edge[] = [];
  for (let i = 0; i < edgesRaw.length; i++) {
    const raw = edgesRaw[i];
    if (!isPlainObject(raw)) {
      errors.push(`${pathLabel}.edges[${i}]: edge must be an object.`);
      continue;
    }
    if (
      typeof raw.id !== 'string' ||
      typeof raw.source !== 'string' ||
      typeof raw.target !== 'string'
    ) {
      errors.push(`${pathLabel}.edges[${i}]: edge requires string id, source, and target.`);
      continue;
    }
    validated.push({
      id: raw.id,
      source: raw.source,
      target: raw.target,
      sourceHandle: typeof raw.sourceHandle === 'string' ? raw.sourceHandle : undefined,
      targetHandle: typeof raw.targetHandle === 'string' ? raw.targetHandle : undefined,
      data: isPlainObject(raw.data) ? raw.data : undefined,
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

  // Verify every referenced macro exists and check depth/cycles via DFS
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

  if (parsed.schemaVersion !== PROJECT_SCHEMA_VERSION) {
    errors.push(
      `Unsupported or missing schemaVersion (${String(parsed.schemaVersion)}); expected ${PROJECT_SCHEMA_VERSION}.`,
    );
  }
  if (parsed.app !== undefined && parsed.app !== 'candles') {
    errors.push(`Invalid app identifier '${String(parsed.app)}'; expected 'candles'.`);
  }

  if (!isPlainObject(parsed.metadata) || typeof parsed.metadata.name !== 'string') {
    errors.push('Project metadata with string name is required.');
  }

  if (!isPlainObject(parsed.graph)) {
    errors.push('Project graph object is required.');
  }

  const rootNodes = isPlainObject(parsed.graph)
    ? validateNodeList(parsed.graph.nodes, 'graph', errors, warnings)
    : [];
  const rootEdges = isPlainObject(parsed.graph)
    ? validateEdgeList(parsed.graph.edges, 'graph', errors)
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
        if (mId === '__proto__' || mId === 'constructor' || mId === 'prototype') continue;
        if (!isPlainObject(mVal) || typeof mVal.name !== 'string') {
          errors.push(`macros['${mId}']: invalid macro definition.`);
          continue;
        }
        const mNodes = validateNodeList(mVal.nodes, `macros['${mId}']`, errors, warnings);
        const mEdges = validateEdgeList(mVal.edges, `macros['${mId}']`, errors);
        const validatePorts = (rawPorts: unknown): MacroPort[] => {
          if (!Array.isArray(rawPorts)) return [];
          const out: MacroPort[] = [];
          for (const p of rawPorts) {
            if (
              isPlainObject(p) &&
              typeof p.id === 'string' &&
              typeof p.internalNodeId === 'string' &&
              typeof p.internalHandle === 'string'
            ) {
              out.push({
                id: p.id,
                internalNodeId: p.internalNodeId,
                internalHandle: p.internalHandle,
              });
            }
          }
          return out;
        };
        macros[mId] = {
          id: typeof mVal.id === 'string' ? mVal.id : mId,
          name: mVal.name,
          nodes: mNodes,
          edges: mEdges,
          inPorts: validatePorts(mVal.inPorts),
          outPorts: validatePorts(mVal.outPorts),
        };
      }
    }
  }

  if (errors.length === 0) {
    validateMacroRecursionAndDepth(macros, rootNodes, errors);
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
      temporalSemantics: 'legacy_jacobi_1sample',
      runtimeVersion: typeof meta.runtimeVersion === 'string' ? meta.runtimeVersion : 'candles-m1.3.0',
    },
    graph: {
      nodes: rootNodes,
      edges: rootEdges,
    },
    macros,
    analysisSettings: isPlainObject(parsed.analysisSettings)
      ? ({ ...DEFAULT_ANALYSIS_CONFIG, ...(parsed.analysisSettings as any) } as AnalysisConfig)
      : JSON.parse(JSON.stringify(DEFAULT_ANALYSIS_CONFIG)),
    snapshots: Array.isArray(parsed.snapshots) ? (parsed.snapshots as AnalysisSnapshot[]).slice(0, 32) : [],
    assets,
  };

  return { ok: true, project, errors: [], warnings };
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

  // Collect any macros referenced by this legacy preset
  const attachedMacros: Record<string, MacroDef> = {};
  const collect = (nodes: Node[], visited = new Set<string>()) => {
    for (const n of nodes) {
      if (n.type === 'macro') {
        const mId = (n.data as any)?.macroId;
        if (typeof mId === 'string' && !visited.has(mId)) {
          visited.add(mId);
          if (availableMacros[mId]) {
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
  const remaining = loadSavedProjectsFromStorage().filter((p) => p.metadata.id !== projectId);
  localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(remaining));
}

/**
 * Centralized DSP Graph Normalizer — M1.1
 *
 * Single normalization pipeline shared across:
 *   - Real-time AudioWorklet execution
 *   - Offline IR / acoustic analysis
 *   - Headless automated DSP tests
 *   - Future Graph IR / C++ export
 *
 * Responsibilities:
 *   - Safe macro expansion with cycle/recursion and missing-definition detection
 *   - Canonical port resolution & legacy handle migration
 *   - Explicit default filling (preserving 0 and false!)
 *   - Legacy parameter migration (e.g. modDelay.baseDelay -> delayMs)
 *   - Stereo channel routing preservation
 *   - Bypass flag preservation
 *   - Structural validation & diagnostics
 *   - Deterministic structural & parametric change signatures
 */

import { resolvePort, isPortConnectionCompatible } from '../contract/ports';
import { PRIMITIVE_SPECS, isDspNodeType } from '../contract/primitives';
import { normalizeChannelRouting } from '../contract/routing';
import {
  DSP_GRAPH_SCHEMA_VERSION,
  DspDiagnostic,
  DspEdge,
  DspGraph,
  DspNode,
  DspNodeType,
  DspParameterValue,
  GraphChangeKind,
  MacroDefLike,
  NormalizedGraphResult,
  VisualEdgeLike,
  VisualNodeLike,
  VisualParamEntry,
} from '../contract/types';
import { validateDspGraph } from '../diagnostics/validateGraph';

const MAX_MACRO_EXPANSION_DEPTH = 16;

export interface MacroExpansionBudget {
  maxPreExpansionNodes: number;
  maxPreExpansionEdges: number;
  maxPostExpansionNodes: number;
  maxPostExpansionEdges: number;
  maxMacroInstances: number;
  maxNestingDepth: number;
  maxWorkUnits: number;
}

export const DEFAULT_MACRO_EXPANSION_BUDGET: MacroExpansionBudget = {
  maxPreExpansionNodes: 500,
  maxPreExpansionEdges: 2000,
  maxPostExpansionNodes: 2000,
  maxPostExpansionEdges: 8000,
  maxMacroInstances: 256,
  maxNestingDepth: MAX_MACRO_EXPANSION_DEPTH,
  maxWorkUnits: 25000,
};

function deepClone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val));
}

function resolveMacroPorts(
  ports: { id: string; internalNodeId: string; internalHandle: string }[],
  requestedHandle: string | null | undefined,
  defaultHandle: 'in' | 'out',
) {
  const target = requestedHandle || defaultHandle;
  const exact = ports.filter((p) => p.id === target);
  if (exact.length > 0) return exact;

  // Handle single-port vs indexed-port aliasing on macro boundaries (e.g. 'in' vs 'in-1', 'out' vs 'out-1')
  const uniqueIds = Array.from(new Set(ports.map((p) => p.id)));
  if (uniqueIds.length === 1) {
    if (
      (defaultHandle === 'in' && (target === 'in' || target === 'in-1' || target === 'in-both')) ||
      (defaultHandle === 'out' && (target === 'out' || target === 'out-1' || target === 'out-both'))
    ) {
      return ports;
    }
  }
  if (target === `${defaultHandle}-both` && uniqueIds.length > 0) {
    return ports.filter((p) => p.id === uniqueIds[0]);
  }
  return [];
}

export interface ExpandedVisualGraph {
  nodes: VisualNodeLike[];
  edges: VisualEdgeLike[];
  diagnostics: DspDiagnostic[];
  expansionStats?: {
    preExpansionNodes: number;
    preExpansionEdges: number;
    postExpansionNodes: number;
    postExpansionEdges: number;
    expandedMacroInstances: number;
    maxDepthReached: number;
    abortedByBudget: boolean;
  };
}

interface MacroCostEstimate {
  nodes: number;
  edges: number;
  instances: number;
  maxDepth: number;
  hasCycle: boolean;
}

/**
 * Memoized O(V+E) pre-expansion cost estimator.
 * Detects non-recursive exponential DAG macro bombs (e.g. M1 -> 2x M2 -> ... -> 2x M16)
 * BEFORE allocating expanded nodes or edges.
 */
export function estimateMacroExpansionCost(
  nodes: VisualNodeLike[],
  edges: VisualEdgeLike[],
  macros: Record<string, MacroDefLike>,
  budget: MacroExpansionBudget = DEFAULT_MACRO_EXPANSION_BUDGET,
): MacroCostEstimate {
  const memo = new Map<string, MacroCostEstimate>();
  const visiting = new Set<string>();
  const cap = Math.max(budget.maxPostExpansionNodes, budget.maxPostExpansionEdges, budget.maxMacroInstances) + 1;

  const estimateMacroDef = (macroId: string): MacroCostEstimate => {
    if (memo.has(macroId)) return memo.get(macroId)!;
    if (visiting.has(macroId)) {
      return { nodes: 0, edges: 0, instances: 0, maxDepth: 0, hasCycle: true };
    }
    const def = Object.prototype.hasOwnProperty.call(macros, macroId) ? macros[macroId] : undefined;
    if (!def) {
      return { nodes: 0, edges: 0, instances: 0, maxDepth: 0, hasCycle: false };
    }
    visiting.add(macroId);
    let totalNodes = 0;
    let totalEdges = Array.isArray(def.edges) ? def.edges.length : 0;
    let totalInstances = 1;
    let maxChildDepth = 1;
    let hasCycle = false;

    for (const n of def.nodes ?? []) {
      const effType = n.type || n.data?.type;
      if (effType === 'macro') {
        const childId = n.data?.macroId;
        if (typeof childId === 'string' && Object.prototype.hasOwnProperty.call(macros, childId)) {
          const child = estimateMacroDef(childId);
          if (child.hasCycle) hasCycle = true;
          totalNodes = Math.min(cap, totalNodes + child.nodes);
          totalEdges = Math.min(cap, totalEdges + child.edges);
          totalInstances = Math.min(cap, totalInstances + child.instances);
          if (child.maxDepth + 1 > maxChildDepth) maxChildDepth = child.maxDepth + 1;
        }
      } else {
        totalNodes = Math.min(cap, totalNodes + 1);
      }
    }

    visiting.delete(macroId);
    const res: MacroCostEstimate = {
      nodes: totalNodes,
      edges: totalEdges,
      instances: totalInstances,
      maxDepth: maxChildDepth,
      hasCycle,
    };
    memo.set(macroId, res);
    return res;
  };

  let totalNodes = 0;
  let totalEdges = edges.length;
  let totalInstances = 0;
  let maxDepth = 0;
  let hasCycle = false;

  for (const n of nodes) {
    const effType = n.type || n.data?.type;
    if (effType === 'macro') {
      const mId = n.data?.macroId;
      if (typeof mId === 'string' && Object.prototype.hasOwnProperty.call(macros, mId)) {
        const est = estimateMacroDef(mId);
        if (est.hasCycle) hasCycle = true;
        totalNodes = Math.min(cap, totalNodes + est.nodes);
        totalEdges = Math.min(cap, totalEdges + est.edges);
        totalInstances = Math.min(cap, totalInstances + est.instances);
        if (est.maxDepth > maxDepth) maxDepth = est.maxDepth;
      }
    } else {
      totalNodes = Math.min(cap, totalNodes + 1);
    }
  }

  return { nodes: totalNodes, edges: totalEdges, instances: totalInstances, maxDepth, hasCycle };
}

/**
 * Expands all macro nodes recursively with strict cycle/recursion detection,
 * pre-expansion & incremental memory/complexity budgets (DAG bomb protection),
 * and missing-macro diagnostics. Preserves instance parameters, external
 * connections, stereo channel routing, and bypass state.
 */
export function expandMacrosSafe(
  nodes: VisualNodeLike[],
  edges: VisualEdgeLike[],
  macros: Record<string, MacroDefLike> = {},
  budget: MacroExpansionBudget = DEFAULT_MACRO_EXPANSION_BUDGET,
): ExpandedVisualGraph {
  const diagnostics: DspDiagnostic[] = [];
  const preExpansionNodes = nodes.length;
  const preExpansionEdges = edges.length;

  // 0a. Pre-expansion input size checks
  if (preExpansionNodes > budget.maxPreExpansionNodes) {
    diagnostics.push({
      code: 'MACRO_PRE_EXPANSION_NODE_LIMIT',
      severity: 'ERROR',
      message: `Pre-expansion node count (${preExpansionNodes}) exceeds limit (${budget.maxPreExpansionNodes}).`,
    });
    return {
      nodes: [],
      edges: [],
      diagnostics,
      expansionStats: {
        preExpansionNodes,
        preExpansionEdges,
        postExpansionNodes: 0,
        postExpansionEdges: 0,
        expandedMacroInstances: 0,
        maxDepthReached: 0,
        abortedByBudget: true,
      },
    };
  }
  if (preExpansionEdges > budget.maxPreExpansionEdges) {
    diagnostics.push({
      code: 'MACRO_PRE_EXPANSION_EDGE_LIMIT',
      severity: 'ERROR',
      message: `Pre-expansion edge count (${preExpansionEdges}) exceeds limit (${budget.maxPreExpansionEdges}).`,
    });
    return {
      nodes: [],
      edges: [],
      diagnostics,
      expansionStats: {
        preExpansionNodes,
        preExpansionEdges,
        postExpansionNodes: 0,
        postExpansionEdges: 0,
        expandedMacroInstances: 0,
        maxDepthReached: 0,
        abortedByBudget: true,
      },
    };
  }

  // 0b. Memoized DAG pre-expansion projection (catches exponential DAG blowup BEFORE allocation!)
  const projected = estimateMacroExpansionCost(nodes, edges, macros, budget);
  if (!projected.hasCycle) {
    if (
      projected.nodes > budget.maxPostExpansionNodes ||
      projected.edges > budget.maxPostExpansionEdges ||
      projected.instances > budget.maxMacroInstances ||
      projected.maxDepth > budget.maxNestingDepth
    ) {
      diagnostics.push({
        code: 'MACRO_EXPANSION_LIMIT_EXCEEDED',
        severity: 'ERROR',
        message: `Macro expansion aborted before allocation: projected graph exceeds safe budgets (nodes>=${projected.nodes}/${budget.maxPostExpansionNodes}, edges>=${projected.edges}/${budget.maxPostExpansionEdges}, macroInstances>=${projected.instances}/${budget.maxMacroInstances}, depth=${projected.maxDepth}/${budget.maxNestingDepth}).`,
      });
      return {
        nodes: [],
        edges: [],
        diagnostics,
        expansionStats: {
          preExpansionNodes,
          preExpansionEdges,
          postExpansionNodes: 0,
          postExpansionEdges: 0,
          expandedMacroInstances: 0,
          maxDepthReached: projected.maxDepth,
          abortedByBudget: true,
        },
      };
    }
  }

  // Track which macro ancestor IDs created each node to detect direct & indirect recursion
  const ancestorMap = new Map<string, Set<string>>();
  for (const n of nodes) {
    ancestorMap.set(n.id, new Set());
  }

  let currentNodes = deepClone(nodes);
  let currentEdges = deepClone(edges);
  let totalExpandedMacroInstances = 0;
  let workUnits = 0;
  let maxDepthReached = 0;

  const abortWithBudget = (reason: string): ExpandedVisualGraph => {
    diagnostics.push({
      code: 'MACRO_EXPANSION_LIMIT_EXCEEDED',
      severity: 'ERROR',
      message: `Macro expansion aborted safely: ${reason}`,
    });
    return {
      nodes: [],
      edges: [],
      diagnostics,
      expansionStats: {
        preExpansionNodes,
        preExpansionEdges,
        postExpansionNodes: 0,
        postExpansionEdges: 0,
        expandedMacroInstances: totalExpandedMacroInstances,
        maxDepthReached,
        abortedByBudget: true,
      },
    };
  };

  for (let depth = 0; depth < budget.maxNestingDepth; depth++) {
    const macroNodeMap = new Map<string, VisualNodeLike>();
    for (const n of currentNodes) {
      const effectiveType = n.type || n.data?.type;
      if (effectiveType === 'macro') {
        macroNodeMap.set(n.id, n);
      }
    }

    if (macroNodeMap.size === 0) {
      return {
        nodes: currentNodes,
        edges: currentEdges,
        diagnostics,
        expansionStats: {
          preExpansionNodes,
          preExpansionEdges,
          postExpansionNodes: currentNodes.length,
          postExpansionEdges: currentEdges.length,
          expandedMacroInstances: totalExpandedMacroInstances,
          maxDepthReached,
          abortedByBudget: false,
        },
      };
    }

    maxDepthReached = depth + 1;
    const nextNodes: VisualNodeLike[] = [];
    const nextEdges: VisualEdgeLike[] = [];
    const expandedMacroIds = new Set<string>();

    for (const node of currentNodes) {
      if (!macroNodeMap.has(node.id)) {
        nextNodes.push(node);
        if (nextNodes.length > budget.maxPostExpansionNodes) {
          return abortWithBudget(`post-expansion node count exceeded ${budget.maxPostExpansionNodes}.`);
        }
        continue;
      }

      const macroId = node.data?.macroId;
      if (!macroId || typeof macroId !== 'string') {
        diagnostics.push({
          code: 'MACRO_MISSING_ID',
          severity: 'ERROR',
          nodeId: node.id,
          message: `Macro node '${node.id}' does not specify a macroId.`,
        });
        continue;
      }

      const def = Object.prototype.hasOwnProperty.call(macros, macroId) ? macros[macroId] : undefined;
      if (!def) {
        diagnostics.push({
          code: 'MACRO_NOT_FOUND',
          severity: 'ERROR',
          nodeId: node.id,
          message: `Macro definition '${macroId}' referenced by node '${node.id}' does not exist.`,
        });
        continue;
      }

      const ancestors = ancestorMap.get(node.id) || new Set<string>();
      if (ancestors.has(macroId)) {
        diagnostics.push({
          code: 'MACRO_RECURSION',
          severity: 'ERROR',
          nodeId: node.id,
          message: `Recursive macro cycle detected for macro '${macroId}' at node '${node.id}'.`,
        });
        continue;
      }

      totalExpandedMacroInstances++;
      if (totalExpandedMacroInstances > budget.maxMacroInstances) {
        return abortWithBudget(`expanded macro instances exceeded ${budget.maxMacroInstances}.`);
      }

      expandedMacroIds.add(node.id);
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(macroId);

      const macroBypassed = Boolean(node.data?.bypassed);
      const instanceParams = (node.data?.params || {}) as Record<string, Record<string, VisualParamEntry>>;

      for (const inode of def.nodes) {
        workUnits++;
        if (workUnits > budget.maxWorkUnits) {
          return abortWithBudget(`expansion complexity budget exceeded (${budget.maxWorkUnits} units).`);
        }
        if (nextNodes.length + 1 > budget.maxPostExpansionNodes) {
          return abortWithBudget(`post-expansion node count exceeded ${budget.maxPostExpansionNodes}.`);
        }
        const cloned = deepClone(inode);
        const expandedId = `${node.id}__${inode.id}`;
        cloned.id = expandedId;
        cloned.data = cloned.data || {};

        if (instanceParams && Object.prototype.hasOwnProperty.call(instanceParams, inode.id) && instanceParams[inode.id]) {
          cloned.data.params = {
            ...(cloned.data.params || {}),
            ...deepClone(instanceParams[inode.id]),
          };
        }

        if (macroBypassed) {
          cloned.data.bypassed = true;
        }

        ancestorMap.set(expandedId, new Set(nextAncestors));
        nextNodes.push(cloned);
      }

      for (const iedge of def.edges) {
        workUnits++;
        if (workUnits > budget.maxWorkUnits || nextEdges.length + 1 > budget.maxPostExpansionEdges) {
          return abortWithBudget(`post-expansion edge count exceeded ${budget.maxPostExpansionEdges}.`);
        }
        nextEdges.push({
          ...deepClone(iedge),
          id: `${node.id}__${iedge.id}`,
          source: `${node.id}__${iedge.source}`,
          target: `${node.id}__${iedge.target}`,
        });
      }
    }

    for (const edge of currentEdges) {
      const srcIsMacro = macroNodeMap.has(edge.source);
      const tgtIsMacro = macroNodeMap.has(edge.target);

      if (!srcIsMacro && !tgtIsMacro) {
        if (nextEdges.length + 1 > budget.maxPostExpansionEdges) {
          return abortWithBudget(`post-expansion edge count exceeded ${budget.maxPostExpansionEdges}.`);
        }
        nextEdges.push(edge);
        continue;
      }

      // Drop edges connected to macros that failed expansion (already diagnosed with ERROR)
      if ((srcIsMacro && !expandedMacroIds.has(edge.source)) || (tgtIsMacro && !expandedMacroIds.has(edge.target))) {
        continue;
      }

      let sPorts: { id: string; handle: string | null | undefined }[] = [
        { id: edge.source, handle: edge.sourceHandle },
      ];
      let tPorts: { id: string; handle: string | null | undefined }[] = [
        { id: edge.target, handle: edge.targetHandle },
      ];

      if (srcIsMacro) {
        const sNode = macroNodeMap.get(edge.source)!;
        const def = macros[sNode.data!.macroId!];
        const ports = resolveMacroPorts(def.outPorts || [], edge.sourceHandle, 'out');
        if (ports.length === 0) {
          diagnostics.push({
            code: 'MACRO_UNKNOWN_OUT_PORT',
            severity: 'ERROR',
            edgeId: edge.id,
            nodeId: edge.source,
            portId: edge.sourceHandle || 'out',
            message: `Macro '${def.id}' has no output port '${edge.sourceHandle || 'out'}'.`,
          });
          sPorts = [];
        } else {
          sPorts = ports.map((p) => ({
            id: `${edge.source}__${p.internalNodeId}`,
            handle: p.internalHandle || 'out',
          }));
        }
      }

      if (tgtIsMacro) {
        const tNode = macroNodeMap.get(edge.target)!;
        const def = macros[tNode.data!.macroId!];
        const ports = resolveMacroPorts(def.inPorts || [], edge.targetHandle, 'in');
        if (ports.length === 0) {
          diagnostics.push({
            code: 'MACRO_UNKNOWN_IN_PORT',
            severity: 'ERROR',
            edgeId: edge.id,
            nodeId: edge.target,
            portId: edge.targetHandle || 'in',
            message: `Macro '${def.id}' has no input port '${edge.targetHandle || 'in'}'.`,
          });
          tPorts = [];
        } else {
          tPorts = ports.map((p) => ({
            id: `${edge.target}__${p.internalNodeId}`,
            handle: p.internalHandle || 'in',
          }));
        }
      }

      // Preserve edge.data (stereo channel routing!) across macro boundaries
      for (let si = 0; si < sPorts.length; si++) {
        for (let ti = 0; ti < tPorts.length; ti++) {
          workUnits++;
          if (workUnits > budget.maxWorkUnits || nextEdges.length + 1 > budget.maxPostExpansionEdges) {
            return abortWithBudget(`post-expansion edge count exceeded ${budget.maxPostExpansionEdges}.`);
          }
          const s = sPorts[si];
          const t = tPorts[ti];
          nextEdges.push({
            ...deepClone(edge),
            id: sPorts.length === 1 && tPorts.length === 1 ? edge.id : `${edge.id}__${s.id}__${t.id}`,
            source: s.id,
            sourceHandle: s.handle,
            target: t.id,
            targetHandle: t.handle,
          });
        }
      }
    }

    currentNodes = nextNodes;
    currentEdges = nextEdges;
  }

  diagnostics.push({
    code: 'MACRO_MAX_DEPTH_EXCEEDED',
    severity: 'ERROR',
    message: `Macro expansion exceeded maximum nesting depth (${budget.maxNestingDepth}).`,
  });

  return {
    nodes: currentNodes,
    edges: currentEdges,
    diagnostics,
    expansionStats: {
      preExpansionNodes,
      preExpansionEdges,
      postExpansionNodes: currentNodes.length,
      postExpansionEdges: currentEdges.length,
      expandedMacroInstances: totalExpandedMacroInstances,
      maxDepthReached: budget.maxNestingDepth,
      abortedByBudget: true,
    },
  };
}

function unwrapParamRawValue(entry: unknown): unknown {
  if (entry !== null && typeof entry === 'object' && 'value' in (entry as Record<string, unknown>)) {
    return (entry as { value: unknown }).value;
  }
  return entry;
}

function normalizeNodeParameters(
  nodeId: string,
  nodeType: DspNodeType,
  rawParams: Record<string, unknown> | undefined,
  diagnostics: DspDiagnostic[],
): Record<string, DspParameterValue> {
  const spec = PRIMITIVE_SPECS[nodeType];
  const inputParams: Record<string, unknown> = {};

  if (rawParams && typeof rawParams === 'object') {
    for (const [rawKey, rawEntry] of Object.entries(rawParams)) {
      if (rawKey in spec.params) {
        inputParams[rawKey] = unwrapParamRawValue(rawEntry);
      } else if (spec.legacyParamAliases && rawKey in spec.legacyParamAliases) {
        const canonicalKey = spec.legacyParamAliases[rawKey];
        // Only apply legacy alias if canonical param wasn't explicitly set with a different value
        if (!(canonicalKey in rawParams)) {
          inputParams[canonicalKey] = unwrapParamRawValue(rawEntry);
        }
        diagnostics.push({
          code: 'LEGACY_PARAM_MIGRATED',
          severity: 'INFO',
          nodeId,
          paramName: rawKey,
          message: `Legacy parameter '${rawKey}' on '${nodeId}' (${nodeType}) migrated to '${canonicalKey}'.`,
        });
      } else if (spec.ignoredLegacyParams && spec.ignoredLegacyParams.includes(rawKey)) {
        diagnostics.push({
          code: 'LEGACY_PARAM_IGNORED',
          severity: 'INFO',
          nodeId,
          paramName: rawKey,
          message: `Obsolete legacy parameter '${rawKey}' on '${nodeId}' (${nodeType}) was ignored during normalization.`,
        });
      } else {
        diagnostics.push({
          code: 'UNKNOWN_PARAMETER',
          severity: 'WARNING',
          nodeId,
          paramName: rawKey,
          message: `Unknown parameter '${rawKey}' on node '${nodeId}' (${nodeType}).`,
        });
      }
    }
  }

  const normalized: Record<string, DspParameterValue> = {};

  for (const [paramName, paramSpec] of Object.entries(spec.params)) {
    const hasExplicit = Object.prototype.hasOwnProperty.call(inputParams, paramName) && inputParams[paramName] !== undefined;
    const rawVal = hasExplicit ? inputParams[paramName] : undefined;

    if (paramSpec.kind === 'scalar') {
      if (!hasExplicit) {
        normalized[paramName] = { kind: 'scalar', value: paramSpec.defaultValue };
      } else if (typeof rawVal === 'number') {
        // Preserve 0 and negative values verbatim; non-finite caught by validator
        normalized[paramName] = { kind: 'scalar', value: rawVal };
      } else if (typeof rawVal === 'string' && rawVal.trim() !== '' && Number.isFinite(Number(rawVal))) {
        normalized[paramName] = { kind: 'scalar', value: Number(rawVal) };
      } else {
        normalized[paramName] = { kind: 'scalar', value: Number.NaN };
      }
    } else if (paramSpec.kind === 'matrix') {
      if (paramSpec.allowRectangular) {
        if (!hasExplicit) {
          const defMat = deepClone(paramSpec.defaultValue);
          const r = defMat.length;
          const c = r > 0 && Array.isArray(defMat[0]) ? defMat[0].length : 0;
          normalized[paramName] = {
            kind: 'matrix',
            size: r,
            rows: r,
            cols: c,
            value: defMat,
          };
        } else if (Array.isArray(rawVal)) {
          const parsedMatrix = rawVal.map((row) =>
            Array.isArray(row)
              ? row.map((cell) => {
                  if (typeof cell === 'number') return cell;
                  if (typeof cell === 'string' && cell.trim() !== '') return Number(cell);
                  return Number.NaN;
                })
              : ([] as number[]),
          );
          const r = parsedMatrix.length;
          const c = r > 0 ? parsedMatrix[0].length : 0;
          normalized[paramName] = {
            kind: 'matrix',
            size: r,
            rows: r,
            cols: c,
            value: parsedMatrix,
          };
        } else {
          normalized[paramName] = {
            kind: 'matrix',
            size: 0,
            rows: 0,
            cols: 0,
            value: [],
          };
        }
      } else if (!hasExplicit) {
        normalized[paramName] = {
          kind: 'matrix',
          size: paramSpec.size,
          value: deepClone(paramSpec.defaultValue),
        };
      } else if (Array.isArray(rawVal)) {
        // Coerce numeric strings (e.g. from legacy PropertiesPanel toFixed bug) explicitly while keeping non-finite detectable
        const parsedMatrix = rawVal.map((row) =>
          Array.isArray(row)
            ? row.map((cell) => {
                if (typeof cell === 'number') return cell;
                if (typeof cell === 'string' && cell.trim() !== '') return Number(cell);
                return Number.NaN;
              })
            : ([] as number[]),
        );
        normalized[paramName] = {
          kind: 'matrix',
          size: paramSpec.size,
          value: parsedMatrix,
        };
      } else {
        normalized[paramName] = {
          kind: 'matrix',
          size: paramSpec.size,
          value: [],
        };
      }
    } else if (paramSpec.kind === 'number_array') {
      if (!hasExplicit) {
        normalized[paramName] = { kind: 'number_array', value: [...paramSpec.defaultValue] };
      } else if (Array.isArray(rawVal)) {
        const parsedArr = rawVal.map((cell) => {
          if (typeof cell === 'number') return cell;
          if (typeof cell === 'string' && cell.trim() !== '') return Number(cell);
          return Number.NaN;
        });
        normalized[paramName] = { kind: 'number_array', value: parsedArr };
      } else {
        // Preserve non-array invalid input as [NaN] so validator explicitly rejects it (zero silent fallback!)
        normalized[paramName] = { kind: 'number_array', value: [Number.NaN] };
      }
    } else if (paramSpec.kind === 'expression') {
      if (!hasExplicit) {
        normalized[paramName] = { kind: 'expression', value: paramSpec.defaultValue };
      } else {
        normalized[paramName] = {
          kind: 'expression',
          value: typeof rawVal === 'string' ? rawVal : String(rawVal),
        };
      }
    }
  }

  return normalized;
}

/**
 * Deterministic signature representing ONLY structural DSP topology
 * (excludes positions, selection, zoom, labels, descriptions, and non-structural scalar values).
 */
export function computeStructuralSignature(graph: DspGraph): string {
  const nodesPart = graph.nodes.map((n) => {
    const matrixSizes: Record<string, number> = {};
    for (const [k, v] of Object.entries(n.parameters)) {
      if (v.kind === 'matrix') {
        matrixSizes[k] = v.value.length;
      }
    }
    return {
      id: n.id,
      type: n.type,
      bypassed: n.bypassed,
      inCount: n.inputs.length,
      outCount: n.outputs.length,
      matrixSizes,
    };
  });

  const edgesPart = graph.edges.map((e) => ({
    s: e.sourceNodeId,
    sp: e.sourcePortId,
    t: e.targetNodeId,
    tp: e.targetPortId,
    rs: e.routing.source,
    rt: e.routing.target,
  }));

  return JSON.stringify({ v: graph.schemaVersion, n: nodesPart, e: edgesPart });
}

/**
 * Deterministic signature representing ALL DSP parameter values.
 */
export function computeParameterSignature(graph: DspGraph): string {
  const paramsPart = graph.nodes.map((n) => ({
    id: n.id,
    p: n.parameters,
  }));
  return JSON.stringify(paramsPart);
}

export function classifyGraphChange(
  prev: NormalizedGraphResult | null,
  next: NormalizedGraphResult,
): GraphChangeKind {
  if (!prev) return 'structural';
  if (prev.structuralSignature !== next.structuralSignature) return 'structural';
  if (prev.parameterSignature !== next.parameterSignature) return 'parametric';
  return 'visual';
}

/**
 * Converts a visual editor graph (or fixture graph) + macro registry into
 * a strictly typed, validated, serializable DspGraph.
 */
export function normalizeDspGraph(
  nodes: VisualNodeLike[],
  edges: VisualEdgeLike[],
  macros: Record<string, MacroDefLike> = {},
): NormalizedGraphResult {
  const diagnostics: DspDiagnostic[] = [];

  // 1. Expand macros safely
  const expanded = expandMacrosSafe(nodes, edges, macros);
  diagnostics.push(...expanded.diagnostics);

  // 2. Normalize nodes
  const dspNodes: DspNode[] = [];
  const seenNodeIds = new Set<string>();
  const nodeMap = new Map<string, DspNode>();

  for (const vNode of expanded.nodes) {
    if (!vNode.id || typeof vNode.id !== 'string') {
      diagnostics.push({
        code: 'INVALID_NODE_ID',
        severity: 'ERROR',
        message: 'Visual node has missing or invalid id.',
      });
      continue;
    }

    if (seenNodeIds.has(vNode.id)) {
      diagnostics.push({
        code: 'DUPLICATE_NODE_ID',
        severity: 'ERROR',
        nodeId: vNode.id,
        message: `Duplicate node identifier '${vNode.id}'.`,
      });
      continue;
    }
    seenNodeIds.add(vNode.id);

    const rawType = vNode.type || vNode.data?.type;
    if (!isDspNodeType(rawType)) {
      diagnostics.push({
        code: 'UNKNOWN_NODE_TYPE',
        severity: 'ERROR',
        nodeId: vNode.id,
        message: `Unsupported DSP node type '${String(rawType)}' on node '${vNode.id}'.`,
      });
      continue;
    }

    const spec = PRIMITIVE_SPECS[rawType];
    const parameters = normalizeNodeParameters(
      vNode.id,
      rawType,
      vNode.data?.params as Record<string, unknown> | undefined,
      diagnostics,
    );

    // Non-bypassable I/O nodes (audioIn, audioOut, audioFile) ignore bypassed flag with warning if set
    let bypassed = Boolean(vNode.data?.bypassed);
    if (bypassed && spec.bypassPolicy === 'none') {
      diagnostics.push({
        code: 'NON_BYPASSABLE_NODE',
        severity: 'WARNING',
        nodeId: vNode.id,
        message: `Node '${vNode.id}' (${rawType}) cannot be bypassed; bypassed flag ignored.`,
      });
      bypassed = false;
    }

    const dspNode: DspNode = {
      id: vNode.id,
      type: rawType,
      inputs: spec.inputs.map((p) => ({ ...p })),
      outputs: spec.outputs.map((p) => ({ ...p })),
      parameters,
      bypassed,
    };

    dspNodes.push(dspNode);
    nodeMap.set(dspNode.id, dspNode);
  }

  // 3. Normalize edges (ports + stereo channel routing)
  const dspEdges: DspEdge[] = [];
  for (let i = 0; i < expanded.edges.length; i++) {
    const vEdge = expanded.edges[i];
    const edgeId = vEdge.id || `edge_${i}`;

    const srcNode = nodeMap.get(vEdge.source);
    const dstNode = nodeMap.get(vEdge.target);

    if (!srcNode) {
      diagnostics.push({
        code: 'MISSING_SOURCE_NODE',
        severity: 'ERROR',
        edgeId,
        nodeId: vEdge.source,
        message: `Edge '${edgeId}' references missing source node '${vEdge.source}'.`,
      });
      continue;
    }

    if (!dstNode) {
      diagnostics.push({
        code: 'MISSING_TARGET_NODE',
        severity: 'ERROR',
        edgeId,
        nodeId: vEdge.target,
        message: `Edge '${edgeId}' references missing target node '${vEdge.target}'.`,
      });
      continue;
    }

    const resolvedSrc = resolvePort(srcNode.type, 'out', vEdge.sourceHandle);
    if (!resolvedSrc.port || !resolvedSrc.canonicalId) {
      diagnostics.push({
        code: 'UNKNOWN_SOURCE_PORT',
        severity: 'ERROR',
        edgeId,
        nodeId: srcNode.id,
        portId: vEdge.sourceHandle || undefined,
        message: resolvedSrc.reason || `Invalid source port on '${srcNode.id}'.`,
      });
      continue;
    }
    if (resolvedSrc.migratedFrom !== undefined && resolvedSrc.reason) {
      diagnostics.push({
        code: 'LEGACY_PORT_MIGRATED',
        severity: 'INFO',
        edgeId,
        nodeId: srcNode.id,
        portId: resolvedSrc.canonicalId,
        message: resolvedSrc.reason,
      });
    }

    const resolvedDst = resolvePort(dstNode.type, 'in', vEdge.targetHandle);
    if (!resolvedDst.port || !resolvedDst.canonicalId) {
      diagnostics.push({
        code: 'UNKNOWN_TARGET_PORT',
        severity: 'ERROR',
        edgeId,
        nodeId: dstNode.id,
        portId: vEdge.targetHandle || undefined,
        message: resolvedDst.reason || `Invalid target port on '${dstNode.id}'.`,
      });
      continue;
    }
    if (resolvedDst.migratedFrom !== undefined && resolvedDst.reason) {
      diagnostics.push({
        code: 'LEGACY_PORT_MIGRATED',
        severity: 'INFO',
        edgeId,
        nodeId: dstNode.id,
        portId: resolvedDst.canonicalId,
        message: resolvedDst.reason,
      });
    }

    const compat = isPortConnectionCompatible(resolvedSrc.port, resolvedDst.port);
    if (!compat.compatible) {
      diagnostics.push({
        code: 'INCOMPATIBLE_PORTS',
        severity: 'ERROR',
        edgeId,
        message: `Incompatible ports '${srcNode.id}.${resolvedSrc.canonicalId}' -> '${dstNode.id}.${resolvedDst.canonicalId}'.`,
      });
      continue;
    }

    const { routing, invalidSource, invalidTarget } = normalizeChannelRouting(
      vEdge.data?.sourceChannel,
      vEdge.data?.targetChannel,
    );
    if (invalidSource) {
      diagnostics.push({
        code: 'INVALID_CHANNEL_ROUTING',
        severity: 'ERROR',
        edgeId,
        message: `Invalid sourceChannel '${invalidSource}' on edge '${edgeId}'.`,
      });
    }
    if (invalidTarget) {
      diagnostics.push({
        code: 'INVALID_CHANNEL_ROUTING',
        severity: 'ERROR',
        edgeId,
        message: `Invalid targetChannel '${invalidTarget}' on edge '${edgeId}'.`,
      });
    }

    dspEdges.push({
      id: edgeId,
      sourceNodeId: srcNode.id,
      sourcePortId: resolvedSrc.canonicalId,
      targetNodeId: dstNode.id,
      targetPortId: resolvedDst.canonicalId,
      routing,
    });
  }

  const graph: DspGraph = {
    schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
    nodes: dspNodes,
    edges: dspEdges,
  };

  // 4. Run full structural & causal validation on the normalized graph
  const validation = validateDspGraph(graph);
  diagnostics.push(...validation.diagnostics);

  const hasErrors = diagnostics.some((d) => d.severity === 'ERROR');
  const structuralSignature = computeStructuralSignature(graph);
  const parameterSignature = computeParameterSignature(graph);

  return {
    graph,
    diagnostics,
    hasErrors,
    valid: !hasErrors,
    structuralSignature,
    parameterSignature,
  };
}

/**
 * Candles Graph Compiler Public API — Milestone M2.1
 *
 * Compile-only Graph IR, Dependency Analysis, Algebraic Cycle Detection,
 * Deterministic Causal Scheduling & Preliminary Resource Planning.
 *
 * IMPORTANT BOUNDARY:
 * - Causal execution engine is intentionally deferred to M2.2.
 * - Active audio playback and offline analysis remain on `legacy_jacobi_1sample`.
 * - Compilation NEVER mutates the input graph or inserts implicit delays.
 * - Zero React/DOM/AudioWorklet dependencies.
 */

import {
  DSP_GRAPH_SCHEMA_VERSION,
  DspGraph,
  MacroDefLike,
  VisualEdgeLike,
  VisualNodeLike,
} from '../contract/types';
import { normalizeDspGraph } from '../graph/normalizeGraph';
import { analyzeDependenciesAndCycles } from './analysis/algebraicCycles';
import { buildDependencyGraph } from './analysis/dependencyGraph';
import {
  CompileOptions,
  CompileResult,
  CompilerDiagnostic,
  CompileStatus,
  GraphIR,
} from './contract/irTypes';
import {
  GRAPH_COMPILER_VERSION,
  GRAPH_IR_SCHEMA_VERSION,
  TemporalSemantics,
} from './contract/temporalSemantics';
import { createCompilerDiagnostic } from './diagnostics/compilerDiagnostics';
import { lowerDspGraphToIR, MacroOriginLookupEntry } from './lowering/lowerGraph';
import { buildResourcePlan, DEFAULT_COMPILER_MEMORY_BUDGET_BYTES } from './planning/memoryPlanner';
import { buildDeterministicSchedule } from './scheduling/topologicalSort';
import { computeGraphIRSignatures } from './serialization/serializeIR';

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

export interface InternalCompileExtras {
  macroOriginMap?: Record<string, MacroOriginLookupEntry>;
}

/**
 * Compiles a normalized Layer-2 `DspGraph` into a Layer-3 `GraphIR`, deterministic
 * causal `ExecutionSchedule`, `ResourcePlan`, and structured `CompilerDiagnostic[]`.
 *
 * Compile-only: does NOT execute audio or mutate the input graph.
 */
export function compileDspGraph(
  graph: DspGraph,
  options: CompileOptions = {},
  extras: InternalCompileExtras = {},
): CompileResult {
  const t0 = nowMs();
  const sampleRate =
    typeof options.sampleRate === 'number' && Number.isFinite(options.sampleRate) && options.sampleRate > 0
      ? options.sampleRate
      : 48000;
  const memoryProfile = options.memoryProfile === 'compact' ? 'compact' : 'flexible';
  const temporalSemantics: TemporalSemantics =
    options.temporalSemantics === 'legacy_jacobi_1sample'
      ? 'legacy_jacobi_1sample'
      : 'causal_topological_v1';
  const budgetBytes =
    typeof options.memoryBudgetBytes === 'number' && Number.isFinite(options.memoryBudgetBytes) && options.memoryBudgetBytes > 0
      ? options.memoryBudgetBytes
      : DEFAULT_COMPILER_MEMORY_BUDGET_BYTES;

  const allDiagnostics: CompilerDiagnostic[] = [];

  // 1. Lower DspGraph -> explicit IR ops, slots, and compiled routing
  const lowered = lowerDspGraphToIR(graph, sampleRate, memoryProfile, extras.macroOriginMap);
  allDiagnostics.push(...lowered.diagnostics);

  if (!lowered.ok) {
    return {
      ok: false,
      status: 'failed',
      executionNotice: 'compile_only_causal_execution_deferred_to_m2_2',
      ir: null,
      diagnostics: allDiagnostics,
      compileTimeMs: Number((nowMs() - t0).toFixed(3)),
      legacyOnly: false,
    };
  }

  // 2. Build formal dependency graph
  const dependencies = buildDependencyGraph(
    lowered.operations,
    lowered.signalSlots,
    lowered.stateSlots,
    lowered.bufferSlots,
    lowered.routingDescriptors,
  );

  // 3. Tarjan SCC & algebraic cycle detection
  const cycleResult = analyzeDependenciesAndCycles(
    lowered.operations,
    dependencies,
    lowered.nodeTemporalResolutions,
  );
  allDiagnostics.push(...cycleResult.diagnostics);

  // 4. Deterministic Kahn topological schedule + independent 6-invariant verifier
  let schedule = null;
  if (!cycleResult.summary.hasAlgebraicCycles) {
    schedule = buildDeterministicSchedule(
      lowered.operations,
      dependencies,
      lowered.signalSlots,
      lowered.parameterSlots,
      lowered.stateSlots,
      lowered.bufferSlots,
    );
    if (!schedule || !schedule.verification.valid) {
      allDiagnostics.push(
        createCompilerDiagnostic(
          'INVALID_EXECUTION_SCHEDULE',
          schedule
            ? `Independent schedule verifier rejected schedule: ${schedule.verification.errors.join(' | ')}`
            : 'Topological scheduler failed to produce a complete ordering despite zero detected algebraic cycles.',
        ),
      );
    }
  }

  // 5. Preliminary resource planning, slot lifetimes, and op-count inventory
  const resourceResult = buildResourcePlan(
    lowered.sortedNodes,
    lowered.operations,
    lowered.signalSlots,
    lowered.parameterSlots,
    lowered.stateSlots,
    lowered.bufferSlots,
    schedule,
    sampleRate,
    memoryProfile,
    budgetBytes,
  );
  allDiagnostics.push(...resourceResult.diagnostics);

  // 6. Assemble canonical GraphIR & SHA-256 signatures
  const irCore: Omit<GraphIR, 'signatures'> = {
    irSchemaVersion: GRAPH_IR_SCHEMA_VERSION,
    compilerVersion: GRAPH_COMPILER_VERSION,
    dspContractVersion: DSP_GRAPH_SCHEMA_VERSION,
    temporalSemantics,
    executionNotice: 'compile_only_causal_execution_deferred_to_m2_2',
    sampleRate,
    memoryProfile,
    sourceSummary: {
      ...(options.originalVisualNodeCount !== undefined
        ? { originalVisualNodeCount: options.originalVisualNodeCount }
        : {}),
      expandedDspNodeCount: lowered.sortedNodes.length,
      dspEdgeCount: lowered.sortedEdges.length,
      macroExpandedNodeCount: lowered.macroExpandedNodeCount,
      ...(options.presetName ? { presetName: options.presetName } : {}),
    },
    nodeTemporalResolutions: lowered.nodeTemporalResolutions,
    signalSlots: lowered.signalSlots,
    parameterSlots: lowered.parameterSlots,
    stateSlots: lowered.stateSlots,
    bufferSlots: lowered.bufferSlots,
    routingDescriptors: lowered.routingDescriptors,
    operations: lowered.operations,
    dependencies,
    dependencyAnalysis: cycleResult.summary,
    schedule,
    resourcePlan: resourceResult.plan,
    diagnostics: allDiagnostics,
  };

  const signatures = computeGraphIRSignatures(graph, irCore);
  const ir: GraphIR = {
    ...irCore,
    signatures,
  };

  const hasErrors = allDiagnostics.some((d) => d.severity === 'error');
  const hasWarnings = allDiagnostics.some((d) => d.severity === 'warning');
  const status: CompileStatus = hasErrors
    ? 'failed'
    : hasWarnings
      ? 'compiled_with_warnings'
      : 'compiled';

  return {
    ok: !hasErrors,
    status,
    executionNotice: 'compile_only_causal_execution_deferred_to_m2_2',
    ir,
    diagnostics: allDiagnostics,
    compileTimeMs: Number((nowMs() - t0).toFixed(3)),
    legacyOnly: cycleResult.summary.hasAlgebraicCycles,
  };
}

/**
 * Convenience wrapper that normalizes a visual editor graph + macro registry
 * (preserving macro origin traceability) and compiles it to GraphIR.
 */
export function compileVisualGraph(
  nodes: VisualNodeLike[],
  edges: VisualEdgeLike[],
  macros: Record<string, MacroDefLike> = {},
  options: CompileOptions = {},
): CompileResult {
  const t0 = nowMs();
  const normalized = normalizeDspGraph(nodes, edges, macros);

  // Build exact macro origin lookup from top-level macro instances
  const macroInstanceToMacroId = new Map<string, string>();
  for (const vNode of nodes) {
    const effType = vNode.type || vNode.data?.type;
    if (effType === 'macro' && typeof vNode.data?.macroId === 'string') {
      macroInstanceToMacroId.set(vNode.id, vNode.data.macroId);
    }
  }

  const macroOriginMap: Record<string, MacroOriginLookupEntry> = {};
  for (const dspNode of normalized.graph.nodes) {
    const sepIdx = dspNode.id.indexOf('__');
    if (sepIdx > 0) {
      const rootInstanceId = dspNode.id.slice(0, sepIdx);
      const internalNodeId = dspNode.id.slice(sepIdx + 2);
      macroOriginMap[dspNode.id] = {
        macroId: macroInstanceToMacroId.get(rootInstanceId) ?? 'expanded_macro',
        macroInstanceNodeId: rootInstanceId,
        internalNodeId,
      };
    }
  }

  // Forward fatal normalization errors (e.g. missing macro, unknown node type) as compiler errors
  const normErrors = normalized.diagnostics.filter((d) => d.severity === 'ERROR');
  if (normErrors.length > 0) {
    const mapped: CompilerDiagnostic[] = normErrors.map((d) =>
      createCompilerDiagnostic('INVALID_PORT_DEPENDENCY', `[Normalization ${d.code}] ${d.message}`, {
        nodeIds: d.nodeId ? [d.nodeId] : [],
        edgeIds: d.edgeId ? [d.edgeId] : [],
        portIds: d.portId ? [d.portId] : [],
      }),
    );
    return {
      ok: false,
      status: 'failed',
      executionNotice: 'compile_only_causal_execution_deferred_to_m2_2',
      ir: null,
      diagnostics: mapped,
      compileTimeMs: Number((nowMs() - t0).toFixed(3)),
      legacyOnly: false,
    };
  }

  return compileDspGraph(
    normalized.graph,
    {
      ...options,
      originalVisualNodeCount: options.originalVisualNodeCount ?? nodes.length,
    },
    { macroOriginMap },
  );
}

// Public re-exports
export * from './contract/temporalSemantics';
export * from './contract/irTypes';
export * from './contract/primitiveContracts';
export * from './diagnostics/compilerDiagnostics';
export { lowerDspGraphToIR } from './lowering/lowerGraph';
export { buildDependencyGraph } from './analysis/dependencyGraph';
export { computeStronglyConnectedComponents } from './analysis/stronglyConnectedComponents';
export { analyzeDependenciesAndCycles } from './analysis/algebraicCycles';
export {
  buildDeterministicSchedule,
  computeScheduleSignature,
  verifyExecutionSchedule,
} from './scheduling/topologicalSort';
export {
  buildResourcePlan,
  DEFAULT_COMPILER_MEMORY_BUDGET_BYTES,
} from './planning/memoryPlanner';
export {
  computeGraphIRIntegrityHash,
  computeGraphIRSignatures,
  computeSourceGraphSignature,
  deserializeAndValidateGraphIR,
  serializeGraphIR,
} from './serialization/serializeIR';

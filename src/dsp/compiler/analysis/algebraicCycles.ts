/**
 * Algebraic Cycle Detection & Diagnostics — Candles M2.1 (M2.1.12, M2.1.13)
 *
 * Analyzes:
 *   1. Full dependency graph SCCs (revealing all feedback loops, valid delayed + invalid algebraic)
 *   2. Within-sample ordering subgraph (`enforcesWithinSampleOrder === true`) SCCs
 *
 * Any non-trivial SCC in the within-sample ordering subgraph is a mathematically illegal
 * zero-delay algebraic cycle under `causal_topological_v1`.
 *
 * Strictly non-mutating: NEVER inserts implicit delays, NEVER rewrites topology,
 * NEVER attempts an algebraic solver. Produces clear diagnostics, exact elementary cycle paths,
 * and actionable non-mutating suggestions.
 */

import {
  AlgebraicCycleReport,
  CompilerDiagnostic,
  DependencyAnalysisSummary,
  IRDependency,
  IROperation,
  NodeTemporalResolution,
  StronglyConnectedComponent,
} from '../contract/irTypes';
import { createCompilerDiagnostic } from '../diagnostics/compilerDiagnostics';
import { computeStronglyConnectedComponents, RawScc } from './stronglyConnectedComponents';

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Extracts a deterministic elementary directed cycle within an SCC using BFS shortest cycle
 * starting from the lexicographically smallest operation ID in the SCC.
 */
function extractElementaryCycle(
  sccMembers: string[],
  withinSampleDeps: IRDependency[],
): { opPath: string[]; depPath: IRDependency[] } {
  const memberSet = new Set(sccMembers);
  const adj = new Map<string, IRDependency[]>();
  for (const m of sccMembers) adj.set(m, []);

  for (const dep of withinSampleDeps) {
    if (memberSet.has(dep.fromOpId) && memberSet.has(dep.toOpId)) {
      adj.get(dep.fromOpId)!.push(dep);
    }
  }
  for (const [, list] of adj) {
    list.sort((a, b) => compareStrings(a.toOpId, b.toOpId) || compareStrings(a.id, b.id));
  }

  const start = sccMembers[0];

  // Self-loop check
  for (const dep of adj.get(start) ?? []) {
    if (dep.toOpId === start) {
      return { opPath: [start, start], depPath: [dep] };
    }
  }

  // BFS from start's outgoing neighbors back to start
  const prevOp = new Map<string, string>();
  const prevDep = new Map<string, IRDependency>();
  const queue: string[] = [];

  for (const dep of adj.get(start) ?? []) {
    if (!prevOp.has(dep.toOpId)) {
      prevOp.set(dep.toOpId, start);
      prevDep.set(dep.toOpId, dep);
      queue.push(dep.toOpId);
    }
  }

  let head = 0;
  let found = false;
  while (head < queue.length) {
    const curr = queue[head++];
    if (curr === start) {
      found = true;
      break;
    }
    for (const dep of adj.get(curr) ?? []) {
      if (dep.toOpId === start) {
        prevOp.set(start, curr);
        prevDep.set(start, dep);
        found = true;
        break;
      }
      if (!prevOp.has(dep.toOpId)) {
        prevOp.set(dep.toOpId, curr);
        prevDep.set(dep.toOpId, dep);
        queue.push(dep.toOpId);
      }
    }
    if (found) break;
  }

  if (!found) {
    return { opPath: [...sccMembers, start], depPath: [] };
  }

  const revOps: string[] = [start];
  const revDeps: IRDependency[] = [];
  let cursor = start;
  const guardLimit = sccMembers.length + 2;
  let steps = 0;
  while (steps < guardLimit) {
    const d = prevDep.get(cursor);
    const p = prevOp.get(cursor);
    if (!d || !p) break;
    revDeps.push(d);
    revOps.push(p);
    cursor = p;
    steps++;
    if (cursor === start) break;
  }

  revOps.reverse();
  revDeps.reverse();
  return { opPath: revOps, depPath: revDeps };
}

function toTypedSccs(
  rawSccs: RawScc[],
  prefix: string,
  opMap: Map<string, IROperation>,
  markAlgebraicIfNonTrivial: boolean,
): StronglyConnectedComponent[] {
  return rawSccs.map((raw, idx) => {
    const nodeIdSet = new Set<string>();
    for (const opId of raw.vertices) {
      const op = opMap.get(opId);
      if (op) nodeIdSet.add(op.nodeId);
    }
    return {
      id: `${prefix}:${String(idx + 1).padStart(4, '0')}`,
      operationIds: [...raw.vertices],
      nodeIds: Array.from(nodeIdSet).sort(compareStrings),
      isTrivial: raw.isTrivial,
      hasSelfLoop: raw.hasSelfLoop,
      containsAlgebraicCycle: markAlgebraicIfNonTrivial && !raw.isTrivial,
    };
  });
}

export interface CycleAnalysisOutput {
  summary: DependencyAnalysisSummary;
  diagnostics: CompilerDiagnostic[];
}

export function analyzeDependenciesAndCycles(
  operations: IROperation[],
  dependencies: IRDependency[],
  resolutions: NodeTemporalResolution[],
): CycleAnalysisOutput {
  const opMap = new Map<string, IROperation>();
  for (const op of operations) opMap.set(op.id, op);

  const resMap = new Map<string, NodeTemporalResolution>();
  for (const r of resolutions) resMap.set(r.nodeId, r);

  const opIds = operations.map((o) => o.id);
  const withinSampleDeps = dependencies.filter((d) => d.enforcesWithinSampleOrder);

  const rawFullSccs = computeStronglyConnectedComponents(
    opIds,
    dependencies.map((d) => ({ from: d.fromOpId, to: d.toOpId })),
  );
  const rawInstSccs = computeStronglyConnectedComponents(
    opIds,
    withinSampleDeps.map((d) => ({ from: d.fromOpId, to: d.toOpId })),
  );

  const fullGraphSccs = toTypedSccs(rawFullSccs, 'scc_full', opMap, false);
  const instantaneousSccs = toTypedSccs(rawInstSccs, 'scc_inst', opMap, true);

  // Mark fullGraphSccs that overlap with an instantaneous non-trivial SCC
  const algebraicOpSet = new Set<string>();
  for (const scc of instantaneousSccs) {
    if (scc.containsAlgebraicCycle) {
      for (const opId of scc.operationIds) algebraicOpSet.add(opId);
    }
  }
  for (const scc of fullGraphSccs) {
    scc.containsAlgebraicCycle = scc.operationIds.some((id) => algebraicOpSet.has(id));
  }

  const algebraicCycles: AlgebraicCycleReport[] = [];
  const diagnostics: CompilerDiagnostic[] = [];

  for (const scc of instantaneousSccs) {
    if (!scc.containsAlgebraicCycle) continue;

    const { opPath, depPath } = extractElementaryCycle(scc.operationIds, withinSampleDeps);
    const sccOpSet = new Set(scc.operationIds);
    const sccDeps = withinSampleDeps.filter(
      (d) => sccOpSet.has(d.fromOpId) && sccOpSet.has(d.toOpId),
    );

    const edgeIds = Array.from(
      new Set(sccDeps.map((d) => d.sourceEdgeId).filter((id): id is string => Boolean(id))),
    ).sort(compareStrings);

    const portIds = Array.from(
      new Set(
        sccDeps.flatMap((d) => {
          const out: string[] = [];
          if (d.sourcePortId) out.push(`${d.sourceNodeId}.${d.sourcePortId}`);
          if (d.targetPortId) out.push(`${d.targetNodeId}.${d.targetPortId}`);
          return out;
        }),
      ),
    ).sort(compareStrings);

    const involvesCvDependency = sccDeps.some((d) => d.kind === 'instantaneous_param');
    const bypassedDelayNodeIds = scc.nodeIds.filter((nid) => resMap.get(nid)?.bypassIntroducedDirectFeedthrough);
    const involvesBypassedNode = scc.nodeIds.some((nid) => resMap.get(nid)?.bypassed);
    const involvesMacroExpandedNode = scc.operationIds.some((oid) => Boolean(opMap.get(oid)?.traceability.macroOrigin));

    const readableCyclePath = opPath.map((oid) => {
      const op = opMap.get(oid);
      return op ? `${op.nodeId}:${op.kind}` : oid;
    });

    // Build clear domain-specific non-mutating suggestions
    const suggestions: string[] = [];
    if (bypassedDelayNodeIds.length > 0) {
      suggestions.push(
        `Un-bypass stateful delay node(s) [${bypassedDelayNodeIds.join(', ')}] so their >=1-sample delay breaks the loop.`,
      );
    }
    if (involvesCvDependency) {
      suggestions.push(
        'Break the instantaneous CV feedback path or insert a >=1-sample Delay node in the modulation loop.',
      );
    }
    const allpassInCycle = scc.nodeIds.filter((nid) => {
      const t = resMap.get(nid)?.nodeType;
      return t === 'allpass' || t === 'diffuserBank' || t === 'nestedAllpass' || t === 'modAllpass';
    });
    if (allpassInCycle.length > 0) {
      suggestions.push(
        `Allpass/diffuser node(s) [${allpassInCycle.join(', ')}] have direct feedthrough (y[n] = -g*x[n] + (1-g^2)*d[n]) when gain != 0; insert an explicit Delay (>=1 sample) in the external feedback loop.`,
      );
    }
    const dryBlendInCycle = scc.nodeIds.filter((nid) => {
      const t = resMap.get(nid)?.nodeType;
      return t === 'pitchShift' || t === 'chorus';
    });
    if (dryBlendInCycle.length > 0) {
      suggestions.push(
        `Node(s) [${dryBlendInCycle.join(', ')}] have instantaneous dry feedthrough when mix < 1.0; set mix = 1.0 (without mix CV) or insert an explicit Delay in the feedback loop.`,
      );
    }
    if (suggestions.length === 0) {
      suggestions.push(
        'Insert an explicit Delay node (>=1 sample, active/non-bypassed) along one edge of this feedback loop to make it causally realizable.',
      );
    }

    const cycleId = `cycle:${String(algebraicCycles.length + 1).padStart(3, '0')}`;
    const explanation = `Zero-delay algebraic cycle detected across ${scc.nodeIds.length} node(s) [${scc.nodeIds.join(', ')}]: ${readableCyclePath.join(' -> ')}.${
      involvesCvDependency ? ' Includes instantaneous CV/parameter dependency.' : ''
    }${involvesBypassedNode ? ' Involves bypassed node(s).' : ''}${
      involvesMacroExpandedNode ? ' Spans macro-expanded primitive(s).' : ''
    }`;

    algebraicCycles.push({
      id: cycleId,
      operationIds: [...scc.operationIds],
      nodeIds: [...scc.nodeIds],
      edgeIds,
      portIds,
      cyclePath: readableCyclePath,
      involvesCvDependency,
      involvesBypassedNode,
      involvesMacroExpandedNode,
      explanation,
      suggestions,
    });

    diagnostics.push(
      createCompilerDiagnostic('ALGEBRAIC_CYCLE', explanation, {
        nodeIds: scc.nodeIds,
        edgeIds,
        portIds,
        operationIds: scc.operationIds,
        cyclePath: readableCyclePath,
        suggestion: suggestions.join(' '),
      }),
    );

    if (bypassedDelayNodeIds.length > 0) {
      diagnostics.push(
        createCompilerDiagnostic(
          'BYPASS_INVALIDATES_CAUSALITY',
          `Bypassing stateful delay node(s) [${bypassedDelayNodeIds.join(', ')}] introduced 0-sample direct feedthrough into feedback loop "${cycleId}".`,
          {
            nodeIds: bypassedDelayNodeIds,
            edgeIds,
            portIds,
            operationIds: scc.operationIds,
            cyclePath: readableCyclePath,
            suggestion: `Re-enable (un-bypass) [${bypassedDelayNodeIds.join(', ')}] or add another active delay line in the loop.`,
          },
        ),
      );
    }

    // Keep depPath referenced cleanly for debugging traceability if needed
    void depPath;
  }

  if (algebraicCycles.length > 0) {
    diagnostics.push(
      createCompilerDiagnostic(
        'LEGACY_ONLY_GRAPH',
        `Graph contains ${algebraicCycles.length} algebraic cycle(s) under causal_topological_v1 and can currently execute only under legacy_jacobi_1sample semantics.`,
        {
          nodeIds: Array.from(new Set(algebraicCycles.flatMap((c) => c.nodeIds))).sort(compareStrings),
          edgeIds: Array.from(new Set(algebraicCycles.flatMap((c) => c.edgeIds))).sort(compareStrings),
          suggestion: 'Resolve all algebraic cycles to make this graph eligible for M2.2 causal execution.',
        },
      ),
    );
  }

  let instantaneousSignalCount = 0;
  let instantaneousParamCount = 0;
  let previousStateCount = 0;
  let stateReadBeforeWriteCount = 0;
  let structuralCount = 0;

  for (const d of dependencies) {
    if (d.kind === 'instantaneous_signal') instantaneousSignalCount++;
    else if (d.kind === 'instantaneous_param') instantaneousParamCount++;
    else if (d.kind === 'previous_state') previousStateCount++;
    else if (d.kind === 'state_read_before_write') stateReadBeforeWriteCount++;
    else if (d.kind === 'structural') structuralCount++;
  }

  return {
    summary: {
      totalOperations: operations.length,
      totalDependencies: dependencies.length,
      instantaneousSignalCount,
      instantaneousParamCount,
      previousStateCount,
      stateReadBeforeWriteCount,
      structuralCount,
      fullGraphSccs,
      instantaneousSccs,
      algebraicCycles,
      hasAlgebraicCycles: algebraicCycles.length > 0,
    },
    diagnostics,
  };
}

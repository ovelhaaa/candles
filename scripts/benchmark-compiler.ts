/**
 * Candles M2.1 Graph Compiler Benchmark Suite (`npm run benchmark:compiler`)
 *
 * Measures compile-only performance with explicit warm-up vs measured breakdown
 * across representative graph topologies (small, medium, large deep chain, FDN8,
 * CV-modulated, macro-expanded, and algebraic-cyclic) + per-phase timings
 * (lowering, dependency graph, Tarjan SCC/cycles, Kahn schedule, resource plan,
 * canonical serialization + SHA-256).
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import {
  analyzeDependenciesAndCycles,
  buildDependencyGraph,
  buildDeterministicSchedule,
  buildResourcePlan,
  compileDspGraph,
  compileVisualGraph,
  lowerDspGraphToIR,
  serializeGraphIR,
} from '../src/dsp/compiler';
import { PRIMITIVE_SPECS } from '../src/dsp/contract/primitives';
import {
  DSP_GRAPH_SCHEMA_VERSION,
  DspEdge,
  DspGraph,
  DspNode,
  DspNodeType,
  MacroDefLike,
} from '../src/dsp/contract/types';
import { PRESETS } from '../src/config/presets';
import { normalizeDspGraph } from '../src/dsp/graph/normalizeGraph';

function makeNode(id: string, type: DspNodeType, overrides: Record<string, number> = {}): DspNode {
  const spec = PRIMITIVE_SPECS[type];
  const parameters: DspNode['parameters'] = {};
  for (const [k, pSpec] of Object.entries(spec.params)) {
    const raw = Object.prototype.hasOwnProperty.call(overrides, k) ? overrides[k] : pSpec.defaultValue;
    if (pSpec.kind === 'scalar') parameters[k] = { kind: 'scalar', value: Number(raw) };
    else if (pSpec.kind === 'expression') parameters[k] = { kind: 'expression', value: String(raw) };
    else if (pSpec.kind === 'number_array') parameters[k] = { kind: 'number_array', value: [] };
    else parameters[k] = { kind: 'matrix', size: pSpec.size, value: pSpec.defaultValue };
  }
  return {
    id,
    type,
    inputs: spec.inputs.map((p) => ({ ...p })),
    outputs: spec.outputs.map((p) => ({ ...p })),
    parameters,
    bypassed: false,
  };
}

function makeEdge(id: string, s: string, sp: string, t: string, tp: string): DspEdge {
  return { id, sourceNodeId: s, sourcePortId: sp, targetNodeId: t, targetPortId: tp, routing: { source: 'both', target: 'both' } };
}

function buildDeepChain(count: number): DspGraph {
  const nodes: DspNode[] = [makeNode('in', 'audioIn')];
  const edges: DspEdge[] = [];
  let prev = 'in';
  for (let i = 0; i < count; i++) {
    const id = `n_${String(i).padStart(4, '0')}`;
    const type: DspNodeType = i % 4 === 0 ? 'delay' : i % 4 === 1 ? 'lpf' : i % 4 === 2 ? 'allpass' : 'hpf';
    nodes.push(makeNode(id, type, type === 'delay' ? { delayMs: 8 } : {}));
    edges.push(makeEdge(`e_${i}`, prev, 'out', id, 'in-1'));
    prev = id;
  }
  nodes.push(makeNode('out', 'audioOut'));
  edges.push(makeEdge('e_out', prev, 'out', 'out', 'in'));
  return { schemaVersion: DSP_GRAPH_SCHEMA_VERSION, nodes, edges };
}

function buildFdn8Graph(): DspGraph {
  const nodes: DspNode[] = [makeNode('in', 'audioIn'), makeNode('fdn', 'fdn8', { decay: 0.82 }), makeNode('mix', 'mixer'), makeNode('out', 'audioOut')];
  const edges: DspEdge[] = [];
  const primes = [19.3, 23.7, 29.1, 31.7, 37.3, 41.9, 43.3, 47.9];
  for (let i = 0; i < 8; i++) {
    const dId = `d${i + 1}`;
    const lpId = `lp${i + 1}`;
    nodes.push(makeNode(dId, 'delay', { delayMs: primes[i] }));
    nodes.push(makeNode(lpId, 'lpf', { cutoff: 4500 }));
    edges.push(makeEdge(`e_in_${dId}`, 'in', 'out', dId, 'in-1'));
    edges.push(makeEdge(`e_${dId}_${lpId}`, dId, 'out', lpId, 'in-1'));
    edges.push(makeEdge(`e_${lpId}_fdn`, lpId, 'out', 'fdn', `in-${i + 1}`));
    edges.push(makeEdge(`e_fdn_${dId}`, 'fdn', `out-${i + 1}`, dId, 'in-1'));
    if (i < 4) edges.push(makeEdge(`e_${dId}_mix`, dId, 'out', 'mix', `in-${i + 1}`));
  }
  edges.push(makeEdge('e_mix_out', 'mix', 'out', 'out', 'in'));
  return { schemaVersion: DSP_GRAPH_SCHEMA_VERSION, nodes, edges };
}

function buildCvModulatedGraph(): DspGraph {
  const nodes: DspNode[] = [makeNode('in', 'audioIn'), makeNode('out', 'audioOut')];
  const edges: DspEdge[] = [];
  let prev = 'in';
  for (let i = 0; i < 12; i++) {
    const dId = `md_${i}`;
    const lfoId = `lfo_${i}`;
    nodes.push(makeNode(dId, 'modDelay', { delayMs: 15 + i * 3, feedback: 0.35 }));
    nodes.push(makeNode(lfoId, 'lfo', { rate: 0.3 + i * 0.1, depth: 2.5 }));
    edges.push(makeEdge(`e_sig_${i}`, prev, 'out', dId, 'in-1'));
    edges.push(makeEdge(`e_mod_${i}`, lfoId, 'out', dId, 'in-2'));
    edges.push(makeEdge(`e_cv_${i}`, lfoId, 'out', dId, 'param-feedback'));
    prev = dId;
  }
  edges.push(makeEdge('e_end', prev, 'out', 'out', 'in'));
  return { schemaVersion: DSP_GRAPH_SCHEMA_VERSION, nodes, edges };
}

function buildCyclicStressGraph(): DspGraph {
  const nodes: DspNode[] = [makeNode('in', 'audioIn'), makeNode('out', 'audioOut')];
  const edges: DspEdge[] = [];
  for (let i = 0; i < 20; i++) {
    nodes.push(makeNode(`f_${i}`, i % 2 === 0 ? 'lpf' : 'mixer'));
  }
  edges.push(makeEdge('e_in', 'in', 'out', 'f_0', 'in-1'));
  for (let i = 0; i < 19; i++) {
    edges.push(makeEdge(`e_fwd_${i}`, `f_${i}`, 'out', `f_${i + 1}`, 'in-1'));
  }
  edges.push(makeEdge('e_back1', 'f_19', 'out', 'f_0', 'in-1'));
  edges.push(makeEdge('e_back2', 'f_10', 'out', 'f_3', 'in-2'));
  edges.push(makeEdge('e_out', 'f_19', 'out', 'out', 'in'));
  return { schemaVersion: DSP_GRAPH_SCHEMA_VERSION, nodes, edges };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function benchmarkGraph(name: string, graph: DspGraph, warmupRuns: number, measuredRuns: number) {
  for (let i = 0; i < warmupRuns; i++) {
    compileDspGraph(graph, { sampleRate: 48000, memoryProfile: 'flexible' });
  }

  const totalSamplesMs: number[] = [];
  let lastIrOps = 0;
  let lastDeps = 0;
  let lastCompiled = false;
  let phaseLoweringMs = 0;
  let phaseDepMs = 0;
  let phaseCyclesMs = 0;
  let phaseScheduleMs = 0;
  let phaseResourcesMs = 0;
  let phaseSerializeMs = 0;

  for (let i = 0; i < measuredRuns; i++) {
    const t0 = performance.now();
    const res = compileDspGraph(graph, { sampleRate: 48000, memoryProfile: 'flexible' });
    const t1 = performance.now();
    totalSamplesMs.push(t1 - t0);
    lastIrOps = res.ir?.operations.length ?? 0;
    lastDeps = res.ir?.dependencies.length ?? 0;
    lastCompiled = res.ok;

    // Measure phase breakdown on final iteration
    if (i === measuredRuns - 1 && res.ir) {
      const p0 = performance.now();
      const lowered = lowerDspGraphToIR(graph, 48000, 'flexible');
      const p1 = performance.now();
      const deps = buildDependencyGraph(
        lowered.operations,
        lowered.signalSlots,
        lowered.stateSlots,
        lowered.bufferSlots,
        lowered.routingDescriptors,
      );
      const p2 = performance.now();
      const cyc = analyzeDependenciesAndCycles(lowered.operations, deps, lowered.nodeTemporalResolutions);
      const p3 = performance.now();
      const sched = cyc.summary.hasAlgebraicCycles
        ? null
        : buildDeterministicSchedule(
            lowered.operations,
            deps,
            lowered.signalSlots,
            lowered.parameterSlots,
            lowered.stateSlots,
            lowered.bufferSlots,
          );
      const p4 = performance.now();
      buildResourcePlan(
        lowered.sortedNodes,
        lowered.operations,
        lowered.signalSlots,
        lowered.parameterSlots,
        lowered.stateSlots,
        lowered.bufferSlots,
        sched,
        48000,
        'flexible',
      );
      const p5 = performance.now();
      serializeGraphIR(res.ir, false);
      const p6 = performance.now();

      phaseLoweringMs = Number((p1 - p0).toFixed(3));
      phaseDepMs = Number((p2 - p1).toFixed(3));
      phaseCyclesMs = Number((p3 - p2).toFixed(3));
      phaseScheduleMs = Number((p4 - p3).toFixed(3));
      phaseResourcesMs = Number((p5 - p4).toFixed(3));
      phaseSerializeMs = Number((p6 - p5).toFixed(3));
    }
  }

  const sorted = [...totalSamplesMs].sort((a, b) => a - b);
  const meanMs = sorted.reduce((s, v) => s + v, 0) / sorted.length;

  return {
    name,
    dspNodeCount: graph.nodes.length,
    dspEdgeCount: graph.edges.length,
    irOperationCount: lastIrOps,
    dependencyCount: lastDeps,
    compiledOk: lastCompiled,
    warmupRuns,
    measuredRuns,
    meanMs: Number(meanMs.toFixed(3)),
    medianMs: Number(percentile(sorted, 50).toFixed(3)),
    p95Ms: Number(percentile(sorted, 95).toFixed(3)),
    minMs: Number(sorted[0].toFixed(3)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(3)),
    phaseBreakdownMs: {
      lowering: phaseLoweringMs,
      dependencyGraph: phaseDepMs,
      tarjanAndCycles: phaseCyclesMs,
      kahnScheduleAndVerify: phaseScheduleMs,
      resourcePlanning: phaseResourcesMs,
      canonicalSerialization: phaseSerializeMs,
    },
  };
}

export function runCompilerBenchmarks() {
  const schroeder = normalizeDspGraph(PRESETS[0].nodes as any, PRESETS[0].edges as any, {}).graph;
  const fdn4Preset = PRESETS.find((p) => p.id === 'fdn-reverb')!;
  const fdn4 = normalizeDspGraph(fdn4Preset.nodes as any, fdn4Preset.edges as any, {}).graph;

  // Macro-expanded graph benchmark
  const macroDef: MacroDefLike = {
    id: 'diffuser_pair',
    name: 'Diffuser Pair',
    nodes: [
      { id: 'ap1', type: 'allpass', data: { type: 'allpass', params: { delayMs: { value: 4.3 }, gain: { value: 0.6 } } } },
      { id: 'd1', type: 'delay', data: { type: 'delay', params: { delayMs: { value: 11.7 } } } },
    ],
    edges: [{ id: 'me1', source: 'ap1', sourceHandle: 'out', target: 'd1', targetHandle: 'in-1' }],
    inPorts: [{ id: 'in', internalNodeId: 'ap1', internalHandle: 'in-1' }],
    outPorts: [{ id: 'out', internalNodeId: 'd1', internalHandle: 'out' }],
  };
  const macroVisNodes: any[] = [{ id: 'in', type: 'audioIn', data: { type: 'audioIn' } }];
  const macroVisEdges: any[] = [];
  let prevM = 'in';
  for (let i = 0; i < 8; i++) {
    const mid = `mac_${i}`;
    macroVisNodes.push({ id: mid, type: 'macro', data: { type: 'macro', macroId: 'diffuser_pair' } });
    macroVisEdges.push({ id: `em_${i}`, source: prevM, sourceHandle: 'out', target: mid, targetHandle: 'in' });
    prevM = mid;
  }
  macroVisNodes.push({ id: 'out', type: 'audioOut', data: { type: 'audioOut' } });
  macroVisEdges.push({ id: 'em_end', source: prevM, sourceHandle: 'out', target: 'out', targetHandle: 'in' });
  const macroExpanded = normalizeDspGraph(macroVisNodes, macroVisEdges, { diffuser_pair: macroDef }).graph;

  // Also sanity-check compileVisualGraph directly
  const macroDirect = compileVisualGraph(macroVisNodes, macroVisEdges, { diffuser_pair: macroDef });

  const cases = [
    benchmarkGraph('small_schroeder_preset', schroeder, 10, 50),
    benchmarkGraph('medium_fdn4_preset', fdn4, 10, 50),
    benchmarkGraph('fdn8_reverb_network', buildFdn8Graph(), 10, 40),
    benchmarkGraph('cv_modulated_12_stages', buildCvModulatedGraph(), 10, 40),
    benchmarkGraph('macro_expanded_8x_diffuser', macroExpanded, 10, 40),
    benchmarkGraph('algebraic_cyclic_20_nodes', buildCyclicStressGraph(), 10, 40),
    benchmarkGraph('large_deep_chain_150_nodes', buildDeepChain(150), 5, 25),
    benchmarkGraph('large_deep_chain_400_nodes', buildDeepChain(400), 3, 15),
  ];

  const report = {
    milestone: 'M2.1',
    reportName: 'm2_1_compiler_benchmarks',
    generatedAt: new Date().toISOString(),
    environment: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      cpuModel: os.cpus()[0]?.model ?? 'unknown',
      cpuCount: os.cpus().length,
    },
    methodology:
      'Headless Node.js timing via performance.now() with explicit JIT warm-up iterations separated from measured runs. Measures compile-only Graph IR construction (lowering, dependency graph, Tarjan SCC, Kahn schedule + verifier, resource planning, SHA-256 signatures). Does NOT measure real-time audio execution.',
    macroVisualCompileCheck: {
      ok: macroDirect.ok,
      expandedNodes: macroDirect.ir?.sourceSummary.expandedDspNodeCount ?? 0,
      macroExpandedNodes: macroDirect.ir?.sourceSummary.macroExpandedNodeCount ?? 0,
    },
    benchmarks: cases,
  };

  const outPath = path.resolve(process.cwd(), 'reports/m2_1_compiler_benchmarks.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const res = runCompilerBenchmarks();
  console.log(`M2.1 compiler benchmarks written (${res.benchmarks.length} topologies):`);
  for (const b of res.benchmarks) {
    console.log(
      `  - ${b.name}: ${b.dspNodeCount} nodes / ${b.irOperationCount} IR ops -> median ${b.medianMs} ms (p95 ${b.p95Ms} ms)`,
    );
  }
}

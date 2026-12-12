import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileDspGraph,
  compileVisualGraph,
  IRDependency,
  IROperation,
} from '../../src/dsp/compiler';
import { PRIMITIVE_SPECS } from '../../src/dsp/contract/primitives';
import { DSP_GRAPH_SCHEMA_VERSION, DspEdge, DspGraph, DspNode, DspNodeType, MacroDefLike } from '../../src/dsp/contract/types';

function makeNode(
  id: string,
  type: DspNodeType,
  paramOverrides: Record<string, number | string | number[][]> = {},
  bypassed = false,
): DspNode {
  const spec = PRIMITIVE_SPECS[type];
  const parameters: DspNode['parameters'] = {};
  for (const [k, pSpec] of Object.entries(spec.params)) {
    const raw = Object.prototype.hasOwnProperty.call(paramOverrides, k) ? paramOverrides[k] : pSpec.defaultValue;
    if (pSpec.kind === 'scalar') parameters[k] = { kind: 'scalar', value: Number(raw) };
    else if (pSpec.kind === 'expression') parameters[k] = { kind: 'expression', value: String(raw) };
    else if (pSpec.kind === 'number_array') parameters[k] = { kind: 'number_array', value: Array.isArray(raw) ? (raw as number[]) : [] };
    else parameters[k] = { kind: 'matrix', size: pSpec.size, value: raw as number[][] };
  }
  return {
    id,
    type,
    inputs: spec.inputs.map((p) => ({ ...p })),
    outputs: spec.outputs.map((p) => ({ ...p })),
    parameters,
    bypassed,
  };
}

function makeEdge(
  id: string,
  sourceNodeId: string,
  sourcePortId: string,
  targetNodeId: string,
  targetPortId: string,
): DspEdge {
  return {
    id,
    sourceNodeId,
    sourcePortId,
    targetNodeId,
    targetPortId,
    routing: { source: 'both', target: 'both' },
  };
}

function makeGraph(nodes: DspNode[], edges: DspEdge[]): DspGraph {
  return { schemaVersion: DSP_GRAPH_SCHEMA_VERSION, nodes, edges };
}

/**
 * Completely independent 3-color DFS cycle oracle over within-sample IR dependencies.
 * Used to cross-validate Tarjan SCC & Kahn's scheduler on synthetic & generative graphs.
 */
function independentDfsHasCycle(operations: IROperation[], dependencies: IRDependency[]): boolean {
  const adj = new Map<string, string[]>();
  for (const op of operations) adj.set(op.id, []);
  for (const d of dependencies) {
    if (!d.enforcesWithinSampleOrder) continue;
    adj.get(d.fromOpId)?.push(d.toOpId);
  }
  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  for (const op of operations) color.set(op.id, 0);

  const dfs = (u: string): boolean => {
    color.set(u, 1);
    for (const v of adj.get(u) ?? []) {
      const c = color.get(v) ?? 0;
      if (c === 1) return true;
      if (c === 0 && dfs(v)) return true;
    }
    color.set(u, 2);
    return false;
  };

  for (const op of operations) {
    if (color.get(op.id) === 0 && dfs(op.id)) return true;
  }
  return false;
}

test('Group D: Direct self-loop and 2-node algebraic filter/mixer cycles are rejected with ALGEBRAIC_CYCLE + LEGACY_ONLY_GRAPH', () => {
  const selfLoop = makeGraph(
    [makeNode('in', 'audioIn'), makeNode('lp', 'lpf', { cutoff: 2000 }), makeNode('out', 'audioOut')],
    [
      makeEdge('e1', 'in', 'out', 'lp', 'in-1'),
      makeEdge('e_self', 'lp', 'out', 'lp', 'in-1'),
      makeEdge('e2', 'lp', 'out', 'out', 'in'),
    ],
  );
  const r1 = compileDspGraph(selfLoop);
  assert.equal(r1.ok, false);
  assert.equal(r1.legacyOnly, true);
  assert.equal(r1.ir?.schedule, null);
  assert.ok(r1.diagnostics.some((d) => d.code === 'ALGEBRAIC_CYCLE'));
  assert.ok(r1.diagnostics.some((d) => d.code === 'LEGACY_ONLY_GRAPH'));
  assert.equal(independentDfsHasCycle(r1.ir!.operations, r1.ir!.dependencies), true);

  const twoNode = makeGraph(
    [makeNode('m1', 'mixer'), makeNode('lp1', 'lpf')],
    [makeEdge('e1', 'm1', 'out', 'lp1', 'in-1'), makeEdge('e2', 'lp1', 'out', 'm1', 'in-1')],
  );
  const r2 = compileDspGraph(twoNode);
  assert.equal(r2.ok, false);
  assert.equal(r2.ir?.dependencyAnalysis.algebraicCycles.length, 1);
  assert.deepEqual(r2.ir?.dependencyAnalysis.algebraicCycles[0].nodeIds, ['lp1', 'm1']);
});

test('Group D: Allpass g!=0 external loop is algebraic, while g===0 is causally valid', () => {
  const makeApLoop = (gain: number) =>
    makeGraph(
      [makeNode('in', 'audioIn'), makeNode('mix', 'mixer'), makeNode('ap', 'allpass', { delayMs: 5, gain }), makeNode('out', 'audioOut')],
      [
        makeEdge('e1', 'in', 'out', 'mix', 'in-1'),
        makeEdge('e2', 'mix', 'out', 'ap', 'in-1'),
        makeEdge('e3', 'ap', 'out', 'mix', 'in-2'),
        makeEdge('e4', 'mix', 'out', 'out', 'in'),
      ],
    );

  const nonZero = compileDspGraph(makeApLoop(0.7));
  assert.equal(nonZero.ok, false);
  assert.equal(nonZero.ir?.dependencyAnalysis.hasAlgebraicCycles, true);

  const zeroGain = compileDspGraph(makeApLoop(0));
  assert.equal(zeroGain.ok, true);
  assert.equal(zeroGain.ir?.dependencyAnalysis.hasAlgebraicCycles, false);
  assert.ok(zeroGain.ir?.schedule?.verification.valid);
});

test('Group D: PitchShift & Chorus dry mix < 1.0 causes algebraic cycle in external loop, mix === 1.0 breaks it', () => {
  for (const type of ['pitchShift', 'chorus'] as const) {
    const dryLoop = makeGraph(
      [makeNode('mix', 'mixer'), makeNode('fx', type, { mix: 0.5 })],
      [makeEdge('e1', 'mix', 'out', 'fx', 'in'), makeEdge('e2', 'fx', 'out', 'mix', 'in-1')],
    );
    const wetLoop = makeGraph(
      [makeNode('mix', 'mixer'), makeNode('fx', type, { mix: 1.0 })],
      [makeEdge('e1', 'mix', 'out', 'fx', 'in'), makeEdge('e2', 'fx', 'out', 'mix', 'in-1')],
    );
    assert.equal(compileDspGraph(dryLoop).ok, false, `${type} mix=0.5 loop must fail`);
    assert.equal(compileDspGraph(wetLoop).ok, true, `${type} mix=1.0 loop must pass`);
  }
});

test('Group D: CV-induced algebraic cycles (delay.out -> delay.in-2 & delay.out -> delay.param-delayMs) are caught', () => {
  const modLoop = makeGraph(
    [makeNode('in', 'audioIn'), makeNode('d', 'delay', { delayMs: 30 })],
    [makeEdge('e1', 'in', 'out', 'd', 'in-1'), makeEdge('e_mod', 'd', 'out', 'd', 'in-2')],
  );
  const rMod = compileDspGraph(modLoop);
  assert.equal(rMod.ok, false);
  assert.equal(rMod.ir?.dependencyAnalysis.algebraicCycles.length, 1);

  const cvLoop = makeGraph(
    [makeNode('in', 'audioIn'), makeNode('d', 'delay', { delayMs: 30 })],
    [makeEdge('e1', 'in', 'out', 'd', 'in-1'), makeEdge('e_cv', 'd', 'out', 'd', 'param-delayMs')],
  );
  const rCv = compileDspGraph(cvLoop);
  assert.equal(rCv.ok, false);
  assert.equal(rCv.ir?.dependencyAnalysis.algebraicCycles[0].involvesCvDependency, true);
});

test('Group D: Bypassing a delay inside a feedback loop emits BYPASS_INVALIDATES_CAUSALITY', () => {
  const g = makeGraph(
    [makeNode('mix', 'mixer'), makeNode('d', 'delay', { delayMs: 25 }, true)],
    [makeEdge('e1', 'mix', 'out', 'd', 'in-1'), makeEdge('e2', 'd', 'out', 'mix', 'in-1')],
  );
  const res = compileDspGraph(g);
  assert.equal(res.ok, false);
  assert.ok(res.diagnostics.some((d) => d.code === 'BYPASS_INVALIDATES_CAUSALITY'));
  assert.equal(res.ir?.dependencyAnalysis.algebraicCycles[0].involvesBypassedNode, true);
});

test('Group D: Mixed SCC (valid delayed loop + instantaneous subcycle) still catches algebraic subcycle', () => {
  const g = makeGraph(
    [makeNode('d', 'delay', { delayMs: 20 }), makeNode('m1', 'mixer'), makeNode('m2', 'mixer')],
    [
      makeEdge('e1', 'd', 'out', 'm1', 'in-1'),
      makeEdge('e2', 'm1', 'out', 'm2', 'in-1'),
      makeEdge('e3', 'm2', 'out', 'd', 'in-1'),
      makeEdge('e_bad', 'm2', 'out', 'm1', 'in-2'), // instantaneous subcycle m1 <-> m2
    ],
  );
  const res = compileDspGraph(g);
  assert.equal(res.ok, false);
  assert.equal(res.ir?.dependencyAnalysis.algebraicCycles.length, 1);
  assert.deepEqual(res.ir?.dependencyAnalysis.algebraicCycles[0].nodeIds, ['m1', 'm2']);
});

test('Group D: Port-exact FDN4 sparsity & Mixer muted channel avoid false algebraic cycles', () => {
  // Diagonal FDN4: out-2 -> in-1 has NO path from in-1 to out-2!
  const diag = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];
  const sparseFdn = makeGraph(
    [makeNode('f', 'fdn4', { matrix: diag, decay: 0.8 })],
    [makeEdge('e_cross', 'f', 'out-2', 'f', 'in-1')],
  );
  const rSparse = compileDspGraph(sparseFdn);
  assert.equal(rSparse.ok, true, 'Diagonal FDN4 out-2 -> in-1 must NOT produce a false cycle');

  // Same wire on full Hadamard FDN4 IS an algebraic cycle
  const fullFdn = makeGraph(
    [makeNode('f', 'fdn4', { decay: 0.8 })],
    [makeEdge('e_cross', 'f', 'out-2', 'f', 'in-1')],
  );
  assert.equal(compileDspGraph(fullFdn).ok, false, 'Full Hadamard FDN4 out-2 -> in-1 IS an algebraic cycle');

  // Mixer with gain2 === 0 disconnects feedback on in-2
  const mutedMix = makeGraph(
    [makeNode('m', 'mixer', { gain1: 1, gain2: 0, gain3: 0, gain4: 0 })],
    [makeEdge('e_muted', 'm', 'out', 'm', 'in-2')],
  );
  assert.equal(compileDspGraph(mutedMix).ok, true, 'Muted mixer channel must not create false algebraic cycle');

  // Math node referencing only `a` does not create feedthrough on `in-2`
  const mathNoCycle = makeGraph(
    [makeNode('math1', 'math', { expression: 'a * 2' })],
    [makeEdge('e_unused', 'math1', 'out', 'math1', 'in-2')],
  );
  assert.equal(compileDspGraph(mathNoCycle).ok, true);
});

test('Group G: Macro-expanded algebraic cycle preserves macroOrigin traceability', () => {
  const macros: Record<string, MacroDefLike> = {
    m_filter: {
      id: 'm_filter',
      name: 'FilterMacro',
      nodes: [{ id: 'f_in', type: 'lpf', data: { type: 'lpf', params: { cutoff: { value: 3000 } } } }],
      edges: [],
      inPorts: [{ id: 'in', internalNodeId: 'f_in', internalHandle: 'in-1' }],
      outPorts: [{ id: 'out', internalNodeId: 'f_in', internalHandle: 'out' }],
    },
  };
  const res = compileVisualGraph(
    [
      { id: 'in', type: 'audioIn', data: { type: 'audioIn' } },
      { id: 'mac1', type: 'macro', data: { type: 'macro', macroId: 'm_filter' } },
      { id: 'out', type: 'audioOut', data: { type: 'audioOut' } },
    ],
    [
      { id: 'e1', source: 'in', sourceHandle: 'out', target: 'mac1', targetHandle: 'in' },
      { id: 'e_loop', source: 'mac1', sourceHandle: 'out', target: 'mac1', targetHandle: 'in' },
      { id: 'e2', source: 'mac1', sourceHandle: 'out', target: 'out', targetHandle: 'in' },
    ],
    macros,
  );
  assert.equal(res.ok, false);
  assert.equal(res.ir?.dependencyAnalysis.algebraicCycles[0].involvesMacroExpandedNode, true);
  const op = res.ir!.operations.find((o) => o.nodeId === 'mac1__f_in');
  assert.equal(op?.traceability.macroOrigin?.macroId, 'm_filter');
  assert.equal(op?.traceability.visualNodeId, 'mac1');
});

test('Seeded generative random graph suite (50 graphs): 100% agreement between Tarjan SCC, independent DFS oracle, and Kahn verifier', () => {
  let seed = 0x5f3759df;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const pool: DspNodeType[] = ['delay', 'comb', 'allpass', 'lpf', 'hpf', 'mixer', 'clamp', 'stereoWidth'];

  let cyclicCount = 0;
  let acyclicCount = 0;

  for (let gIdx = 0; gIdx < 50; gIdx++) {
    const nodeCount = 4 + Math.floor(rand() * 8);
    const nodes: DspNode[] = [makeNode('in', 'audioIn')];
    for (let i = 0; i < nodeCount; i++) {
      const t = pool[Math.floor(rand() * pool.length)];
      const params: Record<string, number> = {};
      if (t === 'allpass') params.gain = rand() < 0.5 ? 0 : 0.6;
      if (t === 'delay' || t === 'comb') params.delayMs = 5 + Math.floor(rand() * 40);
      nodes.push(makeNode(`n${i}`, t, params, rand() < 0.15));
    }
    nodes.push(makeNode('out', 'audioOut'));

    const edges: DspEdge[] = [];
    const edgeCount = nodeCount + Math.floor(rand() * nodeCount);
    for (let eIdx = 0; eIdx < edgeCount; eIdx++) {
      const src = nodes[Math.floor(rand() * (nodes.length - 1))];
      const dst = nodes[1 + Math.floor(rand() * (nodes.length - 1))];
      const srcPort = src.outputs[0]?.id;
      const dstAudioInputs = dst.inputs.filter((p) => p.kind !== 'param');
      const dstPort = dstAudioInputs[Math.floor(rand() * dstAudioInputs.length)]?.id;
      if (!srcPort || !dstPort) continue;
      edges.push(makeEdge(`e_${gIdx}_${eIdx}`, src.id, srcPort, dst.id, dstPort));
    }

    const res = compileDspGraph(makeGraph(nodes, edges), { sampleRate: 48000 });
    assert.ok(res.ir, `Generated graph ${gIdx} must lower cleanly`);
    const oracleHasCycle = independentDfsHasCycle(res.ir.operations, res.ir.dependencies);
    assert.equal(
      res.ir.dependencyAnalysis.hasAlgebraicCycles,
      oracleHasCycle,
      `Tarjan vs DFS oracle mismatch on random graph ${gIdx}`,
    );

    if (oracleHasCycle) {
      cyclicCount++;
      assert.equal(res.ir.schedule, null);
      assert.equal(res.ok, false);
    } else {
      acyclicCount++;
      assert.ok(res.ir.schedule);
      assert.equal(res.ir.schedule.verification.valid, true);
    }
  }

  assert.ok(cyclicCount > 0 && acyclicCount > 0, `Expected both cyclic (${cyclicCount}) and acyclic (${acyclicCount}) random graphs`);
});

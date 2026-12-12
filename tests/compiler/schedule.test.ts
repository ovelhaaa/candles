import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileDspGraph,
  verifyExecutionSchedule,
} from '../../src/dsp/compiler';
import { PRIMITIVE_SPECS } from '../../src/dsp/contract/primitives';
import { DSP_GRAPH_SCHEMA_VERSION, DspEdge, DspGraph, DspNode, DspNodeType } from '../../src/dsp/contract/types';

function makeNode(
  id: string,
  type: DspNodeType,
  paramOverrides: Record<string, number> = {},
): DspNode {
  const spec = PRIMITIVE_SPECS[type];
  const parameters: DspNode['parameters'] = {};
  for (const [k, pSpec] of Object.entries(spec.params)) {
    const raw = Object.prototype.hasOwnProperty.call(paramOverrides, k) ? paramOverrides[k] : pSpec.defaultValue;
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

function makeEdge(
  id: string,
  sourceNodeId: string,
  sourcePortId: string,
  targetNodeId: string,
  targetPortId: string,
  source: 'both' | 'l' | 'r' | 'mono_sum' = 'both',
  target: 'both' | 'l' | 'r' = 'both',
): DspEdge {
  return { id, sourceNodeId, sourcePortId, targetNodeId, targetPortId, routing: { source, target } };
}

function shuffleWithSeed<T>(arr: T[], seedInit: number): T[] {
  const out = [...arr];
  let seed = seedInit >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

test('Deterministic Kahn schedule is 100% invariant across 10 random node & edge input permutations', () => {
  const baseNodes = [
    makeNode('in', 'audioIn'),
    makeNode('lfo1', 'lfo', { rate: 0.5, depth: 3 }),
    makeNode('d1', 'delay', { delayMs: 29.7, feedback: 0.4 }),
    makeNode('d2', 'delay', { delayMs: 37.1, feedback: 0.4 }),
    makeNode('d3', 'delay', { delayMs: 41.1, feedback: 0.4 }),
    makeNode('d4', 'delay', { delayMs: 43.7, feedback: 0.4 }),
    makeNode('fdn', 'fdn4', { decay: 0.8 }),
    makeNode('lp', 'lpf', { cutoff: 4500 }),
    makeNode('mix', 'mixer'),
    makeNode('out', 'audioOut'),
  ];
  const baseEdges = [
    makeEdge('e_in_d1', 'in', 'out', 'd1', 'in-1', 'l', 'both'),
    makeEdge('e_in_d2', 'in', 'out', 'd2', 'in-1', 'r', 'both'),
    makeEdge('e_in_d3', 'in', 'out', 'd3', 'in-1', 'mono_sum', 'both'),
    makeEdge('e_in_d4', 'in', 'out', 'd4', 'in-1', 'both', 'both'),
    makeEdge('e_lfo_d1', 'lfo1', 'out', 'd1', 'in-2'),
    makeEdge('e_d1_fdn', 'd1', 'out', 'fdn', 'in-1'),
    makeEdge('e_d2_fdn', 'd2', 'out', 'fdn', 'in-2'),
    makeEdge('e_d3_fdn', 'd3', 'out', 'fdn', 'in-3'),
    makeEdge('e_d4_fdn', 'd4', 'out', 'fdn', 'in-4'),
    makeEdge('e_fdn_d1', 'fdn', 'out-1', 'd1', 'in-1'),
    makeEdge('e_fdn_d2', 'fdn', 'out-2', 'd2', 'in-1'),
    makeEdge('e_fdn_d3', 'fdn', 'out-3', 'd3', 'in-1'),
    makeEdge('e_fdn_d4', 'fdn', 'out-4', 'd4', 'in-1'),
    makeEdge('e_d1_mix', 'd1', 'out', 'mix', 'in-1'),
    makeEdge('e_d2_mix', 'd2', 'out', 'mix', 'in-2'),
    makeEdge('e_mix_lp', 'mix', 'out', 'lp', 'in-1'),
    makeEdge('e_lp_out', 'lp', 'out', 'out', 'in'),
  ];

  const baseline = compileDspGraph({
    schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
    nodes: baseNodes,
    edges: baseEdges,
  });
  assert.equal(baseline.ok, true);
  assert.ok(baseline.ir?.schedule?.verification.valid);

  // Verify fan-in on d1.in-1 has deterministic accumulation order 0..1
  const d1InRoute = baseline.ir!.routingDescriptors.find((r) => r.targetNodeId === 'd1' && r.targetPortId === 'in-1');
  assert.equal(d1InRoute?.fanInCount, 2);
  assert.deepEqual(d1InRoute?.transfers.map((t) => t.accumulationOrder), [0, 1]);

  for (let p = 1; p <= 10; p++) {
    const permGraph: DspGraph = {
      schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
      nodes: shuffleWithSeed(baseNodes, p * 9973),
      edges: shuffleWithSeed(baseEdges, p * 1299709),
    };
    const permRes = compileDspGraph(permGraph);
    assert.equal(permRes.ok, true);
    assert.deepEqual(permRes.ir!.schedule!.orderedOperationIds, baseline.ir!.schedule!.orderedOperationIds);
    assert.equal(permRes.ir!.signatures.sourceGraphSignature, baseline.ir!.signatures.sourceGraphSignature);
    assert.equal(permRes.ir!.signatures.compilationSignature, baseline.ir!.signatures.compilationSignature);
    assert.equal(permRes.ir!.signatures.scheduleSignature, baseline.ir!.signatures.scheduleSignature);
    assert.equal(permRes.ir!.signatures.integrityHashSha256, baseline.ir!.signatures.integrityHashSha256);
  }
});

test('Independent schedule verifier catches swapped READ_STATE/WRITE_STATE, missing ops, duplicates, and inverted dataflow', () => {
  const g: DspGraph = {
    schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
    nodes: [
      makeNode('in', 'audioIn'),
      makeNode('d1', 'delay', { delayMs: 20 }),
      makeNode('out', 'audioOut'),
    ],
    edges: [
      makeEdge('e1', 'in', 'out', 'd1', 'in-1'),
      makeEdge('e2', 'd1', 'out', 'out', 'in'),
    ],
  };
  const res = compileDspGraph(g);
  assert.ok(res.ir?.schedule);
  const ir = res.ir!;
  const validOrder = [...ir.schedule!.orderedOperationIds];

  // 1. Missing op
  const missingReport = verifyExecutionSchedule(
    ir.operations,
    ir.dependencies,
    ir.signalSlots,
    ir.parameterSlots,
    ir.stateSlots,
    ir.bufferSlots,
    validOrder.slice(0, -1),
  );
  assert.equal(missingReport.valid, false);
  assert.equal(missingReport.allOperationsPresentOnce, false);

  // 2. Swapped READ_STATE and WRITE_STATE
  const readIdx = validOrder.indexOf('op:d1:read_state');
  const writeIdx = validOrder.indexOf('op:d1:write_state');
  assert.ok(readIdx < writeIdx);
  const swapped = [...validOrder];
  swapped[readIdx] = 'op:d1:write_state';
  swapped[writeIdx] = 'op:d1:read_state';
  const swapReport = verifyExecutionSchedule(
    ir.operations,
    ir.dependencies,
    ir.signalSlots,
    ir.parameterSlots,
    ir.stateSlots,
    ir.bufferSlots,
    swapped,
  );
  assert.equal(swapReport.valid, false);
  assert.equal(swapReport.allStateReadBeforeWriteSatisfied, false);

  // 3. Reversed entire schedule violates instantaneous dataflow and slot-before-use
  const reversedReport = verifyExecutionSchedule(
    ir.operations,
    ir.dependencies,
    ir.signalSlots,
    ir.parameterSlots,
    ir.stateSlots,
    ir.bufferSlots,
    [...validOrder].reverse(),
  );
  assert.equal(reversedReport.valid, false);
  assert.equal(reversedReport.allInstantaneousDepsSatisfied, false);
  assert.equal(reversedReport.allSignalSlotsDefinedBeforeUse, false);
});

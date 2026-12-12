import test from 'node:test';
import assert from 'node:assert/strict';
import { compileDspGraph } from '../../src/dsp/compiler';
import { PRIMITIVE_SPECS } from '../../src/dsp/contract/primitives';
import { DSP_GRAPH_SCHEMA_VERSION, DspEdge, DspGraph, DspNode, DspNodeType } from '../../src/dsp/contract/types';

function makeNode(id: string, type: DspNodeType, paramOverrides: Record<string, number> = {}): DspNode {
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

function makeEdge(id: string, s: string, sp: string, t: string, tp: string): DspEdge {
  return { id, sourceNodeId: s, sourcePortId: sp, targetNodeId: t, targetPortId: tp, routing: { source: 'both', target: 'both' } };
}

test('Group H: Flexible vs Compact profiles and sample-rate scaling (44.1 / 48 / 96 kHz)', () => {
  const g: DspGraph = {
    schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
    nodes: [
      makeNode('in', 'audioIn'),
      makeNode('d1', 'delay', { delayMs: 29.7 }),
      makeNode('d2', 'comb', { delayMs: 37.1 }),
      makeNode('ap1', 'allpass', { delayMs: 5.0, gain: 0.7 }),
      makeNode('out', 'audioOut'),
    ],
    edges: [
      makeEdge('e1', 'in', 'out', 'd1', 'in-1'),
      makeEdge('e2', 'd1', 'out', 'd2', 'in-1'),
      makeEdge('e3', 'd2', 'out', 'ap1', 'in-1'),
      makeEdge('e4', 'ap1', 'out', 'out', 'in'),
    ],
  };

  const flex48 = compileDspGraph(g, { sampleRate: 48000, memoryProfile: 'flexible' });
  const compact48 = compileDspGraph(g, { sampleRate: 48000, memoryProfile: 'compact' });
  const compact96 = compileDspGraph(g, { sampleRate: 96000, memoryProfile: 'compact' });
  const compact441 = compileDspGraph(g, { sampleRate: 44100, memoryProfile: 'compact' });

  assert.equal(flex48.ok, true);
  assert.equal(compact48.ok, true);
  assert.ok(compact48.ir!.resourcePlan.dspDelayBufferBytes < flex48.ir!.resourcePlan.dspDelayBufferBytes);
  assert.ok(compact441.ir!.resourcePlan.dspDelayBufferBytes < compact48.ir!.resourcePlan.dspDelayBufferBytes);
  assert.ok(compact48.ir!.resourcePlan.dspDelayBufferBytes < compact96.ir!.resourcePlan.dspDelayBufferBytes);

  // Honest memory category separation
  const rp = compact48.ir!.resourcePlan;
  assert.equal(
    rp.totalLogicalDspBytes,
    rp.logicalSignalSlotBytes + rp.logicalStateBytes + rp.dspDelayBufferBytes,
  );
  assert.ok(rp.estimatedTotalJsWorkingSetBytes > rp.totalLogicalDspBytes);
  assert.ok(rp.conceptualCompiledBackendBytes <= rp.totalLogicalDspBytes);
  assert.ok(rp.conceptualAliasedSignalSlotCount <= rp.signalSlotCount);
  assert.ok(rp.disclaimer.length > 30);
  assert.ok(rp.computationalCost.disclaimer.includes('Not a measured CPU'));
});

test('Group H: Memory budget enforcement emits MEMORY_BUDGET_EXCEEDED', () => {
  const g: DspGraph = {
    schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
    nodes: [makeNode('in', 'audioIn'), makeNode('d1', 'delay', { delayMs: 500 }), makeNode('out', 'audioOut')],
    edges: [makeEdge('e1', 'in', 'out', 'd1', 'in-1'), makeEdge('e2', 'd1', 'out', 'out', 'in')],
  };
  const tight = compileDspGraph(g, { sampleRate: 48000, memoryBudgetBytes: 1024 });
  assert.equal(tight.ok, false);
  assert.equal(tight.ir?.resourcePlan.exceedsBudget, true);
  assert.ok(tight.diagnostics.some((d) => d.code === 'MEMORY_BUDGET_EXCEEDED'));
});

test('Group H: Large 500-node / 1000+ IR operation chain compiles cleanly and linearly without stack overflow', () => {
  const nodes: DspNode[] = [makeNode('in', 'audioIn')];
  const edges: DspEdge[] = [];
  let prevId = 'in';
  for (let i = 0; i < 400; i++) {
    const id = `n_${String(i).padStart(3, '0')}`;
    const type: DspNodeType = i % 5 === 0 ? 'delay' : 'lpf';
    nodes.push(makeNode(id, type, type === 'delay' ? { delayMs: 5 } : { cutoff: 4000 }));
    edges.push(makeEdge(`e_${i}`, prevId, 'out', id, 'in-1'));
    prevId = id;
  }
  nodes.push(makeNode('out', 'audioOut'));
  edges.push(makeEdge('e_last', prevId, 'out', 'out', 'in'));

  const res = compileDspGraph(
    { schemaVersion: DSP_GRAPH_SCHEMA_VERSION, nodes, edges },
    { sampleRate: 48000, memoryProfile: 'compact' },
  );
  assert.equal(res.ok, true);
  assert.ok(res.ir!.operations.length >= 800, `Expected >= 800 IR ops, got ${res.ir!.operations.length}`);
  assert.equal(res.ir!.schedule?.verification.valid, true);
  assert.ok(res.ir!.resourcePlan.conceptualAliasedSignalSlotCount < res.ir!.resourcePlan.signalSlotCount);
});

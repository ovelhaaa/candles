/**
 * M2.3.0-B — Memory Preflight & Resource Budget Enforcement Tests
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualGraph, GraphIR } from '../../src/dsp/compiler';
import {
  CandlesCausalExecutor,
  estimatePlanMemoryPreflight,
} from '../../src/dsp/executor';
import { NODE_TYPES } from '../../src/config/nodeTypes';

function makeNode(id: string, type: string, paramOverrides: Record<string, any> = {}) {
  const def = (NODE_TYPES as any)[type];
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(paramOverrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return { id, type, position: { x: 0, y: 0 }, data: { ...def, params } };
}

function makeDelayChain(delayCount: number, delayMs: number) {
  const nodes: any[] = [makeNode('in', 'audioIn'), makeNode('out', 'audioOut', { limiter: 0 })];
  const edges: any[] = [];
  let prev = 'in';
  for (let i = 0; i < delayCount; i++) {
    const id = `d${i}`;
    nodes.push(makeNode(id, 'delay', { delayMs, feedback: 0 }));
    edges.push({ id: `e${i}`, source: prev, target: id, sourceHandle: 'out', targetHandle: 'in-1', data: { sourceChannel: 'both', targetChannel: 'both' } });
    prev = id;
  }
  edges.push({ id: 'e_out', source: prev, target: 'out', sourceHandle: 'out', targetHandle: 'in-1', data: { sourceChannel: 'both', targetChannel: 'both' } });
  return { nodes, edges };
}

test('M2.3.0-B: preflight rejects candidate exceeding memoryBudgetBytes BEFORE allocating typed arrays', () => {
  const g = makeDelayChain(4, 2000);
  const compiled = compileVisualGraph(g.nodes, g.edges, {}, { sampleRate: 48000 });
  assert.ok(compiled.ok && compiled.ir);

  const est = estimatePlanMemoryPreflight(compiled.ir, { memoryBudgetBytes: 64 * 1024 });
  assert.equal(est.ok, false);
  assert.ok(est.candidateTotalBytes > 64 * 1024);
  assert.ok(est.violations.some((v) => v.includes('exceeds configured budget')));

  const exec = new CandlesCausalExecutor();
  const prep = exec.prepare(compiled.ir, { memoryBudgetBytes: 64 * 1024 });
  assert.equal(prep.ok, false);
  assert.equal(prep.planSummary, null);
  assert.ok(prep.diagnostics.some((d) => d.code.includes('MEMORY')));
  assert.equal(exec.getMemoryStats().totalTypedArrayBytes, 0);
  exec.dispose();
});

test('M2.3.0-B: preflight ignores spoofed tiny ir.resourcePlan metadata and catches malicious huge capacities', () => {
  const g = makeDelayChain(2, 100);
  const compiled = compileVisualGraph(g.nodes, g.edges, {}, { sampleRate: 48000 });
  assert.ok(compiled.ok && compiled.ir);

  const spoofed: GraphIR = JSON.parse(JSON.stringify(compiled.ir));
  spoofed.resourcePlan.totalLogicalDspBytes = 16;
  spoofed.resourcePlan.dspDelayBufferBytes = 16;
  spoofed.bufferSlots[0].capacitySamples = 500_000_000;

  const est = estimatePlanMemoryPreflight(spoofed, { memoryBudgetBytes: 64 * 1024 * 1024 });
  assert.equal(est.ok, false);
  assert.ok(est.violations.length >= 1, 'Expected preflight violations for spoofed capacity');

  const exec = new CandlesCausalExecutor();
  const prep = exec.prepare(spoofed, { memoryBudgetBytes: 64 * 1024 * 1024 });
  assert.equal(prep.ok, false);
  assert.equal(exec.getMemoryStats().totalTypedArrayBytes, 0);
  exec.dispose();
});

test('M2.3.0-B: preflight rejects negative and non-finite buffer capacities', () => {
  const g = makeDelayChain(1, 50);
  const compiled = compileVisualGraph(g.nodes, g.edges, {}, { sampleRate: 48000 });
  assert.ok(compiled.ok && compiled.ir);

  const badNeg: GraphIR = JSON.parse(JSON.stringify(compiled.ir));
  badNeg.bufferSlots[0].capacitySamples = -1024;
  const estNeg = estimatePlanMemoryPreflight(badNeg);
  assert.equal(estNeg.ok, false);
  assert.ok(estNeg.violations.some((v) => v.includes('invalid capacitySamples')));

  const badNaN: GraphIR = JSON.parse(JSON.stringify(compiled.ir));
  badNaN.bufferSlots[0].capacitySamples = Number.NaN;
  const estNaN = estimatePlanMemoryPreflight(badNaN);
  assert.equal(estNaN.ok, false);
});

test('M2.3.0-B: aggregate limits (maxNodes, maxBuffers, maxAggregateBufferSamples) enforced before allocation', () => {
  const g = makeDelayChain(5, 100);
  const compiled = compileVisualGraph(g.nodes, g.edges, {}, { sampleRate: 48000 });
  assert.ok(compiled.ok && compiled.ir);

  const nodeEst = estimatePlanMemoryPreflight(compiled.ir, { memoryLimits: { maxNodes: 4 } });
  assert.equal(nodeEst.ok, false);
  assert.ok(nodeEst.violations.some((v) => v.includes('maxNodes')));

  const bufEst = estimatePlanMemoryPreflight(compiled.ir, { memoryLimits: { maxBuffers: 3 } });
  assert.equal(bufEst.ok, false);
  assert.ok(bufEst.violations.some((v) => v.includes('maxBuffers')));

  const aggEst = estimatePlanMemoryPreflight(compiled.ir, {
    memoryLimits: { maxAggregateBufferSamples: 1000 },
  });
  assert.equal(aggEst.ok, false);
  assert.ok(aggEst.violations.some((v) => v.includes('maxAggregateBufferSamples')));
});

test('M2.3.0-B: transition peak budget accounts for activePlanBytes + candidateTotalBytes + crossfade overhead', () => {
  const g = makeDelayChain(2, 1000);
  const compiled = compileVisualGraph(g.nodes, g.edges, {}, { sampleRate: 48000 });
  assert.ok(compiled.ok && compiled.ir);

  const solo = estimatePlanMemoryPreflight(compiled.ir);
  assert.equal(solo.ok, true);
  assert.ok(solo.candidateTotalBytes > 0);

  const tightBudget = Math.floor(solo.candidateTotalBytes * 1.4);
  const transitionEst = estimatePlanMemoryPreflight(compiled.ir, {
    memoryBudgetBytes: tightBudget,
    activePlanBytes: solo.candidateTotalBytes,
    transitionMode: 'crossfade',
  });
  assert.equal(transitionEst.ok, false);
  assert.ok(transitionEst.transitionOverheadBytes > 0);
  assert.ok(transitionEst.peakTotalBytes > tightBudget);
});

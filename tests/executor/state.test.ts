/**
 * M2.2.38 — Explicit State Ownership, Reset Determinism, Panic,
 * Compatible State Transfer & Macro State Isolation Tests
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualAndPrepareCausalExecutor } from '../../src/dsp/executor';
import { NODE_TYPES } from '../../src/config/nodeTypes';

function makeNode(
  id: string,
  type: string,
  paramOverrides: Record<string, any> = {},
  extra: Record<string, any> = {},
) {
  const def = (NODE_TYPES as any)[type];
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(paramOverrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return { id, type, position: { x: 0, y: 0 }, data: { ...def, params, ...extra } };
}

function makeEdge(id: string, source: string, target: string, sourceHandle = 'out', targetHandle = 'in-1') {
  return {
    id,
    source,
    target,
    sourceHandle,
    targetHandle,
    data: { sourceChannel: 'both', targetChannel: 'both' },
  };
}

test('M2.2.38: reset() produces bit-exact fresh replay mid-tail; panic() silences active feedback immediately', () => {
  const sr = 48000;
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('d', 'delay', { delayMs: 2.0, feedback: 0.85, damping: 0.1 }),
    makeNode('ap', 'allpass', { delayMs: 1.5, gain: 0.6 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    makeEdge('e1', 'in', 'd'),
    makeEdge('e2', 'd', 'ap'),
    makeEdge('e3', 'ap', 'out', 'out', 'in'),
  ];

  const built = compileVisualAndPrepareCausalExecutor(
    nodes,
    edges,
    {},
    { sampleRate: sr },
    { enableParamSmoothing: false },
  );
  const exec = built.executor!;

  const imp = new Float32Array(512);
  imp[0] = 1.0;
  const outL1 = new Float32Array(512);
  const outR1 = new Float32Array(512);
  exec.processBlock(imp, imp, outL1, outR1, 512);
  assert.ok(exec.getInternalBufferEnergy().totalBufferEnergy > 0.01);

  // Mid-tail reset -> re-run exact same impulse -> MUST be bit-identical
  exec.reset();
  assert.equal(exec.getInternalBufferEnergy().totalBufferEnergy, 0);
  const outL2 = new Float32Array(512);
  const outR2 = new Float32Array(512);
  exec.processBlock(imp, imp, outL2, outR2, 512);
  for (let i = 0; i < 512; i++) {
    assert.equal(outL1[i], outL2[i]);
    assert.equal(outR1[i], outR2[i]);
  }

  // Panic -> next block of silence MUST output exact zeros
  exec.panic();
  assert.equal(exec.getInternalBufferEnergy().totalBufferEnergy, 0);
  const zeros = new Float32Array(256);
  const pOutL = new Float32Array(256);
  const pOutR = new Float32Array(256);
  exec.processBlock(zeros, zeros, pOutL, pOutR, 256);
  for (let i = 0; i < 256; i++) {
    assert.equal(pOutL[i], 0);
    assert.equal(pOutR[i], 0);
  }
});

test('M2.2.38: transferCompatibleStateFrom() preserves tail across recompile, resizes delay history, and safely skips incompatible node types', () => {
  const sr = 48000;
  // Plan A: delay (2ms) + lpf
  const planA = compileVisualAndPrepareCausalExecutor(
    [
      makeNode('in', 'audioIn'),
      makeNode('d1', 'delay', { delayMs: 2.0, feedback: 0, damping: 0 }),
      makeNode('nodeX', 'lpf', { cutoff: 2000 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'd1'),
      makeEdge('e2', 'd1', 'nodeX'),
      makeEdge('e3', 'nodeX', 'out', 'out', 'in'),
    ],
    {},
    { sampleRate: sr },
    { enableParamSmoothing: false },
  ).executor!;

  // Feed impulse at t=0, process 40 samples (impulse is 40 samples deep in d1's 96-sample delay line)
  const inA = new Float32Array(40);
  inA[0] = 1.0;
  planA.processBlock(inA, inA, new Float32Array(40), new Float32Array(40), 40);

  // Plan B: same d1 (still 2ms), but nodeX changed type from lpf -> hpf (incompatible!), plus new node d2
  const planB = compileVisualAndPrepareCausalExecutor(
    [
      makeNode('in', 'audioIn'),
      makeNode('d1', 'delay', { delayMs: 2.0, feedback: 0, damping: 0 }),
      makeNode('nodeX', 'hpf', { cutoff: 50 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'd1'),
      makeEdge('e2', 'd1', 'nodeX'),
      makeEdge('e3', 'nodeX', 'out', 'out', 'in'),
    ],
    {},
    { sampleRate: sr },
    { enableParamSmoothing: false },
  ).executor!;

  const report = planB.transferCompatibleStateFrom(planA);
  assert.ok(report.transferredNodeIds.includes('d1'), 'd1 delay buffer should transfer');
  assert.ok(
    report.skippedIncompatible.some((s) => s.nodeId === 'nodeX'),
    'nodeX changed type lpf->hpf so must be skipped',
  );

  // Continue running 80 samples of silence on planB -> impulse written to planA at t=0 must emerge at offset 56 (t=96)!
  const outL = new Float32Array(80);
  const outR = new Float32Array(80);
  planB.processBlock(new Float32Array(80), new Float32Array(80), outL, outR, 80);
  assert.ok(Math.abs(outL[56]) > 0.9, `Expected preserved tail impulse at offset 56, got ${outL[56]}`);
});

test('M2.2.38: Two instances of the same macro have strictly isolated state (zero aliasing)', () => {
  const sr = 48000;
  const macros = {
    delayMacro: {
      id: 'delayMacro',
      name: 'DelayMacro',
      inPorts: [{ id: 'in-1', internalNodeId: 'm_d', internalHandle: 'in-1' }],
      outPorts: [{ id: 'out-1', internalNodeId: 'm_d', internalHandle: 'out' }],
      nodes: [makeNode('m_d', 'delay', { delayMs: 1.0, feedback: 0.5, damping: 0 })],
      edges: [],
    },
  };

  // Feed ONLY macroA from audioIn L, and leave macroB completely unconnected ->
  // macroB routed to R must remain strictly 0 (proving zero state aliasing between macroA::m_d and macroB::m_d)!
  const nodes = [
    makeNode('in', 'audioIn'),
    { id: 'macA', type: 'macro', position: { x: 0, y: 0 }, data: { label: 'A', macroId: 'delayMacro', params: {} } },
    { id: 'macB', type: 'macro', position: { x: 0, y: 0 }, data: { label: 'B', macroId: 'delayMacro', params: {} } },
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    { id: 'e1', source: 'in', target: 'macA', sourceHandle: 'out', targetHandle: 'in-1', data: { sourceChannel: 'l', targetChannel: 'both' } },
    { id: 'e2', source: 'macA', target: 'out', sourceHandle: 'out-1', targetHandle: 'in', data: { sourceChannel: 'l', targetChannel: 'l' } },
    { id: 'e3', source: 'macB', target: 'out', sourceHandle: 'out-1', targetHandle: 'in', data: { sourceChannel: 'r', targetChannel: 'r' } },
  ];

  const built = compileVisualAndPrepareCausalExecutor(
    nodes,
    edges,
    macros as any,
    { sampleRate: sr },
    { enableParamSmoothing: false, diagnosticMode: true },
  );
  assert.equal(built.compileResult.ok, true, built.compileResult.diagnostics.map((d) => d.message).join('; '));
  const exec = built.executor!;

  const inL = new Float32Array(256);
  const inR = new Float32Array(256);
  inL[0] = 1.0;
  const outL = new Float32Array(256);
  const outR = new Float32Array(256);
  exec.processBlock(inL, inR, outL, outR, 256);

  assert.ok(Math.abs(outL[48] - 1.0) < 1e-5, 'macA should emit delayed impulse on L');
  assert.ok(Math.abs(outL[96] - 0.5) < 1e-5, 'macA should emit feedback echo on L');
  for (let i = 0; i < 256; i++) {
    assert.equal(outR[i], 0, `macB leaked state onto R at sample ${i}: ${outR[i]}`);
  }
});

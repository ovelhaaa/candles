/**
 * M2.2.36 — Stereo Routing, Fan-In, Fan-Out, Disconnected Ports & Control CV Routing Tests
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualAndPrepareCausalExecutor } from '../../src/dsp/executor';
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

function makeEdge(
  id: string,
  source: string,
  target: string,
  sourceHandle: string,
  targetHandle: string,
  sourceChannel: string,
  targetChannel: string,
) {
  return {
    id,
    source,
    target,
    sourceHandle,
    targetHandle,
    data: { sourceChannel, targetChannel },
  };
}

function runRoutingCase(edges: any[], inLVal = 0.25, inRVal = -0.75) {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const built = compileVisualAndPrepareCausalExecutor(
    nodes,
    edges,
    {},
    { sampleRate: 48000 },
    { enableParamSmoothing: false, diagnosticMode: true },
  );
  assert.equal(built.compileResult.ok, true);
  assert.equal(built.prepareResult?.ok, true);
  const exec = built.executor!;
  const inL = new Float32Array([inLVal, inLVal * 0.5, -inLVal, 0]);
  const inR = new Float32Array([inRVal, inRVal * 0.5, -inRVal, 0]);
  const outL = new Float32Array(4);
  const outR = new Float32Array(4);
  exec.processBlock(inL, inR, outL, outR, 4);
  assert.equal(exec.getDiagnostics().scheduleDiagnostics?.violations.length, 0);
  return { outL, outR };
}

test('M2.2.36: Asymmetric stereo routing matrix (both->both, l->l, r->r, l->r, r->l, mono_sum->both/l/r)', () => {
  const L = 0.25;
  const R = -0.75;
  const mono = 0.5 * (L + R); // -0.25

  const cases: { name: string; src: string; dst: string; expL: number; expR: number }[] = [
    { name: 'both->both', src: 'both', dst: 'both', expL: L, expR: R },
    { name: 'l->l', src: 'l', dst: 'l', expL: L, expR: 0 },
    { name: 'r->r', src: 'r', dst: 'r', expL: 0, expR: R },
    { name: 'l->r', src: 'l', dst: 'r', expL: 0, expR: L },
    { name: 'r->l', src: 'r', dst: 'l', expL: R, expR: 0 },
    { name: 'l->both', src: 'l', dst: 'both', expL: L, expR: L },
    { name: 'r->both', src: 'r', dst: 'both', expL: R, expR: R },
    { name: 'mono_sum->both', src: 'mono_sum', dst: 'both', expL: mono, expR: mono },
    { name: 'mono_sum->l', src: 'mono_sum', dst: 'l', expL: mono, expR: 0 },
    { name: 'mono_sum->r', src: 'mono_sum', dst: 'r', expL: 0, expR: mono },
  ];

  for (const c of cases) {
    const { outL, outR } = runRoutingCase([makeEdge('e1', 'in', 'out', 'out', 'in', c.src, c.dst)], L, R);
    assert.ok(Math.abs(outL[0] - c.expL) < 1e-6, `${c.name} L: expected ${c.expL}, got ${outL[0]}`);
    assert.ok(Math.abs(outR[0] - c.expR) < 1e-6, `${c.name} R: expected ${c.expR}, got ${outR[0]}`);
    // Also verify time-varying sample 1 (scaled by 0.5)
    assert.ok(Math.abs(outL[1] - c.expL * 0.5) < 1e-6);
    assert.ok(Math.abs(outR[1] - c.expR * 0.5) < 1e-6);
  }
});

test('M2.2.36: Fan-in summation, fan-out distribution, channel swap, disconnected ports, and mono CV port', () => {
  // Channel swap via two parallel edges (l->r and r->l)
  {
    const { outL, outR } = runRoutingCase([
      makeEdge('e1', 'in', 'out', 'out', 'in', 'l', 'r'),
      makeEdge('e2', 'in', 'out', 'out', 'in', 'r', 'l'),
    ]);
    assert.ok(Math.abs(outL[0] - -0.75) < 1e-6);
    assert.ok(Math.abs(outR[0] - 0.25) < 1e-6);
  }

  // Fan-out from audioIn to 3 mixers -> fan-in into audioOut
  {
    const nodes = [
      makeNode('in', 'audioIn'),
      makeNode('m1', 'mixer', { gain1: 0.2, gain2: 0, gain3: 0, gain4: 0, masterGain: 1 }),
      makeNode('m2', 'mixer', { gain1: 0.3, gain2: 0, gain3: 0, gain4: 0, masterGain: 1 }),
      makeNode('m3', 'mixer', { gain1: 0.5, gain2: 0, gain3: 0, gain4: 0, masterGain: 1 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ];
    const edges = [
      makeEdge('e1', 'in', 'm1', 'out', 'in-1', 'both', 'both'),
      makeEdge('e2', 'in', 'm2', 'out', 'in-1', 'both', 'both'),
      makeEdge('e3', 'in', 'm3', 'out', 'in-1', 'both', 'both'),
      makeEdge('e4', 'm1', 'out', 'out', 'in', 'both', 'both'),
      makeEdge('e5', 'm2', 'out', 'out', 'in', 'both', 'both'),
      makeEdge('e6', 'm3', 'out', 'out', 'in', 'both', 'both'),
    ];
    const built = compileVisualAndPrepareCausalExecutor(
      nodes,
      edges,
      {},
      { sampleRate: 48000 },
      { enableParamSmoothing: false },
    );
    const exec = built.executor!;
    const outL = new Float32Array(4);
    const outR = new Float32Array(4);
    exec.processBlock(new Float32Array([0.8, 0, 0, 0]), new Float32Array([-0.4, 0, 0, 0]), outL, outR, 4);
    assert.ok(Math.abs(outL[0] - 0.8) < 1e-6);
    assert.ok(Math.abs(outR[0] - -0.4) < 1e-6);
  }

  // Disconnected audioOut produces exact zero
  {
    const { outL, outR } = runRoutingCase([]);
    assert.equal(outL[0], 0);
    assert.equal(outR[0], 0);
  }

  // Mono CV modulation on param-masterGain with mono_sum averages L & R (0.5*(1+0)=0.5)
  {
    const nodes = [
      makeNode('in', 'audioIn'),
      makeNode('mix', 'mixer', { gain1: 1, gain2: 0, gain3: 0, gain4: 0, masterGain: 0 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ];
    const edges = [
      makeEdge('e1', 'in', 'mix', 'out', 'in-1', 'both', 'both'),
      makeEdge('e2', 'in', 'mix', 'out', 'param-masterGain', 'mono_sum', 'both'),
      makeEdge('e3', 'mix', 'out', 'out', 'in', 'both', 'both'),
    ];
    const built = compileVisualAndPrepareCausalExecutor(
      nodes,
      edges,
      {},
      { sampleRate: 48000 },
      { enableParamSmoothing: false },
    );
    const exec = built.executor!;
    const outL = new Float32Array(4);
    const outR = new Float32Array(4);
    // inL = 1.0, inR = 0.0 -> mono_sum CV = 0.5 -> masterGain = 0.5 -> outL = 0.5, outR = 0.0
    exec.processBlock(new Float32Array([1.0, 0, 0, 0]), new Float32Array([0.0, 0, 0, 0]), outL, outR, 4);
    assert.ok(Math.abs(outL[0] - 0.5) < 1e-6);
    assert.equal(outR[0], 0);
  }
});

/**
 * M2.2.39 — Numerical Stability & Fault Detection Tests (Standard Suite: 1s & 5s + Unstable Graph + Stress)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS } from '../../src/config/presets';
import { NODE_TYPES } from '../../src/config/nodeTypes';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { applyLimiterModeToGraph } from '../../src/dsp/analysis/render/offlineRenderer';
import { compileAndPrepareCausalExecutor, compileVisualAndPrepareCausalExecutor } from '../../src/dsp/executor';

function makeNode(id: string, type: string, paramOverrides: Record<string, any> = {}) {
  const def = (NODE_TYPES as any)[type];
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(paramOverrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return { id, type, position: { x: 0, y: 0 }, data: { ...def, params } };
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

test('M2.2.39: All 9 factory presets remain finite and bounded with limiter OFF for 1s & 5s under causal_topological_v1', () => {
  const sr = 48000;
  const durationSec = 5.0;
  const totalSamples = sr * durationSec;
  const bs = 256;

  for (const preset of PRESETS) {
    const norm = normalizeDspGraph(preset.nodes as any, preset.edges as any, {});
    assert.equal(norm.hasErrors, false, `${preset.name} normalize failed`);
    const limiterOff = applyLimiterModeToGraph(norm.graph, 'off');

    const built = compileAndPrepareCausalExecutor(
      limiterOff,
      { sampleRate: sr, memoryProfile: 'flexible' },
      { telemetryMode: 'offline', enableParamSmoothing: false },
    );
    assert.equal(built.compileResult.ok, true, `${preset.name} failed causal compile`);
    assert.equal(built.prepareResult?.ok, true);
    const exec = built.executor!;

    const inL = new Float32Array(bs);
    const inR = new Float32Array(bs);
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);

    let peak = 0;
    let peak1s = 0;
    for (let off = 0; off < totalSamples; off += bs) {
      inL.fill(0);
      inR.fill(0);
      if (off === 0) {
        inL[0] = 1.0;
        inR[0] = 1.0;
      }
      exec.processBlock(inL, inR, outL, outR, bs);
      for (let i = 0; i < bs; i++) {
        assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), `${preset.name} non-finite at ${off + i}`);
        const a = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
        if (a > peak) peak = a;
        if (off + i < sr && a > peak1s) peak1s = a;
      }
    }

    const diag = exec.getDiagnostics();
    assert.equal(diag.faultCount, 0, `${preset.name} recorded ${diag.faultCount} numerical faults`);
    assert.ok(peak > 1e-4 && peak < 25, `${preset.name} unexpected peak=${peak} (peak1s=${peak1s})`);
  }
});

test('M2.2.39: Deliberately unstable graph and NaN input injection trigger explicit fault detection & bounded recovery (never silently masked)', () => {
  const sr = 48000;

  // 1. Deliberately unstable FDN4 loop with decay = 1.35 (exceeds passive bound!)
  {
    const id4 = [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 0, 1],
    ];
    const built = compileVisualAndPrepareCausalExecutor(
      [
        makeNode('in', 'audioIn'),
        makeNode('mix', 'mixer', { gain1: 1, gain2: 1, gain3: 0, gain4: 0, masterGain: 1 }),
        makeNode('d', 'delay', { delayMs: 0.25, feedback: 0, damping: 0 }),
        makeNode('f4', 'fdn4', { matrix: id4, decay: 1.5 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [
        makeEdge('e1', 'in', 'mix', 'out', 'in-1'),
        makeEdge('e2', 'mix', 'd', 'out', 'in-1'),
        makeEdge('e3', 'd', 'f4', 'out', 'in-1'),
        makeEdge('e4', 'f4', 'mix', 'out-1', 'in-2'),
        makeEdge('e5', 'f4', 'out', 'out-1', 'in'),
      ],
      {},
      { sampleRate: sr },
      { enableParamSmoothing: false, telemetryMode: 'offline' },
    );
    const exec = built.executor!;
    const N = 4096;
    const inL = new Float32Array(N);
    inL[0] = 1.0;
    const outL = new Float32Array(N);
    const outR = new Float32Array(N);
    exec.processBlock(inL, inL, outL, outR, N);
    const diag = exec.getDiagnostics();
    assert.ok(diag.faultCount > 0, 'Deliberately unstable loop (decay=1.5) MUST register overflow fault(s)');
    for (let i = 0; i < N; i++) {
      assert.ok(Number.isFinite(outL[i]), 'Bounded recovery must keep output finite');
    }
  }

  // 2. NaN input injection into clean pass-through triggers non-finite fault & sanitizes output
  {
    const built = compileVisualAndPrepareCausalExecutor(
      [makeNode('in', 'audioIn'), makeNode('out', 'audioOut', { limiter: 0 })],
      [makeEdge('e1', 'in', 'out', 'out', 'in')],
      {},
      { sampleRate: sr },
      { enableParamSmoothing: false },
    );
    const exec = built.executor!;
    const inL = new Float32Array([0.5, Number.NaN, 0.25, 0]);
    const inR = new Float32Array([0.5, Number.POSITIVE_INFINITY, 0.25, 0]);
    const outL = new Float32Array(4);
    const outR = new Float32Array(4);
    exec.processBlock(inL, inR, outL, outR, 4);
    const diag = exec.getDiagnostics();
    assert.ok(diag.faultCount > 0, 'NaN/Infinity injection must record explicit runtime fault');
    assert.equal(outL[1], 0);
    assert.equal(outR[1], 0);
    assert.equal(outL[2], 0.25);
  }
});

test('M2.2.39: Multi-signal stress (silence, white noise, tone burst, asymmetric stereo, high-rate CV modulation) produces zero faults', () => {
  const sr = 48000;
  const N = 4800; // 100ms
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('lfo', 'lfo', { rate: 18, depth: 0.4 }),
    makeNode('d', 'delay', { delayMs: 4, feedback: 0.5, damping: 0.2 }),
    makeNode('ap', 'allpass', { delayMs: 2.3, gain: 0.6 }),
    makeNode('bq', 'biquad', { type: 0, freq: 3500, Q: 1.2 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    makeEdge('e1', 'in', 'd', 'out', 'in-1'),
    makeEdge('e2', 'lfo', 'd', 'out', 'param-delayMs'),
    makeEdge('e3', 'd', 'ap', 'out', 'in-1'),
    makeEdge('e4', 'ap', 'bq', 'out', 'in-1'),
    makeEdge('e5', 'bq', 'out', 'out', 'in'),
  ];

  const built = compileVisualAndPrepareCausalExecutor(
    nodes,
    edges,
    {},
    { sampleRate: sr },
    { enableParamSmoothing: false },
  );
  const exec = built.executor!;

  // Deterministic PRNG white noise + asymmetric tone burst
  let s = 999;
  const nextRand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };

  const signals: [Float32Array, Float32Array][] = [
    [new Float32Array(N), new Float32Array(N)], // silence
    [
      Float32Array.from({ length: N }, () => nextRand() * 0.4),
      Float32Array.from({ length: N }, () => nextRand() * 0.4),
    ], // white noise
    [
      Float32Array.from({ length: N }, (_, i) => (i < 1200 ? Math.sin((2 * Math.PI * 1000 * i) / sr) * 0.6 : 0)),
      Float32Array.from({ length: N }, (_, i) => (i < 1200 ? -Math.cos((2 * Math.PI * 330 * i) / sr) * 0.3 : 0)),
    ], // asymmetric tone burst
  ];

  for (const [inL, inR] of signals) {
    exec.reset();
    const outL = new Float32Array(N);
    const outR = new Float32Array(N);
    exec.processBlock(inL, inR, outL, outR, N);
    assert.equal(exec.getDiagnostics().faultCount, 0);
    for (let i = 0; i < N; i++) {
      assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]));
    }
  }
});

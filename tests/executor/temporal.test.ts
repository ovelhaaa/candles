/**
 * M2.2.29 – M2.2.33 — Causal Temporal Exactness, M1.3.1-N Reference Fixtures,
 * Block-Size Invariance, Sample-Rate Invariance & Permutation Invariance Tests
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { compileVisualAndPrepareCausalExecutor } from '../../src/dsp/executor';
import { runAcousticAnalysis } from '../../src/dsp/analysis';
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

function runCausalImpulse(
  nodes: any[],
  edges: any[],
  sampleRate = 48000,
  numSamples = 512,
  blockSize = 128,
  diagnosticMode = true,
) {
  const built = compileVisualAndPrepareCausalExecutor(
    nodes,
    edges,
    {},
    { sampleRate, memoryProfile: 'flexible' },
    { enableParamSmoothing: false, diagnosticMode },
  );
  assert.equal(built.compileResult.ok, true, `Compile failed: ${built.compileResult.diagnostics.map((d) => d.message).join('; ')}`);
  assert.equal(built.prepareResult?.ok, true);
  const exec = built.executor!;

  const inL = new Float32Array(numSamples);
  const inR = new Float32Array(numSamples);
  inL[0] = 1.0;
  inR[0] = 1.0;
  const outL = new Float32Array(numSamples);
  const outR = new Float32Array(numSamples);

  for (let off = 0; off < numSamples; off += blockSize) {
    const cnt = Math.min(blockSize, numSamples - off);
    exec.processBlock(
      inL.subarray(off, off + cnt),
      inR.subarray(off, off + cnt),
      outL.subarray(off, off + cnt),
      outR.subarray(off, off + cnt),
      cnt,
    );
  }
  const diag = exec.getDiagnostics();
  assert.equal(diag.faultCount, 0);
  if (diagnosticMode) {
    assert.equal(diag.scheduleDiagnostics.violations.length, 0, diag.scheduleDiagnostics.violations.join('; '));
  }
  return { outL, outR, exec };
}

test('M2.2.30 Fixture A & B: Direct pass-through and 10-node cascade have EXACTLY 0 samples of implicit delay', () => {
  // Fixture A: audioIn -> audioOut
  {
    const { outL, outR } = runCausalImpulse(
      [makeNode('in', 'audioIn'), makeNode('out', 'audioOut', { limiter: 0 })],
      [makeEdge('e1', 'in', 'out', 'out', 'in')],
    );
    assert.equal(outL[0], 1.0);
    assert.equal(outR[0], 1.0);
    assert.equal(outL[1], 0.0);
  }

  // Fixture B: audioIn -> 10 cascaded gain mixers (each gain 0.9) -> audioOut
  const nodes: any[] = [makeNode('in', 'audioIn')];
  const edges: any[] = [];
  let prev = 'in';
  for (let i = 0; i < 10; i++) {
    const id = `g${i}`;
    nodes.push(makeNode(id, 'mixer', { gain1: 0.9, gain2: 0, gain3: 0, gain4: 0, masterGain: 1 }));
    edges.push(makeEdge(`e_${i}`, prev, id, 'out', 'in-1'));
    prev = id;
  }
  nodes.push(makeNode('out', 'audioOut', { limiter: 0 }));
  edges.push(makeEdge('e_out', prev, 'out', 'out', 'in'));

  const { outL } = runCausalImpulse(nodes, edges);
  const expected = Math.pow(0.9, 10);
  assert.ok(Math.abs(outL[0] - expected) < 1e-6, `Expected sample 0 = ${expected}, got ${outL[0]}`);
  for (let i = 1; i < 32; i++) assert.equal(outL[i], 0);
});

test('M2.2.30 Fixture C (M1.3.1-N Fixture 1): Parallel 1-hop vs 3-hop paths align at sample 0 (sum = 1.0, zero comb split)', () => {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('gA', 'mixer', { gain1: 0.5, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('gB1', 'mixer', { gain1: 1.0, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('gB2', 'mixer', { gain1: 1.0, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('gB3', 'mixer', { gain1: 0.5, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    makeEdge('ea1', 'in', 'gA'),
    makeEdge('ea2', 'gA', 'out', 'out', 'in'),
    makeEdge('eb1', 'in', 'gB1'),
    makeEdge('eb2', 'gB1', 'gB2'),
    makeEdge('eb3', 'gB2', 'gB3'),
    makeEdge('eb4', 'gB3', 'out', 'out', 'in'),
  ];

  const { outL } = runCausalImpulse(nodes, edges);
  assert.ok(Math.abs(outL[0] - 1.0) < 1e-6, `Expected exact aligned sum 1.0 at n=0, got ${outL[0]}`);
  for (let i = 1; i < 32; i++) assert.equal(outL[i], 0);

  // Also verify via headless offline analysis API with temporalSemantics='causal_topological_v1'
  const analysisRes = runAcousticAnalysis(
    { nodes, edges },
    {
      sampleRate: 48000,
      durationSec: 0.02,
      temporalSemantics: 'causal_topological_v1',
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );
  assert.equal(analysisRes.provenance.temporalSemantics, 'causal_topological_v1');
  assert.ok(analysisRes.provenance.compilationSignature);
  assert.ok(Math.abs(analysisRes.render.channelL[0] - 1.0) < 1e-6);
});

test('M2.2.30 Fixture D (M1.3.1-N Fixture 2): Explicit delay line arrives at EXACTLY sample D (no extra hop delay)', () => {
  const sr = 48000;
  const D = 48; // 1.0 ms @ 48 kHz
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('d', 'delay', { delayMs: 1.0, feedback: 0, damping: 0 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [makeEdge('e1', 'in', 'd', 'out', 'in-1'), makeEdge('e2', 'd', 'out', 'out', 'in')];

  const { outL } = runCausalImpulse(nodes, edges, sr, 256);
  for (let i = 0; i < D; i++) assert.equal(outL[i], 0, `Expected 0 before sample ${D}, got ${outL[i]} at ${i}`);
  assert.ok(Math.abs(outL[D] - 1.0) < 1e-6, `Expected 1.0 at exact sample ${D}, got ${outL[D]}`);
  for (let i = D + 1; i < 128; i++) assert.equal(outL[i], 0);
});

test('M2.2.30 Fixture E & F: Schroeder Allpass exact y[0]=-g, y[D]=1-g^2, y[2D]=g(1-g^2) and Comb exact D period', () => {
  const sr = 48000;
  const D = 96; // 2.0 ms @ 48 kHz
  const g = 0.7;

  // Allpass
  {
    const { outL } = runCausalImpulse(
      [
        makeNode('in', 'audioIn'),
        makeNode('ap', 'allpass', { delayMs: 2.0, gain: g }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'ap', 'out', 'in-1'), makeEdge('e2', 'ap', 'out', 'out', 'in')],
      sr,
      400,
    );
    assert.ok(Math.abs(outL[0] - -g) < 1e-5, `Allpass y[0] expected ${-g}, got ${outL[0]}`);
    assert.ok(Math.abs(outL[D] - (1 - g * g)) < 1e-5, `Allpass y[D] expected ${1 - g * g}, got ${outL[D]}`);
    assert.ok(Math.abs(outL[2 * D] - g * (1 - g * g)) < 1e-5, `Allpass y[2D] expected ${g * (1 - g * g)}, got ${outL[2 * D]}`);
    assert.ok(Math.abs(outL[3 * D] - g * g * (1 - g * g)) < 1e-5);
  }

  // Comb (feedback=0.5, damping=0)
  {
    const fb = 0.5;
    const { outL } = runCausalImpulse(
      [
        makeNode('in', 'audioIn'),
        makeNode('c', 'comb', { delayMs: 2.0, feedback: fb, damping: 0 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'c', 'out', 'in-1'), makeEdge('e2', 'c', 'out', 'out', 'in')],
      sr,
      400,
    );
    assert.equal(outL[0], 0);
    assert.ok(Math.abs(outL[D] - 1.0) < 1e-5);
    assert.ok(Math.abs(outL[2 * D] - fb) < 1e-5);
    assert.ok(Math.abs(outL[3 * D] - fb * fb) < 1e-5);
  }
});

test('M2.2.30 Fixture G (M1.3.1-N Fixture 3): External causal feedback loop has EXACT period D (not D+2), while algebraic loop is rejected', () => {
  const sr = 48000;
  const D = 48; // 1.0 ms
  const delayCycleNodes = [
    makeNode('in', 'audioIn'),
    makeNode('mix', 'mixer', { gain1: 1.0, gain2: 0.5, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('d', 'delay', { delayMs: 1.0, feedback: 0, damping: 0 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const delayCycleEdges = [
    makeEdge('e1', 'in', 'mix', 'out', 'in-1'),
    makeEdge('e2', 'mix', 'out', 'out', 'in'),
    makeEdge('e3', 'mix', 'd', 'out', 'in-1'),
    makeEdge('e4', 'd', 'mix', 'out', 'in-2'),
  ];
  const { outL } = runCausalImpulse(delayCycleNodes, delayCycleEdges, sr, 256);
  assert.ok(Math.abs(outL[0] - 1.0) < 1e-6);
  assert.ok(Math.abs(outL[D] - 0.5) < 1e-6, `Expected echo at exact sample ${D}, got ${outL[D]}`);
  assert.ok(Math.abs(outL[2 * D] - 0.25) < 1e-6, `Expected echo at exact sample ${2 * D}, got ${outL[2 * D]}`);
  assert.ok(Math.abs(outL[3 * D] - 0.125) < 1e-6);

  // Algebraic loop (M1.3.1-N Fixture 3b & 4) MUST fail causal compilation
  const algCycle = compileVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('mix', 'mixer', { gain1: 1, gain2: 0.5, gain3: 0, gain4: 0, masterGain: 1 }),
      makeNode('g', 'mixer', { gain1: 1, gain2: 0, gain3: 0, gain4: 0, masterGain: 1 }),
      makeNode('out', 'audioOut'),
    ],
    [
      makeEdge('e1', 'in', 'mix', 'out', 'in-1'),
      makeEdge('e2', 'mix', 'out', 'out', 'in'),
      makeEdge('e3', 'mix', 'g', 'out', 'in-1'),
      makeEdge('e4', 'g', 'mix', 'out', 'in-2'),
    ],
    {},
    { sampleRate: sr },
  );
  assert.equal(algCycle.ok, false);
  assert.ok(algCycle.diagnostics.some((d) => d.code === 'ALGEBRAIC_CYCLE'));
});

test('M2.2.30 Fixture H: FDN4 external delay feedback loop has exact D-sample round-trip with zero extra hop', () => {
  const sr = 48000;
  const D = 48; // 1.0 ms
  // Identity FDN4 with decay=0.5, loop on lane 1 through 1ms delay -> feedback echoes at 0 (from input), D, 2D...
  // Wait: FDN4 reads inputs[0..3], mixes through matrix * decay, emits out-1..out-4 instantaneously!
  const id4 = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('mix', 'mixer', { gain1: 1, gain2: 1, gain3: 0, gain4: 0, masterGain: 1 }),
    makeNode('d', 'delay', { delayMs: 1.0, feedback: 0, damping: 0 }),
    makeNode('fdn', 'fdn4', { matrix: id4, decay: 0.5 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    makeEdge('e1', 'in', 'mix', 'out', 'in-1'),
    makeEdge('e2', 'mix', 'd', 'out', 'in-1'),
    makeEdge('e3', 'd', 'fdn', 'out', 'in-1'),
    makeEdge('e4', 'fdn', 'mix', 'out-1', 'in-2'),
    makeEdge('e5', 'fdn', 'out', 'out-1', 'in'),
  ];

  const { outL } = runCausalImpulse(nodes, edges, sr, 256);
  // Sample 0: in=1 -> mix=1 -> d writes 1 (reads 0) -> fdn=0
  // Sample D: d reads 1 -> fdn=0.5 -> out=0.5 & mix=0.5 -> d writes 0.5
  // Sample 2D: d reads 0.5 -> fdn=0.25 -> out=0.25
  assert.equal(outL[0], 0);
  assert.ok(Math.abs(outL[D] - 0.5) < 1e-6, `Expected 0.5 at sample ${D}, got ${outL[D]}`);
  assert.ok(Math.abs(outL[2 * D] - 0.25) < 1e-6, `Expected 0.25 at sample ${2 * D}, got ${outL[2 * D]}`);
  assert.ok(Math.abs(outL[3 * D] - 0.125) < 1e-6);
});

test('M2.2.31: Block-size invariance across block sizes 1, 16, 32, 64, 128, 256, and pseudo-random variable chunks', () => {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('lfo', 'lfo', { rate: 1.5, depth: 0.2 }),
    makeNode('ap', 'allpass', { delayMs: 3.5, gain: 0.65 }),
    makeNode('d', 'delay', { delayMs: 5.0, feedback: 0.4, damping: 0.2 }),
    makeNode('bq', 'biquad', { type: 0, freq: 1800, Q: 0.9, gain: 0 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    makeEdge('e1', 'in', 'ap', 'out', 'in-1'),
    makeEdge('e2', 'ap', 'd', 'out', 'in-1'),
    makeEdge('e3', 'lfo', 'd', 'out', 'param-delayMs'),
    makeEdge('e4', 'd', 'bq', 'out', 'in-1'),
    makeEdge('e5', 'bq', 'out', 'out', 'in'),
  ];

  const N = 1024;
  const inL = new Float32Array(N);
  const inR = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    inL[i] = Math.sin(i * 0.13) * Math.exp(-i / 300);
    inR[i] = Math.cos(i * 0.07) * Math.exp(-i / 350);
  }

  const runWithBlocks = (blockSizes: number[]) => {
    const built = compileVisualAndPrepareCausalExecutor(
      nodes,
      edges,
      {},
      { sampleRate: 48000 },
      { enableParamSmoothing: false },
    );
    const exec = built.executor!;
    const outL = new Float32Array(N);
    const outR = new Float32Array(N);
    let off = 0;
    let bi = 0;
    while (off < N) {
      const cnt = Math.min(blockSizes[bi % blockSizes.length], N - off);
      exec.processBlock(
        inL.subarray(off, off + cnt),
        inR.subarray(off, off + cnt),
        outL.subarray(off, off + cnt),
        outR.subarray(off, off + cnt),
        cnt,
      );
      off += cnt;
      bi++;
    }
    return { outL, outR };
  };

  const ref = runWithBlocks([1]);
  for (const seq of [[16], [32], [64], [128], [256], [7, 13, 64, 1, 29, 128, 3]]) {
    const got = runWithBlocks(seq);
    for (let i = 0; i < N; i++) {
      assert.equal(got.outL[i], ref.outL[i], `L mismatch at sample ${i} for block sequence ${seq.join(',')}`);
      assert.equal(got.outR[i], ref.outR[i], `R mismatch at sample ${i} for block sequence ${seq.join(',')}`);
    }
  }
});

test('M2.2.32 & M2.2.33: Sample-rate scaling (44.1 / 48 / 96 kHz) and node/edge permutation invariance', () => {
  // Sample rate invariance for exact 10ms delay (exact integer samples: 441 @ 44.1kHz, 480 @ 48kHz, 960 @ 96kHz)
  for (const sr of [44100, 48000, 96000]) {
    const expectedD = Math.round((10.0 * sr) / 1000);
    const { outL } = runCausalImpulse(
      [
        makeNode('in', 'audioIn'),
        makeNode('d', 'delay', { delayMs: 10.0, feedback: 0, damping: 0 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'd', 'out', 'in-1'), makeEdge('e2', 'd', 'out', 'out', 'in')],
      sr,
      expectedD + 32,
    );
    assert.ok(Math.abs(outL[expectedD] - 1.0) < 1e-4, `At ${sr}Hz expected peak at sample ${expectedD}, got ${outL[expectedD]}`);
  }

  // Permutation invariance: shuffle nodes & edges 5 times -> bit-identical output & scheduleSignature
  const baseNodes = [
    makeNode('in', 'audioIn'),
    makeNode('f1', 'lpf', { cutoff: 2500 }),
    makeNode('f2', 'hpf', { cutoff: 200 }),
    makeNode('d1', 'delay', { delayMs: 2.0, feedback: 0.3 }),
    makeNode('ap1', 'allpass', { delayMs: 1.5, gain: 0.6 }),
    makeNode('mix', 'mixer', { gain1: 0.6, gain2: 0.4, gain3: 0, gain4: 0, masterGain: 1 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const baseEdges = [
    makeEdge('e1', 'in', 'f1', 'out', 'in-1'),
    makeEdge('e2', 'f1', 'd1', 'out', 'in-1'),
    makeEdge('e3', 'in', 'f2', 'out', 'in-1'),
    makeEdge('e4', 'f2', 'ap1', 'out', 'in-1'),
    makeEdge('e5', 'd1', 'mix', 'out', 'in-1'),
    makeEdge('e6', 'ap1', 'mix', 'out', 'in-2'),
    makeEdge('e7', 'mix', 'out', 'out', 'in'),
  ];

  const refRun = runCausalImpulse(baseNodes, baseEdges, 48000, 512);
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const shuffle = <T,>(arr: T[]): T[] => {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };

  for (let p = 0; p < 5; p++) {
    const run = runCausalImpulse(shuffle(baseNodes), shuffle(baseEdges), 48000, 512);
    for (let i = 0; i < 512; i++) {
      assert.equal(run.outL[i], refRun.outL[i], `Permutation ${p} differed at sample ${i}`);
      assert.equal(run.outR[i], refRun.outR[i]);
    }
  }
});

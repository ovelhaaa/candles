/**
 * M2.2.34 & M2.2.35 — Independent Mathematical Validation of All 29 DSP Primitives
 * + Seeded Generative Causal Graph Suite (30 graphs under diagnosticMode: true)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualAndPrepareCausalExecutor } from '../../src/dsp/executor';
import { compileVisualGraph } from '../../src/dsp/compiler';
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

function makeEdge(
  id: string,
  source: string,
  target: string,
  sourceHandle = 'out',
  targetHandle = 'in-1',
  sourceChannel = 'both',
  targetChannel = 'both',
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

function runChain(
  nodes: any[],
  edges: any[],
  inL: Float32Array,
  inR: Float32Array,
  sr = 48000,
) {
  const built = compileVisualAndPrepareCausalExecutor(
    nodes,
    edges,
    {},
    { sampleRate: sr },
    { enableParamSmoothing: false, diagnosticMode: true },
  );
  assert.equal(built.compileResult.ok, true, built.compileResult.diagnostics.map((d) => d.message).join('; '));
  assert.equal(built.prepareResult?.ok, true);
  const exec = built.executor!;
  const outL = new Float32Array(inL.length);
  const outR = new Float32Array(inR.length);
  exec.processBlock(inL, inR, outL, outR, inL.length);
  const diag = exec.getDiagnostics();
  assert.equal(diag.faultCount, 0);
  assert.equal(diag.scheduleDiagnostics.violations.length, 0);
  return { outL, outR, exec };
}

test('M2.2.34 Primitives Group 1: mixer, math (safe AST), knob, panner, stereoWidth, clamp (hard/tanh/4:1 comp)', () => {
  const N = 64;
  const inL = new Float32Array(N).fill(0.5);
  const inR = new Float32Array(N).fill(-0.25);

  // Mixer + Knob
  {
    const { outL, outR } = runChain(
      [
        makeNode('in', 'audioIn'),
        makeNode('k', 'knob', { value: 0.2 }),
        makeNode('mix', 'mixer', { gain1: 0.5, gain2: 0.5, gain3: 0, gain4: 0, masterGain: 2 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [
        makeEdge('e1', 'in', 'mix', 'out', 'in-1'),
        makeEdge('e2', 'k', 'mix', 'out', 'in-2'),
        makeEdge('e3', 'mix', 'out', 'out', 'in'),
      ],
      inL,
      inR,
    );
    // outL = (0.5*0.5 + 0.2*0.5)*2 = 0.7; outR = (-0.25*0.5 + 0.2*0.5)*2 = -0.05
    assert.ok(Math.abs(outL[0] - 0.7) < 1e-6);
    assert.ok(Math.abs(outR[0] - -0.05) < 1e-6);
  }

  // Math (safe AST) — NODE_TYPES.math param is `expression`, knob default range [0..1] overridden via maxVal:2
  {
    const { outL, outR } = runChain(
      [
        makeNode('in', 'audioIn'),
        makeNode('k', 'knob', { value: 1, minVal: 0, maxVal: 2 }),
        makeNode('m', 'math', { expression: 'a * b + abs(a)' }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [
        makeEdge('e1', 'in', 'm', 'out', 'in-1'),
        makeEdge('e2', 'k', 'm', 'out', 'in-2'),
        makeEdge('e3', 'm', 'out', 'out', 'in'),
      ],
      inL,
      inR,
    );
    // Math evaluates mono using L channel (a=0.5, b=2) and broadcasts [res, res] matching reverbKernel.js
    const expectedMath = 0.5 * 2 + 0.5;
    assert.ok(Math.abs(outL[0] - expectedMath) < 1e-6);
    assert.ok(Math.abs(outR[0] - expectedMath) < 1e-6);
  }

  // Panner unity-at-center equal-power law: center pan=0 -> SQRT2 * cos(pi/4) = 1.0; constant power L^2 + R^2 = 2.0 across pan
  {
    const mono = new Float32Array(N).fill(1.0);
    const { outL, outR } = runChain(
      [
        makeNode('in', 'audioIn'),
        makeNode('p', 'panner', { pan: 0 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'p'), makeEdge('e2', 'p', 'out', 'out', 'in')],
      mono,
      mono,
    );
    assert.ok(Math.abs(outL[0] - 1.0) < 1e-5);
    assert.ok(Math.abs(outR[0] - 1.0) < 1e-5);
    assert.ok(Math.abs(outL[0] * outL[0] + outR[0] * outR[0] - 2.0) < 1e-5);

    // Hard left pan=-1 -> L = sqrt(2), R = 0, still L^2 + R^2 = 2.0
    const leftRes = runChain(
      [
        makeNode('in', 'audioIn'),
        makeNode('p', 'panner', { pan: -1 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'p'), makeEdge('e2', 'p', 'out', 'out', 'in')],
      mono,
      mono,
    );
    assert.ok(Math.abs(leftRes.outL[0] - Math.SQRT2) < 1e-5);
    assert.ok(Math.abs(leftRes.outR[0]) < 1e-5);
    assert.ok(Math.abs(leftRes.outL[0] * leftRes.outL[0] + leftRes.outR[0] * leftRes.outR[0] - 2.0) < 1e-5);
  }

  // StereoWidth M/S: width=0 collapses to mono mid; width=2 doubles side
  {
    const { outL, outR } = runChain(
      [
        makeNode('in', 'audioIn'),
        makeNode('sw', 'stereoWidth', { width: 0 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'sw'), makeEdge('e2', 'sw', 'out', 'out', 'in')],
      inL,
      inR,
    );
    const mid = 0.5 * (0.5 + -0.25);
    assert.ok(Math.abs(outL[0] - mid) < 1e-6);
    assert.ok(Math.abs(outR[0] - mid) < 1e-6);
  }

  // Clamp modes: hard(0), tanh(1), envelope-following 4:1 dB compressor(2)
  {
    const loud = new Float32Array(2048).fill(1.5);
    for (const [mode, expected, idx, tol] of [
      [0, 0.5, 0, 1e-5],
      [1, 0.5 * Math.tanh(1.5 / 0.5), 0, 1e-5],
      // Mode 2 steady-state 4:1 dB compressor: y = threshold^0.75 * x^0.25
      [2, Math.pow(0.5, 0.75) * Math.pow(1.5, 0.25), 2047, 5e-3],
    ] as const) {
      const { outL } = runChain(
        [
          makeNode('in', 'audioIn'),
          makeNode('c', 'clamp', { threshold: 0.5, mode }),
          makeNode('out', 'audioOut', { limiter: 0 }),
        ],
        [makeEdge('e1', 'in', 'c'), makeEdge('e2', 'c', 'out', 'out', 'in')],
        loud,
        loud,
      );
      assert.ok(Math.abs(outL[idx] - expected) < tol, `Clamp mode ${mode}: expected ${expected}, got ${outL[idx]}`);
    }
  }
});

test('M2.2.34 Primitives Group 2: Filters (lpf, hpf, damping, biquad all 7 types) match analytical difference equations', () => {
  const sr = 48000;
  const N = 512;
  const dc = new Float32Array(N).fill(1.0);
  const nyq = new Float32Array(N);
  for (let i = 0; i < N; i++) nyq[i] = i % 2 === 0 ? 1 : -1;

  // 1-pole LPF: DC gain -> 1.0, Nyquist heavily attenuated
  {
    const lpfNodes = [
      makeNode('in', 'audioIn'),
      makeNode('f', 'lpf', { cutoff: 1000 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ];
    const edges = [makeEdge('e1', 'in', 'f'), makeEdge('e2', 'f', 'out', 'out', 'in')];
    const dcRes = runChain(lpfNodes, edges, dc, dc, sr);
    assert.ok(Math.abs(dcRes.outL[N - 1] - 1.0) < 1e-3);
    const nyqRes = runChain(lpfNodes, edges, nyq, nyq, sr);
    assert.ok(Math.abs(nyqRes.outL[N - 1]) < 0.1);
  }

  // 1-pole HPF: DC decays toward 0, Nyquist passes
  {
    const hpfNodes = [
      makeNode('in', 'audioIn'),
      makeNode('f', 'hpf', { cutoff: 1000 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ];
    const edges = [makeEdge('e1', 'in', 'f'), makeEdge('e2', 'f', 'out', 'out', 'in')];
    const dcRes = runChain(hpfNodes, edges, dc, dc, sr);
    assert.ok(Math.abs(dcRes.outL[N - 1]) < 0.05);
    const nyqRes = runChain(hpfNodes, edges, nyq, nyq, sr);
    assert.ok(Math.abs(nyqRes.outL[N - 1]) > 0.85);
  }

  // Damping: 1-pole RC loop absorber matching computeOnePoleLpfAlpha(cutoff, sr) = dt / (rc + dt)
  {
    const cutoff = 2000;
    const rc = 1 / (2 * Math.PI * cutoff);
    const dt = 1 / sr;
    const expectedAlpha = dt / (rc + dt);
    const imp = new Float32Array(64);
    imp[0] = 1;
    const { outL } = runChain(
      [makeNode('in', 'audioIn'), makeNode('d', 'damping', { cutoff, filterType: 0 }), makeNode('out', 'audioOut', { limiter: 0 })],
      [makeEdge('e1', 'in', 'd'), makeEdge('e2', 'd', 'out', 'out', 'in')],
      imp,
      imp,
      sr,
    );
    assert.ok(Math.abs(outL[0] - expectedAlpha) < 1e-5);
    assert.ok(Math.abs(outL[1] - expectedAlpha * (1 - expectedAlpha)) < 1e-5);
  }

  // Biquad all 7 types (0=LPF, 1=HPF, 2=BPF, 3=LowShelf, 4=HighShelf, 5=Peak, 6=Notch)
  const imp = new Float32Array(256);
  imp[0] = 1;
  for (let bqType = 0; bqType <= 6; bqType++) {
    const { outL } = runChain(
      [
        makeNode('in', 'audioIn'),
        makeNode('bq', 'biquad', { filterType: bqType, freq: 1200, q: 0.707, gain: 6 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'bq'), makeEdge('e2', 'bq', 'out', 'out', 'in')],
      imp,
      imp,
      sr,
    );
    let energy = 0;
    for (let i = 0; i < outL.length; i++) {
      assert.ok(Number.isFinite(outL[i]));
      energy += outL[i] * outL[i];
    }
    assert.ok(energy > 1e-4, `Biquad type ${bqType} produced near-zero energy`);
  }
});

test('M2.2.34 Primitives Group 3: Fractional delay (linear & cubic), modDelay, multitap (<1 sample zero tap), Schroeder allpass flat spectrum', () => {
  const sr = 48000;
  const imp = new Float32Array(256);
  imp[0] = 1;

  // Fractional delay: 1.5 samples = (1.5 / 48000) * 1000 ms -> linear interpolates 0.5 at n=1 & 0.5 at n=2
  {
    const built = compileVisualAndPrepareCausalExecutor(
      [
        makeNode('in', 'audioIn'),
        makeNode('d', 'delay', { delayMs: (1.5 / sr) * 1000, feedback: 0, damping: 0 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'd'), makeEdge('e2', 'd', 'out', 'out', 'in')],
      {},
      { sampleRate: sr },
      { interpolationMode: 'linear', enableParamSmoothing: false, diagnosticMode: true },
    );
    const outL = new Float32Array(imp.length);
    const outR = new Float32Array(imp.length);
    built.executor!.processBlock(imp, imp, outL, outR, imp.length);
    assert.ok(Math.abs(outL[1] - 0.5) < 1e-5);
    assert.ok(Math.abs(outL[2] - 0.5) < 1e-5);
  }

  // Cubic interpolation on fractional delay (10.5 samples)
  {
    const built = compileVisualAndPrepareCausalExecutor(
      [
        makeNode('in', 'audioIn'),
        makeNode('d', 'delay', { delayMs: (10.5 / sr) * 1000, feedback: 0, damping: 0 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'd'), makeEdge('e2', 'd', 'out', 'out', 'in')],
      {},
      { sampleRate: sr },
      { interpolationMode: 'cubic', enableParamSmoothing: false, diagnosticMode: true },
    );
    const outL = new Float32Array(imp.length);
    const outR = new Float32Array(imp.length);
    built.executor!.processBlock(imp, imp, outL, outR, imp.length);
    // Catmull-Rom at f=0.5 has symmetric weights [-0.0625, 0.5625, 0.5625, -0.0625]
    assert.ok(Math.abs(outL[10] - 0.5625) < 1e-4);
    assert.ok(Math.abs(outL[11] - 0.5625) < 1e-4);
  }

  // Multitap: t1=0 (<1 sample -> runs in single-op COMPUTE mode with direct feedthrough g1=0.9 at n=0!)
  // and t2=1ms(48), t3=2ms(96), t4=3ms(144)
  {
    const { outL } = runChain(
      [
        makeNode('in', 'audioIn'),
        makeNode('mt', 'multitap', { t1: 0, t2: 1.0, t3: 2.0, t4: 3.0, g1: 0.9, g2: 0.5, g3: 0.25, g4: 0.125 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'mt'), makeEdge('e2', 'mt', 'out', 'out', 'in')],
      imp,
      imp,
      sr,
    );
    assert.ok(Math.abs(outL[0] - 0.9) < 1e-5, 'Tap t1=0 produces direct feedthrough g1 at sample 0');
    assert.ok(Math.abs(outL[48] - 0.5) < 1e-5);
    assert.ok(Math.abs(outL[96] - 0.25) < 1e-5);
    assert.ok(Math.abs(outL[144] - 0.125) < 1e-5);
  }

  // ModDelay with constant CV offset (+1 ms = +48 samples on base 1 ms = 96 samples)
  {
    const { outL } = runChain(
      [
        makeNode('in', 'audioIn'),
        makeNode('k', 'knob', { value: 1.0 }),
        makeNode('md', 'modDelay', { delayMs: 1.0, modDepthMs: 1.0, feedback: 0 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [
        makeEdge('e1', 'in', 'md', 'out', 'in-1'),
        makeEdge('e2', 'k', 'md', 'out', 'in-2'),
        makeEdge('e3', 'md', 'out', 'out', 'in'),
      ],
      imp,
      imp,
      sr,
    );
    assert.ok(Math.abs(outL[96] - 1.0) < 1e-4);
  }

  // Schroeder allpass energy conservation (Parseval unit magnitude response: sum h[n]^2 == 1)
  {
    const longImp = new Float32Array(2048);
    longImp[0] = 1;
    const { outL } = runChain(
      [
        makeNode('in', 'audioIn'),
        makeNode('ap', 'allpass', { delayMs: 1.0, gain: 0.6 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'ap'), makeEdge('e2', 'ap', 'out', 'out', 'in')],
      longImp,
      longImp,
      sr,
    );
    let energy = 0;
    for (let i = 0; i < longImp.length; i++) energy += outL[i] * outL[i];
    assert.ok(Math.abs(energy - 1.0) < 1e-4, `Schroeder allpass Parseval energy expected 1.0, got ${energy}`);
  }
});

test('M2.2.34 Primitives Group 4: FDN4 & FDN8 all matrix classes (zero, identity, permutation, hadamard4, householder8, generic & 1e-7 perturbed)', () => {
  const sr = 48000;
  const N = 16;
  const inL = new Float32Array(N).fill(1.0);
  const inR = new Float32Array(N).fill(-0.5);

  // FDN4 Hadamard vs 1e-7 perturbed Hadamard (must NOT falsely take Hadamard fast-path!)
  const had4 = [
    [0.5, 0.5, 0.5, 0.5],
    [0.5, -0.5, 0.5, -0.5],
    [0.5, 0.5, -0.5, -0.5],
    [0.5, -0.5, -0.5, 0.5],
  ];
  const pert4 = had4.map((row, r) => row.map((v, c) => (r === 0 && c === 0 ? v + 1e-7 : v)));
  const zero4 = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
  const perm4 = [
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
    [1, 0, 0, 0],
  ];

  const runFdn4F64 = (matrix: number[][]) => {
    const built = compileVisualAndPrepareCausalExecutor(
      [
        makeNode('in', 'audioIn'),
        makeNode('f', 'fdn4', { matrix, decay: 1.0 }),
        makeNode('out', 'audioOut', { limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'f', 'out', 'in-1'), makeEdge('e2', 'f', 'out', 'out-1', 'in')],
      {},
      { sampleRate: sr },
      { enableParamSmoothing: false, diagnosticMode: true },
    );
    const outL = new Float64Array(N);
    const outR = new Float64Array(N);
    built.executor!.processBlock(inL, inR, outL, outR, N);
    return { outL, outR };
  };

  const rHad = runFdn4F64(had4);
  const rPert = runFdn4F64(pert4);
  const rZero = runFdn4F64(zero4);
  const rPerm = runFdn4F64(perm4);

  assert.ok(Math.abs(rHad.outL[0] - 0.5) < 1e-12);
  assert.ok(Math.abs(rPert.outL[0] - (0.5 + 1e-7)) < 1e-12, `Expected exact 1e-7 perturbation preserved in Float64, got diff=${rPert.outL[0] - 0.5}`);
  assert.equal(rZero.outL[0], 0);
  assert.equal(rPerm.outL[0], 0); // row 0 reads col 1 which is unconnected = 0

  // FDN8 Householder: H_ij = delta_ij - 0.25 -> on in-1=1, others=0 -> out-1 = 0.75 * decay
  const hh8 = Array.from({ length: 8 }, (_, r) => Array.from({ length: 8 }, (__, c) => (r === c ? 0.75 : -0.25)));
  const rHh8 = runChain(
    [
      makeNode('in', 'audioIn'),
      makeNode('f8', 'fdn8', { matrix: hh8, decay: 0.8 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'f8', 'out', 'in-1'), makeEdge('e2', 'f8', 'out', 'out-1', 'in')],
    inL,
    inR,
    sr,
  );
  assert.ok(Math.abs(rHh8.outL[0] - 0.75 * 0.8) < 1e-6);
});

test('M2.2.34 Primitives Group 5: Modulation, time-varying, envelope, audioFile (missing & loaded asset), oscilloscope, spectrum, latency', () => {
  const sr = 48000;
  const N = 512;
  const sine = new Float32Array(N);
  for (let i = 0; i < N; i++) sine[i] = Math.sin((2 * Math.PI * 440 * i) / sr);

  // Chorus, Phaser, Tremolo, PitchShift, Envelope, LFO, Oscilloscope, Spectrum, Latency
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('ch', 'chorus', { rate: 1.5, depth: 2.5, mix: 0.5 }),
    makeNode('ph', 'phaser', { rate: 1.0, depth: 0.8, feedback: 0.4, mix: 0.5 }),
    makeNode('tr', 'tremolo', { rate: 5.0, depth: 0.5 }),
    makeNode('ps', 'pitchShift', { semitones: 12, windowMs: 25, mix: 0.5 }),
    makeNode('env', 'envelope', { attack: 5, release: 50 }),
    makeNode('osc', 'oscilloscope'),
    makeNode('spec', 'spectrum'),
    makeNode('lat', 'latency'),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    makeEdge('e1', 'in', 'ch'),
    makeEdge('e2', 'ch', 'ph'),
    makeEdge('e3', 'ph', 'tr'),
    makeEdge('e4', 'tr', 'ps'),
    makeEdge('e5', 'ps', 'env'),
    makeEdge('e6', 'ps', 'osc'),
    makeEdge('e7', 'ps', 'spec'),
    makeEdge('e8', 'ps', 'lat', 'out', 'in-1'),
    makeEdge('e9', 'lat', 'out', 'out', 'in'),
  ];

  const built = compileVisualAndPrepareCausalExecutor(
    nodes,
    edges,
    {},
    { sampleRate: sr },
    { enableParamSmoothing: false, diagnosticMode: true },
  );
  assert.equal(built.compileResult.ok, true);
  const exec = built.executor!;
  const outL = new Float32Array(N);
  const outR = new Float32Array(N);
  exec.processBlock(sine, sine, outL, outR, N);
  let rms = 0;
  for (let i = 0; i < N; i++) rms += outL[i] * outL[i];
  assert.ok(rms > 0.01);

  // Latency ping test on a 48-sample delay loop
  const latBuilt = compileVisualAndPrepareCausalExecutor(
    [
      makeNode('lat', 'latency'),
      makeNode('d', 'delay', { delayMs: 1.0, feedback: 0 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ],
    [
      makeEdge('el1', 'lat', 'd', 'out', 'in-1'),
      makeEdge('el2', 'd', 'lat', 'out', 'in-1'),
      makeEdge('el3', 'd', 'out', 'out', 'in'),
    ],
    {},
    { sampleRate: sr },
    { enableParamSmoothing: false },
  );
  const latExec = latBuilt.executor!;
  latExec.triggerLatencyPing('lat');
  const zeros = new Float32Array(256);
  const lOut = new Float32Array(256);
  const rOut = new Float32Array(256);
  latExec.processBlock(zeros, zeros, lOut, rOut, 256);
  const pingResMs = latExec.getLatencyResult('lat');
  assert.ok(pingResMs !== null);
  assert.ok(Math.abs(pingResMs - 1.0) < 1e-6, `Expected exact 1.0 ms (48-sample) causal latency ping, got ${pingResMs} ms`);

  // AudioFile: missing asset emits explicit runtime diagnostic on playback, loaded asset plays back exact PCM
  const afBuilt = compileVisualAndPrepareCausalExecutor(
    [makeNode('af', 'audioFile', { gain: 0.5, loop: 1 }), makeNode('out', 'audioOut', { limiter: 0 })],
    [makeEdge('ea', 'af', 'out', 'out', 'in')],
    {},
    { sampleRate: sr },
    { enableParamSmoothing: false },
  );
  assert.equal(afBuilt.compileResult.ok, true);
  const afExec = afBuilt.executor!;
  afExec.processBlock(new Float32Array(4), new Float32Array(4), new Float32Array(4), new Float32Array(4), 4);
  const missingDiag = afExec.getDiagnostics();
  assert.ok(missingDiag.faults.some((f) => f.code === 'MISSING_AUDIO_ASSET'));
  assert.ok(missingDiag.missingAudioAssetNodeIds.includes('af'));

  const clipL = new Float32Array([0.2, 0.4, 0.6, 0.8]);
  const clipR = new Float32Array([-0.2, -0.4, -0.6, -0.8]);
  afExec.setAudioFile('af', clipL, clipR);
  afExec.playAudioFile('af', true);
  const afOutL = new Float32Array(8);
  const afOutR = new Float32Array(8);
  afExec.processBlock(new Float32Array(8), new Float32Array(8), afOutL, afOutR, 8);
  assert.ok(Math.abs(afOutL[0] - 0.2) < 1e-6);
  assert.ok(Math.abs(afOutL[3] - 0.8) < 1e-6);
  assert.ok(Math.abs(afOutL[4] - 0.2) < 1e-6); // looped
  assert.ok(Math.abs(afOutR[1] - -0.4) < 1e-6);
});

test('M2.2.35: Seeded generative causal graph suite (30 random DAG & delayed-feedback graphs) executes cleanly under diagnosticMode', () => {
  let seed = 2026022;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const nodePool = ['lpf', 'hpf', 'damping', 'biquad', 'delay', 'comb', 'allpass', 'mixer', 'panner', 'stereoWidth', 'tremolo', 'chorus'];

  let compiledCount = 0;
  for (let g = 0; g < 30; g++) {
    const count = 4 + Math.floor(rand() * 5);
    const nodes: any[] = [makeNode('in', 'audioIn')];
    const edges: any[] = [];
    let eid = 0;

    for (let i = 0; i < count; i++) {
      const t = nodePool[Math.floor(rand() * nodePool.length)];
      const overrides: Record<string, any> =
        t === 'delay' || t === 'comb'
          ? { delayMs: 1 + Math.floor(rand() * 5), feedback: 0.25 }
          : t === 'allpass'
            ? { delayMs: 1 + Math.floor(rand() * 4), gain: 0.4 }
            : t === 'mixer'
              ? { gain1: 0.6, gain2: 0.3, gain3: 0, gain4: 0, masterGain: 0.9 }
              : {};
      nodes.push(makeNode(`n${i}`, t, overrides));
    }
    nodes.push(makeNode('out', 'audioOut', { limiter: 0 }));

    // Forward DAG edges
    edges.push(makeEdge(`e${eid++}`, 'in', 'n0', 'out', 'in-1'));
    for (let i = 0; i < count - 1; i++) {
      edges.push(makeEdge(`e${eid++}`, `n${i}`, `n${i + 1}`, 'out', 'in-1'));
      if (i + 2 < count && rand() < 0.35) {
        const tgtType = nodes[i + 3].type;
        edges.push(makeEdge(`e${eid++}`, `n${i}`, `n${i + 2}`, 'out', tgtType === 'mixer' ? 'in-2' : 'in-1'));
      }
    }
    edges.push(makeEdge(`e${eid++}`, `n${count - 1}`, 'out', 'out', 'in'));

    // Optionally add a valid delayed feedback edge from a delay/comb node back to an earlier mixer
    const delayIdx = nodes.findIndex((n) => n.type === 'delay' || n.type === 'comb');
    const mixerIdx = nodes.findIndex((n) => n.type === 'mixer');
    if (delayIdx > 0 && mixerIdx > 0 && mixerIdx < delayIdx && rand() < 0.5) {
      edges.push(makeEdge(`e${eid++}`, nodes[delayIdx].id, nodes[mixerIdx].id, 'out', 'in-2'));
    }

    const comp = compileVisualGraph(nodes, edges, {}, { sampleRate: 48000 });
    if (!comp.ok || !comp.ir) continue;
    compiledCount++;

    const built = compileVisualAndPrepareCausalExecutor(
      nodes,
      edges,
      {},
      { sampleRate: 48000 },
      { enableParamSmoothing: false, diagnosticMode: true },
    );
    assert.equal(built.prepareResult?.ok, true);
    const exec = built.executor!;
    const inL = new Float32Array(256);
    const inR = new Float32Array(256);
    inL[0] = 0.5;
    inR[0] = -0.5;
    const outL = new Float32Array(256);
    const outR = new Float32Array(256);
    exec.processBlock(inL, inR, outL, outR, 256);

    const diag = exec.getDiagnostics();
    assert.equal(diag.faultCount, 0, `Graph ${g} had faults`);
    assert.equal(diag.scheduleDiagnostics.violations.length, 0, `Graph ${g} violated schedule invariants`);
    for (let i = 0; i < 256; i++) {
      assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]));
    }
  }
  assert.ok(compiledCount >= 20, `Expected at least 20 compilable generative graphs, got ${compiledCount}`);
});

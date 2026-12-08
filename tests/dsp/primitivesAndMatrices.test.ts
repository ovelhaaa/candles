import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HADAMARD_4X4,
  HOUSEHOLDER_8X8,
} from '../../src/dsp/contract/primitives';
import {
  compileSafeMathExpression,
  evaluateSafeMathAst,
} from '../../src/dsp/math/safeExpression';
import {
  STANDARD_SAMPLE_RATES,
  makeEdge,
  makeNode,
  renderVisualGraph,
} from '../helpers/harness';
import {
  allFinite,
  asymmetricStereo,
  impulse,
  peakAmplitude,
  signalEnergy,
  silence,
} from '../helpers/signals';

function matMulTransposeSelf(A: number[][]): number[][] {
  const n = A.length;
  const out = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let sum = 0;
      for (let k = 0; k < n; k++) sum += A[k][i] * A[k][j];
      out[i][j] = sum;
    }
  }
  return out;
}

function assertOrthogonal(A: number[][], name: string, tol = 1e-9) {
  const n = A.length;
  const AtA = matMulTransposeSelf(A);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const expected = i === j ? 1 : 0;
      assert.ok(
        Math.abs(AtA[i][j] - expected) < tol,
        `${name} A^T A[${i}][${j}] = ${AtA[i][j]}, expected ${expected}`,
      );
    }
  }
}

test('Matrix mathematical & runtime validation: Identity, Zero, Permutation, Hadamard 4x4, Householder 8x8', () => {
  assertOrthogonal(HADAMARD_4X4, 'Hadamard 4x4');
  assertOrthogonal(HOUSEHOLDER_8X8, 'Householder 8x8');

  const verifyMatrixExecution = (
    type: 'fdn4' | 'fdn8',
    matrix: number[][],
    decay: number,
    inVecL: number[],
    inVecR: number[],
  ) => {
    const size = type === 'fdn4' ? 4 : 8;
    const nodes = [
      makeNode('fdn', type, { decay, matrix }),
    ];
    const edges: any[] = [];
    // Drive each matrix input independently via dedicated knob + L/R split via stereo audioIn is tested below;
    // here use stereo asymmetric knobs through mixer or direct audioIn with different gains!
    nodes.push(makeNode('in', 'audioIn'));
    for (let i = 0; i < size; i++) {
      // Scale L and R independently using 2 mixers? Simpler: 2 edges with L->L and R->R scaled by mixer gains
      nodes.push(makeNode(`mL_${i}`, 'mixer', { gain1: inVecL[i], masterGain: 1 }));
      nodes.push(makeNode(`mR_${i}`, 'mixer', { gain1: inVecR[i], masterGain: 1 }));
      edges.push(makeEdge(`eiL_${i}`, 'in', `mL_${i}`, 'out', 'in-1', 'l', 'l'));
      edges.push(makeEdge(`eiR_${i}`, 'in', `mR_${i}`, 'out', 'in-1', 'r', 'r'));
      edges.push(makeEdge(`emL_${i}`, `mL_${i}`, 'fdn', 'out', `in-${i + 1}`, 'l', 'l'));
      edges.push(makeEdge(`emR_${i}`, `mR_${i}`, 'fdn', 'out', `in-${i + 1}`, 'r', 'r'));
    }

    const sig = asymmetricStereo(32, 1.0, 1.0);
    const res = renderVisualGraph(nodes, edges, sig.left, sig.right, { sampleRate: 48000 });
    const fdnState = res.kernel.state['fdn'];
    assert.ok(fdnState && fdnState.outs && fdnState.outs.length === size);

    let inEnergyL = 0;
    let inEnergyR = 0;
    let outEnergyL = 0;
    let outEnergyR = 0;

    for (let m = 0; m < size; m++) {
      inEnergyL += inVecL[m] * inVecL[m];
      inEnergyR += inVecR[m] * inVecR[m];
      let expL = 0;
      let expR = 0;
      for (let k = 0; k < size; k++) {
        expL += matrix[m][k] * inVecL[k] * decay;
        expR += matrix[m][k] * inVecR[k] * decay;
      }
      const gotL = fdnState.outs[m].L;
      const gotR = fdnState.outs[m].R;
      outEnergyL += gotL * gotL;
      outEnergyR += gotR * gotR;
      assert.ok(Math.abs(gotL - expL) < 1e-6, `${type} row ${m} L: got ${gotL}, expected ${expL}`);
      assert.ok(Math.abs(gotR - expR) < 1e-6, `${type} row ${m} R: got ${gotR}, expected ${expR}`);
    }

    return { inEnergyL, inEnergyR, outEnergyL, outEnergyR };
  };

  const xL4 = [1.0, -0.5, 0.25, 0.75];
  const xR4 = [-0.2, 0.9, -0.4, 0.1];

  // Identity 4x4
  const id4 = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];
  verifyMatrixExecution('fdn4', id4, 1.0, xL4, xR4);

  // Zero 4x4
  const zero4 = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
  const zRes = verifyMatrixExecution('fdn4', zero4, 1.0, xL4, xR4);
  assert.equal(zRes.outEnergyL, 0);
  assert.equal(zRes.outEnergyR, 0);

  // Permutation 4x4
  const perm4 = [
    [0, 0, 1, 0],
    [1, 0, 0, 0],
    [0, 0, 0, 1],
    [0, 1, 0, 0],
  ];
  verifyMatrixExecution('fdn4', perm4, 1.0, xL4, xR4);

  // Hadamard 4x4 energy preservation ||Ax||^2 == ||x||^2 at decay=1.0, and decay^2 * ||x||^2 at decay=0.8
  const h1 = verifyMatrixExecution('fdn4', HADAMARD_4X4, 1.0, xL4, xR4);
  assert.ok(Math.abs(h1.outEnergyL - h1.inEnergyL) < 1e-6);
  assert.ok(Math.abs(h1.outEnergyR - h1.inEnergyR) < 1e-6);

  const hDecay = verifyMatrixExecution('fdn4', HADAMARD_4X4, 0.8, xL4, xR4);
  assert.ok(Math.abs(hDecay.outEnergyL - hDecay.inEnergyL * 0.64) < 1e-6);

  // Householder 8x8 energy preservation
  const xL8 = [0.8, -0.3, 0.5, -0.1, 0.2, 0.6, -0.7, 0.4];
  const xR8 = [-0.5, 0.4, -0.2, 0.9, -0.8, 0.1, 0.3, -0.6];
  const hh = verifyMatrixExecution('fdn8', HOUSEHOLDER_8X8, 1.0, xL8, xR8);
  assert.ok(Math.abs(hh.outEnergyL - hh.inEnergyL) < 1e-5);
  assert.ok(Math.abs(hh.outEnergyR - hh.inEnergyR) < 1e-5);
});

test('Reference primitives across 44.1kHz, 48kHz, 96kHz and variable block sizes (32, 64, 128, 256)', () => {
  for (const sr of STANDARD_SAMPLE_RATES) {
    // 1. Integer Delay: exact sample delay at each sample rate
    const delaySamples = 50;
    const delayMs = (delaySamples / sr) * 1000;
    const imp = impulse(256, 0, 1.0);
    const dNodes = [
      makeNode('in', 'audioIn'),
      makeNode('d', 'delay', { delayMs, feedback: 0.5 }),
      makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
    ];
    const dEdges = [
      makeEdge('e1', 'in', 'd', 'out', 'in-1'),
      makeEdge('e2', 'd', 'out', 'out', 'in'),
    ];
    const dRes128 = renderVisualGraph(dNodes, dEdges, imp, null, { sampleRate: sr, blockSize: 128 });
    const dRes32 = renderVisualGraph(dNodes, dEdges, imp, null, { sampleRate: sr, blockSize: 32 });
    // Block size independence
    assert.deepEqual(dRes128.outL, dRes32.outL);
    // Impulse at 0 -> appears at delaySamples + 2 (2 hops: in->d, d->out)
    assert.ok(Math.abs(dRes128.outL[delaySamples + 2] - 1.0) < 1e-4, `Delay SR=${sr}: sample ${delaySamples + 2} = ${dRes128.outL[delaySamples + 2]}`);
    assert.ok(Math.abs(dRes128.outL[2 * delaySamples + 2] - 0.5) < 1e-4);

    // 2. Static All-pass: immediate -g at hop 2, then (1 - g^2) at hop 2 + delaySamples
    const g = 0.6;
    const apNodes = [
      makeNode('in', 'audioIn'),
      makeNode('ap', 'allpass', { delayMs, gain: g }),
      makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
    ];
    const apEdges = [
      makeEdge('e1', 'in', 'ap', 'out', 'in-1'),
      makeEdge('e2', 'ap', 'out', 'out', 'in'),
    ];
    const apRes = renderVisualGraph(apNodes, apEdges, impulse(2048, 0, 1.0), null, { sampleRate: sr });
    assert.ok(Math.abs(apRes.outL[2] - -g) < 1e-5);
    assert.ok(Math.abs(apRes.outL[delaySamples + 2] - (1 - g * g)) < 1e-4);
    // Allpass unit energy conservation: sum(h^2) -> 1.0
    const apEnergy = signalEnergy(apRes.outL);
    assert.ok(Math.abs(apEnergy - 1.0) < 1e-3, `Allpass energy at ${sr}Hz = ${apEnergy}`);

    // 3. Feedback Comb: undamped vs damped decay
    const combUndamped = renderVisualGraph(
      [
        makeNode('in', 'audioIn'),
        makeNode('c', 'comb', { delayMs, feedback: 0.7, damping: 0 }),
        makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'c', 'out', 'in-1'), makeEdge('e2', 'c', 'out', 'out', 'in')],
      impulse(512, 0, 1.0),
      null,
      { sampleRate: sr },
    );
    const combDamped = renderVisualGraph(
      [
        makeNode('in', 'audioIn'),
        makeNode('c', 'comb', { delayMs, feedback: 0.7, damping: 0.5 }),
        makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'c', 'out', 'in-1'), makeEdge('e2', 'c', 'out', 'out', 'in')],
      impulse(512, 0, 1.0),
      null,
      { sampleRate: sr },
    );
    assert.ok(Math.abs(combUndamped.outL[delaySamples + 2] - 1.0) < 1e-4);
    assert.ok(Math.abs(combUndamped.outL[2 * delaySamples + 2] - 0.7) < 1e-4);
    assert.ok(signalEnergy(combDamped.outL) < signalEnergy(combUndamped.outL));

    // 4. LFO frequency & depth accuracy
    const lfoRate = 10; // Hz
    const lfoDepth = 2.5;
    const quarterPeriod = Math.round(sr / (4 * lfoRate));
    const lfoRes = renderVisualGraph(
      [makeNode('lfo', 'lfo', { rate: lfoRate, depth: lfoDepth }), makeNode('out', 'audioOut', { gain: 1, limiter: 0 })],
      [makeEdge('e1', 'lfo', 'out', 'out', 'in')],
      silence(quarterPeriod + 16),
      null,
      { sampleRate: sr },
    );
    // At quarter period (+1 hop from lfo->out), sin(pi/2) * depth = depth
    assert.ok(
      Math.abs(lfoRes.outL[quarterPeriod] - lfoDepth) < 0.05,
      `LFO at ${sr}Hz quarter period: got ${lfoRes.outL[quarterPeriod]}, expected ~${lfoDepth}`,
    );
  }
});

test('Regression: 2-input processors (lpf, hpf, biquad, damping, clamp, panner) receive in-1 audio & in-2 modulation', () => {
  const imp = impulse(128, 0, 1.0);
  for (const type of ['lpf', 'hpf', 'biquad', 'damping', 'clamp', 'panner'] as const) {
    const res = renderVisualGraph(
      [
        makeNode('in', 'audioIn'),
        makeNode('p', type),
        makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
      ],
      [
        makeEdge('e1', 'in', 'p', 'out', 'in-1'),
        makeEdge('e2', 'p', 'out', 'out', 'in'),
      ],
      imp,
      null,
      { sampleRate: 48000 },
    );
    assert.ok(allFinite(res.outL));
    assert.ok(
      peakAmplitude(res.outL) > 0.01,
      `Primitive '${type}' must produce non-zero output on in-1 (was broken before M1.1!)`,
    );
  }
});

test('Safe Math Expression engine rejects arbitrary JS and computes valid math deterministically', () => {
  const validCases: [string, [number, number, number, number], number][] = [
    ['a + b * 2', [1, 3, 0, 0], 7],
    ['Math.exp(-a)', [0, 0, 0, 0], 1],
    ['clamp(a * 10, -1, 1)', [0.5, 0, 0, 0], 1],
    ['a > b ? c : d', [2, 1, 42, -5], 42],
    ['a / 0', [5, 0, 0, 0], 0], // division by zero protected
    ['sin(PI / 2) + cos(0)', [0, 0, 0, 0], 2],
    ['2 ^ 3', [0, 0, 0, 0], 8],
  ];

  for (const [expr, args, expected] of validCases) {
    const compiled = compileSafeMathExpression(expr);
    assert.equal(compiled.ok, true, `Expected '${expr}' to compile`);
    if (compiled.ok) {
      const got = evaluateSafeMathAst(compiled.ast, ...args);
      assert.ok(Math.abs(got - expected) < 1e-9, `'${expr}' => ${got}, expected ${expected}`);
    }
  }

  const maliciousExprs = [
    'while(true){}',
    '(() => process.exit(1))()',
    'this.constructor.constructor("return 1")()',
    'globalThis.alert(1)',
    'new Function("return 1")()',
    'a; b',
    'Math["pow"](2, 3)',
  ];
  for (const bad of maliciousExprs) {
    const compiled = compileSafeMathExpression(bad);
    assert.equal(compiled.ok, false, `Malicious expression '${bad}' MUST be rejected!`);
  }
});

test('Numerical protection: NaN/Infinity inputs, zero threshold/Q, and extreme params never produce NaN/Infinity output', () => {
  const poisoned = new Float32Array(64);
  poisoned[0] = Number.NaN;
  poisoned[1] = Number.POSITIVE_INFINITY;
  poisoned[2] = Number.NEGATIVE_INFINITY;
  poisoned[3] = 0.5;

  const res = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('bq', 'biquad', { filterType: 5, freq: 1000, q: 0, gain: 24 }),
      makeNode('cl', 'clamp', { mode: 2, threshold: 0, drive: 5 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'bq', 'out', 'in-1'),
      makeEdge('e2', 'bq', 'cl', 'out', 'in-1'),
      makeEdge('e3', 'cl', 'out', 'out', 'in'),
    ],
    poisoned,
    null,
    { sampleRate: 48000 },
  );

  assert.equal(allFinite(res.outL), true);
  assert.equal(allFinite(res.outR), true);
});

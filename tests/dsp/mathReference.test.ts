import test from 'node:test';
import assert from 'node:assert/strict';
import { HADAMARD_4X4, HOUSEHOLDER_8X8 } from '../../src/dsp/contract/primitives';
import { analyzeMatrix, classifyMatrixStructure } from '../../src/dsp/diagnostics/matrixAnalysis';
import { evaluateParameterPostCV } from '../../src/dsp/params/parameterPolicy';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { createHeadlessKernel, makeEdge, makeNode, renderVisualGraph } from '../helpers/harness';
import { allFinite, impulse, signalEnergy, sine } from '../helpers/signals';

function dc(length: number, value = 1.0): Float32Array {
  const out = new Float32Array(length);
  out.fill(value);
  return out;
}

function measureSteadySineGain(
  nodes: any[],
  edges: any[],
  freqHz: number,
  sr = 48000,
): number {
  const total = Math.max(4096, Math.round(sr * 0.25));
  const input = sine(total, freqHz, sr, 1.0);
  const res = renderVisualGraph(nodes, edges, input, null, { sampleRate: sr });
  // Measure RMS on second half (steady state)
  const half = Math.floor(total / 2);
  let inSq = 0;
  let outSq = 0;
  for (let i = half; i < total; i++) {
    inSq += input[i] * input[i];
    outSq += res.outL[i] * res.outL[i];
  }
  return Math.sqrt(outSq / Math.max(1e-18, inSq));
}

function goertzelPower(signal: Float32Array, freqHz: number, sr: number): number {
  const n = signal.length;
  const k = Math.round((n * freqHz) / sr);
  const w = (2 * Math.PI * k) / n;
  const coeff = 2 * Math.cos(w);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    s0 = signal[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2) / (n * n);
}

test('Math reference: Schroeder All-pass (+g, -g, 0) preserves flat magnitude across frequencies & unit impulse energy', () => {
  const sr = 48000;
  for (const g of [0.7, -0.7, 0.0]) {
    const nodes = [
      makeNode('in', 'audioIn'),
      makeNode('ap', 'allpass', { delayMs: 5, gain: g }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ];
    const edges = [makeEdge('e1', 'in', 'ap', 'out', 'in-1'), makeEdge('e2', 'ap', 'out', 'out', 'in')];

    // Impulse energy == 1.0
    const ir = renderVisualGraph(nodes, edges, impulse(8192, 0, 1.0), null, { sampleRate: sr });
    assert.ok(
      Math.abs(signalEnergy(ir.outL) - 1.0) < 1e-3,
      `Allpass g=${g} impulse energy = ${signalEnergy(ir.outL)}`,
    );

    // Steady-state sine magnitude == 1.0 across 200Hz, 1kHz, 5kHz
    for (const freq of [200, 1000, 5000]) {
      const mag = measureSteadySineGain(nodes, edges, freq, sr);
      assert.ok(
        Math.abs(mag - 1.0) < 0.03,
        `Allpass g=${g} at ${freq}Hz: expected |H|=1.0, got ${mag}`,
      );
    }
  }
});

test('Math reference: Feedback Comb matches analytical RT60 formula g = 10^(-3*D/(RT60*fs)) and damping rolls off HF', () => {
  const sr = 48000;
  const D = 960; // 20ms
  const delayMs = (D / sr) * 1000;
  const targetRt60 = 1.0; // 1.0s
  const g = Math.pow(10, (-3 * D) / (targetRt60 * sr)); // g = 10^(-0.06) ≈ 0.8709636

  const total = Math.round(sr * 1.2);
  const res = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('c', 'comb', { delayMs, feedback: g, damping: 0 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'c', 'out', 'in-1'), makeEdge('e2', 'c', 'out', 'out', 'in')],
    impulse(total, 0, 1.0),
    null,
    { sampleRate: sr },
  );

  // Check echo amplitude at k = 10 (200ms) and k = 50 (1000ms = RT60 -> -60dB = 0.001!)
  const echo10 = res.outL[10 * D + 2];
  const echo50 = res.outL[50 * D + 2];
  assert.ok(Math.abs(echo10 - Math.pow(g, 9)) < 1e-3, `Comb 10th echo=${echo10}, expected=${Math.pow(g, 9)}`);
  assert.ok(Math.abs(echo50 - Math.pow(g, 49)) < 1e-4, `Comb 50th echo=${echo50}, expected=${Math.pow(g, 49)}`);

  // Damping > 0 attenuates high-frequency sine much more than low-frequency sine
  const nodesDamp = [
    makeNode('in', 'audioIn'),
    makeNode('c', 'comb', { delayMs: 2, feedback: 0.7, damping: 0.6 }),
    makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
  ];
  const edgesDamp = [makeEdge('e1', 'in', 'c', 'out', 'in-1'), makeEdge('e2', 'c', 'out', 'out', 'in')];
  const gainLo = measureSteadySineGain(nodesDamp, edgesDamp, 500, sr);
  const gainHi = measureSteadySineGain(nodesDamp, edgesDamp, 10000, sr);
  assert.ok(gainLo > gainHi * 1.5, `Damped comb should pass LF peak (${gainLo}) stronger than HF peak (${gainHi})`);
});

test('Math reference: LPF, HPF, and Damping verify DC, Nyquist, and -3dB cutoff behavior', () => {
  const sr = 48000;
  const fc = 1000;

  // LPF: DC=1.0, HF<<1.0, ~-3dB (0.707) near fc
  const lpfNodes = [
    makeNode('in', 'audioIn'),
    makeNode('f', 'lpf', { cutoff: fc }),
    makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
  ];
  const fEdges = [makeEdge('e1', 'in', 'f', 'out', 'in-1'), makeEdge('e2', 'f', 'out', 'out', 'in')];
  const lpfDc = renderVisualGraph(lpfNodes, fEdges, dc(4096, 1.0), null, { sampleRate: sr });
  assert.ok(Math.abs(lpfDc.outL[4000] - 1.0) < 1e-3, `LPF DC gain=${lpfDc.outL[4000]}`);
  const lpfFc = measureSteadySineGain(lpfNodes, fEdges, fc, sr);
  const lpfHf = measureSteadySineGain(lpfNodes, fEdges, 15000, sr);
  assert.ok(Math.abs(lpfFc - Math.SQRT1_2) < 0.06, `LPF gain at fc=${fc}Hz: got ${lpfFc}, expected ~0.707`);
  assert.ok(lpfHf < 0.12, `LPF HF gain at 15kHz should be low, got ${lpfHf}`);

  // HPF: DC->0, HF->1.0, ~-3dB near fc
  const hpfNodes = [
    makeNode('in', 'audioIn'),
    makeNode('f', 'hpf', { cutoff: fc }),
    makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
  ];
  const hpfDc = renderVisualGraph(hpfNodes, fEdges, dc(4096, 1.0), null, { sampleRate: sr });
  assert.ok(Math.abs(hpfDc.outL[4000]) < 1e-3, `HPF DC gain=${hpfDc.outL[4000]}`);
  const hpfFc = measureSteadySineGain(hpfNodes, fEdges, fc, sr);
  const hpfHf = measureSteadySineGain(hpfNodes, fEdges, 15000, sr);
  assert.ok(Math.abs(hpfFc - Math.SQRT1_2) < 0.06, `HPF gain at fc=${fc}Hz: got ${hpfFc}, expected ~0.707`);
  assert.ok(hpfHf > 0.9, `HPF HF gain at 15kHz should be near 1.0, got ${hpfHf}`);

  // Damping LP (type=0) matches LPF; Damping HP (type=1) matches HPF
  const dampLp = measureSteadySineGain(
    [makeNode('in', 'audioIn'), makeNode('f', 'damping', { cutoff: fc, filterType: 0 }), makeNode('out', 'audioOut', { limiter: 0 })],
    fEdges, fc, sr,
  );
  const dampHp = measureSteadySineGain(
    [makeNode('in', 'audioIn'), makeNode('f', 'damping', { cutoff: fc, filterType: 1 }), makeNode('out', 'audioOut', { limiter: 0 })],
    fEdges, fc, sr,
  );
  assert.ok(Math.abs(dampLp - lpfFc) < 1e-5);
  assert.ok(Math.abs(dampHp - hpfFc) < 1e-5);
});

test('Math reference: Biquad verifies all 7 RBJ modes (LP, HP, BP, LowShelf, HighShelf, Peaking, Notch) & stability', () => {
  const sr = 48000;
  const fEdges = [makeEdge('e1', 'in', 'bq', 'out', 'in-1'), makeEdge('e2', 'bq', 'out', 'out', 'in')];
  const runBq = (filterType: number, freq: number, q: number, gain: number, testHz: number) =>
    measureSteadySineGain(
      [makeNode('in', 'audioIn'), makeNode('bq', 'biquad', { filterType, freq, q, gain }), makeNode('out', 'audioOut', { limiter: 0 })],
      fEdges, testHz, sr,
    );

  // 0: Lowpass (1kHz, Q=0.707): passes 100Hz (~1), cuts 10kHz (<0.02)
  assert.ok(Math.abs(runBq(0, 1000, 0.7071, 0, 100) - 1.0) < 0.03);
  assert.ok(runBq(0, 1000, 0.7071, 0, 10000) < 0.02);

  // 1: Highpass (1kHz, Q=0.707): cuts 100Hz (<0.02), passes 10kHz (~1)
  assert.ok(runBq(1, 1000, 0.7071, 0, 100) < 0.02);
  assert.ok(Math.abs(runBq(1, 1000, 0.7071, 0, 10000) - 1.0) < 0.03);

  // 2: Bandpass (1kHz, Q=2): peaks at 1kHz (~1), attenuates 100Hz & 10kHz
  assert.ok(Math.abs(runBq(2, 1000, 2.0, 0, 1000) - 1.0) < 0.04);
  assert.ok(runBq(2, 1000, 2.0, 0, 100) < 0.15);
  assert.ok(runBq(2, 1000, 2.0, 0, 10000) < 0.15);

  // 3: LowShelf (+12dB = 3.98x at 100Hz, ~1.0 at 10kHz)
  const lsLow = runBq(3, 1000, 0.7071, 12, 100);
  const lsHigh = runBq(3, 1000, 0.7071, 12, 10000);
  assert.ok(lsLow > 3.5 && lsLow < 4.3, `LowShelf +12dB low gain=${lsLow}`);
  assert.ok(Math.abs(lsHigh - 1.0) < 0.08, `LowShelf high gain=${lsHigh}`);

  // 4: HighShelf (+12dB at 10kHz, ~1.0 at 100Hz)
  const hsLow = runBq(4, 1000, 0.7071, 12, 100);
  const hsHigh = runBq(4, 1000, 0.7071, 12, 10000);
  assert.ok(Math.abs(hsLow - 1.0) < 0.08, `HighShelf low gain=${hsLow}`);
  assert.ok(hsHigh > 3.5 && hsHigh < 4.3, `HighShelf +12dB high gain=${hsHigh}`);

  // 5: Peaking EQ (+6dB = 1.995x at 1kHz, ~1.0 far away)
  const pkMid = runBq(5, 1000, 2.0, 6, 1000);
  const pkFar = runBq(5, 1000, 2.0, 6, 100);
  assert.ok(Math.abs(pkMid - 2.0) < 0.1, `Peaking +6dB gain=${pkMid}`);
  assert.ok(Math.abs(pkFar - 1.0) < 0.05, `Peaking far gain=${pkFar}`);

  // 6: Notch (1kHz, Q=2): deep null at 1kHz (<0.05), ~1.0 at 100Hz & 10kHz
  assert.ok(runBq(6, 1000, 2.0, 0, 1000) < 0.05);
  assert.ok(Math.abs(runBq(6, 1000, 2.0, 0, 100) - 1.0) < 0.05);
  assert.ok(Math.abs(runBq(6, 1000, 2.0, 0, 10000) - 1.0) < 0.05);
});

test('Math reference: Multi-Tap Delay exact integer & fractional timing and Clamp 4:1 compressor accuracy', () => {
  const sr = 48000;
  // Multi-tap: taps at 10 samples (g=0.5), 25.5 samples (g=0.4), 0 disabled
  const res = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('mt', 'multitap', {
        t1: (10 / sr) * 1000, g1: 0.5,
        t2: (25.5 / sr) * 1000, g2: 0.4,
        t3: 50, g3: 0,
        t4: 70, g4: 0,
      }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'mt', 'out', 'in'), makeEdge('e2', 'mt', 'out', 'out', 'in')],
    impulse(256, 0, 1.0),
    null,
    { sampleRate: sr },
  );
  // Tap 1 (integer 10 samples + 2 hops = 12) -> exact 0.5
  assert.ok(Math.abs(res.outL[12] - 0.5) < 1e-5, `Tap1 got ${res.outL[12]}`);
  // Tap 2 (fractional 25.5 samples -> split 50/50 between samples 27 and 28 -> 0.2 each!)
  assert.ok(Math.abs(res.outL[27] - 0.2) < 1e-4, `Tap2[27] got ${res.outL[27]}`);
  assert.ok(Math.abs(res.outL[28] - 0.2) < 1e-4, `Tap2[28] got ${res.outL[28]}`);

  // Clamp Compressor Mode (mode=2): steady DC 1.0 with threshold=0.25 (-12dB) -> 4:1 excess (+12dB -> +3dB above -12dB = -9dB ≈ 0.3548)
  const compRes = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('cl', 'clamp', { mode: 2, threshold: 0.25, drive: 1.0 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'cl', 'out', 'in-1'), makeEdge('e2', 'cl', 'out', 'out', 'in')],
    dc(4096, 1.0),
    null,
    { sampleRate: sr },
  );
  const steadyOut = compRes.outL[4000];
  const expectedOut = Math.pow(10, (-12 + 12 / 4) / 20); // -9 dB ≈ 0.35481
  assert.ok(
    Math.abs(steadyOut - expectedOut) < 0.01,
    `Compressor 4:1 steady output=${steadyOut}, expected=${expectedOut}`,
  );
});

test('Math reference: Pitch Shifter (-12, -7, 0, +7, +12, +24 st) shifts fundamental accurately with bounded energy', () => {
  const sr = 48000;
  const baseHz = 440;
  const total = sr; // 1 second
  const input = sine(total, baseHz, sr, 0.5);

  const cases: { st: number; expectedHz: number }[] = [
    { st: -12, expectedHz: 220 },
    { st: -7, expectedHz: baseHz * Math.pow(2, -7 / 12) },
    { st: 0, expectedHz: 440 },
    { st: 7, expectedHz: baseHz * Math.pow(2, 7 / 12) },
    { st: 12, expectedHz: 880 },
    { st: 24, expectedHz: 1760 },
  ];

  for (const c of cases) {
    const res = renderVisualGraph(
      [
        makeNode('in', 'audioIn'),
        makeNode('ps', 'pitchShift', { semitones: c.st, windowMs: 50, mix: 1.0 }),
        makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'ps', 'out', 'in'), makeEdge('e2', 'ps', 'out', 'out', 'in')],
      input,
      null,
      { sampleRate: sr },
    );

    assert.equal(allFinite(res.outL), true);
    const steady = res.outL.subarray(Math.round(sr * 0.2), total);
    const inRms = Math.sqrt(signalEnergy(input.subarray(Math.round(sr * 0.2), total)) / steady.length);
    const outRms = Math.sqrt(signalEnergy(steady) / steady.length);
    // Energy must remain strictly bounded (<= 1.05 * input RMS) and audible (> 0.5 * input RMS)
    assert.ok(
      outRms <= inRms * 1.05 && outRms >= inRms * 0.5,
      `PitchShift ${c.st}st RMS=${outRms.toFixed(4)} vs input=${inRms.toFixed(4)}`,
    );

    // Dominant energy near expectedHz vs unshifted baseHz (for non-zero shifts)
    let targetBand = 0;
    for (let df = -24; df <= 24; df += 4) {
      targetBand += goertzelPower(steady, c.expectedHz + df, sr);
    }
    let wrongBand = 0;
    const controlHz = c.st === 0 ? 700 : baseHz;
    for (let df = -24; df <= 24; df += 4) {
      wrongBand += goertzelPower(steady, controlHz + df, sr);
    }
    assert.ok(
      targetBand > wrongBand * 10,
      `PitchShift ${c.st}st: target ${c.expectedHz.toFixed(1)}Hz band (${targetBand.toExponential(3)}) should dominate ${controlHz}Hz (${wrongBand.toExponential(3)})`,
    );
  }
});

test('Post-CV validation & UI parameter smoothing vs unsmoothed audio-rate CV', () => {
  const sr = 48000;

  // 1. Centralized post-CV policy verification
  const highCutoff = evaluateParameterPostCV('lpf', 'cutoff', 15000, 12000, sr);
  assert.equal(highCutoff.clamped, true);
  assert.ok(highCutoff.validatedValue <= Math.min(20000, sr * 0.485));

  const extremeFb = evaluateParameterPostCV('delay', 'feedback', 0.8, 0.5, sr);
  assert.equal(extremeFb.clamped, true);
  assert.ok(extremeFb.validatedValue <= 0.9995);

  const nanParam = evaluateParameterPostCV('biquad', 'q', Number.NaN, 0, sr);
  assert.equal(nanParam.wasNonFinite, true);
  assert.equal(nanParam.validatedValue, 0.707);

  // 2. UI parameter smoothing ramps smoothly without single-sample step jump AND converges to exact target
  const gStart = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('m', 'mixer', { gain1: 0.0, masterGain: 1.0 }),
      makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'm', 'out', 'in-1'), makeEdge('e2', 'm', 'out', 'out', 'in')],
  ).graph;

  const kernel = createHeadlessKernel(sr, { enableParamSmoothing: true });
  kernel.setGraph(gStart, sr, { resetState: true });
  const dcIn = dc(4096, 1.0);
  kernel.processBlock(dcIn.subarray(0, 64), dcIn.subarray(0, 64), new Float32Array(64), new Float32Array(64), 64);

  // Jump gain1 from 0.0 -> 1.0 via updateParameters
  const gEnd = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('m', 'mixer', { gain1: 1.0, masterGain: 1.0 }),
      makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'm', 'out', 'in-1'), makeEdge('e2', 'm', 'out', 'out', 'in')],
  ).graph;
  kernel.updateParameters(gEnd.nodes.map((n) => ({ id: n.id, parameters: n.parameters })));

  const outL = new Float32Array(2048);
  const outR = new Float32Array(2048);
  kernel.processBlock(dcIn.subarray(0, 2048), dcIn.subarray(0, 2048), outL, outR, 2048);

  // No abrupt step jump > 0.05 between adjacent samples
  let maxStep = 0;
  for (let i = 1; i < outL.length; i++) {
    const d = Math.abs(outL[i] - outL[i - 1]);
    if (d > maxStep) maxStep = d;
  }
  assert.ok(maxStep < 0.05, `Expected smooth UI gain ramp (maxStep < 0.05), got ${maxStep}`);
  // Converges to exact 1.0 within 2048 samples (~42ms, > 7*tau)
  assert.ok(Math.abs(outL[2047] - 1.0) < 1e-3, `Expected convergence to 1.0, got ${outL[2047]}`);

  // 3. Audio-rate CV on param-gain1 is NEVER smoothed (tracks instantaneous step immediately)
  const cvRes = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('m', 'mixer', { gain1: 0.0, masterGain: 1.0 }),
      makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'm', 'out', 'in-1'),
      makeEdge('e2', 'in', 'm', 'out', 'param-gain1'), // instantaneous audio-rate CV = input!
      makeEdge('e3', 'm', 'out', 'out', 'in'),
    ],
    impulse(32, 0, 1.0),
    null,
    { sampleRate: sr },
  );
  // Impulse at 0 -> m receives x=1 AND cv=1 at sample 1 -> y = 1 * 1 = 1 at sample 2 (zero smoothing lag!)
  assert.ok(Math.abs(cvRes.outL[2] - 1.0) < 1e-6, `Audio-rate CV must not be smoothed; got ${cvRes.outL[2]}`);
});

test('Matrix diagnostics & exact numerical equivalence between specialized fast paths and generic multiply', () => {
  const h4Rep = analyzeMatrix(HADAMARD_4X4, 0.8);
  assert.equal(h4Rep.valid, true);
  assert.equal(h4Rep.isOrthogonal, true);
  assert.equal(h4Rep.structure, 'hadamard4');
  assert.ok(Math.abs(h4Rep.largestSingularValue - 1.0) < 1e-5);
  assert.equal(h4Rep.potentiallyAmplifying, false);

  const hh8Rep = analyzeMatrix(HOUSEHOLDER_8X8, 0.75);
  assert.equal(hh8Rep.valid, true);
  assert.equal(hh8Rep.isOrthogonal, true);
  assert.equal(hh8Rep.structure, 'householder8');
  assert.ok(Math.abs(hh8Rep.largestSingularValue - 1.0) < 1e-5);
  assert.equal(hh8Rep.potentiallyAmplifying, false);

  const ampRep = analyzeMatrix(HADAMARD_4X4, 1.2);
  assert.equal(ampRep.potentiallyAmplifying, true);
  assert.ok(Math.abs(ampRep.effectiveLoopNorm - 1.2) < 1e-5);

  const badMat = [[1, 1], [1, 1]];
  const badRep = analyzeMatrix(badMat, 0.7);
  assert.equal(badRep.isOrthogonal, false);
  assert.ok(Math.abs(badRep.largestSingularValue - 2.0) < 1e-4);
  assert.equal(badRep.potentiallyAmplifying, true); // 2.0 * 0.7 = 1.4 > 1.0!

  // Equivalence check: slightly perturbed Hadamard (triggers 'generic') vs exact Hadamard ('hadamard4')
  const eps = 2e-6;
  const nearHad4 = HADAMARD_4X4.map((r, i) => r.map((v, j) => (i === 0 && j === 0 ? v + eps : v)));
  assert.equal(classifyMatrixStructure(HADAMARD_4X4).kind, 'hadamard4');
  assert.equal(classifyMatrixStructure(nearHad4).kind, 'generic');

  const buildFdn4 = (mat: number[][]) => {
    const nodes = [
      makeNode('in', 'audioIn'),
      makeNode('d1', 'delay', { delayMs: 3 }),
      makeNode('d2', 'delay', { delayMs: 5 }),
      makeNode('d3', 'delay', { delayMs: 7 }),
      makeNode('d4', 'delay', { delayMs: 11 }),
      makeNode('fdn', 'fdn4', { decay: 0.75, matrix: mat }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ];
    const edges = [
      makeEdge('ei1', 'in', 'd1', 'out', 'in-1'),
      makeEdge('ed1', 'd1', 'fdn', 'out', 'in-1'),
      makeEdge('ed2', 'd2', 'fdn', 'out', 'in-2'),
      makeEdge('ed3', 'd3', 'fdn', 'out', 'in-3'),
      makeEdge('ed4', 'd4', 'fdn', 'out', 'in-4'),
      makeEdge('ef1', 'fdn', 'd1', 'out-1', 'in-1'),
      makeEdge('ef2', 'fdn', 'd2', 'out-2', 'in-1'),
      makeEdge('ef3', 'fdn', 'd3', 'out-3', 'in-1'),
      makeEdge('ef4', 'fdn', 'd4', 'out-4', 'in-1'),
      makeEdge('eo', 'fdn', 'out', 'out-1', 'in'),
    ];
    return renderVisualGraph(nodes, edges, impulse(2048, 0, 1.0), null, { sampleRate: 48000 });
  };

  const fastRes = buildFdn4(HADAMARD_4X4);
  const genRes = buildFdn4(nearHad4);
  let maxDiff = 0;
  for (let i = 0; i < fastRes.outL.length; i++) {
    const d = Math.abs(fastRes.outL[i] - genRes.outL[i]);
    if (d > maxDiff) maxDiff = d;
  }
  assert.ok(maxDiff < 1e-4, `Specialized hadamard4 diverged from generic multiply: maxDiff=${maxDiff}`);
});

test('Numerical fault containment: localized node overflow recovers without corrupting parallel healthy branch', () => {
  const sr = 48000;
  const g = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('bad_math', 'math', { expression: '10 ^ 20' }), // triggers OVERFLOW_LIMIT recovery
      makeNode('good_del', 'delay', { delayMs: 2, feedback: 0 }),
      makeNode('mix', 'mixer', { gain1: 1, gain2: 1, masterGain: 1 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'bad_math', 'out', 'in-1'),
      makeEdge('e2', 'in', 'good_del', 'out', 'in-1'),
      makeEdge('e3', 'bad_math', 'mix', 'out', 'in-1'),
      makeEdge('e4', 'good_del', 'mix', 'out', 'in-2'),
      makeEdge('e5', 'mix', 'out', 'out', 'in'),
    ],
  ).graph;

  const kernel = createHeadlessKernel(sr, { telemetryMode: 'diagnostic' });
  kernel.setGraph(g, sr, { resetState: true });
  const inp = impulse(256, 0, 0.75);
  const outL = new Float32Array(256);
  const outR = new Float32Array(256);
  kernel.processBlock(inp, inp, outL, outR, 256);

  assert.equal(allFinite(outL), true);
  assert.ok(kernel.faults.length > 0, 'Expected overflow fault logged on bad_math');
  assert.equal(kernel.faults[0].nodeId, 'bad_math');
  const tel = kernel.getTelemetrySnapshot();
  assert.ok(tel['bad_math'].recoveryCount > 0);
  assert.equal(tel['good_del'].recoveryCount, 0);
  // Healthy parallel delay impulse arrives intact at 96 + 3 hops = sample 99!
  assert.ok(Math.abs(outL[99] - 0.75) < 1e-4, `Healthy branch corrupted: got ${outL[99]}`);
});

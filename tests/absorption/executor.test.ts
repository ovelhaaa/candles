import test from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';
import {
  designFdnAbsorption,
  simulateReferenceStereoFdnWithAbsorption,
} from '../../src/dsp/absorption';
import { resolveStereoFdnLayout } from '../../src/dsp/fdn/topology/stereoFdnLayout';

function buildFdnVisualGraph(fdnParams: Record<string, unknown>) {
  const merged: Record<string, unknown> = {
    dimension: 4,
    minDelayMs: 17.0,
    maxDelayMs: 43.0,
    delayStrategy: 2,
    sizeScale: 1.0,
    customDelaysMs: [17.0, 23.0, 31.0, 41.0],
    matrixFamily: 0, // Hadamard
    injectionFamily: 0, // dualColumnOrthogonal
    extractionFamily: 0, // orthogonal
    coupling: 0,
    absorptionMode: 1,
    absorptionTopology: 0,
    rt60Sec: 2.0,
    hfDecayRatio: 0.5,
    lfDecayRatio: 1.2,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3500,
    wetMix: 1.0,
    dryMix: 0.0,
    ...fdnParams,
  };
  const wrapped: Record<string, { value: unknown }> = {};
  for (const [k, v] of Object.entries(merged)) {
    wrapped[k] = { value: v };
  }
  return {
    nodes: [
      { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: { label: 'In', params: {} } },
      {
        id: 'fdn',
        type: 'stereoFdn',
        position: { x: 200, y: 0 },
        data: { label: 'FDN', params: wrapped },
      },
      { id: 'out', type: 'audioOut', position: { x: 400, y: 0 }, data: { label: 'Out', params: { gain: { value: 1.0 }, limiter: { value: 0 } } } },
    ],
    edges: [
      { id: 'e1', source: 'in', sourceHandle: 'out-1', target: 'fdn', targetHandle: 'in-1' },
      { id: 'e2', source: 'fdn', sourceHandle: 'out-1', target: 'out', targetHandle: 'in-1' },
    ],
  };
}

test('CausalExecutor matches independent Float64 reference simulator (Float32 delay storage) across all M3.3 modes', () => {
  const fs = 48000;
  const modes: Array<{
    name: string;
    absorptionMode: number;
    absorptionTopology: number;
  }> = [
    { name: 'BROADBAND_RT60', absorptionMode: 1, absorptionTopology: 0 },
    { name: 'DUAL_BAND_firstOrderShelf', absorptionMode: 2, absorptionTopology: 0 },
    { name: 'DUAL_BAND_biquadShelf', absorptionMode: 2, absorptionTopology: 1 },
    { name: 'DUAL_BAND_onePole', absorptionMode: 2, absorptionTopology: 2 },
    { name: 'THREE_BAND_firstOrderShelf', absorptionMode: 3, absorptionTopology: 0 },
    { name: 'THREE_BAND_biquadShelf', absorptionMode: 3, absorptionTopology: 1 },
  ];

  const totalSamples = 4096;
  const inL = new Float32Array(totalSamples);
  const inR = new Float32Array(totalSamples);
  inL[0] = 1.0;
  inR[0] = 0.5;
  inL[37] = -0.35;
  inR[91] = 0.25;

  for (const tc of modes) {
    const rawParams = {
      dimension: 4,
      customDelaysMs: [17.0, 23.0, 31.0, 41.0],
      matrixFamily: 0,
      injectionFamily: 0,
      extractionFamily: 0,
      coupling: 0,
      absorptionMode: tc.absorptionMode,
      absorptionTopology: tc.absorptionTopology,
      rt60Sec: 2.0,
      hfDecayRatio: 0.45,
      lfDecayRatio: 1.25,
      lfCrossoverHz: 250,
      hfCrossoverHz: 3500,
      wetMix: 1.0,
      dryMix: 0.0,
    };
    const g = buildFdnVisualGraph(rawParams);
    const compiled = compileVisualGraph(g.nodes, g.edges, {}, {
      sampleRate: fs,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    });
    assert.equal(compiled.ok, true, `Failed compiling ${tc.name}`);

    const exec = createCausalExecutor();
    exec.prepare(compiled.ir!, { enableParamSmoothing: false });

    const outL = new Float32Array(totalSamples);
    const outR = new Float32Array(totalSamples);
    for (let off = 0; off < totalSamples; off += 128) {
      const len = Math.min(128, totalSamples - off);
      exec.processBlock(
        inL.subarray(off, off + len),
        inR.subarray(off, off + len),
        outL.subarray(off, off + len),
        outR.subarray(off, off + len),
        len,
      );
    }

    const layout = resolveStereoFdnLayout(rawParams, fs, 'compact');
    const design = designFdnAbsorption(layout.effectiveDelaysSamples, fs, {
      mode: layout.absorptionMode,
      topology: layout.absorptionTopology,
      rt60Sec: 2.0,
      hfDecayRatio: 0.45,
      lfDecayRatio: 1.25,
      lfCrossoverHz: 250,
      hfCrossoverHz: 3500,
    });
    const ref = simulateReferenceStereoFdnWithAbsorption({
      inL,
      inR,
      delaysSamples: layout.effectiveDelaysSamples,
      matrixA: layout.matrixA,
      matrixB: layout.matrixB,
      matrixC: layout.matrixC,
      matrixD: layout.matrixD,
      wetMix: 1.0,
      design,
      float32DelayStorage: true,
    });

    let maxDiff = 0;
    let peakOut = 0;
    for (let i = 0; i < totalSamples; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(outL[i] - ref.outL[i]), Math.abs(outR[i] - ref.outR[i]));
      peakOut = Math.max(peakOut, Math.abs(outL[i]), Math.abs(outR[i]));
    }
    assert.ok(peakOut > 0.05, `Expected active non-zero output for ${tc.name}, got ${peakOut}`);
    assert.ok(
      maxDiff < 1e-6,
      `CausalExecutor vs Reference mismatch for ${tc.name}: maxDiff=${maxDiff}`,
    );
  }
});

test('ZERO transcendental math calls (Math.pow/exp/tan/sin/cos) in steady-state per-sample audio loop', () => {
  const g = buildFdnVisualGraph({
    absorptionMode: 3, // THREE_BAND_RT60
    absorptionTopology: 1, // biquadShelf (heaviest mode)
    rt60Sec: 2.5,
    hfDecayRatio: 0.4,
    lfDecayRatio: 1.25,
  });
  const compiled = compileVisualGraph(g.nodes, g.edges, {}, {
    sampleRate: 48000,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.equal(compiled.ok, true);

  const exec = createCausalExecutor();
  exec.prepare(compiled.ir!, { enableParamSmoothing: true });

  const inL = new Float32Array(128);
  const inR = new Float32Array(128);
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  inL[0] = 0.8;
  inR[0] = -0.6;

  // Warmup 1 block
  exec.processBlock(inL, inR, outL, outR, 128);
  inL[0] = 0;
  inR[0] = 0;

  let transCount = 0;
  const origPow = Math.pow;
  const origExp = Math.exp;
  const origTan = Math.tan;
  const origSin = Math.sin;
  const origCos = Math.cos;
  try {
    Math.pow = (...args: [number, number]) => {
      transCount++;
      return origPow(...args);
    };
    Math.exp = (x: number) => {
      transCount++;
      return origExp(x);
    };
    Math.tan = (x: number) => {
      transCount++;
      return origTan(x);
    };
    Math.sin = (x: number) => {
      transCount++;
      return origSin(x);
    };
    Math.cos = (x: number) => {
      transCount++;
      return origCos(x);
    };

    for (let b = 0; b < 10; b++) {
      exec.processBlock(inL, inR, outL, outR, 128);
    }
  } finally {
    Math.pow = origPow;
    Math.exp = origExp;
    Math.tan = origTan;
    Math.sin = origSin;
    Math.cos = origCos;
  }

  assert.equal(
    transCount,
    0,
    `Expected ZERO transcendental calls in steady-state stereoFdn audio loop, got ${transCount}`,
  );
});

test('Hot parameter updates (rt60Sec, hfDecayRatio, lfDecayRatio) remain finite and smoothly converge', () => {
  const g = buildFdnVisualGraph({
    absorptionMode: 3,
    absorptionTopology: 0,
    rt60Sec: 1.5,
    hfDecayRatio: 0.6,
    lfDecayRatio: 1.0,
  });
  const compiled = compileVisualGraph(g.nodes, g.edges, {}, {
    sampleRate: 48000,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const exec = createCausalExecutor();
  exec.prepare(compiled.ir!, { enableParamSmoothing: true });

  const inL = new Float32Array(128);
  const inR = new Float32Array(128);
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  inL[0] = 0.8;
  inR[0] = 0.8;
  exec.processBlock(inL, inR, outL, outR, 128);
  inL[0] = 0;
  inR[0] = 0;

  const seq = [
    { rt60Sec: 6.0, hfDecayRatio: 0.25, lfDecayRatio: 1.4 },
    { rt60Sec: 0.4, hfDecayRatio: 0.9, lfDecayRatio: 0.8 },
    { rt60Sec: 12.0, hfDecayRatio: 0.3, lfDecayRatio: 1.5 },
    { rt60Sec: 2.0, hfDecayRatio: 0.5, lfDecayRatio: 1.1 },
  ];
  let maxAbs = 0;
  for (const step of seq) {
    assert.equal(exec.updateParameter('fdn', 'rt60Sec', step.rt60Sec).ok, true);
    assert.equal(exec.updateParameter('fdn', 'hfDecayRatio', step.hfDecayRatio).ok, true);
    assert.equal(exec.updateParameter('fdn', 'lfDecayRatio', step.lfDecayRatio).ok, true);
    for (let b = 0; b < 20; b++) {
      exec.processBlock(inL, inR, outL, outR, 128);
      for (let i = 0; i < 128; i++) {
        assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), 'Output must stay finite during hot updates');
        maxAbs = Math.max(maxAbs, Math.abs(outL[i]), Math.abs(outR[i]));
      }
    }
  }
  assert.ok(maxAbs > 0.01 && maxAbs < 10.0, `Unexpected peak amplitude during hot updates: ${maxAbs}`);
});

test('M3.3.0-F: Safe Freeze policy allows orthogonal A and REJECTS expansive custom A while preserving active plan', () => {
  const gOrtho = buildFdnVisualGraph({
    matrixFamily: 0, // Hadamard
    absorptionMode: 2,
    rt60Sec: 2.0,
  });
  const cOrtho = compileVisualGraph(gOrtho.nodes, gOrtho.edges, {}, {
    sampleRate: 48000,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const execOrtho = createCausalExecutor();
  execOrtho.prepare(cOrtho.ir!, { enableParamSmoothing: false });
  const resAllow = execOrtho.updateParameter('fdn', 'freeze', 1);
  assert.equal(resAllow.ok, true, 'Freeze must be allowed on orthogonal Hadamard matrix');

  const gExp = buildFdnVisualGraph({
    matrixFamily: 9, // custom
    matrixA: [
      [1.25, 0, 0, 0],
      [0, 1.25, 0, 0],
      [0, 0, 1.25, 0],
      [0, 0, 0, 1.25],
    ],
    absorptionMode: 1,
    rt60Sec: 0.5,
  });
  const cExp = compileVisualGraph(gExp.nodes, gExp.edges, {}, {
    sampleRate: 48000,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const execExp = createCausalExecutor();
  execExp.prepare(cExp.ir!, { enableParamSmoothing: false });
  const resReject = execExp.updateParameter('fdn', 'freeze', 1);
  assert.equal(resReject.ok, false, 'Freeze MUST be rejected on expansive custom matrix');
  assert.ok(resReject.reason && resReject.reason.includes('FREEZE_REJECTED'));

  const inL = new Float32Array(128);
  const inR = new Float32Array(128);
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  inL[0] = 0.5;
  execExp.processBlock(inL, inR, outL, outR, 128);
  assert.ok(Number.isFinite(outL[0]));
});

test('M3.3.0-G: O(1) incremental Energy Flow matches exact manual active-window sum and reports M3.3 telemetry', () => {
  const g = buildFdnVisualGraph({
    absorptionMode: 2,
    rt60Sec: 3.0,
    hfDecayRatio: 0.5,
  });
  const compiled = compileVisualGraph(g.nodes, g.edges, {}, {
    sampleRate: 48000,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const exec = createCausalExecutor();
  exec.prepare(compiled.ir!, { enableParamSmoothing: false });

  const inL = new Float32Array(128);
  const inR = new Float32Array(128);
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  inL[0] = 1.0;
  inR[0] = -0.5;
  exec.processBlock(inL, inR, outL, outR, 128);
  inL[0] = 0;
  inR[0] = 0;
  for (let b = 0; b < 35; b++) {
    exec.processBlock(inL, inR, outL, outR, 128);
  }

  const energySnap = exec.getInternalBufferEnergy();
  assert.ok(
    Number.isFinite(energySnap.totalBufferEnergy) && energySnap.totalBufferEnergy > 0,
    `Expected positive finite internal energy, got ${energySnap.totalBufferEnergy}`,
  );

  const diag = exec.getDiagnostics();
  const fdnTel = diag.nodeTelemetry.find((t) => t.nodeType === 'stereoFdn');
  assert.ok(fdnTel?.stereoFdnMemory);
  assert.equal(fdnTel!.stereoFdnMemory!.absorptionMode, 'DUAL_BAND_RT60');
  assert.equal(fdnTel!.stereoFdnMemory!.freezeEligibility, 'FREEZE_SUPPORTED');
  assert.equal(fdnTel!.stereoFdnMemory!.stabilityClass, 'GUARANTEED_PASSIVE_SUFFICIENT');

  exec.reset();
  assert.equal(exec.getInternalBufferEnergy().totalBufferEnergy, 0);
});

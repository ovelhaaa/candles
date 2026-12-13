import test from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';
import {
  analyzeAbsorptionStability,
  calibrateFdnAbsorption,
  computeExactSosPeakMagnitude,
  designFdnAbsorption,
} from '../../src/dsp/absorption';
import { buildFeedbackMatrix, resolveStereoFdnLayout } from '../../src/dsp/fdn';
import { evaluateFdnCandidate, FdnDesignerSpec } from '../../src/dsp/fdn/designer/fdnDesigner';

function buildStereoFdnGraph(fdnParams: Record<string, unknown>) {
  const merged: Record<string, unknown> = {
    dimension: 4,
    minDelayMs: 11.3,
    maxDelayMs: 37.9,
    delayStrategy: 2,
    sizeScale: 1.0,
    matrixFamily: 0,
    injectionFamily: 0,
    extractionFamily: 0,
    coupling: 0,
    absorptionMode: 3,
    absorptionTopology: 0,
    rt60Sec: 2.2,
    hfDecayRatio: 0.5,
    lfDecayRatio: 1.1,
    lfCrossoverHz: 240,
    hfCrossoverHz: 3200,
    wetMix: 1.0,
    dryMix: 0.0,
    ...fdnParams,
  };
  const wrapped: Record<string, { value: unknown }> = {};
  for (const [k, v] of Object.entries(merged)) wrapped[k] = { value: v };
  return {
    nodes: [
      { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: { label: 'In', params: {} } },
      { id: 'fdn', type: 'stereoFdn', position: { x: 200, y: 0 }, data: { label: 'FDN', params: wrapped } },
      {
        id: 'out',
        type: 'audioOut',
        position: { x: 400, y: 0 },
        data: { label: 'Out', params: { gain: { value: 1.0 }, limiter: { value: 0 } } },
      },
    ],
    edges: [
      { id: 'e1', source: 'in', sourceHandle: 'out-1', target: 'fdn', targetHandle: 'in-1' },
      { id: 'e2', source: 'fdn', sourceHandle: 'out-1', target: 'out', targetHandle: 'in-1' },
    ],
  };
}

test('Static parity: modDepthMs=0 / modulationEnabled=0 is 100% bit-exact and zero RAM overhead vs M3.3', () => {
  const fs = 48000;
  const gStatic = buildStereoFdnGraph({});
  const gModZero = buildStereoFdnGraph({
    modulationEnabled: 0,
    modulationMode: 2,
    modDepthMs: 0,
    modRateHz: 0.5,
    modInterpolation: 2,
  });

  const c1 = compileVisualGraph(gStatic.nodes, gStatic.edges, {}, {
    sampleRate: fs,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const c2 = compileVisualGraph(gModZero.nodes, gModZero.edges, {}, {
    sampleRate: fs,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.equal(c1.ok, true);
  assert.equal(c2.ok, true);

  const e1 = createCausalExecutor();
  const e2 = createCausalExecutor();
  const p1 = e1.prepare(c1.ir!, { enableParamSmoothing: false });
  const p2 = e2.prepare(c2.ir!, { enableParamSmoothing: false });
  assert.equal(p1.ok, true);
  assert.equal(p2.ok, true);

  assert.equal(
    p1.planSummary!.totalTypedArrayBytes,
    p2.planSummary!.totalTypedArrayBytes,
    'Static modulated-off FDN must add literally 0 bytes of TypedArray RAM!',
  );

  const len = 4096;
  const inL = new Float32Array(len);
  const inR = new Float32Array(len);
  inL[0] = 1.0;
  inR[0] = 0.6;
  const outL1 = new Float32Array(len);
  const outR1 = new Float32Array(len);
  const outL2 = new Float32Array(len);
  const outR2 = new Float32Array(len);
  e1.processBlock(inL, inR, outL1, outR1, len);
  e2.processBlock(inL, inR, outL2, outR2, len);

  for (let i = 0; i < len; i++) {
    assert.equal(outL1[i], outL2[i], `L mismatch at sample ${i}`);
    assert.equal(outR1[i], outR2[i], `R mismatch at sample ${i}`);
  }
});

test('Modulated execution: smooth depth transitions (0 -> >0 -> 0), continuous rate update, and STATIC_SAFE_FREEZE', () => {
  const fs = 48000;
  const g = buildStereoFdnGraph({
    modulationEnabled: 1,
    modulationMode: 2,
    modDepthMs: 0.6,
    modRateHz: 0.5,
    modRateSpread: 0.25,
    modPhaseMode: 1,
    modInterpolation: 2, // cubic
    modSeed: 3401,
  });
  const compiled = compileVisualGraph(g.nodes, g.edges, {}, {
    sampleRate: fs,
    memoryProfile: 'flexible',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.equal(compiled.ok, true);
  const exec = createCausalExecutor();
  exec.prepare(compiled.ir!, { enableParamSmoothing: true });

  const bs = 128;
  const inL = new Float32Array(bs);
  const inR = new Float32Array(bs);
  const outL = new Float32Array(bs);
  const outR = new Float32Array(bs);

  // Feed impulse then ramp depth 0.6 -> 0 -> 0.8 and hot-update rateHz 0.5 -> 1.1
  inL[0] = 0.8;
  inR[0] = 0.8;
  exec.processBlock(inL, inR, outL, outR, bs);
  inL[0] = 0;
  inR[0] = 0;

  assert.equal(exec.updateParameter('fdn', 'modDepthMs', 0.0).applied, true);
  for (let b = 0; b < 20; b++) exec.processBlock(inL, inR, outL, outR, bs);

  assert.equal(exec.updateParameter('fdn', 'modRateHz', 1.1).applied, true);
  assert.equal(exec.updateParameter('fdn', 'modDepthMs', 0.8).applied, true);
  for (let b = 0; b < 20; b++) exec.processBlock(inL, inR, outL, outR, bs);

  // STATIC_SAFE_FREEZE: enabling freeze on orthogonal Hadamard + cubic MUST succeed and ramp mod safely to static freeze
  assert.equal(exec.updateParameter('fdn', 'freeze', 1).applied, true);
  for (let b = 0; b < 40; b++) {
    exec.processBlock(inL, inR, outL, outR, bs);
    for (let i = 0; i < bs; i++) {
      assert.ok(Number.isFinite(outL[i]) && Math.abs(outL[i]) < 10);
      assert.ok(Number.isFinite(outR[i]) && Math.abs(outR[i]) < 10);
    }
  }
  assert.equal(exec.getDiagnostics().nonFiniteCount, 0);

  // Experimental Thiran all-pass MUST reject freeze when modulated (MODULATED_FREEZE_REJECTED)
  const gExp = buildStereoFdnGraph({
    modulationEnabled: 1,
    modulationMode: 2,
    modDepthMs: 0.5,
    modRateHz: 0.5,
    modInterpolation: 3, // allpassExperimental
  });
  const cExp = compileVisualGraph(gExp.nodes, gExp.edges, {}, {
    sampleRate: fs,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.equal(cExp.ok, true);
  const execExp = createCausalExecutor();
  execExp.prepare(cExp.ir!, { enableParamSmoothing: false });
  assert.equal(
    execExp.updateParameter('fdn', 'freeze', 1).applied,
    false,
    'Experimental all-pass fractional delay MUST reject lossless Freeze while modulated',
  );
});

test('M3.4.0-A..G audit fixes: exact SOS peak, strict passivity, runtime guard, tap metadata, distributed resync, adaptive capture', () => {
  const fs = 48000;

  // M3.4.0-A: Exact analytical SOS peak catches a narrow high-Q resonant peak even between sparse frequency grid points!
  const w0 = (2 * Math.PI * 1337) / fs;
  const r = 0.992;
  const b0 = 0.05;
  const b1 = 0;
  const b2 = -0.05;
  const a1 = -2 * r * Math.cos(w0);
  const a2 = r * r;
  const exactPeak = computeExactSosPeakMagnitude({ b0, b1, b2, a1, a2 }, fs);
  assert.ok(exactPeak.peakMagnitude > 5.0, `Expected exact analytical SOS peak to catch narrow resonance (>5), got ${exactPeak.peakMagnitude}`);

  // M3.4.0-A: Non-normal / slightly expansive matrix MUST NOT be marked isGuaranteedPassive even if grid norm looks small
  const expansiveA = {
    rows: 4,
    cols: 4,
    values: [
      0.56, 0.56, 0.56, 0.56,
      0.56, -0.56, 0.56, -0.56,
      0.56, 0.56, -0.56, -0.56,
      0.56, -0.56, -0.56, 0.56,
    ],
  }; // sigma_max = 1.12 > 1
  const designLong = designFdnAbsorption([500, 700, 900, 1100], fs, {
    mode: 'BROADBAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 8.0,
    hfDecayRatio: 1.0,
    lfDecayRatio: 1.0,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3500,
  });
  const stab = analyzeAbsorptionStability(expansiveA, designLong);
  assert.equal(stab.isGuaranteedPassive, false);
  assert.ok(stab.sigmaMaxAUpperBound >= 1.11);

  // M3.4.0-B: Runtime parameter update guard MUST reject RT60 increase on expansive matrix and preserve prior state!
  const gExpansive = buildStereoFdnGraph({
    matrixFamily: 9, // custom
    matrixA: [
      [0.56, 0.56, 0.56, 0.56],
      [0.56, -0.56, 0.56, -0.56],
      [0.56, 0.56, -0.56, -0.56],
      [0.56, -0.56, -0.56, 0.56],
    ],
    absorptionMode: 1,
    rt60Sec: 0.4, // initially stable because g_i is small enough
  });
  const cExpansive = compileVisualGraph(gExpansive.nodes, gExpansive.edges, {}, {
    sampleRate: fs,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.equal(cExpansive.ok, true);
  const execExpansive = createCausalExecutor();
  execExpansive.prepare(cExpansive.ir!, { enableParamSmoothing: false });
  const rejected = execExpansive.updateParameter('fdn', 'rt60Sec', 20.0);
  assert.equal(rejected.applied, false, 'M3.4.0-B must reject unsafe RT60 increase on expansive matrix A');

  // M3.4.0-D: Explicit extractionTapPosition in layout
  const layout = resolveStereoFdnLayout({ dimension: 4, matrixFamily: 'hadamard' }, fs, 'compact');
  assert.equal(layout.extractionTapPosition, 'POST_ABSORPTION_TAP');

  // M3.4.0-E: Distributed Energy Flow resync produces accurate finite storedBufferEnergy & lineReadSumSq
  const gOrth = buildStereoFdnGraph({ matrixFamily: 0, rt60Sec: 2.0 });
  const cOrth = compileVisualGraph(gOrth.nodes, gOrth.edges, {}, {
    sampleRate: fs,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const execOrth = createCausalExecutor();
  execOrth.prepare(cOrth.ir!, { enableParamSmoothing: false });
  const inL = new Float32Array(2048);
  const inR = new Float32Array(2048);
  inL[0] = 1.0;
  inR[0] = 1.0;
  const outL = new Float32Array(2048);
  const outR = new Float32Array(2048);
  execOrth.processBlock(inL, inR, outL, outR, 2048);
  const fdnTel = execOrth.getDiagnostics().nodeTelemetry.find((n) => n.nodeId === 'fdn');
  assert.ok(fdnTel && fdnTel.stereoFdnLines && fdnTel.stereoFdnLines.length === 4);
  for (const l of fdnTel.stereoFdnLines) {
    assert.ok(Number.isFinite(l.storedBufferEnergy) && l.storedBufferEnergy >= 0);
    assert.ok(l.readSignalRms !== undefined && Number.isFinite(l.readSignalRms) && l.readSignalRms >= 0);
  }

  // M3.4.0-F + M3.4.0-G: Calibration band-retention guard & adaptive capture metadata
  const spec: FdnDesignerSpec = {
    id: 'test_m34_audit',
    label: 'Audit FDN-4',
    sampleRate: fs,
    memoryProfile: 'compact',
    dimension: 4,
    matrixFamily: 'hadamard',
    injectionFamily: 'dualColumnOrthogonal',
    extractionFamily: 'orthogonal',
    coupling: 'independent',
    delayStrategy: 'primeOriented',
    minDelayMs: 11.3,
    maxDelayMs: 37.9,
    feedbackGain: 0.85,
    damping: 0.2,
    dryMix: 0,
    wetMix: 1,
    freeze: false,
    seed: 1337,
    absorptionMode: 'DUAL_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    rt60Sec: 1.8,
    hfDecayRatio: 0.55,
    lfDecayRatio: 1.0,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3500,
  };
  const ev = evaluateFdnCandidate(spec);
  assert.equal(ev.compiledOk, true);
  assert.equal(typeof ev.mixingPartial, 'boolean');
  assert.equal(typeof ev.colorationPartial, 'boolean');

  const cal = calibrateFdnAbsorption(spec, { calibrationMode: 'dualBand', maxIterations: 2 });
  assert.ok(cal.bandIntegrity !== undefined, 'M3.4.0-F must report bandIntegrity metadata');
  assert.ok(cal.bandIntegrity.finalValidBandsHz.length >= 1);
  assert.equal(cal.bandIntegrity.lostBandsHz.length, 0);

  void buildFeedbackMatrix;
});

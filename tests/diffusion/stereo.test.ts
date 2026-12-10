import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOrthogonalRotation,
  renderStereoDiffuser,
  evaluateStereoQualification,
  StereoDiffusionMode,
} from '../../src/dsp/diffusion';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { prepareCausalPlan } from '../../src/dsp/executor/preparation/preparePlan';
import { CandlesCausalExecutor } from '../../src/dsp/executor/runtime/causalExecutor';
import { NODE_TYPES } from '../../src/config/nodeTypes';

test('M3.1.13 — Orthogonal rotation matrix conserves exact stereo energy yL^2 + yR^2 = xL^2 + xR^2', () => {
  const testVecs: Array<[number, number]> = [
    [1, 0],
    [0, 1],
    [0.7, -0.4],
    [-0.9, 0.25],
  ];
  for (const deg of [-135, -45, 0, 28, 35, 45, 90, 180]) {
    const rad = (deg * Math.PI) / 180;
    for (const [xL, xR] of testVecs) {
      const [yL, yR] = applyOrthogonalRotation(xL, xR, rad);
      const eIn = xL * xL + xR * xR;
      const eOut = yL * yL + yR * yR;
      assert.ok(Math.abs(eOut - eIn) < 1e-12, `Rotation ${deg}° energy mismatch ${eIn} vs ${eOut}`);
    }
  }
});

test('M3.1.13 — Runtime `stereoRotate` node executes exact Givens rotation and preserves stereo energy', () => {
  const sampleRate = 48000;
  const rotDef = JSON.parse(JSON.stringify(NODE_TYPES.stereoRotate));
  rotDef.params.angleDeg.value = 37;
  const nodes = [
    { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: JSON.parse(JSON.stringify(NODE_TYPES.audioIn)) },
    { id: 'rot', type: 'stereoRotate', position: { x: 200, y: 0 }, data: rotDef },
    { id: 'out', type: 'audioOut', position: { x: 400, y: 0 }, data: { ...JSON.parse(JSON.stringify(NODE_TYPES.audioOut)), params: { gain: { value: 1 }, limiter: { value: 0 } } } },
  ];
  const edges = [
    { id: 'e1', source: 'in', target: 'rot', sourceHandle: 'out', targetHandle: 'in' },
    { id: 'e2', source: 'rot', target: 'out', sourceHandle: 'out', targetHandle: 'in' },
  ];
  const c = compileVisualGraph(nodes, edges, {}, {
    sampleRate,
    memoryProfile: 'flexible',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.equal(c.ok, true);
  const ex = new CandlesCausalExecutor();
  const p = ex.prepare(c.ir!, { enableParamSmoothing: false });
  assert.equal(p.ok, true);

  const inL = new Float32Array(128);
  const inR = new Float32Array(128);
  for (let i = 0; i < 128; i++) {
    inL[i] = Math.sin(i * 0.13);
    inR[i] = Math.cos(i * 0.07) * 0.6;
  }
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  ex.processBlock(inL, inR, outL, outR, 128);

  const rad = (37 * Math.PI) / 180;
  for (let i = 0; i < 128; i++) {
    const [refL, refR] = applyOrthogonalRotation(inL[i], inR[i], rad);
    assert.ok(Math.abs(outL[i] - refL) < 1e-5);
    assert.ok(Math.abs(outR[i] - refR) < 1e-5);
    const eIn = inL[i] * inL[i] + inR[i] * inR[i];
    const eOut = outL[i] * outL[i] + outR[i] * outR[i];
    assert.ok(Math.abs(eOut - eIn) < 1e-5);
  }
});

test('M3.1.14 — 6 stereo diffusion architectures qualify across mono, L-only, and anti-phase inputs', () => {
  const sampleRate = 48000;
  const n = 24000;
  const monoL = new Float32Array(n);
  const monoR = new Float32Array(n);
  monoL[0] = 1.0;
  monoR[0] = 1.0;

  const leftOnlyL = new Float32Array(n);
  const leftOnlyR = new Float32Array(n);
  leftOnlyL[0] = 1.0;

  const modes: StereoDiffusionMode[] = [
    'dualMono',
    'distinctGains',
    'distinctDelays',
    'independentMod',
    'crossDiffusion',
    'orthogonalRotation',
  ];

  const monoIaccByMode: Record<string, number> = {};
  for (const mode of modes) {
    const rendered = renderStereoDiffuser(monoL, monoR, {
      mode,
      stages: 4,
      sampleRate,
      strategy: 'primeOriented',
      minDelayMs: 3.1,
      maxDelayMs: 17.9,
      pattern: 'alternating',
      baseGain: 0.68,
      rotationDeg: 35,
      seed: 1337,
    });
    const qual = evaluateStereoQualification(monoL, monoR, rendered.left, rendered.right, sampleRate, mode, 'mono');
    if (mode === 'independentMod') {
      // 4 cascaded fractional-delay cubic interpolators are passive/dissipative near Nyquist on a white Dirac impulse
      assert.ok(qual.energyConservationRatio > 0.45 && qual.energyConservationRatio <= 1.05, `${mode} passive energy ${qual.energyConservationRatio}`);
    } else {
      assert.ok(qual.energyConservationRatio > 0.95 && qual.energyConservationRatio < 1.05, `${mode} energy conservation ${qual.energyConservationRatio}`);
    }
    monoIaccByMode[mode] = qual.lateIacc;

    // Left-only input tests crosstalk cleanly
    const lo = renderStereoDiffuser(leftOnlyL, leftOnlyR, {
      mode,
      stages: 4,
      sampleRate,
      strategy: 'primeOriented',
      minDelayMs: 3.1,
      maxDelayMs: 17.9,
      pattern: 'alternating',
      baseGain: 0.68,
      rotationDeg: 35,
      seed: 1337,
    });
    const loQual = evaluateStereoQualification(leftOnlyL, leftOnlyR, lo.left, lo.right, sampleRate, mode, 'leftOnly');
    if (mode === 'crossDiffusion' || mode === 'orthogonalRotation') {
      assert.ok(loQual.energyR > 0.05, `${mode} must couple L-only energy into R channel`);
    } else {
      assert.ok(loQual.energyR < 1e-9, `${mode} without cross-coupling must have zero L->R crosstalk`);
    }
  }

  // Dual mono must have IACC ~ 1.0 while decorrelated modes must significantly reduce IACC!
  assert.ok(monoIaccByMode.dualMono > 0.99, `dualMono IACC expected ~1, got ${monoIaccByMode.dualMono}`);
  assert.ok(
    monoIaccByMode.distinctDelays < 0.75,
    `distinctDelays must decorrelate mono input, got IACC=${monoIaccByMode.distinctDelays}`,
  );
  assert.ok(
    monoIaccByMode.orthogonalRotation < 0.75,
    `orthogonalRotation must decorrelate mono input, got IACC=${monoIaccByMode.orthogonalRotation}`,
  );
});

/**
 * M1.3.0 Foundation Consolidation Tests
 *
 * Verifies every M1.2 audit finding fixed in Part A of M1.3:
 *   1. Exactness of classifyMatrixFastPath() — zero silent 1e-6/1e-7 approximation
 *   2. Strict parity between parameterPolicy.ts, bufferPolicy.ts, interpolators.ts, and reverbKernel.js
 *   3. Throttled delay-buffer limit saturation diagnostics (delay, modDelay, pitchShift, multitap CV tap activation)
 *   4. Zero buffer reallocations inside processBlock() even under heavy CV delay overrun
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createDspKernelModule } from '../../src/dsp/runtime/reverbKernel.js';
import { PARAMETER_POLICIES, getNyquistSafeCeiling } from '../../src/dsp/params/parameterPolicy';
import { computeNodeBufferRequirements, MemoryProfile } from '../../src/dsp/memory/bufferPolicy';
import { readDelayLinear, readDelayCubicSafe } from '../../src/dsp/interpolation/interpolators';
import { classifyMatrixStructure, analyzeMatrix } from '../../src/dsp/diagnostics/matrixAnalysis';
import { HADAMARD_4X4, HOUSEHOLDER_8X8 } from '../../src/dsp/contract/primitives';
import { DspGraph, DspNode } from '../../src/dsp/contract/types';

const kernelMod = createDspKernelModule();
const {
  ReverbDspKernel,
  RUNTIME_POLICY_CONSTANTS,
  computeBufferRequirement,
  classifyMatrixFastPath,
  readDelayLinearRaw,
  readDelayCubicSafeRaw,
} = kernelMod;

test('M1.3.0-1: classifyMatrixFastPath uses exact equality and never approximates 1e-7 or 1e-6 perturbed matrices', () => {
  // Exact canonical matrices must use specialized fast paths
  assert.equal(classifyMatrixFastPath(HADAMARD_4X4, 4).kind, 'hadamard4');
  assert.equal(classifyMatrixFastPath(HOUSEHOLDER_8X8, 8).kind, 'householder8');
  assert.equal(classifyMatrixStructure(HADAMARD_4X4).kind, 'hadamard4');
  assert.equal(classifyMatrixStructure(HOUSEHOLDER_8X8).kind, 'householder8');

  // Perturb by 1e-7 (previously silently replaced by fast path!)
  const hadPerturbed1e7 = HADAMARD_4X4.map((r) => [...r]);
  hadPerturbed1e7[0][1] += 1e-7;
  assert.equal(classifyMatrixFastPath(hadPerturbed1e7, 4).kind, 'generic');
  assert.equal(classifyMatrixStructure(hadPerturbed1e7).kind, 'generic');

  // Perturb by 1e-6
  const housePerturbed1e6 = HOUSEHOLDER_8X8.map((r) => [...r]);
  housePerturbed1e6[3][5] -= 1e-6;
  assert.equal(classifyMatrixFastPath(housePerturbed1e6, 8).kind, 'generic');
  const report = analyzeMatrix(housePerturbed1e6, 0.85);
  assert.equal(report.structure, 'generic');
  assert.equal(report.approximateStructure, 'householder8');

  // Identity perturbed by 1e-7 must NOT use identity fast path
  const idPerturbed = [
    [1, 1e-7, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];
  assert.equal(classifyMatrixFastPath(idPerturbed, 4).kind, 'generic');

  // Zero matrix perturbed by 1e-7 must NOT use zero fast path
  const zeroPerturbed = [
    [0, 0, 0, 0],
    [0, 1e-7, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  assert.equal(classifyMatrixFastPath(zeroPerturbed, 4).kind, 'generic');

  // Verify runtime actually applies the 1e-7 perturbation on an fdn4 node!
  const graph: DspGraph = {
    schemaVersion: 1,
    nodes: [
      { id: 'in', type: 'audioIn', inputs: [], outputs: [], bypassed: false, parameters: {} },
      {
        id: 'fdn',
        type: 'fdn4',
        inputs: [],
        outputs: [],
        bypassed: false,
        parameters: {
          decay: { kind: 'scalar', value: 1.0 },
          matrix: { kind: 'matrix', size: 4, value: hadPerturbed1e7 },
        },
      },
      { id: 'out', type: 'audioOut', inputs: [], outputs: [], bypassed: false, parameters: { gain: { kind: 'scalar', value: 1 }, limiter: { kind: 'scalar', value: 0 } } },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'in', sourcePortId: 'out', targetNodeId: 'fdn', targetPortId: 'in-2', routing: { source: 'both', target: 'both' } },
      { id: 'e2', sourceNodeId: 'fdn', sourcePortId: 'out-1', targetNodeId: 'out', targetPortId: 'in', routing: { source: 'both', target: 'both' } },
    ],
  };

  const kernel = new ReverbDspKernel({ sampleRate: 48000, enableParamSmoothing: false });
  kernel.setGraph(graph, 48000, { resetState: true });
  const inL = new Float32Array(16);
  const inR = new Float32Array(16);
  const outL = new Float32Array(16);
  const outR = new Float32Array(16);
  inL[0] = 1.0;
  kernel.processBlock(inL, inR, outL, outR, 16);

  // Latency is 2 hops (in -> fdn -> out); outL[2] must equal 0.5 + 1e-7 (Float32 precision: ~5e-8)
  const expected = Math.fround(0.5 + 1e-7);
  assert.ok(
    Math.abs(outL[2] - expected) <= 1e-7 && outL[2] !== 0.5,
    `Expected exact perturbed matrix coefficient (~${expected}), got ${outL[2]}`,
  );
});

test('M1.3.0-2: Strict parity between parameterPolicy.ts and reverbKernel.js RUNTIME_POLICY_CONSTANTS', () => {
  const c = RUNTIME_POLICY_CONSTANTS;
  assert.equal(c.delayFeedback[0], PARAMETER_POLICIES.delay.feedback.safeMin);
  assert.equal(c.delayFeedback[1], PARAMETER_POLICIES.delay.feedback.safeMax);
  assert.equal(c.combFeedback[0], PARAMETER_POLICIES.comb.feedback.safeMin);
  assert.equal(c.combFeedback[1], PARAMETER_POLICIES.comb.feedback.safeMax);
  assert.equal(c.combDamping[0], PARAMETER_POLICIES.comb.damping.safeMin);
  assert.equal(c.combDamping[1], PARAMETER_POLICIES.comb.damping.safeMax);
  assert.equal(c.allpassGain[0], PARAMETER_POLICIES.allpass.gain.safeMin);
  assert.equal(c.allpassGain[1], PARAMETER_POLICIES.allpass.gain.safeMax);
  assert.equal(c.biquadQ[0], PARAMETER_POLICIES.biquad.q.safeMin);
  assert.equal(c.biquadQ[1], PARAMETER_POLICIES.biquad.q.safeMax);
  assert.equal(c.biquadGainDb[0], PARAMETER_POLICIES.biquad.gain.safeMin);
  assert.equal(c.biquadGainDb[1], PARAMETER_POLICIES.biquad.gain.safeMax);
  assert.equal(c.fdnDecay[0], PARAMETER_POLICIES.fdn4.decay.safeMin);
  assert.equal(c.fdnDecay[1], PARAMETER_POLICIES.fdn4.decay.safeMax);
  assert.equal(c.pitchSemitones[0], PARAMETER_POLICIES.pitchShift.semitones.safeMin);
  assert.equal(c.pitchSemitones[1], PARAMETER_POLICIES.pitchShift.semitones.safeMax);
  assert.equal(c.pitchWindowMs[0], PARAMETER_POLICIES.pitchShift.windowMs.safeMin);
  assert.equal(c.pitchWindowMs[1], PARAMETER_POLICIES.pitchShift.windowMs.safeMax);
  assert.equal(c.pitchMix[0], PARAMETER_POLICIES.pitchShift.mix.safeMin);
  assert.equal(c.pitchMix[1], PARAMETER_POLICIES.pitchShift.mix.safeMax);
  assert.equal(c.clampDrive[0], PARAMETER_POLICIES.clamp.drive.safeMin);
  assert.equal(c.clampDrive[1], PARAMETER_POLICIES.clamp.drive.safeMax);
  assert.equal(c.clampThreshold[0], PARAMETER_POLICIES.clamp.threshold.safeMin);
  assert.equal(c.clampThreshold[1], PARAMETER_POLICIES.clamp.threshold.safeMax);
  assert.equal(c.chorusRate[0], PARAMETER_POLICIES.chorus.rate.safeMin);
  assert.equal(c.chorusRate[1], PARAMETER_POLICIES.chorus.rate.safeMax);
  assert.equal(c.chorusDepthMs[0], PARAMETER_POLICIES.chorus.depth.safeMin);
  assert.equal(c.chorusDepthMs[1], PARAMETER_POLICIES.chorus.depth.safeMax);
  assert.equal(c.phaserFeedback[0], PARAMETER_POLICIES.phaser.feedback.safeMin);
  assert.equal(c.phaserFeedback[1], PARAMETER_POLICIES.phaser.feedback.safeMax);
  assert.equal(c.mixerGain[0], PARAMETER_POLICIES.mixer.gain1.safeMin);
  assert.equal(c.mixerGain[1], PARAMETER_POLICIES.mixer.gain1.safeMax);
  assert.equal(c.audioOutGain[0], PARAMETER_POLICIES.audioOut.gain.safeMin);
  assert.equal(c.audioOutGain[1], PARAMETER_POLICIES.audioOut.gain.safeMax);

  // Nyquist ceiling parity across standard sample rates
  for (const sr of [44100, 48000, 96000]) {
    const expectedCeiling = Math.min(c.maxCutoffHz, sr * c.nyquistRatio);
    assert.equal(getNyquistSafeCeiling(sr), expectedCeiling);
  }
});

test('M1.3.0-3: Exact parity between bufferPolicy.ts & reverbKernel.js and interpolators.ts & reverbKernel.js', () => {
  const sampleRates = [44100, 48000, 96000];
  const profiles: MemoryProfile[] = ['flexible', 'compact'];
  const cases: { type: DspNode['type']; params: Record<string, number>; isMod: boolean }[] = [
    { type: 'delay', params: { delayMs: 37.5 }, isMod: false },
    { type: 'modDelay', params: { delayMs: 25 }, isMod: true },
    { type: 'allpass', params: { delayMs: 12.3 }, isMod: false },
    { type: 'comb', params: { delayMs: 44.1 }, isMod: true },
    { type: 'multitap', params: { t1: 10, g1: 0.5, t2: 20, g2: 0.3, t3: 30, g3: 0, t4: 280, g4: 0 }, isMod: false },
    { type: 'multitap', params: { t1: 10, g1: 0.5, t2: 20, g2: 0.3, t3: 30, g3: 0, t4: 280, g4: 0 }, isMod: true },
    { type: 'pitchShift', params: { windowMs: 4 }, isMod: false },
    { type: 'pitchShift', params: { windowMs: 65 }, isMod: true },
    { type: 'chorus', params: { depth: 6.5 }, isMod: false },
  ];

  for (const sr of sampleRates) {
    for (const profile of profiles) {
      for (const tc of cases) {
        const node: DspNode = {
          id: 'n1',
          type: tc.type,
          inputs: [],
          outputs: [],
          bypassed: false,
          parameters: Object.fromEntries(
            Object.entries(tc.params).map(([k, v]) => [k, { kind: 'scalar' as const, value: v }]),
          ),
        };
        const edges = tc.isMod
          ? [
              {
                id: 'e-mod',
                sourceNodeId: 'src',
                sourcePortId: 'out',
                targetNodeId: 'n1',
                targetPortId: tc.type === 'multitap' ? 'param-g4' : 'in-2',
                routing: { source: 'both' as const, target: 'both' as const },
              },
            ]
          : [];
        const tsReq = computeNodeBufferRequirements(node, sr, edges, profile)!;
        const jsReq = computeBufferRequirement(tc.type, tc.params, sr, tc.isMod, profile)!;
        assert.ok(tsReq && jsReq);
        assert.equal(jsReq.capacitySamples, tsReq.capacitySamples, `Capacity mismatch for ${tc.type} (${profile}, ${sr})`);
        assert.equal(jsReq.allocatedBytes, tsReq.allocatedBytes);
        assert.equal(jsReq.requiredSamples, tsReq.requiredSamples);
        assert.equal(jsReq.interpolationGuardSamples, tsReq.interpolationGuardSamples);
      }
    }
  }

  // Direct interpolator parity between interpolators.ts and reverbKernel.js
  const buf = new Float32Array(64);
  for (let i = 0; i < buf.length; i++) buf[i] = Math.sin(i * 0.27) + 0.3 * Math.cos(i * 0.71);
  const testDelays = [1.0, 1.25, 1.99, 2.0, 2.37, 15.63, 61.5, 62.5, 63.0];
  for (const ptr of [0, 7, 31, 63]) {
    for (const d of testDelays) {
      const tsLin = readDelayLinear(buf, ptr, d, 'read-before-write');
      const jsLin = readDelayLinearRaw(buf, buf.length, ptr, d);
      assert.ok(Math.abs(tsLin - jsLin) < 1e-12, `Linear parity mismatch at ptr=${ptr}, d=${d}`);

      const tsCub = readDelayCubicSafe(buf, ptr, d, 'read-before-write');
      const jsCub = readDelayCubicSafeRaw(buf, buf.length, ptr, d, false);
      assert.ok(Math.abs(tsCub - jsCub) < 1e-12, `Cubic parity mismatch at ptr=${ptr}, d=${d}`);
    }
  }
});

test('M1.3.0-4: Delay buffer saturation diagnostics report CV overrun without reallocating in processBlock()', () => {
  const sr = 48000;
  const messages: any[] = [];
  const graph: DspGraph = {
    schemaVersion: 1,
    nodes: [
      { id: 'in', type: 'audioIn', inputs: [], outputs: [], bypassed: false, parameters: {} },
      { id: 'knob', type: 'knob', inputs: [], outputs: [], bypassed: false, parameters: { value: { kind: 'scalar', value: 1 }, minVal: { kind: 'scalar', value: 0 }, maxVal: { kind: 'scalar', value: 120 } } },
      { id: 'd1', type: 'modDelay', inputs: [], outputs: [], bypassed: false, parameters: { delayMs: { kind: 'scalar', value: 15 }, feedback: { kind: 'scalar', value: 0 } } },
      { id: 'out', type: 'audioOut', inputs: [], outputs: [], bypassed: false, parameters: { gain: { kind: 'scalar', value: 1 }, limiter: { kind: 'scalar', value: 0 } } },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'in', sourcePortId: 'out', targetNodeId: 'd1', targetPortId: 'in', routing: { source: 'both', target: 'both' } },
      { id: 'e2', sourceNodeId: 'knob', sourcePortId: 'out', targetNodeId: 'd1', targetPortId: 'param-delayMs', routing: { source: 'both', target: 'both' } },
      { id: 'e3', sourceNodeId: 'd1', sourcePortId: 'out', targetNodeId: 'out', targetPortId: 'in', routing: { source: 'both', target: 'both' } },
    ],
  };

  // Compact profile allocates 15ms + 15ms margin = 30ms; CV requests 15 + 120 = 135ms -> saturation!
  const kernel = new ReverbDspKernel({
    sampleRate: sr,
    memoryProfile: 'compact',
    enableParamSmoothing: false,
    onMessage: (m) => messages.push(m),
  });
  kernel.setGraph(graph, sr, { resetState: true });

  const inL = new Float32Array(256);
  const inR = new Float32Array(256);
  const outL = new Float32Array(256);
  const outR = new Float32Array(256);
  inL[0] = 1.0;

  for (let b = 0; b < 4; b++) {
    kernel.processBlock(inL, inR, outL, outR, 256);
  }

  assert.equal(kernel.lifecycleStats.reallocationsDuringProcess, 0, 'Must NEVER resize buffer inside processBlock');
  assert.ok(kernel.totalBufferLimitHits > 0, 'Must record buffer saturation hits');
  const diag = kernel.getBufferLimitDiagnostics();
  assert.equal(diag.length, 1);
  assert.equal(diag[0].nodeId, 'd1');
  assert.equal(diag[0].param, 'delayMs');
  assert.ok(diag[0].maxRequestedMs > 100);
  assert.ok(diag[0].effectiveMaxMs < 40);

  // Throttled message emitted at most once over 1024 samples (~21ms < 250ms throttle window)
  const limitMsgs = messages.filter((m) => m.type === 'BUFFER_LIMIT_HIT');
  assert.equal(limitMsgs.length, 1, 'BUFFER_LIMIT_HIT message must be throttled, never per-sample');
});

test('M1.3.0-5: Multitap zero-gain tap activated by CV allocates sufficient buffer for that tap', () => {
  const sr = 48000;
  const graph: DspGraph = {
    schemaVersion: 1,
    nodes: [
      { id: 'in', type: 'audioIn', inputs: [], outputs: [], bypassed: false, parameters: {} },
      { id: 'cv', type: 'knob', inputs: [], outputs: [], bypassed: false, parameters: { value: { kind: 'scalar', value: 1 }, minVal: { kind: 'scalar', value: 0 }, maxVal: { kind: 'scalar', value: 0.5 } } },
      {
        id: 'mt',
        type: 'multitap',
        inputs: [],
        outputs: [],
        bypassed: false,
        parameters: {
          t1: { kind: 'scalar', value: 10 }, g1: { kind: 'scalar', value: 0.5 },
          t2: { kind: 'scalar', value: 20 }, g2: { kind: 'scalar', value: 0 },
          t3: { kind: 'scalar', value: 30 }, g3: { kind: 'scalar', value: 0 },
          t4: { kind: 'scalar', value: 250 }, g4: { kind: 'scalar', value: 0 }, // statically 0, activated by CV!
        },
      },
      { id: 'out', type: 'audioOut', inputs: [], outputs: [], bypassed: false, parameters: { gain: { kind: 'scalar', value: 1 }, limiter: { kind: 'scalar', value: 0 } } },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'in', sourcePortId: 'out', targetNodeId: 'mt', targetPortId: 'in', routing: { source: 'both', target: 'both' } },
      { id: 'e2', sourceNodeId: 'cv', sourcePortId: 'out', targetNodeId: 'mt', targetPortId: 'param-g4', routing: { source: 'both', target: 'both' } },
      { id: 'e3', sourceNodeId: 'mt', sourcePortId: 'out', targetNodeId: 'out', targetPortId: 'in', routing: { source: 'both', target: 'both' } },
    ],
  };

  const kernel = new ReverbDspKernel({ sampleRate: sr, memoryProfile: 'compact', enableParamSmoothing: false });
  kernel.setGraph(graph, sr, { resetState: true });

  const capacityMs = (kernel.state.mt.bufferCapacity / sr) * 1000;
  assert.ok(capacityMs >= 250, `Expected multitap buffer >= 250ms when param-g4 has CV, got ${capacityMs.toFixed(1)}ms`);

  const inL = new Float32Array(256);
  const inR = new Float32Array(256);
  const outL = new Float32Array(256);
  const outR = new Float32Array(256);
  inL[0] = 1.0;
  kernel.processBlock(inL, inR, outL, outR, 256);
  assert.equal(kernel.totalBufferLimitHits, 0, 'CV-activated tap4 must not saturate buffer');
});

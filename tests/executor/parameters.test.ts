/**
 * M2.2.37 — Parameter Lifecycle, Conditional Causality Guard, Conservative Mode,
 * Single-Advance Smoothing, Audio-Rate CV & Safe Delay Buffer Resize Tests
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

test('M2.2.37 & M2.2.0-D: Unknown params return invalid_update; conditional causality changes require recompile unless conservativeCausality=true', () => {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('ap', 'allpass', { delayMs: 5, gain: 0.7 }),
    makeNode('ps', 'pitchShift', { semitones: 12, windowMs: 25, mix: 1.0 }),
    makeNode('ch', 'chorus', { rate: 1, depth: 2, mix: 1.0 }),
    makeNode('mix', 'mixer', { gain1: 1, gain2: 0, gain3: 0, gain4: 0, masterGain: 1 }),
    makeNode('f4', 'fdn4', { decay: 0.8 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    makeEdge('e1', 'in', 'ap'),
    makeEdge('e2', 'ap', 'ps'),
    makeEdge('e3', 'ps', 'ch'),
    makeEdge('e4', 'ch', 'mix', 'out', 'in-1'),
    makeEdge('e5', 'mix', 'f4', 'out', 'in-1'),
    makeEdge('e6', 'f4', 'out', 'out-1', 'in'),
  ];

  // Exact compilation (conservativeCausality: false)
  const exact = compileVisualAndPrepareCausalExecutor(
    nodes,
    edges,
    {},
    { sampleRate: 48000, conservativeCausality: false },
    { enableParamSmoothing: true },
  );
  const exec = exact.executor!;

  // Unknown parameter -> invalid_update (NEVER hot_update_only!)
  const unk = exec.updateParameter('ap', 'nonExistentParam', 0.5);
  assert.equal(unk.applied, false);
  assert.equal(unk.action, 'invalid_update');

  // Unknown node -> invalid_update
  const unkNode = exec.updateParameter('ghostNode', 'gain', 0.5);
  assert.equal(unkNode.applied, false);
  assert.equal(unkNode.action, 'invalid_update');

  // Bypass toggle -> recompile_required_causality_change
  const byp = exec.updateParameter('ap', 'bypassed', 1);
  assert.equal(byp.applied, false);
  assert.equal(byp.action, 'recompile_required_causality_change');

  // Allpass gain 0.7 -> 0.0 flips direct feedthrough -> recompile_required_causality_change
  const apFlip = exec.updateParameter('ap', 'gain', 0.0);
  assert.equal(apFlip.applied, false);
  assert.equal(apFlip.action, 'recompile_required_causality_change');

  // Allpass gain 0.7 -> 0.5 stays non-zero -> hot_update_only
  const apSafe = exec.updateParameter('ap', 'gain', 0.5);
  assert.equal(apSafe.applied, true);
  assert.equal(apSafe.action, 'hot_update_only');

  // PitchShift mix 1.0 -> 0.5 introduces dry direct feedthrough -> recompile_required_causality_change
  const psFlip = exec.updateParameter('ps', 'mix', 0.5);
  assert.equal(psFlip.applied, false);
  assert.equal(psFlip.action, 'recompile_required_causality_change');

  // Chorus mix 1.0 -> 0.5 introduces dry direct feedthrough -> recompile_required_causality_change
  const chFlip = exec.updateParameter('ch', 'mix', 0.5);
  assert.equal(chFlip.applied, false);
  assert.equal(chFlip.action, 'recompile_required_causality_change');

  // Mixer gain2 0 -> 0.5 activates muted input port -> recompile_required_causality_change
  const mixFlip = exec.updateParameter('mix', 'gain2', 0.5);
  assert.equal(mixFlip.applied, false);
  assert.equal(mixFlip.action, 'recompile_required_causality_change');

  // FDN4 decay 0.8 -> 0 flips zero/non-zero feedthrough -> recompile_required_causality_change
  const fdnFlip = exec.updateParameter('f4', 'decay', 0);
  assert.equal(fdnFlip.applied, false);
  assert.equal(fdnFlip.action, 'recompile_required_causality_change');

  // Conservative causality mode: because schedule already assumed worst-case direct feedthrough,
  // allpass gain 0.7 -> 0 -> 0.7, pitchShift mix 1 -> 0.5, mixer gain2 0 -> 0.5, FDN decay 0.8 -> 0 are safe hot updates!
  const cons = compileVisualAndPrepareCausalExecutor(
    nodes,
    edges,
    {},
    { sampleRate: 48000, conservativeCausality: true },
    { enableParamSmoothing: true },
  );
  assert.equal(cons.compileResult.ok, true);
  const cExec = cons.executor!;
  assert.equal(cExec.updateParameter('ap', 'gain', 0.0).applied, true);
  assert.equal(cExec.updateParameter('ap', 'gain', 0.7).applied, true);
  assert.equal(cExec.updateParameter('ps', 'mix', 0.5).applied, true);
  assert.equal(cExec.updateParameter('ch', 'mix', 0.5).applied, true);
  assert.equal(cExec.updateParameter('mix', 'gain2', 0.5).applied, true);
  assert.equal(cExec.updateParameter('f4', 'decay', 0).applied, true);
});

test('M2.2.37: Parameter smoothing advances EXACTLY once per sample on multi-row FDN4 and converges monotonically without zipper discontinuities', () => {
  const sr = 48000;
  const id4 = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];
  const built = compileVisualAndPrepareCausalExecutor(
    [
      makeNode('in', 'audioIn'),
      makeNode('f4', 'fdn4', { matrix: id4, decay: 0.2 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'f4', 'out', 'in-1'), makeEdge('e2', 'f4', 'out', 'out-1', 'in')],
    {},
    { sampleRate: sr },
    { enableParamSmoothing: true },
  );
  const exec = built.executor!;
  const res = exec.updateParameter('f4', 'decay', 0.8);
  assert.equal(res.applied, true);

  const N = 2048;
  const dc = new Float32Array(N).fill(1.0);
  const outL = new Float32Array(N);
  const outR = new Float32Array(N);
  exec.processBlock(dc, dc, outL, outR, N);

  // Check exact 1-step exponential smoother coefficient for 8ms @ 48kHz (SMOOTHING_MS_BY_NODE_TYPE.fdn4.decay):
  // coeff = 1 - exp(-1 / (0.008 * 48000))
  const expectedCoeff = 1 - Math.exp(-1 / (0.008 * sr));
  const expectedFirst = 0.2 + (0.8 - 0.2) * expectedCoeff;
  assert.ok(
    Math.abs(outL[0] - expectedFirst) < 1e-6,
    `FDN4 smoothing must step ONCE per sample: expected ${expectedFirst}, got ${outL[0]}`,
  );

  // Monotonic convergence from 0.2 toward 0.8
  for (let i = 1; i < N; i++) {
    assert.ok(outL[i] >= outL[i - 1] - 1e-9, `Non-monotonic smoothing step at ${i}`);
  }
  assert.ok(outL[N - 1] > 0.78 && outL[N - 1] <= 0.800001);
});

test('M2.2.37: Delay buffer expansion via updateParameter() happens outside hot loop and preserves existing delay history', () => {
  const sr = 48000;
  const built = compileVisualAndPrepareCausalExecutor(
    [
      makeNode('in', 'audioIn'),
      makeNode('d', 'delay', { delayMs: 2.0, feedback: 0, damping: 0 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'd'), makeEdge('e2', 'd', 'out', 'out', 'in')],
    {},
    { sampleRate: sr, memoryProfile: 'flexible' },
    { enableParamSmoothing: false },
  );
  const exec = built.executor!;

  // Feed an impulse at sample 0 and run 50 samples (so impulse sits 50 samples back in delay line)
  const inA = new Float32Array(50);
  inA[0] = 1.0;
  exec.processBlock(inA, inA, new Float32Array(50), new Float32Array(50), 50);

  // Expand delayMs dramatically to 1500 ms (forces buffer_resize_required on flexible profile)
  const upd = exec.updateParameter('d', 'delayMs', 1500);
  assert.equal(upd.applied, true);
  assert.equal(upd.action, 'buffer_resize_required');
  assert.equal(upd.bufferResized, true);

  // Now set delayMs back to 2.0 ms (96 samples) and run 60 more samples ->
  // The original impulse written at t=0 MUST still emerge at t=96 (offset 46 of second block)!
  const upd2 = exec.updateParameter('d', 'delayMs', 2.0);
  assert.equal(upd2.applied, true);
  const outL = new Float32Array(60);
  const outR = new Float32Array(60);
  exec.processBlock(new Float32Array(60), new Float32Array(60), outL, outR, 60);
  assert.ok(Math.abs(outL[46] - 1.0) < 1e-5, `Expected preserved history impulse at offset 46, got ${outL[46]}`);
});

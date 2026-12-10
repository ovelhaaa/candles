/**
 * M2.3.0-A — Causality-Safe State Transfer Integration Tests
 *
 * Verifies that `transferCompatibleStateFrom()` NEVER transfers a smoothed parameter
 * value or stale buffer state across a causality-changing parameter boundary:
 *  - allpass `gain` 0.7 -> 0: resets smoothed gain so zero-feedthrough assumption holds
 *  - pitchShift `mix` 0.5 -> 1: resets smoothed mix so zero-feedthrough assumption holds
 *  - mixer `gain1` 1 -> 0: resets smoothed gain1 immediately
 *  - fdn4 `decay` 0.8 -> 0: resets smoothed decay immediately
 *  - sampleRate mismatch: forces global reset (`compatible: false`)
 *  - bypass state toggle & CV modulation wiring change: resets affected node/param cleanly
 *  - audioFile asset & playback cursor preservation across compatible plan swaps
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualAndPrepareCausalExecutor } from '../../src/dsp/executor';
import { NODE_TYPES } from '../../src/config/nodeTypes';
import { PRESETS } from '../../src/config/presets';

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
) {
  return {
    id,
    source,
    target,
    sourceHandle,
    targetHandle,
    data: { sourceChannel: 'both', targetChannel: 'both' },
  };
}

function makeSimpleVisualGraph(
  nodeId: string,
  nodeType: string,
  paramOverrides: Record<string, any>,
  opts: { bypassed?: boolean; extraNodes?: any[]; extraEdges?: any[]; targetHandle?: string; sourceHandle?: string } = {},
) {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode(nodeId, nodeType, paramOverrides, { bypassed: Boolean(opts.bypassed) }),
    makeNode('out', 'audioOut', { limiter: 0 }),
    ...(opts.extraNodes ?? []),
  ];
  const edges = [
    makeEdge('e1', 'in', nodeId, 'out', opts.targetHandle ?? 'in-1'),
    makeEdge('e2', nodeId, 'out', opts.sourceHandle ?? 'out', 'in-1'),
    ...(opts.extraEdges ?? []),
  ];
  return { nodes, edges };
}

test('M2.3.0-A: allpass gain 0.7 -> 0 resets smoothed gain immediately so zero-feedthrough holds on sample 0', () => {
  const gA = makeSimpleVisualGraph('ap1', 'allpass', { delayMs: 10, gain: 0.7 });
  const gB = makeSimpleVisualGraph('ap1', 'allpass', { delayMs: 10, gain: 0 });

  const a = compileVisualAndPrepareCausalExecutor(gA.nodes, gA.edges, {}, { sampleRate: 48000 }, { enableParamSmoothing: true });
  const b = compileVisualAndPrepareCausalExecutor(gB.nodes, gB.edges, {}, { sampleRate: 48000 }, { enableParamSmoothing: true });
  assert.ok(a.ok && a.executor);
  assert.ok(b.ok && b.executor);

  a.executor.processSample(1, 1);
  for (let i = 0; i < 64; i++) a.executor.processSample(0, 0);

  const report = b.executor.transferCompatibleStateFrom(a.executor);
  assert.equal(report.compatible, true);
  const apDecision = report.decisions.find((d) => d.nodeId === 'ap1');
  assert.ok(apDecision);
  assert.ok(
    apDecision.resetParams.includes('gain'),
    `Expected gain in resetParams on causality boundary 0.7->0, got ${JSON.stringify(apDecision)}`,
  );

  // With gain=0 (pure delay, zero direct feedthrough), sample 0 of B must not leak -0.7 * 1.0 feedthrough
  const [yL, yR] = b.executor.processSample(1.0, 1.0);
  assert.ok(
    Math.abs(yL) < 1e-6 && Math.abs(yR) < 1e-6,
    `Causality violation: allpass with gain=0 leaked direct feedthrough yL=${yL}, yR=${yR}`,
  );

  a.executor.dispose();
  b.executor.dispose();
});

test('M2.3.0-A: pitchShift mix 0.5 -> 1.0 resets smoothed mix so zero direct feedthrough holds', () => {
  const gA = makeSimpleVisualGraph('ps1', 'pitchShift', { semitones: 12, mix: 0.5, windowMs: 40 });
  const gB = makeSimpleVisualGraph('ps1', 'pitchShift', { semitones: 12, mix: 1.0, windowMs: 40 });

  const a = compileVisualAndPrepareCausalExecutor(gA.nodes, gA.edges, {}, { sampleRate: 48000 }, { enableParamSmoothing: true });
  const b = compileVisualAndPrepareCausalExecutor(gB.nodes, gB.edges, {}, { sampleRate: 48000 }, { enableParamSmoothing: true });
  assert.ok(a.ok && a.executor);
  assert.ok(b.ok && b.executor);

  for (let i = 0; i < 32; i++) a.executor.processSample(0, 0);

  const report = b.executor.transferCompatibleStateFrom(a.executor);
  const psDecision = report.decisions.find((d) => d.nodeId === 'ps1');
  assert.ok(psDecision);
  assert.ok(
    psDecision.resetParams.includes('mix'),
    `Expected mix in resetParams on 0.5->1.0 causality boundary, got ${JSON.stringify(psDecision)}`,
  );

  const [yL, yR] = b.executor.processSample(1.0, 1.0);
  assert.ok(
    Math.abs(yL) < 1e-6 && Math.abs(yR) < 1e-6,
    `Causality violation: pitchShift mix=1.0 leaked dry feedthrough yL=${yL}, yR=${yR}`,
  );

  a.executor.dispose();
  b.executor.dispose();
});

test('M2.3.0-A: mixer gain1 1 -> 0 resets smoothed gain1 immediately on causality boundary', () => {
  const gA = makeSimpleVisualGraph('m1', 'mixer', { gain1: 1.0, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 });
  const gB = makeSimpleVisualGraph('m1', 'mixer', { gain1: 0, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 });

  const a = compileVisualAndPrepareCausalExecutor(gA.nodes, gA.edges, {}, { sampleRate: 48000 }, { enableParamSmoothing: true });
  const b = compileVisualAndPrepareCausalExecutor(gB.nodes, gB.edges, {}, { sampleRate: 48000 }, { enableParamSmoothing: true });
  assert.ok(a.ok && a.executor);
  assert.ok(b.ok && b.executor);

  a.executor.processSample(1.0, 1.0);
  const report = b.executor.transferCompatibleStateFrom(a.executor);
  const mDec = report.decisions.find((d) => d.nodeId === 'm1');
  assert.ok(mDec?.resetParams.includes('gain1'));

  const [yL, yR] = b.executor.processSample(1.0, 1.0);
  assert.equal(yL, 0);
  assert.equal(yR, 0);

  a.executor.dispose();
  b.executor.dispose();
});

test('M2.3.0-A: fdn4 decay 0.8 -> 0 resets smoothed decay across causality boundary', () => {
  const preset = PRESETS.find((p) => p.name === '4x4 FDN Reverb');
  assert.ok(preset);
  const nodesB = JSON.parse(JSON.stringify(preset.nodes));
  const fdnNode = nodesB.find((n: { type?: string }) => n.type === 'fdn4');
  assert.ok(fdnNode);
  fdnNode.data.params.decay.value = 0;

  const a = compileVisualAndPrepareCausalExecutor(preset.nodes as any, preset.edges as any, {}, { sampleRate: 48000 });
  const b = compileVisualAndPrepareCausalExecutor(nodesB, preset.edges as any, {}, { sampleRate: 48000 });
  assert.ok(a.ok && a.executor);
  assert.ok(b.ok && b.executor);

  for (let i = 0; i < 64; i++) a.executor.processSample(i === 0 ? 1 : 0, i === 0 ? 1 : 0);
  const report = b.executor.transferCompatibleStateFrom(a.executor);
  const dec = report.decisions.find((d) => d.nodeId === fdnNode.id);
  assert.ok(dec);
  assert.ok(
    dec.resetParams.includes('decay'),
    `Expected fdn4 decay in resetParams when crossing 0.8->0, got ${JSON.stringify(dec)}`,
  );

  a.executor.dispose();
  b.executor.dispose();
});

test('M2.3.0-A: sampleRate mismatch forces global reset with compatible=false', () => {
  const g = makeSimpleVisualGraph('d1', 'delay', { delayMs: 25, feedback: 0 });
  const a = compileVisualAndPrepareCausalExecutor(g.nodes, g.edges, {}, { sampleRate: 44100 });
  const b = compileVisualAndPrepareCausalExecutor(g.nodes, g.edges, {}, { sampleRate: 48000 });
  assert.ok(a.ok && a.executor);
  assert.ok(b.ok && b.executor);

  a.executor.processSample(1, 1);
  const report = b.executor.transferCompatibleStateFrom(a.executor);
  assert.equal(report.compatible, false);
  assert.ok(report.globalResetReason && report.globalResetReason.includes('Sample rate changed'));
  assert.equal(report.transferredNodeIds.length, 0);

  a.executor.dispose();
  b.executor.dispose();
});

test('M2.3.0-A: bypass toggle and CV modulation addition reset affected node/param cleanly', () => {
  const gActive = makeSimpleVisualGraph('lpf1', 'lpf', { cutoff: 1200 }, { bypassed: false });
  const gBypass = makeSimpleVisualGraph('lpf1', 'lpf', { cutoff: 1200 }, { bypassed: true });

  const a = compileVisualAndPrepareCausalExecutor(gActive.nodes, gActive.edges, {}, { sampleRate: 48000 });
  const b = compileVisualAndPrepareCausalExecutor(gBypass.nodes, gBypass.edges, {}, { sampleRate: 48000 });
  assert.ok(a.ok && a.executor);
  assert.ok(b.ok && b.executor);

  for (let i = 0; i < 16; i++) a.executor.processSample(1, 1);
  const repBypass = b.executor.transferCompatibleStateFrom(a.executor);
  assert.ok(repBypass.resetNodeIds.includes('lpf1'));

  const gWithCv = makeSimpleVisualGraph(
    'lpf1',
    'lpf',
    { cutoff: 1200 },
    {
      extraNodes: [makeNode('k1', 'knob', { value: 0.5 })],
      extraEdges: [makeEdge('ecv', 'k1', 'lpf1', 'out', 'in-2')],
    },
  );
  const c = compileVisualAndPrepareCausalExecutor(gWithCv.nodes, gWithCv.edges, {}, { sampleRate: 48000 });
  assert.ok(c.ok && c.executor);
  const repCv = c.executor.transferCompatibleStateFrom(a.executor);
  const lpfCvDec = repCv.decisions.find((d) => d.nodeId === 'lpf1');
  assert.ok(lpfCvDec);
  assert.ok(lpfCvDec.resetParams.includes('cutoff'), `Expected cutoff reset on CV wiring change, got ${JSON.stringify(lpfCvDec)}`);

  a.executor.dispose();
  b.executor.dispose();
  c.executor.dispose();
});

test('M2.3.0-A: audioFile asset & playback cursor survive compatible state transfer', () => {
  const nodesA = [
    makeNode('af1', 'audioFile'),
    makeNode('g1', 'lpf', { cutoff: 8000 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    makeEdge('e1', 'af1', 'g1', 'out', 'in-1'),
    makeEdge('e2', 'g1', 'out', 'out', 'in-1'),
  ];
  const nodesB = [
    makeNode('af1', 'audioFile'),
    makeNode('g1', 'lpf', { cutoff: 4000 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];

  const a = compileVisualAndPrepareCausalExecutor(nodesA, edges, {}, { sampleRate: 48000 });
  const b = compileVisualAndPrepareCausalExecutor(nodesB, edges, {}, { sampleRate: 48000 });
  assert.ok(a.ok && a.executor);
  assert.ok(b.ok && b.executor);

  const buf = new Float32Array(256);
  for (let i = 0; i < buf.length; i++) buf[i] = (i + 1) / 256;
  a.executor.setAudioFile('af1', buf, buf, true);
  for (let i = 0; i < 10; i++) a.executor.processSample(0, 0);

  const rep = b.executor.transferCompatibleStateFrom(a.executor);
  assert.ok(rep.transferredNodeIds.includes('af1'));
  const [yL] = b.executor.processSample(0, 0);
  assert.ok(yL > 0.01, `Expected audioFile playback to continue smoothly after state transfer, got yL=${yL}`);

  a.executor.dispose();
  b.executor.dispose();
});

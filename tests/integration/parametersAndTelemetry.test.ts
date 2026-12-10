/**
 * M2.3.0-C & M2.3.0-D — Parameter Policy Enforcement & Multi-Output Telemetry Tests
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualAndPrepareCausalExecutor } from '../../src/dsp/executor';
import { NODE_TYPES } from '../../src/config/nodeTypes';
import { PRESETS } from '../../src/config/presets';

function makeNode(id: string, type: string, paramOverrides: Record<string, any> = {}) {
  const def = (NODE_TYPES as any)[type];
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(paramOverrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return { id, type, position: { x: 0, y: 0 }, data: { ...def, params } };
}

function makeDelayGraph(delayMs = 50) {
  return {
    nodes: [
      makeNode('in', 'audioIn'),
      makeNode('d1', 'delay', { delayMs, feedback: 0 }),
      makeNode('lpf1', 'lpf', { cutoff: 2000 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ],
    edges: [
      { id: 'e1', source: 'in', target: 'd1', sourceHandle: 'out', targetHandle: 'in-1', data: { sourceChannel: 'both', targetChannel: 'both' } },
      { id: 'e2', source: 'd1', target: 'lpf1', sourceHandle: 'out', targetHandle: 'in-1', data: { sourceChannel: 'both', targetChannel: 'both' } },
      { id: 'e3', source: 'lpf1', target: 'out', sourceHandle: 'out', targetHandle: 'in-1', data: { sourceChannel: 'both', targetChannel: 'both' } },
    ],
  };
}

test('M2.3.0-C: PARAMETER_POLICIES clamps out-of-range values and rejects NaN/Infinity cleanly', () => {
  const g = makeDelayGraph(50);
  const res = compileVisualAndPrepareCausalExecutor(g.nodes, g.edges, {}, { sampleRate: 48000 });
  assert.ok(res.ok && res.executor);

  const clampRes = res.executor.updateParameter('lpf1', 'cutoff', 999999);
  assert.equal(clampRes.ok, true);
  assert.equal(clampRes.applied, true);
  assert.equal(clampRes.clamped, true);
  assert.equal(clampRes.nominalValue, 999999);
  assert.ok(typeof clampRes.effectiveValue === 'number' && clampRes.effectiveValue <= 20000);

  const nanRes = res.executor.updateParameter('lpf1', 'cutoff', Number.NaN);
  assert.equal(nanRes.ok, false);
  assert.equal(nanRes.applied, false);
  assert.equal(nanRes.policyAction, 'REJECTED');

  const infRes = res.executor.updateParameter('d1', 'delayMs', Number.POSITIVE_INFINITY);
  assert.equal(infRes.ok, false);
  assert.equal(infRes.applied, false);
  assert.equal(infRes.policyAction, 'REJECTED');

  res.executor.dispose();
});

test('M2.3.0-C: allowSynchronousResize=false prevents real-time allocation and returns BUFFER_RESIZE_REQUIRED', () => {
  const g = makeDelayGraph(10);
  const res = compileVisualAndPrepareCausalExecutor(
    g.nodes,
    g.edges,
    {},
    { sampleRate: 48000, memoryProfile: 'compact' },
  );
  assert.ok(res.ok && res.executor);
  const bytesBefore = res.executor.getMemoryStats().totalTypedArrayBytes;
  const resizesBefore = res.executor.getMemoryStats().bufferResizes;

  const hotRes = res.executor.updateParameter('d1', 'delayMs', 15000, {
    allowSynchronousResize: false,
  });
  assert.equal(hotRes.applied, false);
  assert.equal(hotRes.bufferResized, false);
  assert.equal(hotRes.policyAction, 'BUFFER_RESIZE_REQUIRED');
  assert.equal(res.executor.getMemoryStats().totalTypedArrayBytes, bytesBefore);
  assert.equal(res.executor.getMemoryStats().bufferResizes, resizesBefore);

  const overBudget = res.executor.updateParameter('d1', 'delayMs', 15000, {
    allowSynchronousResize: true,
    memoryBudgetBytes: 1024,
  });
  assert.equal(overBudget.ok, false);
  assert.equal(overBudget.applied, false);
  assert.equal(overBudget.bufferResized, false);
  assert.equal(res.executor.getMemoryStats().totalTypedArrayBytes, bytesBefore);

  res.executor.dispose();
});

test('M2.3.0-D: FDN-4 and FDN-8 report complete multi-output telemetry with exact sample denominators', () => {
  const fdn4Preset = PRESETS.find((p) => p.name === '4x4 FDN Reverb');
  const fdn8Preset = PRESETS.find((p) => p.name === 'Giant Space (FDN-8)');
  assert.ok(fdn4Preset && fdn8Preset);

  for (const [preset, expectedType, expectedOutputs] of [
    [fdn4Preset, 'fdn4', 4],
    [fdn8Preset, 'fdn8', 8],
  ] as const) {
    const prep = compileVisualAndPrepareCausalExecutor(
      preset.nodes as any,
      preset.edges as any,
      {},
      { sampleRate: 48000 },
      { telemetryMode: 'diagnostic' },
    );
    assert.ok(prep.ok && prep.executor, `Expected ${preset.name} to compile & prepare`);

    const numSamples = 4096;
    const inL = new Float32Array(numSamples);
    const inR = new Float32Array(numSamples);
    inL[0] = 1.0;
    inR[0] = 0.8;
    const outL = new Float32Array(numSamples);
    const outR = new Float32Array(numSamples);
    prep.executor.processBlock(inL, inR, outL, outR, numSamples);

    const diag = prep.executor.getDiagnostics();
    const fdnTel = diag.nodeTelemetry.find((t) => t.nodeType === expectedType);
    assert.ok(fdnTel, `Missing telemetry for ${expectedType} in ${preset.name}`);
    assert.equal(fdnTel.outputCount, expectedOutputs);
    assert.equal(fdnTel.sampleCount, numSamples);
    assert.ok(Array.isArray(fdnTel.perOutput) && fdnTel.perOutput.length === expectedOutputs);

    for (let k = 0; k < expectedOutputs; k++) {
      const po = fdnTel.perOutput[k];
      assert.equal(po.outputPort, `out-${k + 1}`);
      assert.ok(po.peak > 0, `Expected non-zero peak on ${expectedType} ${po.outputPort}`);
      assert.ok(po.energy > 0, `Expected non-zero energy on ${expectedType} ${po.outputPort}`);
      assert.ok(po.rms > 0, `Expected non-zero rms on ${expectedType} ${po.outputPort}`);
    }

    const sumEnergy = fdnTel.perOutput.reduce((acc, po) => acc + po.energy, 0);
    const expectedRms = Math.sqrt(sumEnergy / (numSamples * expectedOutputs));
    assert.ok(
      Math.abs(fdnTel.rms - expectedRms) < 1e-6,
      `Aggregate RMS mismatch on ${expectedType}: got ${fdnTel.rms}, expected ${expectedRms}`,
    );
    assert.ok(fdnTel.channelEnergyL > 0 && fdnTel.channelEnergyR > 0);

    prep.executor.dispose();
  }
});

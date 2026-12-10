/**
 * M2.3.1–M2.3.9 — Dual-Engine AudioWorklet Core, Protocol & Atomic Swap Tests
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { DualEngineProcessorCore } from '../../src/audio/dualEngineProcessorCore';
import {
  RUNTIME_PROTOCOL_VERSION,
  WorkletOutboundMessage,
} from '../../src/audio/protocol';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { PRESETS } from '../../src/config/presets';

function makeCore(sampleRate = 48000, defaultMemoryBudgetBytes = 64 * 1024 * 1024) {
  const messages: WorkletOutboundMessage[] = [];
  const core = new DualEngineProcessorCore({
    sampleRate,
    defaultMemoryBudgetBytes,
    onPostMessage: (m) => messages.push(m),
  });
  return { core, messages };
}

function runQuanta(core: DualEngineProcessorCore, quantaCount: number, impulseFirst = false) {
  const outL = new Float32Array(128 * quantaCount);
  const outR = new Float32Array(128 * quantaCount);
  const inL = new Float32Array(128);
  const inR = new Float32Array(128);
  const qOutL = new Float32Array(128);
  const qOutR = new Float32Array(128);
  for (let q = 0; q < quantaCount; q++) {
    inL.fill(0);
    inR.fill(0);
    if (impulseFirst && q === 0) {
      inL[0] = 1.0;
      inR[0] = 1.0;
    }
    core.processQuantum(inL, inR, qOutL, qOutR, 128);
    outL.set(qOutL, q * 128);
    outR.set(qOutR, q * 128);
  }
  return { outL, outR };
}

test('M2.3 protocol rejects unsupported schemaVersion & stale planRevision while preserving active audio', () => {
  const fdn = PRESETS.find((p) => p.name === '4x4 FDN Reverb')!;
  const compiled = compileVisualGraph(fdn.nodes as any, fdn.edges as any, {}, { sampleRate: 48000 });
  assert.ok(compiled.ok && compiled.ir);

  const { core, messages } = makeCore(48000);

  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 1,
    graphRevision: 5,
    planRevision: 5,
    engineType: 'causal_topological_v1',
    ir: compiled.ir,
    autoActivate: true,
  });
  // Run 12 quanta (~32ms) so impulse is circulating inside the 4x4 FDN delay lines
  runQuanta(core, 12, true);
  assert.equal(core.getActiveEngine(), 'causal_topological_v1');
  assert.equal(core.getRuntimeState(), 'ACTIVE');

  core.handleMessage({
    type: 'RESET',
    schemaVersion: 999 as any,
    requestId: 2,
    graphRevision: 5,
    planRevision: 5,
    engineType: 'causal_topological_v1',
  });
  const protoRej = messages.find((m) => m.type === 'PLAN_REJECTED' && m.code === 'UNSUPPORTED_PROTOCOL_VERSION');
  assert.ok(protoRej && protoRej.type === 'PLAN_REJECTED' && protoRej.activePlanPreserved);

  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 3,
    graphRevision: 3,
    planRevision: 3,
    engineType: 'causal_topological_v1',
    ir: compiled.ir,
    autoActivate: true,
  });
  const staleRej = messages.find((m) => m.type === 'PLAN_REJECTED' && m.code === 'STALE_PLAN_REVISION');
  assert.ok(staleRej && staleRej.type === 'PLAN_REJECTED' && staleRej.stale && staleRej.activePlanPreserved);

  // Run 20 more quanta (~53ms) to capture FDN reverb reflections
  const { outL } = runQuanta(core, 20, false);
  const tailPeak = outL.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(tailPeak > 1e-4, `Expected active reverb tail to continue undisturbed, got peak=${tailPeak}`);
  assert.equal(core.buildPerformanceSnapshot().activePlanRevision, 5);
});

test('M2.3 atomic quantum-boundary transitions: state_preserving_swap, linear_crossfade, and memory fallback fade_out_swap_fade_in', () => {
  const fdn = PRESETS.find((p) => p.name === '4x4 FDN Reverb')!;
  const compiled1 = compileVisualGraph(fdn.nodes as any, fdn.edges as any, {}, { sampleRate: 48000 });
  assert.ok(compiled1.ok && compiled1.ir);

  const nodes2 = JSON.parse(JSON.stringify(fdn.nodes));
  const fdnNode = nodes2.find((n: { type?: string }) => n.type === 'fdn4');
  fdnNode.data.params.decay.value = 0.72;
  const compiled2 = compileVisualGraph(nodes2, fdn.edges as any, {}, { sampleRate: 48000 });
  assert.ok(compiled2.ok && compiled2.ir);

  const { core, messages } = makeCore(48000);

  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 1,
    graphRevision: 1,
    planRevision: 1,
    engineType: 'causal_topological_v1',
    ir: compiled1.ir,
    autoActivate: true,
  });
  runQuanta(core, 16, true);

  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 2,
    graphRevision: 2,
    planRevision: 2,
    engineType: 'causal_topological_v1',
    ir: compiled2.ir,
    options: { transitionStrategy: 'linear_crossfade', preserveState: true },
    autoActivate: true,
  });

  const q1 = runQuanta(core, 1, false);
  assert.equal(core.getRuntimeState(), 'TRANSITIONING');
  const q2 = runQuanta(core, 1, false);
  assert.equal(core.getRuntimeState(), 'ACTIVE');

  for (const s of [...q1.outL, ...q2.outL]) {
    assert.ok(Number.isFinite(s), 'Non-finite sample during crossfade');
  }

  const activated2 = messages.find((m) => m.type === 'PLAN_ACTIVATED' && m.planRevision === 2);
  assert.ok(activated2 && activated2.type === 'PLAN_ACTIVATED');
  assert.equal(activated2.actualTransitionStrategy, 'linear_crossfade');

  const singlePlanBytes = core.buildPerformanceSnapshot().memoryBytes;
  // M3.1.0-B: 1.45x singlePlanBytes CANNOT hold active + candidate concurrently -> MUST be rejected while preserving plan 2!
  const impossibleTightBudget = Math.floor(singlePlanBytes * 1.45);
  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 3,
    graphRevision: 3,
    planRevision: 3,
    engineType: 'causal_topological_v1',
    ir: compiled1.ir,
    options: {
      transitionStrategy: 'linear_crossfade',
      memoryBudgetBytes: impossibleTightBudget,
    },
    autoActivate: true,
  });
  const rejected3 = messages.find((m) => m.type === 'PLAN_REJECTED' && m.planRevision === 3);
  assert.ok(rejected3 && rejected3.type === 'PLAN_REJECTED');
  assert.equal(rejected3.activePlanPreserved, true);
  assert.equal(core.buildPerformanceSnapshot().activePlanRevision, 2);

  // Explicit fade_out_swap_fade_in within honest concurrent budget succeeds cleanly via FADE_OUT -> SWAP(0) -> FADE_IN
  const honestConcurrentBudget = Math.floor(singlePlanBytes * 2.5) + 65536;
  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 4,
    graphRevision: 4,
    planRevision: 4,
    engineType: 'causal_topological_v1',
    ir: compiled1.ir,
    options: {
      transitionStrategy: 'fade_out_swap_fade_in',
      memoryBudgetBytes: honestConcurrentBudget,
    },
    autoActivate: true,
  });
  // Quantum 1: fade_out -> swap at 0; Quantum 2: fade_in -> ACTIVE
  runQuanta(core, 2, false);
  const activated4 = messages.find((m) => m.type === 'PLAN_ACTIVATED' && m.planRevision === 4);
  assert.ok(activated4 && activated4.type === 'PLAN_ACTIVATED');
  assert.equal(activated4.actualTransitionStrategy, 'fade_out_swap_fade_in');
  assert.equal(activated4.transitionDetails?.swapBoundaryGain, 0);
  assert.equal(core.getRuntimeState(), 'ACTIVE');
});

test('M2.3 invalid/over-budget candidate rejection preserves active causal audio without silence or fallback to legacy', () => {
  const fdn = PRESETS.find((p) => p.name === '4x4 FDN Reverb')!;
  const compiled = compileVisualGraph(fdn.nodes as any, fdn.edges as any, {}, { sampleRate: 48000 });
  assert.ok(compiled.ok && compiled.ir);

  const { core, messages } = makeCore(48000);
  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 1,
    graphRevision: 1,
    planRevision: 1,
    engineType: 'causal_topological_v1',
    ir: compiled.ir,
    autoActivate: true,
  });
  runQuanta(core, 12, true);

  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 2,
    graphRevision: 2,
    planRevision: 2,
    engineType: 'causal_topological_v1',
    ir: compiled.ir,
    options: { memoryBudgetBytes: 256 },
    autoActivate: true,
  });
  const rej = messages.find((m) => m.type === 'PLAN_REJECTED' && m.planRevision === 2);
  assert.ok(rej && rej.type === 'PLAN_REJECTED' && rej.activePlanPreserved);
  assert.equal(core.getActiveEngine(), 'causal_topological_v1');
  assert.equal(core.buildPerformanceSnapshot().activePlanRevision, 1);

  const { outL } = runQuanta(core, 20, false);
  const peak = outL.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(peak > 1e-4, `Active audio plan must keep playing after rejected candidate; peak=${peak}`);
});

test('M2.3 hot parameter updates, PANIC immediate silence, RESET, and audio asset retention across engine switches', () => {
  const tape = PRESETS.find((p) => p.name === 'Tape Echo')!;
  const compiled = compileVisualGraph(tape.nodes as any, tape.edges as any, {}, { sampleRate: 48000 });
  const normalized = normalizeDspGraph(tape.nodes as any, tape.edges as any, {});
  assert.ok(compiled.ok && compiled.ir && !normalized.hasErrors);

  const { core, messages } = makeCore(48000);

  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 1,
    graphRevision: 1,
    planRevision: 1,
    engineType: 'causal_topological_v1',
    ir: compiled.ir,
    autoActivate: true,
  });
  runQuanta(core, 2, true);

  const delayNode = tape.nodes.find((n) => n.type === 'delay' || n.type === 'modDelay')!;
  assert.ok(delayNode, 'Expected delay or modDelay node in Tape Echo');
  core.handleMessage({
    type: 'UPDATE_PARAMETERS',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 2,
    graphRevision: 1,
    planRevision: 1,
    engineType: 'causal_topological_v1',
    updates: [{ nodeId: delayNode.id, paramName: 'delayMs', value: 180 }],
  });
  const applied = messages.find((m) => m.type === 'PARAMETERS_APPLIED' && m.requestId === 2);
  assert.ok(applied);

  core.handleMessage({
    type: 'PANIC',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 3,
    graphRevision: 1,
    planRevision: 1,
    engineType: 'causal_topological_v1',
  });
  const panicAudio = runQuanta(core, 2, true);
  assert.equal(panicAudio.outL.reduce((m, v) => Math.max(m, Math.abs(v)), 0), 0);

  const dummyAsset = new Float32Array(256).fill(0.25);
  core.handleMessage({
    type: 'SET_AUDIO_ASSET',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 4,
    graphRevision: 1,
    planRevision: 1,
    engineType: 'causal_topological_v1',
    nodeId: 'af_test',
    left: dummyAsset,
    right: dummyAsset,
    assetSampleRate: 44100,
    playing: true,
  });
  const assetMsg = messages.find((m) => m.type === 'AUDIO_ASSET_APPLIED');
  assert.ok(assetMsg && assetMsg.type === 'AUDIO_ASSET_APPLIED' && assetMsg.sampleRateMismatch);

  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 5,
    graphRevision: 2,
    planRevision: 2,
    engineType: 'legacy_jacobi_1sample',
    legacyGraph: normalized.graph,
    autoActivate: true,
  });
  runQuanta(core, 2, false);
  assert.equal(core.getActiveEngine(), 'legacy_jacobi_1sample');

  core.handleMessage({
    type: 'REQUEST_DIAGNOSTICS',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 6,
    graphRevision: 2,
    planRevision: 2,
    engineType: 'legacy_jacobi_1sample',
  });
  const diagMsg = messages.find((m) => m.type === 'DIAGNOSTICS');
  assert.ok(diagMsg && diagMsg.type === 'DIAGNOSTICS');
  assert.equal(diagMsg.payload.audioAssets.length, 1);
  assert.equal(diagMsg.payload.audioAssets[0].nodeId, 'af_test');

  core.handleMessage({
    type: 'REMOVE_AUDIO_ASSET',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 7,
    graphRevision: 2,
    planRevision: 2,
    engineType: 'legacy_jacobi_1sample',
    nodeId: 'af_test',
  });
  assert.equal(core.buildDiagnosticsPayload().audioAssets.length, 0);
});

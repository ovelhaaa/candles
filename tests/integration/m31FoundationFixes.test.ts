/**
 * M3.1.0 Preliminary Hardening & Foundation Fixes Qualification Tests
 *
 * Covers:
 *  - M3.1.0-A: Favicon asset + HTML link present
 *  - M3.1.0-B: Honest peak transition memory accounting (active + outgoing + prepared + assets + scratch)
 *  - M3.1.0-C: Real 5-state `fade_out_swap_fade_in` state machine & discontinuity bounds
 *  - M3.1.0-D: Strict revision validation on `UPDATE_PARAMETERS` (engineType, planRevision, graphRevision)
 *  - M3.1.0-E: Arbitrary block sizes (16, 32, 64, 100, 128, 173, 192, 256, 512) bit-exact vs 128-sample blocks
 *  - M3.1.0-F: Strict causal baseline policy (never accepts hash mismatch as NUMERIC-MATCH on energy alone)
 *  - M3.1.0-G: Honest `prepareTimeMs: null` when clock unavailable & complexity guards
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { DualEngineProcessorCore } from '../../src/audio/dualEngineProcessorCore';
import { RUNTIME_PROTOCOL_VERSION, WorkletOutboundMessage } from '../../src/audio/protocol';
import { NODE_TYPES } from '../../src/config/nodeTypes';
import { PRESETS } from '../../src/config/presets';
import { compileDspGraph } from '../../src/dsp/compiler';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import {
  classifyCausalBaselineResult,
  compareAudioSampleBuffers,
} from '../../scripts/baseline-causal';

function makeNode(id: string, type: string, paramOverrides: Record<string, any> = {}) {
  const def = (NODE_TYPES as any)[type];
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(paramOverrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return { id, type, position: { x: 0, y: 0 }, data: { ...def, params } };
}

function compileGainGraph(gainValue: number, delayMs = 20, sampleRate = 48000) {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('d1', 'delay', { delayMs, feedback: 0.4 }),
    makeNode('m1', 'mixer', { gain1: gainValue, masterGain: 1.0 }),
    makeNode('out', 'audioOut', { limiter: 0, gain: 1.0 }),
  ];
  const edges = [
    { id: 'e1', source: 'in', target: 'd1', sourceHandle: 'out', targetHandle: 'in-1' },
    { id: 'e2', source: 'd1', target: 'm1', sourceHandle: 'out', targetHandle: 'in-1' },
    { id: 'e3', source: 'm1', target: 'out', sourceHandle: 'out', targetHandle: 'in-1' },
  ];
  const norm = normalizeDspGraph(nodes as any, edges as any, {});
  const compiled = compileDspGraph(norm.graph, {
    sampleRate,
    memoryProfile: 'flexible',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.equal(compiled.ok, true);
  assert.ok(compiled.ir);
  return { graph: norm.graph, ir: compiled.ir! };
}

test('M3.1.0-A: favicon.svg exists in public/ and is linked from index.html', () => {
  const svgPath = path.resolve(process.cwd(), 'public/favicon.svg');
  const htmlPath = path.resolve(process.cwd(), 'index.html');
  assert.equal(fs.existsSync(svgPath), true, 'public/favicon.svg must exist');
  const svgContent = fs.readFileSync(svgPath, 'utf-8');
  assert.ok(svgContent.includes('<svg'), 'favicon.svg must be valid SVG');
  const html = fs.readFileSync(htmlPath, 'utf-8');
  assert.ok(
    html.includes('rel="icon"') && html.includes('./favicon.svg'),
    'index.html must reference ./favicon.svg',
  );
});

test('M3.1.0-B: Transition memory accounting rejects over-budget candidate and preserves active plan', () => {
  const messages: WorkletOutboundMessage[] = [];
  const sampleRate = 48000;
  const planA = compileGainGraph(0.8, 100, sampleRate);
  const planB = compileGainGraph(0.5, 100, sampleRate);

  const core = new DualEngineProcessorCore({
    sampleRate,
    onPostMessage: (m) => messages.push(m),
    defaultMemoryBudgetBytes: 64 * 1024 * 1024,
  });

  // 1. Activate plan A cleanly
  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 1,
    graphRevision: 1,
    planRevision: 1,
    engineType: 'causal_topological_v1',
    ir: planA.ir,
    autoActivate: true,
  });
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);
  const inL = new Float32Array(128).fill(0.25);
  core.processQuantum(inL, inL, outL, outR, 128);

  const activeBytes = core.getActiveCausalExecutor()!.getMemoryStats().totalTypedArrayBytes;
  assert.ok(activeBytes > 0, 'Active plan must have non-zero typed array footprint');

  // 2. Attempt to prepare plan B with a tight budget that fits 1 plan alone,
  //    but CANNOT fit activePlan + candidatePlan + scratch concurrently!
  const tightBudget = Math.floor(activeBytes * 1.4);
  messages.length = 0;
  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 2,
    graphRevision: 2,
    planRevision: 2,
    engineType: 'causal_topological_v1',
    ir: planB.ir,
    options: {
      memoryBudgetBytes: tightBudget,
      transitionStrategy: 'linear_crossfade',
    },
    autoActivate: true,
  });

  const rejected = messages.find((m) => m.type === 'PLAN_REJECTED');
  assert.ok(rejected && rejected.type === 'PLAN_REJECTED', 'Over-budget candidate MUST be rejected');
  assert.equal(rejected.activePlanPreserved, true, 'Active plan must be preserved on rejection');
  assert.ok(rejected.memoryBreakdown, 'Rejection must include honest memory breakdown');
  assert.equal(rejected.memoryBreakdown!.activePlanBytes, activeBytes);
  assert.ok(rejected.memoryBreakdown!.scratchBufferBytes > 0);

  // 3. Verify active plan A is STILL intact and running cleanly
  assert.equal(core.buildPerformanceSnapshot().activePlanRevision, 1);
  assert.equal(core.getRuntimeState(), 'ACTIVE');
  core.processQuantum(inL, inL, outL, outR, 128);
  assert.equal(outL.every(Number.isFinite), true);
});

test('M3.1.0-C: Real fade_out_swap_fade_in state machine ramps to exact 0 before swap and avoids step clicks', () => {
  const messages: WorkletOutboundMessage[] = [];
  const sampleRate = 48000;

  // Build pure gain/polarity graphs (no delay) so DC amplitude inversion (+0.8 -> -0.8) would be immediate without fade
  const buildPureScale = (expr: string) => {
    const nodes = [
      makeNode('in', 'audioIn'),
      makeNode('op1', 'math', { expression: expr }),
      makeNode('out', 'audioOut', { limiter: 0, gain: 1.0 }),
    ];
    const edges = [
      { id: 'e1', source: 'in', target: 'op1', sourceHandle: 'out', targetHandle: 'in-1' },
      { id: 'e2', source: 'op1', target: 'out', sourceHandle: 'out', targetHandle: 'in-1' },
    ];
    const norm = normalizeDspGraph(nodes as any, edges as any, {});
    const compiled = compileDspGraph(norm.graph, {
      sampleRate,
      memoryProfile: 'flexible',
      temporalSemantics: 'causal_topological_v1',
    });
    assert.ok(compiled.ok && compiled.ir);
    return compiled.ir!;
  };

  const irPos = buildPureScale('a');
  const irNeg = buildPureScale('-a'); // Worst-case polarity inversion (+0.8 -> -0.8 = 1.6 step without fade!)

  const core = new DualEngineProcessorCore({
    sampleRate,
    onPostMessage: (m) => messages.push(m),
  });

  // Activate +1.0 plan
  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 1,
    graphRevision: 1,
    planRevision: 1,
    engineType: 'causal_topological_v1',
    ir: irPos,
    options: { enableParamSmoothing: false },
    autoActivate: true,
  });

  const dcIn = new Float32Array(128).fill(0.8);
  const outL = new Float32Array(128);
  const outR = new Float32Array(128);

  // Settle plan 1
  core.processQuantum(dcIn, dcIn, outL, outR, 128);
  assert.ok(Math.abs(outL[127] - 0.8) < 1e-4, `Expected settled +0.8, got ${outL[127]}`);

  // Queue polarity-inverted plan with fade_out_swap_fade_in
  messages.length = 0;
  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 2,
    graphRevision: 2,
    planRevision: 2,
    engineType: 'causal_topological_v1',
    ir: irNeg,
    options: {
      enableParamSmoothing: false,
      transitionStrategy: 'fade_out_swap_fade_in',
      preserveState: false,
      resetState: true,
    },
    autoActivate: true,
  });

  // Render 3 quanta (384 samples): Q1 = fade_out (128), Q2 = fade_in (128), Q3 = settled (-0.8)
  const fullOut = new Float32Array(384);
  for (let q = 0; q < 3; q++) {
    const qOutL = new Float32Array(128);
    const qOutR = new Float32Array(128);
    core.processQuantum(dcIn, dcIn, qOutL, qOutR, 128);
    fullOut.set(qOutL, q * 128);
    if (q === 0) {
      // At the end of Q1, fade-out must have reached exact 0.0 and swapped to fade_in!
      assert.equal(qOutL[127], 0, 'Last fade-out sample must hit exact 0.0');
      assert.equal(core.getFadePhase(), 'fade_in');
    }
  }

  // Check PLAN_ACTIVATED transitionDetails
  const activated = messages.find((m) => m.type === 'PLAN_ACTIVATED');
  assert.ok(activated && activated.type === 'PLAN_ACTIVATED');
  assert.equal(activated.transitionDetails?.fadeOutSamples, 128);
  assert.equal(activated.transitionDetails?.fadeInSamples, 128);
  assert.equal(activated.transitionDetails?.swapBoundaryGain, 0);

  // Verify max sample-to-sample jump across entire polarity inversion is bounded by ramp slope (0.8 / 128 ~ 0.00625)
  let maxJump = Math.abs(fullOut[0] - 0.8);
  for (let i = 1; i < fullOut.length; i++) {
    const d = Math.abs(fullOut[i] - fullOut[i - 1]);
    if (d > maxJump) maxJump = d;
  }
  assert.ok(
    maxJump < 0.02,
    `Expected smooth fade_out->0->fade_in transition (<0.02 max jump), got ${maxJump}`,
  );
  assert.ok(Math.abs(fullOut[383] - -0.8) < 1e-4, 'New plan must reach full -0.8 after fade_in');
  assert.equal(core.getFadePhase(), 'none');
  assert.equal(core.getRuntimeState(), 'ACTIVE');
});

test('M3.1.0-D: UPDATE_PARAMETERS strictly validates planRevision, graphRevision, and engineType', () => {
  const messages: WorkletOutboundMessage[] = [];
  const plan = compileGainGraph(0.5, 20, 48000);
  const core = new DualEngineProcessorCore({
    sampleRate: 48000,
    onPostMessage: (m) => messages.push(m),
  });

  core.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 1,
    graphRevision: 5,
    planRevision: 2,
    engineType: 'causal_topological_v1',
    ir: plan.ir,
    autoActivate: true,
  });
  core.processQuantum(null, null, new Float32Array(128), new Float32Array(128), 128);

  // 1. Stale planRevision (1 !== 2) must be rejected with stale: true
  messages.length = 0;
  core.handleMessage({
    type: 'UPDATE_PARAMETERS',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 2,
    graphRevision: 6,
    planRevision: 1,
    engineType: 'causal_topological_v1',
    updates: [{ nodeId: 'm1', paramName: 'gain1', value: 0.9 }],
  });
  assert.equal(messages[0]?.type, 'PARAMETERS_REJECTED');
  if (messages[0]?.type === 'PARAMETERS_REJECTED') {
    assert.equal(messages[0].stale, true);
    assert.equal(messages[0].code, 'STALE_PLAN_REVISION');
  }

  // 2. Out-of-order graphRevision (4 < 5) must be rejected with stale: true
  messages.length = 0;
  core.handleMessage({
    type: 'UPDATE_PARAMETERS',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 3,
    graphRevision: 4,
    planRevision: 2,
    engineType: 'causal_topological_v1',
    updates: [{ nodeId: 'm1', paramName: 'gain1', value: 0.9 }],
  });
  assert.equal(messages[0]?.type, 'PARAMETERS_REJECTED');
  if (messages[0]?.type === 'PARAMETERS_REJECTED') {
    assert.equal(messages[0].stale, true);
    assert.equal(messages[0].code, 'STALE_GRAPH_REVISION');
  }

  // 3. Valid revision (graphRevision 6, planRevision 2) succeeds and advances activeGraphRevision
  messages.length = 0;
  core.handleMessage({
    type: 'UPDATE_PARAMETERS',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 4,
    graphRevision: 6,
    planRevision: 2,
    engineType: 'causal_topological_v1',
    updates: [{ nodeId: 'm1', paramName: 'gain1', value: 0.9 }],
  });
  assert.equal(messages[0]?.type, 'PARAMETERS_APPLIED');
  assert.equal(core.buildPerformanceSnapshot().activeGraphRevision, 6);
});

test('M3.1.0-E: Arbitrary block sizes (16, 32, 64, 100, 128, 173, 192, 256, 512) are bit-exact with 128-sample reference', () => {
  const preset = PRESETS.find((p) => p.id === 'fdn-reverb')!;
  const norm = normalizeDspGraph(preset.nodes as any, preset.edges as any, {});
  const compiled = compileDspGraph(norm.graph, {
    sampleRate: 48000,
    memoryProfile: 'flexible',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.ok(compiled.ok && compiled.ir);

  const totalSamples = 2048;
  const inputL = new Float32Array(totalSamples);
  const inputR = new Float32Array(totalSamples);
  inputL[0] = 1.0;
  inputR[0] = 0.7;
  for (let i = 10; i < 64; i++) {
    inputL[i] = Math.sin(i * 0.25) * 0.2;
    inputR[i] = Math.cos(i * 0.19) * 0.2;
  }

  const runWithBlockSize = (blockSize: number) => {
    const core = new DualEngineProcessorCore({
      sampleRate: 48000,
      onPostMessage: () => {},
    });
    core.handleMessage({
      type: 'PREPARE_PLAN',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: 1,
      graphRevision: 1,
      planRevision: 1,
      engineType: 'causal_topological_v1',
      ir: compiled.ir!,
      autoActivate: true,
    });
    const outL = new Float32Array(totalSamples);
    const outR = new Float32Array(totalSamples);
    for (let offset = 0; offset < totalSamples; offset += blockSize) {
      const len = Math.min(blockSize, totalSamples - offset);
      const bInL = inputL.subarray(offset, offset + len);
      const bInR = inputR.subarray(offset, offset + len);
      const bOutL = new Float32Array(len);
      const bOutR = new Float32Array(len);
      core.processQuantum(bInL, bInR, bOutL, bOutR, len);
      outL.set(bOutL, offset);
      outR.set(bOutR, offset);
    }
    return { outL, outR, samplesProcessed: core.buildPerformanceSnapshot().samplesProcessed };
  };

  const ref = runWithBlockSize(128);
  assert.equal(ref.samplesProcessed, totalSamples);

  for (const bs of [16, 32, 64, 100, 173, 192, 256, 512]) {
    const cur = runWithBlockSize(bs);
    assert.equal(cur.samplesProcessed, totalSamples, `blockSize=${bs} must process every sample`);
    const cmp = compareAudioSampleBuffers(cur.outL, cur.outR, ref.outL, ref.outR);
    assert.equal(
      cmp.maxAbsError,
      0,
      `blockSize=${bs} diverged from 128-sample reference (maxAbsError=${cmp.maxAbsError})`,
    );
  }
});

test('M3.1.0-F: Causal baseline policy never accepts hash mismatch as NUMERIC-MATCH on energy alone', () => {
  // Equal hash + valid sigs + zero faults => BIT-EXACT
  assert.equal(
    classifyCausalBaselineResult({
      shaMatch: true,
      sigMatch: true,
      faultsOk: true,
      sampleCountMatch: true,
    }),
    'BIT-EXACT',
  );

  // Hash mismatch without sample waveform reference => UNVERIFIED_HASH_MISMATCH (FAIL!), NEVER NUMERIC-MATCH!
  assert.equal(
    classifyCausalBaselineResult({
      shaMatch: false,
      sigMatch: true,
      faultsOk: true,
      sampleCountMatch: true,
      sampleComparison: null,
    }),
    'UNVERIFIED_HASH_MISMATCH',
  );

  // Hash mismatch WITH sample comparison within strict tolerance => NUMERIC-MATCH
  const refL = new Float32Array([0.5, -0.25, 0.125]);
  const refR = new Float32Array([0.5, -0.25, 0.125]);
  const closeL = new Float32Array([0.5 + 1e-7, -0.25, 0.125]);
  const closeR = new Float32Array([0.5, -0.25 - 1e-7, 0.125]);
  const cmpClose = compareAudioSampleBuffers(closeL, closeR, refL, refR);
  assert.equal(
    classifyCausalBaselineResult({
      shaMatch: false,
      sigMatch: true,
      faultsOk: true,
      sampleCountMatch: true,
      sampleComparison: cmpClose,
    }),
    'NUMERIC-MATCH',
  );

  // Inverted polarity has identical energy (energyDiff === 0) but HUGE sample error => FAIL!
  const invL = new Float32Array([-0.5, 0.25, -0.125]);
  const invR = new Float32Array([-0.5, 0.25, -0.125]);
  const cmpInv = compareAudioSampleBuffers(invL, invR, refL, refR);
  assert.equal(
    classifyCausalBaselineResult({
      shaMatch: false,
      sigMatch: true,
      faultsOk: true,
      sampleCountMatch: true,
      sampleComparison: cmpInv,
    }),
    'FAIL',
  );
});

test('M3.1.0-G: Honest prepareTimeMs is null when clock unavailable and complexity guards reject oversized plans', () => {
  const messages: WorkletOutboundMessage[] = [];
  const plan = compileGainGraph(0.5, 20, 48000);

  // 1. Clock unavailable => prepareTimeMs MUST be null (never 0!)
  const noClockCore = new DualEngineProcessorCore({
    sampleRate: 48000,
    onPostMessage: (m) => messages.push(m),
    clockOverride: () => null,
  });
  noClockCore.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 1,
    graphRevision: 1,
    planRevision: 1,
    engineType: 'causal_topological_v1',
    ir: plan.ir,
    autoActivate: true,
  });
  const ready = messages.find((m) => m.type === 'PLAN_READY');
  assert.ok(ready && ready.type === 'PLAN_READY');
  assert.equal(ready.prepareTimeMs, null, 'prepareTimeMs must be null when clock is unavailable');
  assert.equal(noClockCore.buildPerformanceSnapshot().clockAvailable, false);
  assert.equal(noClockCore.buildPerformanceSnapshot().lastPrepareMs, null);

  // 2. Complexity limit guard rejects plan exceeding maxPreparedNodes
  const guardMessages: WorkletOutboundMessage[] = [];
  const guardCore = new DualEngineProcessorCore({
    sampleRate: 48000,
    onPostMessage: (m) => guardMessages.push(m),
    maxPreparedNodes: 2,
  });
  guardCore.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 1,
    graphRevision: 1,
    planRevision: 1,
    engineType: 'causal_topological_v1',
    ir: plan.ir,
    autoActivate: true,
  });
  const rejected = guardMessages.find((m) => m.type === 'PLAN_REJECTED');
  assert.ok(rejected && rejected.type === 'PLAN_REJECTED');
  assert.equal(rejected.code, 'PLAN_COMPLEXITY_LIMIT_EXCEEDED');
  assert.equal(rejected.activePlanPreserved, true);
});

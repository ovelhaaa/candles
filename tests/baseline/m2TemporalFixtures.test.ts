/**
 * M1.3.1-M & M1.3.1-N — Golden Baseline Determinism & M2 Temporal Semantics Reference Fixtures
 *
 * IMPORTANT SCOPE BOUNDARY:
 *   This suite does NOT implement the M2 Graph Compiler or causal scheduler.
 *   It measures and locks down the EXACT observed sample-accurate behavior under the current
 *   `legacy_jacobi_1sample` runtime alongside the documented mathematical expectation for
 *   the future causal M2 scheduler, so M2 can quantify every exact sample-level shift.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { runAcousticAnalysis } from '../../src/dsp/analysis';
import { PRESETS } from '../../src/config/presets';
import { NODE_TYPES } from '../../src/config/nodeTypes';

function makeNode(
  id: string,
  type: string,
  paramOverrides: Record<string, number | string> = {},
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

function firstNonZeroSample(buf: Float32Array, eps = 1e-6): number {
  for (let i = 0; i < buf.length; i++) {
    if (Math.abs(buf[i]) > eps) return i;
  }
  return -1;
}

function impulsePositions(buf: Float32Array, maxSamples = 64, eps = 1e-5): { sample: number; value: number }[] {
  const out: { sample: number; value: number }[] = [];
  const lim = Math.min(buf.length, maxSamples);
  for (let i = 0; i < lim; i++) {
    if (Math.abs(buf[i]) > eps) {
      out.push({ sample: i, value: Number(buf[i].toFixed(6)) });
    }
  }
  return out;
}

test('M1.3.1-N Fixture 1: Feedforward 1-hop vs 3-hop path misalignment under legacy_jacobi_1sample', () => {
  // Path A: audioIn -> gain(0.5) -> audioOut (2 edges = 2 hops)
  // Path B: audioIn -> g1(1) -> g2(1) -> g3(0.5) -> audioOut (4 edges = 4 hops)
  // Under future causal M2: both paths sum at sample 0 -> [1.0].
  // Under legacy_jacobi_1sample: every edge introduces 1 sample of latency -> two split impulses separated by 2 samples!
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('gA', 'mixer', { gain1: 0.5, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('gB1', 'mixer', { gain1: 1.0, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('gB2', 'mixer', { gain1: 1.0, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('gB3', 'mixer', { gain1: 0.5, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('out', 'audioOut'),
  ];
  const edges = [
    makeEdge('ea1', 'in', 'gA'),
    makeEdge('ea2', 'gA', 'out', 'out', 'in'),
    makeEdge('eb1', 'in', 'gB1'),
    makeEdge('eb2', 'gB1', 'gB2'),
    makeEdge('eb3', 'gB2', 'gB3'),
    makeEdge('eb4', 'gB3', 'out', 'out', 'in'),
  ];

  const res = runAcousticAnalysis(
    { nodes, edges, presetName: 'M2 Ref: Feedforward 1-hop vs 3-hop' },
    { sampleRate: 48000, durationSec: 0.02, computeOctaveBands: false, computeEchoDensity: false, computeSpectral: false },
  );
  const hits = impulsePositions(res.render.channelL, 16);
  assert.equal(hits.length, 2, `Legacy Jacobi splits 1-hop & 3-hop paths into 2 distinct impulses: ${JSON.stringify(hits)}`);
  assert.equal(hits[1].sample - hits[0].sample, 2);
  assert.ok(Math.abs(hits[0].value - 0.5) < 1e-5);
  assert.ok(Math.abs(hits[1].value - 0.5) < 1e-5);
});

test('M1.3.1-N Fixture 2: Explicit delay line adds hop latency on top of nominal delayMs under legacy semantics', () => {
  const sr = 48000;
  const delaySamplesNominal = 48; // 1.0 ms @ 48 kHz
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('d', 'delay', { delayMs: 1.0 }),
    makeNode('out', 'audioOut'),
  ];
  const edges = [makeEdge('e1', 'in', 'd'), makeEdge('e2', 'd', 'out', 'out', 'in')];

  const res = runAcousticAnalysis(
    { nodes, edges, presetName: 'M2 Ref: Explicit Delay Hop Offset' },
    { sampleRate: sr, durationSec: 0.02, computeOctaveBands: false, computeEchoDensity: false, computeSpectral: false },
  );
  const arrival = firstNonZeroSample(res.render.channelL);
  // Under legacy_jacobi_1sample, nominal delay (48) + edge hops (>= 2) arrives strictly after sample 48
  assert.ok(
    arrival >= delaySamplesNominal + 1,
    `Expected legacy arrival > nominal ${delaySamplesNominal} due to Jacobi edge hops, got ${arrival}`,
  );
});

test('M1.3.1-N Fixture 3: Causal feedback cycle with explicit delay vs zero-delay algebraic cycle', () => {
  // 3a. Causal delay cycle: in -> mix -> out, mix -> delay(1ms=48samp) -> mix(0.5)
  const delayCycleNodes = [
    makeNode('in', 'audioIn'),
    makeNode('mix', 'mixer', { gain1: 1.0, gain2: 0.5, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('d', 'delay', { delayMs: 1.0 }),
    makeNode('out', 'audioOut'),
  ];
  const delayCycleEdges = [
    makeEdge('e1', 'in', 'mix', 'out', 'in-1'),
    makeEdge('e2', 'mix', 'out', 'out', 'in'),
    makeEdge('e3', 'mix', 'd', 'out', 'in-1'),
    makeEdge('e4', 'd', 'mix', 'out', 'in-2'),
  ];
  const delayCycleRes = runAcousticAnalysis(
    { nodes: delayCycleNodes, edges: delayCycleEdges },
    { sampleRate: 48000, durationSec: 0.02, computeOctaveBands: false, computeEchoDensity: false, computeSpectral: false },
  );
  const hitsDelayCycle = impulsePositions(delayCycleRes.render.channelL, 120);
  assert.ok(hitsDelayCycle.length >= 2);
  // Period under legacy Jacobi exceeds nominal 48 samples by the 2 loop edges
  const observedPeriod = hitsDelayCycle[1].sample - hitsDelayCycle[0].sample;
  assert.ok(observedPeriod >= 50, `Expected legacy delay-cycle period >= 50 samples, got ${observedPeriod}`);

  // 3b. Zero-delay algebraic cycle: mix <-> mixer(1.0) (illegal without explicit delay in future causal M2!)
  const algCycleNodes = [
    makeNode('in', 'audioIn'),
    makeNode('mix', 'mixer', { gain1: 1.0, gain2: 0.5, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('g', 'mixer', { gain1: 1.0, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('out', 'audioOut'),
  ];
  const algCycleEdges = [
    makeEdge('e1', 'in', 'mix', 'out', 'in-1'),
    makeEdge('e2', 'mix', 'out', 'out', 'in'),
    makeEdge('e3', 'mix', 'g', 'out', 'in-1'),
    makeEdge('e4', 'g', 'mix', 'out', 'in-2'),
  ];
  const algRes = runAcousticAnalysis(
    { nodes: algCycleNodes, edges: algCycleEdges },
    { sampleRate: 48000, durationSec: 0.02, computeOctaveBands: false, computeEchoDensity: false, computeSpectral: false },
  );
  const algHits = impulsePositions(algRes.render.channelL, 16);
  // Under legacy Jacobi, the 2-edge loop executes with implicit 2-sample period: 1.0, 0.5, 0.25, ...
  assert.ok(algHits.length >= 3);
  assert.equal(algHits[1].sample - algHits[0].sample, 2);
  assert.ok(Math.abs(algHits[1].value - 0.5) < 1e-5);
});

test('M1.3.1-N Fixture 4: SCC containing BOTH a delay edge AND an instantaneous subcycle', () => {
  // Strongly Connected Component {mix, d, g}:
  //   - Cycle 1 (causal): mix -> d(1ms) -> mix
  //   - Cycle 2 (instantaneous subcycle inside same SCC!): mix -> g(0.25) -> mix
  // Future M2 must NOT certify an SCC merely because it contains ONE delay edge; it must check
  // the instantaneous dependency subgraph after separating state read/write!
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('mix', 'mixer', { gain1: 1.0, gain2: 0.5, gain3: 0.25, gain4: 0, masterGain: 1.0 }),
    makeNode('d', 'delay', { delayMs: 1.0 }),
    makeNode('g', 'mixer', { gain1: 1.0, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('out', 'audioOut'),
  ];
  const edges = [
    makeEdge('e1', 'in', 'mix', 'out', 'in-1'),
    makeEdge('e2', 'mix', 'out', 'out', 'in'),
    makeEdge('e3', 'mix', 'd', 'out', 'in-1'),
    makeEdge('e4', 'd', 'mix', 'out', 'in-2'),
    makeEdge('e5', 'mix', 'g', 'out', 'in-1'),
    makeEdge('e6', 'g', 'mix', 'out', 'in-3'),
  ];

  const res = runAcousticAnalysis(
    { nodes, edges, presetName: 'M2 Ref: Mixed SCC (Delay + Instantaneous Subcycle)' },
    { sampleRate: 48000, durationSec: 0.02, computeOctaveBands: false, computeEchoDensity: false, computeSpectral: false },
  );
  const hits = impulsePositions(res.render.channelL, 16);
  // Legacy executes instantaneous subcycle every 2 samples (1.0, 0.25, 0.0625...)
  assert.ok(hits.length >= 3);
  assert.equal(hits[1].sample - hits[0].sample, 2);
  assert.ok(Math.abs(hits[1].value - 0.25) < 1e-5);
});

test('M1.3.1-N Fixture 5: Parameter/bypass-dependent direct feedthrough (bypassed delay & allpass g=0 vs g!=0)', () => {
  // 5a. Bypassed delay becomes instantaneous feedthrough in causal M2!
  const bypassDelayNodes = [
    makeNode('in', 'audioIn'),
    makeNode('d', 'delay', { delayMs: 20 }, { bypassed: true }),
    makeNode('out', 'audioOut'),
  ];
  const bypassDelayEdges = [makeEdge('e1', 'in', 'd'), makeEdge('e2', 'd', 'out', 'out', 'in')];
  const bypRes = runAcousticAnalysis(
    { nodes: bypassDelayNodes, edges: bypassDelayEdges },
    { sampleRate: 48000, durationSec: 0.05, computeOctaveBands: false, computeEchoDensity: false, computeSpectral: false },
  );
  // Arrival is immediate (hop latency only, NOT 20ms = 960 samples!)
  const bypArrival = firstNonZeroSample(bypRes.render.channelL);
  assert.ok(bypArrival >= 0 && bypArrival < 10, `Bypassed delay must not wait 960 samples, got ${bypArrival}`);

  // 5b. Schroeder allpass: y[n] = -g*x[n] + d[n] has direct feedthrough (-g*x[n]) iff g != 0!
  const apZero = runAcousticAnalysis(
    {
      nodes: [makeNode('in', 'audioIn'), makeNode('ap', 'allpass', { delayMs: 2.0, gain: 0 }), makeNode('out', 'audioOut')],
      edges: [makeEdge('e1', 'in', 'ap'), makeEdge('e2', 'ap', 'out', 'out', 'in')],
    },
    { sampleRate: 48000, durationSec: 0.02, computeOctaveBands: false, computeEchoDensity: false, computeSpectral: false },
  );
  const apNonZero = runAcousticAnalysis(
    {
      nodes: [makeNode('in', 'audioIn'), makeNode('ap', 'allpass', { delayMs: 2.0, gain: 0.7 }), makeNode('out', 'audioOut')],
      edges: [makeEdge('e1', 'in', 'ap'), makeEdge('e2', 'ap', 'out', 'out', 'in')],
    },
    { sampleRate: 48000, durationSec: 0.02, computeOctaveBands: false, computeEchoDensity: false, computeSpectral: false },
  );
  // When g=0, first non-zero sample arrives at delay (~96 samples); when g=0.7, immediate feedthrough (-0.7) arrives at hop latency!
  assert.ok(firstNonZeroSample(apZero.render.channelL) >= 96);
  assert.ok(firstNonZeroSample(apNonZero.render.channelL) < 10);
});

test('M1.3.1-M: All 9 factory presets execute deterministically (bit-identical repeated captures, zero faults) under M1.3.1 Golden Baseline config', () => {
  assert.equal(PRESETS.length, 9);
  for (const preset of PRESETS) {
    const cfg = {
      sampleRate: 48000,
      durationSec: 0.5,
      blockSize: 128,
      channelMode: 'dual-mono' as const,
      limiterMode: 'off' as const,
      memoryProfile: 'flexible' as const,
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    };
    const r1 = runAcousticAnalysis(
      { nodes: preset.nodes as any, edges: preset.edges as any, presetName: preset.name },
      cfg,
    );
    const r2 = runAcousticAnalysis(
      { nodes: preset.nodes as any, edges: preset.edges as any, presetName: preset.name },
      cfg,
    );
    assert.equal(r1.render.faultCount, 0, `${preset.name} had runtime faults`);
    assert.equal(r1.render.nonFiniteDetected, false, `${preset.name} produced non-finite output`);
    assert.equal(r1.provenance.graphSignature, r2.provenance.graphSignature);
    let maxDiff = 0;
    for (let i = 0; i < r1.render.channelL.length; i++) {
      const d = Math.max(
        Math.abs(r1.render.channelL[i] - r2.render.channelL[i]),
        Math.abs(r1.render.channelR[i] - r2.render.channelR[i]),
      );
      if (d > maxDiff) maxDiff = d;
    }
    assert.equal(maxDiff, 0, `${preset.name} was not bit-deterministic across repeated runs`);
  }
});

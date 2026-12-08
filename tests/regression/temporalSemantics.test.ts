import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeEdge,
  makeNode,
  renderViaWorkletCode,
  renderVisualGraph,
} from '../helpers/harness';
import { firstNonZeroIndex, impulse } from '../helpers/signals';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';

/**
 * M1.1 Temporal Semantics Characterization (Legacy Jacobi Per-Sample Scheduling)
 *
 * These tests explicitly characterize the CURRENT legacy runtime behavior
 * (where every edge introduces a 1-sample inter-node hop delay because edges
 * read previous-sample node outputs before nodes evaluate sample n).
 *
 * M2 will introduce a causal Graph Compiler & topological scheduler to eliminate
 * implicit inter-node hop delays on acyclic paths.
 */

test('[Legacy Temporal] Audio In -> Audio Out has 1-sample hop latency', () => {
  const res = renderVisualGraph(
    [makeNode('in', 'audioIn'), makeNode('out', 'audioOut', { gain: 1, limiter: 0 })],
    [makeEdge('e1', 'in', 'out', 'out', 'in')],
    impulse(64, 0, 1.0),
  );
  assert.equal(firstNonZeroIndex(res.outL), 1);
  assert.equal(res.outL[1], 1.0);
});

test('[Legacy Temporal] Audio In -> Mixer -> Audio Out has 2-sample hop latency', () => {
  const res = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('mix', 'mixer', { gain1: 1, masterGain: 1 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'mix', 'out', 'in-1'),
      makeEdge('e2', 'mix', 'out', 'out', 'in'),
    ],
    impulse(64, 0, 1.0),
  );
  assert.equal(firstNonZeroIndex(res.outL), 2);
  assert.equal(res.outL[2], 1.0);
});

test('[Legacy Temporal] Audio In -> LPF -> Audio Out has 2-sample hop latency', () => {
  const res = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('lpf', 'lpf', { cutoff: 5000 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'lpf', 'out', 'in-1'),
      makeEdge('e2', 'lpf', 'out', 'out', 'in'),
    ],
    impulse(64, 0, 1.0),
  );
  assert.equal(firstNonZeroIndex(res.outL), 2);
});

test('[Legacy Temporal] Audio In -> Delay(D=10 samples) -> Audio Out has D + 2 = 12 samples latency', () => {
  const sr = 48000;
  const D = 10;
  const delayMs = (D / sr) * 1000;
  const res = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('d', 'delay', { delayMs, feedback: 0 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'd', 'out', 'in-1'),
      makeEdge('e2', 'd', 'out', 'out', 'in'),
    ],
    impulse(64, 0, 1.0),
    null,
    { sampleRate: sr },
  );
  assert.equal(firstNonZeroIndex(res.outL), D + 2);
  assert.ok(Math.abs(res.outL[D + 2] - 1.0) < 1e-4);
});

test('[Legacy Temporal] Parallel paths (direct vs 1-node branch into Mixer) are misaligned by 1 sample', () => {
  // Audio In -> Mixer (2 hops to AudioOut)
  // Audio In -> StereoWidth(width=1, unity) -> Mixer (3 hops to AudioOut)
  const res = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('sw', 'stereoWidth', { width: 1.0 }),
      makeNode('mix', 'mixer', { gain1: 0.5, gain2: 0.5, masterGain: 1 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [
      makeEdge('e-dry', 'in', 'mix', 'out', 'in-1'),
      makeEdge('e-wet1', 'in', 'sw', 'out', 'in'),
      makeEdge('e-wet2', 'sw', 'mix', 'out', 'in-2'),
      makeEdge('e-out', 'mix', 'out', 'out', 'in'),
    ],
    impulse(64, 0, 1.0),
  );
  // Dry arrives at sample 2 (amplitude 0.5), wet branch arrives at sample 3 (amplitude 0.5)!
  assert.equal(res.outL[1], 0);
  assert.ok(Math.abs(res.outL[2] - 0.5) < 1e-6);
  assert.ok(Math.abs(res.outL[3] - 0.5) < 1e-6);
  assert.equal(res.outL[4], 0);
});

test('[Legacy Temporal] External feedback loop echo spacing equals D + 2 samples (2 hops in loop)', () => {
  const sr = 48000;
  const D = 20;
  const delayMs = (D / sr) * 1000;
  const res = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('mix', 'mixer', { gain1: 1.0, gain2: 0.5, masterGain: 1.0 }),
      makeNode('d', 'delay', { delayMs, feedback: 0.0 }),
      makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'mix', 'out', 'in-1'),
      makeEdge('e2', 'mix', 'd', 'out', 'in-1'),
      makeEdge('e3', 'd', 'mix', 'out', 'in-2'),
      makeEdge('e4', 'mix', 'out', 'out', 'in'),
    ],
    impulse(128, 0, 1.0),
    null,
    { sampleRate: sr },
  );
  // Dry pulse: in->mix->out = sample 2 (amp 1.0)
  // First echo: + (mix->d: 1 hop) + (delay: D=20) + (d->mix: 1 hop) = sample 2 + 22 = 24 (amp 0.5)
  // Second echo: sample 24 + 22 = 46 (amp 0.25)
  assert.ok(Math.abs(res.outL[2] - 1.0) < 1e-5);
  assert.ok(Math.abs(res.outL[24] - 0.5) < 1e-4);
  assert.ok(Math.abs(res.outL[46] - 0.25) < 1e-4);
});

test('Node order independence & workletCode bit-exact parity', () => {
  const nodesForward = [
    makeNode('in', 'audioIn'),
    makeNode('lpf', 'lpf', { cutoff: 2500 }),
    makeNode('d', 'delay', { delayMs: 2, feedback: 0.4 }),
    makeNode('mix', 'mixer', { gain1: 0.5, gain2: 0.5, masterGain: 1 }),
    makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
  ];
  const nodesReversed = [...nodesForward].reverse();
  const edges = [
    makeEdge('e1', 'in', 'lpf', 'out', 'in-1'),
    makeEdge('e2', 'lpf', 'd', 'out', 'in-1'),
    makeEdge('e3', 'in', 'mix', 'out', 'in-1'),
    makeEdge('e4', 'd', 'mix', 'out', 'in-2'),
    makeEdge('e5', 'mix', 'out', 'out', 'in'),
  ];

  const imp = impulse(512, 0, 1.0);
  const resFwd = renderVisualGraph(nodesForward, edges, imp, null, { sampleRate: 48000 });
  const resRev = renderVisualGraph(nodesReversed, edges, imp, null, { sampleRate: 48000 });
  assert.deepEqual(resFwd.outL, resRev.outL);
  assert.deepEqual(resFwd.outR, resRev.outR);

  // Prove actual AudioWorklet string produces bit-identical output
  const norm = normalizeDspGraph(nodesForward, edges);
  const workletRes = renderViaWorkletCode(norm.graph, imp, null, 48000, 128);
  assert.deepEqual(workletRes.outL, resFwd.outL);
  assert.deepEqual(workletRes.outR, resFwd.outR);
});

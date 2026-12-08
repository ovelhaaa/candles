import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEdge, makeNode, renderVisualGraph } from '../helpers/harness';
import { asymmetricStereo } from '../helpers/signals';

const LEFT = 0.25;
const RIGHT = -0.75;
const EPS = 1e-6;

function testDirectRouting(sourceChannel: string, targetChannel: string, expectedL: number, expectedR: number) {
  const sig = asymmetricStereo(32, LEFT, RIGHT);
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
  ];
  const edges = [makeEdge('e1', 'in', 'out', 'out', 'in', sourceChannel, targetChannel)];
  const res = renderVisualGraph(nodes, edges, sig.left, sig.right, { sampleRate: 48000 });
  // Sample 10 is well past the 1-sample hop latency
  assert.ok(Math.abs(res.outL[10] - expectedL) < EPS, `${sourceChannel}->${targetChannel} L: got ${res.outL[10]}, expected ${expectedL}`);
  assert.ok(Math.abs(res.outR[10] - expectedR) < EPS, `${sourceChannel}->${targetChannel} R: got ${res.outR[10]}, expected ${expectedR}`);
}

test('Stereo routing matrix: all 8 canonical channel combinations with L=0.25, R=-0.75 (limiter=0)', () => {
  testDirectRouting('both', 'both', 0.25, -0.75); // Stereo -> Stereo
  testDirectRouting('l', 'both', 0.25, 0.25); // Left -> Stereo
  testDirectRouting('r', 'both', -0.75, -0.75); // Right -> Stereo
  testDirectRouting('both', 'l', 0.25, 0.0); // Stereo -> Left
  testDirectRouting('both', 'r', 0.0, -0.75); // Stereo -> Right
  testDirectRouting('l', 'r', 0.0, 0.25); // Left -> Right
  testDirectRouting('r', 'l', -0.75, 0.0); // Right -> Left
  testDirectRouting('mono_sum', 'both', -0.25, -0.25); // Mono Sum -> Stereo: (0.25 + -0.75)/2 = -0.25
});

test('Fan-in, fan-out, channel swap, and independence from edge creation order', () => {
  const sig = asymmetricStereo(32, LEFT, RIGHT);
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
  ];

  // Cross-swap L->R and R->L via two parallel edges into same port
  const edgesOrderA = [
    makeEdge('e-lr', 'in', 'out', 'out', 'in', 'l', 'r'),
    makeEdge('e-rl', 'in', 'out', 'out', 'in', 'r', 'l'),
  ];
  const edgesOrderB = [edgesOrderA[1], edgesOrderA[0]];

  const resA = renderVisualGraph(nodes, edgesOrderA, sig.left, sig.right);
  const resB = renderVisualGraph(nodes, edgesOrderB, sig.left, sig.right);

  assert.ok(Math.abs(resA.outL[10] - RIGHT) < EPS);
  assert.ok(Math.abs(resA.outR[10] - LEFT) < EPS);
  assert.deepEqual(resA.outL, resB.outL);
  assert.deepEqual(resA.outR, resB.outR);
});

test('Fan-out parallel channel selection into individual mixer inputs', () => {
  const sig = asymmetricStereo(32, LEFT, RIGHT);
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('mix', 'mixer', { gain1: 2.0, gain2: 1.0, gain3: 0.5, gain4: 0.0, masterGain: 1.0 }),
    makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
  ];
  const edges = [
    makeEdge('e1', 'in', 'mix', 'out', 'in-1', 'l', 'l'), // L += 2 * 0.25 = 0.5
    makeEdge('e2', 'in', 'mix', 'out', 'in-2', 'r', 'r'), // R += 1 * -0.75 = -0.75
    makeEdge('e3', 'in', 'mix', 'out', 'in-3', 'mono_sum', 'both'), // L += 0.5 * -0.25, R += 0.5 * -0.25
    makeEdge('e4', 'mix', 'out', 'out', 'in', 'both', 'both'),
  ];
  const res = renderVisualGraph(nodes, edges, sig.left, sig.right);
  assert.ok(Math.abs(res.outL[10] - (0.5 - 0.125)) < EPS);
  assert.ok(Math.abs(res.outR[10] - (-0.75 - 0.125)) < EPS);
});

test('Matrix multi-output port selection (out-1..out-4) and control/CV routing', () => {
  const sig = asymmetricStereo(32, LEFT, RIGHT);
  // Permutation matrix: out-1 = in-2, out-2 = in-3, out-3 = in-4, out-4 = in-1
  const perm4 = [
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
    [1, 0, 0, 0],
  ];
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('fdn', 'fdn4', { decay: 1.0, matrix: perm4 }),
    makeNode('k', 'knob', { value: 0.5, minVal: 0, maxVal: 2 }), // outputs 1.0
    makeNode('out', 'audioOut', { gain: 0.5, limiter: 0 }), // gain = 0.5 + CV(1.0) = 1.5
  ];
  const edges = [
    makeEdge('e-in', 'in', 'fdn', 'out', 'in-1', 'both', 'both'),
    makeEdge('e-out4', 'fdn', 'out', 'out-4', 'in', 'both', 'both'),
    makeEdge('e-cv', 'k', 'out', 'out', 'param-gain', 'both', 'both'),
  ];

  const res = renderVisualGraph(nodes, edges, sig.left, sig.right);
  // out-4 receives in-1 * 1.0, then audioOut applies gain 0.5 + 1.0 = 1.5
  assert.ok(Math.abs(res.outL[10] - LEFT * 1.5) < EPS);
  assert.ok(Math.abs(res.outR[10] - RIGHT * 1.5) < EPS);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { createHeadlessKernel, makeEdge, makeNode } from '../helpers/harness';
import { asymmetricStereo, impulse, peakAmplitude, silence } from '../helpers/signals';

test('State lifecycle: creation, compatible reuse, tail preservation on param updates, and orphan GC', () => {
  // Disable UI smoothing here to assert exact sample-accurate step gain after updateParameters
  const kernel = createHeadlessKernel(48000, { enableParamSmoothing: false });

  const buildDelayGraph = (feedback: number, extraNode = false) => {
    const nodes = [
      makeNode('in', 'audioIn'),
      makeNode('d1', 'delay', { delayMs: 2, feedback }),
      makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
    ];
    if (extraNode) {
      nodes.push(makeNode('orphan_lpf', 'lpf', { cutoff: 1200 }));
    }
    const edges = [
      makeEdge('e1', 'in', 'd1', 'out', 'in-1'),
      makeEdge('e2', 'd1', 'out', 'out', 'in'),
    ];
    return normalizeDspGraph(nodes, edges).graph;
  };

  // 1. Initial load with extra node + attach an audio file to the soon-to-be-removed node
  const g1 = buildDelayGraph(0.8, true);
  kernel.setGraph(g1, 48000);
  kernel.setAudioFile('orphan_lpf', new Float32Array(256), new Float32Array(256), false);
  assert.equal(kernel.lifecycleStats.created, 4);
  assert.ok(kernel.state['orphan_lpf']);
  assert.ok(kernel.audioFiles['orphan_lpf']);

  // Excite delay tail with an impulse
  const block1In = impulse(128, 0, 1.0);
  const block1OutL = new Float32Array(128);
  const block1OutR = new Float32Array(128);
  kernel.processBlock(block1In, block1In, block1OutL, block1OutR, 128);
  // First echo appears at 2ms (96 samples) + 2 hops = sample 98
  assert.ok(Math.abs(block1OutL[98] - 1.0) < 1e-4, `Expected echo at sample 98, got ${block1OutL[98]}`);

  // 2. Parametric update via updateParameters (changes feedback 0.8 -> 0.5) MUST preserve tail!
  const gParam = buildDelayGraph(0.5, true);
  kernel.updateParameters(gParam.nodes.map((n) => ({ id: n.id, parameters: n.parameters })));
  assert.equal(kernel.lifecycleStats.reinitialized, 0);

  // Process next 128 samples of silence -> second echo (at sample 98+96=194 -> index 66 of block2) must survive!
  const silent = silence(128);
  const block2OutL = new Float32Array(128);
  const block2OutR = new Float32Array(128);
  kernel.processBlock(silent, silent, block2OutL, block2OutR, 128);
  assert.ok(
    Math.abs(block2OutL[66] - 0.8) < 1e-3,
    `Reverb tail should be preserved after param update; got ${block2OutL[66]}`,
  );

  // 3. Structural update removing 'orphan_lpf' -> reuses compatible 'd1' AND destroys orphan state + audioFile!
  const g2 = buildDelayGraph(0.5, false);
  kernel.setGraph(g2, 48000);
  assert.equal(kernel.state['orphan_lpf'], undefined);
  assert.equal(kernel.audioFiles['orphan_lpf'], undefined);
  assert.equal(kernel.lifecycleStats.destroyed, 1);
  assert.equal(kernel.lifecycleStats.audioFilesCleaned, 1);
  assert.ok(kernel.lifecycleStats.reused >= 3);

  // Tail STILL alive in block 3 (sample 194+96=290 -> index 34 of block3, scaled by new fb 0.5 -> 0.4)
  const block3OutL = new Float32Array(128);
  const block3OutR = new Float32Array(128);
  kernel.processBlock(silent, silent, block3OutL, block3OutR, 128);
  assert.ok(
    Math.abs(block3OutL[34] - 0.4) < 1e-3,
    `Compatible delay state should remain intact across unrelated node removal; got ${block3OutL[34]}`,
  );
});

test('State lifecycle: incompatible type replacement and sample rate changes force clean reinit', () => {
  const kernel = createHeadlessKernel(48000);

  // Node 'x' starts as delay
  const gDelay = normalizeDspGraph(
    [makeNode('in', 'audioIn'), makeNode('x', 'delay', { delayMs: 5 }), makeNode('out', 'audioOut', { limiter: 0 })],
    [makeEdge('e1', 'in', 'x', 'out', 'in-1'), makeEdge('e2', 'x', 'out', 'out', 'in')],
  ).graph;
  kernel.setGraph(gDelay, 48000);
  assert.equal(kernel.state['x'].nodeType, 'delay');
  const cap48k = kernel.state['x'].bufferL?.length ?? 0;
  assert.ok(cap48k >= Math.ceil(0.005 * 48000) + 8 && cap48k < 96000, `Expected smart-sized 48kHz buffer, got ${cap48k}`);

  // Replace node 'x' (SAME ID!) with 'lpf' -> must NOT reuse delay state!
  const gLpf = normalizeDspGraph(
    [makeNode('in', 'audioIn'), makeNode('x', 'lpf', { cutoff: 1000 }), makeNode('out', 'audioOut', { limiter: 0 })],
    [makeEdge('e1', 'in', 'x', 'out', 'in-1'), makeEdge('e2', 'x', 'out', 'out', 'in')],
  ).graph;
  kernel.setGraph(gLpf, 48000);
  assert.equal(kernel.state['x'].nodeType, 'lpf');
  assert.equal(kernel.state['x'].bufferL, undefined);
  assert.equal(kernel.lifecycleStats.reinitialized, 1);

  // Replace node 'x' (SAME ID!) with 'fdn4' -> must initialize 4 outs cleanly
  const gFdn = normalizeDspGraph(
    [makeNode('in', 'audioIn'), makeNode('x', 'fdn4'), makeNode('out', 'audioOut', { limiter: 0 })],
    [makeEdge('e1', 'in', 'x', 'out', 'in-1'), makeEdge('e2', 'x', 'out', 'out-1', 'in')],
  ).graph;
  kernel.setGraph(gFdn, 48000);
  assert.equal(kernel.state['x'].nodeType, 'fdn4');
  assert.equal(kernel.state['x'].outs?.length, 4);

  // Sample rate change 48000 -> 96000 on delay must reallocate buffer proportionally to 96kHz
  kernel.setGraph(gDelay, 48000);
  assert.equal(kernel.state['x'].bufferL?.length, cap48k);
  kernel.setGraph(gDelay, 96000);
  const cap96k = kernel.state['x'].bufferL?.length ?? 0;
  assert.ok(cap96k > cap48k && cap96k < 192000, `Expected scaled smart-sized 96kHz buffer, got ${cap96k} vs ${cap48k}`);
  assert.equal(kernel.state['x'].sampleRate, 96000);
});

test('Preset reload with resetState=true clears residual delay tails on shared node IDs', () => {
  const kernel = createHeadlessKernel(48000);
  const g = normalizeDspGraph(
    [makeNode('in', 'audioIn'), makeNode('d1', 'delay', { delayMs: 5, feedback: 0.9 }), makeNode('out', 'audioOut', { limiter: 0 })],
    [makeEdge('e1', 'in', 'd1', 'out', 'in-1'), makeEdge('e2', 'd1', 'out', 'out', 'in')],
  ).graph;

  kernel.setGraph(g, 48000);
  const imp = impulse(128, 0, 1.0);
  kernel.processBlock(imp, imp, new Float32Array(128), new Float32Array(128), 128);

  // Simulate loading a new preset with the same IDs -> resetState: true
  kernel.setGraph(g, 48000, { resetState: true });
  const silent = silence(512);
  const outL = new Float32Array(512);
  const outR = new Float32Array(512);
  kernel.processBlock(silent, silent, outL, outR, 512);
  assert.equal(peakAmplitude(outL), 0);
  assert.equal(peakAmplitude(outR), 0);
});

test('Bypass semantics per category: passthrough, 1:1 matrix passthrough, unity mixer, generator silence, and state freeze/resume', () => {
  const kernel = createHeadlessKernel(48000);
  const sig = asymmetricStereo(32, 0.3, -0.6);

  // 1. Single-path processor (delay) bypassed -> immediate passthrough without delay; internal state frozen
  const gDelayBypass = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('d1', 'delay', { delayMs: 10, feedback: 0.5 }, { bypassed: true }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'd1', 'out', 'in-1'), makeEdge('e2', 'd1', 'out', 'out', 'in')],
  ).graph;
  kernel.setGraph(gDelayBypass, 48000, { resetState: true });
  const outL = new Float32Array(32);
  const outR = new Float32Array(32);
  kernel.processBlock(sig.left, sig.right, outL, outR, 32);
  assert.ok(Math.abs(outL[10] - 0.3) < 1e-6);
  assert.ok(Math.abs(outR[10] - -0.6) < 1e-6);
  // Delay write pointer stayed frozen at 0 while bypassed
  assert.equal(kernel.state['d1'].ptr, 0);

  // Un-bypass delay -> resumes normal processing cleanly
  const gDelayActive = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('d1', 'delay', { delayMs: 10, feedback: 0.0 }, { bypassed: false }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'd1', 'out', 'in-1'), makeEdge('e2', 'd1', 'out', 'out', 'in')],
  ).graph;
  kernel.setGraph(gDelayActive, 48000);
  kernel.processBlock(sig.left, sig.right, outL, outR, 32);
  assert.equal(kernel.state['d1'].ptr, 32);

  // 2. FDN4 bypassed -> 1:1 channel passthrough (in-2 -> out-2, NOT in-1 -> all outs!)
  const gFdnBypass = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('fdn', 'fdn4', { decay: 0.8 }, { bypassed: true }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'fdn', 'out', 'in-2'),
      makeEdge('e2', 'fdn', 'out', 'out-2', 'in'),
    ],
  ).graph;
  kernel.setGraph(gFdnBypass, 48000, { resetState: true });
  kernel.processBlock(sig.left, sig.right, outL, outR, 32);
  assert.ok(Math.abs(outL[10] - 0.3) < 1e-6);
  assert.ok(Math.abs(outR[10] - -0.6) < 1e-6);

  // Verify out-1 stays 0 when only in-2 is driven on bypassed fdn4
  const gFdnBypassOut1 = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('fdn', 'fdn4', { decay: 0.8 }, { bypassed: true }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'fdn', 'out', 'in-2'),
      makeEdge('e2', 'fdn', 'out', 'out-1', 'in'),
    ],
  ).graph;
  kernel.setGraph(gFdnBypassOut1, 48000, { resetState: true });
  kernel.processBlock(sig.left, sig.right, outL, outR, 32);
  assert.equal(outL[10], 0);
  assert.equal(outR[10], 0);

  // 3. Mixer bypassed -> unity sum of inputs (ignores gains)
  const gMixBypass = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('mix', 'mixer', { gain1: 0, gain2: 0, masterGain: 0 }, { bypassed: true }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'mix', 'out', 'in-1'),
      makeEdge('e2', 'in', 'mix', 'out', 'in-2'),
      makeEdge('e3', 'mix', 'out', 'out', 'in'),
    ],
  ).graph;
  kernel.setGraph(gMixBypass, 48000, { resetState: true });
  kernel.processBlock(sig.left, sig.right, outL, outR, 32);
  assert.ok(Math.abs(outL[10] - 0.6) < 1e-6);
  assert.ok(Math.abs(outR[10] - -1.2) < 1e-6);

  // 4. Generator (LFO) bypassed -> outputs 0 and freezes phase
  const gLfoBypass = normalizeDspGraph(
    [
      makeNode('lfo', 'lfo', { rate: 10, depth: 5 }, { bypassed: true }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [makeEdge('e1', 'lfo', 'out', 'out', 'in')],
  ).graph;
  kernel.setGraph(gLfoBypass, 48000, { resetState: true });
  kernel.processBlock(silence(32), silence(32), outL, outR, 32);
  assert.equal(peakAmplitude(outL), 0);
  assert.equal(kernel.state['lfo'].phase, 0);
});

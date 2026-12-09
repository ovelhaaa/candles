/**
 * M1.3.1-D — Conservative System Classification (Static + Empirical Falsification Probes)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { classifyDspSystem, classifyDspSystemStatic } from '../../src/dsp/analysis';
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
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    data: { ...def, params, ...extra },
  };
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

function classifyVisual(nodes: any[], edges: any[], runProbes = false) {
  const norm = normalizeDspGraph(nodes, edges, {});
  assert.equal(norm.hasErrors, false, norm.diagnostics.map((d) => d.message).join('; '));
  return classifyDspSystem(norm.graph, 48000, runProbes);
}

test('M1.3.1-D: bypassed or disconnected LFO/clamp/envelope does not falsely downgrade an LTI graph', () => {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('d', 'delay', { delayMs: 25 }),
    makeNode('bypClamp', 'clamp', { mode: 1, drive: 2.0 }, { bypassed: true }),
    makeNode('discLfo', 'lfo', { rate: 2, depth: 1 }),
    makeNode('discEnv', 'envelope'),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    makeEdge('e1', 'in', 'd'),
    makeEdge('e2', 'd', 'bypClamp'),
    makeEdge('e3', 'bypClamp', 'out', 'out', 'in'),
  ];

  const cls = classifyVisual(nodes, edges, true);
  assert.equal(cls.classification, 'LTI');
  assert.ok(cls.bypassedOrDisconnectedIgnored.length >= 3);
  assert.equal(cls.empiricalProbes?.falsifiedLti, false);
});

test('M1.3.1-D: pitchShift with mix=0 or semitones=0 is LTI, while active pitchShift with semitones!=0 is LTV', () => {
  const nodesZeroMix = [
    makeNode('in', 'audioIn'),
    makeNode('ps', 'pitchShift', { semitones: 12, mix: 0 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    makeEdge('e1', 'in', 'ps'),
    makeEdge('e2', 'ps', 'out', 'out', 'in'),
  ];
  assert.equal(classifyVisual(nodesZeroMix, edges).classification, 'LTI');

  const nodesActive = [
    makeNode('in', 'audioIn'),
    makeNode('ps', 'pitchShift', { semitones: 12, mix: 0.5 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  assert.equal(classifyVisual(nodesActive, edges).classification, 'LTV');
});

test('M1.3.1-D: audio-derived CV modulating modDelay, filter cutoff, or gain is classified as NONLINEAR', () => {
  // 1. Audio -> modDelay.in-2 (delay modulation driven by input audio)
  const modDelayNodes = [
    makeNode('in', 'audioIn'),
    makeNode('md', 'modDelay', { delayMs: 20, feedback: 0.3 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const modDelayEdges = [
    makeEdge('e1', 'in', 'md', 'out', 'in-1'),
    makeEdge('e2', 'in', 'md', 'out', 'in-2'),
    makeEdge('e3', 'md', 'out', 'out', 'in'),
  ];
  const resMod = classifyVisual(modDelayNodes, modDelayEdges);
  assert.equal(resMod.classification, 'NONLINEAR');
  assert.ok(resMod.audioDerivedCvNodes.length > 0);

  // 2. Audio -> envelope -> lpf.param-cutoff (dynamic filter)
  const filterCvNodes = [
    makeNode('in', 'audioIn'),
    makeNode('env', 'envelope'),
    makeNode('f', 'lpf', { cutoff: 2000 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const filterCvEdges = [
    makeEdge('e1', 'in', 'f', 'out', 'in-1'),
    makeEdge('e2', 'in', 'env', 'out', 'in-1'),
    makeEdge('e3', 'env', 'f', 'out', 'param-cutoff'),
    makeEdge('e4', 'f', 'out', 'out', 'in'),
  ];
  assert.equal(classifyVisual(filterCvNodes, filterCvEdges).classification, 'NONLINEAR');

  // 3. Audio -> mixer.param-masterGain (multiplicative self-modulation y = x^2!)
  const gainCvNodes = [
    makeNode('in', 'audioIn'),
    makeNode('g', 'mixer', { gain1: 1.0, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const gainCvEdges = [
    makeEdge('e1', 'in', 'g', 'out', 'in-1'),
    makeEdge('e2', 'in', 'g', 'out', 'param-masterGain'),
    makeEdge('e3', 'g', 'out', 'out', 'in'),
  ];
  assert.equal(classifyVisual(gainCvNodes, gainCvEdges, true).classification, 'NONLINEAR');
});

test('M1.3.1-D: affine offset (knob -> audioOut or math "a + 0.1") violates H(0)=0 and is NONLINEAR', () => {
  // Knob wired directly into audioOut adds constant DC offset -> H(0) != 0
  const knobNodes = [
    makeNode('in', 'audioIn'),
    makeNode('k', 'knob', { value: 0.25 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const knobEdges = [
    makeEdge('e1', 'in', 'out', 'out', 'in'),
    makeEdge('e2', 'k', 'out', 'out', 'in'),
  ];
  const knobCls = classifyVisual(knobNodes, knobEdges, true);
  assert.equal(knobCls.classification, 'NONLINEAR');
  assert.equal(knobCls.hasAffineOffset, true);
  assert.equal(knobCls.empiricalProbes?.zeroInputPassed, false);

  // Math expression "a + 0.1" (affine) vs "0.5 * a - 0.25 * a" (linear) vs "sin(a)" (nonlinear)
  const mathAffine = classifyVisual(
    [makeNode('in', 'audioIn'), makeNode('m', 'math', { expression: 'a + 0.1' }), makeNode('out', 'audioOut', { limiter: 0 })],
    [makeEdge('e1', 'in', 'm'), makeEdge('e2', 'm', 'out', 'out', 'in')],
    true,
  );
  assert.equal(mathAffine.classification, 'NONLINEAR');
  assert.equal(mathAffine.hasAffineOffset, true);
  assert.equal(mathAffine.empiricalProbes?.zeroInputPassed, false);

  const mathLinear = classifyVisual(
    [makeNode('in', 'audioIn'), makeNode('m', 'math', { expression: '0.5 * a - 0.25 * a' }), makeNode('out', 'audioOut', { limiter: 0 })],
    [makeEdge('e1', 'in', 'm'), makeEdge('e2', 'm', 'out', 'out', 'in')],
  );
  assert.equal(mathLinear.classification, 'LTI');

  const mathNonLinear = classifyVisual(
    [makeNode('in', 'audioIn'), makeNode('m', 'math', { expression: 'sin(a)' }), makeNode('out', 'audioOut', { limiter: 0 })],
    [makeEdge('e1', 'in', 'm'), makeEdge('e2', 'm', 'out', 'out', 'in')],
  );
  assert.equal(mathNonLinear.classification, 'NONLINEAR');
});

test('M1.3.1-D: autonomous LFO wired to audio path is NONLINEAR (H(0) != 0), while LFO modulating gain CV is LTV', () => {
  const lfoAudio = classifyVisual(
    [
      makeNode('in', 'audioIn'),
      makeNode('lfo', 'lfo', { rate: 5, depth: 0.5 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'out', 'out', 'in'), makeEdge('e2', 'lfo', 'out', 'out', 'in')],
    true,
  );
  assert.equal(lfoAudio.classification, 'NONLINEAR');
  assert.equal(lfoAudio.hasAutonomousSources, true);

  const lfoCv = classifyVisual(
    [
      makeNode('in', 'audioIn'),
      makeNode('lfo', 'lfo', { rate: 5, depth: 0.5 }),
      makeNode('g', 'mixer', { gain1: 1.0, gain2: 0, gain3: 0, gain4: 0, masterGain: 0.5 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'g', 'out', 'in-1'),
      makeEdge('e2', 'lfo', 'g', 'out', 'param-masterGain'),
      makeEdge('e3', 'g', 'out', 'out', 'in'),
    ],
    true,
  );
  assert.equal(lfoCv.classification, 'LTV');
});

test('M1.3.1-D: UNKNOWN static classification is NEVER auto-promoted to LTI even when empirical probes pass', () => {
  // Craft a normalized graph with an unknown/unrecognized node type to verify conservative non-promotion
  const syntheticGraph: import('../../src/dsp/contract/types').DspGraph = {
    schemaVersion: 1,
    nodes: [
      { id: 'in', type: 'audioIn', bypassed: false, inputs: [], outputs: [], parameters: {} },
      { id: 'u', type: 'customExperimentalOp' as any, bypassed: false, inputs: [], outputs: [], parameters: {} },
      { id: 'out', type: 'audioOut', bypassed: false, inputs: [], outputs: [], parameters: { limiter: { kind: 'scalar', value: 0 } } },
    ],
    edges: [
      {
        id: 'e1',
        sourceNodeId: 'in',
        sourcePortId: 'out',
        targetNodeId: 'u',
        targetPortId: 'in-1',
        routing: { source: 'both' as const, target: 'both' as const },
      },
      {
        id: 'e2',
        sourceNodeId: 'u',
        sourcePortId: 'out',
        targetNodeId: 'out',
        targetPortId: 'in',
        routing: { source: 'both' as const, target: 'both' as const },
      },
    ],
  };

  const staticRes = classifyDspSystemStatic(syntheticGraph);
  assert.equal(staticRes.classification, 'UNKNOWN');

  const withProbes = classifyDspSystem(syntheticGraph, 48000, true);
  assert.equal(withProbes.staticClassification, 'UNKNOWN');
  assert.notEqual(withProbes.classification, 'LTI', 'Empirical probes must NEVER promote UNKNOWN to LTI');
  assert.equal(withProbes.classification, 'UNKNOWN');
});

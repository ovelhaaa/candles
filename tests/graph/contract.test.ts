import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyGraphChange,
  normalizeDspGraph,
} from '../../src/dsp/graph/normalizeGraph';
import { analyzeDspCycles } from '../../src/dsp/diagnostics/validateGraph';
import { DSP_GRAPH_SCHEMA_VERSION, MacroDefLike } from '../../src/dsp/contract/types';
import { HADAMARD_4X4 } from '../../src/dsp/contract/primitives';
import { makeEdge, makeNode, renderVisualGraph } from '../helpers/harness';
import { impulse } from '../helpers/signals';

test('Contract preserves parameters, explicit zero values, stereo routing, bypass, matrices, and ports', () => {
  const customMatrix = [
    [1, 0, 0, 0],
    [0, 0, 1, 0],
    [0, 1, 0, 0],
    [0, 0, 0, -1],
  ];

  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('d1', 'delay', { delayMs: 12.5, feedback: 0 }, { bypassed: true }),
    makeNode('mix', 'mixer', { gain1: 0, gain2: 0.5, gain3: 0, gain4: 0, masterGain: 0 }),
    makeNode('fdn', 'fdn4', { decay: 0, matrix: customMatrix }),
    makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
  ];

  const edges = [
    makeEdge('e1', 'in', 'd1', 'out', 'in-1', 'l', 'r'),
    makeEdge('e2', 'd1', 'mix', 'out', 'in-2', 'mono_sum', 'both'),
    makeEdge('e3', 'mix', 'fdn', 'out', 'in-3', 'r', 'l'),
    makeEdge('e4', 'fdn', 'out', 'out-4', 'in', 'both', 'both'),
  ];

  const res = normalizeDspGraph(nodes, edges);
  assert.equal(res.valid, true);
  assert.equal(res.graph.schemaVersion, DSP_GRAPH_SCHEMA_VERSION);

  // Serializable JSON roundtrip without loss
  const roundtrip = JSON.parse(JSON.stringify(res.graph));
  assert.deepEqual(roundtrip, res.graph);

  const d1 = res.graph.nodes.find((n) => n.id === 'd1')!;
  assert.equal(d1.bypassed, true);
  assert.deepEqual(d1.parameters.delayMs, { kind: 'scalar', value: 12.5 });
  assert.deepEqual(d1.parameters.feedback, { kind: 'scalar', value: 0 });

  const mix = res.graph.nodes.find((n) => n.id === 'mix')!;
  assert.deepEqual(mix.parameters.gain1, { kind: 'scalar', value: 0 });
  assert.deepEqual(mix.parameters.masterGain, { kind: 'scalar', value: 0 });

  const fdn = res.graph.nodes.find((n) => n.id === 'fdn')!;
  assert.deepEqual(fdn.parameters.decay, { kind: 'scalar', value: 0 });
  assert.deepEqual(fdn.parameters.matrix, { kind: 'matrix', size: 4, value: customMatrix });

  const out = res.graph.nodes.find((n) => n.id === 'out')!;
  assert.deepEqual(out.parameters.limiter, { kind: 'scalar', value: 0 });

  assert.deepEqual(res.graph.edges[0].routing, { source: 'l', target: 'r' });
  assert.deepEqual(res.graph.edges[1].routing, { source: 'mono_sum', target: 'both' });
  assert.deepEqual(res.graph.edges[2].routing, { source: 'r', target: 'l' });
  assert.equal(res.graph.edges[3].sourcePortId, 'out-4');
});

test('Validator rejects invalid references, duplicate IDs, unknown ports, bad matrices, and unsafe math', () => {
  const nodes = [
    makeNode('dup', 'delay'),
    makeNode('dup', 'lpf'),
    makeNode('badtype', 'nonExistentPrimitive' as any),
    makeNode('badmat', 'fdn4', { matrix: [[1, 0], [0, 1]] }),
    makeNode('nanmat', 'fdn4', {
      matrix: [
        [NaN, 0, 0, 0],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1],
      ],
    }),
    makeNode('badmath', 'math', { expression: 'process.exit(1)' }),
    makeNode('out', 'audioOut', { gain: Infinity }),
  ];

  const edges = [
    makeEdge('e-missing', 'ghost', 'out', 'out', 'in'),
    makeEdge('e-badport', 'dup', 'out', 'out-99', 'in-99'),
    makeEdge('e-badroute', 'dup', 'out', 'out', 'in', 'invalid_ch', 'bad_tgt'),
  ];

  const res = normalizeDspGraph(nodes, edges);
  assert.equal(res.valid, false);
  assert.equal(res.hasErrors, true);

  const codes = new Set(res.diagnostics.filter((d) => d.severity === 'ERROR').map((d) => d.code));
  assert.ok(codes.has('DUPLICATE_NODE_ID'));
  assert.ok(codes.has('UNKNOWN_NODE_TYPE'));
  assert.ok(codes.has('INVALID_MATRIX_DIMENSIONS'));
  assert.ok(codes.has('NON_FINITE_MATRIX_ENTRY'));
  assert.ok(codes.has('UNSAFE_OR_INVALID_EXPRESSION'));
  assert.ok(codes.has('INVALID_PARAMETER_VALUE'));
  assert.ok(codes.has('MISSING_SOURCE_NODE'));
  assert.ok(codes.has('UNKNOWN_SOURCE_PORT'));
  assert.ok(codes.has('INVALID_CHANNEL_ROUTING'));
});

test('Visual vs parametric vs structural change classification separates UI edits from DSP rebuilds', () => {
  const baseNodes = [
    makeNode('in', 'audioIn', {}, { position: { x: 0, y: 0 }, selected: false }),
    makeNode('d1', 'delay', { delayMs: 20, feedback: 0.3 }, { position: { x: 200, y: 0 }, selected: false }),
    makeNode('out', 'audioOut', { gain: 1, limiter: 0 }, { position: { x: 400, y: 0 }, selected: false }),
  ];
  const baseEdges = [
    makeEdge('e1', 'in', 'd1', 'out', 'in-1'),
    makeEdge('e2', 'd1', 'out', 'out', 'in'),
  ];

  const n0 = normalizeDspGraph(baseNodes, baseEdges);
  assert.equal(classifyGraphChange(null, n0), 'structural');

  // Visual-only: move nodes, select nodes, change labels
  const movedNodes = baseNodes.map((n, i) => ({
    ...n,
    position: { x: i * 999, y: 420 },
    selected: i === 1,
    data: { ...n.data, label: 'Renamed Visual Label' },
  }));
  const nVisual = normalizeDspGraph(movedNodes, baseEdges);
  assert.equal(classifyGraphChange(n0, nVisual), 'visual');

  // Parametric-only: change feedback & delayMs
  const paramNodes = [
    baseNodes[0],
    makeNode('d1', 'delay', { delayMs: 35, feedback: 0.7 }),
    baseNodes[2],
  ];
  const nParam = normalizeDspGraph(paramNodes, baseEdges);
  assert.equal(classifyGraphChange(n0, nParam), 'parametric');

  // Structural: toggle bypass
  const bypassNodes = [
    baseNodes[0],
    makeNode('d1', 'delay', { delayMs: 20, feedback: 0.3 }, { bypassed: true }),
    baseNodes[2],
  ];
  assert.equal(classifyGraphChange(n0, normalizeDspGraph(bypassNodes, baseEdges)), 'structural');

  // Structural: change channel routing
  const routedEdges = [
    makeEdge('e1', 'in', 'd1', 'out', 'in-1', 'l', 'r'),
    baseEdges[1],
  ];
  assert.equal(classifyGraphChange(n0, normalizeDspGraph(baseNodes, routedEdges)), 'structural');
});

test('Causality vs stability: allpass (g!=0) and bypassed delay do NOT break algebraic loops', () => {
  // 1. All-pass with g=0.7 in feedback loop -> algebraic loop warning (direct feedthrough -g*x)
  const apLoop = normalizeDspGraph(
    [
      makeNode('mix', 'mixer'),
      makeNode('ap', 'allpass', { delayMs: 5, gain: 0.7 }),
    ],
    [
      makeEdge('e1', 'mix', 'ap', 'out', 'in-1'),
      makeEdge('e2', 'ap', 'mix', 'out', 'in-2'),
    ],
  );
  const apCycles = analyzeDspCycles(apLoop.graph);
  assert.equal(apCycles.zeroDelayEdges.length, 2);
  assert.equal(apCycles.causalFeedbackEdges.length, 0);

  // 2. Active delay in feedback loop -> causal feedback loop
  const activeDelayLoop = normalizeDspGraph(
    [
      makeNode('mix', 'mixer'),
      makeNode('d', 'delay', { delayMs: 10, feedback: 0 }),
    ],
    [
      makeEdge('e1', 'mix', 'd', 'out', 'in-1'),
      makeEdge('e2', 'd', 'mix', 'out', 'in-2'),
    ],
  );
  const activeCycles = analyzeDspCycles(activeDelayLoop.graph);
  assert.equal(activeCycles.zeroDelayEdges.length, 0);
  assert.equal(activeCycles.causalFeedbackEdges.length, 2);

  // 3. Bypassing the delay turns it into direct passthrough -> algebraic loop detected!
  const bypassedDelayLoop = normalizeDspGraph(
    [
      makeNode('mix', 'mixer'),
      makeNode('d', 'delay', { delayMs: 10, feedback: 0 }, { bypassed: true }),
    ],
    [
      makeEdge('e1', 'mix', 'd', 'out', 'in-1'),
      makeEdge('e2', 'd', 'mix', 'out', 'in-2'),
    ],
  );
  const bypassedCycles = analyzeDspCycles(bypassedDelayLoop.graph);
  assert.equal(bypassedCycles.zeroDelayEdges.length, 2);
  assert.equal(bypassedCycles.causalFeedbackEdges.length, 0);
});

test('Macros: simple, nested, multiple instances, channel routing, equivalence, missing & recursion', () => {
  const innerMacro: MacroDefLike = {
    id: 'm_inner',
    name: 'Inner Delay',
    nodes: [makeNode('d', 'delay', { delayMs: 1, feedback: 0 })],
    edges: [],
    inPorts: [{ id: 'in', internalNodeId: 'd', internalHandle: 'in-1' }],
    outPorts: [{ id: 'out', internalNodeId: 'd', internalHandle: 'out' }],
  };

  const outerMacro: MacroDefLike = {
    id: 'm_outer',
    name: 'Outer Chain',
    nodes: [
      { id: 'sub1', type: 'macro', data: { type: 'macro', macroId: 'm_inner', params: { d: { delayMs: { value: 2 }, feedback: { value: 0 } } } } },
      { id: 'sub2', type: 'macro', data: { type: 'macro', macroId: 'm_inner', params: { d: { delayMs: { value: 3 }, feedback: { value: 0 } } } } },
    ],
    edges: [makeEdge('me1', 'sub1', 'sub2', 'out', 'in')],
    inPorts: [{ id: 'in', internalNodeId: 'sub1', internalHandle: 'in' }],
    outPorts: [{ id: 'out', internalNodeId: 'sub2', internalHandle: 'out' }],
  };

  const macros = { m_inner: innerMacro, m_outer: outerMacro };

  // Grouped graph with nested macro + asymmetric channel routing across macro boundary
  const groupedNodes = [
    makeNode('in', 'audioIn'),
    { id: 'm1', type: 'macro', data: { type: 'macro', macroId: 'm_outer', params: {} } },
    makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
  ];
  const groupedEdges = [
    makeEdge('g1', 'in', 'm1', 'out', 'in', 'l', 'r'),
    makeEdge('g2', 'm1', 'out', 'out', 'in', 'both', 'both'),
  ];

  // Equivalent manually expanded graph
  const expandedNodes = [
    makeNode('in', 'audioIn'),
    makeNode('d1', 'delay', { delayMs: 2, feedback: 0 }),
    makeNode('d2', 'delay', { delayMs: 3, feedback: 0 }),
    makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
  ];
  const expandedEdges = [
    makeEdge('g1', 'in', 'd1', 'out', 'in-1', 'l', 'r'),
    makeEdge('g_mid', 'd1', 'd2', 'out', 'in-1', 'both', 'both'),
    makeEdge('g2', 'd2', 'out', 'out', 'in', 'both', 'both'),
  ];

  const inL = impulse(512, 0, 0.8);
  const inR = impulse(512, 0, -0.4);

  const groupedRes = renderVisualGraph(groupedNodes, groupedEdges, inL, inR, { sampleRate: 48000, macros });
  const expandedRes = renderVisualGraph(expandedNodes, expandedEdges, inL, inR, { sampleRate: 48000 });

  assert.deepEqual(groupedRes.outL, expandedRes.outL);
  assert.deepEqual(groupedRes.outR, expandedRes.outR);
  // Confirm Left->Right routing survived macro expansion (outL stays 0, outR receives 0.8)
  assert.equal(Math.max(...Array.from(groupedRes.outL).map(Math.abs)), 0);
  assert.ok(Math.max(...Array.from(groupedRes.outR).map(Math.abs)) > 0.79);

  // Missing macro reference -> ERROR
  const missingRes = normalizeDspGraph(
    [{ id: 'm_bad', type: 'macro', data: { type: 'macro', macroId: 'does_not_exist' } }],
    [],
    macros,
  );
  assert.equal(missingRes.valid, false);
  assert.ok(missingRes.diagnostics.some((d) => d.code === 'MACRO_NOT_FOUND' && d.severity === 'ERROR'));

  // Recursive macro A -> B -> A -> ERROR (must terminate without hanging!)
  const recMacros: Record<string, MacroDefLike> = {
    recA: {
      id: 'recA',
      name: 'Rec A',
      nodes: [{ id: 'b', type: 'macro', data: { type: 'macro', macroId: 'recB' } }],
      edges: [],
      inPorts: [{ id: 'in', internalNodeId: 'b', internalHandle: 'in' }],
      outPorts: [{ id: 'out', internalNodeId: 'b', internalHandle: 'out' }],
    },
    recB: {
      id: 'recB',
      name: 'Rec B',
      nodes: [{ id: 'a', type: 'macro', data: { type: 'macro', macroId: 'recA' } }],
      edges: [],
      inPorts: [{ id: 'in', internalNodeId: 'a', internalHandle: 'in' }],
      outPorts: [{ id: 'out', internalNodeId: 'a', internalHandle: 'out' }],
    },
  };
  const recRes = normalizeDspGraph(
    [{ id: 'root', type: 'macro', data: { type: 'macro', macroId: 'recA' } }],
    [],
    recMacros,
  );
  assert.equal(recRes.valid, false);
  assert.ok(recRes.diagnostics.some((d) => d.code === 'MACRO_RECURSION' && d.severity === 'ERROR'));

  // Confirm unused import sanity
  assert.equal(HADAMARD_4X4.length, 4);
});

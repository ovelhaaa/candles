import test from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { NODE_TYPES } from '../../src/config/nodeTypes';

function makeNode(id: string, type: keyof typeof NODE_TYPES, overrides: Record<string, number> = {}) {
  const def = JSON.parse(JSON.stringify(NODE_TYPES[type]));
  for (const [k, v] of Object.entries(overrides)) {
    if (def.params?.[k]) def.params[k].value = v;
  }
  return { id, type, position: { x: 0, y: 0 }, data: def };
}

function buildFeedbackLoop(nodeType: keyof typeof NODE_TYPES, overrides: Record<string, number> = {}) {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('mix', 'mixer', { gain1: 1, gain2: 0.5, gain3: 0, gain4: 0, masterGain: 1 }),
    makeNode('u', nodeType, overrides),
    makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
  ];
  const edges = [
    { id: 'e1', source: 'in', target: 'mix', sourceHandle: 'out', targetHandle: 'in-1' },
    { id: 'e2', source: 'mix', target: 'u', sourceHandle: 'out', targetHandle: 'in-1' },
    { id: 'e3', source: 'u', target: 'mix', sourceHandle: 'out', targetHandle: 'in-2' },
    { id: 'e4', source: 'u', target: 'out', sourceHandle: 'out', targetHandle: 'in' },
  ];
  return { nodes, edges };
}

test('M3.1.2 — Direct-feedthrough diffusion nodes inside zero-delay feedback MUST trigger ALGEBRAIC_CYCLE', () => {
  const cases: Array<{ name: string; type: keyof typeof NODE_TYPES; params: Record<string, number> }> = [
    { name: 'diffuserBank (gain=0.65)', type: 'diffuserBank', params: { gain: 0.65 } },
    { name: 'nestedAllpass (outerGain=0.6)', type: 'nestedAllpass', params: { outerGain: 0.6 } },
    { name: 'modAllpass (gain=0.6)', type: 'modAllpass', params: { gain: 0.6 } },
    { name: 'stereoRotate (angle=35°)', type: 'stereoRotate', params: { angleDeg: 35 } },
  ];

  for (const c of cases) {
    const g = buildFeedbackLoop(c.type, c.params);
    const res = compileVisualGraph(g.nodes, g.edges, {}, {
      sampleRate: 48000,
      memoryProfile: 'flexible',
      temporalSemantics: 'causal_topological_v1',
    });
    assert.equal(res.ok, false, `${c.name} in zero-delay feedback must fail compilation`);
    const hasAlgCycle = res.diagnostics.some((d) => d.code === 'ALGEBRAIC_CYCLE');
    assert.equal(hasAlgCycle, true, `${c.name} must emit ALGEBRAIC_CYCLE diagnostic`);
  }
});

test('M3.1.2 — Zero-gain diffuserBank / nestedAllpass / modAllpass clear direct feedthrough & emit zero_gain assumption (while single allpass splits state)', () => {
  const cases: Array<{ name: string; type: keyof typeof NODE_TYPES; params: Record<string, number> }> = [
    { name: 'diffuserBank (gain=0)', type: 'diffuserBank', params: { gain: 0 } },
    { name: 'nestedAllpass (outerGain=0)', type: 'nestedAllpass', params: { outerGain: 0 } },
    { name: 'modAllpass (gain=0)', type: 'modAllpass', params: { gain: 0 } },
  ];

  // Feedforward graph with gain=0 MUST record explicit zero_gain causality assumption in Graph IR
  for (const c of cases) {
    const nodes = [
      makeNode('in', 'audioIn'),
      makeNode('u', c.type, c.params),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ];
    const edges = [
      { id: 'e1', source: 'in', target: 'u', sourceHandle: 'out', targetHandle: 'in-1' },
      { id: 'e2', source: 'u', target: 'out', sourceHandle: 'out', targetHandle: 'in' },
    ];
    const res = compileVisualGraph(nodes, edges, {}, {
      sampleRate: 48000,
      memoryProfile: 'flexible',
      temporalSemantics: 'causal_topological_v1',
    });
    assert.equal(res.ok, true, `${c.name} feedforward must compile cleanly`);
    assert.ok(
      res.ir && res.ir.causalityAssumptions.some((a) => a.nodeId === 'u' && a.kind === 'zero_gain'),
      `${c.name} must record explicit zero_gain causality assumption in Graph IR`,
    );
  }

  // Single primitive allpass with gain=0 supports READ/WRITE state-split and breaks feedback loop
  const apLoop = buildFeedbackLoop('allpass', { gain: 0 });
  const apRes = compileVisualGraph(apLoop.nodes, apLoop.edges, {}, {
    sampleRate: 48000,
    memoryProfile: 'flexible',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.equal(apRes.ok, true, 'Primitive allpass (gain=0) supports state split to break feedback cycle');
});

test('M3.1.2 — Explicit delay >= 1 sample breaks feedback cycle cleanly with all M3.1 diffusion primitives', () => {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('mix', 'mixer', { gain1: 1, gain2: 0.65, gain3: 0, gain4: 0, masterGain: 1 }),
    makeNode('d', 'delay', { delayMs: 25 }),
    makeNode('db', 'diffuserBank', { gain: 0.68 }),
    makeNode('na', 'nestedAllpass', { levels: 3, outerGain: 0.6, midGain: 0.55, innerGain: 0.65 }),
    makeNode('ma', 'modAllpass', { gain: 0.6, modRateHz: 0.5, modDepthMs: 0.5 }),
    makeNode('sr', 'stereoRotate', { angleDeg: 35 }),
    makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
  ];
  const edges = [
    { id: 'e1', source: 'in', target: 'mix', sourceHandle: 'out', targetHandle: 'in-1' },
    { id: 'e2', source: 'mix', target: 'd', sourceHandle: 'out', targetHandle: 'in-1' },
    { id: 'e3', source: 'd', target: 'db', sourceHandle: 'out', targetHandle: 'in-1' },
    { id: 'e4', source: 'db', target: 'na', sourceHandle: 'out', targetHandle: 'in-1' },
    { id: 'e5', source: 'na', target: 'ma', sourceHandle: 'out', targetHandle: 'in-1' },
    { id: 'e6', source: 'ma', target: 'sr', sourceHandle: 'out', targetHandle: 'in-1' },
    { id: 'e7', source: 'sr', target: 'mix', sourceHandle: 'out', targetHandle: 'in-2' },
    { id: 'e8', source: 'sr', target: 'out', sourceHandle: 'out', targetHandle: 'in' },
  ];

  const res = compileVisualGraph(nodes, edges, {}, {
    sampleRate: 48000,
    memoryProfile: 'flexible',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.equal(res.ok, true, `Causal loop with explicit delay must compile: ${JSON.stringify(res.diagnostics)}`);
  assert.equal(res.ir?.dependencyAnalysis.algebraicCycles.length, 0);
});

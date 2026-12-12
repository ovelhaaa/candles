import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyParameterUpdateImpact,
  compileDspGraph,
  getAllPrimitiveContracts,
  getPrimitiveContract,
  resolveNodeTemporalBehavior,
} from '../../src/dsp/compiler';
import { PRIMITIVE_SPECS } from '../../src/dsp/contract/primitives';
import { DSP_GRAPH_SCHEMA_VERSION, DspEdge, DspGraph, DspNode, DspNodeType } from '../../src/dsp/contract/types';
import { validateAnalysisConfig } from '../../src/dsp/analysis/validation/configValidator';
import { DEFAULT_ANALYSIS_CONFIG } from '../../src/dsp/analysis/types';
import {
  createAnalysisSnapshot,
  rerunReproducibleSnapshot,
  validateSnapshotCompatibility,
} from '../../src/dsp/analysis/comparison/snapshots';
import { runAcousticAnalysisOnNormalizedGraph } from '../../src/dsp/analysis';

function makeNode(
  id: string,
  type: DspNodeType,
  paramOverrides: Record<string, number | string | number[][]> = {},
  bypassed = false,
): DspNode {
  const spec = PRIMITIVE_SPECS[type];
  const parameters: DspNode['parameters'] = {};
  for (const [k, pSpec] of Object.entries(spec.params)) {
    const raw = Object.prototype.hasOwnProperty.call(paramOverrides, k) ? paramOverrides[k] : pSpec.defaultValue;
    if (pSpec.kind === 'scalar') {
      parameters[k] = { kind: 'scalar', value: Number(raw) };
    } else if (pSpec.kind === 'expression') {
      parameters[k] = { kind: 'expression', value: String(raw) };
    } else if (pSpec.kind === 'number_array') {
      parameters[k] = { kind: 'number_array', value: Array.isArray(raw) ? (raw as number[]) : [] };
    } else {
      parameters[k] = { kind: 'matrix', size: pSpec.size, value: raw as number[][] };
    }
  }
  return {
    id,
    type,
    inputs: spec.inputs.map((p) => ({ ...p })),
    outputs: spec.outputs.map((p) => ({ ...p })),
    parameters,
    bypassed,
  };
}

function makeEdge(
  id: string,
  sourceNodeId: string,
  sourcePortId: string,
  targetNodeId: string,
  targetPortId: string,
  source: 'both' | 'l' | 'r' | 'mono_sum' = 'both',
  target: 'both' | 'l' | 'r' = 'both',
): DspEdge {
  return {
    id,
    sourceNodeId,
    sourcePortId,
    targetNodeId,
    targetPortId,
    routing: { source, target },
  };
}

function makeGraph(nodes: DspNode[], edges: DspEdge[]): DspGraph {
  return { schemaVersion: DSP_GRAPH_SCHEMA_VERSION, nodes, edges };
}

test('All 34 DSP primitives have formal temporal contracts with loweringSupported=true', () => {
  const allSpecTypes = Object.keys(PRIMITIVE_SPECS) as DspNodeType[];
  const contracts = getAllPrimitiveContracts();
  assert.equal(contracts.length, 34);
  assert.equal(contracts.length, allSpecTypes.length);
  for (const t of allSpecTypes) {
    const c = getPrimitiveContract(t);
    assert.ok(c, `Missing contract for ${t}`);
    assert.equal(c.loweringSupported, true, `${t} must support lowering`);
    assert.ok(c.mathematicalJustification.length > 20);
  }
});

test('Group A: Linear acyclic chains, fan-out, fan-in, and stereo routing compile cleanly', () => {
  const g = makeGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('lp', 'lpf', { cutoff: 4000 }),
      makeNode('hp', 'hpf', { cutoff: 120 }),
      makeNode('mix', 'mixer', { gain1: 0.7, gain2: 0.3, gain3: 0, gain4: 0 }),
      makeNode('out', 'audioOut'),
    ],
    [
      makeEdge('e1', 'in', 'out', 'lp', 'in-1', 'l', 'l'),
      makeEdge('e2', 'in', 'out', 'hp', 'in-1', 'r', 'r'),
      makeEdge('e3', 'lp', 'out', 'mix', 'in-1', 'both', 'both'),
      makeEdge('e4', 'hp', 'out', 'mix', 'in-2', 'both', 'both'),
      makeEdge('e5', 'mix', 'out', 'out', 'in', 'mono_sum', 'both'),
    ],
  );
  const res = compileDspGraph(g, { sampleRate: 48000 });
  assert.equal(res.ok, true);
  assert.equal(res.status, 'compiled');
  assert.ok(res.ir);
  assert.equal(res.ir.dependencyAnalysis.hasAlgebraicCycles, false);
  assert.ok(res.ir.schedule?.verification.valid);
  assert.equal(res.ir.routingDescriptors.length, 5);
});

test('Group B: Valid delayed feedback loops (delay, comb, pitchShift mix=1, chorus mix=1, allpass g=0) compile with READ_STATE -> WRITE_STATE split', () => {
  const cases: { name: string; node: DspNode; inPort: string }[] = [
    { name: 'delay', node: makeNode('d', 'delay', { delayMs: 25, feedback: 0.5 }), inPort: 'in-1' },
    { name: 'modDelay', node: makeNode('d', 'modDelay', { delayMs: 20, feedback: 0.4 }), inPort: 'in-1' },
    { name: 'comb', node: makeNode('d', 'comb', { delayMs: 30, feedback: 0.7, damping: 0.2 }), inPort: 'in-1' },
    { name: 'allpass_g0', node: makeNode('d', 'allpass', { delayMs: 5, gain: 0 }), inPort: 'in-1' },
    { name: 'pitchShift_wet', node: makeNode('d', 'pitchShift', { semitones: 12, windowMs: 40, mix: 1.0 }), inPort: 'in' },
    { name: 'chorus_wet', node: makeNode('d', 'chorus', { rate: 1.2, depth: 3.0, mix: 1.0 }), inPort: 'in' },
    { name: 'multitap_static', node: makeNode('d', 'multitap', { t1: 10, g1: 0.5, t2: 20, g2: 0.2, t3: 0, g3: 0, t4: 0, g4: 0 }), inPort: 'in' },
  ];

  for (const tc of cases) {
    const g = makeGraph(
      [
        makeNode('in', 'audioIn'),
        makeNode('mix', 'mixer', { gain1: 1, gain2: 0.5, gain3: 0, gain4: 0 }),
        tc.node,
        makeNode('out', 'audioOut'),
      ],
      [
        makeEdge('e1', 'in', 'out', 'mix', 'in-1'),
        makeEdge('e2', 'mix', 'out', 'd', tc.inPort),
        makeEdge('e3', 'd', 'out', 'mix', 'in-2'),
        makeEdge('e4', 'mix', 'out', 'out', 'in'),
      ],
    );
    const res = compileDspGraph(g, { sampleRate: 48000 });
    assert.equal(res.ok, true, `${tc.name} should compile cleanly`);
    assert.equal(res.ir?.dependencyAnalysis.hasAlgebraicCycles, false, `${tc.name} must not have algebraic cycles`);
    assert.ok(res.ir?.schedule?.verification.valid, `${tc.name} schedule must pass independent verifier`);
    assert.ok(res.ir!.dependencies.some((d) => d.kind === 'state_read_before_write'), `${tc.name} must have state_read_before_write`);
    assert.ok(res.ir!.dependencies.some((d) => d.kind === 'previous_state'), `${tc.name} must have previous_state`);
  }
});

test('Group E: CV modulation dependencies and parameter update impact classification', () => {
  const delayNode = makeNode('d1', 'delay', { delayMs: 40, feedback: 0.4 });
  const lfoNode = makeNode('lfo1', 'lfo', { rate: 2, depth: 5 });
  const edges = [
    makeEdge('e_cv_delay', 'lfo1', 'out', 'd1', 'param-delayMs'),
    makeEdge('e_cv_fb', 'lfo1', 'out', 'd1', 'param-feedback'),
  ];
  const resolved = resolveNodeTemporalBehavior(delayNode, edges, 48000);
  assert.equal(resolved.supportsStateSplit, true);
  assert.ok(resolved.readStateInputPorts.includes('param-delayMs'));
  assert.ok(resolved.writeStateInputPorts.includes('param-feedback'));

  assert.equal(classifyParameterUpdateImpact('allpass', 'gain', 0, 0.5).action, 'recompile_required_causality_change');
  assert.equal(classifyParameterUpdateImpact('allpass', 'gain', 0.4, 0.7).action, 'hot_update_only');
  assert.equal(classifyParameterUpdateImpact('pitchShift', 'mix', 1.0, 0.5).action, 'recompile_required_causality_change');
  assert.equal(classifyParameterUpdateImpact('delay', 'delayMs', 50, 150).action, 'buffer_resize_required');
  assert.equal(classifyParameterUpdateImpact('delay', 'feedback', 0.3, 0.6).action, 'hot_update_only');
  assert.equal(classifyParameterUpdateImpact('delay', 'bypassed', false, true).action, 'recompile_required_causality_change');
  assert.equal(classifyParameterUpdateImpact('fdn4', 'matrix', [], []).action, 'recompile_required_structural');
});

test('Group F: Bypass semantics for delay, fdn4, mixer, and zero-output control nodes', () => {
  const bypassedDelay = resolveNodeTemporalBehavior(makeNode('d', 'delay', { delayMs: 50 }, true), [], 48000);
  assert.equal(bypassedDelay.supportsStateSplit, false);
  assert.equal(bypassedDelay.bypassIntroducedDirectFeedthrough, true);
  assert.equal(bypassedDelay.feedthroughPairs.find((p) => p.inputPortId === 'in-1')?.hasDirectFeedthrough, true);

  const bypassedFdn4 = resolveNodeTemporalBehavior(makeNode('f', 'fdn4', {}, true), [], 48000);
  assert.equal(
    bypassedFdn4.feedthroughPairs.find((p) => p.inputPortId === 'in-1' && p.outputPortId === 'out-1')?.hasDirectFeedthrough,
    true,
  );
  assert.equal(
    bypassedFdn4.feedthroughPairs.find((p) => p.inputPortId === 'in-2' && p.outputPortId === 'out-1')?.hasDirectFeedthrough,
    false,
  );

  const bypassedMath = resolveNodeTemporalBehavior(makeNode('m', 'math', { expression: 'a + b' }, true), [], 48000);
  assert.equal(bypassedMath.feedthroughPairs.some((p) => p.hasDirectFeedthrough), false);
});

test('M2.1.0-A: Analysis memory budget validator includes DSP graph buffers & states and rejects over-budget graphs', () => {
  const smallGraph = makeGraph(
    [makeNode('in', 'audioIn'), makeNode('d1', 'delay', { delayMs: 100 }), makeNode('out', 'audioOut')],
    [makeEdge('e1', 'in', 'out', 'd1', 'in-1'), makeEdge('e2', 'd1', 'out', 'out', 'in')],
  );
  const v = validateAnalysisConfig(DEFAULT_ANALYSIS_CONFIG, { graph: smallGraph });
  assert.equal(v.ok, true);
  assert.ok(v.memoryEstimate);
  assert.equal(v.memoryEstimate.graphIncluded, true);
  assert.equal(v.memoryEstimate.graphNodeCount, 3);
  assert.ok(v.memoryEstimate.dspBufferBytes > 0);
  assert.ok(v.memoryEstimate.dspTotalBytes >= v.memoryEstimate.dspBufferBytes);

  // Huge graph with 400 max-length delays at 96kHz should breach the 512 MiB working-set budget
  const hugeNodes: DspNode[] = [makeNode('in', 'audioIn'), makeNode('out', 'audioOut')];
  for (let i = 0; i < 400; i++) {
    hugeNodes.push(makeNode(`d_${i}`, 'delay', { delayMs: 2000 }));
  }
  const hugeGraph = makeGraph(hugeNodes, []);
  const vHuge = validateAnalysisConfig(
    { ...DEFAULT_ANALYSIS_CONFIG, sampleRate: 96000, memoryProfile: 'flexible' },
    { graph: hugeGraph },
  );
  assert.equal(vHuge.ok, false);
  assert.ok(vHuge.errors.some((e) => e.toLowerCase().includes('memory') || e.toLowerCase().includes('budget')));
});

test('M2.1.0-C: Snapshot compatibility refuses causal_topological_v1/unknown semantics and flags zero comparable metrics as indeterminate', () => {
  // Silent disconnected graph yields zero comparable decay/stereo metrics
  const silentGraph = makeGraph(
    [makeNode('in', 'audioIn'), makeNode('out', 'audioOut')],
    [],
  );
  const cfg = {
    ...DEFAULT_ANALYSIS_CONFIG,
    durationSec: 0.25,
    adaptiveCapture: {
      ...DEFAULT_ANALYSIS_CONFIG.adaptiveCapture!,
      enabled: false,
    },
  };
  const res = runAcousticAnalysisOnNormalizedGraph(silentGraph, [], cfg, { presetName: 'Silent' });
  const snap = createAnalysisSnapshot(res, 'Silent');

  const okCompat = validateSnapshotCompatibility(snap);
  assert.equal(okCompat.status, 'executable');

  const causalSnap = JSON.parse(JSON.stringify(snap));
  causalSnap.provenance.temporalSemantics = 'causal_topological_v1';
  const causalCompat = validateSnapshotCompatibility(causalSnap);
  assert.equal(causalCompat.status, 'incompatible');
  assert.throws(() => rerunReproducibleSnapshot(causalSnap), /incompatible/i);

  // Re-running a silent graph snapshot where metrics are invalid/non-comparable must yield null diffs & indeterminate
  const rerunOut = rerunReproducibleSnapshot(snap);
  assert.equal(rerunOut.exactGraphSignatureMatch, true);
  if (rerunOut.comparableMetricCount === 0) {
    assert.equal(rerunOut.maxMetricAbsDiff, null);
    assert.equal(rerunOut.maxMetricRelDiff, null);
    assert.equal(rerunOut.comparisonOutcome, 'indeterminate');
  } else {
    assert.equal(rerunOut.comparisonOutcome, 'matched');
  }
});

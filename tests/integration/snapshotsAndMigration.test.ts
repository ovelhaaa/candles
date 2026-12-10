/**
 * M2.3.12, M2.3.15–M2.3.17 & M2.3.22 — Causal Snapshots, Explicit Migration & System Classifier Tests
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareLegacyVsCausal,
  createAnalysisSnapshot,
  rerunReproducibleSnapshot,
  runAcousticAnalysis,
  validateSnapshotCompatibility,
} from '../../src/dsp/analysis';
import {
  analyzeProjectCausalMigration,
  createCandlesProject,
  parseAndValidateProjectJson,
  serializeProjectJson,
  upgradeProjectToCausal,
} from '../../src/project/projectFormat';
import { classifyDspSystem } from '../../src/dsp/analysis/diagnostics/systemClassifier';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { NODE_TYPES } from '../../src/config/nodeTypes';
import { PRESETS } from '../../src/config/presets';

function makeNode(id: string, type: string, paramOverrides: Record<string, any> = {}) {
  const def = (NODE_TYPES as any)[type];
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(paramOverrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return { id, type, position: { x: 0, y: 0 }, data: { ...def, params } };
}

test('M2.3.12: causal v2 reproducible snapshot embeds compiledIR and replays bit-exact in both modes', () => {
  const fdn = PRESETS.find((p) => p.name === '4x4 FDN Reverb')!;
  const res = runAcousticAnalysis(
    { nodes: fdn.nodes as any, edges: fdn.edges as any, presetName: fdn.name },
    {
      sampleRate: 48000,
      durationSec: 1.5,
      limiterMode: 'off',
      temporalSemantics: 'causal_topological_v1',
    },
  );
  assert.equal(res.provenance.temporalSemantics, 'causal_topological_v1');
  assert.ok(res.provenance.compilationSignature);
  assert.ok(res.render.compiledIR);

  const snap = createAnalysisSnapshot(res, 'Causal FDN v2');
  assert.equal(snap.snapshotVersion, 2);
  assert.equal(snap.kind, 'reproducible');
  assert.ok(snap.compiledIR);

  const compat = validateSnapshotCompatibility(snap);
  assert.equal(compat.status, 'executable', `Unexpected incompatibility: ${compat.errors.join('; ')}`);
  assert.equal(compat.canExecute, true);
  assert.equal(compat.hasEmbeddedIR, true);

  const r1 = rerunReproducibleSnapshot(snap, undefined, { rerunMode: 'reexecute_original_ir' });
  assert.equal(r1.rerunModeUsed, 'reexecute_original_ir');
  assert.equal(r1.exactGraphSignatureMatch, true);
  assert.equal(r1.comparisonOutcome, 'matched');
  assert.equal(r1.maxMetricAbsDiff, 0);

  const r2 = rerunReproducibleSnapshot(snap, undefined, { rerunMode: 'recompile_historical_graph' });
  assert.equal(r2.rerunModeUsed, 'recompile_historical_graph');
  assert.equal(r2.exactGraphSignatureMatch, true);
  assert.equal(r2.comparisonOutcome, 'matched');
  assert.equal(r2.maxMetricAbsDiff, 0);
});

test('M2.3.13 & M2.3.14: compareLegacyVsCausal computes honest onset delta and RMS level-match gain', () => {
  const fdn = PRESETS.find((p) => p.name === '4x4 FDN Reverb')!;
  const cmp = compareLegacyVsCausal(
    { nodes: fdn.nodes as any, edges: fdn.edges as any, presetName: fdn.name },
    { sampleRate: 48000, durationSec: 1.5, limiterMode: 'off' },
  );
  assert.equal(cmp.ok, true);
  if (!cmp.ok) return;
  assert.equal(cmp.legacyResult.provenance.temporalSemantics, 'legacy_jacobi_1sample');
  assert.equal(cmp.causalResult.provenance.temporalSemantics, 'causal_topological_v1');
  assert.ok(cmp.summary.onsetDeltaSamples <= 0, 'Causal onset must be earlier or equal to legacy Jacobi');
  assert.ok(Number.isFinite(cmp.summary.levelMatchCausalGainDb));
  assert.ok(cmp.summary.maxSampleAbsDiff > 0);
});

test('M2.3.15: pre-M2.3 project without executionConfig strictly loads as legacy_jacobi_1sample (never silent migration)', () => {
  const fdn = PRESETS.find((p) => p.name === '4x4 FDN Reverb')!;
  const legacyProject = createCandlesProject({
    name: 'Pre-M2.3 Legacy Patch',
    nodes: fdn.nodes,
    edges: fdn.edges,
    macros: {},
    temporalSemantics: 'legacy_jacobi_1sample',
  });
  const rawObj = JSON.parse(serializeProjectJson(legacyProject));
  delete rawObj.executionConfig;

  const parsed = parseAndValidateProjectJson(JSON.stringify(rawObj));
  assert.equal(parsed.ok, true);
  assert.ok(parsed.project);
  assert.equal(parsed.project.metadata.temporalSemantics, 'legacy_jacobi_1sample');
  assert.equal(parsed.project.executionConfig?.temporalSemantics, 'legacy_jacobi_1sample');

  rawObj.metadata.temporalSemantics = 'future_unknown_v9';
  const badParsed = parseAndValidateProjectJson(JSON.stringify(rawObj));
  assert.equal(badParsed.ok, false);
  assert.ok(badParsed.errors.some((e) => e.includes('Refusing silent fallback')));

  const conflictObj = JSON.parse(serializeProjectJson(legacyProject));
  conflictObj.metadata.temporalSemantics = 'legacy_jacobi_1sample';
  conflictObj.executionConfig = { temporalSemantics: 'causal_topological_v1' };
  const conflictParsed = parseAndValidateProjectJson(JSON.stringify(conflictObj));
  assert.equal(conflictParsed.ok, false);
  assert.ok(conflictParsed.errors.some((e) => e.includes('Conflicting temporalSemantics')));
});

test('M2.3.16: explicit Upgrade to Causal preserves original, upgrades valid graphs, and rejects cycles without mutating graph', () => {
  const fdn = PRESETS.find((p) => p.name === '4x4 FDN Reverb')!;
  const origProject = createCandlesProject({
    name: 'FDN Legacy Project',
    nodes: fdn.nodes,
    edges: fdn.edges,
    macros: {},
    temporalSemantics: 'legacy_jacobi_1sample',
  });
  const origJsonBefore = serializeProjectJson(origProject);

  const up = upgradeProjectToCausal(origProject, 48000, false);
  assert.equal(up.ok, true);
  if (up.ok) {
    assert.equal(up.upgradedProject.metadata.temporalSemantics, 'causal_topological_v1');
    assert.equal(up.upgradedProject.executionConfig?.temporalSemantics, 'causal_topological_v1');
    assert.equal(serializeProjectJson(origProject), origJsonBefore);
  }

  const cycleNodes = JSON.parse(JSON.stringify(fdn.nodes));
  const d1 = cycleNodes.find((n: { id: string }) => n.id === 'd1');
  d1.data.bypassed = true;
  const cycleEdgeCount = fdn.edges.length;
  const analysis = analyzeProjectCausalMigration({
    nodes: cycleNodes,
    edges: fdn.edges,
    macros: {},
    name: 'Cyclic FDN',
  });
  assert.equal(analysis.canMigrate, false);
  assert.ok(analysis.algebraicCycles.length > 0);
  assert.equal(cycleNodes.length, fdn.nodes.length);
  assert.equal(fdn.edges.length, cycleEdgeCount);
});

test('M2.3.22: systemClassifier never misclassifies chorus, tape-echo clamp, or modulated pitchShift as LTI', () => {
  const tape = PRESETS.find((p) => p.name === 'Tape Echo')!;
  const shimmer = PRESETS.find((p) => p.name === 'Shimmer Reverb')!;

  const tapeNorm = normalizeDspGraph(tape.nodes as any, tape.edges as any, {});
  const tapeCls = classifyDspSystem(tapeNorm.graph, 48000, false, 'causal_topological_v1');
  assert.equal(tapeCls.classification, 'NONLINEAR', `Tape Echo with active clamp must be NONLINEAR, got ${tapeCls.classification}`);

  const shimmerNorm = normalizeDspGraph(shimmer.nodes as any, shimmer.edges as any, {});
  const shimmerCls = classifyDspSystem(shimmerNorm.graph, 48000, false, 'causal_topological_v1');
  assert.notEqual(shimmerCls.classification, 'LTI', `Shimmer Reverb with pitchShift must NOT be LTI, got ${shimmerCls.classification}`);

  const chorusNorm = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('ch1', 'chorus', { rate: 0.7, depth: 3, mix: 0.5 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ] as any,
    [
      { id: 'e1', source: 'in', target: 'ch1', sourceHandle: 'out', targetHandle: 'in-1', data: { sourceChannel: 'both', targetChannel: 'both' } },
      { id: 'e2', source: 'ch1', target: 'out', sourceHandle: 'out', targetHandle: 'in-1', data: { sourceChannel: 'both', targetChannel: 'both' } },
    ] as any,
    {},
  );
  assert.equal(classifyDspSystem(chorusNorm.graph, 48000, false, 'causal_topological_v1').classification, 'LTV');

  // Active pitchShift (+12 st) and LFO-modulated modDelay MUST be classified as LTV (never LTI!)
  const modPitchNorm = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('ps1', 'pitchShift', { semitones: 12, mix: 1 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ] as any,
    [
      { id: 'e1', source: 'in', target: 'ps1', sourceHandle: 'out', targetHandle: 'in-1', data: { sourceChannel: 'both', targetChannel: 'both' } },
      { id: 'e2', source: 'ps1', target: 'out', sourceHandle: 'out', targetHandle: 'in-1', data: { sourceChannel: 'both', targetChannel: 'both' } },
    ] as any,
    {},
  );
  assert.equal(classifyDspSystem(modPitchNorm.graph, 48000, false, 'causal_topological_v1').classification, 'LTV');

  const modDelayNorm = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('lfo1', 'lfo', { rate: 1.5, depth: 5 }),
      makeNode('md1', 'modDelay', { delayMs: 25, feedback: 0.4 }),
      makeNode('out', 'audioOut', { limiter: 0 }),
    ] as any,
    [
      { id: 'e1', source: 'in', target: 'md1', sourceHandle: 'out', targetHandle: 'in-1', data: { sourceChannel: 'both', targetChannel: 'both' } },
      { id: 'e2', source: 'lfo1', target: 'md1', sourceHandle: 'out', targetHandle: 'in-2', data: { sourceChannel: 'both', targetChannel: 'both' } },
      { id: 'e3', source: 'md1', target: 'out', sourceHandle: 'out', targetHandle: 'in-1', data: { sourceChannel: 'both', targetChannel: 'both' } },
    ] as any,
    {},
  );
  assert.equal(classifyDspSystem(modDelayNorm.graph, 48000, false, 'causal_topological_v1').classification, 'LTV');
});

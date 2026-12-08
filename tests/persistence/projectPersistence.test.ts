/**
 * Versioned Project Persistence, Safe Untrusted Import, Snapshots, A/B Compare & WAV Export Tests — Candles M1.3
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCandlesProject,
  migrateLegacyPresetToProject,
  parseAndValidateProjectJson,
  PROJECT_SCHEMA_VERSION,
  serializeProjectJson,
} from '../../src/project/projectFormat';
import {
  compareAnalysisSnapshots,
  computeDspGraphSignature,
  createAnalysisSnapshot,
  encodeWavBuffer,
  exportAnalysisCsv,
  exportAnalysisJson,
  runAcousticAnalysis,
} from '../../src/dsp/analysis';
import { PRESETS } from '../../src/config/presets';
import { FACTORY_MACROS } from '../../src/config/factoryMacros';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';

test('CandlesProject v1 roundtrip preserves nodes, edges, stereo routing, nested macros, analysis config, snapshots, and asset policy', () => {
  const fdn = PRESETS.find((p) => p.id === 'fdn-reverb')!;
  const innerMacro = {
    id: 'm_inner',
    name: 'Inner Delay',
    nodes: [
      { id: 'd1', type: 'delay', position: { x: 10, y: 10 }, data: { params: { delayMs: { value: 23 }, feedback: { value: 0.4 } } } },
    ],
    edges: [],
    inPorts: [{ id: 'in-1', internalNodeId: 'd1', internalHandle: 'in' }],
    outPorts: [{ id: 'out-1', internalNodeId: 'd1', internalHandle: 'out' }],
  };
  const outerMacro = {
    id: 'm_outer',
    name: 'Outer Nested Macro',
    nodes: [
      { id: 'nested', type: 'macro', position: { x: 20, y: 20 }, data: { macroId: 'm_inner', label: 'Inner Delay', inputs: 1, outputs: 1 } },
    ],
    edges: [],
    inPorts: [{ id: 'in-1', internalNodeId: 'nested', internalHandle: 'in-1' }],
    outPorts: [{ id: 'out-1', internalNodeId: 'nested', internalHandle: 'out-1' }],
  };

  const nodesWithMacroAndAsset = [
    ...fdn.nodes,
    { id: 'macro_node_1', type: 'macro', position: { x: 400, y: 50 }, data: { macroId: 'm_outer', label: 'Outer Nested Macro', inputs: 1, outputs: 1 } },
    { id: 'file_node_1', type: 'audioFile', position: { x: 400, y: 180 }, data: { fileName: 'dry_drum.wav' } },
  ];

  const analysis = runAcousticAnalysis(
    { nodes: fdn.nodes as any, edges: fdn.edges as any, macros: FACTORY_MACROS as any, presetName: fdn.name },
    { sampleRate: 48000, durationSec: 1.0, limiterMode: 'off', computeOctaveBands: false, computeSpectral: false },
  );
  const snap = createAnalysisSnapshot(analysis, 'Baseline FDN');

  const project = createCandlesProject({
    name: 'Nested Macro Study',
    nodes: nodesWithMacroAndAsset as any,
    edges: fdn.edges as any,
    macros: { m_inner: innerMacro as any, m_outer: outerMacro as any },
    snapshots: [snap],
  });

  assert.equal(project.schemaVersion, PROJECT_SCHEMA_VERSION);
  assert.equal(project.assets.length, 1);
  assert.equal(project.assets[0].status, 'metadata-only');

  const json = serializeProjectJson(project);
  const parsed = parseAndValidateProjectJson(json);
  assert.equal(parsed.ok, true, `Validation errors: ${parsed.errors.join('; ')}`);
  assert.ok(parsed.project);
  assert.equal(Object.keys(parsed.project.macros).length, 2);
  assert.equal(parsed.project.macros.m_outer.nodes[0].type, 'macro');
  assert.equal(parsed.project.snapshots.length, 1);
  assert.ok(parsed.warnings.some((w) => w.includes('dry_drum.wav')));
});

test('Untrusted JSON import rejects malformed, unknown types, recursive macros, oversized matrices, and unsafe math expressions', () => {
  // 1. Invalid JSON syntax
  assert.equal(parseAndValidateProjectJson('{bad json').ok, false);

  // 2. Wrong schema version
  assert.equal(parseAndValidateProjectJson(JSON.stringify({ schemaVersion: 99, metadata: { name: 'x' }, graph: { nodes: [], edges: [] } })).ok, false);

  // 3. Unknown node type
  const badType = createCandlesProject({ name: 'Bad', nodes: [], edges: [], macros: {} });
  (badType.graph.nodes as any).push({ id: 'evil', type: 'scriptExec', position: { x: 0, y: 0 }, data: {} });
  assert.equal(parseAndValidateProjectJson(serializeProjectJson(badType)).ok, false);

  // 4. Unsafe math expression attempting code injection
  const badMath = createCandlesProject({
    name: 'Evil Math',
    nodes: [{ id: 'm1', type: 'math', position: { x: 0, y: 0 }, data: { expr: 'process.exit(1)' } } as any],
    edges: [],
    macros: {},
  });
  const resMath = parseAndValidateProjectJson(serializeProjectJson(badMath));
  assert.equal(resMath.ok, false);
  assert.ok(resMath.errors.some((e) => e.includes('unsafe or invalid math')));

  // 5. Recursive macro cycle A -> B -> A
  const cycleProj = createCandlesProject({
    name: 'Cycle',
    nodes: [{ id: 'n1', type: 'macro', position: { x: 0, y: 0 }, data: { macroId: 'A' } } as any],
    edges: [],
    macros: {
      A: { id: 'A', name: 'A', nodes: [{ id: 'nb', type: 'macro', position: { x: 0, y: 0 }, data: { macroId: 'B' } } as any], edges: [], inPorts: [], outPorts: [] },
      B: { id: 'B', name: 'B', nodes: [{ id: 'na', type: 'macro', position: { x: 0, y: 0 }, data: { macroId: 'A' } } as any], edges: [], inPorts: [], outPorts: [] },
    },
  });
  const resCycle = parseAndValidateProjectJson(serializeProjectJson(cycleProj));
  assert.equal(resCycle.ok, false);
  assert.ok(resCycle.errors.some((e) => e.includes('Recursive macro cycle')));

  // 6. Oversized matrix (20x20 > 16x16 cap)
  const hugeMat = Array.from({ length: 20 }, () => new Array(20).fill(0));
  const badMat = createCandlesProject({
    name: 'Huge Matrix',
    nodes: [{ id: 'f1', type: 'fdn4', position: { x: 0, y: 0 }, data: { matrix: hugeMat } } as any],
    edges: [],
    macros: {},
  });
  assert.equal(parseAndValidateProjectJson(serializeProjectJson(badMat)).ok, false);
});

test('Legacy user preset migration attaches referenced macros and upgrades cleanly to v1', () => {
  const legacy = {
    id: 'user-legacy-1',
    name: 'My Old Preset',
    nodes: PRESETS[0].nodes as any,
    edges: PRESETS[0].edges as any,
  };
  const migrated = migrateLegacyPresetToProject(legacy, FACTORY_MACROS as any);
  assert.equal(migrated.project.schemaVersion, PROJECT_SCHEMA_VERSION);
  assert.equal(migrated.project.metadata.name, 'My Old Preset');
  assert.ok(migrated.warnings.some((w) => w.includes('Migrated legacy')));
});

test('Snapshot DSP signature ignores visual position moves, A/B compare detects deltas & mismatches, and WAV Float32 vs PCM16', () => {
  const fdn = PRESETS.find((p) => p.id === 'fdn-reverb')!;
  const norm1 = normalizeDspGraph(fdn.nodes as any, fdn.edges as any, FACTORY_MACROS as any);
  const movedNodes = fdn.nodes.map((n) => ({ ...n, position: { x: n.position.x + 250, y: n.position.y - 120 } }));
  const norm2 = normalizeDspGraph(movedNodes as any, fdn.edges as any, FACTORY_MACROS as any);

  assert.equal(computeDspGraphSignature(norm1.graph), computeDspGraphSignature(norm2.graph));

  // Modify decay parameter for Snapshot B
  const longerNodes = fdn.nodes.map((n) =>
    n.type === 'fdn4'
      ? { ...n, data: { ...n.data, params: { ...(n.data as any).params, decay: { ...(n.data as any).params.decay, value: 0.92 } } } }
      : n,
  );
  const resA = runAcousticAnalysis(
    { nodes: fdn.nodes as any, edges: fdn.edges as any, macros: FACTORY_MACROS as any, presetName: 'FDN Base' },
    { sampleRate: 48000, durationSec: 3.0, limiterMode: 'off' },
  );
  const resB = runAcousticAnalysis(
    { nodes: longerNodes as any, edges: fdn.edges as any, macros: FACTORY_MACROS as any, presetName: 'FDN Long' },
    { sampleRate: 48000, durationSec: 3.0, limiterMode: 'off' },
  );

  const snapA = createAnalysisSnapshot(resA, 'A');
  const snapB = createAnalysisSnapshot(resB, 'B');
  assert.notEqual(snapA.graphSignature, snapB.graphSignature);

  const cmp = compareAnalysisSnapshots(snapA, snapB);
  assert.equal(cmp.compatible, true);
  const t20Delta = cmp.deltas.find((d) => d.label === 'T20 (L)')!;
  assert.equal(t20Delta.comparable, true);
  assert.ok((t20Delta.deltaAbs ?? 0) > 0, 'Higher decay must increase T20');

  // JSON & CSV exports are non-empty and well-formed
  const jsonStr = exportAnalysisJson(resA);
  assert.equal(JSON.parse(jsonStr).exportType, 'candles_acoustic_analysis');
  const csvEdc = exportAnalysisCsv(resA, 'edc');
  assert.ok(csvEdc.startsWith('time_sec,edc_L_db,edc_R_db\n'));

  // WAV Float32 preserves > 1.0 headroom without clipping; PCM16 reports clipping warning without normalizing
  const hotL = new Float32Array([0, 1.5, -1.8, 0.25]);
  const hotR = new Float32Array([0, -0.5, 0.5, 0]);
  const wavF32 = encodeWavBuffer([hotL, hotR], 48000, 'float32');
  const viewF32 = new DataView(wavF32.buffer);
  assert.equal(viewF32.getUint16(20, true), 3); // IEEE float format code
  assert.equal(viewF32.getUint16(34, true), 32); // 32-bit
  assert.equal(wavF32.clippedSamples, 0);
  assert.ok(Math.abs(viewF32.getFloat32(44 + 2 * 4, true) - 1.5) < 1e-6); // sample 1, ch L = 1.5 preserved!

  const wavPcm = encodeWavBuffer([hotL, hotR], 48000, 'pcm16');
  const viewPcm = new DataView(wavPcm.buffer);
  assert.equal(viewPcm.getUint16(20, true), 1); // PCM format code
  assert.equal(viewPcm.getUint16(34, true), 16); // 16-bit
  assert.equal(wavPcm.clippedSamples, 2);
  assert.ok(wavPcm.warnings.some((w) => w.includes('clamped 2 sample')));
});

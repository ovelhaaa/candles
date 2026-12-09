/**
 * M1.3.1-G, M1.3.1-H, M1.3.1-I, M1.3.1-J — Config Validation, Macro DAG Bomb DoS Guardrails,
 * Reproducible Versioned Snapshots & A/B Comparison Methodological Integrity
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ANALYSIS_CONFIG,
  compareAnalysisSnapshots,
  computeDspGraphSignature,
  createAnalysisSnapshot,
  estimateAnalysisMemoryBudget,
  isReproducibleSnapshot,
  rerunReproducibleSnapshot,
  runAcousticAnalysis,
  validateAnalysisConfig,
} from '../../src/dsp/analysis';
import {
  DEFAULT_MACRO_EXPANSION_BUDGET,
  estimateMacroExpansionCost,
  normalizeDspGraph,
} from '../../src/dsp/graph/normalizeGraph';
import {
  createCandlesProject,
  parseAndValidateProjectJson,
  serializeProjectJson,
} from '../../src/project/projectFormat';
import { PRESETS } from '../../src/config/presets';
import { NODE_TYPES } from '../../src/config/nodeTypes';

function makeMacroChainBomb(levels: number, fanout = 2) {
  // Non-recursive exponential DAG bomb:
  // M_0 has 2 mixer nodes; M_k instantiates `fanout` copies of M_{k-1} -> fanout^levels nodes!
  const macros: Record<string, any> = {};
  macros['M0'] = {
    id: 'M0',
    name: 'M0',
    nodes: [
      { id: 'g1', type: 'mixer', position: { x: 0, y: 0 }, data: { ...NODE_TYPES.mixer } },
      { id: 'g2', type: 'mixer', position: { x: 100, y: 0 }, data: { ...NODE_TYPES.mixer } },
    ],
    edges: [{ id: 'e0', source: 'g1', target: 'g2', sourceHandle: 'out', targetHandle: 'in-1' }],
    inPorts: [{ id: 'in-1', internalNodeId: 'g1', internalHandle: 'in-1' }],
    outPorts: [{ id: 'out-1', internalNodeId: 'g2', internalHandle: 'out' }],
  };

  for (let lvl = 1; lvl <= levels; lvl++) {
    const id = `M${lvl}`;
    const childId = `M${lvl - 1}`;
    const nodes: any[] = [];
    const edges: any[] = [];
    for (let f = 0; f < fanout; f++) {
      nodes.push({
        id: `sub_${f}`,
        type: 'macro',
        position: { x: f * 120, y: 0 },
        data: { type: 'macro', macroId: childId, label: childId, inputs: 1, outputs: 1, params: {} },
      });
      if (f > 0) {
        edges.push({
          id: `es_${f}`,
          source: `sub_${f - 1}`,
          target: `sub_${f}`,
          sourceHandle: 'out-1',
          targetHandle: 'in-1',
        });
      }
    }
    macros[id] = {
      id,
      name: id,
      nodes,
      edges,
      inPorts: [{ id: 'in-1', internalNodeId: 'sub_0', internalHandle: 'in-1' }],
      outPorts: [{ id: 'out-1', internalNodeId: `sub_${fanout - 1}`, internalHandle: 'out-1' }],
    };
  }

  const rootNodes = [
    { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: { ...NODE_TYPES.audioIn } },
    {
      id: 'top',
      type: 'macro',
      position: { x: 200, y: 0 },
      data: { type: 'macro', macroId: `M${levels}`, label: `M${levels}`, inputs: 1, outputs: 1, params: {} },
    },
    { id: 'out', type: 'audioOut', position: { x: 400, y: 0 }, data: { ...NODE_TYPES.audioOut } },
  ];
  const rootEdges = [
    { id: 'er1', source: 'in', target: 'top', sourceHandle: 'out', targetHandle: 'in-1' },
    { id: 'er2', source: 'top', target: 'out', sourceHandle: 'out-1', targetHandle: 'in' },
  ];
  return { rootNodes, rootEdges, macros };
}

test('M1.3.1-G: centralized AnalysisConfig validator rejects malformed domains, NaN/Infinity, and excessive RAM budgets', () => {
  // Valid default passes
  const ok = validateAnalysisConfig(DEFAULT_ANALYSIS_CONFIG);
  assert.equal(ok.ok, true);
  assert.ok(
    (ok.memoryEstimate?.totalEstimatedBytes ?? 0) > 0 &&
      (ok.memoryEstimate?.totalEstimatedBytes ?? Infinity) < 512 * 1024 * 1024,
  );

  // Negative / invalid sampleRate, durationSec, blockSize, amplitude, non-power-of-2 FFT
  const badCases: Partial<typeof DEFAULT_ANALYSIS_CONFIG>[] = [
    { sampleRate: -48000 },
    { sampleRate: 12345 },
    { durationSec: 0 },
    { durationSec: 500 },
    { durationSec: Number.NaN },
    { blockSize: 100 },
    { channelMode: 'quadraphonic' as any },
    { limiterMode: 'hardclip' as any },
    { memoryProfile: 'unlimited' as any },
    { spectralMode: 'magic' as any },
    { spectrogramChannel: 'surround' as any },
    { stftFftSize: 1000 },
    { stftHopSize: 0 },
    { excitation: { kind: 'unitImpulse', amplitude: Number.POSITIVE_INFINITY } },
    { excitation: { kind: 'unitImpulse', amplitude: -1 } },
    {
      spectralMode: 'region',
      spectralRegion: { startSec: 3.0, endSec: 1.0 },
    },
    {
      adaptiveCapture: {
        enabled: true,
        initialDurationSec: 20,
        maxDurationSec: 5,
        minObservationSec: 1,
        residualEnergyDbThreshold: -65,
        windowSec: 0.5,
      },
    },
  ];

  for (const bad of badCases) {
    const res = validateAnalysisConfig({ ...DEFAULT_ANALYSIS_CONFIG, ...bad });
    assert.equal(res.ok, false, `Expected invalid config for ${JSON.stringify(bad)}`);
    assert.ok(res.errors.length > 0);
  }

  // Memory budget cap rejection (192 kHz, 60s, stereo-matrix exceeds 512 MB combined working set!)
  const hugeBudget = estimateAnalysisMemoryBudget({
    ...DEFAULT_ANALYSIS_CONFIG,
    sampleRate: 192000,
    durationSec: 60,
    channelMode: 'stereo-matrix',
  });
  assert.ok(hugeBudget.totalEstimatedBytes > 512 * 1024 * 1024 && hugeBudget.exceedsBudget);
  const hugeValidation = validateAnalysisConfig({
    ...DEFAULT_ANALYSIS_CONFIG,
    sampleRate: 192000,
    durationSec: 60,
    channelMode: 'stereo-matrix',
  });
  assert.equal(hugeValidation.ok, false);
  assert.ok(hugeValidation.errors.some((e) => e.toLowerCase().includes('memory')));
});

test('M1.3.1-H: non-recursive exponential macro DAG bomb is rejected in O(V+E) BEFORE allocation & project import stays atomic', () => {
  // 2^14 * 2 = 32,768 projected nodes from only 15 macro definitions!
  const { rootNodes, rootEdges, macros } = makeMacroChainBomb(14, 2);

  const t0 = performance.now();
  const cost = estimateMacroExpansionCost(rootNodes, rootEdges, macros);
  const elapsedMs = performance.now() - t0;

  assert.ok(cost.nodes > DEFAULT_MACRO_EXPANSION_BUDGET.maxPostExpansionNodes);
  assert.ok(elapsedMs < 50, `O(V+E) cost projection must run almost instantaneously (took ${elapsedMs.toFixed(1)} ms)`);

  // Normalization rejects cleanly with diagnostic error rather than allocating 32k nodes
  const norm = normalizeDspGraph(rootNodes, rootEdges, macros);
  assert.equal(norm.hasErrors, true);
  assert.ok(norm.diagnostics.some((d) => d.code.includes('MACRO')));

  // Project deserialization rejects the bomb + reserved keys cleanly!
  const maliciousProjectJson = JSON.stringify({
    schemaVersion: 1,
    app: 'candles',
    metadata: {
      id: 'bomb',
      name: 'DAG Bomb',
      description: '',
      createdAtIso: new Date().toISOString(),
      updatedAtIso: new Date().toISOString(),
      temporalSemantics: 'legacy_jacobi_1sample',
      runtimeVersion: 'candles-m1.3.1',
    },
    graph: { nodes: rootNodes, edges: rootEdges },
    macros,
    analysisSettings: DEFAULT_ANALYSIS_CONFIG,
    snapshots: [],
    assets: [],
  });
  const imported = parseAndValidateProjectJson(maliciousProjectJson);
  assert.equal(imported.ok, false);
  assert.ok(imported.errors.some((e) => e.toLowerCase().includes('macro') || e.toLowerCase().includes('budget') || e.toLowerCase().includes('node')));

  // Reserved prototype-pollution key rejection
  const protoJson = `{"schemaVersion":1,"app":"candles","__proto__":{"polluted":true},"metadata":{"id":"x","name":"X"},"graph":{"nodes":[],"edges":[]},"macros":{}}`;
  const protoImported = parseAndValidateProjectJson(protoJson);
  assert.equal(protoImported.ok, false);
});

test('M1.3.1-I: reproducible v2 snapshot embeds immutable normalizedGraph, re-runs identically, and legacy v1 snapshots stay honest summary', () => {
  const fdn = PRESETS.find((p) => p.id === 'fdn-reverb')!;
  const res = runAcousticAnalysis(
    { nodes: fdn.nodes as any, edges: fdn.edges as any, presetName: fdn.name },
    { sampleRate: 48000, durationSec: 1.5, limiterMode: 'off' },
  );

  // Graph signature changes when temporalSemantics changes!
  const sigLegacy = computeDspGraphSignature(res.render.graph, 'legacy_jacobi_1sample');
  const sigCausal = computeDspGraphSignature(res.render.graph, 'causal_topological_v2');
  assert.notEqual(sigLegacy, sigCausal);

  const snap = createAnalysisSnapshot(res, 'FDN Repro v2');
  assert.equal(snap.snapshotVersion, 2);
  assert.equal(snap.kind, 'reproducible');
  assert.equal(isReproducibleSnapshot(snap), true);
  assert.ok(snap.normalizedGraph);

  // Re-run in isolation
  const rerun = rerunReproducibleSnapshot(snap);
  assert.equal(rerun.exactGraphSignatureMatch, true);
  assert.equal(rerun.maxMetricAbsDiff, 0);
  assert.equal(rerun.comparison.compatible, true);

  // Serialize & deserialize full project containing v2 snapshot AND legacy v1 summary snapshot
  const legacyV1Snap = JSON.parse(JSON.stringify(snap));
  delete legacyV1Snap.snapshotVersion;
  delete legacyV1Snap.kind;
  delete legacyV1Snap.normalizedGraph;
  legacyV1Snap.id = 'snap_legacy_v1';
  legacyV1Snap.name = 'Legacy M1.3 Summary';

  const proj = createCandlesProject({
    name: 'Snapshot Roundtrip',
    nodes: fdn.nodes as any,
    edges: fdn.edges as any,
    macros: {},
    analysisSettings: DEFAULT_ANALYSIS_CONFIG,
    snapshots: [snap, legacyV1Snap],
  });
  const projText = serializeProjectJson(proj);
  const loaded = parseAndValidateProjectJson(projText);
  assert.equal(loaded.ok, true, loaded.errors.join('; '));
  assert.equal(loaded.project!.snapshots.length, 2);

  const loadedV2 = loaded.project!.snapshots[0];
  const loadedV1 = loaded.project!.snapshots[1];
  assert.equal(loadedV2.kind, 'reproducible');
  assert.equal(isReproducibleSnapshot(loadedV2), true);
  assert.equal(loadedV1.kind, 'summary');
  assert.equal(loadedV1.snapshotVersion, 1);
  assert.equal(isReproducibleSnapshot(loadedV1), false);
  assert.throws(() => rerunReproducibleSnapshot(loadedV1), /summary-only/);
});

test('M1.3.1-J: A/B comparison flags all methodological incompatibilities as exploratoryOnly and guards invalid/near-zero % deltas', () => {
  const fdn = PRESETS.find((p) => p.id === 'fdn-reverb')!;
  const resA = runAcousticAnalysis(
    { nodes: fdn.nodes as any, edges: fdn.edges as any, presetName: fdn.name },
    { sampleRate: 48000, durationSec: 1.5, limiterMode: 'off', spectralMode: 'full', memoryProfile: 'flexible' },
  );
  const resB = runAcousticAnalysis(
    { nodes: fdn.nodes as any, edges: fdn.edges as any, presetName: fdn.name },
    { sampleRate: 44100, durationSec: 2.0, limiterMode: 'on', spectralMode: 'preview', memoryProfile: 'compact' },
  );

  const snapA = createAnalysisSnapshot(resA, 'A');
  const snapB = createAnalysisSnapshot(resB, 'B');
  const cmp = compareAnalysisSnapshots(snapA, snapB);

  assert.equal(cmp.compatible, false);
  assert.equal(cmp.exploratoryOnly, true);
  assert.ok(cmp.compatibilityWarnings.some((w) => w.includes('Sample rate')));
  assert.ok(cmp.compatibilityWarnings.some((w) => w.includes('Limiter mode')));
  assert.ok(cmp.compatibilityWarnings.some((w) => w.includes('System classification')));
  assert.ok(cmp.compatibilityWarnings.some((w) => w.includes('Spectral coverage mode')));
  assert.ok(cmp.compatibilityWarnings.some((w) => w.includes('Memory profile')));

  // dB and correlation metrics must NOT report misleading percentage deltas
  const c50Delta = cmp.deltas.find((d) => d.label === 'C50 (L)');
  const corrDelta = cmp.deltas.find((d) => d.label === 'L/R Correlation (Global)');
  assert.equal(c50Delta?.deltaPct, null);
  assert.equal(corrDelta?.deltaPct, null);

  // Invalid snapshot suppresses comparable deltas
  const invalidSnap = JSON.parse(JSON.stringify(snapB));
  invalidSnap.diagnostics.measurementValidity = 'invalid';
  const invalidCmp = compareAnalysisSnapshots(snapA, invalidSnap);
  assert.equal(invalidCmp.compatible, false);
  assert.ok(invalidCmp.compatibilityWarnings.some((w) => w.includes('INVALID')));
  assert.ok(invalidCmp.deltas.every((d) => d.comparable === false));
});

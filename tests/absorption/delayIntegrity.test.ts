import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStereoFdnLayout } from '../../src/dsp/fdn/topology/stereoFdnLayout';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { prepareCausalPlan } from '../../src/dsp/executor/preparation/preparePlan';
import { designFdnAbsorption, computePerLineBroadbandGain } from '../../src/dsp/absorption';

function buildMinimalStereoFdnVisualGraph(extraParams: Record<string, unknown> = {}) {
  const rawParams: Record<string, unknown> = {
    dimension: 4,
    minDelayMs: 17.0,
    maxDelayMs: 43.0,
    delayStrategy: 2,
    sizeScale: 1.0,
    customDelaysMs: [],
    matrixFamily: 0,
    injectionFamily: 0,
    extractionFamily: 0,
    coupling: 0,
    absorptionMode: 1, // BROADBAND_RT60
    absorptionTopology: 0,
    rt60Sec: 2.5,
    hfDecayRatio: 0.5,
    lfDecayRatio: 1.1,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3500,
    wetMix: 1.0,
    dryMix: 0.0,
    ...extraParams,
  };
  const wrappedParams: Record<string, { value: unknown }> = {};
  for (const [k, v] of Object.entries(rawParams)) {
    wrappedParams[k] = { value: v };
  }
  return {
    nodes: [
      { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: { label: 'In', params: {} } },
      {
        id: 'fdn',
        type: 'stereoFdn',
        position: { x: 200, y: 0 },
        data: { label: 'FDN', params: wrappedParams },
      },
      { id: 'out', type: 'audioOut', position: { x: 400, y: 0 }, data: { label: 'Out', params: { gain: { value: 1.0 }, limiter: { value: 0 } } } },
    ],
    edges: [
      { id: 'e1', source: 'in', sourceHandle: 'out-1', target: 'fdn', targetHandle: 'in-1' },
      { id: 'e2', source: 'fdn', sourceHandle: 'out-1', target: 'out', targetHandle: 'in-1' },
    ],
  };
}

test('M3.3.0-A: customDelaysMs is preserved verbatim (never discarded by layout resolver)', () => {
  const custom = [19.5, 29.25, 37.75, 47.0];
  const layout = resolveStereoFdnLayout(
    {
      dimension: 4,
      customDelaysMs: custom,
      sizeScale: 1.0,
      absorptionMode: 1,
      rt60Sec: 2.0,
    },
    48000,
    'compact',
  );
  assert.equal(layout.usedCustomDelays, true);
  assert.equal(layout.effectiveDelaysSamples.length, 4);
  for (let i = 0; i < 4; i++) {
    const expected = Math.round((custom[i] / 1000) * 48000);
    assert.equal(
      layout.effectiveDelaysSamples[i],
      expected,
      `Line ${i} effective delay must match customDelaysMs[${i}]`,
    );
  }
});

test('M3.3.0-A: sizeScale scales effective delays deterministically without mutating requested base delays', () => {
  const custom = [20.0, 30.0, 40.0, 50.0];
  const layoutBase = resolveStereoFdnLayout(
    { dimension: 4, customDelaysMs: custom, sizeScale: 1.0 },
    48000,
    'flexible',
  );
  const layoutScaled = resolveStereoFdnLayout(
    { dimension: 4, customDelaysMs: custom, sizeScale: 1.5 },
    48000,
    'flexible',
  );
  for (let i = 0; i < 4; i++) {
    assert.equal(layoutScaled.effectiveDelaysSamples[i], Math.round(layoutBase.effectiveDelaysSamples[i] * 1.5));
  }
});

test('M3.3 Core Invariant: Compact vs Flexible memory profile NEVER alters effective m_i or per-line g_i', () => {
  const custom = [17.3, 23.9, 31.7, 43.1];
  const g = buildMinimalStereoFdnVisualGraph({
    customDelaysMs: custom,
    absorptionMode: 2, // DUAL_BAND_RT60
    absorptionTopology: 0, // firstOrderShelf
    rt60Sec: 2.4,
    hfDecayRatio: 0.45,
    hfCrossoverHz: 3200,
  });

  const cCompact = compileVisualGraph(g.nodes, g.edges, {}, {
    sampleRate: 48000,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const cFlex = compileVisualGraph(g.nodes, g.edges, {}, {
    sampleRate: 48000,
    memoryProfile: 'flexible',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.equal(cCompact.ok, true);
  assert.equal(cFlex.ok, true);

  const pCompact = prepareCausalPlan(cCompact.ir!);
  const pFlex = prepareCausalPlan(cFlex.ir!);
  assert.equal(pCompact.ok, true);
  assert.equal(pFlex.ok, true);
  const dCompact = pCompact.plan!.nodes.find((n) => n.nodeId === 'fdn')!.stereoFdn!;
  const dFlex = pFlex.plan!.nodes.find((n) => n.nodeId === 'fdn')!.stereoFdn!;

  let totalCapCompact = 0;
  let totalCapFlex = 0;
  for (let i = 0; i < 4; i++) {
    totalCapCompact += dCompact.lineCaps[i];
    totalCapFlex += dFlex.lineCaps[i];
    assert.equal(
      dCompact.lineDelays[i],
      dFlex.lineDelays[i],
      `Effective delay m_${i} must be identical across Compact and Flexible`,
    );
    assert.equal(dCompact.absG[i], dFlex.absG[i]);
    assert.equal(dCompact.s1_b0[i], dFlex.s1_b0[i]);
    assert.equal(dCompact.s1_b1[i], dFlex.s1_b1[i]);
    assert.equal(dCompact.s1_a1[i], dFlex.s1_a1[i]);
    const expectedG = computePerLineBroadbandGain(dCompact.lineDelays[i], 48000, 2.4);
    assert.ok(Math.abs(dCompact.absG[i] - expectedG) < 1e-12);
  }
  assert.ok(
    totalCapFlex > totalCapCompact,
    `Expected Flexible capacity (${totalCapFlex}) > Compact capacity (${totalCapCompact})`,
  );
});

test('M3.3.0-B: Invalid customDelaysMs and invalid matrix dimensions are strictly rejected by compiler (no silent fallback)', () => {
  // Wrong customDelaysMs length (3 instead of 4)
  const badLen = buildMinimalStereoFdnVisualGraph({ customDelaysMs: [15, 25, 35] });
  assert.equal(
    compileVisualGraph(badLen.nodes, badLen.edges, {}, {
      sampleRate: 48000,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    }).ok,
    false,
    'Compiler must reject wrong customDelaysMs length',
  );

  // Negative customDelaysMs
  const badNeg = buildMinimalStereoFdnVisualGraph({ customDelaysMs: [15, -2, 35, 45] });
  assert.equal(
    compileVisualGraph(badNeg.nodes, badNeg.edges, {}, {
      sampleRate: 48000,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    }).ok,
    false,
    'Compiler must reject negative customDelaysMs',
  );

  // Wrong matrixA dimension (3x3 for N=4)
  const badMatA = buildMinimalStereoFdnVisualGraph({
    matrixFamily: 9,
    matrixA: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
  });
  assert.equal(
    compileVisualGraph(badMatA.nodes, badMatA.edges, {}, {
      sampleRate: 48000,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    }).ok,
    false,
    'Compiler must reject wrong matrixA dimension',
  );

  // Wrong matrixB dimension (4x3 instead of 4x2)
  const badMatB = buildMinimalStereoFdnVisualGraph({
    injectionFamily: 5,
    matrixB: [
      [1, 0, 0],
      [0, 1, 0],
      [1, 0, 0],
      [0, 1, 0],
    ],
  });
  assert.equal(
    compileVisualGraph(badMatB.nodes, badMatB.edges, {}, {
      sampleRate: 48000,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    }).ok,
    false,
    'Compiler must reject wrong matrixB dimension',
  );
});

test('M3.3 Absorption design matches exact delay vector m_i across 44.1 / 48 / 96 kHz', () => {
  for (const fs of [44100, 48000, 96000]) {
    const delaysMs = [19, 27, 37, 47];
    const m = delaysMs.map((ms) => Math.round((ms / 1000) * fs));
    const design = designFdnAbsorption(m, fs, {
      mode: 'THREE_BAND_RT60',
      topology: 'firstOrderShelf',
      rt60Sec: 2.0,
      hfDecayRatio: 0.4,
      lfDecayRatio: 1.25,
      lfCrossoverHz: 250,
      hfCrossoverHz: 3500,
    });
    assert.equal(design.allFinite, true);
    assert.equal(design.allPolesInsideUnitCircle, true);
    assert.equal(design.allLinesStrictlyPassive, true);
    for (let i = 0; i < 4; i++) {
      assert.equal(design.lines[i].effectiveDelaySamples, m[i]);
      assert.ok(Math.abs(design.lines[i].effectiveDelaySec - m[i] / fs) < 1e-12);
    }
  }
});

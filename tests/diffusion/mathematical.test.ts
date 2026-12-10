import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeAnalyticalResponse,
  evalCascadeAllpassResponse,
  evalNested2AllpassResponse,
  evalNested3AllpassResponse,
  evalSchroederAllpassResponse,
  simulateCascadeAllpassRef,
  simulateNestedAllpassRef,
  computeSignalEnergy,
  computeDiffuserBankLayout,
  computeNestedAllpassLayout,
  buildExpandedDiffuserBankGraph,
  buildExpandedNested2Graph,
} from '../../src/dsp/diffusion';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { prepareCausalPlan } from '../../src/dsp/executor/preparation/preparePlan';
import { CandlesCausalExecutor } from '../../src/dsp/executor/runtime/causalExecutor';
import { NODE_TYPES } from '../../src/config/nodeTypes';

function renderVisualCausal(nodes: any[], edges: any[], sampleRate: number, totalSamples: number) {
  const c = compileVisualGraph(nodes, edges, {}, {
    sampleRate,
    memoryProfile: 'flexible',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.equal(c.ok, true, `Expected compile ok: ${JSON.stringify(c.diagnostics)}`);
  const ex = new CandlesCausalExecutor();
  const p = ex.prepare(c.ir!, {
    interpolationMode: 'cubic',
    enableParamSmoothing: false,
  });
  assert.equal(p.ok, true, `Expected plan ok: ${p.diagnostics.map((d) => d.message).join('; ')}`);

  const inL = new Float32Array(totalSamples);
  const inR = new Float32Array(totalSamples);
  inL[0] = 1.0;
  inR[0] = 1.0;
  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);
  for (let off = 0; off < totalSamples; off += 128) {
    const len = Math.min(128, totalSamples - off);
    ex.processBlock(
      inL.subarray(off, off + len),
      inR.subarray(off, off + len),
      outL.subarray(off, off + len),
      outR.subarray(off, off + len),
      len,
    );
  }
  return { outL, outR };
}

test('M3.1.1 — Closed-form |H(e^jw)| = 1.0 (all-pass unit magnitude) for single, cascade, 2L & 3L nested', () => {
  const single = analyzeAnalyticalResponse((w) => evalSchroederAllpassResponse(w, 251, 0.7), 1024);
  assert.ok(single.maxMagnitudeDeviation < 1e-12, `Single AP mag error ${single.maxMagnitudeDeviation}`);

  const cascade = analyzeAnalyticalResponse(
    (w) => evalCascadeAllpassResponse(w, [149, 251, 419, 673], [0.68, -0.68, 0.68, -0.68]),
    1024,
  );
  assert.ok(cascade.maxMagnitudeDeviation < 1e-11, `Cascade AP mag error ${cascade.maxMagnitudeDeviation}`);

  const nest2 = analyzeAnalyticalResponse(
    (w) => evalNested2AllpassResponse(w, 673, 0.65, 197, 0.68),
    1024,
  );
  assert.ok(nest2.maxMagnitudeDeviation < 1e-11, `Nested 2L mag error ${nest2.maxMagnitudeDeviation}`);

  const nest3 = analyzeAnalyticalResponse(
    (w) => evalNested3AllpassResponse(w, 757, 0.62, 367, 0.58, 197, 0.66),
    1024,
  );
  assert.ok(nest3.maxMagnitudeDeviation < 1e-11, `Nested 3L mag error ${nest3.maxMagnitudeDeviation}`);
});

test('M3.1.4 & M3.1.7 — Specialized causal `diffuserBank` matches float64 reference AND expanded primitive graph', () => {
  const sampleRate = 48000;
  const totalSamples = 24000;
  const params = {
    stages: 4,
    strategy: 2, // primeOriented
    minDelayMs: 3.1,
    maxDelayMs: 17.9,
    gain: 0.68,
    pattern: 2, // alternating
    seed: 1337,
    stereoSpread: 0.0,
  };

  const layout = computeDiffuserBankLayout(params, sampleRate);
  const gains = layout.stageMults.map((m) => m * params.gain);

  // 1. Float64 reference
  const imp = new Float64Array(totalSamples);
  imp[0] = 1.0;
  const ref = simulateCascadeAllpassRef(imp, layout.stageLenL, gains);
  const refEnergy = computeSignalEnergy(ref);
  assert.ok(Math.abs(refEnergy - 1.0) < 1e-3, `All-pass impulse energy must conserve ~1.0, got ${refEnergy}`);

  // 2. Specialized causal `diffuserBank` node
  const specDef = JSON.parse(JSON.stringify(NODE_TYPES.diffuserBank));
  for (const [k, v] of Object.entries(params)) {
    specDef.params[k].value = v;
  }
  const specNodes = [
    { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: JSON.parse(JSON.stringify(NODE_TYPES.audioIn)) },
    { id: 'db', type: 'diffuserBank', position: { x: 200, y: 0 }, data: specDef },
    { id: 'out', type: 'audioOut', position: { x: 400, y: 0 }, data: { ...JSON.parse(JSON.stringify(NODE_TYPES.audioOut)), params: { gain: { value: 1 }, limiter: { value: 0 } } } },
  ];
  const specEdges = [
    { id: 'e1', source: 'in', target: 'db', sourceHandle: 'out', targetHandle: 'in' },
    { id: 'e2', source: 'db', target: 'out', sourceHandle: 'out', targetHandle: 'in' },
  ];
  const specialized = renderVisualCausal(specNodes, specEdges, sampleRate, totalSamples);

  let maxErrVsRef = 0;
  for (let i = 0; i < totalSamples; i++) {
    const err = Math.abs(specialized.outL[i] - ref[i]);
    if (err > maxErrVsRef) maxErrVsRef = err;
  }
  assert.ok(maxErrVsRef < 2e-5, `Specialized diffuserBank must match float64 ref (<2e-5), got ${maxErrVsRef}`);

  // 3. Expanded primitive `allpass` chain equivalence
  const expanded = buildExpandedDiffuserBankGraph({
    stages: 4,
    sampleRate,
    strategy: 'primeOriented',
    minDelayMs: 3.1,
    maxDelayMs: 17.9,
    seed: 1337,
    pattern: 'alternating',
    baseGain: 0.68,
  });
  const expOut = renderVisualCausal(expanded.nodes, expanded.edges, sampleRate, totalSamples);
  let maxErrVsExpanded = 0;
  for (let i = 0; i < totalSamples; i++) {
    const err = Math.abs(specialized.outL[i] - expOut.outL[i]);
    if (err > maxErrVsExpanded) maxErrVsExpanded = err;
  }
  assert.ok(maxErrVsExpanded < 5e-4, `Specialized diffuserBank vs expanded allpass chain max err ${maxErrVsExpanded}`);
});

test('M3.1.8 & M3.1.9 — Specialized causal `nestedAllpass` (2L & 3L) matches float64 reference & expanded graph', () => {
  const sampleRate = 48000;
  const totalSamples = 24000;

  for (const levels of [2, 3] as const) {
    const nParams = {
      levels,
      outerDelayMs: 14.3,
      outerGain: 0.65,
      midDelayMs: 7.7,
      midGain: 0.58,
      innerDelayMs: 4.1,
      innerGain: 0.68,
    };
    const lay = computeNestedAllpassLayout(nParams, sampleRate);
    const imp = new Float64Array(totalSamples);
    imp[0] = 1.0;
    const levelSpecs =
      levels === 3
        ? [
            { delaySamples: lay.lenOut, gain: nParams.outerGain },
            { delaySamples: lay.lenMid, gain: nParams.midGain },
            { delaySamples: lay.lenIn, gain: nParams.innerGain },
          ]
        : [
            { delaySamples: lay.lenOut, gain: nParams.outerGain },
            { delaySamples: lay.lenIn, gain: nParams.innerGain },
          ];
    const ref = simulateNestedAllpassRef(imp, levelSpecs);
    const refEnergy = computeSignalEnergy(ref);
    assert.ok(Math.abs(refEnergy - 1.0) < 1e-3, `Nested ${levels}L energy ~1.0, got ${refEnergy}`);

    const nDef = JSON.parse(JSON.stringify(NODE_TYPES.nestedAllpass));
    for (const [k, v] of Object.entries(nParams)) nDef.params[k].value = v;
    const nodes = [
      { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: JSON.parse(JSON.stringify(NODE_TYPES.audioIn)) },
      { id: 'na', type: 'nestedAllpass', position: { x: 200, y: 0 }, data: nDef },
      { id: 'out', type: 'audioOut', position: { x: 400, y: 0 }, data: { ...JSON.parse(JSON.stringify(NODE_TYPES.audioOut)), params: { gain: { value: 1 }, limiter: { value: 0 } } } },
    ];
    const edges = [
      { id: 'e1', source: 'in', target: 'na', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'e2', source: 'na', target: 'out', sourceHandle: 'out', targetHandle: 'in' },
    ];
    const specialized = renderVisualCausal(nodes, edges, sampleRate, totalSamples);

    let maxErr = 0;
    for (let i = 0; i < totalSamples; i++) {
      const err = Math.abs(specialized.outL[i] - ref[i]);
      if (err > maxErr) maxErr = err;
    }
    assert.ok(maxErr < 2e-5, `Nested ${levels}L specialized vs float64 ref max err ${maxErr}`);

    // Verify expanded causal 2-level nested graph also compiles & matches
    if (levels === 2) {
      const expanded = buildExpandedNested2Graph({
        sampleRate,
        outerDelayMs: nParams.outerDelayMs,
        outerGain: nParams.outerGain,
        innerDelayMs: nParams.innerDelayMs,
        innerGain: nParams.innerGain,
      });
      const expRes = renderVisualCausal(expanded.nodes, expanded.edges, sampleRate, totalSamples);
      let maxExpErr = 0;
      for (let i = 0; i < totalSamples; i++) {
        const err = Math.abs(specialized.outL[i] - expRes.outL[i]);
        if (err > maxExpErr) maxExpErr = err;
      }
      assert.ok(maxExpErr < 2e-4, `Nested 2L specialized vs expanded primitive graph max err ${maxExpErr}`);
    }
  }
});

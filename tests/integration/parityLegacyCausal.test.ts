/**
 * M2.3.0-E & M2.3.11 — Legacy vs Causal Mathematical Parity & Headless vs Worklet Parity Suite
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createDspKernelModule } from '../../src/dsp/runtime/reverbKernel.js';
import { compileAndPrepareCausalExecutor } from '../../src/dsp/executor';
import { compileDspGraph } from '../../src/dsp/compiler';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { DualEngineProcessorCore } from '../../src/audio/dualEngineProcessorCore';
import { RUNTIME_PROTOCOL_VERSION } from '../../src/audio/protocol';
import { NODE_TYPES } from '../../src/config/nodeTypes';
import { PRESETS } from '../../src/config/presets';

const { ReverbDspKernel } = createDspKernelModule();

function makeNode(id: string, type: string, paramOverrides: Record<string, any> = {}) {
  const def = (NODE_TYPES as any)[type];
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(paramOverrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return { id, type, position: { x: 0, y: 0 }, data: { ...def, params } };
}

function makeSinglePrimitiveNormalized(
  type: string,
  paramOverrides: Record<string, any>,
  sourceHandle = 'out',
  targetHandle = 'in-1',
) {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('u1', type, paramOverrides),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    { id: 'e1', source: 'in', target: 'u1', sourceHandle: 'out', targetHandle, data: { sourceChannel: 'both', targetChannel: 'both' } },
    { id: 'e2', source: 'u1', target: 'out', sourceHandle, targetHandle: 'in-1', data: { sourceChannel: 'both', targetChannel: 'both' } },
  ];
  const norm = normalizeDspGraph(nodes as any, edges as any, {});
  assert.equal(norm.hasErrors, false, norm.diagnostics.map((d) => d.message).join('; '));
  return norm.graph;
}

function measureAlignedDiff(
  type: string,
  paramOverrides: Record<string, any>,
  numSamples: number,
  options: {
    interpolationMode?: 'linear' | 'cubic';
    inputFn?: (i: number) => [number, number];
    sourceHandle?: string;
    targetHandle?: string;
  } = {},
) {
  const sampleRate = 48000;
  const g = makeSinglePrimitiveNormalized(
    type,
    paramOverrides,
    options.sourceHandle ?? 'out',
    options.targetHandle ?? 'in-1',
  );
  const legacy = new ReverbDspKernel({
    sampleRate,
    memoryProfile: 'flexible',
    interpolationMode: options.interpolationMode ?? 'cubic',
    enableParamSmoothing: false,
  });
  legacy.setGraph(g, sampleRate, { resetState: true });

  const prep = compileAndPrepareCausalExecutor(
    g,
    { sampleRate, memoryProfile: 'flexible' },
    { interpolationMode: options.interpolationMode ?? 'cubic', enableParamSmoothing: false },
  );
  assert.ok(prep.ok && prep.executor, `Failed to compile/prepare ${type}`);

  const inL = new Float32Array(numSamples);
  const inR = new Float32Array(numSamples);
  for (let i = 0; i < numSamples; i++) {
    if (options.inputFn) {
      const [l, r] = options.inputFn(i);
      inL[i] = l;
      inR[i] = r;
    } else if (i === 0) {
      inL[i] = 1.0;
      inR[i] = 0.7;
    }
  }

  const legL = new Float32Array(numSamples);
  const legR = new Float32Array(numSamples);
  const cauL = new Float32Array(numSamples);
  const cauR = new Float32Array(numSamples);

  legacy.processBlock(inL, inR, legL, legR, numSamples);
  prep.executor.processBlock(inL, inR, cauL, cauR, numSamples);
  prep.executor.dispose();

  let bestShift = 0;
  let bestMaxDiff = Number.POSITIVE_INFINITY;
  for (let shift = 0; shift <= 6; shift++) {
    let maxDiff = 0;
    for (let i = 0; i < numSamples - shift; i++) {
      const d = Math.max(Math.abs(legL[i + shift] - cauL[i]), Math.abs(legR[i + shift] - cauR[i]));
      if (d > maxDiff) maxDiff = d;
    }
    if (maxDiff < bestMaxDiff) {
      bestMaxDiff = maxDiff;
      bestShift = shift;
    }
  }
  return { bestShift, bestMaxDiff };
}

test('M2.3.0-E: isolated mathematical parity between frozen ReverbDspKernel and CandlesCausalExecutor', () => {
  const sineInput = (i: number): [number, number] => [
    0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000),
    0.4 * Math.cos((2 * Math.PI * 330 * i) / 48000),
  ];

  const cases: Array<{
    name: string;
    type: string;
    params: Record<string, any>;
    tol: number;
    interp?: 'linear' | 'cubic';
    inputFn?: (i: number) => [number, number];
    sourceHandle?: string;
    targetHandle?: string;
  }> = [
    { name: 'delay (cubic, fractional 12.37ms)', type: 'delay', params: { delayMs: 12.37, feedback: 0 }, tol: 1e-6, interp: 'cubic' },
    { name: 'delay (linear, fractional 12.37ms)', type: 'delay', params: { delayMs: 12.37, feedback: 0 }, tol: 1e-6, interp: 'linear' },
    { name: 'lpf (cutoff 1800 Hz)', type: 'lpf', params: { cutoff: 1800 }, tol: 1e-6 },
    { name: 'hpf (cutoff 450 Hz)', type: 'hpf', params: { cutoff: 450 }, tol: 1e-6 },
    { name: 'damping (cutoff 2500 Hz)', type: 'damping', params: { cutoff: 2500 }, tol: 1e-6 },
    { name: 'biquad (lowpass)', type: 'biquad', params: { filterType: 0, freq: 1400, q: 1.5, gain: 0 }, tol: 1e-6 },
    { name: 'biquad (peaking)', type: 'biquad', params: { filterType: 3, freq: 1200, q: 2.0, gain: 6 }, tol: 1e-6 },
    { name: 'allpass (15ms, gain 0.65)', type: 'allpass', params: { delayMs: 15, gain: 0.65 }, tol: 1e-6 },
    { name: 'comb (20ms, feedback 0.72)', type: 'comb', params: { delayMs: 20, feedback: 0.72, damping: 0.2 }, tol: 1e-6 },
    { name: 'clamp (tanh)', type: 'clamp', params: { mode: 1, drive: 2.5, threshold: 0.8 }, tol: 1e-6, inputFn: sineInput },
    { name: 'tremolo (3.5 Hz, depth 0.6)', type: 'tremolo', params: { rate: 3.5, depth: 0.6, stereoPhase: 90 }, tol: 1e-4, inputFn: sineInput },
    { name: 'chorus (0.8 Hz, depth 3ms, mix 0.5)', type: 'chorus', params: { rate: 0.8, depth: 3.0, mix: 0.5 }, tol: 2e-3, inputFn: sineInput },
    { name: 'phaser (0.5 Hz, depth 0.7, feedback 0.4)', type: 'phaser', params: { rate: 0.5, depth: 0.7, feedback: 0.4, mix: 0.5 }, tol: 2e-3, inputFn: sineInput },
    { name: 'pitchShift (+12 st, mix 0.8)', type: 'pitchShift', params: { semitones: 12, mix: 0.8, windowMs: 40 }, tol: 0.03, inputFn: sineInput },
    { name: 'envelope (10ms attack, 50ms release)', type: 'envelope', params: { attack: 10, release: 50 }, tol: 1e-6, inputFn: sineInput },
    { name: 'fdn4 standalone (out-1)', type: 'fdn4', params: { decay: 0.75 }, tol: 1e-6, sourceHandle: 'out-1', targetHandle: 'in-1' },
    { name: 'fdn8 standalone (out-1)', type: 'fdn8', params: { decay: 0.75 }, tol: 1e-6, sourceHandle: 'out-1', targetHandle: 'in-1' },
  ];

  for (const c of cases) {
    const { bestShift, bestMaxDiff } = measureAlignedDiff(c.type, c.params, 2048, {
      interpolationMode: c.interp ?? 'cubic',
      inputFn: c.inputFn,
      sourceHandle: c.sourceHandle,
      targetHandle: c.targetHandle,
    });
    assert.ok(
      bestMaxDiff <= c.tol,
      `Parity mismatch on ${c.name}: bestShift=${bestShift}, maxDiff=${bestMaxDiff} > tol=${c.tol}`,
    );
  }
});

test('M2.3.11: Headless executor vs DualEngineProcessorCore Worklet core achieve bit-exact parity (maxAbsDiff === 0) across all 9 presets', () => {
  const sampleRate = 48000;
  const numQuanta = 8;
  const totalSamples = numQuanta * 128;

  for (const preset of PRESETS) {
    const normalized = normalizeDspGraph(preset.nodes as any, preset.edges as any, {});
    assert.equal(normalized.hasErrors, false);
    const compiled = compileDspGraph(normalized.graph, { sampleRate, memoryProfile: 'flexible' });
    assert.ok(compiled.ok && compiled.ir);

    const headlessCausal = compileAndPrepareCausalExecutor(
      normalized.graph,
      { sampleRate, memoryProfile: 'flexible' },
      { interpolationMode: 'cubic', enableParamSmoothing: true },
    );
    assert.ok(headlessCausal.ok && headlessCausal.executor);

    const coreCausal = new DualEngineProcessorCore({ sampleRate, onPostMessage: () => {} });
    coreCausal.handleMessage({
      type: 'PREPARE_PLAN',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: 1,
      graphRevision: 1,
      planRevision: 1,
      engineType: 'causal_topological_v1',
      ir: compiled.ir,
      options: { transitionStrategy: 'state_preserving_swap', enableParamSmoothing: true },
      autoActivate: true,
    });

    const inL = new Float32Array(totalSamples);
    const inR = new Float32Array(totalSamples);
    inL[0] = 1.0;
    inR[0] = 1.0;

    const hlOutL = new Float32Array(totalSamples);
    const hlOutR = new Float32Array(totalSamples);
    headlessCausal.executor.processBlock(inL, inR, hlOutL, hlOutR, totalSamples);
    headlessCausal.executor.dispose();

    const wkOutL = new Float32Array(totalSamples);
    const wkOutR = new Float32Array(totalSamples);
    for (let q = 0; q < numQuanta; q++) {
      const off = q * 128;
      coreCausal.processQuantum(
        inL.subarray(off, off + 128),
        inR.subarray(off, off + 128),
        wkOutL.subarray(off, off + 128),
        wkOutR.subarray(off, off + 128),
        128,
      );
    }

    let maxCausalDiff = 0;
    for (let i = 0; i < totalSamples; i++) {
      const d = Math.max(Math.abs(hlOutL[i] - wkOutL[i]), Math.abs(hlOutR[i] - wkOutR[i]));
      if (d > maxCausalDiff) maxCausalDiff = d;
    }
    assert.equal(
      maxCausalDiff,
      0,
      `Causal Headless vs Worklet core differed on "${preset.name}": maxAbsDiff=${maxCausalDiff}`,
    );

    const headlessLegacy = new ReverbDspKernel({
      sampleRate,
      memoryProfile: 'flexible',
      enableParamSmoothing: true,
    });
    headlessLegacy.setGraph(normalized.graph, sampleRate, { resetState: true });
    const legHlL = new Float32Array(totalSamples);
    const legHlR = new Float32Array(totalSamples);
    headlessLegacy.processBlock(inL, inR, legHlL, legHlR, totalSamples);

    const coreLegacy = new DualEngineProcessorCore({ sampleRate, onPostMessage: () => {} });
    coreLegacy.handleMessage({
      type: 'PREPARE_PLAN',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: 1,
      graphRevision: 1,
      planRevision: 1,
      engineType: 'legacy_jacobi_1sample',
      legacyGraph: normalized.graph,
      options: { transitionStrategy: 'state_preserving_swap', resetState: true },
      autoActivate: true,
    });
    const legWkL = new Float32Array(totalSamples);
    const legWkR = new Float32Array(totalSamples);
    for (let q = 0; q < numQuanta; q++) {
      const off = q * 128;
      coreLegacy.processQuantum(
        inL.subarray(off, off + 128),
        inR.subarray(off, off + 128),
        legWkL.subarray(off, off + 128),
        legWkR.subarray(off, off + 128),
        128,
      );
    }

    let maxLegacyDiff = 0;
    for (let i = 0; i < totalSamples; i++) {
      const d = Math.max(Math.abs(legHlL[i] - legWkL[i]), Math.abs(legHlR[i] - legWkR[i]));
      if (d > maxLegacyDiff) maxLegacyDiff = d;
    }
    assert.equal(
      maxLegacyDiff,
      0,
      `Legacy Headless vs Worklet core differed on "${preset.name}": maxAbsDiff=${maxLegacyDiff}`,
    );
  }
});

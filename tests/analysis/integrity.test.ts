/**
 * M1.3.1-A, M1.3.1-F, M1.3.1-L — Stereo Matrix Integrity, Decay/Validity Propagation & Client Cancellation
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AcousticAnalysisClient,
  COOPERATIVE_FALLBACK_MAX_DURATION_SEC,
  DEFAULT_ANALYSIS_CONFIG,
  analyzeSchroederDecay,
  exportAnalysisJson,
  exportAnalysisWav,
  runAcousticAnalysis,
} from '../../src/dsp/analysis';
import { PRESETS } from '../../src/config/presets';
import { NODE_TYPES } from '../../src/config/nodeTypes';

function makeNode(id: string, type: string, paramOverrides: Record<string, number | string> = {}, extra: Record<string, any> = {}) {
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

function makeEdge(id: string, source: string, target: string, sourceHandle = 'out', targetHandle = 'in-1', data: any = {}) {
  return {
    id,
    source,
    target,
    sourceHandle,
    targetHandle,
    data: { sourceChannel: 'both', targetChannel: 'both', ...data },
  };
}

test('M1.3.1-A: stereo-matrix preserves exact LTI superposition on linear L/R/crosstalk/delay/polarity graphs', () => {
  const sr = 48000;
  // Asymmetric LTI stereo crosstalk graph: L->L (0.8), R->R (0.6), L->R delayed 20ms (0.5), R->L inverted (-0.4)
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('gL', 'mixer', { gain1: 0.8, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('gR', 'mixer', { gain1: 0.6, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('dLR', 'delay', { delayMs: 20 }),
    makeNode('gLR', 'mixer', { gain1: 0.5, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('gRL', 'mixer', { gain1: 0.4, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('out', 'audioOut'),
  ];
  const edges = [
    makeEdge('e1', 'in', 'gL', 'out', 'in-1', { sourceChannel: 'l', targetChannel: 'l' }),
    makeEdge('e2', 'gL', 'out', 'out', 'in', { sourceChannel: 'l', targetChannel: 'l' }),
    makeEdge('e3', 'in', 'gR', 'out', 'in-1', { sourceChannel: 'r', targetChannel: 'r' }),
    makeEdge('e4', 'gR', 'out', 'out', 'in', { sourceChannel: 'r', targetChannel: 'r' }),
    makeEdge('e5', 'in', 'dLR', 'out', 'in-1', { sourceChannel: 'l', targetChannel: 'l' }),
    makeEdge('e6', 'dLR', 'gLR', 'out', 'in-1', { sourceChannel: 'l', targetChannel: 'r' }),
    makeEdge('e7', 'gLR', 'out', 'out', 'in', { sourceChannel: 'r', targetChannel: 'r' }),
    makeEdge('e8', 'in', 'gRL', 'out', 'in-1', { sourceChannel: 'r', targetChannel: 'l' }),
    makeEdge('e9', 'gRL', 'out', 'out', 'in', { sourceChannel: 'l', targetChannel: 'l' }),
  ];

  const res = runAcousticAnalysis(
    { nodes, edges, presetName: 'Asymmetric LTI Crosstalk' },
    {
      sampleRate: sr,
      durationSec: 0.25,
      channelMode: 'stereo-matrix',
      limiterMode: 'off',
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );

  assert.equal(res.system.classification, 'LTI');
  assert.equal(res.render.renderPassCount, 3);
  assert.equal(res.render.primaryResponseMethod, 'simultaneous_capture');
  assert.ok(res.render.transferMatrix);
  assert.equal(res.render.transferMatrix.interpretation, 'lti_transfer_matrix');
  assert.equal(res.render.transferMatrix.isLinearSuperpositionValid, true);
  assert.ok((res.render.transferMatrix.superpositionDifferencePeak ?? 1) < 1e-6);
  assert.ok(res.stereo.transferMatrixMetrics);
  assert.equal(res.stereo.transferMatrixMetrics.isSymmetric, false);
});

test('M1.3.1-A: stereo-matrix uses real simultaneous dual-channel capture on NONLINEAR graph (limiter/clamp) and detects superposition discrepancy', () => {
  // Mono-summed mixer into hard-clipping clamp (mode=0, threshold=0.5): simultaneous L+R (1.5 + 1.5 = 3.0)
  // saturates much harder than clamp(L) + clamp(R)!
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('sum', 'mixer', { gain1: 1.5, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('clip', 'clamp', { mode: 0, threshold: 0.5, drive: 1.0 }),
    makeNode('out', 'audioOut'),
  ];
  const edges = [
    makeEdge('e1', 'in', 'sum', 'out', 'in-1', { sourceChannel: 'l', targetChannel: 'l' }),
    makeEdge('e2', 'in', 'sum', 'out', 'in-1', { sourceChannel: 'r', targetChannel: 'l' }),
    makeEdge('e3', 'sum', 'clip', 'out', 'in-1', { sourceChannel: 'l', targetChannel: 'both' }),
    makeEdge('e4', 'clip', 'out', 'out', 'in', { sourceChannel: 'both', targetChannel: 'both' }),
  ];

  const res = runAcousticAnalysis(
    { nodes, edges, presetName: 'Nonlinear Mono-Sum Clamp' },
    {
      sampleRate: 48000,
      durationSec: 0.1,
      channelMode: 'stereo-matrix',
      limiterMode: 'off',
      excitation: { kind: 'unitImpulse', amplitude: 1.0 },
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );

  assert.equal(res.system.classification, 'NONLINEAR');
  assert.equal(res.render.primaryResponseMethod, 'simultaneous_capture');
  assert.ok(res.render.transferMatrix);
  assert.equal(res.render.transferMatrix.interpretation, 'nonlinear_channel_captures');
  assert.equal(res.render.transferMatrix.isLinearSuperpositionValid, false);

  // Actual simultaneous capture is clamped to <= 0.5, whereas naive hLL + hLR would be 0.5 + 0.5 = 1.0!
  assert.ok(res.render.peakL <= 0.5001, `Expected real simultaneous peak <= 0.5, got ${res.render.peakL}`);
  assert.ok(
    (res.render.transferMatrix.superpositionDifferencePeak ?? 0) > 0.4,
    `Expected large superposition discrepancy > 0.4, got ${res.render.transferMatrix.superpositionDifferencePeak}`,
  );
  assert.ok(res.stereo.warnings.some((w) => w.toLowerCase().includes('superposition')));
});

test('M1.3.1-A: stereo-matrix with stereo cross-coupling into audioOut tanh limiter (limiterMode=on) differs from naive sum and aggregates 3 passes', () => {
  // StereoWidth (M/S coupling) feeding audioOut tanh limiter causes L and R to interact nonlinearly!
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('sw', 'stereoWidth', { width: 0.4 }),
    makeNode('out', 'audioOut', { gain: 1.0, limiter: 1 }),
  ];
  const edges = [
    makeEdge('e1', 'in', 'sw', 'out', 'in-1'),
    makeEdge('e2', 'sw', 'out', 'out', 'in'),
  ];
  const res = runAcousticAnalysis(
    { nodes, edges, presetName: 'Stereo-Coupled Limiter' },
    {
      sampleRate: 48000,
      durationSec: 0.25,
      channelMode: 'stereo-matrix',
      limiterMode: 'on',
      excitation: { kind: 'scaledImpulse', amplitude: 2.5 },
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );

  assert.equal(res.system.classification, 'NONLINEAR');
  assert.equal(res.render.renderPassCount, 3);
  assert.equal(res.render.passSummaries.length, 3);
  assert.equal(res.render.primaryResponseMethod, 'simultaneous_capture');
  assert.ok(res.render.transferMatrix);
  assert.equal(res.render.transferMatrix.interpretation, 'nonlinear_channel_captures');
  assert.ok(
    (res.render.transferMatrix.superpositionDifferencePeak ?? 0) > 0.05,
    'Expected stereo-coupled audioOut tanh limiter to violate linear L+R superposition at amplitude 2.5',
  );
});

test('M1.3.1-F: prolonged interrupted noiseBurstSilence analyzes post-excitation decay with caveat, while continuous whiteNoise refuses conventional RT60', () => {
  const fdn = PRESETS.find((p) => p.id === 'fdn-reverb')!;

  const burstRes = runAcousticAnalysis(
    { nodes: fdn.nodes as any, edges: fdn.edges as any, presetName: fdn.name },
    {
      sampleRate: 48000,
      durationSec: 3.0,
      channelMode: 'dual-mono',
      limiterMode: 'off',
      excitation: { kind: 'noiseBurstSilence', amplitude: 0.5, activeDurationSec: 0.5, seed: 42 },
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );

  assert.equal(burstRes.decayL.origin.isProlongedExcitation, true);
  assert.equal(burstRes.decayL.origin.decayInterpretation, 'interrupted_observed_decay');
  assert.ok(burstRes.decayL.origin.decayAnalysisStartSec >= 0.49);
  assert.equal(burstRes.decayL.measurementValidity, 'valid_with_caveats');

  const contRes = runAcousticAnalysis(
    { nodes: fdn.nodes as any, edges: fdn.edges as any, presetName: fdn.name },
    {
      sampleRate: 48000,
      durationSec: 1.5,
      channelMode: 'dual-mono',
      limiterMode: 'off',
      excitation: { kind: 'whiteNoise', amplitude: 0.3, seed: 42 },
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );

  assert.equal(contRes.decayL.origin.decayInterpretation, 'continuous_excitation_not_rt60');
  assert.equal(contRes.decayL.measurementValidity, 'invalid');
  assert.equal(contRes.decayL.edt.valid, false);
  assert.equal(contRes.decayL.t20.valid, false);
  assert.equal(contRes.decayL.t30.valid, false);
  assert.equal(contRes.decayL.t20.valueSec, null);
  assert.equal(contRes.measurementValidity, 'invalid');

  // Verify validity propagates into JSON & WAV exports
  const exported = JSON.parse(exportAnalysisJson(contRes));
  assert.equal(exported.measurementValidity, 'invalid');
  const wav = exportAnalysisWav(contRes, 'float32');
  assert.ok(wav.warnings.some((w) => w.includes('INVALID')));
});

test('M1.3.1-F: Schroeder truncation audit flags residual internal delay buffer energy even when output tail appears quiet', () => {
  const sr = 48000;
  const sig = new Float32Array(sr * 1);
  // Short exponentially decaying impulse finished well before 1s (totalEnergy ~ 1200)
  for (let i = 0; i < sr; i++) {
    sig[i] = Math.exp(-i / (sr * 0.05));
  }

  const clean = analyzeSchroederDecay(sig, sr, { internalBufferResidualEnergy: 0 });
  assert.equal(clean.truncation.isTruncated, false);

  // 25.0 residual energy is ~2.1% of totalEnergy (> 0.5% truncation threshold)
  const hiddenEnergy = analyzeSchroederDecay(sig, sr, { internalBufferResidualEnergy: 25.0 });
  assert.equal(hiddenEnergy.truncation.isTruncated, true);
  assert.equal(hiddenEnergy.measurementValidity, 'valid_with_caveats');
  assert.ok(hiddenEnergy.truncation.warnings.some((w) => w.toLowerCase().includes('internal dsp delay')));

  // Runtime non-finite/recovery propagation
  const faulted = analyzeSchroederDecay(sig, sr, { runtimeRecoveryCount: 2, runtimeNonFiniteDetected: true });
  assert.equal(faulted.measurementValidity, 'invalid');
});

test('M1.3.1-L: AcousticAnalysisClient validates config, enforces 15s cooperative fallback limit, and cancels mid-run cleanly', async () => {
  const fdn = PRESETS.find((p) => p.id === 'fdn-reverb')!;
  const client = new AcousticAnalysisClient({ forceNoWorker: true });

  // 1. Invalid config rejected BEFORE execution
  await assert.rejects(
    () =>
      client.run(
        { nodes: fdn.nodes as any, edges: fdn.edges as any },
        { ...DEFAULT_ANALYSIS_CONFIG, sampleRate: -48000 },
      ),
    /Invalid AnalysisConfig/,
  );

  // 2. Duration > 15s rejected cleanly in cooperative main-thread fallback
  await assert.rejects(
    () =>
      client.run(
        { nodes: fdn.nodes as any, edges: fdn.edges as any },
        { ...DEFAULT_ANALYSIS_CONFIG, durationSec: COOPERATIVE_FALLBACK_MAX_DURATION_SEC + 5 },
      ),
    /cooperative fallback limit/,
  );

  // 3. Mid-run cancellation via AbortSignal / cancel() aborts cleanly and subsequent job succeeds
  const longPromise = client.run(
    { nodes: fdn.nodes as any, edges: fdn.edges as any, presetName: fdn.name },
    {
      ...DEFAULT_ANALYSIS_CONFIG,
      durationSec: 6.0,
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );
  setTimeout(() => client.cancel(), 5);
  await assert.rejects(longPromise, (err: any) => err?.name === 'AbortError');

  // 4. Fresh job after cancel succeeds cleanly and records fallback caveat
  const fresh = await client.run(
    { nodes: fdn.nodes as any, edges: fdn.edges as any, presetName: fdn.name },
    {
      ...DEFAULT_ANALYSIS_CONFIG,
      durationSec: 0.5,
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );
  assert.equal(fresh.render.faultCount, 0);
  assert.ok(fresh.warnings.some((w) => w.toLowerCase().includes('cooperative')));
});

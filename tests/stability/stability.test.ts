import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS } from '../../src/config/presets';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { classifyEnergyTrajectory } from '../../src/dsp/diagnostics/energyMonitor';
import { audioEngine } from '../../src/audio/AudioEngine';
import { createHeadlessKernel, makeEdge, makeNode } from '../helpers/harness';
import { allFinite, impulse, peakAmplitude, seededNoise, sine } from '../helpers/signals';

function getPresetWithLimiterOff(presetId: string) {
  const preset = PRESETS.find((p) => p.id === presetId)!;
  assert.ok(preset, `Preset ${presetId} not found`);
  const nodes = (preset.nodes as any[]).map((n) =>
    n.type === 'audioOut'
      ? {
          ...n,
          data: {
            ...n.data,
            params: {
              ...(n.data?.params || {}),
              limiter: { value: 0, min: 0, max: 1, step: 1, label: 'Limiter' },
            },
          },
        }
      : n,
  );
  const norm = normalizeDspGraph(nodes, preset.edges as any[]);
  assert.equal(norm.hasErrors, false);
  return norm.graph;
}

function runStabilityRun(
  graph: any,
  input: Float32Array,
  sr = 48000,
  windowSec = 0.25,
) {
  const kernel = createHeadlessKernel(sr, { telemetryMode: 'diagnostic', enableParamSmoothing: false });
  kernel.setGraph(graph, sr, { resetState: true });

  const total = input.length;
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);
  const winSamples = Math.max(128, Math.round(sr * windowSec));
  const numWindows = Math.ceil(total / winSamples);
  const windowEnergies = new Array<number>(numWindows).fill(0);

  for (let off = 0; off < total; off += 128) {
    const cnt = Math.min(128, total - off);
    kernel.processBlock(
      input.subarray(off, off + cnt),
      input.subarray(off, off + cnt),
      outL.subarray(off, off + cnt),
      outR.subarray(off, off + cnt),
      cnt,
    );
    for (let i = 0; i < cnt; i++) {
      const idx = off + i;
      const wIdx = Math.min(numWindows - 1, Math.floor(idx / winSamples));
      const v = outL[idx];
      if (Number.isFinite(v)) windowEnergies[wIdx] += v * v;
    }
  }

  return {
    outL,
    outR,
    windowEnergies,
    finite: allFinite(outL) && allFinite(outR),
    peakL: peakAmplitude(outL),
    faults: kernel.totalFaultCount,
    telemetry: kernel.getTelemetrySnapshot(),
  };
}

test('Stability (limiter OFF): all 9 built-in presets remain globally stable on 4s impulse & noise-burst + silence', () => {
  const sr = 48000;
  const dur = 4;
  const impSig = impulse(sr * dur, 0, 0.5);
  const noiseBurst = new Float32Array(sr * dur);
  noiseBurst.set(seededNoise(Math.round(sr * 0.5), 0x13579bdf, 0.15), 0);

  for (const preset of PRESETS) {
    const graph = getPresetWithLimiterOff(preset.id);

    // 1. Impulse + silence
    const impRun = runStabilityRun(graph, impSig, sr, 0.25);
    assert.equal(impRun.finite, true, `${preset.name} produced non-finite output on impulse (limiter OFF)`);
    assert.equal(impRun.faults, 0, `${preset.name} logged ${impRun.faults} runtime faults on impulse`);
    assert.ok(impRun.peakL < 20, `${preset.name} excessive impulse peak=${impRun.peakL}`);
    const impClass = classifyEnergyTrajectory(impRun.windowEnergies, 2, impRun.faults > 0, false);
    assert.equal(
      impClass.isUnstable,
      false,
      `${preset.name} flagged unstable on impulse: ${impClass.classification} (${impClass.reason})`,
    );

    // 2. Noise burst (0.5s) + silence (3.5s)
    const noiseRun = runStabilityRun(graph, noiseBurst, sr, 0.25);
    assert.equal(noiseRun.finite, true, `${preset.name} non-finite on noise burst`);
    assert.equal(noiseRun.faults, 0, `${preset.name} faults on noise burst`);
    const noiseClass = classifyEnergyTrajectory(noiseRun.windowEnergies, 3, noiseRun.faults > 0, false);
    assert.equal(
      noiseClass.isUnstable,
      false,
      `${preset.name} flagged unstable on noise burst: ${noiseClass.classification} (${noiseClass.reason})`,
    );
  }
});

test('Stability canary: intentionally unstable amplifying FDN (decay=1.2, limiter OFF) MUST be detected as diverging', () => {
  const sr = 48000;
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('d1', 'delay', { delayMs: 23 }),
    makeNode('d2', 'delay', { delayMs: 29 }),
    makeNode('d3', 'delay', { delayMs: 31 }),
    makeNode('d4', 'delay', { delayMs: 37 }),
    makeNode('fdn', 'fdn4', { decay: 1.2 }), // spectral norm 1.2 > 1.0 -> guaranteed exponential blow-up!
    makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
  ];
  const edges = [
    makeEdge('ei1', 'in', 'd1', 'out', 'in-1'),
    makeEdge('ed1', 'd1', 'fdn', 'out', 'in-1'),
    makeEdge('ed2', 'd2', 'fdn', 'out', 'in-2'),
    makeEdge('ed3', 'd3', 'fdn', 'out', 'in-3'),
    makeEdge('ed4', 'd4', 'fdn', 'out', 'in-4'),
    makeEdge('ef1', 'fdn', 'd1', 'out-1', 'in-1'),
    makeEdge('ef2', 'fdn', 'd2', 'out-2', 'in-1'),
    makeEdge('ef3', 'fdn', 'd3', 'out-3', 'in-1'),
    makeEdge('ef4', 'fdn', 'd4', 'out-4', 'in-1'),
    makeEdge('eo', 'fdn', 'out', 'out-1', 'in'),
  ];
  const norm = normalizeDspGraph(nodes, edges);
  const run = runStabilityRun(norm.graph, impulse(sr * 3, 0, 0.01), sr, 0.25);

  // Either energy trajectory detects exponential divergence OR numerical overflow guard triggers fault recovery
  const cls = classifyEnergyTrajectory(run.windowEnergies, 1, run.faults > 0, false);
  assert.equal(
    cls.isUnstable,
    true,
    `Canary unstable FDN MUST be flagged unstable! Got ${cls.classification} (${cls.reason})`,
  );
  // And even during deliberate divergence, final output stays strictly finite thanks to overflow protection!
  assert.equal(run.finite, true);
});

test('Deterministic AudioEngine.analyzeIR(): bit-exact across repeated runs, stereo channels, and disableLimiter option', async () => {
  const fdn4 = PRESETS.find((p) => p.id === 'fdn-reverb')!;
  const r1 = await audioEngine.analyzeIR(fdn4.nodes as any, fdn4.edges as any, 1.0, {}, {
    sampleRate: 48000,
    disableLimiter: true,
  });
  const r2 = await audioEngine.analyzeIR(fdn4.nodes as any, fdn4.edges as any, 1.0, {}, {
    sampleRate: 48000,
    disableLimiter: true,
  });

  assert.equal(r1.sampleRate, 48000);
  assert.equal(r1.faultCount, 0);
  assert.equal(r1.channelL.length, 48000);
  assert.equal(r1.channelR.length, 48000);
  assert.deepEqual(r1.channelL, r2.channelL);
  assert.deepEqual(r1.channelR, r2.channelR);
  assert.equal(r1.rt60, r2.rt60);
  assert.ok(r1.rt60 > 0.2 && r1.rt60 < 10.0, `Expected realistic RT60 for FDN-4, got ${r1.rt60}`);
  assert.ok(Object.keys(r1.telemetry).length > 0);
});

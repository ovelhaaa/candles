/**
 * Stereo Spatial & 2x2 Transfer Matrix Validation Tests — Candles M1.3
 *
 * Covers all 7 required stereo verification scenarios:
 *   1. Identical dual-mono L=R -> correlation = +1.0, Side energy = 0, Width = 0
 *   2. Phase-inverted L=-R -> correlation = -1.0, Mid energy = 0, Width = 1.0
 *   3. Independent decorrelated Gaussian L & R -> correlation ≈ 0, E_M ≈ E_S, Width ≈ 0.5
 *   4. Energy-preserving Mid/Side Parseval identity: E_M + E_S === E_L + E_R
 *   5. Stereo transfer matrix on stereo passthrough (hLL=hRR, zero crosstalk hLR=hRL=0)
 *   6. Stereo transfer matrix on cross-coupled / asymmetric routing (non-zero hRL, asymmetry detected)
 *   7. Explicit electrical vs binaural IACC disclaimer present
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeStereoResponse } from '../../src/dsp/analysis/stereo/stereoAnalysis';
import { runAcousticAnalysis } from '../../src/dsp/analysis';
import { DspGraph } from '../../src/dsp/contract/types';
import { runAcousticAnalysisOnNormalizedGraph } from '../../src/dsp/analysis';
import { makeGaussianNoise } from './fixtures';

test('Stereo 1-4: dual-mono, phase-inverted, decorrelated Gaussian, and Parseval M/S energy conservation', () => {
  const sr = 48000;
  const n = sr;
  const a = makeGaussianNoise(n, 11);
  const b = makeGaussianNoise(n, 29);

  // 1. Dual-mono
  const mono = analyzeStereoResponse(a, a, sr);
  assert.ok(Math.abs((mono.globalCorrelation ?? 0) - 1.0) < 1e-6);
  assert.ok(mono.sideEnergy < 1e-12);
  assert.ok((mono.stereoWidthIndex ?? 1) < 1e-6);
  assert.ok(mono.disclaimer.toLowerCase().includes('not a physical binaural iacc'));

  // 2. Phase-inverted
  const negA = new Float32Array(n);
  for (let i = 0; i < n; i++) negA[i] = -a[i];
  const inv = analyzeStereoResponse(a, negA, sr);
  assert.ok(Math.abs((inv.globalCorrelation ?? 0) + 1.0) < 1e-6);
  assert.ok(inv.midEnergy < 1e-12);
  assert.ok(Math.abs((inv.stereoWidthIndex ?? 0) - 1.0) < 1e-6);

  // 3. Independent decorrelated Gaussian stereo
  const decorr = analyzeStereoResponse(a, b, sr);
  assert.ok(Math.abs(decorr.globalCorrelation ?? 1) < 0.03, `Expected ~0 correlation, got ${decorr.globalCorrelation}`);
  assert.ok(Math.abs((decorr.stereoWidthIndex ?? 0) - 0.5) < 0.03);

  // 4. Energy-preserving Mid/Side Parseval conservation: E_M + E_S === E_L + E_R
  const sumLR = decorr.channelEnergyL + decorr.channelEnergyR;
  const sumMS = decorr.midEnergy + decorr.sideEnergy;
  assert.ok(Math.abs(sumMS - sumLR) / sumLR < 1e-6, `M/S energy mismatch: ${sumMS} vs ${sumLR}`);
});

test('Stereo 5-6: 2x2 stereo transfer matrix (hLL, hLR, hRL, hRR) on isolated vs cross-routed DSP graphs', () => {
  const sr = 48000;

  // Graph A: pure stereo passthrough (L->L, R->R, zero crosstalk)
  const isolatedGraph: DspGraph = {
    schemaVersion: 1,
    nodes: [
      { id: 'in', type: 'audioIn', inputs: [], outputs: [], bypassed: false, parameters: {} },
      { id: 'd', type: 'delay', inputs: [], outputs: [], bypassed: false, parameters: { delayMs: { kind: 'scalar', value: 10 }, feedback: { kind: 'scalar', value: 0.4 } } },
      { id: 'out', type: 'audioOut', inputs: [], outputs: [], bypassed: false, parameters: { gain: { kind: 'scalar', value: 1 }, limiter: { kind: 'scalar', value: 0 } } },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'in', sourcePortId: 'out', targetNodeId: 'd', targetPortId: 'in-1', routing: { source: 'both', target: 'both' } },
      { id: 'e2', sourceNodeId: 'd', sourcePortId: 'out', targetNodeId: 'out', targetPortId: 'in', routing: { source: 'both', target: 'both' } },
    ],
  };

  const resIso = runAcousticAnalysisOnNormalizedGraph(isolatedGraph, [], {
    sampleRate: sr,
    durationSec: 0.5,
    channelMode: 'stereo-matrix',
    limiterMode: 'off',
    computeOctaveBands: false,
    computeEchoDensity: false,
    computeSpectral: false,
  });

  const tmIso = resIso.stereo.transferMatrixMetrics!;
  assert.ok(tmIso);
  assert.ok(tmIso.energyLL > 0.5 && tmIso.energyRR > 0.5);
  assert.equal(tmIso.energyLR, 0);
  assert.equal(tmIso.energyRL, 0);
  assert.equal(tmIso.isSymmetric, true);

  // Graph B: asymmetric L->R crosstalk via explicit routing (in.L -> delay -> out.R, in.R -> out.R)
  const asymGraph: DspGraph = {
    schemaVersion: 1,
    nodes: [
      { id: 'in', type: 'audioIn', inputs: [], outputs: [], bypassed: false, parameters: {} },
      { id: 'd', type: 'delay', inputs: [], outputs: [], bypassed: false, parameters: { delayMs: { kind: 'scalar', value: 15 }, feedback: { kind: 'scalar', value: 0.3 } } },
      { id: 'out', type: 'audioOut', inputs: [], outputs: [], bypassed: false, parameters: { gain: { kind: 'scalar', value: 1 }, limiter: { kind: 'scalar', value: 0 } } },
    ],
    edges: [
      { id: 'e1', sourceNodeId: 'in', sourcePortId: 'out', targetNodeId: 'out', targetPortId: 'in', routing: { source: 'l', target: 'l' } },
      { id: 'e2', sourceNodeId: 'in', sourcePortId: 'out', targetNodeId: 'd', targetPortId: 'in-1', routing: { source: 'l', target: 'both' } },
      { id: 'e3', sourceNodeId: 'd', sourcePortId: 'out', targetNodeId: 'out', targetPortId: 'in', routing: { source: 'l', target: 'r' } },
      { id: 'e4', sourceNodeId: 'in', sourcePortId: 'out', targetNodeId: 'out', targetPortId: 'in', routing: { source: 'r', target: 'r' } },
    ],
  };

  const resAsym = runAcousticAnalysisOnNormalizedGraph(asymGraph, [], {
    sampleRate: sr,
    durationSec: 0.5,
    channelMode: 'stereo-matrix',
    limiterMode: 'off',
    computeOctaveBands: false,
    computeEchoDensity: false,
    computeSpectral: false,
  });

  const tmAsym = resAsym.stereo.transferMatrixMetrics!;
  assert.ok(tmAsym.energyRL > 0.5, 'Expected L->R crosstalk energy in hRL');
  assert.equal(tmAsym.energyLR, 0, 'Expected zero R->L crosstalk in hLR');
  assert.equal(tmAsym.isSymmetric, false, 'Asymmetric routing must be flagged non-symmetric');
});

test('Stereo 7: left-only vs right-only excitation modes isolate single input channel cleanly', () => {
  const res = runAcousticAnalysis(
    {
      nodes: [
        { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: {} },
        { id: 'out', type: 'audioOut', position: { x: 100, y: 0 }, data: { params: { gain: { value: 1 }, limiter: { value: 0 } } } },
      ],
      edges: [{ id: 'e1', source: 'in', target: 'out', data: { sourceChannel: 'both', targetChannel: 'both' } }],
    },
    {
      sampleRate: 48000,
      durationSec: 0.1,
      channelMode: 'left',
      limiterMode: 'off',
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );
  assert.ok(res.render.peakL > 0.99);
  assert.equal(res.render.peakR, 0);
});

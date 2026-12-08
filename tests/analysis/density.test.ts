/**
 * Abel & Huang (2006) Normalized Echo Density & Mixing Time Tests — Candles M1.3
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeEchoDensity,
  GAUSSIAN_EXCEEDANCE_PROB,
} from '../../src/dsp/analysis/density/echoDensity';
import { runAcousticAnalysis } from '../../src/dsp/analysis';
import { PRESETS } from '../../src/config/presets';
import { FACTORY_MACROS } from '../../src/config/factoryMacros';
import { makeGaussianNoise, makeSparseImpulseTrain } from './fixtures';

test('Abel & Huang NED: sparse impulse train gives NED << 1 and Gaussian noise converges near 1.0 (uncapped)', () => {
  const sr = 48000;

  // Sparse echoes every 15 ms -> very few samples exceed local sigma
  const sparse = makeSparseImpulseTrain(15, sr, 0.8, 0.92);
  const rSparse = analyzeEchoDensity(sparse, sr, { windowMs: 20 });
  assert.ok(rSparse.meanLateNed < 0.25, `Sparse impulse train NED should be << 1, got ${rSparse.meanLateNed}`);
  assert.equal(rSparse.mixingTimeMs, null);
  assert.equal(rSparse.mixingConfidence, 'unreached');

  // Stationary Gaussian noise -> NED converges near 1.0 (and peakNed > 1.0 confirms NOT artificially capped!)
  const gauss = makeGaussianNoise(sr, 2026);
  const rGauss = analyzeEchoDensity(gauss, sr, { windowMs: 25, mixingThreshold: 0.9 });
  assert.ok(Math.abs(rGauss.meanLateNed - 1.0) < 0.08, `Gaussian mean NED should be ~1.0, got ${rGauss.meanLateNed}`);
  assert.ok(rGauss.peakNed > 1.0, `NED must NOT be artificially capped at 1.0 (got peakNed=${rGauss.peakNed})`);
  assert.ok(rGauss.mixingTimeMs !== null && rGauss.mixingTimeMs < 25);
  assert.equal(rGauss.gaussianNormalizationConstant, GAUSSIAN_EXCEEDANCE_PROB);
});

test('Echo density progression: Schroeder vs 4x4 FDN vs Giant Space FDN-8', () => {
  const ids = ['schroeder', 'fdn-reverb', 'giant-space-fdn8'];
  const summary: Record<string, { meanLateNed: number; mixingTimeMs: number | null; peakNed: number }> = {};

  for (const id of ids) {
    const preset = PRESETS.find((p) => p.id === id)!;
    const res = runAcousticAnalysis(
      { nodes: preset.nodes as any, edges: preset.edges as any, macros: FACTORY_MACROS as any, presetName: preset.name },
      {
        sampleRate: 48000,
        durationSec: 2.0,
        limiterMode: 'off',
        computeOctaveBands: false,
        computeSpectral: false,
      },
    );
    assert.ok(res.echoDensityL);
    summary[id] = {
      meanLateNed: res.echoDensityL.meanLateNed,
      mixingTimeMs: res.echoDensityL.mixingTimeMs,
      peakNed: res.echoDensityL.peakNed,
    };
  }

  // All three reverb architectures should build substantial echo density far above sparse impulse trains (< 0.25)
  assert.ok(summary['fdn-reverb'].meanLateNed > 0.7, `FDN-4 late NED=${summary['fdn-reverb'].meanLateNed}`);
  assert.ok(summary['giant-space-fdn8'].meanLateNed > 0.5, `FDN-8 late NED=${summary['giant-space-fdn8'].meanLateNed}`);
  assert.ok(summary['giant-space-fdn8'].peakNed > 0.75, `FDN-8 peak NED=${summary['giant-space-fdn8'].peakNed}`);
  assert.ok(summary['schroeder'].peakNed > 0.5, `Schroeder peak NED=${summary['schroeder'].peakNed}`);
});

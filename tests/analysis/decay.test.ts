/**
 * Schroeder Decay, Regression & Octave-Band Validation Tests — Candles M1.3
 *
 * Precision targets:
 *   - Ideal exponential decays (0.25, 0.5, 1, 2, 5, 10s): < 2% relative error on EDT, T20, T30
 *   - Ideal band-specific decay (250 Hz @ 3.0s, 4 kHz @ 0.6s): < 5% relative error
 *   - Multi-sample-rate invariance (44.1 / 48 / 96 kHz) & block-size invariance (64..512)
 *   - Pre-delay invariance, double-slope ordering (EDT < T30), truncation detection
 *   - Silent, non-decaying, diverging, non-finite signals MUST return null (NEVER 0.00s!)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSchroederDecay } from '../../src/dsp/analysis/decay/schroeder';
import { analyzeOctaveBands } from '../../src/dsp/analysis/decay/octaveBands';
import { runAcousticAnalysis } from '../../src/dsp/analysis';
import { PRESETS } from '../../src/config/presets';
import { FACTORY_MACROS } from '../../src/config/factoryMacros';
import {
  makeDecayingNoiseTail,
  makeDoubleSlopeDecay,
  makeExponentialDecay,
  makeTwoBandDecayingSines,
} from './fixtures';

test('Ideal exponential decays (0.25s..10s): EDT, T20, T30 achieve < 2% relative error', () => {
  const sr = 48000;
  const targets = [0.25, 0.5, 1.0, 2.0, 5.0, 10.0];

  for (const t60 of targets) {
    // Capture 2.0 * T60 (so final level is -120 dB, zero truncation bias)
    const sig = makeExponentialDecay(t60, sr, Math.max(1.0, t60 * 2.0));
    const res = analyzeSchroederDecay(sig, sr);

    assert.equal(res.status, 'valid', `T60=${t60}s should be valid`);
    assert.equal(res.truncation.isTruncated, false);

    for (const m of [res.edt, res.t20, res.t30]) {
      assert.equal(m.valid, true, `${m.label} must be valid for T60=${t60}s`);
      assert.ok(m.valueSec !== null);
      const relErr = Math.abs(m.valueSec - t60) / t60;
      assert.ok(
        relErr < 0.02,
        `${m.label} for T60=${t60}s had ${(relErr * 100).toFixed(3)}% error (got ${m.valueSec.toFixed(4)}s)`,
      );
      assert.ok((m.rSquared ?? 0) > 0.999, `${m.label} R^2 should be > 0.999`);
    }
  }
});

test('Sample-rate invariance (44.1 / 48 / 96 kHz) & pre-delay invariance (100 ms)', () => {
  const t60 = 1.5;
  for (const sr of [44100, 48000, 96000]) {
    const sig = makeExponentialDecay(t60, sr, 3.5, 0.1); // 100 ms pre-delay
    const res = analyzeSchroederDecay(sig, sr);
    assert.equal(res.edt.valid, true);
    assert.equal(res.t20.valid, true);
    assert.equal(res.t30.valid, true);
    assert.ok(Math.abs(res.edt.valueSec! - t60) / t60 < 0.02, `EDT failed at ${sr} Hz with pre-delay`);
    assert.ok(Math.abs(res.t20.valueSec! - t60) / t60 < 0.02, `T20 failed at ${sr} Hz with pre-delay`);
    assert.ok(Math.abs(res.clarity.preDelayMs - 100) < 1.0, `Pre-delay should be ~100 ms, got ${res.clarity.preDelayMs}`);
  }
});

test('Double-slope decay distinguishes fast EDT from slower T30, and noisy tail stays accurate', () => {
  const sr = 48000;
  const dbl = makeDoubleSlopeDecay(0.4, 3.0, 0.2, sr, 6.0);
  const rDbl = analyzeSchroederDecay(dbl, sr);
  assert.equal(rDbl.edt.valid, true);
  assert.equal(rDbl.t30.valid, true);
  assert.ok(
    rDbl.edt.valueSec! < rDbl.t30.valueSec! * 0.7,
    `Double-slope EDT (${rDbl.edt.valueSec}) should be substantially shorter than T30 (${rDbl.t30.valueSec})`,
  );

  // Decaying Gaussian noise tail (2.0s)
  const noisy = makeDecayingNoiseTail(2.0, sr, 4.5, 777);
  const rNoisy = analyzeSchroederDecay(noisy, sr);
  assert.equal(rNoisy.t20.valid, true);
  assert.equal(rNoisy.t30.valid, true);
  assert.ok(Math.abs(rNoisy.t30.valueSec! - 2.0) / 2.0 < 0.05, `Noisy tail T30=${rNoisy.t30.valueSec}`);
});

test('Octave-band RT60 resolves 250 Hz (3.0s) vs 4 kHz (0.6s) within < 5% relative error', () => {
  const sr = 48000;
  const sig = makeTwoBandDecayingSines(250, 3.0, 4000, 0.6, sr, 6.5);
  const oct = analyzeOctaveBands(sig, sr);

  const b250 = oct.bands.find((b) => b.centerFreqHz === 250)!;
  const b4k = oct.bands.find((b) => b.centerFreqHz === 4000)!;
  assert.ok(b250 && b4k);
  assert.equal(b250.t20.valid, true);
  assert.equal(b4k.t20.valid, true);

  const err250 = Math.abs(b250.t20.valueSec! - 3.0) / 3.0;
  const err4k = Math.abs(b4k.t20.valueSec! - 0.6) / 0.6;
  assert.ok(err250 < 0.05, `250 Hz band error ${(err250 * 100).toFixed(2)}% (got ${b250.t20.valueSec})`);
  assert.ok(err4k < 0.05, `4 kHz band error ${(err4k * 100).toFixed(2)}% (got ${b4k.t20.valueSec})`);
});

test('Truncation detection & invalid edge cases return null (NEVER 0.00s)', () => {
  const sr = 48000;

  // 1. Severely truncated 10s decay captured for only 1.0s
  const trunc = makeExponentialDecay(10.0, sr, 1.0);
  const rTrunc = analyzeSchroederDecay(trunc, sr);
  assert.equal(rTrunc.truncation.isTruncated, true);
  assert.equal(rTrunc.status, 'truncated');

  // 2. Silent signal
  const silent = new Float32Array(sr);
  const rSil = analyzeSchroederDecay(silent, sr);
  assert.equal(rSil.status, 'silent');
  assert.equal(rSil.edt.valueSec, null);
  assert.equal(rSil.t20.valueSec, null);
  assert.equal(rSil.t30.valueSec, null);

  // 3. Non-decaying constant tone
  const steady = new Float32Array(sr * 2);
  for (let i = 0; i < steady.length; i++) steady[i] = Math.sin((2 * Math.PI * 440 * i) / sr);
  const rSteady = analyzeSchroederDecay(steady, sr);
  assert.equal(rSteady.status, 'non_decaying');
  assert.equal(rSteady.t20.valueSec, null);

  // 4. Diverging signal
  const div = new Float32Array(sr * 2);
  for (let i = 0; i < div.length; i++) div[i] = 0.01 * Math.exp((3.0 * i) / sr);
  const rDiv = analyzeSchroederDecay(div, sr);
  assert.equal(rDiv.status, 'diverging');
  assert.equal(rDiv.t20.valueSec, null);

  // 5. Non-finite signal
  const bad = makeExponentialDecay(1.0, sr, 2.0);
  bad[500] = Number.NaN;
  const rBad = analyzeSchroederDecay(bad, sr);
  assert.equal(rBad.status, 'non_finite');
  assert.equal(rBad.t20.valueSec, null);
});

test('Block-size invariance (64 vs 128 vs 512) on offline FDN-4 acoustic analysis', () => {
  const fdn = PRESETS.find((p) => p.id === 'fdn-reverb')!;
  const results = [64, 128, 512].map((blockSize) =>
    runAcousticAnalysis(
      { nodes: fdn.nodes as any, edges: fdn.edges as any, macros: FACTORY_MACROS as any },
      {
        sampleRate: 48000,
        durationSec: 2.0,
        blockSize,
        limiterMode: 'off',
        computeOctaveBands: false,
        computeEchoDensity: false,
        computeSpectral: false,
      },
    ),
  );

  for (let k = 1; k < results.length; k++) {
    assert.equal(results[k].decayL.t20.valueSec, results[0].decayL.t20.valueSec);
    assert.equal(results[k].render.peakL, results[0].render.peakL);
  }
});

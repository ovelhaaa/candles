/**
 * Spectral Analysis (Radix-2 FFT, STFT) & Conservative System Classifier Tests — Candles M1.3
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { computeRealMagnitudeSpectrum, fftRadix2InPlace } from '../../src/dsp/analysis/spectral/fft';
import { analyzeSpectrumAndStft } from '../../src/dsp/analysis/spectral/spectralAnalysis';
import { classifyDspSystem } from '../../src/dsp/analysis/diagnostics/systemClassifier';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { PRESETS } from '../../src/config/presets';
import { FACTORY_MACROS } from '../../src/config/factoryMacros';
import { applyLimiterModeToGraph } from '../../src/dsp/analysis/render/offlineRenderer';

test('Radix-2 FFT: exact inverse roundtrip, unit impulse flat 0 dB spectrum, and pure sinusoid peak bin', () => {
  const n = 2048;
  const sr = 48000;

  // 1. Forward + Inverse roundtrip
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = Math.sin(i * 0.17) + 0.5 * Math.cos(i * 0.43);
  const orig = re.slice();
  fftRadix2InPlace(re, im, false);
  fftRadix2InPlace(re, im, true);
  for (let i = 0; i < n; i++) {
    assert.ok(Math.abs(re[i] - orig[i]) < 1e-11, `IFFT mismatch at ${i}`);
  }

  // 2. Unit impulse has flat magnitude = 1.0 across all bins
  const imp = new Float32Array(n);
  imp[0] = 1.0;
  const impMag = computeRealMagnitudeSpectrum(imp, n, false);
  for (let k = 0; k < impMag.length; k++) {
    assert.ok(Math.abs(impMag[k] - 1.0) < 1e-11);
  }

  // 3. Exact bin-centered sinusoid peaks at expected frequency bin
  const kTarget = 64; // f = 64 * 48000 / 2048 = 1500 Hz
  const sine = new Float32Array(n);
  for (let i = 0; i < n; i++) sine[i] = Math.sin((2 * Math.PI * kTarget * i) / n);
  const mag = computeRealMagnitudeSpectrum(sine, n, false);
  let peakBin = 0;
  for (let k = 1; k < mag.length; k++) {
    if (mag[k] > mag[peakBin]) peakBin = k;
  }
  assert.equal(peakBin, kTarget);

  // 4. STFT spectrogram + explicit spectrum labeling
  const specLti = analyzeSpectrumAndStft(imp, imp, sr, {
    systemClass: 'LTI',
    excitationKind: 'unitImpulse',
    excitationAmplitude: 1.0,
  });
  assert.equal(specLti.spectrumKind, 'transfer_function_magnitude');
  assert.ok(specLti.stft && specLti.stft.numFrames >= 1 && specLti.stft.numBins > 0);

  const specLtv = analyzeSpectrumAndStft(imp, imp, sr, {
    systemClass: 'LTV',
    excitationKind: 'unitImpulse',
    excitationAmplitude: 1.0,
  });
  assert.equal(specLtv.spectrumKind, 'excitation_response_spectrum');
  assert.ok(specLtv.warnings.length > 0);
});

test('System classifier: LTI vs LTV vs NONLINEAR, ignoring bypassed/disconnected nodes, verified by empirical probes', () => {
  const sr = 48000;

  // FDN-4 with limiter OFF -> LTI (verified both statically and empirically!)
  const fdn = PRESETS.find((p) => p.id === 'fdn-reverb')!;
  const normFdn = normalizeDspGraph(fdn.nodes as any, fdn.edges as any, FACTORY_MACROS as any);
  const fdnOff = applyLimiterModeToGraph(normFdn.graph, 'off');
  const clsFdnOff = classifyDspSystem(fdnOff, sr, true);
  assert.equal(clsFdnOff.classification, 'LTI');
  assert.equal(clsFdnOff.empiricalProbes?.inferredClass, 'LTI');
  assert.equal(clsFdnOff.empiricalProbes?.isDeterministic, true);

  // FDN-4 with limiter ON -> NONLINEAR (static + empirical!)
  const fdnOn = applyLimiterModeToGraph(normFdn.graph, 'on');
  const clsFdnOn = classifyDspSystem(fdnOn, sr, true);
  assert.equal(clsFdnOn.classification, 'NONLINEAR');
  assert.equal(clsFdnOn.limiterEffectiveActive, true);
  assert.equal(clsFdnOn.empiricalProbes?.homogeneityPassed, false);

  // Chorus preset with limiter OFF -> LTV (active LFO / modDelay modulation)
  const chorusPreset = PRESETS.find((p) => p.id === 'chorus')!;
  const normMod = normalizeDspGraph(chorusPreset.nodes as any, chorusPreset.edges as any, FACTORY_MACROS as any);
  const clsMod = classifyDspSystem(applyLimiterModeToGraph(normMod.graph, 'off'), sr, true);
  assert.equal(clsMod.classification, 'LTV');
  assert.ok(clsMod.activeTimeVaryingNodes.length > 0);

  // Tape Echo with limiter OFF -> NONLINEAR (active clamp soft-clipper)
  const tape = PRESETS.find((p) => p.id === 'tape-echo')!;
  const normTape = normalizeDspGraph(tape.nodes as any, tape.edges as any, FACTORY_MACROS as any);
  const clsTape = classifyDspSystem(applyLimiterModeToGraph(normTape.graph, 'off'), sr, true);
  assert.equal(clsTape.classification, 'NONLINEAR');

  // Bypassed clamp node in an otherwise LTI graph MUST NOT poison classification
  const graphWithBypassedClamp = {
    ...fdnOff,
    nodes: [
      ...fdnOff.nodes,
      { id: 'bypassed_clip', type: 'clamp' as const, inputs: [], outputs: [], bypassed: true, parameters: { mode: { kind: 'scalar' as const, value: 1 }, drive: { kind: 'scalar' as const, value: 5 } } },
    ],
  };
  const clsBypass = classifyDspSystem(graphWithBypassedClamp, sr, false);
  assert.equal(clsBypass.classification, 'LTI');
  assert.ok(clsBypass.bypassedOrDisconnectedIgnored.some((s) => s.includes('bypassed_clip')));
});

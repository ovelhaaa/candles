/**
 * M1.3.1-B & M1.3.1-C — Spectral Full-IR Coverage (Zero Silent Truncation) & Multichannel STFT Spectrogram
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeSpectrumAndStft,
  computeMultichannelSpectrogram,
} from '../../src/dsp/analysis';

test('M1.3.1-B: late echoes beyond 65,536 samples at 44.1 / 48 / 96 kHz alter full-mode spectrum with zero silent truncation', () => {
  for (const sr of [44100, 48000, 96000]) {
    const durationSec = sr === 96000 ? 2.0 : 3.0;
    const n = Math.round(sr * durationSec);
    assert.ok(n > 65536, `Test buffer (${n}) must exceed legacy 65536 cap at ${sr} Hz`);

    const base = new Float32Array(n);
    base[0] = 1.0;

    const withLateEcho = new Float32Array(base);
    // Place strong echo at ~80,000 samples (well past 65,536!)
    const echoIdx = 80000;
    withLateEcho[echoIdx] = 0.8;

    const specBase = analyzeSpectrumAndStft(base, base, sr, {
      spectralMode: 'full',
      systemClass: 'LTI',
      excitationKind: 'unitImpulse',
      excitationAmplitude: 1.0,
    });
    const specEcho = analyzeSpectrumAndStft(withLateEcho, withLateEcho, sr, {
      spectralMode: 'full',
      systemClass: 'LTI',
      excitationKind: 'unitImpulse',
      excitationAmplitude: 1.0,
    });

    assert.equal(specEcho.coverage.mode, 'full');
    assert.equal(specEcho.coverage.isTruncated, false);
    assert.equal(specEcho.coverage.analyzedSamples, n);
    assert.equal(specEcho.coverage.coverageRatio, 1);
    assert.ok(specEcho.fftSize >= n);

    // Measure spectral comb ripple introduced by the late echo at sample 80,000
    let maxMagDiffDb = 0;
    for (let i = 0; i < specBase.magnitudeDbL.length; i++) {
      const d = Math.abs(specEcho.magnitudeDbL[i] - specBase.magnitudeDbL[i]);
      if (d > maxMagDiffDb) maxMagDiffDb = d;
    }
    assert.ok(
      maxMagDiffDb > 5.0,
      `At ${sr} Hz, full-mode FFT must detect echo at sample ${echoIdx} (got maxDiff=${maxMagDiffDb.toFixed(2)} dB)`,
    );

    // Contrast with explicit preview mode: explicitly flags truncation!
    const specPreview = analyzeSpectrumAndStft(withLateEcho, withLateEcho, sr, {
      spectralMode: 'preview',
      systemClass: 'LTI',
      excitationKind: 'unitImpulse',
      excitationAmplitude: 1.0,
    });
    assert.equal(specPreview.coverage.mode, 'preview');
    assert.equal(specPreview.coverage.isTruncated, true);
    assert.ok(specPreview.coverage.coverageRatio < 1);
    assert.ok(specPreview.warnings.length > 0);
  }
});

test('M1.3.1-B: explicit region mode analyzes only [startSec, endSec] and reports exact coverage metadata', () => {
  const sr = 48000;
  const n = sr * 2;
  const sig = new Float32Array(n);
  // 500 Hz tone in 0..1s, 2000 Hz tone in 1..2s
  for (let i = 0; i < sr; i++) {
    sig[i] = Math.sin((2 * Math.PI * 500 * i) / sr);
  }
  for (let i = sr; i < n; i++) {
    sig[i] = Math.sin((2 * Math.PI * 2000 * i) / sr);
  }

  const regionSpec = analyzeSpectrumAndStft(sig, sig, sr, {
    spectralMode: 'region',
    spectralRegion: { startSec: 1.0, endSec: 2.0 },
    systemClass: 'LTI',
    excitationKind: 'sine',
    excitationAmplitude: 1.0,
  });

  assert.equal(regionSpec.coverage.mode, 'region');
  assert.equal(regionSpec.coverage.isTruncated, true);
  assert.ok(Math.abs(regionSpec.coverage.regionStartSec - 1.0) < 1e-3);
  assert.ok(Math.abs(regionSpec.coverage.regionEndSec - 2.0) < 1e-3);
  assert.ok(Math.abs(regionSpec.coverage.coverageRatio - 0.5) < 0.01);

  // Peak frequency in region [1.0, 2.0] must be ~2000 Hz, NOT 500 Hz
  let peakIdx = 0;
  let peakVal = -Infinity;
  for (let i = 1; i < regionSpec.magnitudeDbL.length; i++) {
    if (regionSpec.magnitudeDbL[i] > peakVal) {
      peakVal = regionSpec.magnitudeDbL[i];
      peakIdx = i;
    }
  }
  const peakFreq = regionSpec.frequenciesHz[peakIdx];
  assert.ok(Math.abs(peakFreq - 2000) < 5, `Expected region peak near 2000 Hz, got ${peakFreq.toFixed(2)} Hz`);
});

test('M1.3.1-C: multichannel STFT spectrogram combinedEnergy never cancels L = -R and distinguishes L, R, Mid, Side accurately', () => {
  const sr = 48000;
  const n = 16384;

  // Case 1: Out-of-phase L = -R (1 kHz)
  const L_inv = new Float32Array(n);
  const R_inv = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = Math.sin((2 * Math.PI * 1000 * i) / sr);
    L_inv[i] = v;
    R_inv[i] = -v;
  }

  const stftCombinedInv = computeMultichannelSpectrogram(L_inv, R_inv, sr, { channelMode: 'combinedEnergy' });
  const stftMidInv = computeMultichannelSpectrogram(L_inv, R_inv, sr, { channelMode: 'mid' });
  const stftSideInv = computeMultichannelSpectrogram(L_inv, R_inv, sr, { channelMode: 'side' });

  // Mid cancels completely (~ -120 dB), while combinedEnergy & Side preserve full energy (> -10 dB)!
  assert.ok(stftMidInv.maxDb < -100, `Expected Mid to cancel for L=-R, got ${stftMidInv.maxDb} dB`);
  assert.ok(stftCombinedInv.maxDb > -6, `Expected combinedEnergy to preserve L=-R energy, got ${stftCombinedInv.maxDb} dB`);
  assert.ok(stftSideInv.maxDb > -6, `Expected Side to preserve L=-R energy, got ${stftSideInv.maxDb} dB`);
  // Parseval orthogonal identity: combinedEnergy == Side energy when Mid = 0!
  assert.ok(
    Math.abs(stftCombinedInv.maxDb - stftSideInv.maxDb) < 0.1,
    `Expected combinedEnergy (${stftCombinedInv.maxDb.toFixed(2)}) == Side (${stftSideInv.maxDb.toFixed(2)}) for L=-R`,
  );

  // Case 2: In-phase L = R (1 kHz)
  const stftCombinedSame = computeMultichannelSpectrogram(L_inv, L_inv, sr, { channelMode: 'combinedEnergy' });
  const stftMidSame = computeMultichannelSpectrogram(L_inv, L_inv, sr, { channelMode: 'mid' });
  const stftSideSame = computeMultichannelSpectrogram(L_inv, L_inv, sr, { channelMode: 'side' });
  assert.ok(stftSideSame.maxDb < -100);
  assert.ok(Math.abs(stftCombinedSame.maxDb - stftMidSame.maxDb) < 0.1);
  // combinedEnergy for L=R equals combinedEnergy for L=-R (phase-invariant total stereo power!)
  assert.ok(Math.abs(stftCombinedSame.maxDb - stftCombinedInv.maxDb) < 0.1);

  // Case 3: Distinct frequencies (L = 1 kHz, R = 4 kHz)
  const L_diff = new Float32Array(n);
  const R_diff = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    L_diff[i] = Math.sin((2 * Math.PI * 1000 * i) / sr);
    R_diff[i] = Math.sin((2 * Math.PI * 4000 * i) / sr);
  }
  const stftL = computeMultichannelSpectrogram(L_diff, R_diff, sr, { channelMode: 'left' });
  const stftR = computeMultichannelSpectrogram(L_diff, R_diff, sr, { channelMode: 'right' });
  const stftCombDiff = computeMultichannelSpectrogram(L_diff, R_diff, sr, { channelMode: 'combinedEnergy' });

  const midFrame = Math.floor(stftL.numFrames / 2);
  const binAt = (stft: typeof stftL, hz: number) => {
    let best = 0;
    let bestErr = Infinity;
    for (let b = 0; b < stft.numBins; b++) {
      const err = Math.abs(stft.frequenciesHz[b] - hz);
      if (err < bestErr) {
        bestErr = err;
        best = b;
      }
    }
    return stft.magnitudesDb[midFrame * stft.numBins + best];
  };

  // Left has 1 kHz dominant; Right has 4 kHz dominant; combinedEnergy shows BOTH!
  assert.ok(binAt(stftL, 1000) > -10 && binAt(stftL, 4000) < -40);
  assert.ok(binAt(stftR, 4000) > -10 && binAt(stftR, 1000) < -40);
  assert.ok(binAt(stftCombDiff, 1000) > -10 && binAt(stftCombDiff, 4000) > -10);
});

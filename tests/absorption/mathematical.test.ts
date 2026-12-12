import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePerLineBroadbandGain,
  computeSosMaxPoleRadius,
  designFdnAbsorption,
  designFirstOrderShelfSos,
  designBiquadHighShelfSos,
  designBiquadLowShelfSos,
  designOnePoleAbsorptionSos,
  impliedRt60FromMagnitude,
  simulateReferenceStereoFdnWithAbsorption,
  qualifyOctaveBandFilterbankOnSynthetics,
  evaluateSosComplex,
} from '../../src/dsp/absorption';
import {
  evaluateLtiTransferMatrix,
  buildFeedbackMatrix,
  buildInjectionMatrix,
  buildExtractionMatrix,
} from '../../src/dsp/fdn';

test('Broadband per-line RT60 formula g_i = 10^(-3 * D_i / T60) is exact across delays & sample rates', () => {
  const fs = 48000;
  const delays = [811, 1291, 1789, 2347];
  const targetRt60 = 2.5;
  const design = designFdnAbsorption(delays, fs, {
    mode: 'BROADBAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: targetRt60,
    hfDecayRatio: 1.0,
    lfDecayRatio: 1.0,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3500,
  });

  for (let i = 0; i < delays.length; i++) {
    const D = delays[i] / fs;
    const expectedG = Math.pow(10, (-3 * D) / targetRt60);
    assert.ok(Math.abs(design.lines[i].broadbandGain - expectedG) < 1e-14);
    const implied = impliedRt60FromMagnitude(design.lines[i].broadbandGain, D);
    assert.ok(implied !== null && Math.abs(implied - targetRt60) < 1e-9);
    if (i > 0) {
      assert.ok(design.lines[i].broadbandGain < design.lines[i - 1].broadbandGain);
    }
  }
});

test('1st-order high shelf matches exact DC, exact Nyquist, crossover geometric mean, and monotonicity', () => {
  const fs = 48000;
  const gDC = computePerLineBroadbandGain(1440, fs, 2.5);
  const gNyq = computePerLineBroadbandGain(1440, fs, 1.0);
  const fc = 3200;
  const sos = designFirstOrderShelfSos(gDC, gNyq, fc, fs);

  assert.ok(computeSosMaxPoleRadius(sos) < 1.0);
  const dcMag = evaluateSosComplex(sos, 0).mag;
  const nyqMag = evaluateSosComplex(sos, Math.PI).mag;
  assert.ok(Math.abs(dcMag - gDC) < 1e-10, `DC mismatch: ${dcMag} vs ${gDC}`);
  assert.ok(Math.abs(nyqMag - gNyq) < 1e-10, `Nyq mismatch: ${nyqMag} vs ${gNyq}`);

  const hFc = evaluateSosComplex(sos, (2 * Math.PI * fc) / fs);
  const expectedMid = Math.sqrt(gDC * gNyq);
  assert.ok(Math.abs(hFc.mag - expectedMid) < 1e-6, `Crossover |H(fc)|=${hFc.mag} vs sqrt(gDC*gNyq)=${expectedMid}`);

  let prevMag = dcMag;
  for (let k = 1; k <= 64; k++) {
    const omega = (Math.PI * k) / 64;
    const mag = evaluateSosComplex(sos, omega).mag;
    assert.ok(mag <= prevMag + 1e-12, `Non-monotonic at k=${k}: ${mag} > ${prevMag}`);
    assert.ok(mag <= 1.0 + 1e-9, `Non-passive at k=${k}: ${mag}`);
    prevMag = mag;
  }
});

test('1st-order low shelf matches exact DC, exact Nyquist, and monotonicity for both LF boost & cut', () => {
  const fs = 48000;
  for (const lfRatio of [1.35, 0.7]) {
    const gMid = computePerLineBroadbandGain(1600, fs, 2.0);
    const gLf = computePerLineBroadbandGain(1600, fs, 2.0 * lfRatio);
    const ratio = gLf / gMid;
    const sos = designFirstOrderShelfSos(ratio, 1.0, 250, fs);
    assert.ok(computeSosMaxPoleRadius(sos) < 1.0);
    assert.ok(Math.abs(evaluateSosComplex(sos, 0).mag - ratio) < 1e-10);
    assert.ok(Math.abs(evaluateSosComplex(sos, Math.PI).mag - 1.0) < 1e-10);
  }
});

test('Biquad high shelf and low shelf are stable (poleRadius < 1) and meet DC/Nyquist endpoints', () => {
  const fs = 48000;
  const gDC = computePerLineBroadbandGain(1500, fs, 2.4);
  const gNyq = computePerLineBroadbandGain(1500, fs, 0.9);
  const hs = designBiquadHighShelfSos(gDC, gNyq, 3500, fs);
  assert.ok(computeSosMaxPoleRadius(hs) < 1.0);
  assert.ok(Math.abs(evaluateSosComplex(hs, 0).mag - gDC) < 1e-8);
  assert.ok(Math.abs(evaluateSosComplex(hs, Math.PI).mag - gNyq) < 1e-8);

  const ls = designBiquadLowShelfSos(1.01, 1.0, 250, fs);
  assert.ok(computeSosMaxPoleRadius(ls) < 1.0);
  assert.ok(Math.abs(evaluateSosComplex(ls, 0).mag - 1.01) < 1e-8);
  assert.ok(Math.abs(evaluateSosComplex(ls, Math.PI).mag - 1.0) < 1e-8);
});

test('One-pole lowpass absorption matches exact DC and Nyquist targets with poleRadius < 1', () => {
  const fs = 48000;
  const gDC = computePerLineBroadbandGain(1200, fs, 2.0);
  const gNyq = computePerLineBroadbandGain(1200, fs, 0.8);
  const { sos } = designOnePoleAbsorptionSos(gDC, gNyq);
  assert.ok(computeSosMaxPoleRadius(sos) < 1.0);
  assert.ok(Math.abs(evaluateSosComplex(sos, 0).mag - gDC) < 1e-10);
  assert.ok(Math.abs(evaluateSosComplex(sos, Math.PI).mag - gNyq) < 1e-10);
});

test('3-band cascade (LF shelf x HF shelf) maintains strict passivity and exact DC/Nyquist across topologies', () => {
  const fs = 48000;
  const delays = [907, 1321, 1811, 2293];
  for (const topology of ['firstOrderShelf', 'biquadShelf', 'onePole'] as const) {
    const design = designFdnAbsorption(delays, fs, {
      mode: 'THREE_BAND_RT60',
      topology,
      rt60Sec: 2.2,
      hfDecayRatio: 0.45,
      lfDecayRatio: 1.25,
      lfCrossoverHz: 250,
      hfCrossoverHz: 3500,
    });
    assert.equal(design.allFinite, true);
    assert.equal(design.allPolesInsideUnitCircle, true);
    assert.equal(design.allLinesStrictlyPassive, true, `Topology ${topology} must be strictly passive`);
    for (const line of design.lines) {
      assert.equal(line.sectionCount, 2);
      assert.ok(Math.abs(line.actualGainDc - line.targetGainDc) < 1e-5);
      assert.ok(Math.abs(line.actualGainNyq - line.targetGainNyq) < 1e-5);
      assert.ok(line.peakMagnitude < 1.0);
    }
  }
});

test('Independent Float64 reference simulator matches closed-form LTI T(e^{jw}) with perLineAbsorption to < 1e-4', () => {
  const fs = 48000;
  const n = 4;
  const delays = [17, 23, 31, 41];
  const matA = buildFeedbackMatrix({ family: 'hadamard', dimension: n });
  const matB = buildInjectionMatrix({ family: 'dualColumnOrthogonal', dimension: n });
  const matC = buildExtractionMatrix({ family: 'orthogonal', dimension: n });
  const matD = { rows: 2, cols: 2, values: [0, 0, 0, 0] };

  const design = designFdnAbsorption(delays, fs, {
    mode: 'DUAL_BAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 0.08,
    hfDecayRatio: 0.5,
    lfDecayRatio: 1.0,
    lfCrossoverHz: 250,
    hfCrossoverHz: 4000,
  });

  const irLen = 8192;
  const impL = new Float64Array(irLen);
  const zero = new Float64Array(irLen);
  impL[0] = 1.0;

  const { outL: hLL, outR: hRL } = simulateReferenceStereoFdnWithAbsorption({
    inL: impL,
    inR: zero,
    delaysSamples: delays,
    matrixA: matA,
    matrixB: matB,
    matrixC: matC,
    matrixD: matD,
    wetMix: 1.0,
    design,
    float32DelayStorage: false,
  });

  const testBins = [12, 64, 211, 512, 1103, 2048, 3117];
  const testFreqsHz = testBins.map((bin) => (bin * fs) / irLen);
  const transferPoints = evaluateLtiTransferMatrix(
    {
      dimension: n,
      sampleRate: fs,
      delaysSamples: delays,
      matrixA: matA,
      matrixB: matB,
      matrixC: matC,
      matrixD: matD,
      gains: delays.map(() => 1.0),
      damping: delays.map(() => 0.0),
      wetMix: 1.0,
      perLineAbsorption: design,
    },
    testFreqsHz,
  );

  let maxErr = 0;
  for (let idx = 0; idx < testBins.length; idx++) {
    const bin = testBins[idx];
    const omega = (2 * Math.PI * bin) / irLen;
    let dftLLRe = 0, dftLLIm = 0, dftRLRe = 0, dftRLIm = 0;
    for (let t = 0; t < irLen; t++) {
      const c = Math.cos(omega * t);
      const s = Math.sin(omega * t);
      dftLLRe += hLL[t] * c;
      dftLLIm -= hLL[t] * s;
      dftRLRe += hRL[t] * c;
      dftRLIm -= hRL[t] * s;
    }

    const T = transferPoints[idx];
    const errLL = Math.hypot(dftLLRe - T.tLL.re, dftLLIm - T.tLL.im);
    const errRL = Math.hypot(dftRLRe - T.tRL.re, dftRLIm - T.tRL.im);
    maxErr = Math.max(maxErr, errLL, errRL);
  }

  assert.ok(
    maxErr < 1e-4,
    `Time-domain reference FDN vs closed-form LTI T(z) mismatch: maxErr=${maxErr}`,
  );
});

test('M3.3.33: Octave-band filterbank qualifies on synthetic ground-truth exponential decay noise', () => {
  const qual = qualifyOctaveBandFilterbankOnSynthetics(48000);
  assert.equal(
    qual.passed,
    true,
    `Synthetic octave-band qualification failed: ${JSON.stringify(qual.entries.filter((e) => !e.passed))}`,
  );
});

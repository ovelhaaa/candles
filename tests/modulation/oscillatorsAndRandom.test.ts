import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPitchRegime,
  computePitchDeviationFromVelocity,
  createCoupledFormOscillator,
  estimateLinePitchDeviation,
  generateModulationPhases,
  generateModulationRates,
  initSmoothRandomLineState,
  lookupSineNormPhase,
  qualifyOscillatorDrift,
  SMOOTH_RANDOM_CURVE_INDEX,
  stepCoupledFormOscillator,
  stepLutSineOscillator,
  stepSmoothRandomLine,
} from '../../src/dsp/modulation';

test('LUT sine matches Math.sin within < 3e-7 and maintains zero phase/amplitude drift over 500k samples', () => {
  let maxErr = 0;
  for (let i = 0; i < 4096; i++) {
    const p = i / 4096 + 0.000123456;
    const err = Math.abs(lookupSineNormPhase(p) - Math.sin(2 * Math.PI * p));
    if (err > maxErr) maxErr = err;
  }
  assert.ok(maxErr < 3e-7, `LUT sine error ${maxErr} exceeded 3e-7`);

  const drift = qualifyOscillatorDrift(0.67, 48000, 500000);
  assert.ok(drift.lutFloat64.maxAbsErrorVsMathSin < 3e-7, `LUT error too high: ${drift.lutFloat64.maxAbsErrorVsMathSin}`);
  assert.ok(drift.lutFloat64.finalAmplitudeError < 1e-5, `LUT amplitude error too high: ${drift.lutFloat64.finalAmplitudeError}`);
  assert.ok(drift.lutFloat64.phaseErrorRad < 1e-6, `LUT phase drift too high: ${drift.lutFloat64.phaseErrorRad}`);
  assert.ok(drift.coupledFloat64.finalRadiusError < 1e-5, `Float64 coupled-form radius error too high: ${drift.coupledFloat64.finalRadiusError}`);

  const st32 = createCoupledFormOscillator(0.5, 48000, 0.25, { useFloat32: true });
  const st64 = createCoupledFormOscillator(0.5, 48000, 0.25, { useFloat32: false });
  for (let i = 0; i < 2000; i++) {
    const a = stepCoupledFormOscillator(st32);
    const b = stepCoupledFormOscillator(st64);
    assert.ok(Number.isFinite(a) && Math.abs(a) <= 1.05);
    assert.ok(Number.isFinite(b) && Math.abs(b) <= 1.01);
  }
});

test('Phase distribution and rate spread strategies are deterministic and well-separated', () => {
  const quad4 = generateModulationPhases(4, 'quadrature', 1337);
  assert.deepEqual(quad4, [0, 0.25, 0.5, 0.75]);

  const alt4 = generateModulationPhases(4, 'alternating', 1337);
  assert.deepEqual(alt4, [0, 0.5, 0, 0.5]);

  const customZero = generateModulationPhases(4, 'custom', 1337, [0, 0, 0, 0]);
  assert.deepEqual(customZero, [0, 0, 0, 0]);

  const spread8 = generateModulationPhases(8, 'uniformSpread', 1337);
  assert.equal(spread8.length, 8);
  assert.equal(new Set(spread8.map((v) => v.toFixed(6))).size, 8);

  const seedA = generateModulationPhases(4, 'independentSeeded', 4242);
  const seedB = generateModulationPhases(4, 'independentSeeded', 4242);
  assert.deepEqual(seedA, seedB);

  const rates = generateModulationRates(4, 0.5, 0.3, 'multiRateSine');
  assert.equal(rates.length, 4);
  assert.equal(new Set(rates.map((r) => r.toFixed(6))).size, 4, 'Multi-rate sine must produce distinct line rates');
  for (const r of rates) {
    assert.ok(r >= 0.02 && r <= 12.0);
  }
});

test('Deterministic smooth random generator is bit-exact reproducible and strictly bounded in [-1, 1]', () => {
  const n = 4;
  const runOnce = (curve: 'smoothstep' | 'cosine' | 'cubicHermite') => {
    const prng = new Uint32Array(n);
    const startVal = new Float64Array(n);
    const targetVal = new Float64Array(n);
    const stepPos = new Float64Array(n);
    const stepInc = new Float64Array(n).fill(1.2 / 48000);
    const curveIdx = SMOOTH_RANDOM_CURVE_INDEX[curve];
    for (let i = 0; i < n; i++) {
      initSmoothRandomLineState(prng, startVal, targetVal, stepPos, i, 3401 + i * 17, i * 0.25);
    }
    const out = new Float64Array(4000);
    let maxStepDelta = 0;
    let prev0 = 0;
    for (let t = 0; t < out.length; t++) {
      for (let i = 0; i < n; i++) {
        const q = stepSmoothRandomLine(prng, startVal, targetVal, stepPos, stepInc, i, curveIdx);
        assert.ok(Number.isFinite(q) && q >= -1.000001 && q <= 1.000001, `SmoothRandom out of [-1, 1]: ${q}`);
        if (i === 0) {
          if (t > 0) maxStepDelta = Math.max(maxStepDelta, Math.abs(q - prev0));
          prev0 = q;
          out[t] = q;
        }
      }
    }
    return { out, maxStepDelta };
  };

  for (const curve of ['smoothstep', 'cosine', 'cubicHermite'] as const) {
    const a = runOnce(curve);
    const b = runOnce(curve);
    assert.deepEqual(Array.from(a.out), Array.from(b.out), `SmoothRandom (${curve}) must be deterministic`);
    assert.ok(a.maxStepDelta < 0.01, `SmoothRandom (${curve}) velocity jump too high: ${a.maxStepDelta}`);
  }
});

test('Analytical Doppler pitch deviation formula matches exact physical relation', () => {
  const est = estimateLinePitchDeviation('sine', 0.5, 0.5, 48000);
  const expectedV = 2 * Math.PI * 0.5 * 0.0005;
  const expectedCentsDown = Math.abs(1200 * Math.log2(1 - expectedV));
  assert.ok(Math.abs(est.maxVelocitySamplesPerSample - expectedV) < 1e-7);
  assert.ok(Math.abs(est.peakPitchCentsAbs - expectedCentsDown) < 1e-3);
  assert.equal(est.regime, 'LOW_ESTIMATED_PITCH_DEVIATION');
  assert.equal(est.excessivePitchWarning, false);

  const high = computePitchDeviationFromVelocity(0.015, 0.01);
  assert.equal(high.excessivePitchWarning, true);
  assert.equal(classifyPitchRegime(high.peakPitchCentsAbs), 'CREATIVE_CHORUS');
  assert.equal(classifyPitchRegime(0), 'STATIC');

  const ph = new Float64Array([0]);
  const inc = new Float64Array([0.25]);
  assert.ok(Math.abs(stepLutSineOscillator(ph, inc, 0) - 0) < 1e-6);
  assert.ok(Math.abs(stepLutSineOscillator(ph, inc, 0) - 1) < 1e-6);
});

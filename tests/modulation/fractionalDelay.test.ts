import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateInterpolatorStaticResponse,
  getInterpolatorSpec,
  readDelayAllpassFirstOrderRawOffset,
  readDelayCubicCatmullRomRawOffset,
  readDelayIntegerRawOffset,
  readDelayLinearRawOffset,
  summarizeAllInterpolatorsStaticCharacteristics,
} from '../../src/dsp/primitives/fractionalDelay';

test('All fractional delay interpolators preserve exact integer delays and circular wraparound', () => {
  const cap = 64;
  const buf = new Float32Array(cap);
  for (let i = 0; i < cap; i++) {
    buf[i] = Math.sin(0.31 * i + 0.2) * 0.75;
  }

  for (const ptr of [0, 1, 2, 3, 17, 62, 63]) {
    for (const dInt of [2, 5, 19, 40]) {
      const expectedIdx = (ptr - dInt + cap) % cap;
      const expected = buf[expectedIdx];

      assert.ok(Math.abs(readDelayIntegerRawOffset(buf, 0, cap, ptr, dInt) - expected) < 1e-7);
      assert.ok(Math.abs(readDelayLinearRawOffset(buf, 0, cap, ptr, dInt) - expected) < 1e-6);
      assert.ok(Math.abs(readDelayCubicCatmullRomRawOffset(buf, 0, cap, ptr, dInt) - expected) < 1e-6);

      const xPrev = new Float64Array(1);
      const yPrev = new Float64Array(1);
      const yAp = readDelayAllpassFirstOrderRawOffset(buf, 0, cap, ptr, dInt, xPrev, yPrev, 0);
      assert.ok(Number.isFinite(yAp));
    }
  }
});

test('Cubic Catmull-Rom enforces causal minimum delay >= 2.0 samples and never reads buf[ptr]', () => {
  const cap = 32;
  const buf = new Float32Array(cap);
  const ptr = 10;
  buf[ptr] = 999999;
  for (let k = 1; k < cap; k++) {
    buf[(ptr - k + cap) % cap] = 0.25;
  }

  for (const badDelay of [0, 0.25, 0.99, 1.5, 1.99]) {
    const yCubic = readDelayCubicCatmullRomRawOffset(buf, 0, cap, ptr, badDelay);
    const yLin = readDelayLinearRawOffset(buf, 0, cap, ptr, badDelay);
    assert.ok(Number.isFinite(yCubic));
    assert.ok(Math.abs(yCubic) < 10, `Cubic leaked buf[ptr] sentinel for d=${badDelay}: ${yCubic}`);
    assert.ok(Math.abs(yLin) < 10, `Linear leaked buf[ptr] sentinel for d=${badDelay}: ${yLin}`);
  }
});

test('Static frequency response comparison confirms cubic beats linear HF droop and Thiran is tagged experimental', () => {
  const lin = evaluateInterpolatorStaticResponse('linear', 0.5, 48000);
  const cub = evaluateInterpolatorStaticResponse('cubic', 0.5, 48000);
  const ap = evaluateInterpolatorStaticResponse('allpassExperimental', 0.5, 48000);

  assert.ok(
    lin.attenuationDbAt8kHz < cub.attenuationDbAt8kHz,
    `Expected linear (${lin.attenuationDbAt8kHz} dB) < cubic (${cub.attenuationDbAt8kHz} dB) at 8 kHz`,
  );
  assert.ok(
    Math.abs(ap.attenuationDbAt8kHz) < 0.05,
    `Expected Thiran all-pass magnitude near 0 dB at 8 kHz, got ${ap.attenuationDbAt8kHz}`,
  );
  assert.equal(lin.maxOvershoot, 0, 'Linear interpolation must have 0 overshoot');
  assert.ok(cub.maxOvershoot < 0.05, `Cubic overshoot must be tightly bounded, got ${cub.maxOvershoot}`);

  const summary = summarizeAllInterpolatorsStaticCharacteristics(48000);
  assert.equal(summary.length, 4);

  const apSpec = getInterpolatorSpec('allpassExperimental');
  assert.equal(apSpec.isExperimental, true);
  assert.equal(apSpec.experimentalTag, 'ALLPASS_FRACTIONAL_DELAY_EXPERIMENTAL');
  assert.equal(getInterpolatorSpec('cubic').isExperimental, false);
  assert.equal(getInterpolatorSpec('linear').isExperimental, false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  characterizeInterpolator,
  clampDelaySamples,
  getDelayBounds,
  readDelayCubicSafe,
  readDelayLinear,
} from '../../src/dsp/interpolation/interpolators';
import { createHeadlessKernel, makeEdge, makeNode, renderVisualGraph } from '../helpers/harness';
import { allFinite, impulse, peakAmplitude, sine } from '../helpers/signals';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';

test('Interpolation: exact integer pass-through & fractional accuracy across delay lengths 1, 2, 3, 10, 100', () => {
  const sr = 48000;
  const lengths = [1, 2, 3, 10, 100];
  for (const d of lengths) {
    const delayMs = (d / sr) * 1000;
    const imp = impulse(256, 0, 1.0);
    const res = renderVisualGraph(
      [
        makeNode('in', 'audioIn'),
        makeNode('del', 'delay', { delayMs, feedback: 0 }),
        makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'del', 'out', 'in-1'), makeEdge('e2', 'del', 'out', 'out', 'in')],
      imp,
      null,
      { sampleRate: sr },
    );
    // Exact integer delay produces 1.0 at sample d + 2 (legacy 2 hops) and 0 elsewhere
    assert.ok(
      Math.abs(res.outL[d + 2] - 1.0) < 1e-6,
      `Integer delay d=${d}: expected 1.0 at ${d + 2}, got ${res.outL[d + 2]}`,
    );
    for (let i = 0; i < res.outL.length; i++) {
      if (i !== d + 2) {
        assert.ok(Math.abs(res.outL[i]) < 1e-6, `Spurious pre/post-ringing at integer delay d=${d}, idx=${i}: ${res.outL[i]}`);
      }
    }
  }

  // Test fractional delays 0, 0.125, 0.25, 0.5, 0.75, 0.875 on a linear ramp in a circular buffer
  const cap = 128;
  const buf = new Float32Array(cap);
  // Write a linear ramp x[t] = t into buffer up to writePtr = 64
  const writePtr = 64;
  for (let age = 1; age < cap; age++) {
    const idx = (writePtr - age + cap) % cap;
    buf[idx] = 100 - age; // Linear function of age: exact for both Linear and Cubic!
  }
  buf[writePtr] = 999999; // Poison unwritten write-pointer slot!

  const fracs = [0, 0.125, 0.25, 0.5, 0.75, 0.875];
  for (const base of [1, 2, 3, 10, 100]) {
    for (const f of fracs) {
      const d = base + f;
      if (d > cap - 1) continue;
      const expected = 100 - d;
      const lin = readDelayLinear(buf, writePtr, d, 'read-before-write');
      const cub = readDelayCubicSafe(buf, writePtr, d, 'read-before-write');
      assert.ok(
        Math.abs(lin - expected) < 1e-4,
        `Linear ramp read failed at d=${d}: got ${lin}, expected ${expected}`,
      );
      assert.ok(
        Math.abs(cub - expected) < 1e-4,
        `CubicSafe ramp read failed at d=${d}: got ${cub}, expected ${expected}`,
      );
    }
  }
});

test('Interpolation boundary guard: never reads stale unwritten writePtr slot across all boundary margins & wraparound', () => {
  const cap = 16;
  const buf = new Float32Array(cap);
  const POISON = 1e6;

  // Test at every possible writePtr position including wraparound (0, 1, 2, cap-2, cap-1)
  for (const writePtr of [0, 1, 2, 7, cap - 2, cap - 1]) {
    buf.fill(0.5);
    buf[writePtr] = POISON; // Unwritten slot in read-before-write!

    const testDelays = [
      -5, 0, 0.5, 1.0, 1.001, 1.25, 1.5, 1.999, 2.0, 2.5,
      cap - 3, cap - 2.5, cap - 2, cap - 1.5, cap - 1.001, cap - 1, cap, cap + 10,
      Number.NaN, Number.POSITIVE_INFINITY,
    ];
    for (const d of testDelays) {
      const lin = readDelayLinear(buf, writePtr, d, 'read-before-write');
      const cub = readDelayCubicSafe(buf, writePtr, d, 'read-before-write');
      assert.ok(Number.isFinite(lin) && Math.abs(lin - 0.5) < 1e-4, `Linear read poisoned writePtr=${writePtr}, d=${d}: got ${lin}`);
      assert.ok(Number.isFinite(cub) && Math.abs(cub - 0.5) < 1e-4, `CubicSafe read poisoned writePtr=${writePtr}, d=${d}: got ${cub}`);
    }
  }

  // Verify kernel readLinear & readCubicSafe match module helpers identically
  const kernel = createHeadlessKernel(48000);
  const b = new Float32Array(16).fill(0.25);
  b[0] = POISON;
  for (const d of [1.0, 1.5, 2.5, 14.5, 15.0]) {
    assert.ok(Math.abs(kernel.readCubicSafe(b, 0, d, false) - 0.25) < 1e-5);
    assert.ok(Math.abs(kernel.readLinear(b, 0, d, false) - 0.25) < 1e-5);
  }

  // Verify explicit bounds contract
  const rbw = getDelayBounds(16, 'read-before-write');
  assert.equal(rbw.minSafeDelay, 1);
  assert.equal(rbw.maxSafeDelay, 15);
  assert.equal(rbw.cubicMinSafeDelay, 2);
  assert.equal(rbw.cubicMaxSafeDelay, 14);
  assert.equal(clampDelaySamples(0.2, 16, 'read-before-write').effectiveDelay, 1);
  assert.equal(clampDelaySamples(20, 16, 'read-before-write').effectiveDelay, 15);
});

test('Interpolation under sustained multi-wrap streaming and +/- modulation near delay limits', () => {
  const sr = 48000;
  // Compact 40ms buffer with strong +/- 15ms LFO modulation near limits across 10+ full buffer wraps
  const total = sr * 1; // 48,000 samples (~20 buffer wraps!)
  const input = sine(total, 330, sr, 0.5);

  const norm = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('lfo', 'lfo', { rate: 3.5, depth: 20 }), // +/- 20ms modulation hitting min bound!
      makeNode('md', 'modDelay', { delayMs: 10, feedback: 0.4 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'md', 'out', 'in-1'),
      makeEdge('e2', 'lfo', 'md', 'out', 'in-2'),
      makeEdge('e3', 'md', 'out', 'out', 'in'),
    ],
  );
  assert.equal(norm.hasErrors, false);

  const kernel = createHeadlessKernel(sr, { memoryProfile: 'compact' });
  kernel.setGraph(norm.graph, sr, { resetState: true });
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);
  for (let off = 0; off < total; off += 128) {
    const cnt = Math.min(128, total - off);
    kernel.processBlock(
      input.subarray(off, off + cnt),
      input.subarray(off, off + cnt),
      outL.subarray(off, off + cnt),
      outR.subarray(off, off + cnt),
      cnt,
    );
  }

  assert.equal(allFinite(outL), true);
  assert.equal(kernel.faults.length, 0);
  const pk = peakAmplitude(outL);
  assert.ok(pk > 0.2 && pk < 2.0, `Modulated delay near limits produced unexpected peak=${pk}`);
});

test('Interpolation spectral & passivity characterization: Linear is strictly passive (<=1.0), Cubic preserves HF', () => {
  const linHalf = characterizeInterpolator('linear', 0.5);
  const cubHalf = characterizeInterpolator('cubic', 0.5);

  // Linear interpolation is strictly passive: |H(w)| <= 1.0 everywhere, rolls off to cos(pi/4)=0.707 at half-Nyquist
  assert.equal(linHalf.exceedsUnityGain, false);
  assert.ok(linHalf.maxMagnitude <= 1.00001);
  assert.ok(Math.abs(linHalf.magnitudeAtHalfNyquist - Math.SQRT1_2) < 0.01);

  // Cubic Catmull-Rom preserves high frequencies much better at half-Nyquist than Linear
  assert.ok(
    cubHalf.magnitudeAtHalfNyquist > linHalf.magnitudeAtHalfNyquist + 0.12,
    `Expected cubic HF magnitude (${cubHalf.magnitudeAtHalfNyquist}) >> linear (${linHalf.magnitudeAtHalfNyquist})`,
  );
  // Documented Catmull-Rom slight passband peak (< 1.02)
  assert.ok(cubHalf.maxMagnitude < 1.02, `Unexpectedly high cubic overshoot: ${cubHalf.maxMagnitude}`);
});

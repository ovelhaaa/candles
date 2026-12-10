import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateDelayDistribution,
  generateCoefficientPattern,
  diffusionMacroToBaseGain,
  isPrimeInteger,
  gcd,
} from '../../src/dsp/diffusion';

test('M3.1.5 — Delay distribution strategies A–F are deterministic across repeated calls', () => {
  const strategies = [
    'linear',
    'geometric',
    'primeOriented',
    'seededRandom',
    'decorrelated',
  ] as const;

  for (const strategy of strategies) {
    const a = generateDelayDistribution({
      strategy,
      stages: 6,
      sampleRate: 48000,
      minDelayMs: 2.5,
      maxDelayMs: 22.0,
      seed: 4242,
    });
    const b = generateDelayDistribution({
      strategy,
      stages: 6,
      sampleRate: 48000,
      minDelayMs: 2.5,
      maxDelayMs: 22.0,
      seed: 4242,
    });
    assert.equal(a.ok, true, `${strategy} should succeed`);
    assert.deepEqual(a.effectiveSamples, b.effectiveSamples, `${strategy} must be deterministic`);
    assert.equal(a.effectiveSamples.length, 6);
    assert.equal(a.diagnostics.hasDuplicates, false, `${strategy} should have no duplicate sample delays`);
  }
});

test('M3.1.5 — Prime-oriented and decorrelated strategies produce primes and minimize pairwise GCD', () => {
  const primeRes = generateDelayDistribution({
    strategy: 'primeOriented',
    stages: 6,
    sampleRate: 48000,
    minDelayMs: 3.0,
    maxDelayMs: 25.0,
    seed: 1337,
  });
  assert.equal(primeRes.ok, true);
  for (const s of primeRes.effectiveSamples) {
    assert.equal(isPrimeInteger(s), true, `Expected prime sample count, got ${s}`);
  }
  // Distinct primes are strictly pairwise coprime (GCD = 1)
  for (let i = 0; i < primeRes.effectiveSamples.length; i++) {
    for (let j = i + 1; j < primeRes.effectiveSamples.length; j++) {
      assert.equal(gcd(primeRes.effectiveSamples[i], primeRes.effectiveSamples[j]), 1);
    }
  }
  assert.equal(primeRes.diagnostics.pairwiseGcdGt1Count, 0);

  const decRes = generateDelayDistribution({
    strategy: 'decorrelated',
    stages: 6,
    sampleRate: 48000,
    minDelayMs: 3.0,
    maxDelayMs: 25.0,
    seed: 1337,
  });
  assert.equal(decRes.ok, true);
  assert.equal(decRes.diagnostics.hasDuplicates, false);
  assert.ok(decRes.diagnostics.maxPairwiseGcd <= 2, `Decorrelated max GCD should be tiny, got ${decRes.diagnostics.maxPairwiseGcd}`);
});

test('M3.1.5 — Custom strategy respects explicit delays and reports rounding error across 44.1/48/96 kHz', () => {
  for (const sr of [44100, 48000, 96000]) {
    const res = generateDelayDistribution({
      strategy: 'custom',
      stages: 4,
      sampleRate: sr,
      minDelayMs: 1.0,
      maxDelayMs: 30.0,
      customDelaysMs: [3.17, 6.43, 11.29, 19.83],
    });
    assert.equal(res.ok, true);
    assert.equal(res.entries.length, 4);
    for (const e of res.entries) {
      assert.ok(Math.abs(e.roundingErrorMs) <= 1000 / sr + 1e-6);
    }
  }
});

test('M3.1.5 — Infeasible delay budget returns ok=false honestly instead of silently shrinking', () => {
  const res = generateDelayDistribution({
    strategy: 'primeOriented',
    stages: 6,
    sampleRate: 48000,
    minDelayMs: 10.0,
    maxDelayMs: 30.0,
    totalDelayBudgetMs: 15.0, // impossible for 6 stages >= 10 ms
  });
  assert.equal(res.ok, false);
  assert.ok(res.error && res.error.length > 0);
});

test('M3.1.6 — Coefficient patterns enforce safety bounds |g| <= 0.95 / 0.9899 and musical diffusion macro', () => {
  const alt = generateCoefficientPattern({ pattern: 'alternating', stages: 4, baseGain: 0.7 });
  assert.deepEqual(alt.gains.map((x) => Number(x.toFixed(4))), [0.7, -0.7, 0.7, -0.7]);
  assert.equal(alt.clampedAny, false);

  const clamped = generateCoefficientPattern({ pattern: 'allPositive', stages: 4, baseGain: 1.4 });
  assert.equal(clamped.clampedAny, true);
  assert.ok(clamped.maxAbsGain <= 0.95 + 1e-9);

  const hardClamped = generateCoefficientPattern({
    pattern: 'allPositive',
    stages: 4,
    baseGain: 1.4,
    musicalClamp: false,
  });
  assert.equal(hardClamped.clampedAny, true);
  assert.ok(hardClamped.maxAbsGain <= 0.9899 + 1e-9);

  assert.equal(diffusionMacroToBaseGain(0), 0);
  const gMid = diffusionMacroToBaseGain(0.5);
  const gHi = diffusionMacroToBaseGain(1.0);
  assert.ok(gMid > 0.3 && gMid < 0.6);
  assert.ok(gHi > gMid && gHi <= 0.8);
});

/**
 * Independent Analytical Mathematical Reference Fixtures — Candles M1.3
 *
 * Pure closed-form mathematical signals generated completely independently of ReverbDspKernel,
 * used to verify numerical accuracy of Schroeder decay, octave-band RT60, Abel-Huang NED,
 * stereo correlation, and FFT/STFT spectral estimators.
 */

import { createSeededPrng } from '../../src/dsp/analysis/excitations/excitations';

/**
 * Pure exponential envelope: h[n] = exp(-ln(1000) * n / (fs * T60))
 * Since energy is h[n]^2 = exp(-2 * ln(1000) * t / T60), energy drops by exactly 60 dB at t = T60.
 */
export function makeExponentialDecay(
  t60Sec: number,
  sampleRate: number,
  durationSec: number,
  preDelaySec = 0,
): Float32Array {
  const n = Math.round(sampleRate * durationSec);
  const out = new Float32Array(n);
  const start = Math.round(sampleRate * preDelaySec);
  const alpha = Math.log(1000) / (sampleRate * t60Sec);
  for (let i = start; i < n; i++) {
    out[i] = Math.exp(-alpha * (i - start));
  }
  return out;
}

/**
 * Box-Muller standard Gaussian noise generator (zero mean, unit variance).
 */
export function makeGaussianNoise(length: number, seed = 42): Float32Array {
  const rng = createSeededPrng(seed);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 2) {
    const u1 = Math.max(1e-12, rng());
    const u2 = rng();
    const r = Math.sqrt(-2 * Math.log(u1));
    const theta = 2 * Math.PI * u2;
    out[i] = r * Math.cos(theta);
    if (i + 1 < length) out[i + 1] = r * Math.sin(theta);
  }
  return out;
}

/**
 * Exponentially decaying Gaussian noise tail with exact expected RT60 = t60Sec.
 */
export function makeDecayingNoiseTail(
  t60Sec: number,
  sampleRate: number,
  durationSec: number,
  seed = 101,
): Float32Array {
  const n = Math.round(sampleRate * durationSec);
  const noise = makeGaussianNoise(n, seed);
  const alpha = Math.log(1000) / (sampleRate * t60Sec);
  for (let i = 0; i < n; i++) {
    noise[i] *= Math.exp(-alpha * i);
  }
  return noise;
}

/**
 * Double-slope exponential decay: fast early component (t60Fast) + slower late tail (t60Slow).
 */
export function makeDoubleSlopeDecay(
  t60FastSec: number,
  t60SlowSec: number,
  slowMixGain: number,
  sampleRate: number,
  durationSec: number,
): Float32Array {
  const n = Math.round(sampleRate * durationSec);
  const out = new Float32Array(n);
  const aFast = Math.log(1000) / (sampleRate * t60FastSec);
  const aSlow = Math.log(1000) / (sampleRate * t60SlowSec);
  for (let i = 0; i < n; i++) {
    out[i] = Math.exp(-aFast * i) + slowMixGain * Math.exp(-aSlow * i);
  }
  return out;
}

/**
 * Two-band decaying sinusoids: low band (fLow, t60Low) + high band (fHigh, t60High).
 */
export function makeTwoBandDecayingSines(
  fLowHz: number,
  t60LowSec: number,
  fHighHz: number,
  t60HighSec: number,
  sampleRate: number,
  durationSec: number,
): Float32Array {
  const n = Math.round(sampleRate * durationSec);
  const out = new Float32Array(n);
  const aLow = Math.log(1000) / (sampleRate * t60LowSec);
  const aHigh = Math.log(1000) / (sampleRate * t60HighSec);
  const wLow = (2 * Math.PI * fLowHz) / sampleRate;
  const wHigh = (2 * Math.PI * fHighHz) / sampleRate;
  for (let i = 0; i < n; i++) {
    out[i] = Math.exp(-aLow * i) * Math.sin(wLow * i) + Math.exp(-aHigh * i) * Math.sin(wHigh * i);
  }
  return out;
}

/**
 * Sparse periodic impulse train (low echo density).
 */
export function makeSparseImpulseTrain(
  periodMs: number,
  sampleRate: number,
  durationSec: number,
  decayPerPulse = 0.9,
): Float32Array {
  const n = Math.round(sampleRate * durationSec);
  const out = new Float32Array(n);
  const stride = Math.max(1, Math.round((periodMs / 1000) * sampleRate));
  let amp = 1.0;
  for (let i = 0; i < n; i += stride) {
    out[i] = amp;
    amp *= decayPerPulse;
  }
  return out;
}

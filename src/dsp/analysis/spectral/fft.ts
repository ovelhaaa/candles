/**
 * Iterative Radix-2 Cooley-Tukey FFT — Candles M1.3.1
 *
 * Pure TypeScript O(N log N) Float64 FFT with zero external dependencies.
 * Supports full-IR FFT sizes up to 2^20 (1,048,576 samples) with explicit
 * coherent window gain reporting and zero silent truncation.
 */

export function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * In-place iterative Radix-2 Cooley-Tukey FFT on Float64Arrays `re` and `im` (length must be power of 2).
 */
export function fftRadix2InPlace(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  if (n <= 1) return;
  if ((n & (n - 1)) !== 0) {
    throw new Error(`FFT size must be a power of 2, got ${n}`);
  }

  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (sign * 2 * Math.PI) / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);

    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;

        const nextWRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextWRe;
      }
    }
  }

  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

/**
 * Computes single-sided magnitude spectrum |X[k]| in linear units for a real signal slice.
 * Also returns the exact coherent window sum (sum(w[n])) for accurate amplitude normalization.
 */
export function computeRealMagnitudeSpectrumWithGain(
  signal: Float32Array,
  fftSize: number,
  applyHannWindow = false,
): { magnitude: Float64Array; analyzedSamples: number; coherentGain: number } {
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const copyLen = Math.min(signal.length, fftSize);
  let coherentGain = copyLen;

  if (applyHannWindow && copyLen > 1) {
    coherentGain = 0;
    const invDenom = 1 / (copyLen - 1);
    for (let i = 0; i < copyLen; i++) {
      const w = 0.5 * (1 - Math.cos(2 * Math.PI * i * invDenom));
      re[i] = signal[i] * w;
      coherentGain += w;
    }
  } else {
    for (let i = 0; i < copyLen; i++) {
      re[i] = signal[i];
    }
  }

  fftRadix2InPlace(re, im, false);
  const numBins = (fftSize >> 1) + 1;
  const magnitude = new Float64Array(numBins);
  for (let k = 0; k < numBins; k++) {
    magnitude[k] = Math.hypot(re[k], im[k]);
  }
  return { magnitude, analyzedSamples: copyLen, coherentGain };
}

/**
 * Backwards-compatible wrapper returning only the single-sided magnitude array.
 */
export function computeRealMagnitudeSpectrum(
  signal: Float32Array,
  fftSize: number,
  applyHannWindow = false,
): Float64Array {
  return computeRealMagnitudeSpectrumWithGain(signal, fftSize, applyHannWindow).magnitude;
}

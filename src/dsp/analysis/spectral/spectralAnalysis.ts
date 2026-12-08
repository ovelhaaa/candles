/**
 * Spectral Analysis & STFT Spectrogram — Candles M1.3
 *
 * Computes:
 *   - Full magnitude spectrum (dB) via O(N log N) Radix-2 FFT
 *   - Log-frequency downsampled curve for smooth UI plotting (20 Hz .. Nyquist)
 *   - STFT time-frequency spectrogram (Hann window, configurable FFT/hop size)
 *
 * Scientific honesty:
 *   - Labels the spectrum `transfer_function_magnitude` ONLY when system is LTI AND
 *     excitation is an impulse (`unitImpulse` / `scaledImpulse`).
 *   - Labels it `excitation_response_spectrum` for LTV, NONLINEAR, UNKNOWN, or non-impulse stimuli.
 */

import { ExcitationKind, SpectralResult, SystemClass } from '../types';
import { computeRealMagnitudeSpectrum, fftRadix2InPlace, nextPowerOfTwo } from './fft';

export interface SpectralAnalysisOptions {
  stftFftSize?: number;
  stftHopSize?: number;
  maxStftFrames?: number;
  maxGlobalFftSize?: number;
  systemClass: SystemClass;
  excitationKind: ExcitationKind;
  excitationAmplitude: number;
}

export function analyzeSpectrumAndStft(
  channelL: Float32Array,
  channelR: Float32Array,
  sampleRate: number,
  options: SpectralAnalysisOptions,
): SpectralResult {
  const warnings: string[] = [];
  const isTransferFunction =
    options.systemClass === 'LTI' &&
    (options.excitationKind === 'unitImpulse' || options.excitationKind === 'scaledImpulse');

  const spectrumKind = isTransferFunction
    ? 'transfer_function_magnitude'
    : 'excitation_response_spectrum';
  const spectrumLabel = isTransferFunction
    ? 'LTI Transfer Function Magnitude |H(f)| (dB)'
    : `Excitation Response Spectrum (${options.systemClass} / ${options.excitationKind})`;

  if (!isTransferFunction) {
    warnings.push(
      `Spectrum reflects the excitation response (${options.systemClass}, ${options.excitationKind}) rather than a stationary LTI transfer function.`,
    );
  }

  // Global magnitude FFT (capped at 65536 for fast worker execution; gives 0.73 Hz resolution at 48 kHz)
  const maxGlobalFft = options.maxGlobalFftSize ?? 65536;
  const fftSize = Math.min(maxGlobalFft, Math.max(512, nextPowerOfTwo(Math.min(channelL.length, maxGlobalFft))));

  // For impulse responses, rectangular window preserves exact transfer function H(z);
  // for continuous non-impulse excitations, apply Hann window to reduce spectral leakage.
  const useWindow = options.excitationKind !== 'unitImpulse' && options.excitationKind !== 'scaledImpulse';
  const magL = computeRealMagnitudeSpectrum(channelL, fftSize, useWindow);
  const magR = computeRealMagnitudeSpectrum(channelR, fftSize, useWindow);

  // Normalize impulse transfer function by excitation amplitude so scaled impulses show true |H(f)|
  const normScale =
    isTransferFunction && Math.abs(options.excitationAmplitude) > 1e-12
      ? 1 / Math.abs(options.excitationAmplitude)
      : useWindow
        ? 2 / Math.min(channelL.length, fftSize)
        : 1;

  const numBins = magL.length;
  const frequenciesHz = new Float32Array(numBins);
  const magnitudeDbL = new Float32Array(numBins);
  const magnitudeDbR = new Float32Array(numBins);
  const binHz = sampleRate / fftSize;

  for (let k = 0; k < numBins; k++) {
    frequenciesHz[k] = k * binHz;
    const vL = magL[k] * normScale;
    const vR = magR[k] * normScale;
    magnitudeDbL[k] = vL > 1e-7 ? 20 * Math.log10(vL) : -140;
    magnitudeDbR[k] = vR > 1e-7 ? 20 * Math.log10(vR) : -140;
  }

  // Build log-spaced plot points (20 Hz .. 0.49 * sampleRate) with local peak-averaging
  const plotCount = 240;
  const fMin = 20;
  const fMax = Math.min(20000, sampleRate * 0.48);
  const plotFreqHz = new Float32Array(plotCount);
  const plotMagDbL = new Float32Array(plotCount);
  const plotMagDbR = new Float32Array(plotCount);

  for (let i = 0; i < plotCount; i++) {
    const frac0 = i / (plotCount - 1);
    const frac1 = Math.min(1, (i + 1) / (plotCount - 1));
    const f0 = fMin * Math.pow(fMax / fMin, frac0);
    const f1 = fMin * Math.pow(fMax / fMin, frac1);
    plotFreqHz[i] = f0;

    const kStart = Math.max(1, Math.min(numBins - 1, Math.floor(f0 / binHz)));
    const kEnd = Math.max(kStart, Math.min(numBins - 1, Math.ceil(f1 / binHz)));
    let sumPowL = 0;
    let sumPowR = 0;
    let cnt = 0;
    for (let k = kStart; k <= kEnd; k++) {
      const aL = magL[k] * normScale;
      const aR = magR[k] * normScale;
      sumPowL += aL * aL;
      sumPowR += aR * aR;
      cnt++;
    }
    const rmsL = Math.sqrt(sumPowL / Math.max(1, cnt));
    const rmsR = Math.sqrt(sumPowR / Math.max(1, cnt));
    plotMagDbL[i] = rmsL > 1e-7 ? 20 * Math.log10(rmsL) : -140;
    plotMagDbR[i] = rmsR > 1e-7 ? 20 * Math.log10(rmsR) : -140;
  }

  // STFT Spectrogram (mono mix (L+R)/2, Hann window, bounded frame count for crisp UI rendering)
  const stftFftSize = Math.max(256, nextPowerOfTwo(options.stftFftSize ?? 2048));
  const rawHop = Math.max(64, options.stftHopSize ?? 512);
  const maxFrames = options.maxStftFrames ?? 180;
  const sigLen = channelL.length;
  const estFrames = Math.max(1, Math.floor(Math.max(0, sigLen - stftFftSize) / rawHop) + 1);
  const hopSize = estFrames > maxFrames ? Math.ceil(Math.max(1, sigLen - stftFftSize) / maxFrames) : rawHop;
  const numFrames = Math.max(1, Math.min(maxFrames, Math.floor(Math.max(0, sigLen - stftFftSize) / hopSize) + 1));

  // Downsample frequency bins to 128 linear bins (or full bins if smaller) for compact spectrogram
  const fullBins = (stftFftSize >> 1) + 1;
  const stftBins = Math.min(128, fullBins);
  const binGroup = fullBins / stftBins;

  const hann = new Float64Array(stftFftSize);
  let hannSum = 0;
  for (let i = 0; i < stftFftSize; i++) {
    const v = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (stftFftSize - 1)));
    hann[i] = v;
    hannSum += v;
  }
  const stftNorm = 2 / Math.max(1e-9, hannSum);

  const re = new Float64Array(stftFftSize);
  const im = new Float64Array(stftFftSize);
  const timesSec = new Float32Array(numFrames);
  const stftFreqs = new Float32Array(stftBins);
  const magnitudesDb = new Float32Array(numFrames * stftBins);

  for (let b = 0; b < stftBins; b++) {
    stftFreqs[b] = ((b + 0.5) * binGroup * sampleRate) / stftFftSize;
  }

  let maxDb = -120;
  for (let f = 0; f < numFrames; f++) {
    const start = f * hopSize;
    timesSec[f] = (start + stftFftSize * 0.5) / sampleRate;
    re.fill(0);
    im.fill(0);
    const limit = Math.min(stftFftSize, sigLen - start);
    for (let i = 0; i < limit; i++) {
      re[i] = 0.5 * (channelL[start + i] + channelR[start + i]) * hann[i];
    }
    fftRadix2InPlace(re, im, false);

    const rowOffset = f * stftBins;
    for (let b = 0; b < stftBins; b++) {
      const k0 = Math.floor(b * binGroup);
      const k1 = Math.max(k0 + 1, Math.min(fullBins, Math.floor((b + 1) * binGroup)));
      let peakMag = 0;
      for (let k = k0; k < k1; k++) {
        const m = Math.hypot(re[k], im[k]) * stftNorm;
        if (m > peakMag) peakMag = m;
      }
      const db = peakMag > 1e-6 ? 20 * Math.log10(peakMag) : -120;
      magnitudesDb[rowOffset + b] = db;
      if (db > maxDb) maxDb = db;
    }
  }

  const minDb = Math.max(-110, maxDb - 90);

  return {
    spectrumKind,
    spectrumLabel,
    fftSize,
    sampleRate,
    frequenciesHz,
    magnitudeDbL,
    magnitudeDbR,
    plotFreqHz,
    plotMagDbL,
    plotMagDbR,
    stft: {
      fftSize: stftFftSize,
      hopSize,
      windowType: 'hann',
      numFrames,
      numBins: stftBins,
      timesSec,
      frequenciesHz: stftFreqs,
      magnitudesDb,
      minDb,
      maxDb,
    },
    warnings,
  };
}

/**
 * Spectral Analysis & Multichannel STFT Spectrogram — Candles M1.3.1 (M1.3.1-B & M1.3.1-C)
 *
 * M1.3.1-B (Eliminate Silent 65,536-Sample Truncation):
 *   - Supports explicit spectral modes:
 *       * 'full' (default): analyzes the ENTIRE captured IR with zero-padding to next power of 2
 *         (up to configurable memory cap, default 2^20 = 1,048,576 samples). Never silently drops
 *         echoes after 65,536 samples; if signal exceeds maxGlobalFftSize, sets `isTruncated = true`
 *         and emits explicit coverage warnings.
 *       * 'region': analyzes an explicit time interval [startSec, endSec].
 *       * 'preview': fast bounded preview (default 65,536 samples) explicitly flagged as preview/truncated.
 *   - Emits full `SpectralCoverage` metadata and never claims zero-padding increases physical resolution.
 *
 * M1.3.1-C (Multichannel Spectrogram):
 *   - Supports 5 explicit channel modes:
 *       * 'combinedEnergy' (default): P_combined[k] = |X_L[k]|^2 + |X_R[k]|^2 (ZERO phase cancellation for L = -R!)
 *       * 'left': L channel
 *       * 'right': R channel
 *       * 'mid': (L + R) / sqrt(2) (energy-preserving orthogonal convention)
 *       * 'side': (L - R) / sqrt(2) (energy-preserving orthogonal convention)
 */

import {
  ExcitationKind,
  MeasurementValidity,
  SpectralCoverage,
  SpectralMode,
  SpectralRegionConfig,
  SpectralResult,
  SpectrogramChannelMode,
  StftSpectrogramData,
  SystemClass,
} from '../types';
import { computeRealMagnitudeSpectrumWithGain, fftRadix2InPlace, nextPowerOfTwo } from './fft';

const INV_SQRT2 = Math.SQRT1_2;
const DEFAULT_FULL_MAX_FFT = 1_048_576; // 2^20 (~21.8s @ 48 kHz without truncation)
const DEFAULT_PREVIEW_MAX_FFT = 65_536;

export interface SpectralAnalysisOptions {
  spectralMode?: SpectralMode;
  spectralRegion?: SpectralRegionConfig;
  maxGlobalFftSize?: number;
  spectrogramChannel?: SpectrogramChannelMode;
  stftFftSize?: number;
  stftHopSize?: number;
  maxStftFrames?: number;
  systemClass: SystemClass;
  excitationKind: ExcitationKind;
  excitationAmplitude: number;
  measurementValidity?: MeasurementValidity;
  validityReasons?: string[];
}

export interface MultichannelStftOptions {
  channelMode?: SpectrogramChannelMode;
  stftFftSize?: number;
  stftHopSize?: number;
  maxStftFrames?: number;
}

/**
 * Computes a multichannel STFT spectrogram supporting 'combinedEnergy', 'left', 'right', 'mid', and 'side'.
 *
 * Conventions:
 *   - Mid  = (L + R) / sqrt(2)
 *   - Side = (L - R) / sqrt(2)
 *   - combinedEnergy: P_combined[k] = |X_L[k]|^2 + |X_R[k]|^2, displayed as 10*log10(P_combined[k] * norm^2)
 *     so out-of-phase stereo signals (L = -R) NEVER cancel and Parseval energy is conserved:
 *     P_combined[k] === P_M[k] + P_S[k] === P_L[k] + P_R[k].
 */
export function computeMultichannelSpectrogram(
  channelL: Float32Array,
  channelR: Float32Array,
  sampleRate: number,
  options: MultichannelStftOptions = {},
): StftSpectrogramData {
  const channelMode: SpectrogramChannelMode = options.channelMode ?? 'combinedEnergy';
  const stftFftSize = Math.max(256, nextPowerOfTwo(options.stftFftSize ?? 2048));
  const rawHop = Math.max(16, options.stftHopSize ?? 512);
  const maxFrames = options.maxStftFrames ?? 180;
  const sigLen = Math.min(channelL.length, channelR.length);
  const estFrames = Math.max(1, Math.floor(Math.max(0, sigLen - stftFftSize) / rawHop) + 1);
  const hopSize = estFrames > maxFrames ? Math.ceil(Math.max(1, sigLen - stftFftSize) / maxFrames) : rawHop;
  const numFrames = Math.max(1, Math.min(maxFrames, Math.floor(Math.max(0, sigLen - stftFftSize) / hopSize) + 1));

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
  // Coherent single-sided sinusoid normalization: 2 / sum(hann)
  const stftNorm = 2 / Math.max(1e-9, hannSum);
  const dbFloor = -120;

  const reA = new Float64Array(stftFftSize);
  const imA = new Float64Array(stftFftSize);
  const reB = channelMode === 'combinedEnergy' ? new Float64Array(stftFftSize) : null;
  const imB = channelMode === 'combinedEnergy' ? new Float64Array(stftFftSize) : null;

  const timesSec = new Float32Array(numFrames);
  const stftFreqs = new Float32Array(stftBins);
  const magnitudesDb = new Float32Array(numFrames * stftBins);

  for (let b = 0; b < stftBins; b++) {
    stftFreqs[b] = ((b + 0.5) * binGroup * sampleRate) / stftFftSize;
  }

  let maxDb = dbFloor;
  for (let f = 0; f < numFrames; f++) {
    const start = f * hopSize;
    timesSec[f] = (start + stftFftSize * 0.5) / sampleRate;
    reA.fill(0);
    imA.fill(0);
    const limit = Math.min(stftFftSize, sigLen - start);

    if (channelMode === 'combinedEnergy' && reB && imB) {
      reB.fill(0);
      imB.fill(0);
      for (let i = 0; i < limit; i++) {
        const w = hann[i];
        reA[i] = channelL[start + i] * w;
        reB[i] = channelR[start + i] * w;
      }
      fftRadix2InPlace(reA, imA, false);
      fftRadix2InPlace(reB, imB, false);

      const rowOffset = f * stftBins;
      for (let b = 0; b < stftBins; b++) {
        const k0 = Math.floor(b * binGroup);
        const k1 = Math.max(k0 + 1, Math.min(fullBins, Math.floor((b + 1) * binGroup)));
        let peakPower = 0;
        for (let k = k0; k < k1; k++) {
          const pL = reA[k] * reA[k] + imA[k] * imA[k];
          const pR = reB[k] * reB[k] + imB[k] * imB[k];
          const pCombined = (pL + pR) * stftNorm * stftNorm;
          if (pCombined > peakPower) peakPower = pCombined;
        }
        const db = peakPower > 1e-12 ? 10 * Math.log10(peakPower) : dbFloor;
        magnitudesDb[rowOffset + b] = db;
        if (db > maxDb) maxDb = db;
      }
    } else {
      for (let i = 0; i < limit; i++) {
        const l = channelL[start + i];
        const r = channelR[start + i];
        let sample = l;
        if (channelMode === 'right') sample = r;
        else if (channelMode === 'mid') sample = (l + r) * INV_SQRT2;
        else if (channelMode === 'side') sample = (l - r) * INV_SQRT2;
        reA[i] = sample * hann[i];
      }
      fftRadix2InPlace(reA, imA, false);

      const rowOffset = f * stftBins;
      for (let b = 0; b < stftBins; b++) {
        const k0 = Math.floor(b * binGroup);
        const k1 = Math.max(k0 + 1, Math.min(fullBins, Math.floor((b + 1) * binGroup)));
        let peakMag = 0;
        for (let k = k0; k < k1; k++) {
          const m = Math.hypot(reA[k], imA[k]) * stftNorm;
          if (m > peakMag) peakMag = m;
        }
        const db = peakMag > 1e-6 ? 20 * Math.log10(peakMag) : dbFloor;
        magnitudesDb[rowOffset + b] = db;
        if (db > maxDb) maxDb = db;
      }
    }
  }

  const minDb = Math.max(-110, maxDb - 90);
  const normalizationNote =
    channelMode === 'combinedEnergy'
      ? `Hann-windowed spectral power sum P_combined[k] = |X_L[k]|^2 + |X_R[k]|^2 (coherent gain 2/sum(w), dB floor ${dbFloor} dB). Immune to L=-R phase cancellation.`
      : channelMode === 'mid'
        ? `Energy-preserving Mid = (L+R)/sqrt(2), Hann window (coherent gain 2/sum(w), dB floor ${dbFloor} dB).`
        : channelMode === 'side'
          ? `Energy-preserving Side = (L-R)/sqrt(2), Hann window (coherent gain 2/sum(w), dB floor ${dbFloor} dB).`
          : `Single-channel (${channelMode.toUpperCase()}), Hann window (coherent gain 2/sum(w), dB floor ${dbFloor} dB).`;

  return {
    fftSize: stftFftSize,
    hopSize,
    windowType: 'hann',
    channelMode,
    normalizationNote,
    dbFloor,
    numFrames,
    numBins: stftBins,
    timesSec,
    frequenciesHz: stftFreqs,
    magnitudesDb,
    minDb,
    maxDb,
  };
}

export function analyzeSpectrumAndStft(
  channelL: Float32Array,
  channelR: Float32Array,
  sampleRate: number,
  options: SpectralAnalysisOptions,
): SpectralResult {
  const warnings: string[] = [];
  const originalSamples = Math.min(channelL.length, channelR.length);
  const originalDurationSec = originalSamples / sampleRate;
  const mode: SpectralMode = options.spectralMode ?? 'full';

  const isTransferFunction =
    options.systemClass === 'LTI' &&
    (options.excitationKind === 'unitImpulse' || options.excitationKind === 'scaledImpulse');

  const spectrumKind = isTransferFunction
    ? 'transfer_function_magnitude'
    : 'excitation_response_spectrum';

  if (!isTransferFunction) {
    warnings.push(
      `Spectrum reflects the excitation response (${options.systemClass}, ${options.excitationKind}) rather than a stationary LTI transfer function.`,
    );
  }

  // Determine exact analyzed region based on explicit SpectralMode (ZERO silent truncation!)
  let startSample = 0;
  let endSample = originalSamples;
  const maxGlobalFft =
    options.maxGlobalFftSize ??
    (mode === 'preview' ? DEFAULT_PREVIEW_MAX_FFT : DEFAULT_FULL_MAX_FFT);

  if (mode === 'region' && options.spectralRegion) {
    startSample = Math.max(0, Math.min(originalSamples - 1, Math.round(options.spectralRegion.startSec * sampleRate)));
    endSample = Math.max(startSample + 1, Math.min(originalSamples, Math.round(options.spectralRegion.endSec * sampleRate)));
  } else if (mode === 'preview') {
    endSample = Math.min(originalSamples, maxGlobalFft);
  }

  let requestedSliceLen = Math.max(1, endSample - startSample);
  let cappedByMaxFft = false;
  if (requestedSliceLen > maxGlobalFft) {
    endSample = startSample + maxGlobalFft;
    requestedSliceLen = maxGlobalFft;
    cappedByMaxFft = true;
  }

  const sliceL = startSample === 0 && endSample === channelL.length ? channelL : channelL.subarray(startSample, endSample);
  const sliceR = startSample === 0 && endSample === channelR.length ? channelR : channelR.subarray(startSample, endSample);

  const analyzedSamples = requestedSliceLen;
  const analyzedDurationSec = analyzedSamples / sampleRate;
  const coverageRatio = originalSamples > 0 ? analyzedSamples / originalSamples : 0;
  const isTruncated = analyzedSamples < originalSamples;

  const fftSize = Math.min(maxGlobalFft, Math.max(512, nextPowerOfTwo(analyzedSamples)));
  const zeroPaddedSamples = Math.max(0, fftSize - analyzedSamples);
  const binSpacingHz = sampleRate / fftSize;

  const coverageWarnings: string[] = [];
  if (mode === 'preview' && isTruncated) {
    const msg = `Preview spectral mode analyzed only first ${analyzedSamples} of ${originalSamples} samples (${(coverageRatio * 100).toFixed(1)}% of capture; ${analyzedDurationSec.toFixed(2)}s / ${originalDurationSec.toFixed(2)}s).`;
    coverageWarnings.push(msg);
    warnings.push(msg);
  } else if (mode === 'region') {
    const msg = `Selected-region spectral mode analyzed [${(startSample / sampleRate).toFixed(3)}s .. ${(endSample / sampleRate).toFixed(3)}s] (${(coverageRatio * 100).toFixed(1)}% of capture).`;
    coverageWarnings.push(msg);
    warnings.push(msg);
  } else if (cappedByMaxFft) {
    const msg = `Full-IR FFT reached configured maximum FFT size (${maxGlobalFft} samples = ${(maxGlobalFft / sampleRate).toFixed(2)}s); remaining ${(originalDurationSec - analyzedDurationSec).toFixed(2)}s of tail was NOT included in global FFT (isTruncated=true).`;
    coverageWarnings.push(msg);
    warnings.push(msg);
  }

  // For full-IR impulse responses, rectangular window preserves exact discrete-time transfer function H(z);
  // for non-impulse excitations or sub-regions, Hann window controls spectral leakage.
  const useWindow =
    (options.excitationKind !== 'unitImpulse' && options.excitationKind !== 'scaledImpulse') ||
    mode === 'region';
  const windowType: 'rectangular' | 'hann' = useWindow ? 'hann' : 'rectangular';

  const resL = computeRealMagnitudeSpectrumWithGain(sliceL, fftSize, useWindow);
  const resR = computeRealMagnitudeSpectrumWithGain(sliceR, fftSize, useWindow);
  const magL = resL.magnitude;
  const magR = resR.magnitude;

  // Accurate amplitude normalization:
  // - LTI impulse transfer function (rectangular): divide by impulse amplitude so |H(f)| = 0 dB for unit wire
  // - Windowed non-impulse / region spectrum: divide by coherent window gain (2 / sum(w)) for calibrated sinusoid peaks
  const normScale =
    isTransferFunction && !useWindow && Math.abs(options.excitationAmplitude) > 1e-12
      ? 1 / Math.abs(options.excitationAmplitude)
      : useWindow
        ? 2 / Math.max(1e-9, resL.coherentGain)
        : 1;

  const numBins = magL.length;
  const frequenciesHz = new Float32Array(numBins);
  const magnitudeDbL = new Float32Array(numBins);
  const magnitudeDbR = new Float32Array(numBins);

  for (let k = 0; k < numBins; k++) {
    frequenciesHz[k] = k * binSpacingHz;
    const vL = magL[k] * normScale;
    const vR = magR[k] * normScale;
    magnitudeDbL[k] = vL > 1e-7 ? 20 * Math.log10(vL) : -140;
    magnitudeDbR[k] = vR > 1e-7 ? 20 * Math.log10(vR) : -140;
  }

  // Build log-spaced plot points (20 Hz .. 0.48 * sampleRate) using RMS bin-power aggregation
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

    const kStart = Math.max(1, Math.min(numBins - 1, Math.floor(f0 / binSpacingHz)));
    const kEnd = Math.max(kStart, Math.min(numBins - 1, Math.ceil(f1 / binSpacingHz)));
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

  const physicalResHz = analyzedDurationSec > 0 ? 1 / analyzedDurationSec : sampleRate;
  const resolutionNote =
    zeroPaddedSamples > 0
      ? `Zero-padding (+${zeroPaddedSamples} samples to FFT ${fftSize}) interpolates grid spacing to ${binSpacingHz.toFixed(4)} Hz without increasing physical frequency resolution (~${physicalResHz.toFixed(4)} Hz from ${analyzedDurationSec.toFixed(3)}s analyzed window).`
      : `Exact power-of-two window (${fftSize} samples, ${analyzedDurationSec.toFixed(3)}s) with bin spacing ${binSpacingHz.toFixed(4)} Hz.`;

  const coverage: SpectralCoverage = {
    mode,
    originalSamples,
    analyzedSamples,
    originalDurationSec,
    analyzedDurationSec,
    regionStartSec: startSample / sampleRate,
    regionEndSec: endSample / sampleRate,
    fftSize,
    binSpacingHz,
    windowType,
    coverageRatio,
    isTruncated,
    zeroPaddedSamples,
    resolutionNote,
    warnings: coverageWarnings,
  };

  const modeTag =
    mode === 'full' && !isTruncated
      ? 'Full IR'
      : mode === 'region'
        ? `Region ${(startSample / sampleRate).toFixed(2)}–${(endSample / sampleRate).toFixed(2)}s`
        : `Preview (${(coverageRatio * 100).toFixed(0)}%)`;

  const spectrumLabel = isTransferFunction
    ? `LTI Transfer Function |H(f)| — ${modeTag} (dB)`
    : `Excitation Response Spectrum (${options.systemClass} / ${options.excitationKind}) — ${modeTag}`;

  const stft = computeMultichannelSpectrogram(channelL, channelR, sampleRate, {
    channelMode: options.spectrogramChannel ?? 'combinedEnergy',
    stftFftSize: options.stftFftSize,
    stftHopSize: options.stftHopSize,
    maxStftFrames: options.maxStftFrames,
  });

  let measurementValidity: MeasurementValidity = options.measurementValidity ?? 'valid';
  const validityReasons = [...(options.validityReasons ?? [])];
  if (isTruncated && measurementValidity === 'valid') {
    measurementValidity = 'valid_with_caveats';
    validityReasons.push(`Global spectrum covers ${(coverageRatio * 100).toFixed(1)}% of capture (isTruncated=true).`);
  }

  return {
    spectrumKind,
    spectrumLabel,
    measurementValidity,
    validityReasons,
    coverage,
    fftSize,
    sampleRate,
    frequenciesHz,
    magnitudeDbL,
    magnitudeDbR,
    plotFreqHz,
    plotMagDbL,
    plotMagDbR,
    stft,
    warnings,
  };
}

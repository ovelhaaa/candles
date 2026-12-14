/**
 * Pitch Deviation & Sustained-Tone Sideband Analysis — Candles M3.4 (M3.4.22, M3.4.55)
 *
 * Pure TypeScript, zero React/DOM/WebAudio dependencies.
 *
 * Exact physical pitch deviation of a single time-varying delay line m(t) = m_0 + A * sin(2*pi*f_mod*t):
 *   Instantaneous delay velocity:  dm/dt = 2*pi*f_mod * A_sec * cos(2*pi*f_mod*t)  (dimensionless = samples/sample)
 *   Instantaneous playback rate:   r(t)  = 1 - dm/dt
 *   Peak pitch shift upward:       +1200 * log2(1 + v_max)   [cents]
 *   Peak pitch shift downward:     +1200 * log2(1 - v_max)   [cents]
 *
 * Also implements real sustained-tone spectral sideband measurement (Blackman-Harris windowed FFT)
 * directly comparing a modulated FDN output against its static integer reference!
 */

import { estimateSmoothRandomVelocity } from './smoothRandom';
import type {
  ModulationModeName,
  PitchDeviationEstimate,
  PitchRegimeClass,
  SmoothRandomCurveName,
} from './types';

/**
 * Classifies analytical peak pitch deviation (cents) into honest reference regimes.
 * Note: Perceptual audibility depends strongly on source material (piano/sustained chords vs drums);
 * these thresholds are objective analytical guides, NOT substitutes for listening tests!
 */
export function classifyPitchRegime(peakPitchCentsAbs: number): PitchRegimeClass {
  if (!Number.isFinite(peakPitchCentsAbs) || peakPitchCentsAbs <= 1e-6) return 'STATIC';
  if (peakPitchCentsAbs < 3.0) return 'LOW_ESTIMATED_PITCH_DEVIATION';
  if (peakPitchCentsAbs < 10.0) return 'MODERATE_ESTIMATED_PITCH_DEVIATION';
  if (peakPitchCentsAbs < 25.0) return 'NOTICEABLE_MOTION';
  return 'CREATIVE_CHORUS';
}

/**
 * Computes exact ideal single-line Doppler pitch deviation from peak & RMS delay velocity (samples/sample).
 */
export function computePitchDeviationFromVelocity(
  maxVelocitySamplesPerSample: number,
  rmsVelocitySamplesPerSample: number,
): PitchDeviationEstimate {
  const vMax = Math.max(0, Math.min(0.49, Number.isFinite(maxVelocitySamplesPerSample) ? maxVelocitySamplesPerSample : 0));
  const vRms = Math.max(0, Math.min(0.49, Number.isFinite(rmsVelocitySamplesPerSample) ? rmsVelocitySamplesPerSample : 0));

  const peakPitchCentsUp = vMax > 0 ? 1200 * Math.log2(1 + vMax) : 0;
  const peakPitchCentsDown = vMax > 0 ? 1200 * Math.log2(Math.max(1e-6, 1 - vMax)) : 0;
  const peakPitchCentsAbs = Math.max(Math.abs(peakPitchCentsUp), Math.abs(peakPitchCentsDown));
  const regime = classifyPitchRegime(peakPitchCentsAbs);
  const excessivePitchWarning = peakPitchCentsAbs > 15.0;

  let note = 'Static delay line (zero Doppler pitch shift).';
  if (regime === 'LOW_ESTIMATED_PITCH_DEVIATION') {
    note = `Low estimated Doppler pitch excursion (${peakPitchCentsAbs.toFixed(2)} cents peak); audibility depends on source material and requires human listening.`;
  } else if (regime === 'MODERATE_ESTIMATED_PITCH_DEVIATION') {
    note = `Moderate estimated pitch excursion (${peakPitchCentsAbs.toFixed(2)} cents peak); verify audibility on sustained tonal material.`;
  } else if (regime === 'NOTICEABLE_MOTION') {
    note = `Elevated estimated pitch excursion (${peakPitchCentsAbs.toFixed(2)} cents peak); likely audible on sustained pitched tones.`;
  } else if (regime === 'CREATIVE_CHORUS') {
    note = `High estimated pitch excursion (${peakPitchCentsAbs.toFixed(2)} cents peak): explicit chorus/vibrato modulation regime.`;
  }

  return {
    maxVelocitySamplesPerSample: Number(vMax.toFixed(8)),
    rmsVelocitySamplesPerSample: Number(vRms.toFixed(8)),
    peakPitchCentsUp: Number(peakPitchCentsUp.toFixed(4)),
    peakPitchCentsDown: Number(peakPitchCentsDown.toFixed(4)),
    peakPitchCentsAbs: Number(peakPitchCentsAbs.toFixed(4)),
    regime,
    excessivePitchWarning,
    note,
  };
}

/**
 * Computes analytical ideal pitch deviation for a single modulated delay line.
 */
export function estimateLinePitchDeviation(
  mode: ModulationModeName,
  depthMs: number,
  rateHz: number,
  sampleRate = 48000,
  smoothCurve: SmoothRandomCurveName = 'smoothstep',
): PitchDeviationEstimate {
  if (mode === 'none' || depthMs <= 0 || rateHz <= 0) {
    return computePitchDeviationFromVelocity(0, 0);
  }
  const depthSec = Math.max(0, depthMs) * 0.001;
  if (mode === 'smoothRandom') {
    const vel = estimateSmoothRandomVelocity(depthSec * sampleRate, rateHz, sampleRate, smoothCurve);
    return computePitchDeviationFromVelocity(
      vel.peakVelocitySamplesPerSample,
      vel.rmsVelocitySamplesPerSample,
    );
  }
  // Sine / multiRateSine: v_max = 2 * pi * f_mod * A_sec, v_rms = v_max / sqrt(2)
  const vMax = 2 * Math.PI * Math.max(0, rateHz) * depthSec;
  const vRms = vMax * Math.SQRT1_2;
  return computePitchDeviationFromVelocity(vMax, vRms);
}

/**
 * In-place radix-2 Cooley-Tukey FFT for power-of-two N (offline analysis only).
 */
export function computeRadix2FftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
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
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const ang = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(ang);
    const wStepIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const uRe = re[i + k];
        const uIm = im[i + k];
        const vRe = re[i + k + half] * wRe - im[i + k + half] * wIm;
        const vIm = re[i + k + half] * wIm + im[i + k + half] * wRe;
        re[i + k] = uRe + vRe;
        im[i + k] = uIm + vIm;
        re[i + k + half] = uRe - vRe;
        im[i + k + half] = uIm - vIm;
        const nwRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nwRe;
      }
    }
  }
}

export type SidebandWindowType = 'blackmanHarris4' | 'hann';

export interface SustainedToneSidebandResult {
  toneFreqHz: number;
  sampleRate: number;
  fftSize: number;
  windowType: SidebandWindowType;
  binResolutionHz: number;
  mainlobeHalfBins: number;
  resolvedOffsetMinHz: number;
  unresolvedModulationComponents: boolean;
  unresolvedRatesHz: number[];
  resolutionNote: string;
  /** Carrier bin energy (dBFS relative to full-scale window) */
  carrierLevelDb: number;
  /** Total sideband energy within +/- bandSpanHz around carrier (excluding carrier mainlobe) relative to carrier (dB) */
  sidebandToCarrierDb: number;
  /** Peak discrete sideband spur relative to carrier (dB) */
  peakSidebandSpurDb: number;
  /** Frequency offset of peak sideband spur from carrier (Hz) */
  peakSidebandOffsetHz: number;
  /** Spectral broadening / effective sideband bandwidth (Hz, energy-weighted RMS offset around carrier) */
  spectralSpreadHz: number;
  /** Equivalent pitch broadening in cents: 1200 * log2((f0 + spreadHz)/f0) */
  equivalentSpreadCents: number;
  /** Excess sideband ratio relative to static reference (dB), if reference provided */
  excessSidebandVsStaticDb: number | null;
}

/**
 * Measures FM/PM sideband energy around a sustained sinusoidal probe tone using a 4-term
 * Blackman-Harris (-92 dB sidelobe suppression, +/- 4 bin mainlobe) or Hann (+/- 2 bin mainlobe)
 * window after steady-state settle.
 */
export function analyzeSustainedToneSidebands(
  signal: Float32Array | Float64Array,
  toneFreqHz: number,
  sampleRate: number,
  options: {
    startSample?: number;
    fftSize?: number;
    sidebandSpanHz?: number;
    staticReferenceSidebandDb?: number | null;
    windowType?: SidebandWindowType;
    expectedModRateHz?: number | number[] | null;
  } = {},
): SustainedToneSidebandResult {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 ||
      !Number.isFinite(toneFreqHz) || toneFreqHz <= 0 || toneFreqHz >= sampleRate / 2) {
    throw new RangeError('Sideband probe frequency must be positive and below Nyquist.');
  }
  const windowType: SidebandWindowType = options.windowType ?? 'blackmanHarris4';
  // Choose power-of-two FFT size (default 32768 -> 1.46 Hz bin resolution at 48 kHz!)
  const requestedFft = options.fftSize ?? 32768;
  let fftSize = 1024;
  while (fftSize * 2 <= requestedFft && fftSize * 2 <= signal.length) {
    fftSize *= 2;
  }
  const start = Math.max(
    0,
    Math.min(signal.length - fftSize, Math.trunc(options.startSample ?? Math.floor((signal.length - fftSize) * 0.5))),
  );

  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);

  let winSum = 0;
  const invN = 1 / (fftSize - 1);
  if (windowType === 'hann') {
    for (let i = 0; i < fftSize; i++) {
      const w = 0.5 * (1 - Math.cos(2 * Math.PI * i * invN));
      winSum += w;
      re[i] = signal[start + i] * w;
    }
  } else {
    // 4-term exact Blackman-Harris window (sidelobes < -92 dB, mainlobe +/- 4 bins)
    const a0 = 0.35875;
    const a1 = 0.48829;
    const a2 = 0.14128;
    const a3 = 0.01168;
    for (let i = 0; i < fftSize; i++) {
      const t = 2 * Math.PI * i * invN;
      const w = a0 - a1 * Math.cos(t) + a2 * Math.cos(2 * t) - a3 * Math.cos(3 * t);
      winSum += w;
      re[i] = signal[start + i] * w;
    }
  }

  computeRadix2FftInPlace(re, im);

  const binHz = sampleRate / fftSize;
  const targetBin = Math.round(toneFreqHz / binHz);
  const halfN = fftSize >> 1;

  // Locate actual carrier peak within +/- 2 bins of theoretical toneFreqHz
  let carrierBin = Math.max(5, Math.min(halfN - 6, targetBin));
  let bestPwr = 0;
  for (let b = Math.max(1, targetBin - 2); b <= Math.min(halfN - 1, targetBin + 2); b++) {
    const p = re[b] * re[b] + im[b] * im[b];
    if (p > bestPwr) {
      bestPwr = p;
      carrierBin = b;
    }
  }

  // Carrier mainlobe covers +/- 2 bins for Hann, +/- 4 bins for 4-term Blackman-Harris
  const mainlobeHalfBins = windowType === 'hann' ? 2 : 4;
  const resolvedOffsetMinHz = (mainlobeHalfBins + 1) * binHz;

  const expectedRatesRaw =
    options.expectedModRateHz === undefined || options.expectedModRateHz === null
      ? []
      : Array.isArray(options.expectedModRateHz)
        ? options.expectedModRateHz
        : [options.expectedModRateHz];
  const expectedRates = expectedRatesRaw.filter((r) => Number.isFinite(r) && r > 0);
  const unresolvedRatesHz = expectedRates.filter((r) => r < resolvedOffsetMinHz);
  const unresolvedModulationComponents = unresolvedRatesHz.length > 0;
  const resolutionNote = unresolvedModulationComponents
    ? `${windowType} N=${fftSize} (df=${binHz.toFixed(4)} Hz, resolved >= ${resolvedOffsetMinHz.toFixed(4)} Hz): expected modulation rate(s) [${unresolvedRatesHz.map((r) => r.toFixed(4)).join(', ')} Hz] fall inside carrier mainlobe exclusion.`
    : `${windowType} N=${fftSize} (df=${binHz.toFixed(4)} Hz, resolved >= ${resolvedOffsetMinHz.toFixed(4)} Hz): first-order sidebands outside carrier mainlobe exclusion.`;

  let carrierEnergy = 0;
  for (let b = Math.max(1, carrierBin - mainlobeHalfBins); b <= Math.min(halfN - 1, carrierBin + mainlobeHalfBins); b++) {
    carrierEnergy += re[b] * re[b] + im[b] * im[b];
  }

  const spanHz = options.sidebandSpanHz ?? Math.max(40, Math.min(300, toneFreqHz * 0.12));
  const spanBins = Math.max(mainlobeHalfBins + 4, Math.round(spanHz / binHz));
  let sidebandEnergy = 0;
  let peakSpurEnergy = 0;
  let peakSpurBin = carrierBin;
  let weightedOffsetSqSum = 0;

  for (
    let b = Math.max(1, carrierBin - spanBins);
    b <= Math.min(halfN - 1, carrierBin + spanBins);
    b++
  ) {
    if (Math.abs(b - carrierBin) <= mainlobeHalfBins) continue;
    const p = re[b] * re[b] + im[b] * im[b];
    sidebandEnergy += p;
    const df = (b - carrierBin) * binHz;
    weightedOffsetSqSum += p * df * df;
    if (p > peakSpurEnergy) {
      peakSpurEnergy = p;
      peakSpurBin = b;
    }
  }

  const totalLocalEnergy = carrierEnergy + sidebandEnergy;
  const normScale = winSum > 0 ? 2 / winSum : 1;
  const carrierLevelDb =
    carrierEnergy > 1e-30 ? 10 * Math.log10(carrierEnergy * normScale * normScale) : -160;
  const sidebandToCarrierDb =
    carrierEnergy > 1e-30 && sidebandEnergy > 1e-30
      ? 10 * Math.log10(sidebandEnergy / carrierEnergy)
      : -120;
  const peakSidebandSpurDb =
    carrierEnergy > 1e-30 && peakSpurEnergy > 1e-30
      ? 10 * Math.log10(peakSpurEnergy / carrierEnergy)
      : -120;
  const peakSidebandOffsetHz = (peakSpurBin - carrierBin) * binHz;
  const spectralSpreadHz =
    totalLocalEnergy > 1e-30 ? Math.sqrt(weightedOffsetSqSum / totalLocalEnergy) : 0;
  const equivalentSpreadCents =
    toneFreqHz > 1e-3 && spectralSpreadHz > 0
      ? 1200 * Math.log2((toneFreqHz + spectralSpreadHz) / toneFreqHz)
      : 0;

  const excessSidebandVsStaticDb =
    typeof options.staticReferenceSidebandDb === 'number'
      ? Number((sidebandToCarrierDb - options.staticReferenceSidebandDb).toFixed(3))
      : null;

  return {
    toneFreqHz,
    sampleRate,
    fftSize,
    windowType,
    binResolutionHz: Number(binHz.toFixed(6)),
    mainlobeHalfBins,
    resolvedOffsetMinHz: Number(resolvedOffsetMinHz.toFixed(4)),
    unresolvedModulationComponents,
    unresolvedRatesHz,
    resolutionNote,
    carrierLevelDb: Number(carrierLevelDb.toFixed(3)),
    sidebandToCarrierDb: Number(sidebandToCarrierDb.toFixed(3)),
    peakSidebandSpurDb: Number(peakSidebandSpurDb.toFixed(3)),
    peakSidebandOffsetHz: Number(peakSidebandOffsetHz.toFixed(3)),
    spectralSpreadHz: Number(spectralSpreadHz.toFixed(4)),
    equivalentSpreadCents: Number(equivalentSpreadCents.toFixed(4)),
    excessSidebandVsStaticDb,
  };
}

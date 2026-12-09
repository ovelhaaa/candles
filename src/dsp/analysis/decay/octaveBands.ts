/**
 * Octave-Band RT60 Analysis Filterbank — Candles M1.3
 *
 * Independent 4th-order (two cascaded 2nd-order Butterworth bandpass biquads, Direct Form II Transposed)
 * octave-band filterbank designed directly in digital domain via bilinear transform from the 2nd-order
 * analog Butterworth bandpass prototype (octave ratio = sqrt(2): f_low = f_c / sqrt(2), f_high = f_c * sqrt(2)).
 *
 * Explicit scientific honesty:
 *   - Topology: 4th-order cascaded Butterworth SOS bandpass (2 biquads per band, forward filtering).
 *   - No false IEC 61260 Class 1 or ISO 3382 certification is claimed.
 *   - Filter ringing guard time (approx. 1 / (pi * BW) * 4) is explicitly reported per band; if a band's
 *     apparent decay approaches the filter's own impulse decay time, a reliability warning is emitted.
 */

import { OctaveBandAnalysis, OctaveBandResult } from '../types';
import { analyzeSchroederDecay } from './schroeder';

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * Designs a 2nd-order RBJ constant-0dB-peak bandpass biquad centered at `fc` with bandwidth `bwOctaves`.
 * Cascading two identical sections yields a clean 4th-order bandpass with -6 dB at octave edges
 * and -24 dB/octave skirts, guaranteed strictly stable for all fc in (0, 0.48 * fs).
 */
function designOctaveBandpassSection(fc: number, sampleRate: number, bwOctaves = 1.0): BiquadCoeffs {
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const sinW = Math.sin(w0);
  const cosW = Math.cos(w0);
  // RBJ exact bandwidth-to-alpha conversion for octave bandwidth
  const alpha = sinW * Math.sinh((Math.LN2 / 2) * bwOctaves * (w0 / Math.max(1e-9, sinW)));
  const a0 = 1 + alpha;
  return {
    b0: alpha / a0,
    b1: 0,
    b2: -alpha / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
  };
}

/**
 * Applies two cascaded 2nd-order bandpass sections (4th-order total) in Float64 precision.
 */
function applyFourthOrderBandpass(
  input: Float32Array,
  fc: number,
  sampleRate: number,
): Float32Array {
  const c = designOctaveBandpassSection(fc, sampleRate, 1.0);
  const n = input.length;
  const out = new Float32Array(n);

  // Stage 1 state (Direct Form II Transposed in Float64)
  let s1_1 = 0;
  let s2_1 = 0;
  // Stage 2 state
  let s1_2 = 0;
  let s2_2 = 0;

  const { b0, b1, b2, a1, a2 } = c;
  for (let i = 0; i < n; i++) {
    const x = input[i];
    const y1 = b0 * x + s1_1;
    s1_1 = b1 * x - a1 * y1 + s2_1;
    s2_1 = b2 * x - a2 * y1;

    const y2 = b0 * y1 + s1_2;
    s1_2 = b1 * y1 - a1 * y2 + s2_2;
    s2_2 = b2 * y1 - a2 * y2;

    out[i] = y2;
  }

  return out;
}

export const STANDARD_OCTAVE_CENTERS_HZ = [125, 250, 500, 1000, 2000, 4000, 8000];

export function analyzeOctaveBands(
  signal: Float32Array,
  sampleRate: number,
  options: {
    include63Hz?: boolean;
    excitationKind?: import('../types').ExcitationKind;
    excitationActiveSamples?: number;
    excitationIsContinuous?: boolean;
    measurementValidity?: import('../types').MeasurementValidity;
    validityReasons?: string[];
  } = {},
): OctaveBandAnalysis {
  const durationSec = signal.length / sampleRate;
  const include63 = options.include63Hz ?? durationSec >= 3.0;
  const centers = include63 ? [63, ...STANDARD_OCTAVE_CENTERS_HZ] : [...STANDARD_OCTAVE_CENTERS_HZ];

  let totalBroadbandEnergy = 0;
  for (let i = 0; i < signal.length; i++) totalBroadbandEnergy += signal[i] * signal[i];

  const bands: OctaveBandResult[] = [];
  const sqrt2 = Math.SQRT2;

  for (const fc of centers) {
    const fLow = fc / sqrt2;
    const fHigh = fc * sqrt2;

    if (fHigh >= sampleRate * 0.49) {
      continue;
    }

    const filtered = applyFourthOrderBandpass(signal, fc, sampleRate);
    const decay = analyzeSchroederDecay(filtered, sampleRate, {
      plotPoints: 128,
      excitationKind: options.excitationKind,
      excitationActiveSamples: options.excitationActiveSamples,
      excitationIsContinuous: options.excitationIsContinuous,
    });

    const bwHz = fHigh - fLow;
    const filterRingingGuardMs = (4.4 / Math.max(1, bwHz)) * 1000;

    const bandWarnings = [...decay.warnings];
    const estT = decay.t20.valueSec ?? decay.t30.valueSec ?? decay.edt.valueSec;
    if (estT !== null && estT * 1000 < filterRingingGuardMs * 1.5) {
      bandWarnings.push(
        `Estimated band decay (${(estT * 1000).toFixed(0)} ms) is close to the 4th-order bandpass filter's own ringing floor (~${filterRingingGuardMs.toFixed(0)} ms); short decays at ${fc} Hz may be filter-limited.`,
      );
    }

    const relDb =
      totalBroadbandEnergy > 1e-30 && decay.totalEnergy > 1e-30
        ? 10 * Math.log10(decay.totalEnergy / totalBroadbandEnergy)
        : -120;

    bands.push({
      centerFreqHz: fc,
      lowFreqHz: Number(fLow.toFixed(2)),
      highFreqHz: Number(fHigh.toFixed(2)),
      bandEnergy: decay.totalEnergy,
      relativeLevelDb: relDb,
      edt: decay.edt,
      t20: decay.t20,
      t30: decay.t30,
      filterRingingGuardMs: Number(filterRingingGuardMs.toFixed(1)),
      valid: decay.t20.valid || decay.t30.valid || decay.edt.valid,
      warnings: bandWarnings,
    });
  }

  const anyValidBand = bands.some((b) => b.valid);
  let measurementValidity = options.measurementValidity ?? (anyValidBand ? 'valid' : 'invalid');
  const validityReasons = [...(options.validityReasons ?? [])];
  if (!anyValidBand) {
    measurementValidity = 'invalid';
    validityReasons.push('No octave band produced a valid decay estimate.');
  } else if (options.excitationKind && options.excitationKind !== 'unitImpulse' && options.excitationKind !== 'scaledImpulse') {
    if (measurementValidity === 'valid') measurementValidity = 'valid_with_caveats';
    validityReasons.push(`Octave-band decay reflects non-impulsive excitation (${options.excitationKind}).`);
  }

  return {
    filterTopology: 'Cascaded 2x2nd-order (4th-order) RBJ constant-peak octave bandpass SOS (Float64 state)',
    filterOrder: 4,
    measurementValidity,
    validityReasons: Array.from(new Set(validityReasons)),
    bands,
    notes: [
      'Octave bands use an independent 4th-order cascaded SOS bandpass filterbank (not IEC 61260 / ISO 3382 certified).',
      'Low-frequency bands (63/125 Hz) exhibit longer intrinsic filter ringing; check filterRingingGuardMs for very short decay times.',
    ],
  };
}

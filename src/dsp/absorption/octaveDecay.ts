/**
 * Multichannel Octave-Band RT60 Analysis & Synthetic Qualification — Candles M3.3 (M3.3.32–M3.3.33)
 *
 * Reuses Candles' independent 4th-order cascaded Butterworth SOS octave-band filterbank
 * (`125, 250, 500, 1k, 2k, 4k, 8k Hz`) across stereo pairs:
 *   - Filters L and R independently per octave band -> y_{L,b}[n], y_{R,b}[n]
 *   - Computes energy-summed stereo envelope per band: sqrt(y_{L,b}[n]^2 + y_{R,b}[n]^2)
 *     so opposite-phase stereo tails NEVER cancel!
 *   - Also reports Left, Right, Mid, and Side band RT60 and double-slope ratio |EDT - T30|/T30
 *   - Explicitly flags filter-ringing-limited or truncated/indeterminate bands as NOT valid for calibration!
 *   - Includes synthetic noise-modulated exponential-decay qualification (`qualifyOctaveBandFilterbankOnSynthetics`)
 *     to verify measurement accuracy directly against known ground-truth RT60(f).
 */

import {
  analyzeSchroederDecay,
  classifyDecayRegressionStatus,
  DecayRegressionStatus,
} from '../analysis/decay/schroeder';
import { STANDARD_OCTAVE_CENTERS_HZ } from '../analysis/decay/octaveBands';
import { evaluateTargetRt60AtFreq } from './decayCurve';
import { AbsorptionTargetSpec, OctaveBandCalibrationPoint } from './types';

function designOctaveBandpassSos(fc: number, sampleRate: number, bwOctaves = 1.0) {
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const sinW = Math.sin(w0);
  const cosW = Math.cos(w0);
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

export function filterFourthOrderOctaveBand(
  input: Float32Array,
  fc: number,
  sampleRate: number,
): Float32Array {
  const c = designOctaveBandpassSos(fc, sampleRate, 1.0);
  const n = input.length;
  const out = new Float32Array(n);
  let s1_1 = 0, s2_1 = 0, s1_2 = 0, s2_2 = 0;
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

export interface MultichannelOctaveBandEntry {
  centerFreqHz: number;
  lowFreqHz: number;
  highFreqHz: number;
  filterRingingGuardMs: number;
  stereoEnergyRt60Sec: number | null;
  stereoEnergyMetric: 'T30' | 'T20' | 'EDT' | 'NONE';
  stereoEnergyR2: number | null;
  stereoEnergyStatus: DecayRegressionStatus;
  leftRt60Sec: number | null;
  rightRt60Sec: number | null;
  midRt60Sec: number | null;
  sideRt60Sec: number | null;
  edtSec: number | null;
  t20Sec: number | null;
  t30Sec: number | null;
  doubleSlopeRatio: number | null;
  relativeLevelDb: number;
  validForCalibration: boolean;
  warnings: string[];
}

export interface MultichannelOctaveDecayReport {
  sampleRate: number;
  durationSec: number;
  filterTopology: string;
  bands: MultichannelOctaveBandEntry[];
  validCalibrationBandCount: number;
  warnings: string[];
}

function pickBestMetric(
  res: ReturnType<typeof analyzeSchroederDecay>,
): { valueSec: number | null; metric: 'T30' | 'T20' | 'EDT' | 'NONE'; r2: number | null } {
  if (res.t30.valid && res.t30.valueSec !== null) {
    return { valueSec: res.t30.valueSec, metric: 'T30', r2: res.t30.rSquared };
  }
  if (res.t20.valid && res.t20.valueSec !== null) {
    return { valueSec: res.t20.valueSec, metric: 'T20', r2: res.t20.rSquared };
  }
  if (res.edt.valid && res.edt.valueSec !== null) {
    return { valueSec: res.edt.valueSec, metric: 'EDT', r2: res.edt.rSquared };
  }
  return { valueSec: null, metric: 'NONE', r2: null };
}

/**
 * Evaluates multichannel octave-band decay across L, R, Energy-Summed Stereo, Mid, and Side.
 */
export function analyzeMultichannelOctaveDecay(
  signalL: Float32Array,
  signalR: Float32Array,
  sampleRate: number,
  options: {
    centersHz?: readonly number[];
    includeMidSide?: boolean;
  } = {},
): MultichannelOctaveDecayReport {
  const n = Math.min(signalL.length, signalR.length);
  const centers = options.centersHz ?? STANDARD_OCTAVE_CENTERS_HZ;
  const includeMidSide = options.includeMidSide ?? true;
  const invSqrt2 = Math.SQRT1_2;

  let totalBroadbandE = 0;
  for (let i = 0; i < n; i++) {
    totalBroadbandE += signalL[i] * signalL[i] + signalR[i] * signalR[i];
  }

  const bands: MultichannelOctaveBandEntry[] = [];
  const globalWarnings: string[] = [];

  for (const fc of centers) {
    const fLow = fc / Math.SQRT2;
    const fHigh = fc * Math.SQRT2;
    if (fHigh >= sampleRate * 0.49) continue;

    const filtL = filterFourthOrderOctaveBand(signalL, fc, sampleRate);
    const filtR = filterFourthOrderOctaveBand(signalR, fc, sampleRate);
    const stereoEnv = new Float32Array(n);
    const filtMid = includeMidSide ? new Float32Array(n) : null;
    const filtSide = includeMidSide ? new Float32Array(n) : null;

    let bandE = 0;
    for (let i = 0; i < n; i++) {
      const l = filtL[i];
      const r = filtR[i];
      const sq = l * l + r * r;
      bandE += sq;
      stereoEnv[i] = Math.sqrt(sq);
      if (filtMid && filtSide) {
        filtMid[i] = (l + r) * invSqrt2;
        filtSide[i] = (l - r) * invSqrt2;
      }
    }

    const resStereo = analyzeSchroederDecay(stereoEnv, sampleRate, { plotPoints: 96 });
    const resL = analyzeSchroederDecay(filtL, sampleRate, { plotPoints: 64 });
    const resR = analyzeSchroederDecay(filtR, sampleRate, { plotPoints: 64 });
    const resMid = filtMid ? analyzeSchroederDecay(filtMid, sampleRate, { plotPoints: 64 }) : null;
    const resSide = filtSide ? analyzeSchroederDecay(filtSide, sampleRate, { plotPoints: 64 }) : null;

    const bestStereo = pickBestMetric(resStereo);
    const bestL = pickBestMetric(resL);
    const bestR = pickBestMetric(resR);
    const bestMid = resMid ? pickBestMetric(resMid) : { valueSec: null };
    const bestSide = resSide ? pickBestMetric(resSide) : { valueSec: null };

    const bwHz = fHigh - fLow;
    const filterRingingGuardMs = Number(((4.4 / Math.max(1, bwHz)) * 1000).toFixed(1));
    const statusStereo = classifyDecayRegressionStatus(resStereo);

    const bandWarnings = [...resStereo.warnings];
    const relDb =
      totalBroadbandE > 1e-30 && bandE > 1e-30
        ? Number((10 * Math.log10(bandE / totalBroadbandE)).toFixed(2))
        : -120;

    let filterLimited = false;
    if (bestStereo.valueSec !== null && bestStereo.valueSec * 1000 < filterRingingGuardMs * 1.6) {
      filterLimited = true;
      bandWarnings.push(
        `Band ${fc} Hz measured decay (${(bestStereo.valueSec * 1000).toFixed(0)} ms) is close to 4th-order bandpass ringing floor (~${filterRingingGuardMs.toFixed(0)} ms); excluded from calibration.`,
      );
    }
    if (relDb < -45) {
      bandWarnings.push(`Band ${fc} Hz has very low relative energy (${relDb.toFixed(1)} dB); excluded from calibration.`);
    }

    const validForCalibration =
      bestStereo.valueSec !== null &&
      !filterLimited &&
      relDb >= -45 &&
      (statusStereo === 'VALID' || statusStereo === 'CALCULABLE') &&
      (bestStereo.r2 ?? 0) >= 0.85;

    const doubleSlopeRatio =
      resStereo.edt.valid &&
      resStereo.t30.valid &&
      resStereo.edt.valueSec !== null &&
      resStereo.t30.valueSec !== null &&
      resStereo.t30.valueSec > 1e-6
        ? Number(
            (
              Math.abs(resStereo.edt.valueSec - resStereo.t30.valueSec) /
              resStereo.t30.valueSec
            ).toFixed(4),
          )
        : null;

    bands.push({
      centerFreqHz: fc,
      lowFreqHz: Number(fLow.toFixed(2)),
      highFreqHz: Number(fHigh.toFixed(2)),
      filterRingingGuardMs,
      stereoEnergyRt60Sec: bestStereo.valueSec !== null ? Number(bestStereo.valueSec.toFixed(4)) : null,
      stereoEnergyMetric: bestStereo.metric,
      stereoEnergyR2: bestStereo.r2 !== null ? Number(bestStereo.r2.toFixed(5)) : null,
      stereoEnergyStatus: statusStereo,
      leftRt60Sec: bestL.valueSec !== null ? Number(bestL.valueSec.toFixed(4)) : null,
      rightRt60Sec: bestR.valueSec !== null ? Number(bestR.valueSec.toFixed(4)) : null,
      midRt60Sec: bestMid.valueSec !== null ? Number(bestMid.valueSec.toFixed(4)) : null,
      sideRt60Sec: bestSide.valueSec !== null ? Number(bestSide.valueSec.toFixed(4)) : null,
      edtSec: resStereo.edt.valid && resStereo.edt.valueSec !== null ? Number(resStereo.edt.valueSec.toFixed(4)) : null,
      t20Sec: resStereo.t20.valid && resStereo.t20.valueSec !== null ? Number(resStereo.t20.valueSec.toFixed(4)) : null,
      t30Sec: resStereo.t30.valid && resStereo.t30.valueSec !== null ? Number(resStereo.t30.valueSec.toFixed(4)) : null,
      doubleSlopeRatio,
      relativeLevelDb: relDb,
      validForCalibration,
      warnings: bandWarnings,
    });
  }

  const validCalibrationBandCount = bands.filter((b) => b.validForCalibration).length;
  if (validCalibrationBandCount === 0) {
    globalWarnings.push('No octave band passed calibration reliability criteria.');
  }

  return {
    sampleRate,
    durationSec: Number((n / sampleRate).toFixed(4)),
    filterTopology: 'Cascaded 2x2nd-order (4th-order) RBJ Butterworth SOS octave bandpass (Float64 state, energy-summed stereo)',
    bands,
    validCalibrationBandCount,
    warnings: globalWarnings,
  };
}

/**
 * Compares measured multichannel octave-band decay against an AbsorptionTargetSpec.
 */
export function buildOctaveCalibrationPoints(
  report: MultichannelOctaveDecayReport,
  targetSpec: AbsorptionTargetSpec,
): OctaveBandCalibrationPoint[] {
  return report.bands.map((b) => {
    const targetRt60Sec = Number(
      evaluateTargetRt60AtFreq(targetSpec, b.centerFreqHz, report.sampleRate).toFixed(4),
    );
    const meas = b.stereoEnergyRt60Sec;
    const absErrorSec = meas !== null ? Number((meas - targetRt60Sec).toFixed(4)) : null;
    const relativeErrorPct =
      meas !== null && targetRt60Sec > 1e-6
        ? Number((((meas - targetRt60Sec) / targetRt60Sec) * 100).toFixed(2))
        : null;
    const logRatioError =
      meas !== null && meas > 1e-6 && targetRt60Sec > 1e-6
        ? Number(Math.log(meas / targetRt60Sec).toFixed(5))
        : null;

    return {
      centerFreqHz: b.centerFreqHz,
      targetRt60Sec,
      measuredRt60Sec: meas,
      metricUsed: b.stereoEnergyMetric,
      rSquared: b.stereoEnergyR2,
      status: b.stereoEnergyStatus,
      validForCalibration: b.validForCalibration,
      filterRingingGuardMs: b.filterRingingGuardMs,
      relativeErrorPct,
      absErrorSec,
      logRatioError,
      warnings: b.warnings,
    };
  });
}

export interface SyntheticBandQualificationEntry {
  fixtureId: string;
  targetRt60Sec: number;
  centerFreqHz: number;
  measuredRt60Sec: number | null;
  relativeErrorPct: number | null;
  status: DecayRegressionStatus;
  passed: boolean;
}

/**
 * Qualifies the octave-band filterbank & Schroeder regression on synthetic ground-truth
 * exponentially decaying white-noise fixtures (M3.3.33).
 */
export function qualifyOctaveBandFilterbankOnSynthetics(
  sampleRate = 48000,
): { passed: boolean; entries: SyntheticBandQualificationEntry[] } {
  const targetRt60s = [0.6, 1.5, 3.0];
  const entries: SyntheticBandQualificationEntry[] = [];

  for (const targetRt of targetRt60s) {
    const durationSec = Math.min(8.0, Math.max(2.0, targetRt * 1.45));
    const n = Math.round(sampleRate * durationSec);
    const sigL = new Float32Array(n);
    const sigR = new Float32Array(n);
    const decayRate = (3 * Math.LN10) / targetRt;
    let stateL = 1337 + Math.round(targetRt * 1000);
    let stateR = 7919 + Math.round(targetRt * 1000);
    for (let i = 0; i < n; i++) {
      const env = Math.exp(-decayRate * (i / sampleRate));
      stateL = (Math.imul(stateL, 1664525) + 1013904223) >>> 0;
      stateR = (Math.imul(stateR, 1664525) + 1013904223) >>> 0;
      sigL[i] = ((stateL / 0xffffffff) * 2 - 1) * env;
      sigR[i] = ((stateR / 0xffffffff) * 2 - 1) * env;
    }

    const report = analyzeMultichannelOctaveDecay(sigL, sigR, sampleRate, {
      includeMidSide: false,
    });
    for (const band of report.bands) {
      const meas = band.stereoEnergyRt60Sec;
      const relErr =
        meas !== null ? Number((((meas - targetRt) / targetRt) * 100).toFixed(2)) : null;
      // 125 Hz has wider statistical variance on finite noise realization (~12%); >=250 Hz within 8%
      const tolPct = band.centerFreqHz <= 125 ? 14 : 8;
      const passed = meas !== null && relErr !== null && Math.abs(relErr) <= tolPct;
      entries.push({
        fixtureId: `synthetic_exp_noise_${targetRt.toFixed(1)}s`,
        targetRt60Sec: targetRt,
        centerFreqHz: band.centerFreqHz,
        measuredRt60Sec: meas,
        relativeErrorPct: relErr,
        status: band.stereoEnergyStatus,
        passed,
      });
    }
  }

  return {
    passed: entries.every((e) => e.passed),
    entries,
  };
}

/**
 * True Stereo Laboratory — Candles M3.2 (M3.2.38–M3.2.44)
 *
 * Implements rigorous True Stereo 2×2 acoustic & linear-system characterization:
 *   1. M3.2.39 — 2×2 Impulse Response Capture: `h_LL`, `h_LR`, `h_RL`, `h_RR`
 *   2. M3.2.40 — 2×2 LTI Transfer Matrix Frequency Analysis (using M1.3/M1.3.1 FFT engine):
 *                |T_LL|, |T_LR|, |T_RL|, |T_RR|, crosstalk dB, singular values σ₁(f), σ₂(f),
 *                condition number κ(f), and Rank-1 collapse fraction/detection!
 *   3. M3.2.41 — Stereo Correlation, Documented IACC (explicit window, lag, normalization, validity),
 *                and Energy-Preserving Mid/Side (`M=(L+R)/sqrt(2)`, `S=(L-R)/sqrt(2)`).
 *   4. M3.2.42 — Early vs Late Stereo Windows (`0-50`, `50-100`, `100-300`, `300-1000 ms`, adaptive late)
 *                with strict energy-floor validity guards.
 *   5. M3.2.43 — Mono Compatibility Audit (retention ratio, dB drop, low/mid/high cancellation).
 *   6. M3.2.44 — Channel Balance & L-only / R-only Crosstalk Symmetry Audit.
 */

import { fftRadix2InPlace, nextPowerOfTwo } from '../../analysis/spectral/fft';
import { computeComplex2x2SingularValues, ComplexNumber } from './transferMatrix';

export interface Stereo2x2ImpulseResponses {
  sampleRate: number;
  lengthSamples: number;
  hLL: Float32Array;
  hLR: Float32Array;
  hRL: Float32Array;
  hRR: Float32Array;
  /** Optional real simultaneous center excitation capture (xL = xR = delta / sqrt(2)) (M3.3.0-D) */
  hCenterL?: Float32Array;
  hCenterR?: Float32Array;
}

export interface StereoWindowMetrics {
  label: string;
  startMs: number;
  endMs: number;
  valid: boolean;
  invalidReason: string | null;
  energyL: number;
  energyR: number;
  zeroLagCorrelation: number | null;
  iacc: number | null;
  iaccLagMs: number | null;
  midEnergy: number;
  sideEnergy: number;
  sideToMidDb: number | null;
}

export interface DocumentedIaccSpec {
  maxLagMs: number;
  normalization: 'sqrt(E_L * E_R)';
  energyFloorDb: number;
}

export interface Stereo2x2FrequencySummary {
  fftSize: number;
  analyzedSamples: number;
  isTruncated: boolean;
  meanCrosstalkLrDb: number | null;
  meanCrosstalkRlDb: number | null;
  medianConditionNumber: number | null;
  p95ConditionNumber: number | null;
  meanSingularRatioSigma2OverSigma1: number;
  rank1CollapsedFraction: number;
  isGloballyRank1Collapsed: boolean;
  /** Downsampled log-spaced profile (64 points, 40 Hz .. 18 kHz) for UI inspection */
  profileFreqHz: number[];
  profileSigma1Db: number[];
  profileSigma2Db: number[];
  profileCrosstalkLrDb: number[];
}

export interface MonoCompatibilityReport {
  monoSumRetentionRatio: number;
  monoSumDropDb: number;
  sideToMidDb: number | null;
  bandDropDb: {
    lowDb: number | null;
    midDb: number | null;
    highDb: number | null;
  };
  cancellationWarning: boolean;
}

export interface ChannelBalanceReport {
  energyLL: number;
  energyLR: number;
  energyRL: number;
  energyRR: number;
  leftInputTotalEnergy: number;
  rightInputTotalEnergy: number;
  inputBalanceDb: number | null;
  leftOnlyOutputBalanceDb: number | null;
  rightOnlyOutputBalanceDb: number | null;
  crosstalkLrDb: number | null;
  crosstalkRlDb: number | null;
  crosstalkSymmetryDeltaDb: number | null;
}

export interface TrueStereoLabReport {
  sampleRate: number;
  durationSec: number;
  iaccSpec: DocumentedIaccSpec;
  /** Whether center-stimulus metrics used real simultaneous capture or LTI linear superposition (M3.3.0-D) */
  centerResponseMethod: 'simultaneous_capture' | 'lti_superposition';
  /** Max |y_sim - (h_L + h_R)/sqrt(2)| when real simultaneous center capture is present */
  superpositionResidualPeak: number | null;
  superpositionResidualRel: number | null;
  /** Combined mono-stimulus response metrics (x_L = x_R = delta/sqrt(2)) */
  zeroLagCorrelationFull: number | null;
  iaccFull: number | null;
  midEnergyFull: number;
  sideEnergyFull: number;
  sideToMidDbFull: number | null;
  windows: StereoWindowMetrics[];
  frequency2x2: Stereo2x2FrequencySummary;
  monoCompatibility: MonoCompatibilityReport;
  channelBalance: ChannelBalanceReport;
  /** Independent stereo excitation (uncorrelated noise bursts on L and R) decorrelation check */
  independentStereoCorrelation: number | null;
}

const INV_SQRT2 = Math.SQRT1_2;

function computeEnergy(buf: Float32Array, start = 0, end = buf.length): number {
  const lo = Math.max(0, start);
  const hi = Math.min(buf.length, end);
  let s = 0;
  for (let i = lo; i < hi; i++) s += buf[i] * buf[i];
  return s;
}

function evaluateStereoWindow(
  l: Float32Array,
  r: Float32Array,
  sampleRate: number,
  label: string,
  startMs: number,
  endMs: number,
  globalPeakSq: number,
  spec: DocumentedIaccSpec,
): StereoWindowMetrics {
  const lo = Math.max(0, Math.round((startMs / 1000) * sampleRate));
  const hi = Math.min(l.length, r.length, Math.round((endMs / 1000) * sampleRate));
  if (hi - lo < 8) {
    return {
      label,
      startMs,
      endMs,
      valid: false,
      invalidReason: 'WINDOW_OUT_OF_CAPTURE_RANGE',
      energyL: 0,
      energyR: 0,
      zeroLagCorrelation: null,
      iacc: null,
      iaccLagMs: null,
      midEnergy: 0,
      sideEnergy: 0,
      sideToMidDb: null,
    };
  }

  let eL = 0;
  let eR = 0;
  let eM = 0;
  let eS = 0;
  let dot0 = 0;
  for (let i = lo; i < hi; i++) {
    const a = l[i];
    const b = r[i];
    eL += a * a;
    eR += b * b;
    dot0 += a * b;
    const m = (a + b) * INV_SQRT2;
    const s = (a - b) * INV_SQRT2;
    eM += m * m;
    eS += s * s;
  }

  const len = hi - lo;
  const minMeanPower = globalPeakSq * Math.pow(10, spec.energyFloorDb / 10);
  const meanPowerL = eL / len;
  const meanPowerR = eR / len;

  if (meanPowerL < minMeanPower || meanPowerR < minMeanPower || eL < 1e-18 || eR < 1e-18) {
    return {
      label,
      startMs,
      endMs,
      valid: false,
      invalidReason: 'BELOW_ENERGY_FLOOR',
      energyL: Number(eL.toFixed(8)),
      energyR: Number(eR.toFixed(8)),
      zeroLagCorrelation: null,
      iacc: null,
      iaccLagMs: null,
      midEnergy: Number(eM.toFixed(8)),
      sideEnergy: Number(eS.toFixed(8)),
      sideToMidDb:
        eM > 1e-18 ? Number((10 * Math.log10(Math.max(1e-18, eS) / eM)).toFixed(3)) : null,
    };
  }

  const denom = Math.sqrt(eL * eR);
  const zeroLag = Math.max(-1, Math.min(1, dot0 / denom));
  const maxLagSamples = Math.max(1, Math.round((spec.maxLagMs / 1000) * sampleRate));

  let maxAbs = 0;
  let bestLag = 0;
  for (let lag = -maxLagSamples; lag <= maxLagSamples; lag++) {
    let acc = 0;
    const iStart = Math.max(lo, lo - lag);
    const iEnd = Math.min(hi, hi - lag);
    for (let i = iStart; i < iEnd; i++) {
      acc += l[i] * r[i + lag];
    }
    const c = Math.min(1, Math.abs(acc) / denom);
    if (c > maxAbs) {
      maxAbs = c;
      bestLag = lag;
    }
  }

  return {
    label,
    startMs,
    endMs,
    valid: true,
    invalidReason: null,
    energyL: Number(eL.toFixed(8)),
    energyR: Number(eR.toFixed(8)),
    zeroLagCorrelation: Number(zeroLag.toFixed(5)),
    iacc: Number(maxAbs.toFixed(5)),
    iaccLagMs: Number(((bestLag / sampleRate) * 1000).toFixed(4)),
    midEnergy: Number(eM.toFixed(8)),
    sideEnergy: Number(eS.toFixed(8)),
    sideToMidDb: eM > 1e-18 ? Number((10 * Math.log10(Math.max(1e-18, eS) / eM)).toFixed(3)) : null,
  };
}

/**
 * Captures the exact 2×2 impulse response matrix (hLL, hLR, hRL, hRR) plus
 * a real simultaneous center excitation capture (xL = xR = delta / sqrt(2)) (M3.3.0-D).
 */
export function captureStereo2x2ImpulseResponses(
  renderStereo: (inL: Float32Array, inR: Float32Array) => { outL: Float32Array; outR: Float32Array },
  sampleRate: number,
  durationSec = 1.0,
  options: { captureSimultaneousCenter?: boolean } = {},
): Stereo2x2ImpulseResponses {
  const n = Math.max(1024, Math.round(sampleRate * durationSec));
  const imp = new Float32Array(n);
  const zero = new Float32Array(n);
  imp[0] = 1.0;

  const resL = renderStereo(imp, zero);
  const resR = renderStereo(zero, imp);

  let hCenterL: Float32Array | undefined;
  let hCenterR: Float32Array | undefined;
  if (options.captureSimultaneousCenter !== false) {
    const centerImp = new Float32Array(n);
    centerImp[0] = INV_SQRT2;
    const resC = renderStereo(centerImp, centerImp);
    hCenterL = resC.outL;
    hCenterR = resC.outR;
  }

  return {
    sampleRate,
    lengthSamples: n,
    hLL: resL.outL,
    hLR: resL.outR,
    hRL: resR.outL,
    hRR: resR.outR,
    ...(hCenterL && hCenterR ? { hCenterL, hCenterR } : {}),
  };
}

/**
 * Performs the complete M3.2/M3.3 True Stereo Laboratory analysis on a captured 2×2 IR matrix.
 * Prefers real simultaneous center capture when available (M3.3.0-D) so LTV/nonlinear graphs
 * are NEVER misrepresented by LTI superposition!
 */
export function analyzeTrueStereo2x2(
  ir2x2: Stereo2x2ImpulseResponses,
  options: {
    maxLagMs?: number;
    energyFloorDb?: number;
    maxFftSize?: number;
    independentStereoCorrelation?: number | null;
    simultaneousCenter?: { outL: Float32Array; outR: Float32Array } | null;
  } = {},
): TrueStereoLabReport {
  const { sampleRate, lengthSamples: n, hLL, hLR, hRL, hRR } = ir2x2;
  const spec: DocumentedIaccSpec = {
    maxLagMs: options.maxLagMs ?? 1.0,
    normalization: 'sqrt(E_L * E_R)',
    energyFloorDb: options.energyFloorDb ?? -60,
  };

  const simL = options.simultaneousCenter?.outL ?? ir2x2.hCenterL ?? null;
  const simR = options.simultaneousCenter?.outR ?? ir2x2.hCenterR ?? null;
  const hasSim = Boolean(simL && simR && simL.length >= n && simR.length >= n);

  const yCenterL = new Float32Array(n);
  const yCenterR = new Float32Array(n);
  let globalPeak = 0;
  let supDiffPeak = 0;
  let supRefPeak = 0;
  for (let i = 0; i < n; i++) {
    const supL = (hLL[i] + hRL[i]) * INV_SQRT2;
    const supR = (hLR[i] + hRR[i]) * INV_SQRT2;
    const l = hasSim ? simL![i] : supL;
    const r = hasSim ? simR![i] : supR;
    yCenterL[i] = l;
    yCenterR[i] = r;
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > globalPeak) globalPeak = a;
    if (hasSim) {
      const refA = Math.max(Math.abs(supL), Math.abs(supR));
      if (refA > supRefPeak) supRefPeak = refA;
      const diff = Math.max(Math.abs(l - supL), Math.abs(r - supR));
      if (diff > supDiffPeak) supDiffPeak = diff;
    }
  }
  const centerResponseMethod: 'simultaneous_capture' | 'lti_superposition' = hasSim
    ? 'simultaneous_capture'
    : 'lti_superposition';
  const superpositionResidualPeak = hasSim ? Number(supDiffPeak.toFixed(8)) : null;
  const superpositionResidualRel = hasSim
    ? Number((supDiffPeak / Math.max(1e-12, supRefPeak)).toFixed(8))
    : null;
  const globalPeakSq = globalPeak * globalPeak;
  const durationMs = (n / sampleRate) * 1000;

  // Full window & Early vs Late windows (M3.2.42)
  const fullWin = evaluateStereoWindow(yCenterL, yCenterR, sampleRate, 'full', 0, durationMs, globalPeakSq, spec);
  const windows: StereoWindowMetrics[] = [
    evaluateStereoWindow(yCenterL, yCenterR, sampleRate, '0-50ms', 0, 50, globalPeakSq, spec),
    evaluateStereoWindow(yCenterL, yCenterR, sampleRate, '50-100ms', 50, 100, globalPeakSq, spec),
    evaluateStereoWindow(yCenterL, yCenterR, sampleRate, '100-300ms', 100, 300, globalPeakSq, spec),
    evaluateStereoWindow(yCenterL, yCenterR, sampleRate, '300-1000ms', 300, Math.min(1000, durationMs), globalPeakSq, spec),
    evaluateStereoWindow(
      yCenterL,
      yCenterR,
      sampleRate,
      'adaptive_late',
      Math.min(100, durationMs * 0.25),
      durationMs,
      globalPeakSq,
      spec,
    ),
  ];

  // Channel balance & crosstalk (M3.2.44)
  const energyLL = computeEnergy(hLL);
  const energyLR = computeEnergy(hLR);
  const energyRL = computeEnergy(hRL);
  const energyRR = computeEnergy(hRR);
  const leftInputTotalEnergy = energyLL + energyLR;
  const rightInputTotalEnergy = energyRL + energyRR;

  const safeDb = (num: number, den: number): number | null =>
    den > 1e-18 && num > 1e-18 ? Number((10 * Math.log10(num / den)).toFixed(3)) : null;

  const crosstalkLrDb = safeDb(energyLR, energyLL);
  const crosstalkRlDb = safeDb(energyRL, energyRR);
  const channelBalance: ChannelBalanceReport = {
    energyLL: Number(energyLL.toFixed(6)),
    energyLR: Number(energyLR.toFixed(6)),
    energyRL: Number(energyRL.toFixed(6)),
    energyRR: Number(energyRR.toFixed(6)),
    leftInputTotalEnergy: Number(leftInputTotalEnergy.toFixed(6)),
    rightInputTotalEnergy: Number(rightInputTotalEnergy.toFixed(6)),
    inputBalanceDb: safeDb(leftInputTotalEnergy, rightInputTotalEnergy),
    leftOnlyOutputBalanceDb: safeDb(energyLL, energyLR),
    rightOnlyOutputBalanceDb: safeDb(energyRR, energyRL),
    crosstalkLrDb,
    crosstalkRlDb,
    crosstalkSymmetryDeltaDb:
      crosstalkLrDb !== null && crosstalkRlDb !== null
        ? Number(Math.abs(crosstalkLrDb - crosstalkRlDb).toFixed(3))
        : null,
  };

  // Frequency-domain 2×2 FFT transfer matrix + SVD rank-1 check (M3.2.40)
  const maxFft = Math.min(1_048_576, nextPowerOfTwo(options.maxFftSize ?? 131_072));
  const analyzedSamples = Math.min(n, maxFft);
  const isTruncated = analyzedSamples < n;
  const fftSize = Math.min(maxFft, Math.max(1024, nextPowerOfTwo(analyzedSamples)));

  const fftChannel = (sig: Float32Array): { re: Float64Array; im: Float64Array } => {
    const re = new Float64Array(fftSize);
    const im = new Float64Array(fftSize);
    for (let i = 0; i < analyzedSamples; i++) re[i] = sig[i];
    fftRadix2InPlace(re, im, false);
    return { re, im };
  };

  const FLL = fftChannel(hLL);
  const FLR = fftChannel(hLR);
  const FRL = fftChannel(hRL);
  const FRR = fftChannel(hRR);

  const half = fftSize >> 1;
  const condList: number[] = [];
  let ratioSum = 0;
  let activeBins = 0;
  let rank1Bins = 0;
  let sumCrossLr = 0;
  let sumCrossRl = 0;
  let crossLrCount = 0;
  let crossRlCount = 0;

  // Band-level mono compatibility accumulators (Low <250Hz, Mid 250-2000Hz, High 2-16kHz)
  let lowMidE = 0, lowTotE = 0;
  let midMidE = 0, midTotE = 0;
  let highMidE = 0, highTotE = 0;

  for (let k = 1; k < half; k++) {
    const freq = (k * sampleRate) / fftSize;
    if (freq < 40 || freq > Math.min(18000, sampleRate * 0.45)) continue;

    const t00: ComplexNumber = { re: FLL.re[k], im: FLL.im[k] };
    const t01: ComplexNumber = { re: FRL.re[k], im: FRL.im[k] };
    const t10: ComplexNumber = { re: FLR.re[k], im: FLR.im[k] };
    const t11: ComplexNumber = { re: FRR.re[k], im: FRR.im[k] };

    const svd = computeComplex2x2SingularValues(t00, t01, t10, t11);
    if (svd.sigma1 > 1e-7) {
      activeBins++;
      ratioSum += svd.sigma2 / svd.sigma1;
      if (svd.isRank1Collapsed) rank1Bins++;
      condList.push(Number.isFinite(svd.conditionNumber) ? Math.min(1e6, svd.conditionNumber) : 1e6);
    }

    const pLL = t00.re * t00.re + t00.im * t00.im;
    const pLR = t10.re * t10.re + t10.im * t10.im;
    const pRL = t01.re * t01.re + t01.im * t01.im;
    const pRR = t11.re * t11.re + t11.im * t11.im;
    if (pLL > 1e-14) {
      sumCrossLr += 10 * Math.log10(Math.max(1e-18, pLR) / pLL);
      crossLrCount++;
    }
    if (pRR > 1e-14) {
      sumCrossRl += 10 * Math.log10(Math.max(1e-18, pRL) / pRR);
      crossRlCount++;
    }

    // Center-mono response spectrum L(f) = (T00+T01)/sqrt(2), R(f) = (T10+T11)/sqrt(2)
    const lRe = (t00.re + t01.re) * INV_SQRT2;
    const lIm = (t00.im + t01.im) * INV_SQRT2;
    const rRe = (t10.re + t11.re) * INV_SQRT2;
    const rIm = (t10.im + t11.im) * INV_SQRT2;
    const mRe = (lRe + rRe) * INV_SQRT2;
    const mIm = (lIm + rIm) * INV_SQRT2;
    const totP = lRe * lRe + lIm * lIm + rRe * rRe + rIm * rIm;
    const midP = mRe * mRe + mIm * mIm;

    if (freq < 250) {
      lowMidE += midP;
      lowTotE += totP;
    } else if (freq < 2000) {
      midMidE += midP;
      midTotE += totP;
    } else {
      highMidE += midP;
      highTotE += totP;
    }
  }

  condList.sort((a, b) => a - b);
  const medianCond = condList.length > 0 ? condList[Math.floor(condList.length * 0.5)] : null;
  const p95Cond = condList.length > 0 ? condList[Math.floor(condList.length * 0.95)] : null;
  const rank1CollapsedFraction = activeBins > 0 ? rank1Bins / activeBins : 0;

  // Build 64-point log-spaced profile for UI inspection
  const profileCount = 64;
  const profileFreqHz: number[] = [];
  const profileSigma1Db: number[] = [];
  const profileSigma2Db: number[] = [];
  const profileCrosstalkLrDb: number[] = [];
  const fMin = 40;
  const fMax = Math.min(18000, sampleRate * 0.45);

  for (let i = 0; i < profileCount; i++) {
    const f = fMin * Math.pow(fMax / fMin, i / (profileCount - 1));
    const k = Math.max(1, Math.min(half - 1, Math.round((f * fftSize) / sampleRate)));
    const t00: ComplexNumber = { re: FLL.re[k], im: FLL.im[k] };
    const t01: ComplexNumber = { re: FRL.re[k], im: FRL.im[k] };
    const t10: ComplexNumber = { re: FLR.re[k], im: FLR.im[k] };
    const t11: ComplexNumber = { re: FRR.re[k], im: FRR.im[k] };
    const svd = computeComplex2x2SingularValues(t00, t01, t10, t11);
    const pLL = t00.re * t00.re + t00.im * t00.im;
    const pLR = t10.re * t10.re + t10.im * t10.im;
    profileFreqHz.push(Number(f.toFixed(1)));
    profileSigma1Db.push(Number((20 * Math.log10(Math.max(1e-7, svd.sigma1))).toFixed(2)));
    profileSigma2Db.push(Number((20 * Math.log10(Math.max(1e-7, svd.sigma2))).toFixed(2)));
    profileCrosstalkLrDb.push(
      pLL > 1e-14 ? Number((10 * Math.log10(Math.max(1e-18, pLR) / pLL)).toFixed(2)) : -120,
    );
  }

  // Mono compatibility (M3.2.43)
  const totCenterE = fullWin.energyL + fullWin.energyR;
  const monoSumRetentionRatio = totCenterE > 1e-18 ? fullWin.midEnergy / totCenterE : 0;
  const monoSumDropDb = monoSumRetentionRatio > 1e-12 ? 10 * Math.log10(monoSumRetentionRatio) : -120;
  const bandDrop = (mE: number, tE: number) =>
    tE > 1e-18 ? Number((10 * Math.log10(Math.max(1e-12, mE / tE))).toFixed(3)) : null;

  const monoCompatibility: MonoCompatibilityReport = {
    monoSumRetentionRatio: Number(monoSumRetentionRatio.toFixed(5)),
    monoSumDropDb: Number(monoSumDropDb.toFixed(3)),
    sideToMidDb: fullWin.sideToMidDb,
    bandDropDb: {
      lowDb: bandDrop(lowMidE, lowTotE),
      midDb: bandDrop(midMidE, midTotE),
      highDb: bandDrop(highMidE, highTotE),
    },
    cancellationWarning: monoSumDropDb < -6.0,
  };

  return {
    sampleRate,
    durationSec: Number((n / sampleRate).toFixed(4)),
    iaccSpec: spec,
    centerResponseMethod,
    superpositionResidualPeak,
    superpositionResidualRel,
    zeroLagCorrelationFull: fullWin.zeroLagCorrelation,
    iaccFull: fullWin.iacc,
    midEnergyFull: fullWin.midEnergy,
    sideEnergyFull: fullWin.sideEnergy,
    sideToMidDbFull: fullWin.sideToMidDb,
    windows,
    frequency2x2: {
      fftSize,
      analyzedSamples,
      isTruncated,
      meanCrosstalkLrDb: crossLrCount > 0 ? Number((sumCrossLr / crossLrCount).toFixed(3)) : null,
      meanCrosstalkRlDb: crossRlCount > 0 ? Number((sumCrossRl / crossRlCount).toFixed(3)) : null,
      medianConditionNumber: medianCond !== null ? Number(medianCond.toFixed(3)) : null,
      p95ConditionNumber: p95Cond !== null ? Number(p95Cond.toFixed(3)) : null,
      meanSingularRatioSigma2OverSigma1:
        activeBins > 0 ? Number((ratioSum / activeBins).toFixed(5)) : 0,
      rank1CollapsedFraction: Number(rank1CollapsedFraction.toFixed(5)),
      isGloballyRank1Collapsed: rank1CollapsedFraction > 0.9,
      profileFreqHz,
      profileSigma1Db,
      profileSigma2Db,
      profileCrosstalkLrDb,
    },
    monoCompatibility,
    channelBalance,
    independentStereoCorrelation: options.independentStereoCorrelation ?? null,
  };
}

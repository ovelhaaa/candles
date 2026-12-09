/**
 * Stereo Spatial & Transfer Matrix Analysis — Candles M1.3
 *
 * Computes:
 *   - Global, early (0..80 ms), late (> 80 ms), and windowed interchannel correlation
 *   - Energy-preserving Mid/Side decomposition:
 *       M[n] = (L[n] + R[n]) / sqrt(2),  S[n] = (L[n] - R[n]) / sqrt(2)
 *       => E_M + E_S === E_L + E_R (exact Parseval/orthogonal energy conservation!)
 *   - Lagged normalized interchannel cross-correlation over +/-1 ms lag window
 *   - Explicit disclaimer distinguishing electrical interchannel cross-correlation
 *     from physical binaural IACC (which requires HRTF / dummy-head acoustic measurement)
 *   - Full 2x2 StereoTransferMatrix characterization (hLL, hLR, hRL, hRR):
 *     direct energy, crosstalk dB, L/R balance, and symmetry check
 */

import { StereoMetrics, StereoTransferMatrix, StereoTransferMatrixMetrics } from '../types';

const INV_SQRT2 = Math.SQRT1_2;
const EPS = 1e-24;

function computePearsonCorrelation(
  a: Float32Array,
  b: Float32Array,
  start: number,
  end: number,
): number | null {
  let eA = 0;
  let eB = 0;
  let dot = 0;
  for (let i = start; i < end; i++) {
    const x = a[i];
    const y = b[i];
    eA += x * x;
    eB += y * y;
    dot += x * y;
  }
  const denom = Math.sqrt(eA * eB);
  if (denom <= 1e-18) return null;
  return Math.max(-1, Math.min(1, dot / denom));
}

function energyOf(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i];
    sum += v * v;
  }
  return sum;
}

export function analyzeStereoTransferMatrix(tm: StereoTransferMatrix): StereoTransferMatrixMetrics {
  const energyLL = energyOf(tm.hLL);
  const energyLR = energyOf(tm.hLR);
  const energyRL = energyOf(tm.hRL);
  const energyRR = energyOf(tm.hRR);

  const crosstalkLtoRDb =
    energyLL > EPS
      ? energyRL > EPS
        ? 10 * Math.log10(energyRL / energyLL)
        : -120
      : null;
  const crosstalkRtoLDb =
    energyRR > EPS
      ? energyLR > EPS
        ? 10 * Math.log10(energyLR / energyRR)
        : -120
      : null;
  const lrBalanceDb =
    energyLL > EPS && energyRR > EPS ? 10 * Math.log10(energyRR / energyLL) : null;

  // Check point-by-point symmetry: hLL == hRR and hLR == hRL
  let diffSq = 0;
  const totalE = energyLL + energyLR + energyRL + energyRR;
  const n = Math.min(tm.hLL.length, tm.hLR.length, tm.hRL.length, tm.hRR.length);
  for (let i = 0; i < n; i++) {
    const dDiag = tm.hLL[i] - tm.hRR[i];
    const dCross = tm.hLR[i] - tm.hRL[i];
    diffSq += dDiag * dDiag + dCross * dCross;
  }
  const symmetryDiffDb =
    totalE > EPS
      ? diffSq > EPS
        ? 10 * Math.log10(diffSq / totalE)
        : -120
      : null;
  const isSymmetric = symmetryDiffDb !== null && symmetryDiffDb < -40;

  return {
    energyLL,
    energyLR,
    energyRL,
    energyRR,
    crosstalkLtoRDb,
    crosstalkRtoLDb,
    lrBalanceDb,
    isSymmetric,
    symmetryDiffDb,
    interpretation: tm.interpretation ?? 'lti_transfer_matrix',
    isLinearSuperpositionValid: tm.isLinearSuperpositionValid ?? true,
    superpositionDifferencePeak: tm.superpositionDifferencePeak,
    superpositionDifferenceRel: tm.superpositionDifferenceRel,
  };
}

export function analyzeStereoResponse(
  channelL: Float32Array,
  channelR: Float32Array,
  sampleRate: number,
  transferMatrix?: StereoTransferMatrix,
  context: {
    primaryResponseMethod?: 'single_pass' | 'simultaneous_capture' | 'lti_superposition';
    measurementValidity?: import('../types').MeasurementValidity;
    validityReasons?: string[];
  } = {},
): StereoMetrics {
  const n = Math.min(channelL.length, channelR.length);
  const warnings: string[] = [];
  const validityReasons = [...(context.validityReasons ?? [])];
  let measurementValidity = context.measurementValidity ?? 'valid';

  let channelEnergyL = 0;
  let channelEnergyR = 0;
  let midEnergy = 0;
  let sideEnergy = 0;
  let peak = 0;

  for (let i = 0; i < n; i++) {
    const l = channelL[i];
    const r = channelR[i];
    if (!Number.isFinite(l) || !Number.isFinite(r)) continue;
    channelEnergyL += l * l;
    channelEnergyR += r * r;
    const m = (l + r) * INV_SQRT2;
    const s = (l - r) * INV_SQRT2;
    midEnergy += m * m;
    sideEnergy += s * s;
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peak) peak = a;
  }

  let onsetIdx = 0;
  const onsetThresh = peak * 0.1;
  if (peak > 1e-9) {
    for (let i = 0; i < n; i++) {
      if (Math.max(Math.abs(channelL[i]), Math.abs(channelR[i])) >= onsetThresh) {
        onsetIdx = i;
        break;
      }
    }
  }

  const split80 = Math.min(n, onsetIdx + Math.round(0.08 * sampleRate));
  const globalCorrelation = computePearsonCorrelation(channelL, channelR, onsetIdx, n);
  const earlyCorrelation = computePearsonCorrelation(channelL, channelR, onsetIdx, split80);
  const lateCorrelation = split80 < n - 8 ? computePearsonCorrelation(channelL, channelR, split80, n) : null;

  const maxLag = Math.min(Math.round(0.001 * sampleRate), Math.max(1, Math.floor(n / 4)));
  const normDenom = Math.sqrt(channelEnergyL * channelEnergyR);
  let maxAbsCrossCorrelation: number | null = null;
  let maxCrossCorrelationLagSamples = 0;

  if (normDenom > 1e-18 && n > 16) {
    const evalEnd = Math.min(n, onsetIdx + Math.round(4.0 * sampleRate));
    let subEL = 0;
    let subER = 0;
    for (let i = onsetIdx; i < evalEnd; i++) {
      subEL += channelL[i] * channelL[i];
      subER += channelR[i] * channelR[i];
    }
    const subDenom = Math.sqrt(subEL * subER);
    if (subDenom > 1e-18) {
      let bestAbs = -1;
      for (let lag = -maxLag; lag <= maxLag; lag++) {
        let dot = 0;
        const iStart = Math.max(onsetIdx, onsetIdx - lag);
        const iEnd = Math.min(evalEnd, evalEnd - lag);
        for (let i = iStart; i < iEnd; i++) {
          dot += channelL[i] * channelR[i + lag];
        }
        const r = Math.abs(dot / subDenom);
        if (r > bestAbs) {
          bestAbs = r;
          maxCrossCorrelationLagSamples = lag;
        }
      }
      maxAbsCrossCorrelation = Math.min(1, bestAbs);
    }
  }

  const winSamp = Math.max(32, Math.round(0.05 * sampleRate));
  const totalWinSpan = Math.max(1, n - onsetIdx);
  const numFrames = Math.min(120, Math.max(1, Math.floor(totalWinSpan / Math.max(1, Math.floor(winSamp / 2)))));
  const hop = Math.max(1, Math.floor(totalWinSpan / numFrames));
  const windowTimesSec = new Float32Array(numFrames);
  const windowedCorrelation = new Float32Array(numFrames);

  for (let f = 0; f < numFrames; f++) {
    const start = onsetIdx + f * hop;
    const end = Math.min(n, start + winSamp);
    windowTimesSec[f] = (start - onsetIdx) / sampleRate;
    const c = computePearsonCorrelation(channelL, channelR, start, end);
    windowedCorrelation[f] = c === null ? 0 : c;
  }

  const totalMS = midEnergy + sideEnergy;
  const stereoWidthIndex = totalMS > EPS ? sideEnergy / totalMS : null;
  const sideToMidRatioDb =
    midEnergy > EPS
      ? sideEnergy > EPS
        ? 10 * Math.log10(sideEnergy / midEnergy)
        : -120
      : sideEnergy > EPS
        ? 120
        : null;
  const lrEnergyBalanceDb =
    channelEnergyL > EPS && channelEnergyR > EPS
      ? 10 * Math.log10(channelEnergyR / channelEnergyL)
      : null;

  if (globalCorrelation !== null && globalCorrelation > 0.995) {
    warnings.push('Left and Right outputs are nearly identical (dual-mono correlation > 0.995).');
  }
  if (globalCorrelation !== null && globalCorrelation < -0.5) {
    warnings.push('Strong out-of-phase energy detected (negative global L/R correlation); check mono compatibility.');
  }
  if (transferMatrix && !transferMatrix.isLinearSuperpositionValid) {
    const diffPeak = transferMatrix.superpositionDifferencePeak ?? 0;
    const superpositionDetail =
      diffPeak > 1e-6
        ? `linear L+R superposition is violated (superposition discrepancy peak=${diffPeak.toExponential(2)})`
        : `linear L+R superposition is not globally guaranteed for this system class (observed discrepancy on this capture: ${diffPeak.toExponential(2)})`;
    const msg =
      `Stereo 2x2 captures represent excitation-specific individual channel responses (${transferMatrix.interpretation}), NOT a universal linear transfer matrix; ${superpositionDetail}. Primary L/R response was measured via real simultaneous dual-channel capture.`;
    warnings.push(msg);
    if (measurementValidity === 'valid') measurementValidity = 'valid_with_caveats';
    validityReasons.push(msg);
  }

  return {
    disclaimer:
      'Electrical stereo interchannel cross-correlation (L vs R signals). This is NOT a physical binaural IACC measurement (which requires HRTF or dummy-head acoustic capture).',
    measurementValidity,
    validityReasons: Array.from(new Set(validityReasons)),
    primaryResponseMethod: context.primaryResponseMethod ?? 'single_pass',
    globalCorrelation,
    earlyCorrelation,
    lateCorrelation,
    maxAbsCrossCorrelation,
    maxCrossCorrelationLagSamples,
    maxCrossCorrelationLagMs: (maxCrossCorrelationLagSamples / sampleRate) * 1000,
    windowTimesSec,
    windowedCorrelation,
    midEnergy,
    sideEnergy,
    sideToMidRatioDb,
    stereoWidthIndex,
    channelEnergyL,
    channelEnergyR,
    lrEnergyBalanceDb,
    transferMatrixMetrics: transferMatrix ? analyzeStereoTransferMatrix(transferMatrix) : undefined,
    warnings,
  };
}

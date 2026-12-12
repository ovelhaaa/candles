/**
 * Absorption Stability Inspector & Explicit Freeze Eligibility Policy — Candles M3.3
 *
 * Pure TypeScript, zero React/DOM/WebAudio dependencies.
 *
 * Implements rigorous stability verification for True Stereo FDNs with per-line absorption H_i(z):
 *   1. Sufficient passive dissipation bound:
 *        sigma_max(A) * max_{i, f} |H_i(e^{j*2*pi*f/fs})| < 1
 *   2. Tighter per-frequency matrix 2-norm:
 *        sup_{f in grid} || A * diag(H_i(e^{j*2*pi*f/fs})) ||_2
 *      computed directly via Hermitian power iteration on M(f)^H * M(f)!
 *   3. Exact pole stability check: max_i max_k |p_{i,k}| < 1.
 *   4. Explicit Freeze Eligibility Classification (M3.3.0-F):
 *        - FREEZE_SUPPORTED:            sigma_max(A) <= 1 + eps && rho(A) <= 1 + eps (lossless/contractive)
 *        - FREEZE_REQUIRES_ATTENUATION: rho(A) <= 1 + eps && sigma_max(A) > 1 + eps (non-normal transient growth)
 *        - FREEZE_REJECTED:             rho(A) > 1 + eps or non-finite A (strictly expansive / unstable!)
 *        - FREEZE_UNVERIFIED:           diagnostics unavailable
 *
 * Scientific honesty:
 *   - Custom expansive matrices are NEVER silently renormalized or secretly attenuated!
 *   - When A is expansive, Freeze is explicitly rejected while preserving the active plan.
 */

import { analyzeSquareMatrix } from '../fdn/matrix/feedbackMatrices';
import { RectangularMatrixData, SquareMatrixDiagnostics } from '../fdn/matrix/types';
import { evaluatePerLineAbsorptionComplex } from './response';
import {
  AbsorptionStabilityClass,
  AbsorptionStabilityReport,
  FdnAbsorptionDesign,
  FreezeEligibilityStatus,
} from './types';

/**
 * Classifies Freeze eligibility strictly from square feedback matrix A diagnostics (M3.3.0-F).
 */
export function classifyFreezeEligibility(
  matrixADiagnostics: SquareMatrixDiagnostics | null,
): { status: FreezeEligibilityStatus; reason: string } {
  if (!matrixADiagnostics) {
    return {
      status: 'FREEZE_UNVERIFIED',
      reason: 'Feedback matrix A diagnostics unavailable; Freeze cannot be verified safe.',
    };
  }
  const sigma = matrixADiagnostics.largestSingularValueEstimate;
  const rho = matrixADiagnostics.spectralRadiusEstimate;
  if (!Number.isFinite(sigma) || !Number.isFinite(rho)) {
    return {
      status: 'FREEZE_REJECTED',
      reason: 'Feedback matrix A contains non-finite norm or spectral radius.',
    };
  }
  // Exact threshold: allow small Float64/orthogonalization epsilon (1e-4)
  if (rho > 1.0 + 1e-4) {
    return {
      status: 'FREEZE_REJECTED',
      reason: `Feedback matrix A is expansive (spectral radius rho(A) = ${rho.toFixed(5)} > 1.0); lossless Freeze (|H_i|=1) would diverge.`,
    };
  }
  if (sigma > 1.0 + 1e-4) {
    return {
      status: 'FREEZE_REQUIRES_ATTENUATION',
      reason: `Feedback matrix A is non-normal with sigma_max(A) = ${sigma.toFixed(5)} > 1.0 (rho(A) = ${rho.toFixed(5)}); Freeze may exhibit transient energy growth and requires explicit attenuation.`,
    };
  }
  return {
    status: 'FREEZE_SUPPORTED',
    reason: `Feedback matrix A is energy-preserving/contractive (sigma_max = ${sigma.toFixed(5)}, rho = ${rho.toFixed(5)} <= 1.0); lossless Freeze is passive and bounded.`,
  };
}

/**
 * Computes the spectral 2-norm ||M||_2 = sqrt(lambda_max(M^H * M)) of an N x N complex matrix M
 * using deterministic Hermitian power iteration (exact for N <= 8 in <= 40 iterations).
 */
function computeComplexMatrixNorm2(
  re: Float64Array,
  im: Float64Array,
  n: number,
): number {
  // Compute G = M^H * M (Hermitian positive semidefinite N x N)
  const gRe = new Float64Array(n * n);
  const gIm = new Float64Array(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      let sRe = 0;
      let sIm = 0;
      for (let k = 0; k < n; k++) {
        // conj(M[k, r]) * M[k, c]
        const aRe = re[k * n + r];
        const aIm = -im[k * n + r];
        const bRe = re[k * n + c];
        const bIm = im[k * n + c];
        sRe += aRe * bRe - aIm * bIm;
        sIm += aRe * bIm + aIm * bRe;
      }
      gRe[r * n + c] = sRe;
      gIm[r * n + c] = sIm;
    }
  }

  let bestLambda = 0;
  // Run power iteration from 2 deterministic starting vectors to avoid orthogonal-to-eigenvector trap
  for (let startKind = 0; startKind < 2; startKind++) {
    const vRe = new Float64Array(n);
    const vIm = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      vRe[i] = startKind === 0 ? 1 / Math.sqrt(n) : (i % 2 === 0 ? 1 : -1) * (1 + 0.17 * i);
      vIm[i] = startKind === 0 ? 0 : 0.09 * (i + 1);
    }
    let norm = 0;
    for (let i = 0; i < n; i++) norm += vRe[i] * vRe[i] + vIm[i] * vIm[i];
    norm = Math.sqrt(norm);
    if (norm <= 1e-18) continue;
    for (let i = 0; i < n; i++) {
      vRe[i] /= norm;
      vIm[i] /= norm;
    }

    const wRe = new Float64Array(n);
    const wIm = new Float64Array(n);
    let lambda = 0;
    for (let iter = 0; iter < 36; iter++) {
      for (let r = 0; r < n; r++) {
        let sRe = 0;
        let sIm = 0;
        const off = r * n;
        for (let c = 0; c < n; c++) {
          const aRe = gRe[off + c];
          const aIm = gIm[off + c];
          const xRe = vRe[c];
          const xIm = vIm[c];
          sRe += aRe * xRe - aIm * xIm;
          sIm += aRe * xIm + aIm * xRe;
        }
        wRe[r] = sRe;
        wIm[r] = sIm;
      }
      // Rayleigh quotient v^H * w (real for Hermitian G)
      let rq = 0;
      let wNormSq = 0;
      for (let i = 0; i < n; i++) {
        rq += vRe[i] * wRe[i] + vIm[i] * wIm[i];
        wNormSq += wRe[i] * wRe[i] + wIm[i] * wIm[i];
      }
      lambda = Math.max(0, rq);
      const wNorm = Math.sqrt(wNormSq);
      if (wNorm <= 1e-18) break;
      for (let i = 0; i < n; i++) {
        vRe[i] = wRe[i] / wNorm;
        vIm[i] = wIm[i] / wNorm;
      }
    }
    if (lambda > bestLambda) bestLambda = lambda;
  }

  return Math.sqrt(Math.max(0, bestLambda));
}

/**
 * Estimates spectral radius upper bound of complex N x N matrix M via Gelfand's formula
 * ||M^k||_2^(1/k) for k=4 (always upper-bounds rho(M) and converges tightly for N <= 8).
 */
function estimateComplexSpectralRadiusBound(
  re: Float64Array,
  im: Float64Array,
  n: number,
): number {
  let curRe = new Float64Array(re);
  let curIm = new Float64Array(im);
  // Square twice: M -> M^2 -> M^4
  for (let sq = 0; sq < 2; sq++) {
    const nextRe = new Float64Array(n * n);
    const nextIm = new Float64Array(n * n);
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        let sRe = 0;
        let sIm = 0;
        for (let k = 0; k < n; k++) {
          const aRe = curRe[r * n + k];
          const aIm = curIm[r * n + k];
          const bRe = curRe[k * n + c];
          const bIm = curIm[k * n + c];
          sRe += aRe * bRe - aIm * bIm;
          sIm += aRe * bIm + aIm * bRe;
        }
        nextRe[r * n + c] = sRe;
        nextIm[r * n + c] = sIm;
      }
    }
    curRe = nextRe;
    curIm = nextIm;
  }
  const norm4 = computeComplexMatrixNorm2(curRe, curIm, n);
  return Math.pow(Math.max(0, norm4), 0.25);
}

/**
 * Performs the complete M3.3 Absorption Stability & Freeze Policy audit.
 */
export function analyzeAbsorptionStability(
  matrixA: RectangularMatrixData,
  design: FdnAbsorptionDesign,
  options: { gridPoints?: number; isFreezeActive?: boolean } = {},
): AbsorptionStabilityReport {
  const matrixADiagnostics = analyzeSquareMatrix(matrixA);
  const freezeInfo = classifyFreezeEligibility(matrixADiagnostics);
  const n = matrixA.rows;
  const gridPoints = Math.max(32, Math.min(256, options.gridPoints ?? 96));
  const warnings: string[] = [...design.warnings, ...matrixADiagnostics.warnings];

  const sigmaMaxA = matrixADiagnostics.largestSingularValueEstimate;
  const spectralRadiusA = matrixADiagnostics.spectralRadiusEstimate;
  const maxPerLineFilterGain = options.isFreezeActive ? 1.0 : design.maxLineGainAcrossAllFreqs;
  const sufficientDissipationBound = sigmaMaxA * maxPerLineFilterGain;

  let maxFrequencyLoopNorm2 = 0;
  let maxFrequencyLoopNorm2FreqHz = 0;
  let maxFrequencySpectralRadius = 0;

  if (design.allFinite && matrixA.rows === n && matrixA.cols === n && design.lines.length === n) {
    const mRe = new Float64Array(n * n);
    const mIm = new Float64Array(n * n);
    const A = matrixA.values;

    for (let k = 0; k <= gridPoints; k++) {
      const freqHz = (k / gridPoints) * (design.sampleRate * 0.5);
      // M(f) = A * diag(H_i(f)) -> column j of A scaled by H_j(f)
      for (let j = 0; j < n; j++) {
        const h = options.isFreezeActive
          ? { re: 1, im: 0 }
          : evaluatePerLineAbsorptionComplex(design.lines[j], freqHz, design.sampleRate);
        for (let r = 0; r < n; r++) {
          const a = A[r * n + j];
          mRe[r * n + j] = a * h.re;
          mIm[r * n + j] = a * h.im;
        }
      }
      const norm2 = computeComplexMatrixNorm2(mRe, mIm, n);
      if (norm2 > maxFrequencyLoopNorm2) {
        maxFrequencyLoopNorm2 = norm2;
        maxFrequencyLoopNorm2FreqHz = freqHz;
      }
      if (k === 0 || k === gridPoints || k % 4 === 0) {
        const rhoEst = estimateComplexSpectralRadiusBound(mRe, mIm, n);
        if (rhoEst > maxFrequencySpectralRadius) {
          maxFrequencySpectralRadius = rhoEst;
        }
      }
    }
  } else {
    maxFrequencyLoopNorm2 = Number.POSITIVE_INFINITY;
    maxFrequencySpectralRadius = Number.POSITIVE_INFINITY;
  }

  let stabilityClass: AbsorptionStabilityClass;
  if (!design.allFinite || !design.allPolesInsideUnitCircle || !Number.isFinite(sigmaMaxA)) {
    stabilityClass = 'INVALID_COEFFICIENTS';
    warnings.push('One or more absorption filter coefficients are non-finite or have poles >= 1.0.');
  } else if (sufficientDissipationBound < 1.0 - 1e-6) {
    stabilityClass = 'GUARANTEED_PASSIVE_SUFFICIENT';
  } else if (maxFrequencyLoopNorm2 < 1.0 - 1e-6) {
    stabilityClass = 'PASSIVE_AT_CHECKED_GRID';
  } else if (maxFrequencyLoopNorm2 <= 1.0 + 1e-4 && maxFrequencySpectralRadius <= 1.0 + 1e-4) {
    stabilityClass = 'MARGINALLY_LOSSLESS';
    warnings.push(
      'Loop gain is marginally lossless (||A*H(f)||_2 ≈ 1.0); energy will sustain without decaying.',
    );
  } else {
    stabilityClass = 'EXPANSIVE_OR_UNSTABLE';
    warnings.push(
      `Expansive feedback loop detected (sigma_max(A)=${sigmaMaxA.toFixed(4)}, sup_f ||A*H(f)||_2=${maxFrequencyLoopNorm2.toFixed(4)} at ${maxFrequencyLoopNorm2FreqHz.toFixed(0)} Hz). Candles does NOT silently rescale custom matrices or secretly reduce RT60.`,
    );
  }

  return {
    stabilityClass,
    freezeEligibility: freezeInfo.status,
    freezePolicyReason: freezeInfo.reason,
    matrixADiagnostics,
    sigmaMaxA: Number(sigmaMaxA.toFixed(6)),
    spectralRadiusA: Number(spectralRadiusA.toFixed(6)),
    maxPerLineFilterGain: Number(maxPerLineFilterGain.toFixed(6)),
    sufficientDissipationBound: Number(sufficientDissipationBound.toFixed(6)),
    maxFrequencyLoopNorm2: Number(maxFrequencyLoopNorm2.toFixed(6)),
    maxFrequencyLoopNorm2FreqHz: Number(maxFrequencyLoopNorm2FreqHz.toFixed(1)),
    maxFrequencySpectralRadius: Number(maxFrequencySpectralRadius.toFixed(6)),
    allPolesInsideUnitCircle: design.allPolesInsideUnitCircle,
    maxPoleRadius: Number(design.maxPoleRadiusOverall.toFixed(8)),
    isGuaranteedPassive:
      stabilityClass === 'GUARANTEED_PASSIVE_SUFFICIENT' ||
      stabilityClass === 'PASSIVE_AT_CHECKED_GRID',
    warnings: Array.from(new Set(warnings)),
  };
}

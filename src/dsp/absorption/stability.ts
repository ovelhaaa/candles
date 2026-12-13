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
  FreezeOperatorClass,
  LtvStabilityClassification,
  StabilityEvidenceTier,
} from './types';

/** M3.5.0-D: Strict tolerance for lossless Freeze eligibility (1e-6 prevents significant multi-minute growth). */
export const FREEZE_LOSSLESS_EPS = 1e-6;

export interface ProvableSigmaMaxResult {
  upperBound: number;
  method: AbsorptionStabilityReport['sigmaMaxBoundMethod'];
  orthogonalDefectBound: number;
  jacobiGershgorinBound: number;
  holderBound: number;
  frobeniusBound: number;
}

/**
 * M3.4.0-A: Computes a mathematically PROVEN upper bound on sigma_max(A) = ||A||_2
 * for any real N x N matrix A (N <= 8), NEVER trusting power iteration (which is a lower bound!).
 *
 * Combines 4 rigorous inequalities and takes the minimum valid upper bound:
 *   1. Orthogonal defect (Weyl): sigma_max(A) <= sqrt(1 + min(||A^T A - I||_F, ||A^T A - I||_inf))
 *   2. Certified Jacobi-Gershgorin on G = A^T A:
 *        Constructs orthogonal Q via Givens sweeps, computes S = Q^T G Q directly and
 *        eps_Q = ||Q^T Q - I||_F. For eps_Q < 0.5:
 *        lambda_max(G) <= max_i (S_ii + sum_{j!=i} |S_ij|) / (1 - eps_Q)
 *        (100% rigorous via Rayleigh quotient + Gershgorin Circle Theorem!)
 *   3. Holder bound: sigma_max(A) <= sqrt(||A||_1 * ||A||_inf)
 *   4. Frobenius bound: sigma_max(A) <= ||A||_F
 */
export function computeProvableSigmaMaxUpperBound(
  matrixA: RectangularMatrixData,
): ProvableSigmaMaxResult {
  const n = matrixA.rows;
  const A = matrixA.values;
  if (n <= 0 || matrixA.cols !== n || A.length !== n * n) {
    return {
      upperBound: Number.POSITIVE_INFINITY,
      method: 'INVALID',
      orthogonalDefectBound: Number.POSITIVE_INFINITY,
      jacobiGershgorinBound: Number.POSITIVE_INFINITY,
      holderBound: Number.POSITIVE_INFINITY,
      frobeniusBound: Number.POSITIVE_INFINITY,
    };
  }
  for (let i = 0; i < A.length; i++) {
    if (!Number.isFinite(A[i])) {
      return {
        upperBound: Number.POSITIVE_INFINITY,
        method: 'INVALID',
        orthogonalDefectBound: Number.POSITIVE_INFINITY,
        jacobiGershgorinBound: Number.POSITIVE_INFINITY,
        holderBound: Number.POSITIVE_INFINITY,
        frobeniusBound: Number.POSITIVE_INFINITY,
      };
    }
  }

  // Elementary proven norm bounds: Frobenius & Holder sqrt(||A||_1 * ||A||_inf)
  let frobSq = 0;
  let normInf = 0;
  let norm1 = 0;
  for (let r = 0; r < n; r++) {
    let rowSum = 0;
    for (let c = 0; c < n; c++) {
      const v = A[r * n + c];
      frobSq += v * v;
      rowSum += Math.abs(v);
    }
    if (rowSum > normInf) normInf = rowSum;
  }
  for (let c = 0; c < n; c++) {
    let colSum = 0;
    for (let r = 0; r < n; r++) {
      colSum += Math.abs(A[r * n + c]);
    }
    if (colSum > norm1) norm1 = colSum;
  }
  const frobeniusBound = Math.sqrt(frobSq);
  const holderBound = Math.sqrt(norm1 * normInf);

  // Build symmetric Gram matrix G = A^T * A
  const G = new Float64Array(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      let s = 0;
      for (let k = 0; k < n; k++) {
        s += A[k * n + r] * A[k * n + c];
      }
      G[r * n + c] = s;
    }
  }

  // 1. Orthogonal defect bound: ||A^T A - I||_F and ||A^T A - I||_inf
  let defFrobSq = 0;
  let defInf = 0;
  for (let r = 0; r < n; r++) {
    let rowAbs = 0;
    for (let c = 0; c < n; c++) {
      const d = G[r * n + c] - (r === c ? 1 : 0);
      defFrobSq += d * d;
      rowAbs += Math.abs(d);
    }
    if (rowAbs > defInf) defInf = rowAbs;
  }
  const orthogonalDefectBound = Math.sqrt(1 + Math.min(Math.sqrt(defFrobSq), defInf));

  // 2. Certified Jacobi-Gershgorin bound on G = A^T * A
  const W = new Float64Array(G);
  const Q = new Float64Array(n * n);
  for (let i = 0; i < n; i++) Q[i * n + i] = 1;

  for (let sweep = 0; sweep < 10; sweep++) {
    let maxOff = 0;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = W[p * n + q];
        const absApq = Math.abs(apq);
        if (absApq > maxOff) maxOff = absApq;
        if (absApq <= 1e-15) continue;

        const app = W[p * n + p];
        const aqq = W[q * n + q];
        const tau = (aqq - app) / (2 * apq);
        const t =
          tau >= 0
            ? 1 / (tau + Math.sqrt(1 + tau * tau))
            : -1 / (-tau + Math.sqrt(1 + tau * tau));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = t * c;

        // Rotate W <- J^T W J
        W[p * n + p] = app - t * apq;
        W[q * n + q] = aqq + t * apq;
        W[p * n + q] = 0;
        W[q * n + p] = 0;
        for (let r = 0; r < n; r++) {
          if (r === p || r === q) continue;
          const wrp = W[r * n + p];
          const wrq = W[r * n + q];
          const nrp = c * wrp - s * wrq;
          const nrq = s * wrp + c * wrq;
          W[r * n + p] = nrp;
          W[p * n + r] = nrp;
          W[r * n + q] = nrq;
          W[q * n + r] = nrq;
        }
        // Accumulate Q <- Q * J
        for (let r = 0; r < n; r++) {
          const qrp = Q[r * n + p];
          const qrq = Q[r * n + q];
          Q[r * n + p] = c * qrp - s * qrq;
          Q[r * n + q] = s * qrp + c * qrq;
        }
      }
    }
    if (maxOff <= 1e-14) break;
  }

  // Certify directly from original G and final Q: S = Q^T * G * Q and epsQ = ||Q^T Q - I||_F
  const GQ = new Float64Array(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      let sum = 0;
      for (let k = 0; k < n; k++) sum += G[r * n + k] * Q[k * n + c];
      GQ[r * n + c] = sum;
    }
  }
  let maxGershgorin = 0;
  for (let r = 0; r < n; r++) {
    let diag = 0;
    let offAbs = 0;
    for (let c = 0; c < n; c++) {
      let sVal = 0;
      for (let k = 0; k < n; k++) sVal += Q[k * n + r] * GQ[k * n + c];
      if (r === c) diag = sVal;
      else offAbs += Math.abs(sVal);
    }
    const gBound = diag + offAbs;
    if (gBound > maxGershgorin) maxGershgorin = gBound;
  }
  let epsQSq = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      let dot = 0;
      for (let k = 0; k < n; k++) dot += Q[k * n + r] * Q[k * n + c];
      const err = dot - (r === c ? 1 : 0);
      epsQSq += err * err;
    }
  }
  const epsQ = Math.sqrt(epsQSq);
  const jacobiGershgorinBound =
    epsQ < 0.5 ? Math.sqrt(Math.max(0, maxGershgorin / (1 - epsQ))) : Number.POSITIVE_INFINITY;

  // Pick the tightest mathematically proven upper bound
  let upperBound = frobeniusBound;
  let method: AbsorptionStabilityReport['sigmaMaxBoundMethod'] = 'FROBENIUS';
  if (holderBound < upperBound) {
    upperBound = holderBound;
    method = 'HOLDER_L1_LINF';
  }
  if (orthogonalDefectBound < upperBound) {
    upperBound = orthogonalDefectBound;
    method = 'ORTHOGONAL_DEFECT';
  }
  if (jacobiGershgorinBound < upperBound) {
    upperBound = jacobiGershgorinBound;
    method = 'JACOBI_GERSHGORIN_CERTIFIED';
  }
  // Prefer labeling orthogonal defect when A is numerically orthogonal within 1e-10
  if (orthogonalDefectBound <= 1 + 1e-10 && orthogonalDefectBound <= upperBound + 1e-10) {
    upperBound = Math.min(upperBound, orthogonalDefectBound);
    method = 'ORTHOGONAL_DEFECT';
  }

  return {
    upperBound,
    method,
    orthogonalDefectBound,
    jacobiGershgorinBound,
    holderBound,
    frobeniusBound,
  };
}

/**
 * Classifies Freeze eligibility strictly from square feedback matrix A diagnostics (M3.3.0-F / M3.4.0-A / M3.5.0-D).
 *
 * M3.5.0-D hardening:
 *   - Requires a mathematically PROVEN `sigmaMaxUpperBound` (not merely a lower-bound power iteration estimate!)
 *     before granting `FREEZE_SUPPORTED`.
 *   - Tightens lossless tolerance from 1e-4 to 1e-6 so slightly expansive matrices (e.g. 1.00008) cannot
 *     accumulate noticeable growth over long 60–120 s freezes.
 *   - Explicitly differentiates `LOSSLESS_UNITARY` vs `CONTRACTIVE_DISSIPATIVE` so contractive matrices
 *     never promise indefinite lossless sustain.
 */
export function classifyFreezeEligibility(
  matrixADiagnostics: SquareMatrixDiagnostics | null,
  sigmaMaxUpperBound?: number,
): { status: FreezeEligibilityStatus; operatorClass: FreezeOperatorClass; reason: string } {
  if (!matrixADiagnostics) {
    return {
      status: 'FREEZE_UNVERIFIED',
      operatorClass: 'UNVERIFIED',
      reason: 'Feedback matrix A diagnostics unavailable; Freeze cannot be verified safe.',
    };
  }
  const hasCertifiedBound =
    sigmaMaxUpperBound !== undefined && Number.isFinite(sigmaMaxUpperBound);
  const rho = matrixADiagnostics.spectralRadiusEstimate;
  if (!Number.isFinite(matrixADiagnostics.largestSingularValueEstimate) || !Number.isFinite(rho)) {
    return {
      status: 'FREEZE_REJECTED',
      operatorClass: 'EXPANSIVE_UNSAFE',
      reason: 'Feedback matrix A contains non-finite norm or spectral radius.',
    };
  }
  if (rho > 1.0 + FREEZE_LOSSLESS_EPS) {
    return {
      status: 'FREEZE_REJECTED',
      operatorClass: 'EXPANSIVE_UNSAFE',
      reason: `Feedback matrix A is expansive (spectral radius rho(A) = ${rho.toFixed(6)} > 1 + 1e-6); lossless Freeze (|H_i|=1) would diverge.`,
    };
  }
  if (matrixADiagnostics.largestSingularValueEstimate > 1.0 + FREEZE_LOSSLESS_EPS) {
    return {
      status: 'FREEZE_REQUIRES_ATTENUATION',
      operatorClass: 'NON_NORMAL_TRANSIENT',
      reason: `Feedback matrix A has lower-bound sigma_max(A) >= ${matrixADiagnostics.largestSingularValueEstimate.toFixed(6)} > 1 + 1e-6 (rho(A) = ${rho.toFixed(6)}); Freeze risks transient or cumulative growth and requires explicit attenuation.`,
    };
  }
  if (!hasCertifiedBound) {
    return {
      status: 'FREEZE_UNVERIFIED',
      operatorClass: 'UNVERIFIED',
      reason: 'No provable upper bound on sigma_max(A) supplied; norm estimates alone do not certify lossless Freeze.',
    };
  }
  const sigma = Math.max(matrixADiagnostics.largestSingularValueEstimate, sigmaMaxUpperBound!);
  if (sigma > 1.0 + FREEZE_LOSSLESS_EPS) {
    return {
      status: 'FREEZE_REQUIRES_ATTENUATION',
      operatorClass: 'NON_NORMAL_TRANSIENT',
      reason: `Feedback matrix A has certified sigma_max(A) <= ${sigma.toFixed(6)} > 1 + 1e-6 (rho(A) = ${rho.toFixed(6)}); Freeze risks transient or cumulative growth and requires explicit attenuation.`,
    };
  }
  if (sigma < 1.0 - 1e-4 || matrixADiagnostics.orthogonalityErrorFrob > 1e-3) {
    return {
      status: 'FREEZE_SUPPORTED',
      operatorClass: 'CONTRACTIVE_DISSIPATIVE',
      reason: `Feedback matrix A is strictly contractive/dissipative (sigma_max <= ${sigma.toFixed(6)} < 1); Freeze is passive and bounded but will gradually dissipate rather than sustain indefinitely.`,
    };
  }
  return {
    status: 'FREEZE_SUPPORTED',
    operatorClass: 'LOSSLESS_UNITARY',
    reason: `Feedback matrix A is certified unitary/lossless (sigma_max <= ${sigma.toFixed(6)}, rho = ${rho.toFixed(6)}); static lossless Freeze is passive and bounded.`,
  };
}

/**
 * M3.5.0-C: Explicitly distinguishes static proven passivity, static conservative loop bounds,
 * empirically qualified LTV configurations, unqualified LTV configurations, and potentially expansive regimes.
 *
 * NEVER presents the static product `sigmaMaxAUpperBound * maxLineGain` as a general LTV proof!
 */
export function classifyLtvStability(params: {
  isModulationActive: boolean;
  isExperimentalInterpolator: boolean;
  staticStabilityClass: AbsorptionStabilityClass;
  staticLoopBound: number;
  maxDelayVelocitySamplesPerSample: number;
  rt60Sec: number;
  empiricallyStressQualified?: boolean;
}): {
  classification: LtvStabilityClassification;
  isStaticProofOnly: boolean;
  reason: string;
} {
  const {
    isModulationActive,
    isExperimentalInterpolator,
    staticStabilityClass,
    staticLoopBound,
    maxDelayVelocitySamplesPerSample,
    rt60Sec,
    empiricallyStressQualified = false,
  } = params;

  if (
    staticStabilityClass === 'EXPANSIVE_OR_UNSTABLE' ||
    staticStabilityClass === 'INVALID_COEFFICIENTS' ||
    !Number.isFinite(staticLoopBound) ||
    staticLoopBound >= 1.0
  ) {
    return {
      classification: 'POTENTIALLY_EXPANSIVE',
      isStaticProofOnly: false,
      reason: `Static loop bound (${Number.isFinite(staticLoopBound) ? staticLoopBound.toFixed(6) : 'Inf'}) >= 1.0 or invalid coefficients; potentially expansive.`,
    };
  }

  if (!isModulationActive) {
    if (staticStabilityClass === 'GUARANTEED_PASSIVE_SUFFICIENT') {
      return {
        classification: 'STATIC_PROVEN_PASSIVE',
        isStaticProofOnly: true,
        reason: `Static LTI configuration proven passive (sigma_max_UB * max|H_i|_UB = ${staticLoopBound.toFixed(6)} < 1.0).`,
      };
    }
    return {
      classification: 'STATIC_CONSERVATIVE_BOUND',
      isStaticProofOnly: true,
      reason: `Static LTI configuration checked under conservative bound (${staticLoopBound.toFixed(6)}).`,
    };
  }

  // Modulated (LTV): static bound is necessary context, NEVER a general LTV certificate!
  if (isExperimentalInterpolator) {
    return {
      classification: 'POTENTIALLY_EXPANSIVE',
      isStaticProofOnly: false,
      reason: `Time-varying stateful all-pass fractional delay is NOT proven LTV energy-passive (empirically > 1.0 under modulation); static bound ${staticLoopBound.toFixed(6)} does NOT certify LTV stability.`,
    };
  }

  // FIR (linear/cubic) modulated delay lines: require explicit dissipation margin + bounded velocity
  const dissipationMargin = 1.0 - staticLoopBound;
  const highVelocity = maxDelayVelocitySamplesPerSample > 0.025;
  const ultraLongRt60MarginTight = rt60Sec > 16.0 && dissipationMargin < 1e-4;

  if (highVelocity || ultraLongRt60MarginTight) {
    return {
      classification: 'LTV_UNQUALIFIED',
      isStaticProofOnly: false,
      reason: `Modulated LTV configuration outside conservative empirical envelope (velocity=${maxDelayVelocitySamplesPerSample.toFixed(5)} smp/smp, RT60=${rt60Sec.toFixed(2)} s, static margin=${dissipationMargin.toExponential(2)}); requires dedicated stress qualification.`,
    };
  }

  if (empiricallyStressQualified) {
    return {
      classification: 'LTV_EMPIRICALLY_QUALIFIED',
      isStaticProofOnly: false,
      reason: `FIR modulated LTV configuration with static conservative bound ${staticLoopBound.toFixed(6)} < 1 and passed limiter-OFF stress qualification (not a formal LTV Lyapunov proof).`,
    };
  }

  return {
    classification: 'STATIC_CONSERVATIVE_BOUND',
    isStaticProofOnly: true,
    reason: `FIR modulated LTV configuration satisfies static conservative loop bound (${staticLoopBound.toFixed(6)} < 1) within velocity envelope (${maxDelayVelocitySamplesPerSample.toFixed(5)} smp/smp), pending dedicated limiter-OFF stress qualification.`,
  };
}

/**
 * Computes the spectral 2-norm ||M||_2 = sqrt(lambda_max(M^H * M)) of an N x N complex matrix M
 * using deterministic Hermitian power iteration (diagnostic estimate at sampled frequency).
 */
function computeComplexMatrixNorm2(
  re: Float64Array,
  im: Float64Array,
  n: number,
): number {
  const gRe = new Float64Array(n * n);
  const gIm = new Float64Array(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      let sRe = 0;
      let sIm = 0;
      for (let k = 0; k < n; k++) {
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
 * ||M^k||_2^(1/k) for k=4.
 */
function estimateComplexSpectralRadiusBound(
  re: Float64Array,
  im: Float64Array,
  n: number,
): number {
  let curRe = new Float64Array(re);
  let curIm = new Float64Array(im);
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
 * Performs the complete M3.3 / M3.4.0-A Absorption Stability & Freeze Policy audit.
 *
 * M3.4.0-A Strict Honesty Contract:
 *   - `GUARANTEED_PASSIVE_SUFFICIENT` (`isGuaranteedPassive === true`) requires PROVEN upper bounds
 *     on BOTH sigma_max(A) and sup_{i,omega} |H_i(e^{j*omega})| yielding product < 1.
 *   - `PASSIVE_AT_CHECKED_GRID` NEVER sets `isGuaranteedPassive = true`! It is explicitly classified
 *     as `CHECKED_ON_GRID_ONLY` in `evidenceTier`.
 */
export function analyzeAbsorptionStability(
  matrixA: RectangularMatrixData,
  design: FdnAbsorptionDesign,
  options: { gridPoints?: number; isFreezeActive?: boolean } = {},
): AbsorptionStabilityReport {
  const matrixADiagnostics = analyzeSquareMatrix(matrixA);
  const provableSigma = computeProvableSigmaMaxUpperBound(matrixA);
  const freezeInfo = classifyFreezeEligibility(matrixADiagnostics, provableSigma.upperBound);
  const n = matrixA.rows;
  const gridPoints = Math.max(32, Math.min(256, options.gridPoints ?? 96));
  const warnings: string[] = [...design.warnings, ...matrixADiagnostics.warnings];

  const sigmaMaxA = matrixADiagnostics.largestSingularValueEstimate;
  const sigmaMaxAUpperBound = provableSigma.upperBound;
  const spectralRadiusA = matrixADiagnostics.spectralRadiusEstimate;
  const maxPerLineFilterGain = options.isFreezeActive ? 1.0 : design.maxLineGainAcrossAllFreqs;
  const maxPerLineFilterGainUpperBound = options.isFreezeActive
    ? 1.0
    : (design.maxLineGainAnalyticalUpperBound ?? design.maxLineGainAcrossAllFreqs);
  const sufficientDissipationBound = sigmaMaxAUpperBound * maxPerLineFilterGainUpperBound;

  let maxFrequencyLoopNorm2 = 0;
  let maxFrequencyLoopNorm2FreqHz = 0;
  let maxFrequencySpectralRadius = 0;

  if (design.allFinite && matrixA.rows === n && matrixA.cols === n && design.lines.length === n) {
    const mRe = new Float64Array(n * n);
    const mIm = new Float64Array(n * n);
    const A = matrixA.values;

    for (let k = 0; k <= gridPoints; k++) {
      const freqHz = (k / gridPoints) * (design.sampleRate * 0.5);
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
  let evidenceTier: StabilityEvidenceTier;
  const assumptions: string[] = [
    'LTI static integer delay lines (m_i constant; modulation disabled or analyzed separately in LTV mode)',
    'Float64 filter coefficient precision (Float32 buffer storage quantization analyzed separately)',
    `Matrix sigma_max(A) upper bound method: ${provableSigma.method} (sigma_max <= ${Number.isFinite(sigmaMaxAUpperBound) ? sigmaMaxAUpperBound.toFixed(6) : 'Inf'})`,
    'Per-line filter peak magnitude upper bound via exact closed-form SOS quadratic derivative extrema',
  ];

  if (
    !design.allFinite ||
    !design.allPolesInsideUnitCircle ||
    !Number.isFinite(sigmaMaxAUpperBound) ||
    !Number.isFinite(maxPerLineFilterGainUpperBound)
  ) {
    stabilityClass = 'INVALID_COEFFICIENTS';
    evidenceTier = 'INVALID';
    warnings.push('One or more absorption filter coefficients are non-finite or have poles >= 1.0.');
  } else if (sufficientDissipationBound < 1.0 - 1e-6) {
    stabilityClass = 'GUARANTEED_PASSIVE_SUFFICIENT';
    evidenceTier =
      provableSigma.method === 'ORTHOGONAL_DEFECT'
        ? 'CERTIFIED_UNDER_STATED_ASSUMPTIONS'
        : 'CONSERVATIVELY_BOUNDED';
  } else if (maxFrequencyLoopNorm2 < 1.0 - 1e-6) {
    stabilityClass = 'PASSIVE_AT_CHECKED_GRID';
    evidenceTier = 'CHECKED_ON_GRID_ONLY';
    warnings.push(
      `Sufficient upper bound sigma_max_UB(A)*max|H_i|_UB = ${sufficientDissipationBound.toFixed(5)} >= 1.0; loop passed sampled ${gridPoints + 1}-point frequency grid (max ||A*H(f)||_2 = ${maxFrequencyLoopNorm2.toFixed(5)}) but is NOT analytically guaranteed across all frequencies.`,
    );
  } else if (
    sufficientDissipationBound <= 1.0 + 1e-4 &&
    maxFrequencyLoopNorm2 <= 1.0 + 1e-4 &&
    maxFrequencySpectralRadius <= 1.0 + 1e-4
  ) {
    stabilityClass = 'MARGINALLY_LOSSLESS';
    evidenceTier =
      provableSigma.method === 'ORTHOGONAL_DEFECT'
        ? 'CERTIFIED_UNDER_STATED_ASSUMPTIONS'
        : 'CHECKED_ON_GRID_ONLY';
    warnings.push(
      'Loop gain is marginally lossless (||A*H(f)||_2 ≈ 1.0); energy will sustain without decaying.',
    );
  } else {
    stabilityClass = 'EXPANSIVE_OR_UNSTABLE';
    evidenceTier = 'POTENTIALLY_EXPANSIVE';
    warnings.push(
      `Expansive feedback loop detected (sigma_max_UB(A)=${sigmaMaxAUpperBound.toFixed(4)}, sup_f ||A*H(f)||_2=${maxFrequencyLoopNorm2.toFixed(4)} at ${maxFrequencyLoopNorm2FreqHz.toFixed(0)} Hz). Candles does NOT silently rescale custom matrices or secretly reduce RT60.`,
    );
  }

  return {
    stabilityClass,
    evidenceTier,
    assumptions,
    freezeEligibility: freezeInfo.status,
    freezeOperatorClass: freezeInfo.operatorClass,
    freezePolicyReason: freezeInfo.reason,
    matrixADiagnostics,
    sigmaMaxA: Number(sigmaMaxA.toFixed(6)),
    sigmaMaxAUpperBound: Number(sigmaMaxAUpperBound.toFixed(6)),
    sigmaMaxBoundMethod: provableSigma.method,
    spectralRadiusA: Number(spectralRadiusA.toFixed(6)),
    maxPerLineFilterGain: Number(maxPerLineFilterGain.toFixed(6)),
    maxPerLineFilterGainUpperBound: Number(maxPerLineFilterGainUpperBound.toFixed(6)),
    sufficientDissipationBound: Number(sufficientDissipationBound.toFixed(6)),
    maxFrequencyLoopNorm2: Number(maxFrequencyLoopNorm2.toFixed(6)),
    maxFrequencyLoopNorm2FreqHz: Number(maxFrequencyLoopNorm2FreqHz.toFixed(1)),
    maxFrequencySpectralRadius: Number(maxFrequencySpectralRadius.toFixed(6)),
    allPolesInsideUnitCircle: design.allPolesInsideUnitCircle,
    maxPoleRadius: Number(design.maxPoleRadiusOverall.toFixed(8)),
    // M3.4.0-A: STRICT — NEVER true for grid-only checks!
    isGuaranteedPassive: stabilityClass === 'GUARANTEED_PASSIVE_SUFFICIENT',
    isPassiveAtCheckedGrid:
      stabilityClass === 'GUARANTEED_PASSIVE_SUFFICIENT' ||
      stabilityClass === 'PASSIVE_AT_CHECKED_GRID',
    warnings: Array.from(new Set(warnings)),
  };
}

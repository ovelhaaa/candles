/**
 * Matrix Structure Classification & Stability Diagnostics — M1.2.8 / M1.2.11
 *
 * Analyzes N x N FDN feedback matrices for:
 *   - Finite validation
 *   - Orthogonality error: max_{i,j} |(A^T A - I)_{i,j}|
 *   - Frobenius norm: ||A||_F
 *   - Largest singular value sigma_max(A) = sqrt(lambda_max(A^T A)) via power iteration
 *   - Maximum instantaneous energy gain: sigma_max(A)^2
 *   - Potentially amplifying detection (sigma_max * |decay| > 1 + tol)
 *   - Exact specialized structure identification for safe zero-approximation fast paths
 *     (identity, zero, permutation, hadamard4, householder8)
 */

import { HADAMARD_4X4, HOUSEHOLDER_8X8 } from '../contract/primitives';

export type MatrixStructureKind =
  | 'identity'
  | 'zero'
  | 'permutation'
  | 'hadamard4'
  | 'householder8'
  | 'generic';

export interface MatrixAnalysisReport {
  size: number;
  valid: boolean;
  hasNonFinite: boolean;
  /** Exact zero-tolerance fast-path kind used by ReverbDspKernel */
  structure: MatrixStructureKind;
  /** Diagnostic approximate structure within 1e-6 (never used to substitute runtime fast paths) */
  approximateStructure?: MatrixStructureKind;
  permutationCols?: number[];
  maxOrthogonalityError: number;
  isOrthogonal: boolean;
  frobeniusNorm: number;
  largestSingularValue: number;
  maxEnergyGain: number;
  effectiveLoopNorm: number;
  potentiallyAmplifying: boolean;
  notes: string[];
}

export function classifyMatrixStructure(
  matrix: number[][],
  tol = 0,
): { kind: MatrixStructureKind; permutationCols?: number[] } {
  const n = matrix.length;
  if (n === 0) return { kind: 'generic' };

  // Check Zero
  let allZero = true;
  for (let i = 0; i < n && allZero; i++) {
    for (let j = 0; j < n; j++) {
      if (Math.abs(matrix[i][j]) > tol) {
        allZero = false;
        break;
      }
    }
  }
  if (allZero) return { kind: 'zero' };

  // Check Identity
  let isId = true;
  for (let i = 0; i < n && isId; i++) {
    for (let j = 0; j < n; j++) {
      const exp = i === j ? 1 : 0;
      if (Math.abs(matrix[i][j] - exp) > tol) {
        isId = false;
        break;
      }
    }
  }
  if (isId) return { kind: 'identity' };

  // Check Permutation (exact 0/1 with one 1 per row & column)
  const permCols = new Array<number>(n).fill(-1);
  const usedCol = new Array<boolean>(n).fill(false);
  let isPerm = true;
  for (let i = 0; i < n && isPerm; i++) {
    let foundCol = -1;
    for (let j = 0; j < n; j++) {
      const v = matrix[i][j];
      if (Math.abs(v - 1) <= tol) {
        if (foundCol !== -1 || usedCol[j]) {
          isPerm = false;
          break;
        }
        foundCol = j;
      } else if (Math.abs(v) > tol) {
        isPerm = false;
        break;
      }
    }
    if (foundCol === -1) isPerm = false;
    else {
      permCols[i] = foundCol;
      usedCol[foundCol] = true;
    }
  }
  if (isPerm) return { kind: 'permutation', permutationCols: permCols };

  // Check exact normalized Hadamard 4x4
  if (n === 4) {
    let match = true;
    for (let i = 0; i < 4 && match; i++) {
      for (let j = 0; j < 4; j++) {
        if (Math.abs(matrix[i][j] - HADAMARD_4X4[i][j]) > tol) {
          match = false;
          break;
        }
      }
    }
    if (match) return { kind: 'hadamard4' };
  }

  // Check exact normalized Householder 8x8
  if (n === 8) {
    let match = true;
    for (let i = 0; i < 8 && match; i++) {
      for (let j = 0; j < 8; j++) {
        if (Math.abs(matrix[i][j] - HOUSEHOLDER_8X8[i][j]) > tol) {
          match = false;
          break;
        }
      }
    }
    if (match) return { kind: 'householder8' };
  }

  return { kind: 'generic' };
}

/**
 * Computes largest singular value sigma_max(A) = sqrt(lambda_max(A^T A))
 * via power iteration on the symmetric positive semidefinite Gram matrix G = A^T A,
 * using deterministic multi-seed starting vectors so invariant subspaces cannot hide
 * the dominant eigenvalue (e.g. permutation / diagonal matrices).
 */
export function computeLargestSingularValue(matrix: number[][], iterations = 80): number {
  const n = matrix.length;
  if (n === 0) return 0;

  // Build G = A^T A
  const G: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let sum = 0;
      for (let k = 0; k < n; k++) sum += matrix[k][i] * matrix[k][j];
      G[i][j] = sum;
    }
  }

  let bestLambda = 0;

  // Try canonical basis vectors plus a skew vector to guarantee overlap with max eigenvector
  for (let seed = 0; seed <= n; seed++) {
    const v = new Array<number>(n).fill(0);
    if (seed < n) {
      for (let i = 0; i < n; i++) v[i] = i === seed ? 1 : 0.13 * ((i + 1) / n);
    } else {
      for (let i = 0; i < n; i++) v[i] = Math.cos((i + 1) * 1.17);
    }

    let norm = Math.hypot(...v);
    if (norm === 0) continue;
    for (let i = 0; i < n; i++) v[i] /= norm;

    let lambda = 0;
    for (let it = 0; it < iterations; it++) {
      const w = new Array<number>(n).fill(0);
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let j = 0; j < n; j++) s += G[i][j] * v[j];
        w[i] = s;
      }
      norm = Math.hypot(...w);
      if (norm < 1e-15) {
        lambda = 0;
        break;
      }
      // Rayleigh quotient v^T G v = v^T w
      let rq = 0;
      for (let i = 0; i < n; i++) rq += v[i] * w[i];
      lambda = Math.max(0, rq);
      for (let i = 0; i < n; i++) v[i] = w[i] / norm;
    }
    if (lambda > bestLambda) bestLambda = lambda;
  }

  return Math.sqrt(Math.max(0, bestLambda));
}

export function analyzeMatrix(matrix: number[][], decay = 1.0): MatrixAnalysisReport {
  const notes: string[] = [];
  if (!Array.isArray(matrix) || matrix.length === 0) {
    return {
      size: 0,
      valid: false,
      hasNonFinite: true,
      structure: 'generic',
      maxOrthogonalityError: Infinity,
      isOrthogonal: false,
      frobeniusNorm: 0,
      largestSingularValue: 0,
      maxEnergyGain: 0,
      effectiveLoopNorm: 0,
      potentiallyAmplifying: false,
      notes: ['Matrix is empty or not an array.'],
    };
  }

  const n = matrix.length;
  let hasNonFinite = false;
  let frobSq = 0;
  for (let i = 0; i < n; i++) {
    if (!Array.isArray(matrix[i]) || matrix[i].length !== n) {
      return {
        size: n,
        valid: false,
        hasNonFinite: true,
        structure: 'generic',
        maxOrthogonalityError: Infinity,
        isOrthogonal: false,
        frobeniusNorm: 0,
        largestSingularValue: 0,
        maxEnergyGain: 0,
        effectiveLoopNorm: 0,
        potentiallyAmplifying: false,
        notes: [`Row ${i} does not have length ${n}.`],
      };
    }
    for (let j = 0; j < n; j++) {
      const val = matrix[i][j];
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        hasNonFinite = true;
      } else {
        frobSq += val * val;
      }
    }
  }

  if (hasNonFinite) {
    return {
      size: n,
      valid: false,
      hasNonFinite: true,
      structure: 'generic',
      maxOrthogonalityError: Infinity,
      isOrthogonal: false,
      frobeniusNorm: NaN,
      largestSingularValue: NaN,
      maxEnergyGain: NaN,
      effectiveLoopNorm: NaN,
      potentiallyAmplifying: true,
      notes: ['Matrix contains NaN or Infinity entries.'],
    };
  }

  // Orthogonality check max|A^T A - I|
  let maxOrthoErr = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let dot = 0;
      for (let k = 0; k < n; k++) dot += matrix[k][i] * matrix[k][j];
      const expected = i === j ? 1 : 0;
      const err = Math.abs(dot - expected);
      if (err > maxOrthoErr) maxOrthoErr = err;
    }
  }

  const sigmaMax = computeLargestSingularValue(matrix);
  const maxEnergyGain = sigmaMax * sigmaMax;
  const absDecay = Number.isFinite(decay) ? Math.abs(decay) : 1.0;
  const effectiveLoopNorm = sigmaMax * absDecay;
  const potentiallyAmplifying = effectiveLoopNorm > 1.001;
  const structureInfo = classifyMatrixStructure(matrix, 0);
  const approxInfo = classifyMatrixStructure(matrix, 1e-6);

  if (potentiallyAmplifying) {
    notes.push(
      `Matrix * decay has spectral norm ${effectiveLoopNorm.toFixed(4)} > 1.0 (max energy gain ${(effectiveLoopNorm * effectiveLoopNorm).toFixed(4)}x); feedback loop may amplify energy unless damped.`,
    );
  }
  if (structureInfo.kind === 'generic' && approxInfo.kind !== 'generic') {
    notes.push(
      `Matrix is within 1e-6 of '${approxInfo.kind}' but not exact; runtime executes exact generic multiplication with zero approximation.`,
    );
  }
  if (maxOrthoErr <= 1e-4) {
    notes.push(
      'Matrix is orthogonal (A^T A ≈ I, ||Ax||^2 ≈ ||x||^2), but whole-network stability still depends on external loop gains, filters, interpolators, pitch shifting, and parallel summing.',
    );
  }

  return {
    size: n,
    valid: true,
    hasNonFinite: false,
    structure: structureInfo.kind,
    approximateStructure: approxInfo.kind,
    permutationCols: structureInfo.permutationCols,
    maxOrthogonalityError: Number(maxOrthoErr.toExponential(3)),
    isOrthogonal: maxOrthoErr <= 1e-4,
    frobeniusNorm: Number(Math.sqrt(frobSq).toFixed(6)),
    largestSingularValue: Number(sigmaMax.toFixed(6)),
    maxEnergyGain: Number(maxEnergyGain.toFixed(6)),
    effectiveLoopNorm: Number(effectiveLoopNorm.toFixed(6)),
    potentiallyAmplifying,
    notes,
  };
}

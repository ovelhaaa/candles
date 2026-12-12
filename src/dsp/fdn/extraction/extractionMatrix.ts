/**
 * True Stereo Extraction Matrix C ∈ R^(2×N) & B/C Coupling — Candles M3.2 (M3.2.22–M3.2.25)
 *
 * Maps N mono delay line outputs r[n] ∈ R^N to independent stereo outputs y[n] ∈ R²:
 *   y_L[n] = sum_{i=0}^{N-1} C[0, i] * r_i[n]
 *   y_R[n] = sum_{i=0}^{N-1} C[1, i] * r_i[n]
 *
 * Scientific caveat:
 *   Row orthonormality (`C * Cᵀ = I₂`) guarantees energy preservation and independent
 *   extraction subspaces, but does NOT by itself guarantee zero late interaural correlation
 *   under arbitrary `A`, `B`, and delay lengths — stereo width MUST be empirically verified
 *   by the True Stereo Laboratory!
 */

import {
  ExtractionFamily,
  ExtractionMatrixSpec,
  FdnDimension,
  RectangularMatrixData,
  RectangularMatrixDiagnostics,
} from '../matrix/types';
import {
  computeNumericalRank,
  createNormalizedHadamardMatrix,
  createSeededRng,
} from '../matrix/feedbackMatrices';
import { transposeMatrix } from '../injection/injectionMatrix';

export const EXTRACTION_FAMILY_INDEX: ExtractionFamily[] = [
  'hadamardRows',
  'orthogonal',
  'alternatingSigns',
  'pairwise',
  'randomOrthogonal',
  'asymmetric',
  'custom',
];

/**
 * Generates a 2×N rectangular extraction matrix C (row-major: row 0 = c_L, row 1 = c_R).
 */
export function buildExtractionMatrix(
  spec: ExtractionMatrixSpec,
  injectionB?: RectangularMatrixData,
): RectangularMatrixData {
  const n = spec.dimension;

  if (spec.family === 'custom' && Array.isArray(spec.customValues) && spec.customValues.length === 2 * n) {
    // Exact preservation — ZERO silent mutation!
    return { rows: 2, cols: n, values: [...spec.customValues] };
  }

  if (spec.coupling === 'transpose' && injectionB && injectionB.rows === n && injectionB.cols === 2) {
    return transposeMatrix(injectionB);
  }

  const values = new Array<number>(2 * n).fill(0);

  if (spec.family === 'pairwise') {
    // Disjoint even/odd extraction with exact CCᵀ = I₂
    const scale = 1 / Math.sqrt(n / 2);
    for (let i = 0; i < n; i++) {
      values[i] = i % 2 === 0 ? scale : 0;
      values[n + i] = i % 2 === 1 ? scale : 0;
    }
    return { rows: 2, cols: n, values };
  }

  if (spec.family === 'hadamardRows') {
    const h = createNormalizedHadamardMatrix(n);
    // Use rows 2 and 3 (when N >= 4) so C is independent of Hadamard columns 0 & 1 of B!
    const r0 = n >= 4 ? 2 : 0;
    const r1 = n >= 4 ? 3 : 1;
    for (let i = 0; i < n; i++) {
      values[i] = h.values[r0 * n + i];
      values[n + i] = h.values[r1 * n + i];
    }
    return { rows: 2, cols: n, values };
  }

  if (spec.family === 'alternatingSigns') {
    const scale = 1 / Math.sqrt(n);
    if (n === 2) {
      values[0] = scale;
      values[1] = -scale;
      values[2] = scale;
      values[3] = scale;
      return { rows: 2, cols: 2, values };
    }
    for (let i = 0; i < n; i++) {
      values[i] = (i % 2 === 0 ? 1 : -1) * scale;
      values[n + i] = (Math.floor(i / 2) % 2 === 0 ? 1 : -1) * scale;
    }
    return { rows: 2, cols: n, values };
  }

  if (spec.family === 'asymmetric') {
    // Deliberately asymmetric stereo extraction (different spatial weighting for L and R),
    // still full-rank 2 and unit row norm for controlled balance
    const row0 = Array.from({ length: n }, (_, i) => (i < n / 2 ? 1.2 : 0.45) * (i % 2 === 0 ? 1 : -1));
    const row1 = Array.from({ length: n }, (_, i) => (i >= n / 2 ? 1.2 : 0.45) * (i % 3 === 0 ? -1 : 1));
    const n0 = Math.sqrt(row0.reduce((s, v) => s + v * v, 0));
    const n1 = Math.sqrt(row1.reduce((s, v) => s + v * v, 0));
    for (let i = 0; i < n; i++) {
      values[i] = row0[i] / Math.max(1e-12, n0);
      values[n + i] = row1[i] / Math.max(1e-12, n1);
    }
    return { rows: 2, cols: n, values };
  }

  if (spec.family === 'randomOrthogonal') {
    const rng = createSeededRng((spec.seed ?? 104729) + 31337);
    const r0 = Array.from({ length: n }, () => rng() * 2 - 1);
    const r1 = Array.from({ length: n }, () => rng() * 2 - 1);
    let n0 = Math.sqrt(r0.reduce((s, v) => s + v * v, 0));
    if (n0 < 1e-12) {
      r0[0] = 1;
      n0 = 1;
    }
    for (let i = 0; i < n; i++) r0[i] /= n0;
    let dot = 0;
    for (let i = 0; i < n; i++) dot += r0[i] * r1[i];
    for (let i = 0; i < n; i++) r1[i] -= dot * r0[i];
    let n1 = Math.sqrt(r1.reduce((s, v) => s + v * v, 0));
    if (n1 < 1e-12) {
      r1.fill(0);
      r1[1 % n] = 1;
      let d2 = 0;
      for (let i = 0; i < n; i++) d2 += r0[i] * r1[i];
      for (let i = 0; i < n; i++) r1[i] -= d2 * r0[i];
      n1 = Math.sqrt(r1.reduce((s, v) => s + v * v, 0));
    }
    for (let i = 0; i < n; i++) {
      values[i] = r0[i];
      values[n + i] = r1[i] / Math.max(1e-12, n1);
    }
    return { rows: 2, cols: n, values };
  }

  // Default: orthogonal — phase-shifted quadrature stereo extraction rows (independent of B's default angle)
  if (n === 2) {
    const c = Math.cos((3 * Math.PI) / 8);
    const s = Math.sin((3 * Math.PI) / 8);
    values[0] = c;
    values[1] = s;
    values[2] = -s;
    values[3] = c;
    return { rows: 2, cols: 2, values };
  }

  const r0 = new Array<number>(n);
  const r1 = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const angle = ((i + 0.25) / n) * 2 * Math.PI + Math.PI / 6;
    r0[i] = Math.cos(angle);
    r1[i] = Math.sin(angle);
  }
  const n0 = Math.sqrt(r0.reduce((s, v) => s + v * v, 0));
  for (let i = 0; i < n; i++) r0[i] /= n0;
  let dot = 0;
  for (let i = 0; i < n; i++) dot += r0[i] * r1[i];
  for (let i = 0; i < n; i++) r1[i] -= dot * r0[i];
  const n1 = Math.sqrt(r1.reduce((s, v) => s + v * v, 0));
  for (let i = 0; i < n; i++) {
    values[i] = r0[i];
    values[n + i] = r1[i] / n1;
  }
  return { rows: 2, cols: n, values };
}

/**
 * Analyzes 2×N extraction matrix C: row norms, inner product, ||CCᵀ - I₂||_F, numerical rank.
 */
export function analyzeExtractionMatrix(C: RectangularMatrixData): RectangularMatrixDiagnostics {
  const { rows, cols: n, values } = C;
  if (rows !== 2 || values.length !== 2 * n) {
    throw new Error(`analyzeExtractionMatrix expects 2×N matrix, got ${rows}×${n}`);
  }
  const warnings: string[] = [];
  let e0 = 0;
  let e1 = 0;
  let dot = 0;
  for (let i = 0; i < n; i++) {
    const l = values[i];
    const r = values[n + i];
    e0 += l * l;
    e1 += r * r;
    dot += l * r;
  }
  const norm0 = Math.sqrt(e0);
  const norm1 = Math.sqrt(e1);
  const frob = Math.sqrt(e0 + e1);
  const errSq = (e0 - 1) * (e0 - 1) + (e1 - 1) * (e1 - 1) + 2 * dot * dot;
  const orthonormalityErrorFrob = Math.sqrt(errSq);
  const numericalRank = computeNumericalRank(C);
  const isRankDeficient = numericalRank < 2;
  const isOrthonormal = orthonormalityErrorFrob <= 1e-4;

  if (isRankDeficient) {
    warnings.push(
      `Extraction matrix C is rank-deficient (rank=${numericalRank} < 2): L and R outputs are linearly dependent (mono collapse)!`,
    );
  }
  if (!isOrthonormal) {
    warnings.push(
      `Extraction rows are not orthonormal (||CCᵀ - I₂||_F = ${orthonormalityErrorFrob.toExponential(3)}, ||c_L||=${norm0.toFixed(4)}, ||c_R||=${norm1.toFixed(4)}, <c_L,c_R>=${dot.toFixed(4)}).`,
    );
  }

  return {
    rows: 2,
    cols: n,
    frobeniusNorm: Number(frob.toFixed(6)),
    orthonormalityErrorFrob: Number(orthonormalityErrorFrob.toExponential(4)),
    vectorNorms: [Number(norm0.toFixed(6)), Number(norm1.toFixed(6))],
    innerProduct: Number(dot.toFixed(6)),
    numericalRank,
    isRankDeficient,
    isOrthonormal,
    warnings,
  };
}

/**
 * Explicit user-triggered orthonormalization of rows of C (Modified Gram-Schmidt).
 * NEVER called automatically!
 */
export function orthonormalizeExtractionMatrix(C: RectangularMatrixData): RectangularMatrixData {
  const n = C.cols;
  const r0 = Array.from({ length: n }, (_, i) => C.values[i]);
  const r1 = Array.from({ length: n }, (_, i) => C.values[n + i]);

  let n0 = Math.sqrt(r0.reduce((s, v) => s + v * v, 0));
  if (n0 < 1e-12) {
    r0.fill(0);
    r0[0] = 1;
    n0 = 1;
  }
  for (let i = 0; i < n; i++) r0[i] /= n0;

  let dot = 0;
  for (let i = 0; i < n; i++) dot += r0[i] * r1[i];
  for (let i = 0; i < n; i++) r1[i] -= dot * r0[i];

  let n1 = Math.sqrt(r1.reduce((s, v) => s + v * v, 0));
  if (n1 < 1e-12) {
    for (let k = 0; k < n; k++) {
      r1.fill(0);
      r1[k] = 1;
      let d = 0;
      for (let i = 0; i < n; i++) d += r0[i] * r1[i];
      for (let i = 0; i < n; i++) r1[i] -= d * r0[i];
      n1 = Math.sqrt(r1.reduce((s, v) => s + v * v, 0));
      if (n1 > 1e-6) break;
    }
  }
  const values = new Array<number>(2 * n);
  for (let i = 0; i < n; i++) {
    values[i] = r0[i];
    values[n + i] = r1[i] / Math.max(1e-12, n1);
  }
  return { rows: 2, cols: n, values };
}

/**
 * Computes direct coupling matrix C * B ∈ R^(2×2) to characterize how B and C align
 * (independent of feedback loops, useful for inspecting B/C alignment).
 */
export function computeInjectionExtractionAlignment(
  B: RectangularMatrixData,
  C: RectangularMatrixData,
): {
  cbMatrix: [number, number, number, number];
  frobeniusNorm: number;
  isSymmetricTranspose: boolean;
} {
  const n = B.rows;
  let cb00 = 0;
  let cb01 = 0;
  let cb10 = 0;
  let cb11 = 0;
  let maxTransDiff = 0;
  for (let i = 0; i < n; i++) {
    const bL = B.values[i * 2];
    const bR = B.values[i * 2 + 1];
    const cL = C.values[i];
    const cR = C.values[n + i];
    cb00 += cL * bL;
    cb01 += cL * bR;
    cb10 += cR * bL;
    cb11 += cR * bR;
    maxTransDiff = Math.max(maxTransDiff, Math.abs(cL - bL), Math.abs(cR - bR));
  }
  const frob = Math.sqrt(cb00 * cb00 + cb01 * cb01 + cb10 * cb10 + cb11 * cb11);
  return {
    cbMatrix: [
      Number(cb00.toFixed(6)),
      Number(cb01.toFixed(6)),
      Number(cb10.toFixed(6)),
      Number(cb11.toFixed(6)),
    ],
    frobeniusNorm: Number(frob.toFixed(6)),
    isSymmetricTranspose: maxTransDiff <= 1e-5,
  };
}

/**
 * True Stereo Injection Matrix B ∈ R^(N×2) — Candles M3.2 (M3.2.19–M3.2.21)
 *
 * Maps independent stereo inputs x[n] = [x_L[n], x_R[n]]ᵀ directly into N mono delay lines:
 *   s_in[n] = B * x[n] = b_L * x_L[n] + b_R * x_R[n]
 *
 * Guarantees:
 *   - Preserves independent L/R stereo subspaces (detects rank-1 collapse explicitly!).
 *   - Never collapses stereo input to mono prematurely (`L + R`).
 *   - Never silently normalizes custom B coefficients!
 */

import {
  FdnDimension,
  InjectionFamily,
  InjectionMatrixSpec,
  RectangularMatrixData,
  RectangularMatrixDiagnostics,
} from '../matrix/types';
import {
  computeNumericalRank,
  createNormalizedHadamardMatrix,
  createSeededRng,
} from '../matrix/feedbackMatrices';

export const INJECTION_FAMILY_INDEX: InjectionFamily[] = [
  'dualColumnOrthogonal',
  'hadamardColumns',
  'signedDistribution',
  'pairwise',
  'randomOrthogonal',
  'custom',
];

/**
 * Generates an N×2 rectangular injection matrix B (row-major: row i has [b_L[i], b_R[i]]).
 */
export function buildInjectionMatrix(spec: InjectionMatrixSpec): RectangularMatrixData {
  const n = spec.dimension;

  if (spec.family === 'custom' && Array.isArray(spec.customValues) && spec.customValues.length === n * 2) {
    // Exact preservation — ZERO silent mutation!
    return { rows: n, cols: 2, values: [...spec.customValues] };
  }

  const values = new Array<number>(n * 2).fill(0);

  if (spec.family === 'pairwise') {
    // Even lines receive L, odd lines receive R (disjoint orthonormal columns, exact BᵀB = I₂)
    const scale = 1 / Math.sqrt(n / 2);
    for (let i = 0; i < n; i++) {
      values[i * 2] = i % 2 === 0 ? scale : 0;
      values[i * 2 + 1] = i % 2 === 1 ? scale : 0;
    }
    return { rows: n, cols: 2, values };
  }

  if (spec.family === 'hadamardColumns') {
    // Columns 0 and 1 of normalized Sylvester Hadamard H_N: exact BᵀB = I₂ and full-line excitation!
    const h = createNormalizedHadamardMatrix(n);
    for (let i = 0; i < n; i++) {
      values[i * 2] = h.values[i * n + 0];
      values[i * 2 + 1] = h.values[i * n + 1];
    }
    return { rows: n, cols: 2, values };
  }

  if (spec.family === 'signedDistribution') {
    // Balanced signed distribution across all N lines with exact BᵀB = I₂
    const scale = 1 / Math.sqrt(n);
    for (let i = 0; i < n; i++) {
      const sL = i < n / 2 ? 1 : -1;
      const sR = i % 2 === 0 ? 1 : -1;
      // For N=2: sL=[+1,-1], sR=[+1,-1] would be collinear! Fix N=2 explicitly.
      if (n === 2) {
        values[i * 2] = i === 0 ? scale : scale;
        values[i * 2 + 1] = i === 0 ? scale : -scale;
      } else {
        values[i * 2] = sL * scale;
        values[i * 2 + 1] = sR * scale;
      }
    }
    return { rows: n, cols: 2, values };
  }

  if (spec.family === 'randomOrthogonal') {
    const rng = createSeededRng(spec.seed ?? 7919);
    const col0 = Array.from({ length: n }, () => rng() * 2 - 1);
    const col1 = Array.from({ length: n }, () => rng() * 2 - 1);
    let n0 = Math.sqrt(col0.reduce((s, v) => s + v * v, 0));
    if (n0 < 1e-12) {
      col0[0] = 1;
      n0 = 1;
    }
    for (let i = 0; i < n; i++) col0[i] /= n0;
    let dot = 0;
    for (let i = 0; i < n; i++) dot += col0[i] * col1[i];
    for (let i = 0; i < n; i++) col1[i] -= dot * col0[i];
    let n1 = Math.sqrt(col1.reduce((s, v) => s + v * v, 0));
    if (n1 < 1e-12) {
      col1.fill(0);
      col1[1 % n] = 1;
      let d2 = 0;
      for (let i = 0; i < n; i++) d2 += col0[i] * col1[i];
      for (let i = 0; i < n; i++) col1[i] -= d2 * col0[i];
      n1 = Math.sqrt(col1.reduce((s, v) => s + v * v, 0));
    }
    for (let i = 0; i < n; i++) {
      values[i * 2] = col0[i];
      values[i * 2 + 1] = col1[i] / Math.max(1e-12, n1);
    }
    return { rows: n, cols: 2, values };
  }

  // Default: dualColumnOrthogonal — smooth cosine/sine stereo basis with exact BᵀB = I₂
  // All N lines are excited by both L and R with distinct spatial angles.
  if (n === 2) {
    const c = Math.cos(Math.PI / 8);
    const s = Math.sin(Math.PI / 8);
    values[0] = c;
    values[1] = -s;
    values[2] = s;
    values[3] = c;
    return { rows: 2, cols: 2, values };
  }

  const col0 = new Array<number>(n);
  const col1 = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const angle = ((i + 0.5) / n) * Math.PI;
    col0[i] = Math.cos(angle);
    col1[i] = Math.sin(angle);
  }
  // Exact Gram-Schmidt to guarantee ||BᵀB - I₂||_F < 1e-15
  const n0 = Math.sqrt(col0.reduce((s, v) => s + v * v, 0));
  for (let i = 0; i < n; i++) col0[i] /= n0;
  let dot = 0;
  for (let i = 0; i < n; i++) dot += col0[i] * col1[i];
  for (let i = 0; i < n; i++) col1[i] -= dot * col0[i];
  const n1 = Math.sqrt(col1.reduce((s, v) => s + v * v, 0));
  for (let i = 0; i < n; i++) {
    values[i * 2] = col0[i];
    values[i * 2 + 1] = col1[i] / n1;
  }
  return { rows: n, cols: 2, values };
}

/**
 * Analyzes N×2 injection matrix B: column norms, inner product, ||BᵀB - I₂||_F, numerical rank.
 */
export function analyzeInjectionMatrix(B: RectangularMatrixData): RectangularMatrixDiagnostics {
  const { rows: n, cols, values } = B;
  if (cols !== 2 || values.length !== n * 2) {
    throw new Error(`analyzeInjectionMatrix expects N×2 matrix, got ${n}×${cols}`);
  }
  const warnings: string[] = [];
  let e0 = 0;
  let e1 = 0;
  let dot = 0;
  for (let i = 0; i < n; i++) {
    const l = values[i * 2];
    const r = values[i * 2 + 1];
    e0 += l * l;
    e1 += r * r;
    dot += l * r;
  }
  const norm0 = Math.sqrt(e0);
  const norm1 = Math.sqrt(e1);
  const frob = Math.sqrt(e0 + e1);
  // BᵀB = [[e0, dot], [dot, e1]]
  const errSq = (e0 - 1) * (e0 - 1) + (e1 - 1) * (e1 - 1) + 2 * dot * dot;
  const orthonormalityErrorFrob = Math.sqrt(errSq);
  const numericalRank = computeNumericalRank(B);
  const isRankDeficient = numericalRank < 2;
  const isOrthonormal = orthonormalityErrorFrob <= 1e-4;

  if (isRankDeficient) {
    warnings.push(
      `Injection matrix B is rank-deficient (rank=${numericalRank} < 2): L and R inputs collapse into a 1D mono subspace!`,
    );
  }
  if (!isOrthonormal) {
    warnings.push(
      `Injection columns are not orthonormal (||BᵀB - I₂||_F = ${orthonormalityErrorFrob.toExponential(3)}, ||b_L||=${norm0.toFixed(4)}, ||b_R||=${norm1.toFixed(4)}, <b_L,b_R>=${dot.toFixed(4)}).`,
    );
  }

  return {
    rows: n,
    cols: 2,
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
 * Explicit user-triggered orthonormalization of columns of B (Modified Gram-Schmidt).
 * NEVER called automatically!
 */
export function orthonormalizeInjectionMatrix(B: RectangularMatrixData): RectangularMatrixData {
  const n = B.rows;
  const c0 = Array.from({ length: n }, (_, i) => B.values[i * 2]);
  const c1 = Array.from({ length: n }, (_, i) => B.values[i * 2 + 1]);

  let n0 = Math.sqrt(c0.reduce((s, v) => s + v * v, 0));
  if (n0 < 1e-12) {
    c0.fill(0);
    c0[0] = 1;
    n0 = 1;
  }
  for (let i = 0; i < n; i++) c0[i] /= n0;

  let dot = 0;
  for (let i = 0; i < n; i++) dot += c0[i] * c1[i];
  for (let i = 0; i < n; i++) c1[i] -= dot * c0[i];

  let n1 = Math.sqrt(c1.reduce((s, v) => s + v * v, 0));
  if (n1 < 1e-12) {
    // Pick orthogonal canonical vector
    for (let k = 0; k < n; k++) {
      c1.fill(0);
      c1[k] = 1;
      let d = 0;
      for (let i = 0; i < n; i++) d += c0[i] * c1[i];
      for (let i = 0; i < n; i++) c1[i] -= d * c0[i];
      n1 = Math.sqrt(c1.reduce((s, v) => s + v * v, 0));
      if (n1 > 1e-6) break;
    }
  }
  const values = new Array<number>(n * 2);
  for (let i = 0; i < n; i++) {
    values[i * 2] = c0[i];
    values[i * 2 + 1] = c1[i] / Math.max(1e-12, n1);
  }
  return { rows: n, cols: 2, values };
}

export function transposeMatrix(mat: RectangularMatrixData): RectangularMatrixData {
  const { rows, cols, values } = mat;
  const out = new Array<number>(rows * cols);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      out[c * rows + r] = values[r * cols + c];
    }
  }
  return { rows: cols, cols: rows, values };
}

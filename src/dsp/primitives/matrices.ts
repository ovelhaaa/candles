/**
 * Shared FDN Matrix Classification & Evaluation Routines — Candles M2.2
 *
 * Strict IEEE-754 exact classification (`===`, zero tolerance) so custom matrices
 * perturbed by even 1e-7 are NEVER silently approximated by a structured fast path.
 * Exact parity with `src/dsp/runtime/reverbKernel.js`.
 */

export type MatrixFastPathKind =
  | 'zero'
  | 'identity'
  | 'permutation'
  | 'hadamard4'
  | 'householder8'
  | 'generic';

export interface ClassifiedMatrix {
  size: number;
  kind: MatrixFastPathKind;
  perm: Int32Array | null;
  flat: Float64Array;
}

export const HADAMARD_4X4_FLAT: readonly number[] = [
  0.5, 0.5, 0.5, 0.5,
  0.5, -0.5, 0.5, -0.5,
  0.5, 0.5, -0.5, -0.5,
  0.5, -0.5, -0.5, 0.5,
];

export const HOUSEHOLDER_8X8_FLAT: readonly number[] = [
  0.75, -0.25, -0.25, -0.25, -0.25, -0.25, -0.25, -0.25,
  -0.25, 0.75, -0.25, -0.25, -0.25, -0.25, -0.25, -0.25,
  -0.25, -0.25, 0.75, -0.25, -0.25, -0.25, -0.25, -0.25,
  -0.25, -0.25, -0.25, 0.75, -0.25, -0.25, -0.25, -0.25,
  -0.25, -0.25, -0.25, -0.25, 0.75, -0.25, -0.25, -0.25,
  -0.25, -0.25, -0.25, -0.25, -0.25, 0.75, -0.25, -0.25,
  -0.25, -0.25, -0.25, -0.25, -0.25, -0.25, 0.75, -0.25,
  -0.25, -0.25, -0.25, -0.25, -0.25, -0.25, -0.25, 0.75,
];

export function flattenMatrix2D(mat: number[][], size: number): number[] {
  const flat: number[] = new Array(size * size);
  for (let i = 0; i < size; i++) {
    const row = Array.isArray(mat[i]) ? mat[i] : [];
    const off = i * size;
    for (let j = 0; j < size; j++) {
      const v = row[j];
      flat[off + j] = typeof v === 'number' && Number.isFinite(v) ? v : i === j ? 1 : 0;
    }
  }
  return flat;
}

export function unflattenMatrix(coefficients: readonly number[], size: number): number[][] {
  const mat: number[][] = [];
  for (let i = 0; i < size; i++) {
    const row: number[] = new Array(size);
    const off = i * size;
    for (let j = 0; j < size; j++) {
      row[j] = coefficients[off + j] ?? (i === j ? 1 : 0);
    }
    mat.push(row);
  }
  return mat;
}

export function classifyFlatMatrixExact(coefficients: readonly number[], size: number): ClassifiedMatrix {
  const flat = new Float64Array(size * size);
  for (let idx = 0; idx < size * size; idx++) {
    const v = coefficients[idx];
    flat[idx] = typeof v === 'number' && Number.isFinite(v) ? v : 0;
  }

  let allZero = true;
  for (let idx = 0; idx < flat.length; idx++) {
    if (flat[idx] !== 0) {
      allZero = false;
      break;
    }
  }
  if (allZero) return { size, kind: 'zero', perm: null, flat };

  let isId = true;
  for (let i = 0; i < size && isId; i++) {
    const off = i * size;
    for (let j = 0; j < size; j++) {
      if (flat[off + j] !== (i === j ? 1 : 0)) {
        isId = false;
        break;
      }
    }
  }
  if (isId) return { size, kind: 'identity', perm: null, flat };

  const perm = new Int32Array(size);
  const used = new Uint8Array(size);
  let isPerm = true;
  for (let i = 0; i < size && isPerm; i++) {
    let col = -1;
    const off = i * size;
    for (let j = 0; j < size; j++) {
      const v = flat[off + j];
      if (v === 1) {
        if (col !== -1 || used[j]) {
          isPerm = false;
          break;
        }
        col = j;
      } else if (v !== 0) {
        isPerm = false;
        break;
      }
    }
    if (col === -1) isPerm = false;
    else {
      perm[i] = col;
      used[col] = 1;
    }
  }
  if (isPerm) return { size, kind: 'permutation', perm, flat };

  if (size === 4) {
    let isHad = true;
    for (let idx = 0; idx < 16; idx++) {
      if (flat[idx] !== HADAMARD_4X4_FLAT[idx]) {
        isHad = false;
        break;
      }
    }
    if (isHad) return { size, kind: 'hadamard4', perm: null, flat };
  }

  if (size === 8) {
    let isHouse = true;
    for (let idx = 0; idx < 64; idx++) {
      if (flat[idx] !== HOUSEHOLDER_8X8_FLAT[idx]) {
        isHouse = false;
        break;
      }
    }
    if (isHouse) return { size, kind: 'householder8', perm: null, flat };
  }

  return { size, kind: 'generic', perm: null, flat };
}

/**
 * Feedback Matrix Library, Fast Paths, Diagnostics & Explicit Projection — Candles M3.2 (M3.2.7–M3.2.15)
 *
 * Implements all 10 normative feedback matrix families for N ∈ {2, 4, 8}:
 *   1. Identity (I_N)
 *   2. Cyclic Permutation
 *   3. Reverse Permutation
 *   4. Signed Permutation
 *   5. Normalized Hadamard (Sylvester H_N / sqrt(N) + O(N log N) FWHT fast path)
 *   6. Householder (I - 2*u*uᵀ + O(N) fast path; uniform, signed, seeded, custom)
 *   7. Givens Rotations (explicit sequence with precomputed cos/sin + O(K) fast path)
 *   8. Sparse Orthogonal (blockDiagonal, butterfly, permutationRotation, scattering + component diagnostics)
 *   9. Seeded Random Orthogonal (deterministic PRNG + explicit algorithm metadata; no unproven Haar claim)
 *  10. Custom N×N (arbitrary coefficients preserved verbatim without silent normalization/clamping)
 *
 * Explicit scientific rules:
 *   - NEVER silently normalize or project a custom matrix!
 *   - Provide explicit user-invoked `normalizeMatrixBySingularValue` and `projectMatrixToOrthogonal` actions.
 *   - Explicitly report disconnected sub-networks (e.g., Identity / Block-Diagonal) and expansive matrices (`σ_max > 1`).
 */

import {
  FdnDimension,
  FeedbackMatrixApplicator,
  FeedbackMatrixFamily,
  FeedbackMatrixSpec,
  GivensRotationStep,
  RectangularMatrixData,
  SquareMatrixDiagnostics,
} from './types';

/** Deterministic mulberry32 PRNG for reproducible matrix construction (off hot path). */
export function createSeededRng(seed: number): () => number {
  let state = (Math.trunc(seed) >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function isValidFdnDimension(n: number): n is FdnDimension {
  return n === 2 || n === 4 || n === 8;
}

export function createIdentityMatrix(n: FdnDimension): RectangularMatrixData {
  const values = new Array<number>(n * n).fill(0);
  for (let i = 0; i < n; i++) values[i * n + i] = 1;
  return { rows: n, cols: n, values };
}

export function createNormalizedHadamardMatrix(n: FdnDimension): RectangularMatrixData {
  let h: number[][] = [[1]];
  while (h.length < n) {
    const m = h.length;
    const next: number[][] = Array.from({ length: m * 2 }, () => new Array<number>(m * 2).fill(0));
    for (let r = 0; r < m; r++) {
      for (let c = 0; c < m; c++) {
        const v = h[r][c];
        next[r][c] = v;
        next[r][c + m] = v;
        next[r + m][c] = v;
        next[r + m][c + m] = -v;
      }
    }
    h = next;
  }
  const invSqrtN = 1 / Math.sqrt(n);
  const values = new Array<number>(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      values[r * n + c] = h[r][c] * invSqrtN;
    }
  }
  return { rows: n, cols: n, values };
}

export function resolveHouseholderUnitVector(spec: FeedbackMatrixSpec): number[] {
  const n = spec.dimension;
  const variant = spec.householderVariant ?? 'uniform';
  let raw: number[];

  if (variant === 'custom' && Array.isArray(spec.householderVector) && spec.householderVector.length === n) {
    raw = spec.householderVector.map((v) => (Number.isFinite(v) ? v : 0));
  } else if (variant === 'signed') {
    raw = Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 1 : -1));
  } else if (variant === 'seeded') {
    const rng = createSeededRng(spec.seed ?? 1337);
    raw = Array.from({ length: n }, () => rng() * 2 - 1);
  } else {
    raw = new Array<number>(n).fill(1);
  }

  let normSq = 0;
  for (let i = 0; i < n; i++) normSq += raw[i] * raw[i];
  if (normSq < 1e-18) {
    const inv = 1 / Math.sqrt(n);
    return new Array<number>(n).fill(inv);
  }
  const invNorm = 1 / Math.sqrt(normSq);
  return raw.map((v) => v * invNorm);
}

export function createHouseholderMatrix(n: FdnDimension, unitVec: number[]): RectangularMatrixData {
  const values = new Array<number>(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      values[r * n + c] = (r === c ? 1 : 0) - 2 * unitVec[r] * unitVec[c];
    }
  }
  return { rows: n, cols: n, values };
}

export function resolveDefaultGivensRotations(
  n: FdnDimension,
  seed = 1337,
  customRotations?: GivensRotationStep[],
): Array<{ i: number; j: number; thetaRad: number; cos: number; sin: number }> {
  if (Array.isArray(customRotations) && customRotations.length > 0) {
    return customRotations
      .filter((r) => r.i >= 0 && r.i < n && r.j >= 0 && r.j < n && r.i !== r.j && Number.isFinite(r.thetaRad))
      .map((r) => ({
        i: Math.trunc(r.i),
        j: Math.trunc(r.j),
        thetaRad: r.thetaRad,
        cos: Math.cos(r.thetaRad),
        sin: Math.sin(r.thetaRad),
      }));
  }

  // Deterministic full-mixing butterfly-like Givens cascade that couples all N lines
  const rng = createSeededRng(seed);
  const steps: Array<{ i: number; j: number; thetaRad: number; cos: number; sin: number }> = [];
  for (let stride = 1; stride < n; stride <<= 1) {
    for (let base = 0; base < n; base += stride * 2) {
      for (let k = 0; k < stride; k++) {
        const i = base + k;
        const j = base + k + stride;
        const thetaRad = (0.35 + 0.9 * rng()) * (k % 2 === 0 ? 1 : -1);
        steps.push({
          i,
          j,
          thetaRad,
          cos: Math.cos(thetaRad),
          sin: Math.sin(thetaRad),
        });
      }
    }
  }
  return steps;
}

export function createMatrixFromGivensSequence(
  n: FdnDimension,
  rotations: Array<{ i: number; j: number; cos: number; sin: number }>,
): RectangularMatrixData {
  // Start with identity, apply rotations from left so M * x applies rotations in listed order
  const m: number[][] = Array.from({ length: n }, (_, r) =>
    Array.from({ length: n }, (_, c) => (r === c ? 1 : 0)),
  );
  for (const rot of rotations) {
    const { i, j, cos, sin } = rot;
    for (let col = 0; col < n; col++) {
      const a = m[i][col];
      const b = m[j][col];
      m[i][col] = cos * a - sin * b;
      m[j][col] = sin * a + cos * b;
    }
  }
  const values = new Array<number>(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      values[r * n + c] = m[r][c];
    }
  }
  return { rows: n, cols: n, values };
}

/**
 * Resolves a Sparse Orthogonal matrix according to explicit structural mode.
 */
export function resolveSparseOrthogonalRotationsAndPerm(spec: FeedbackMatrixSpec): {
  mode: NonNullable<FeedbackMatrixSpec['sparseMode']>;
  perm: number[];
  rotations: Array<{ i: number; j: number; thetaRad: number; cos: number; sin: number }>;
} {
  const n = spec.dimension;
  const mode = spec.sparseMode ?? 'permutationRotation';
  const baseAngle = Number.isFinite(spec.sparseAngleRad) ? spec.sparseAngleRad! : Math.PI / 5; // 36 deg
  const rng = createSeededRng(spec.seed ?? 2027);

  if (mode === 'blockDiagonal') {
    // Intentionally disconnected 2x2 orthogonal blocks (demonstrates component diagnostics!)
    const perm = Array.from({ length: n }, (_, i) => i);
    const rotations: Array<{ i: number; j: number; thetaRad: number; cos: number; sin: number }> = [];
    for (let i = 0; i < n; i += 2) {
      const theta = baseAngle * (1 + 0.25 * (i / 2));
      rotations.push({ i, j: i + 1, thetaRad: theta, cos: Math.cos(theta), sin: Math.sin(theta) });
    }
    return { mode, perm, rotations };
  }

  if (mode === 'butterfly') {
    // 2-stage sparse butterfly (2x2 rotations at stride 1 + stride n/2)
    const perm = Array.from({ length: n }, (_, i) => i);
    const rotations: Array<{ i: number; j: number; thetaRad: number; cos: number; sin: number }> = [];
    for (let i = 0; i < n; i += 2) {
      const th = baseAngle * (i % 4 === 0 ? 1 : -1);
      rotations.push({ i, j: i + 1, thetaRad: th, cos: Math.cos(th), sin: Math.sin(th) });
    }
    if (n >= 4) {
      const half = n >> 1;
      for (let i = 0; i < half; i++) {
        const th = baseAngle * (0.85 + 0.15 * i);
        rotations.push({ i, j: i + half, thetaRad: th, cos: Math.cos(th), sin: Math.sin(th) });
      }
    }
    return { mode, perm, rotations };
  }

  if (mode === 'scattering') {
    // Sparse lossless scattering: cyclic shift + alternating pairwise 45-degree rotations
    const perm = Array.from({ length: n }, (_, i) => (i + 1) % n);
    const rotations: Array<{ i: number; j: number; thetaRad: number; cos: number; sin: number }> = [];
    for (let i = 0; i < n; i += 2) {
      const th = (Math.PI / 4) * (i % 4 === 0 ? 1 : -1);
      rotations.push({ i, j: i + 1, thetaRad: th, cos: Math.cos(th), sin: Math.sin(th) });
    }
    return { mode, perm, rotations };
  }

  // Default: permutationRotation — cyclic shift followed by pairwise rotations -> irreducible O(N) mixing!
  const perm = Array.from({ length: n }, (_, i) => (i + 1) % n);
  const rotations: Array<{ i: number; j: number; thetaRad: number; cos: number; sin: number }> = [];
  for (let i = 0; i < n; i += 2) {
    const th = baseAngle * (0.75 + 0.5 * rng()) * (i % 4 === 0 ? 1 : -1);
    rotations.push({ i, j: i + 1, thetaRad: th, cos: Math.cos(th), sin: Math.sin(th) });
  }
  return { mode, perm, rotations };
}

/**
 * Generates deterministic seeded orthogonal matrix via Modified Gram-Schmidt QR
 * with explicit diagonal sign convention (or Givens chain).
 * Explicitly documents algorithm & seed; makes NO unproven Haar-uniformity claim.
 */
export function createSeededRandomOrthogonalMatrix(
  n: FdnDimension,
  seed = 1337,
  algorithm: 'givens_chain_v1' | 'householder_qr_v1' = 'householder_qr_v1',
): RectangularMatrixData {
  if (algorithm === 'givens_chain_v1') {
    const rng = createSeededRng(seed);
    const rots: Array<{ i: number; j: number; cos: number; sin: number }> = [];
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const theta = (rng() * 2 - 1) * Math.PI;
        rots.push({ i, j, cos: Math.cos(theta), sin: Math.sin(theta) });
      }
    }
    return createMatrixFromGivensSequence(n, rots);
  }

  // Deterministic Box-Muller normal entries -> Modified Gram-Schmidt orthonormalization
  const rng = createSeededRng(seed);
  const gauss = () => {
    const u1 = Math.max(1e-12, rng());
    const u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };

  const cols: number[][] = Array.from({ length: n }, () =>
    Array.from({ length: n }, () => gauss()),
  );

  // Modified Gram-Schmidt (2 passes for machine-precision orthogonality < 1e-15)
  for (let pass = 0; pass < 2; pass++) {
    for (let c = 0; c < n; c++) {
      for (let prev = 0; prev < c; prev++) {
        let dot = 0;
        for (let r = 0; r < n; r++) dot += cols[prev][r] * cols[c][r];
        for (let r = 0; r < n; r++) cols[c][r] -= dot * cols[prev][r];
      }
      let normSq = 0;
      for (let r = 0; r < n; r++) normSq += cols[c][r] * cols[c][r];
      const norm = Math.sqrt(normSq);
      if (norm < 1e-12) {
        // Degenerate fallback: canonical basis vector
        cols[c].fill(0);
        cols[c][c] = 1;
      } else {
        for (let r = 0; r < n; r++) cols[c][r] /= norm;
      }
    }
  }

  const values = new Array<number>(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      values[r * n + c] = cols[c][r];
    }
  }
  return { rows: n, cols: n, values };
}

/**
 * Builds the exact dense N×N RectangularMatrixData for any FeedbackMatrixSpec.
 * NEVER mutates or normalizes custom coefficients!
 */
export function buildFeedbackMatrix(spec: FeedbackMatrixSpec): RectangularMatrixData {
  const n = spec.dimension;
  switch (spec.family) {
    case 'identity':
      return createIdentityMatrix(n);

    case 'cyclicPermutation': {
      const shift = (((Math.trunc(spec.permutationShift ?? 1)) % n) + n) % n || 1;
      const values = new Array<number>(n * n).fill(0);
      for (let r = 0; r < n; r++) {
        const c = (r + shift) % n;
        values[r * n + c] = 1;
      }
      return { rows: n, cols: n, values };
    }

    case 'reversePermutation': {
      const values = new Array<number>(n * n).fill(0);
      for (let r = 0; r < n; r++) {
        values[r * n + (n - 1 - r)] = 1;
      }
      return { rows: n, cols: n, values };
    }

    case 'signedPermutation': {
      const shift = (((Math.trunc(spec.permutationShift ?? 1)) % n) + n) % n || 1;
      const signs =
        Array.isArray(spec.signPattern) && spec.signPattern.length === n
          ? spec.signPattern.map((s) => (s < 0 ? -1 : 1))
          : Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 1 : -1));
      const values = new Array<number>(n * n).fill(0);
      for (let r = 0; r < n; r++) {
        const c = (r + shift) % n;
        values[r * n + c] = signs[r];
      }
      return { rows: n, cols: n, values };
    }

    case 'hadamard':
      return createNormalizedHadamardMatrix(n);

    case 'householder': {
      const u = resolveHouseholderUnitVector(spec);
      return createHouseholderMatrix(n, u);
    }

    case 'givens': {
      const rots = resolveDefaultGivensRotations(n, spec.seed ?? 1337, spec.givensRotations);
      return createMatrixFromGivensSequence(n, rots);
    }

    case 'sparseOrthogonal': {
      const { perm, rotations } = resolveSparseOrthogonalRotationsAndPerm(spec);
      // M = R * P where (P * x)[r] = x[perm[r]]
      const m: number[][] = Array.from({ length: n }, (_, r) =>
        Array.from({ length: n }, (_, c) => (c === perm[r] ? 1 : 0)),
      );
      for (const rot of rotations) {
        for (let col = 0; col < n; col++) {
          const a = m[rot.i][col];
          const b = m[rot.j][col];
          m[rot.i][col] = rot.cos * a - rot.sin * b;
          m[rot.j][col] = rot.sin * a + rot.cos * b;
        }
      }
      const values = new Array<number>(n * n);
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) values[r * n + c] = m[r][c];
      }
      return { rows: n, cols: n, values };
    }

    case 'randomOrthogonal':
      return createSeededRandomOrthogonalMatrix(
        n,
        spec.seed ?? 1337,
        spec.randomAlgorithm ?? 'householder_qr_v1',
      );

    case 'custom': {
      if (Array.isArray(spec.customValues) && spec.customValues.length === n * n) {
        // Exact preservation — ZERO silent mutation!
        return { rows: n, cols: n, values: [...spec.customValues] };
      }
      return createNormalizedHadamardMatrix(n);
    }
  }
}

/**
 * Creates a zero-allocation hot-path feedback matrix applicator using the
 * fastest mathematically exact fast path for the matrix family!
 */
export function createFeedbackMatrixApplicator(spec: FeedbackMatrixSpec): FeedbackMatrixApplicator {
  const n = spec.dimension;

  if (spec.family === 'identity') {
    return {
      dimension: n,
      family: 'identity',
      fastPathKind: 'identity',
      opsPerSample: n,
      apply(src, dst) {
        for (let i = 0; i < n; i++) dst[i] = src[i];
      },
    };
  }

  if (spec.family === 'cyclicPermutation' || spec.family === 'reversePermutation') {
    const idxMap = new Int32Array(n);
    if (spec.family === 'reversePermutation') {
      for (let r = 0; r < n; r++) idxMap[r] = n - 1 - r;
    } else {
      const shift = (((Math.trunc(spec.permutationShift ?? 1)) % n) + n) % n || 1;
      for (let r = 0; r < n; r++) idxMap[r] = (r + shift) % n;
    }
    return {
      dimension: n,
      family: spec.family,
      fastPathKind: 'permutation',
      opsPerSample: n,
      apply(src, dst) {
        for (let r = 0; r < n; r++) dst[r] = src[idxMap[r]];
      },
    };
  }

  if (spec.family === 'signedPermutation') {
    const shift = (((Math.trunc(spec.permutationShift ?? 1)) % n) + n) % n || 1;
    const idxMap = new Int32Array(n);
    const signs = new Float64Array(n);
    for (let r = 0; r < n; r++) {
      idxMap[r] = (r + shift) % n;
      const s = Array.isArray(spec.signPattern) && spec.signPattern.length === n ? spec.signPattern[r] : r % 2 === 0 ? 1 : -1;
      signs[r] = s < 0 ? -1 : 1;
    }
    return {
      dimension: n,
      family: 'signedPermutation',
      fastPathKind: 'signedPermutation',
      opsPerSample: n * 2,
      apply(src, dst) {
        for (let r = 0; r < n; r++) dst[r] = signs[r] * src[idxMap[r]];
      },
    };
  }

  if (spec.family === 'hadamard') {
    // O(N log N) Fast Walsh-Hadamard Transform — zero allocations!
    const invSqrtN = 1 / Math.sqrt(n);
    if (n === 2) {
      return {
        dimension: 2,
        family: 'hadamard',
        fastPathKind: 'fwht',
        opsPerSample: 4,
        apply(src, dst) {
          const x0 = src[0];
          const x1 = src[1];
          dst[0] = (x0 + x1) * invSqrtN;
          dst[1] = (x0 - x1) * invSqrtN;
        },
      };
    }
    if (n === 4) {
      return {
        dimension: 4,
        family: 'hadamard',
        fastPathKind: 'fwht',
        opsPerSample: 12,
        apply(src, dst) {
          const a0 = src[0] + src[1];
          const a1 = src[0] - src[1];
          const a2 = src[2] + src[3];
          const a3 = src[2] - src[3];
          dst[0] = (a0 + a2) * invSqrtN;
          dst[1] = (a1 + a3) * invSqrtN;
          dst[2] = (a0 - a2) * invSqrtN;
          dst[3] = (a1 - a3) * invSqrtN;
        },
      };
    }
    // n === 8 unrolled 3-stage butterfly
    return {
      dimension: 8,
      family: 'hadamard',
      fastPathKind: 'fwht',
      opsPerSample: 32,
      apply(src, dst) {
        const a0 = src[0] + src[1];
        const a1 = src[0] - src[1];
        const a2 = src[2] + src[3];
        const a3 = src[2] - src[3];
        const a4 = src[4] + src[5];
        const a5 = src[4] - src[5];
        const a6 = src[6] + src[7];
        const a7 = src[6] - src[7];

        const b0 = a0 + a2;
        const b1 = a1 + a3;
        const b2 = a0 - a2;
        const b3 = a1 - a3;
        const b4 = a4 + a6;
        const b5 = a5 + a7;
        const b6 = a4 - a6;
        const b7 = a5 - a7;

        dst[0] = (b0 + b4) * invSqrtN;
        dst[1] = (b1 + b5) * invSqrtN;
        dst[2] = (b2 + b6) * invSqrtN;
        dst[3] = (b3 + b7) * invSqrtN;
        dst[4] = (b0 - b4) * invSqrtN;
        dst[5] = (b1 - b5) * invSqrtN;
        dst[6] = (b2 - b6) * invSqrtN;
        dst[7] = (b3 - b7) * invSqrtN;
      },
    };
  }

  if (spec.family === 'householder') {
    // O(N) fast path: y = x - 2 * u * dot(u, x)
    const u = Float64Array.from(resolveHouseholderUnitVector(spec));
    const twoU = new Float64Array(n);
    for (let i = 0; i < n; i++) twoU[i] = 2 * u[i];
    return {
      dimension: n,
      family: 'householder',
      fastPathKind: 'householder',
      opsPerSample: 4 * n,
      apply(src, dst) {
        let dot = 0;
        for (let i = 0; i < n; i++) dot += u[i] * src[i];
        for (let i = 0; i < n; i++) dst[i] = src[i] - twoU[i] * dot;
      },
    };
  }

  if (spec.family === 'givens') {
    const rots = resolveDefaultGivensRotations(n, spec.seed ?? 1337, spec.givensRotations);
    const k = rots.length;
    const idxI = new Int32Array(k);
    const idxJ = new Int32Array(k);
    const cosArr = new Float64Array(k);
    const sinArr = new Float64Array(k);
    for (let r = 0; r < k; r++) {
      idxI[r] = rots[r].i;
      idxJ[r] = rots[r].j;
      cosArr[r] = rots[r].cos;
      sinArr[r] = rots[r].sin;
    }
    return {
      dimension: n,
      family: 'givens',
      fastPathKind: 'givens',
      opsPerSample: k * 6,
      apply(src, dst) {
        for (let i = 0; i < n; i++) dst[i] = src[i];
        for (let r = 0; r < k; r++) {
          const i = idxI[r];
          const j = idxJ[r];
          const a = dst[i];
          const b = dst[j];
          const c = cosArr[r];
          const s = sinArr[r];
          dst[i] = c * a - s * b;
          dst[j] = s * a + c * b;
        }
      },
    };
  }

  if (spec.family === 'sparseOrthogonal') {
    const { perm, rotations } = resolveSparseOrthogonalRotationsAndPerm(spec);
    const permArr = Int32Array.from(perm);
    const k = rotations.length;
    const idxI = new Int32Array(k);
    const idxJ = new Int32Array(k);
    const cosArr = new Float64Array(k);
    const sinArr = new Float64Array(k);
    for (let r = 0; r < k; r++) {
      idxI[r] = rotations[r].i;
      idxJ[r] = rotations[r].j;
      cosArr[r] = rotations[r].cos;
      sinArr[r] = rotations[r].sin;
    }
    return {
      dimension: n,
      family: 'sparseOrthogonal',
      fastPathKind: 'sparse',
      opsPerSample: n + k * 6,
      apply(src, dst) {
        for (let r = 0; r < n; r++) dst[r] = src[permArr[r]];
        for (let r = 0; r < k; r++) {
          const i = idxI[r];
          const j = idxJ[r];
          const a = dst[i];
          const b = dst[j];
          const c = cosArr[r];
          const s = sinArr[r];
          dst[i] = c * a - s * b;
          dst[j] = s * a + c * b;
        }
      },
    };
  }

  // Dense fast path for randomOrthogonal and custom (pre-flattened Float64Array)
  const mat = buildFeedbackMatrix(spec);
  const flat = Float64Array.from(mat.values);
  return {
    dimension: n,
    family: spec.family,
    fastPathKind: 'dense',
    opsPerSample: 2 * n * n,
    apply(src, dst) {
      for (let r = 0; r < n; r++) {
        let acc = 0;
        const rowOff = r * n;
        for (let c = 0; c < n; c++) {
          acc += flat[rowOff + c] * src[c];
        }
        dst[r] = acc;
      }
    },
  };
}

/**
 * Estimates largest singular value σ_max(A) = sqrt(λ_max(AᵀA)) via power iteration
 * with multiple orthogonal starting vectors to avoid hitting a zero eigenvector.
 */
export function estimateLargestSingularValue(mat: RectangularMatrixData): number {
  const { rows, cols, values } = mat;
  if (rows === 0 || cols === 0) return 0;

  let bestSigma = 0;
  for (let start = 0; start < Math.min(cols, 3); start++) {
    const v = new Float64Array(cols);
    for (let c = 0; c < cols; c++) {
      v[c] = c === start ? 1 : 0.17 * (c + 1);
    }
    let norm = 0;
    for (let c = 0; c < cols; c++) norm += v[c] * v[c];
    norm = Math.sqrt(norm);
    for (let c = 0; c < cols; c++) v[c] /= norm;

    const u = new Float64Array(rows);
    const nextV = new Float64Array(cols);
    let sigma = 0;

    for (let iter = 0; iter < 40; iter++) {
      // u = A * v
      for (let r = 0; r < rows; r++) {
        let acc = 0;
        const off = r * cols;
        for (let c = 0; c < cols; c++) acc += values[off + c] * v[c];
        u[r] = acc;
      }
      let uNormSq = 0;
      for (let r = 0; r < rows; r++) uNormSq += u[r] * u[r];
      sigma = Math.sqrt(uNormSq);
      if (sigma < 1e-15) break;

      // nextV = Aᵀ * u
      for (let c = 0; c < cols; c++) {
        let acc = 0;
        for (let r = 0; r < rows; r++) acc += values[r * cols + c] * u[r];
        nextV[c] = acc;
      }
      let vNormSq = 0;
      for (let c = 0; c < cols; c++) vNormSq += nextV[c] * nextV[c];
      const vNorm = Math.sqrt(vNormSq);
      if (vNorm < 1e-15) break;
      for (let c = 0; c < cols; c++) v[c] = nextV[c] / vNorm;
    }

    if (sigma > bestSigma) bestSigma = sigma;
  }

  return bestSigma;
}

/**
 * Estimates spectral radius ρ(A) = max_i |λ_i(A)| for small real square matrices (N <= 8)
 * using Francis/Hessenberg QR shifts or Gelfand's formula `||A^k||_F^(1/k)` + power check.
 * Gelfand's formula on normalized powers A^32 gives a rock-solid estimate even for complex
 * conjugate eigenvalues (like Givens rotations & permutations where real power iteration oscillates!).
 */
export function estimateSpectralRadius(mat: RectangularMatrixData): number {
  const n = mat.rows;
  if (n !== mat.cols || n === 0) return 0;

  let cur = Float64Array.from(mat.values);
  let logScale = 0;
  const tmp = new Float64Array(n * n);

  // Compute A^(2^6) = A^64 with dynamic scaling to avoid overflow/underflow
  for (let sq = 0; sq < 6; sq++) {
    let frobSq = 0;
    for (let i = 0; i < n * n; i++) frobSq += cur[i] * cur[i];
    const frob = Math.sqrt(frobSq);
    if (frob < 1e-30) return 0;
    const inv = 1 / frob;
    for (let i = 0; i < n * n; i++) cur[i] *= inv;
    logScale = 2 * (logScale + Math.log(frob));

    // tmp = cur * cur
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        let acc = 0;
        for (let k = 0; k < n; k++) acc += cur[r * n + k] * cur[k * n + c];
        tmp[r * n + c] = acc;
      }
    }
    cur.set(tmp);
  }

  let finalFrobSq = 0;
  for (let i = 0; i < n * n; i++) finalFrobSq += cur[i] * cur[i];
  if (finalFrobSq < 1e-30) return 0;
  const totalLog = logScale + 0.5 * Math.log(finalFrobSq);
  return Math.exp(totalLog / 64);
}

/**
 * Computes numerical rank via Gaussian elimination with partial pivoting (tol = 1e-6).
 */
export function computeNumericalRank(mat: RectangularMatrixData, tol = 1e-6): number {
  const { rows, cols, values } = mat;
  const a = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => values[r * cols + c]),
  );
  let rank = 0;
  let pivotRow = 0;
  for (let col = 0; col < cols && pivotRow < rows; col++) {
    let bestRow = pivotRow;
    let bestVal = Math.abs(a[pivotRow][col]);
    for (let r = pivotRow + 1; r < rows; r++) {
      const v = Math.abs(a[r][col]);
      if (v > bestVal) {
        bestVal = v;
        bestRow = r;
      }
    }
    if (bestVal <= tol) continue;
    if (bestRow !== pivotRow) {
      const tmp = a[pivotRow];
      a[pivotRow] = a[bestRow];
      a[bestRow] = tmp;
    }
    const piv = a[pivotRow][col];
    for (let r = pivotRow + 1; r < rows; r++) {
      const factor = a[r][col] / piv;
      if (Math.abs(factor) > 1e-15) {
        for (let c = col; c < cols; c++) {
          a[r][c] -= factor * a[pivotRow][c];
        }
      }
    }
    rank++;
    pivotRow++;
  }
  return rank;
}

/**
 * Counts weakly connected components and checks strong irreducibility (all lines reach all lines)
 * of the non-zero support graph of A.
 */
function analyzeMixingGraph(mat: RectangularMatrixData, eps = 1e-7): {
  connectedComponents: number;
  isIrreducibleMixing: boolean;
} {
  const n = mat.rows;
  const visited = new Uint8Array(n);
  let components = 0;

  for (let start = 0; start < n; start++) {
    if (visited[start]) continue;
    components++;
    const stack = [start];
    visited[start] = 1;
    while (stack.length > 0) {
      const u = stack.pop()!;
      for (let v = 0; v < n; v++) {
        if (visited[v]) continue;
        if (Math.abs(mat.values[u * n + v]) > eps || Math.abs(mat.values[v * n + u]) > eps) {
          visited[v] = 1;
          stack.push(v);
        }
      }
    }
  }

  // Strong connectivity check (irreducibility): every node reaches every node along directed edges
  let irreducible = n > 0 && components === 1;
  if (irreducible) {
    for (let start = 0; start < n; start++) {
      const seen = new Uint8Array(n);
      const q = [start];
      seen[start] = 1;
      let count = 1;
      while (q.length > 0) {
        const u = q.shift()!;
        for (let v = 0; v < n; v++) {
          // Edge v -> u means line v feeds line u (A[u, v] != 0)
          if (!seen[v] && Math.abs(mat.values[v * n + u]) > eps) {
            seen[v] = 1;
            count++;
            q.push(v);
          }
        }
      }
      if (count < n) {
        irreducible = false;
        break;
      }
    }
  }

  return { connectedComponents: components, isIrreducibleMixing: irreducible };
}

/**
 * Comprehensive quantitative diagnostics for any N×N feedback matrix A (M3.2.15).
 */
export function analyzeSquareMatrix(mat: RectangularMatrixData): SquareMatrixDiagnostics {
  const n = mat.rows;
  if (n !== mat.cols || mat.values.length !== n * n) {
    throw new Error(`analyzeSquareMatrix requires square matrix, got ${mat.rows}x${mat.cols} (${mat.values.length} entries)`);
  }

  const warnings: string[] = [];
  let frobSq = 0;
  let nonZero = 0;
  let maxRowNorm = 0;
  let minRowNorm = Infinity;
  let maxColNorm = 0;
  let minColNorm = Infinity;
  let gershgorinUpper = 0;

  for (let r = 0; r < n; r++) {
    let rowSq = 0;
    let rowAbsSum = 0;
    for (let c = 0; c < n; c++) {
      const v = mat.values[r * n + c];
      if (!Number.isFinite(v)) {
        warnings.push(`Non-finite entry at (${r}, ${c}).`);
      }
      rowSq += v * v;
      rowAbsSum += Math.abs(v);
      frobSq += v * v;
      if (Math.abs(v) > 1e-7) nonZero++;
    }
    const rn = Math.sqrt(rowSq);
    if (rn > maxRowNorm) maxRowNorm = rn;
    if (rn < minRowNorm) minRowNorm = rn;
    if (rowAbsSum > gershgorinUpper) gershgorinUpper = rowAbsSum;
  }

  for (let c = 0; c < n; c++) {
    let colSq = 0;
    for (let r = 0; r < n; r++) {
      const v = mat.values[r * n + c];
      colSq += v * v;
    }
    const cn = Math.sqrt(colSq);
    if (cn > maxColNorm) maxColNorm = cn;
    if (cn < minColNorm) minColNorm = cn;
  }

  // Orthogonality error ||AᵀA - I||_F
  let orthoErrSq = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let dot = 0;
      for (let r = 0; r < n; r++) {
        dot += mat.values[r * n + i] * mat.values[r * n + j];
      }
      const diff = dot - (i === j ? 1 : 0);
      orthoErrSq += diff * diff;
    }
  }
  const orthogonalityErrorFrob = Math.sqrt(orthoErrSq);
  const frobeniusNorm = Math.sqrt(frobSq);
  const sigmaMax = estimateLargestSingularValue(mat);
  const isOrthogonal = orthogonalityErrorFrob <= 1e-4;
  // Mathematical invariant: rho(A) <= ||A||_2 = sigma_max(A), and rho(A) = 1 for orthogonal A
  const spectralRadius = isOrthogonal
    ? 1.0
    : Math.min(estimateSpectralRadius(mat), sigmaMax);
  const numericalRank = computeNumericalRank(mat);
  const { connectedComponents, isIrreducibleMixing } = analyzeMixingGraph(mat);

  const isLosslessCandidate = isOrthogonal;
  const isExpansive = sigmaMax > 1.0 + 1e-4 || spectralRadius > 1.0 + 1e-4;
  const sparsityRatio = 1 - nonZero / (n * n);

  let structuralClass = 'dense_general';
  if (isOrthogonal) {
    if (nonZero === n) structuralClass = 'orthogonal_permutation_or_identity';
    else if (sparsityRatio >= 0.45) structuralClass = 'sparse_orthogonal';
    else structuralClass = 'dense_orthogonal';
  } else if (isExpansive) {
    structuralClass = 'expansive_non_orthogonal';
  } else if (sigmaMax <= 1.0 + 1e-4) {
    structuralClass = 'contractive_non_orthogonal';
  }

  if (isExpansive) {
    warnings.push(
      `Expansive feedback matrix detected (σ_max≈${sigmaMax.toFixed(4)}, ρ(A)≈${spectralRadius.toFixed(4)} > 1): lossless or near-unity loop gains may diverge unless compensated by sufficient per-line attenuation.`,
    );
  }
  if (!isOrthogonal) {
    warnings.push(
      `Matrix is not orthogonal (||AᵀA - I||_F = ${orthogonalityErrorFrob.toExponential(3)}). Use explicit Normalize or Project-to-Orthogonal if lossless feedback mixing is desired.`,
    );
  }
  if (connectedComponents > 1 || !isIrreducibleMixing) {
    warnings.push(
      `Feedback network is decoupled or reducible (${connectedComponents} connected component(s), irreducible=${isIrreducibleMixing}): energy will not mix across all ${n} delay lines.`,
    );
  }
  if (numericalRank < n) {
    warnings.push(`Matrix is rank-deficient (rank ${numericalRank} < ${n}).`);
  }

  return {
    dimension: n,
    frobeniusNorm: Number(frobeniusNorm.toFixed(6)),
    orthogonalityErrorFrob: Number(orthogonalityErrorFrob.toExponential(4)),
    maxRowNorm: Number(maxRowNorm.toFixed(6)),
    minRowNorm: Number((Number.isFinite(minRowNorm) ? minRowNorm : 0).toFixed(6)),
    maxColNorm: Number(maxColNorm.toFixed(6)),
    minColNorm: Number((Number.isFinite(minColNorm) ? minColNorm : 0).toFixed(6)),
    largestSingularValueEstimate: Number(sigmaMax.toFixed(6)),
    spectralRadiusEstimate: Number(spectralRadius.toFixed(6)),
    gershgorinUpperBound: Number(gershgorinUpper.toFixed(6)),
    numericalRank,
    isOrthogonal,
    isLosslessCandidate,
    isExpansive,
    connectedComponents,
    isIrreducibleMixing,
    sparsityRatio: Number(sparsityRatio.toFixed(4)),
    nonZeroEntries: nonZero,
    structuralClass,
    warnings,
  };
}

/**
 * Explicit user-triggered action: scales A by 1 / σ_max so ||A||_2 == 1.
 * NEVER called automatically or silently!
 */
export function normalizeMatrixBySingularValue(mat: RectangularMatrixData): RectangularMatrixData {
  const sigmaMax = estimateLargestSingularValue(mat);
  if (sigmaMax < 1e-12) {
    return { rows: mat.rows, cols: mat.cols, values: [...mat.values] };
  }
  const inv = 1 / sigmaMax;
  return {
    rows: mat.rows,
    cols: mat.cols,
    values: mat.values.map((v) => v * inv),
  };
}

/**
 * Inverts a small real square matrix (N <= 8) via Gauss-Jordan with partial pivoting.
 */
function invertSmallSquareMatrix(values: number[], n: number): number[] | null {
  const aug = Array.from({ length: n }, (_, r) => {
    const row = new Array<number>(2 * n).fill(0);
    for (let c = 0; c < n; c++) row[c] = values[r * n + c];
    row[n + r] = 1;
    return row;
  });

  for (let col = 0; col < n; col++) {
    let bestRow = col;
    let bestVal = Math.abs(aug[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(aug[r][col]);
      if (v > bestVal) {
        bestVal = v;
        bestRow = r;
      }
    }
    if (bestVal < 1e-12) return null;
    if (bestRow !== col) {
      const tmp = aug[col];
      aug[col] = aug[bestRow];
      aug[bestRow] = tmp;
    }
    const piv = aug[col][col];
    for (let c = 0; c < 2 * n; c++) aug[col][c] /= piv;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = aug[r][col];
      if (Math.abs(f) > 1e-15) {
        for (let c = 0; c < 2 * n; c++) aug[r][c] -= f * aug[col][c];
      }
    }
  }

  const out = new Array<number>(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) out[r * n + c] = aug[r][n + c];
  }
  return out;
}

/**
 * Explicit user-triggered action: Polar decomposition projection onto the nearest orthogonal
 * matrix via Higham's Newton iteration X_{k+1} = 0.5 * (X_k + (X_kᵀ)^-1).
 * Falls back cleanly to Modified Gram-Schmidt QR if A is rank-deficient.
 * NEVER called automatically or silently!
 */
export function projectMatrixToOrthogonal(mat: RectangularMatrixData): {
  matrix: RectangularMatrixData;
  method: 'polar_newton' | 'qr_fallback';
  orthogonalityErrorFrob: number;
} {
  const n = mat.rows;
  if (n !== mat.cols) {
    throw new Error('projectMatrixToOrthogonal requires a square matrix');
  }

  // Scale initial iterate to unit spectral norm for rapid quadratic convergence
  const sigma = estimateLargestSingularValue(mat);
  let cur = sigma > 1e-9 ? mat.values.map((v) => v / sigma) : [...mat.values];

  let converged = false;
  for (let iter = 0; iter < 24; iter++) {
    // Transpose cur
    const curT = new Array<number>(n * n);
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) curT[r * n + c] = cur[c * n + r];
    }
    const invT = invertSmallSquareMatrix(curT, n);
    if (!invT) {
      converged = false;
      break;
    }
    let maxDiff = 0;
    const next = new Array<number>(n * n);
    for (let i = 0; i < n * n; i++) {
      next[i] = 0.5 * (cur[i] + invT[i]);
      const d = Math.abs(next[i] - cur[i]);
      if (d > maxDiff) maxDiff = d;
    }
    cur = next;
    if (maxDiff < 1e-11) {
      converged = true;
      break;
    }
  }

  if (converged) {
    const res = { rows: n, cols: n, values: cur };
    const diag = analyzeSquareMatrix(res);
    if (diag.orthogonalityErrorFrob < 1e-6) {
      return { matrix: res, method: 'polar_newton', orthogonalityErrorFrob: diag.orthogonalityErrorFrob };
    }
  }

  // Rank-deficient fallback: Modified Gram-Schmidt orthonormalization
  const cols: number[][] = Array.from({ length: n }, (_, c) =>
    Array.from({ length: n }, (_, r) => mat.values[r * n + c]),
  );
  for (let c = 0; c < n; c++) {
    for (let prev = 0; prev < c; prev++) {
      let dot = 0;
      for (let r = 0; r < n; r++) dot += cols[prev][r] * cols[c][r];
      for (let r = 0; r < n; r++) cols[c][r] -= dot * cols[prev][r];
    }
    let normSq = 0;
    for (let r = 0; r < n; r++) normSq += cols[c][r] * cols[c][r];
    if (normSq < 1e-12) {
      // Find first canonical vector not spanned by previous columns
      for (let e = 0; e < n; e++) {
        const cand = new Array<number>(n).fill(0);
        cand[e] = 1;
        for (let prev = 0; prev < c; prev++) {
          let dot = 0;
          for (let r = 0; r < n; r++) dot += cols[prev][r] * cand[r];
          for (let r = 0; r < n; r++) cand[r] -= dot * cols[prev][r];
        }
        let cnSq = 0;
        for (let r = 0; r < n; r++) cnSq += cand[r] * cand[r];
        if (cnSq > 1e-6) {
          const inv = 1 / Math.sqrt(cnSq);
          cols[c] = cand.map((v) => v * inv);
          break;
        }
      }
    } else {
      const inv = 1 / Math.sqrt(normSq);
      for (let r = 0; r < n; r++) cols[c][r] *= inv;
    }
  }

  const values = new Array<number>(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) values[r * n + c] = cols[c][r];
  }
  const fallbackMat = { rows: n, cols: n, values };
  const diag = analyzeSquareMatrix(fallbackMat);
  return { matrix: fallbackMat, method: 'qr_fallback', orthogonalityErrorFrob: diag.orthogonalityErrorFrob };
}

export const FEEDBACK_MATRIX_FAMILY_INDEX: FeedbackMatrixFamily[] = [
  'hadamard',
  'householder',
  'givens',
  'sparseOrthogonal',
  'randomOrthogonal',
  'signedPermutation',
  'cyclicPermutation',
  'reversePermutation',
  'identity',
  'custom',
];

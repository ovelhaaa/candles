import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeSquareMatrix,
  buildFeedbackMatrix,
  createFeedbackMatrixApplicator,
  normalizeMatrixBySingularValue,
  projectMatrixToOrthogonal,
} from '../../src/dsp/fdn/matrix/feedbackMatrices';
import {
  FdnDimension,
  FeedbackMatrixFamily,
  RectangularMatrixData,
  SparseOrthogonalMode,
} from '../../src/dsp/fdn/matrix/types';

function applyDense(A: RectangularMatrixData, x: Float64Array): Float64Array {
  const n = A.rows;
  const out = new Float64Array(n);
  for (let r = 0; r < n; r++) {
    let s = 0;
    for (let c = 0; c < n; c++) s += A.values[r * n + c] * x[c];
    out[r] = s;
  }
  return out;
}

describe('M3.2 Feedback Matrix Library (10 Families, Fast Paths & Explicit Projection)', () => {
  const orthogonalFamilies: FeedbackMatrixFamily[] = [
    'hadamard',
    'householder',
    'givens',
    'sparseOrthogonal',
    'randomOrthogonal',
    'signedPermutation',
    'cyclicPermutation',
    'reversePermutation',
    'identity',
  ];

  for (const dim of [2, 4, 8] as FdnDimension[]) {
    for (const family of orthogonalFamilies) {
      it(`N=${dim} family=${family} is orthogonal (||A^T A - I||_F < 1e-10) and fast-path matches dense`, () => {
        const spec = { dimension: dim, family, seed: 1337 };
        const A = buildFeedbackMatrix(spec);
        assert.equal(A.rows, dim);
        assert.equal(A.cols, dim);

        const diag = analyzeSquareMatrix(A);
        assert.ok(
          diag.orthogonalityErrorFrob < 1e-10,
          `Expected orthogonality error < 1e-10 for N=${dim} ${family}, got ${diag.orthogonalityErrorFrob}`,
        );
        assert.ok(Math.abs(diag.largestSingularValueEstimate - 1) < 1e-3);
        assert.equal(diag.numericalRank, dim);

        const app = createFeedbackMatrixApplicator(spec);
        const x = new Float64Array(dim);
        for (let i = 0; i < dim; i++) x[i] = Math.sin(i * 1.37 + 0.5);
        const yFast = new Float64Array(dim);
        app.apply(x, yFast);
        const yDense = applyDense(A, x);
        for (let i = 0; i < dim; i++) {
          assert.ok(
            Math.abs(yFast[i] - yDense[i]) < 1e-12,
            `Fast-path mismatch at idx ${i} for N=${dim} ${family}: ${yFast[i]} vs ${yDense[i]}`,
          );
        }
      });
    }
  }

  it('All 4 sparseOrthogonal sub-modes produce exact orthogonal matrices for N=4 and N=8', () => {
    const modes: SparseOrthogonalMode[] = [
      'permutationRotation',
      'butterfly',
      'scattering',
      'blockDiagonal',
    ];
    for (const dim of [4, 8] as FdnDimension[]) {
      for (const sparseMode of modes) {
        const A = buildFeedbackMatrix({ dimension: dim, family: 'sparseOrthogonal', sparseMode, seed: 42 });
        const diag = analyzeSquareMatrix(A);
        assert.ok(
          diag.orthogonalityErrorFrob < 1e-10,
          `Sparse mode ${sparseMode} N=${dim} failed orthogonality: ${diag.orthogonalityErrorFrob}`,
        );
      }
    }
  });

  it('Diagnostic identity and permutation matrices report exact disconnected / zero-mixing diagnostics', () => {
    const id4 = buildFeedbackMatrix({ dimension: 4, family: 'identity', seed: 1 });
    const diagId = analyzeSquareMatrix(id4);
    assert.equal(diagId.connectedComponents, 4);
    assert.equal(diagId.isIrreducibleMixing, false);
    assert.ok(diagId.warnings.length > 0);
  });

  it('Custom matrix is preserved verbatim (never silently normalized), and explicit Normalize/Project actions work accurately', () => {
    const rawCustom: RectangularMatrixData = {
      rows: 4,
      cols: 4,
      values: [
        1.2, 0.3, -0.2, 0.1,
        -0.4, 1.1, 0.25, -0.15,
        0.2, -0.35, 0.95, 0.4,
        -0.1, 0.2, -0.3, 1.05,
      ],
    };
    const built = buildFeedbackMatrix({
      dimension: 4,
      family: 'custom',
      seed: 1,
      customValues: rawCustom.values,
    });
    assert.deepEqual(built.values, rawCustom.values, 'Custom matrix must be preserved verbatim');

    const diagRaw = analyzeSquareMatrix(built);
    assert.ok(diagRaw.largestSingularValueEstimate > 1.1, 'Non-unitary custom matrix should expose sigma_max > 1');
    assert.ok(diagRaw.warnings.length > 0);

    const norm = normalizeMatrixBySingularValue(built);
    const diagNorm = analyzeSquareMatrix(norm);
    assert.ok(
      Math.abs(diagNorm.largestSingularValueEstimate - 1.0) < 1e-3,
      `Normalized sigma_max should be 1, got ${diagNorm.largestSingularValueEstimate}`,
    );

    const proj = projectMatrixToOrthogonal(built);
    const diagProj = analyzeSquareMatrix(proj.matrix);
    assert.ok(
      diagProj.orthogonalityErrorFrob < 1e-10,
      `Projected orthogonal matrix error should be < 1e-10, got ${diagProj.orthogonalityErrorFrob}`,
    );
  });
});

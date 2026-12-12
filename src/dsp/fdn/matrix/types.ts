/**
 * True Stereo FDN Matrix & Rectangular Representation Types — Candles M3.2 (M3.2.7–M3.2.25, M3.2.54)
 *
 * Normative discrete-time equations:
 *   s[n] = B * x[n] + A * r[n]       (x[n] ∈ R², s[n] ∈ R^N, r[n] ∈ R^N)
 *   r_i[n] = H_i(z) * z^(-m_i) * s_i[n]
 *   y[n] = C * r[n] + D * x[n]       (y[n] ∈ R², C ∈ R^(2×N), D ∈ R^(2×2))
 */

export type FdnDimension = 2 | 4 | 8;

export type FeedbackMatrixFamily =
  | 'identity'
  | 'cyclicPermutation'
  | 'reversePermutation'
  | 'signedPermutation'
  | 'hadamard'
  | 'householder'
  | 'givens'
  | 'sparseOrthogonal'
  | 'randomOrthogonal'
  | 'custom';

export type HouseholderVariant = 'uniform' | 'signed' | 'seeded' | 'custom';

export type SparseOrthogonalMode =
  | 'blockDiagonal'
  | 'butterfly'
  | 'permutationRotation'
  | 'scattering';

export type InjectionFamily =
  | 'dualColumnOrthogonal'
  | 'hadamardColumns'
  | 'signedDistribution'
  | 'pairwise'
  | 'randomOrthogonal'
  | 'custom';

export type ExtractionFamily =
  | 'hadamardRows'
  | 'orthogonal'
  | 'alternatingSigns'
  | 'pairwise'
  | 'randomOrthogonal'
  | 'asymmetric'
  | 'custom';

export type InjectionExtractionCoupling =
  | 'transpose'
  | 'independent'
  | 'sharedBasis'
  | 'seeded'
  | 'asymmetric';

export interface GivensRotationStep {
  i: number;
  j: number;
  thetaRad: number;
  cos?: number;
  sin?: number;
}

/**
 * Exact rectangular row-major matrix representation preserved through Graph IR & persistence.
 */
export interface RectangularMatrixData {
  rows: number;
  cols: number;
  /** Row-major flat coefficients: entry (r, c) is at values[r * cols + c] */
  values: number[];
}

export interface FeedbackMatrixSpec {
  dimension: FdnDimension;
  family: FeedbackMatrixFamily;
  seed?: number;
  /** For householder: variant or custom vector v (length N) */
  householderVariant?: HouseholderVariant;
  householderVector?: number[];
  /** For signedPermutation: sign pattern (+1/-1) or shift */
  permutationShift?: number;
  signPattern?: number[];
  /** For givens: explicit ordered rotation sequence */
  givensRotations?: GivensRotationStep[];
  /** For sparseOrthogonal: structural mode and base rotation angle (rad) */
  sparseMode?: SparseOrthogonalMode;
  sparseAngleRad?: number;
  /** For randomOrthogonal: explicit algorithm & version metadata */
  randomAlgorithm?: 'givens_chain_v1' | 'householder_qr_v1';
  /** For custom: explicit N×N row-major coefficients (NEVER mutated silently) */
  customValues?: number[];
}

export interface InjectionMatrixSpec {
  dimension: FdnDimension;
  family: InjectionFamily;
  seed?: number;
  /** For custom: N×2 row-major values */
  customValues?: number[];
}

export interface ExtractionMatrixSpec {
  dimension: FdnDimension;
  family: ExtractionFamily;
  coupling?: InjectionExtractionCoupling;
  seed?: number;
  /** For custom: 2×N row-major values */
  customValues?: number[];
}

export interface SquareMatrixDiagnostics {
  dimension: number;
  frobeniusNorm: number;
  orthogonalityErrorFrob: number;
  maxRowNorm: number;
  minRowNorm: number;
  maxColNorm: number;
  minColNorm: number;
  largestSingularValueEstimate: number;
  spectralRadiusEstimate: number;
  gershgorinUpperBound: number;
  numericalRank: number;
  isOrthogonal: boolean;
  isLosslessCandidate: boolean;
  isExpansive: boolean;
  connectedComponents: number;
  isIrreducibleMixing: boolean;
  sparsityRatio: number;
  nonZeroEntries: number;
  structuralClass: string;
  warnings: string[];
}

export interface RectangularMatrixDiagnostics {
  rows: number;
  cols: number;
  frobeniusNorm: number;
  /** ||BᵀB - I₂||_F for N×2, or ||CCᵀ - I₂||_F for 2×N */
  orthonormalityErrorFrob: number;
  vectorNorms: number[];
  innerProduct: number;
  numericalRank: number;
  isRankDeficient: boolean;
  isOrthonormal: boolean;
  warnings: string[];
}

export interface FeedbackMatrixApplicator {
  readonly dimension: FdnDimension;
  readonly family: FeedbackMatrixFamily;
  readonly fastPathKind:
    | 'identity'
    | 'permutation'
    | 'signedPermutation'
    | 'fwht'
    | 'householder'
    | 'givens'
    | 'sparse'
    | 'dense';
  readonly opsPerSample: number;
  /** Zero-allocation hot-path matrix-vector multiply: dst = A * src (src and dst may differ) */
  apply(src: Float64Array, dst: Float64Array): void;
}

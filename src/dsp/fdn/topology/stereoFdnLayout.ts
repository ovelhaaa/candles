/**
 * True Stereo FDN Deterministic Delay Layout & Parameter Resolver — Candles M3.2 (M3.2.26–M3.2.28)
 *
 * Shared deterministically across:
 *   - Graph Compiler (`src/dsp/compiler/`)
 *   - Plan Preparation (`src/dsp/executor/preparation/preparePlan.ts`)
 *   - Causal Runtime (`src/dsp/executor/runtime/causalExecutor.ts`)
 *   - FDN Designer (`src/dsp/fdn/designer/fdnDesigner.ts`)
 *
 * Guarantees exact mono delay-line RAM accounting:
 *   Delay RAM = 4 * sum(capacitySamples_i) bytes (SINGLE channel per delay line!)
 */

import {
  DelayDistributionStrategy,
  generateDelayDistribution,
} from '../../diffusion/delayDistribution';
import { DIFFUSER_STRATEGY_INDEX } from '../../diffusion/nodeLayout';
import {
  ExtractionFamily,
  FdnDimension,
  FeedbackMatrixFamily,
  FeedbackMatrixSpec,
  InjectionExtractionCoupling,
  InjectionFamily,
  RectangularMatrixData,
  SparseOrthogonalMode,
} from '../matrix/types';
import {
  buildFeedbackMatrix,
  FEEDBACK_MATRIX_FAMILY_INDEX,
} from '../matrix/feedbackMatrices';
import {
  buildInjectionMatrix,
  INJECTION_FAMILY_INDEX,
} from '../injection/injectionMatrix';
import {
  buildExtractionMatrix,
  EXTRACTION_FAMILY_INDEX,
} from '../extraction/extractionMatrix';
import { computeMonoFdnDelayMemory } from '../monoDelayLine';

export const FDN_SPARSE_MODE_INDEX: SparseOrthogonalMode[] = [
  'permutationRotation',
  'butterfly',
  'scattering',
  'blockDiagonal',
];

export const FDN_COUPLING_INDEX: InjectionExtractionCoupling[] = [
  'independent',
  'transpose',
  'sharedBasis',
  'seeded',
  'asymmetric',
];

export interface StereoFdnResolvedLayout {
  dimension: FdnDimension;
  sampleRate: number;
  strategy: DelayDistributionStrategy;
  minDelayMs: number;
  maxDelayMs: number;
  seed: number;
  delaysSamples: number[];
  delaysMs: number[];
  capacitiesSamples: number[];
  /** Exact total mono delay buffer samples across all N lines (single Float32 channel!) */
  totalDelayBufferSamples: number;
  monoDelayBytes: number;
  stereoEquivalentDelayBytes: number;
  savingsBytes: number;
  feedbackGain: number;
  damping: number;
  dryMix: number;
  wetMix: number;
  freeze: boolean;
  matrixFamily: FeedbackMatrixFamily;
  sparseMode: SparseOrthogonalMode;
  injectionFamily: InjectionFamily;
  extractionFamily: ExtractionFamily;
  coupling: InjectionExtractionCoupling;
  feedbackSpec: FeedbackMatrixSpec;
  matrixA: RectangularMatrixData;
  matrixB: RectangularMatrixData;
  matrixC: RectangularMatrixData;
  matrixD: RectangularMatrixData;
}

export interface StereoFdnRawParams {
  dimension?: number;
  matrixFamily?: number | FeedbackMatrixFamily;
  sparseMode?: number | SparseOrthogonalMode;
  injectionFamily?: number | InjectionFamily;
  extractionFamily?: number | ExtractionFamily;
  coupling?: number | InjectionExtractionCoupling;
  delayStrategy?: number | DelayDistributionStrategy;
  minDelayMs?: number;
  maxDelayMs?: number;
  feedbackGain?: number;
  damping?: number;
  dryMix?: number;
  wetMix?: number;
  freeze?: number;
  seed?: number;
  /** Optional explicit custom delays in ms (comma-separated or numeric array) */
  customDelaysMs?: number[];
  /** Optional explicit rectangular matrices preserved verbatim */
  matrixA?: RectangularMatrixData | number[][];
  matrixB?: RectangularMatrixData | number[][];
  matrixC?: RectangularMatrixData | number[][];
  matrixD?: RectangularMatrixData | number[][];
}

function resolveEnum<T extends string>(
  raw: number | T | undefined,
  table: T[],
  fallback: T,
): T {
  if (typeof raw === 'string' && table.includes(raw)) return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const idx = Math.max(0, Math.min(table.length - 1, Math.round(raw)));
    return table[idx] ?? fallback;
  }
  return fallback;
}

function normalizeRectangularInput(
  input: RectangularMatrixData | number[][] | undefined,
  expectedRows: number,
  expectedCols: number,
): RectangularMatrixData | null {
  if (!input) return null;
  if (Array.isArray(input)) {
    if (input.length !== expectedRows) return null;
    const values: number[] = [];
    for (let r = 0; r < expectedRows; r++) {
      if (!Array.isArray(input[r]) || input[r].length !== expectedCols) return null;
      for (let c = 0; c < expectedCols; c++) {
        values.push(Number.isFinite(input[r][c]) ? input[r][c] : 0);
      }
    }
    return { rows: expectedRows, cols: expectedCols, values };
  }
  if (
    input.rows === expectedRows &&
    input.cols === expectedCols &&
    Array.isArray(input.values) &&
    input.values.length === expectedRows * expectedCols
  ) {
    return { rows: input.rows, cols: input.cols, values: [...input.values] };
  }
  return null;
}

export function normalizeFdnDimension(raw?: number): FdnDimension {
  const v = Math.round(Number.isFinite(raw) ? raw! : 4);
  if (v <= 2) return 2;
  if (v >= 8) return 8;
  return 4;
}

/**
 * Resolves exact mono delay buffers, capacities, and rectangular matrices (A, B, C, D)
 * for a `stereoFdn` node deterministically.
 *
 * Compact vs Flexible capacity policy:
 *   - Compact: capacity_i = ceil(delay_i) + 8 guard samples (tight exact mono buffer)
 *   - Flexible: capacity_i = max(ceil(delay_i) + 8, ceil(maxDelayCapMs * sr / 1000) + 8)
 */
export function resolveStereoFdnLayout(
  raw: StereoFdnRawParams,
  sampleRate: number,
  memoryProfile: 'compact' | 'flexible' = 'compact',
): StereoFdnResolvedLayout {
  const dimension = normalizeFdnDimension(raw.dimension);
  const sr = Math.max(8000, Math.round(sampleRate));
  const strategy = resolveEnum<DelayDistributionStrategy>(
    raw.delayStrategy,
    [...DIFFUSER_STRATEGY_INDEX, 'custom'],
    'primeOriented',
  );
  const minDelayMs = Math.max(1.0, Math.min(200, Number.isFinite(raw.minDelayMs) ? raw.minDelayMs! : 11.3));
  const maxDelayMs = Math.max(
    minDelayMs + 1.0,
    Math.min(400, Number.isFinite(raw.maxDelayMs) ? raw.maxDelayMs! : 37.9),
  );
  const seed = Math.max(1, Math.round(Number.isFinite(raw.seed) ? raw.seed! : 1337));

  let delaysSamples: number[];
  if (
    Array.isArray(raw.customDelaysMs) &&
    raw.customDelaysMs.length === dimension &&
    raw.customDelaysMs.every((d) => Number.isFinite(d) && d > 0)
  ) {
    delaysSamples = raw.customDelaysMs.map((ms) => Math.max(8, Math.round((ms / 1000) * sr)));
  } else {
    const dist = generateDelayDistribution({
      strategy: strategy === 'custom' ? 'primeOriented' : strategy,
      stages: dimension,
      sampleRate: sr,
      minDelayMs,
      maxDelayMs,
      seed,
      channelOffset: 0,
    });
    delaysSamples = dist.effectiveSamples.map((s) => Math.max(8, Math.round(s)));
  }

  const delaysMs = delaysSamples.map((s) => Number(((s / sr) * 1000).toFixed(4)));

  // Capacity policy: compact allocates exact mono delay + 8 guard samples; flexible adds 35% headroom
  const capacitiesSamples = delaysSamples.map((d) => {
    if (memoryProfile === 'compact') {
      return d + 8;
    }
    return Math.ceil(d * 1.35) + 16;
  });

  const mem = computeMonoFdnDelayMemory(capacitiesSamples);

  const matrixFamily = resolveEnum<FeedbackMatrixFamily>(
    raw.matrixFamily,
    FEEDBACK_MATRIX_FAMILY_INDEX,
    'hadamard',
  );
  const sparseMode = resolveEnum<SparseOrthogonalMode>(
    raw.sparseMode,
    FDN_SPARSE_MODE_INDEX,
    'permutationRotation',
  );
  const injectionFamily = resolveEnum<InjectionFamily>(
    raw.injectionFamily,
    INJECTION_FAMILY_INDEX,
    'dualColumnOrthogonal',
  );
  const extractionFamily = resolveEnum<ExtractionFamily>(
    raw.extractionFamily,
    EXTRACTION_FAMILY_INDEX,
    'orthogonal',
  );
  const coupling = resolveEnum<InjectionExtractionCoupling>(
    raw.coupling,
    FDN_COUPLING_INDEX,
    'independent',
  );

  const customA = normalizeRectangularInput(raw.matrixA, dimension, dimension);
  const customB = normalizeRectangularInput(raw.matrixB, dimension, 2);
  const customC = normalizeRectangularInput(raw.matrixC, 2, dimension);
  const customD = normalizeRectangularInput(raw.matrixD, 2, 2);

  const effectiveMatrixFamily: FeedbackMatrixFamily =
    matrixFamily === 'custom' || customA ? 'custom' : matrixFamily;

  const feedbackSpec: FeedbackMatrixSpec = {
    dimension,
    family: effectiveMatrixFamily,
    seed,
    sparseMode,
    customValues: customA?.values,
  };

  const matrixA = customA ?? buildFeedbackMatrix(feedbackSpec);
  const matrixB =
    customB ??
    buildInjectionMatrix({
      dimension,
      family: injectionFamily,
      seed,
    });
  const matrixC =
    customC ??
    buildExtractionMatrix(
      {
        dimension,
        family: extractionFamily,
        coupling,
        seed,
      },
      matrixB,
    );

  const dryMix = Number.isFinite(raw.dryMix) ? Math.max(0, Math.min(2, raw.dryMix!)) : 0;
  const wetMix = Number.isFinite(raw.wetMix) ? Math.max(0, Math.min(2, raw.wetMix!)) : 1;
  const matrixD: RectangularMatrixData = customD ?? {
    rows: 2,
    cols: 2,
    values: [dryMix, 0, 0, dryMix],
  };

  const feedbackGain = Number.isFinite(raw.feedbackGain)
    ? Math.max(-1.05, Math.min(1.05, raw.feedbackGain!))
    : 0.84;
  const damping = Number.isFinite(raw.damping)
    ? Math.max(0, Math.min(0.98, raw.damping!))
    : 0.18;
  const freeze = Boolean(raw.freeze && raw.freeze >= 0.5);

  return {
    dimension,
    sampleRate: sr,
    strategy,
    minDelayMs,
    maxDelayMs,
    seed,
    delaysSamples,
    delaysMs,
    capacitiesSamples,
    totalDelayBufferSamples: mem.totalSamples,
    monoDelayBytes: mem.monoDelayBytes,
    stereoEquivalentDelayBytes: mem.stereoEquivalentDelayBytes,
    savingsBytes: mem.savingsBytes,
    feedbackGain,
    damping,
    dryMix,
    wetMix,
    freeze,
    matrixFamily: effectiveMatrixFamily,
    sparseMode,
    injectionFamily: customB ? 'custom' : injectionFamily,
    extractionFamily: customC ? 'custom' : extractionFamily,
    coupling,
    feedbackSpec,
    matrixA,
    matrixB,
    matrixC,
    matrixD,
  };
}

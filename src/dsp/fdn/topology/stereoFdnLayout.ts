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
import type { StereoFdnExtractionTapPosition } from '../analysis/transferMatrix';
import type { FractionalDelayInterpolator } from '../../primitives/fractionalDelay';
import { resolveInterpolatorName } from '../../primitives/fractionalDelay';
import {
  resolveModulationModeName,
  resolveModulationPhaseModeName,
  resolveModulationPlan,
  resolveModulationSafetyPolicyName,
} from '../../modulation/modulationPolicy';
import type {
  ModulationModeName,
  ModulationPhaseModeName,
  ModulationSafetyPolicyName,
  ResolvedModulationPlan,
  SmoothRandomCurveName,
} from '../../modulation/types';

export const SMOOTH_CURVE_INDEX: SmoothRandomCurveName[] = [
  'smoothstep',
  'raisedCosine',
  'cubicHermite',
  'linear',
];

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

export type AbsorptionModeName =
  | 'LEGACY_SCALAR_DAMPING'
  | 'BROADBAND_RT60'
  | 'DUAL_BAND_RT60'
  | 'THREE_BAND_RT60';

export const ABSORPTION_MODE_INDEX: AbsorptionModeName[] = [
  'LEGACY_SCALAR_DAMPING',
  'BROADBAND_RT60',
  'DUAL_BAND_RT60',
  'THREE_BAND_RT60',
];

export type AbsorptionTopologyName = 'firstOrderShelf' | 'biquadShelf' | 'onePole';

export const ABSORPTION_TOPOLOGY_INDEX: AbsorptionTopologyName[] = [
  'firstOrderShelf',
  'biquadShelf',
  'onePole',
];

export interface StereoFdnResolvedLayout {
  dimension: FdnDimension;
  sampleRate: number;
  strategy: DelayDistributionStrategy;
  minDelayMs: number;
  maxDelayMs: number;
  sizeScale: number;
  seed: number;
  /** True when explicit customDelaysMs was supplied and used verbatim */
  usedCustomDelays: boolean;
  /** Requested per-line delays in ms (after sizeScale, before integer sample quantization) */
  requestedDelaysMs: number[];
  /** Effective integer loop delay lengths m_i >= 8 samples (used for READ_STATE and RT60 D_i = m_i / fs) */
  effectiveDelaysSamples: number[];
  /** Effective loop delay lengths in seconds D_i = m_i / fs */
  effectiveDelaysSec: number[];
  /** Alias for effectiveDelaysSamples (M3.2 compatibility) */
  delaysSamples: number[];
  /** Effective per-line delays in ms = (m_i / fs) * 1000 */
  delaysMs: number[];
  /** Allocated circular buffer capacities per line c_i = m_i + guardSamples_i + modulationMarginSamples_i */
  capacitiesSamples: number[];
  /** Per-line interpolator/write-pointer guard samples (excluded from effective delay m_i) */
  guardSamples: number[];
  /** Per-line headroom / modulation margin samples (excluded from effective delay m_i) */
  modulationMarginSamples: number[];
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
  /** M3.3 per-line internal absorption configuration */
  absorptionMode: AbsorptionModeName;
  absorptionModeIndex: number;
  absorptionTopology: AbsorptionTopologyName;
  absorptionTopologyIndex: number;
  rt60Sec: number;
  hfDecayRatio: number;
  lfDecayRatio: number;
  lfCrossoverHz: number;
  hfCrossoverHz: number;
  /** M3.4.0-D: Explicit extraction tap convention */
  extractionTapPosition: StereoFdnExtractionTapPosition;
  /** M3.4: Resolved per-line modulation plan & causal headroom */
  modulationPlan: ResolvedModulationPlan;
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
  sizeScale?: number;
  feedbackGain?: number;
  damping?: number;
  dryMix?: number;
  wetMix?: number;
  freeze?: number;
  seed?: number;
  /** M3.3 internal per-line absorption parameters (default absorptionMode = 0 preserves M3.2 bit-exact!) */
  absorptionMode?: number | AbsorptionModeName;
  absorptionTopology?: number | AbsorptionTopologyName;
  rt60Sec?: number;
  hfDecayRatio?: number;
  lfDecayRatio?: number;
  lfCrossoverHz?: number;
  hfCrossoverHz?: number;
  /** M3.4 internal per-line modulation parameters (default OFF preserves M3.2/M3.3 100% bit-exact!) */
  modulationEnabled?: number | boolean;
  modulationMode?: number | ModulationModeName;
  modDepthMs?: number;
  modRateHz?: number;
  modRateSpread?: number;
  modPhaseMode?: number | ModulationPhaseModeName;
  modSeed?: number;
  modInterpolation?: number | FractionalDelayInterpolator;
  modulationSafetyPolicy?: number | ModulationSafetyPolicyName;
  modLineMask?: number;
  modSmoothCurve?: number | SmoothRandomCurveName;
  perLineDepthMs?: number[];
  perLineRateHz?: number[];
  perLinePhaseNorm?: number[];
  perLineSeeds?: number[];
  /** Optional explicit custom delays in ms (strict length N; invalid input throws, zero silent fallback) */
  customDelaysMs?: number[];
  /** Optional explicit rectangular matrices preserved verbatim (strict dimensions & finiteness) */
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

function isEmptyMatrixInput(input: RectangularMatrixData | number[][] | undefined): boolean {
  if (!input) return true;
  if (Array.isArray(input)) return input.length === 0;
  return input.rows === 0 && input.cols === 0 && input.values.length === 0;
}

/**
 * Strictly validates and normalizes a rectangular matrix input (M3.3.0-B).
 * Returns null ONLY when input is omitted or explicitly empty.
 * Throws a descriptive error on ANY dimension mismatch or non-finite cell (ZERO silent fallback!).
 */
function normalizeRectangularInputStrict(
  input: RectangularMatrixData | number[][] | undefined,
  expectedRows: number,
  expectedCols: number,
  label: string,
): RectangularMatrixData | null {
  if (isEmptyMatrixInput(input)) return null;
  if (Array.isArray(input)) {
    if (input.length !== expectedRows) {
      throw new Error(
        `INVALID_STEREO_FDN_MATRIX: ${label} row count (${input.length}) does not match expected ${expectedRows}x${expectedCols}.`,
      );
    }
    const values: number[] = [];
    for (let r = 0; r < expectedRows; r++) {
      if (!Array.isArray(input[r]) || input[r].length !== expectedCols) {
        throw new Error(
          `INVALID_STEREO_FDN_MATRIX: ${label} row ${r} column count (${Array.isArray(input[r]) ? input[r].length : 'non-array'}) does not match expected ${expectedRows}x${expectedCols}.`,
        );
      }
      for (let c = 0; c < expectedCols; c++) {
        const cell = input[r][c];
        if (typeof cell !== 'number' || !Number.isFinite(cell)) {
          throw new Error(
            `INVALID_STEREO_FDN_MATRIX: ${label}[${r}][${c}] is non-finite (${String(cell)}).`,
          );
        }
        values.push(cell);
      }
    }
    return { rows: expectedRows, cols: expectedCols, values };
  }
  if (
    input &&
    typeof input === 'object' &&
    input.rows === expectedRows &&
    input.cols === expectedCols &&
    Array.isArray(input.values) &&
    input.values.length === expectedRows * expectedCols
  ) {
    for (let i = 0; i < input.values.length; i++) {
      if (typeof input.values[i] !== 'number' || !Number.isFinite(input.values[i])) {
        throw new Error(
          `INVALID_STEREO_FDN_MATRIX: ${label}.values[${i}] is non-finite (${String(input.values[i])}).`,
        );
      }
    }
    return { rows: input.rows, cols: input.cols, values: [...input.values] };
  }
  throw new Error(
    `INVALID_STEREO_FDN_MATRIX: ${label} dimensions (${(input as RectangularMatrixData)?.rows ?? '?'}x${(input as RectangularMatrixData)?.cols ?? '?'}) do not match expected ${expectedRows}x${expectedCols}.`,
  );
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
 * Strictly separates:
 *   - requestedDelaysMs (target ms before sample quantization)
 *   - effectiveDelaysSamples / effectiveDelaysSec (actual loop delay m_i used for READ_STATE & RT60)
 *   - guardSamples & modulationMarginSamples (excluded from effective delay m_i)
 *   - capacitiesSamples = effectiveDelaysSamples + guardSamples + modulationMarginSamples
 *
 * Compact vs Flexible capacity policy (exact M3.2 parity):
 *   - Compact: guard = 8, modMargin = 0 -> capacity_i = m_i + 8
 *   - Flexible: guard = 16, modMargin = max(0, ceil(m_i * 1.35) - m_i) -> capacity_i = ceil(m_i * 1.35) + 16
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
  const sizeScale = Number.isFinite(raw.sizeScale)
    ? Math.max(0.25, Math.min(4.0, raw.sizeScale!))
    : 1.0;
  const baseMinDelayMs = Math.max(1.0, Math.min(200, Number.isFinite(raw.minDelayMs) ? raw.minDelayMs! : 11.3));
  const baseMaxDelayMs = Math.max(
    baseMinDelayMs + 1.0,
    Math.min(400, Number.isFinite(raw.maxDelayMs) ? raw.maxDelayMs! : 37.9),
  );
  const minDelayMs = Math.max(0.25, Math.min(800, baseMinDelayMs * sizeScale));
  const maxDelayMs = Math.max(minDelayMs + 0.5, Math.min(1600, baseMaxDelayMs * sizeScale));
  const seed = Math.max(1, Math.round(Number.isFinite(raw.seed) ? raw.seed! : 1337));

  let usedCustomDelays = false;
  let requestedDelaysMs: number[];
  let effectiveDelaysSamples: number[];

  if (raw.customDelaysMs !== undefined && raw.customDelaysMs.length > 0) {
    if (!Array.isArray(raw.customDelaysMs) || raw.customDelaysMs.length !== dimension) {
      throw new Error(
        `INVALID_STEREO_FDN_DELAYS: customDelaysMs length (${Array.isArray(raw.customDelaysMs) ? raw.customDelaysMs.length : 'non-array'}) must equal dimension N=${dimension}.`,
      );
    }
    for (let i = 0; i < dimension; i++) {
      const d = raw.customDelaysMs[i];
      if (typeof d !== 'number' || !Number.isFinite(d) || d < 0.2 || d > 2000) {
        throw new Error(
          `INVALID_STEREO_FDN_DELAYS: customDelaysMs[${i}]=${String(d)} must be a finite number in [0.2, 2000] ms.`,
        );
      }
    }
    usedCustomDelays = true;
    requestedDelaysMs = raw.customDelaysMs.map((ms) => Number((ms * sizeScale).toFixed(4)));
    effectiveDelaysSamples = requestedDelaysMs.map((ms) => Math.max(8, Math.round((ms / 1000) * sr)));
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
    requestedDelaysMs = dist.entries.map((e) => Number(e.requestedMs.toFixed(4)));
    effectiveDelaysSamples = dist.effectiveSamples.map((s) => Math.max(8, Math.round(s)));
  }

  const effectiveDelaysSec = effectiveDelaysSamples.map((s) => s / sr);
  const delaysSamples = [...effectiveDelaysSamples];
  const delaysMs = effectiveDelaysSamples.map((s) => Number(((s / sr) * 1000).toFixed(4)));

  // M3.4: Strict modulation parameter validation (reject invalid values explicitly — zero silent fallback!)
  if (raw.modDepthMs !== undefined && (!Number.isFinite(raw.modDepthMs) || raw.modDepthMs < 0 || raw.modDepthMs > 20)) {
    throw new Error(`INVALID_STEREO_FDN_MODULATION: modDepthMs (${String(raw.modDepthMs)}) must be finite in [0, 20] ms.`);
  }
  if (raw.modRateHz !== undefined && (!Number.isFinite(raw.modRateHz) || raw.modRateHz <= 0 || raw.modRateHz > 20)) {
    throw new Error(`INVALID_STEREO_FDN_MODULATION: modRateHz (${String(raw.modRateHz)}) must be finite in (0, 20] Hz.`);
  }
  if (raw.modSeed !== undefined && (!Number.isFinite(raw.modSeed) || raw.modSeed < 1)) {
    throw new Error(`INVALID_STEREO_FDN_MODULATION: modSeed (${String(raw.modSeed)}) must be a finite integer >= 1.`);
  }
  if (
    typeof raw.modInterpolation === 'number' &&
    (!Number.isFinite(raw.modInterpolation) || raw.modInterpolation < 0 || raw.modInterpolation > 3)
  ) {
    throw new Error(`INVALID_STEREO_FDN_MODULATION: modInterpolation (${String(raw.modInterpolation)}) out of valid range [0..3].`);
  }
  for (const [arrName, arrVal] of [
    ['perLineDepthMs', raw.perLineDepthMs],
    ['perLineRateHz', raw.perLineRateHz],
    ['perLinePhaseNorm', raw.perLinePhaseNorm],
    ['perLineSeeds', raw.perLineSeeds],
  ] as const) {
    if (arrVal !== undefined && arrVal.length > 0) {
      if (!Array.isArray(arrVal) || arrVal.length !== dimension) {
        throw new Error(
          `INVALID_STEREO_FDN_MODULATION: ${arrName} length (${Array.isArray(arrVal) ? arrVal.length : 'non-array'}) must equal dimension N=${dimension}.`,
        );
      }
      for (let i = 0; i < arrVal.length; i++) {
        if (typeof arrVal[i] !== 'number' || !Number.isFinite(arrVal[i])) {
          throw new Error(`INVALID_STEREO_FDN_MODULATION: ${arrName}[${i}] must be finite.`);
        }
      }
    }
  }

  // M3.4: Resolve per-line modulation plan strictly around nominal effectiveDelaysSamples (m_i)
  const modEnabledRaw =
    typeof raw.modulationEnabled === 'boolean'
      ? raw.modulationEnabled
      : Boolean(raw.modulationEnabled && raw.modulationEnabled >= 0.5);
  const modMode = resolveModulationModeName(raw.modulationMode, 'none');
  const modInterp = resolveInterpolatorName(raw.modInterpolation, 'cubic');
  const modPhaseMode = resolveModulationPhaseModeName(raw.modPhaseMode, 'quadrature');
  const modSafetyPolicy = resolveModulationSafetyPolicyName(
    raw.modulationSafetyPolicy,
    'balancedMusical',
  );
  const modSmoothCurve = resolveEnum<SmoothRandomCurveName>(
    raw.modSmoothCurve,
    SMOOTH_CURVE_INDEX,
    'smoothstep',
  );
  const modulationPlan = resolveModulationPlan(
    dimension,
    effectiveDelaysSamples,
    sr,
    memoryProfile,
    {
      enabled: modEnabledRaw,
      mode: modMode,
      depthMs: raw.modDepthMs ?? 0,
      rateHz: raw.modRateHz ?? 0.45,
      rateSpread: raw.modRateSpread ?? 0.25,
      phaseMode: modPhaseMode,
      seed: raw.modSeed ?? seed,
      interpolation: modInterp,
      safetyPolicy: modSafetyPolicy,
      smoothRandomCurve: modSmoothCurve,
      activeLineMask: raw.modLineMask,
      perLineDepthMs: raw.perLineDepthMs && raw.perLineDepthMs.length > 0 ? raw.perLineDepthMs : undefined,
      perLineRateHz: raw.perLineRateHz && raw.perLineRateHz.length > 0 ? raw.perLineRateHz : undefined,
      perLinePhaseNorm:
        raw.perLinePhaseNorm && raw.perLinePhaseNorm.length > 0 ? raw.perLinePhaseNorm : undefined,
      perLineSeeds: raw.perLineSeeds && raw.perLineSeeds.length > 0 ? raw.perLineSeeds : undefined,
    },
  );

  // Capacity policy: strictly separated into effective delay + guard + modulation/headroom margin.
  // CRITICAL BIT-EXACT INVARIANT: When modulation is disabled/zero, preserves exact M3.2/M3.3 capacities!
  const guardSamples = effectiveDelaysSamples.map((_, i) =>
    modulationPlan.isStaticBitExact
      ? memoryProfile === 'compact'
        ? 8
        : 16
      : Math.max(memoryProfile === 'compact' ? 8 : 16, modulationPlan.guardSamplesPerLine[i] + 4),
  );
  const modulationMarginSamples = effectiveDelaysSamples.map((d, i) => {
    const flexBase = memoryProfile === 'compact' ? 0 : Math.max(0, Math.ceil(d * 1.35) - d);
    if (modulationPlan.isStaticBitExact) return flexBase;
    return Math.max(flexBase, modulationPlan.headroomSamplesPerLine[i]);
  });
  const capacitiesSamples = effectiveDelaysSamples.map(
    (d, i) => d + guardSamples[i] + modulationMarginSamples[i],
  );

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

  const customA = normalizeRectangularInputStrict(raw.matrixA, dimension, dimension, 'matrixA');
  const customB = normalizeRectangularInputStrict(raw.matrixB, dimension, 2, 'matrixB');
  const customC = normalizeRectangularInputStrict(raw.matrixC, 2, dimension, 'matrixC');
  const customD = normalizeRectangularInputStrict(raw.matrixD, 2, 2, 'matrixD');

  if (matrixFamily === 'custom' && !customA) {
    throw new Error(
      `INVALID_STEREO_FDN_MATRIX: matrixFamily='custom' requires explicit ${dimension}x${dimension} matrixA.`,
    );
  }
  if (injectionFamily === 'custom' && !customB) {
    throw new Error(
      `INVALID_STEREO_FDN_MATRIX: injectionFamily='custom' requires explicit ${dimension}x2 matrixB.`,
    );
  }
  if (extractionFamily === 'custom' && !customC) {
    throw new Error(
      `INVALID_STEREO_FDN_MATRIX: extractionFamily='custom' requires explicit 2x${dimension} matrixC.`,
    );
  }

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

  const absorptionMode = resolveEnum<AbsorptionModeName>(
    raw.absorptionMode,
    ABSORPTION_MODE_INDEX,
    'LEGACY_SCALAR_DAMPING',
  );
  const absorptionModeIndex = ABSORPTION_MODE_INDEX.indexOf(absorptionMode);
  const absorptionTopology = resolveEnum<AbsorptionTopologyName>(
    raw.absorptionTopology,
    ABSORPTION_TOPOLOGY_INDEX,
    'firstOrderShelf',
  );
  const absorptionTopologyIndex = ABSORPTION_TOPOLOGY_INDEX.indexOf(absorptionTopology);
  const rt60Sec = Number.isFinite(raw.rt60Sec) ? Math.max(0.05, Math.min(60.0, raw.rt60Sec!)) : 2.0;
  const hfDecayRatio = Number.isFinite(raw.hfDecayRatio)
    ? Math.max(0.05, Math.min(2.0, raw.hfDecayRatio!))
    : 0.5;
  const lfDecayRatio = Number.isFinite(raw.lfDecayRatio)
    ? Math.max(0.1, Math.min(2.5, raw.lfDecayRatio!))
    : 1.0;
  const lfCrossoverHz = Number.isFinite(raw.lfCrossoverHz)
    ? Math.max(40, Math.min(2000, raw.lfCrossoverHz!))
    : 250;
  const hfCrossoverHz = Number.isFinite(raw.hfCrossoverHz)
    ? Math.max(500, Math.min(16000, raw.hfCrossoverHz!))
    : 3500;

  return {
    dimension,
    sampleRate: sr,
    strategy,
    minDelayMs,
    maxDelayMs,
    sizeScale,
    seed,
    usedCustomDelays,
    requestedDelaysMs,
    effectiveDelaysSamples,
    effectiveDelaysSec,
    delaysSamples,
    delaysMs,
    capacitiesSamples,
    guardSamples,
    modulationMarginSamples,
    totalDelayBufferSamples: mem.totalSamples,
    monoDelayBytes: mem.monoDelayBytes,
    stereoEquivalentDelayBytes: mem.stereoEquivalentDelayBytes,
    savingsBytes: mem.savingsBytes,
    feedbackGain,
    damping,
    dryMix,
    wetMix,
    freeze,
    absorptionMode,
    absorptionModeIndex,
    absorptionTopology,
    absorptionTopologyIndex,
    rt60Sec,
    hfDecayRatio,
    lfDecayRatio,
    lfCrossoverHz,
    hfCrossoverHz,
    extractionTapPosition:
      absorptionModeIndex === 0 ? 'POST_ABSORPTION_TAP' : 'PRE_ABSORPTION_TAP',
    modulationPlan,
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

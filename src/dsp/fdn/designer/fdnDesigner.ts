/**
 * True Stereo FDN Designer Engine — Candles M3.2 (M3.2.34–M3.2.44)
 *
 * Pure TypeScript (zero React/DOM dependencies) — safe for main thread, Web Worker,
 * headless Vitest suites, and CLI experiment scripts.
 *
 * Capabilities:
 *   - Deterministic VisualGraph generation for True Stereo FDN topologies (with optional
 *     input/output `diffuserBank` stages)
 *   - Causal IR compilation + headless 2x2 impulse response capture (`hLL/hLR/hRL/hRR`)
 *   - Complete True Stereo Laboratory analysis (2x2 FFT SVD, Rank-1 check, documented IACC,
 *     early/late windows, mono compatibility, channel balance)
 *   - Schroeder decay (T20/T30/EDT), guarded mixing time, full-FFT coloration
 *   - Matrix A/B/C structural diagnostics (orthogonality, σ_max, ρ(A), connectivity, rank-1)
 *   - Per-line Energy Flow telemetry & real Mono vs Stereo-Equivalent Delay RAM accounting
 *   - Equal-Memory comparison (16, 32, 64, 128, 256 KiB) with strict infeasibility flags
 *   - Bounded cancellable parameter sweeps + Pareto front + JSON/CSV export
 */

import {
  analyzeMultichannelStereoDecay,
  analyzeSchroederDecay,
  DecayRegressionStatus,
} from '../../analysis/decay/schroeder';
import { classifyDspSystem } from '../../analysis/diagnostics/systemClassifier';
import { compileVisualGraph, ResourcePlan } from '../../compiler';
import { VisualEdgeLike, VisualNodeLike } from '../../contract/types';
import { normalizeDspGraph } from '../../graph/normalizeGraph';
import { DelayDistributionStrategy } from '../../diffusion/delayDistribution';
import { DIFFUSER_STRATEGY_INDEX } from '../../diffusion/nodeLayout';
import {
  ColorationMetrics,
  computeParetoFront,
  evaluateColorationMetrics,
  evaluateGuardedMixingTime,
  ExtendedSystemClass,
  GuardedMixingTimeResult,
  ParetoCandidateMetrics,
  ParetoFrontResult,
} from '../../diffusion/paretoAndColoration';
import { createCausalExecutor } from '../../executor';
import {
  StereoFdnLineTelemetry,
  StereoFdnMemoryTelemetry,
} from '../../executor/contract/executorTypes';
import { MemoryProfile } from '../../memory/bufferPolicy';
import { analyzeTrueStereo2x2, captureStereo2x2ImpulseResponses, TrueStereoLabReport } from '../analysis/stereoLab';
import { analyzeExtractionMatrix, EXTRACTION_FAMILY_INDEX } from '../extraction/extractionMatrix';
import { analyzeInjectionMatrix, INJECTION_FAMILY_INDEX } from '../injection/injectionMatrix';
import {
  analyzeSquareMatrix,
  FEEDBACK_MATRIX_FAMILY_INDEX,
} from '../matrix/feedbackMatrices';
import {
  ExtractionFamily,
  FdnDimension,
  FeedbackMatrixFamily,
  InjectionExtractionCoupling,
  InjectionFamily,
  RectangularMatrixData,
  RectangularMatrixDiagnostics,
  SparseOrthogonalMode,
  SquareMatrixDiagnostics,
} from '../matrix/types';
import {
  ABSORPTION_MODE_INDEX,
  ABSORPTION_TOPOLOGY_INDEX,
  AbsorptionModeName,
  AbsorptionTopologyName,
  FDN_COUPLING_INDEX,
  FDN_SPARSE_MODE_INDEX,
  resolveStereoFdnLayout,
  SMOOTH_CURVE_INDEX,
  StereoFdnResolvedLayout,
} from '../topology/stereoFdnLayout';
import type { FractionalDelayInterpolator } from '../../primitives/fractionalDelay';
import { interpolatorNameToIndex } from '../../primitives/fractionalDelay';
import {
  modulationModeNameToIndex,
  modulationPhaseModeNameToIndex,
  modulationSafetyPolicyToIndex,
} from '../../modulation/modulationPolicy';
import type {
  ModulationModeName,
  ModulationPhaseModeName,
  ModulationSafetyPolicyName,
  SmoothRandomCurveName,
} from '../../modulation/types';

export interface OptionalDiffuserStageSpec {
  enabled: boolean;
  stages: number;
  minDelayMs: number;
  maxDelayMs: number;
  gain: number;
  stereoSpread?: number;
  seed?: number;
}

export interface FdnDesignerSpec {
  id: string;
  label: string;
  sampleRate: number;
  memoryProfile?: MemoryProfile;
  dimension: FdnDimension;
  matrixFamily: FeedbackMatrixFamily;
  sparseMode?: SparseOrthogonalMode;
  injectionFamily: InjectionFamily;
  extractionFamily: ExtractionFamily;
  coupling: InjectionExtractionCoupling;
  delayStrategy: DelayDistributionStrategy;
  minDelayMs: number;
  maxDelayMs: number;
  sizeScale?: number;
  feedbackGain: number;
  damping: number;
  dryMix?: number;
  wetMix?: number;
  freeze?: boolean;
  seed: number;
  /** M3.3 per-line internal loop absorption parameters */
  absorptionMode?: AbsorptionModeName;
  absorptionTopology?: AbsorptionTopologyName;
  rt60Sec?: number;
  hfDecayRatio?: number;
  lfDecayRatio?: number;
  lfCrossoverHz?: number;
  hfCrossoverHz?: number;
  /** M3.4 per-line internal delay modulation parameters (default OFF preserves M3.2/M3.3 bit-exact!) */
  modulationEnabled?: boolean;
  modulationMode?: ModulationModeName;
  modDepthMs?: number;
  modRateHz?: number;
  modRateSpread?: number;
  modPhaseMode?: ModulationPhaseModeName;
  modSeed?: number;
  modInterpolation?: FractionalDelayInterpolator;
  modulationSafetyPolicy?: ModulationSafetyPolicyName;
  modLineMask?: number;
  modSmoothCurve?: SmoothRandomCurveName;
  perLineDepthMs?: number[];
  perLineRateHz?: number[];
  perLinePhaseNorm?: number[];
  perLineSeeds?: number[];
  /** Optional custom delays in ms (overrides strategy if length === dimension) */
  customDelaysMs?: number[];
  /** Optional explicit matrices preserved verbatim (NEVER normalized silently) */
  customMatrixA?: RectangularMatrixData | null;
  customMatrixB?: RectangularMatrixData | null;
  customMatrixC?: RectangularMatrixData | null;
  customMatrixD?: RectangularMatrixData | null;
  inputDiffuser?: OptionalDiffuserStageSpec;
  outputDiffuser?: OptionalDiffuserStageSpec;
}

export interface FdnCandidateEvaluation extends ParetoCandidateMetrics {
  spec: FdnDesignerSpec;
  layout: StereoFdnResolvedLayout;
  compiledOk: boolean;
  feasible: boolean;
  infeasibleReason: string | null;
  systemClass: ExtendedSystemClass;
  memoryProfile: MemoryProfile;
  monoFdnDelayBytes: number;
  stereoEquivalentFdnDelayBytes: number;
  monoSavingsBytes: number;
  totalDelayMemoryBytes: number;
  totalTypedArrayBytes: number;
  fastPath: string;
  matrixADiagnostics: SquareMatrixDiagnostics;
  matrixBDiagnostics: RectangularMatrixDiagnostics;
  matrixCDiagnostics: RectangularMatrixDiagnostics;
  stereoLab: TrueStereoLabReport | null;
  decay: {
    t20Sec: number | null;
    t30Sec: number | null;
    edtSec: number | null;
    r2T30: number | null;
    validT30: boolean;
    /** Multichannel decay audit (M3.3.0-C): L, R, stereo energy-sum, Mid, Side */
    t30LeftSec?: number | null;
    t30RightSec?: number | null;
    t30StereoEnergySec?: number | null;
    t30MidSec?: number | null;
    t30SideSec?: number | null;
    statusStereoEnergy?: DecayRegressionStatus;
    doubleSlopeRatio?: number | null;
  };
  mixing: GuardedMixingTimeResult | null;
  mixingRight?: GuardedMixingTimeResult | null;
  /** M3.4.0-G: True if only one stereo channel produced a valid mixing time estimate */
  mixingPartial?: boolean;
  coloration: ColorationMetrics | null;
  colorationRight?: ColorationMetrics | null;
  /** M3.4.0-G: True if only one stereo channel produced valid coloration/crest metrics */
  colorationPartial?: boolean;
  /** M3.4.0-G: Actual IR capture duration used (seconds), adaptive to expected RT60 */
  captureDurationSec?: number;
  energyFlowLines: StereoFdnLineTelemetry[];
  stereoFdnMemory: StereoFdnMemoryTelemetry | null;
  faultCount: number;
  nonFiniteCount: number;
  irPeak: number;
  warnings: string[];
}

export interface FdnEqualMemoryEntry {
  budgetKiB: number;
  budgetBytes: number;
  topologyId: string;
  topologyLabel: string;
  architectureKind: 'mono_stereo_fdn' | 'mono_stereo_fdn_diffused' | 'stereo_duplicated_fdn_reference';
  feasible: boolean;
  infeasibleReason: string | null;
  actualDelayMemoryBytes: number;
  totalTypedArrayBytes: number;
  budgetUtilizationRatio: number;
  monoSavingsBytes: number;
  evaluation: FdnCandidateEvaluation | null;
  summary: {
    dimension: number;
    matrixFamily: string;
    t30Sec: number | null;
    mixingTimeMs: number | null;
    earlyNed100ms: number | null;
    meanLateNed: number | null;
    iaccFull: number | null;
    iaccLate: number | null;
    zeroLagCorrFull: number | null;
    stereoDecorrelation: number | null;
    rank1Collapsed: boolean;
    monoDropDb: number | null;
    periodicityIndex: number | null;
    opsPerSample: number;
  };
}

export interface FdnEqualMemoryComparisonReport {
  sampleRate: number;
  budgetsKiB: number[];
  entries: FdnEqualMemoryEntry[];
  paretoByBudgetKiB: Record<number, string[]>;
  notes: string[];
}

export interface FdnParameterSweepConfig {
  sampleRate: number;
  memoryProfile?: MemoryProfile;
  dimensions: FdnDimension[];
  matrixFamilies: FeedbackMatrixFamily[];
  injectionFamilies: InjectionFamily[];
  extractionFamilies: ExtractionFamily[];
  couplings: InjectionExtractionCoupling[];
  delayStrategy: DelayDistributionStrategy;
  minDelayMs: number;
  maxDelayMs: number;
  feedbackGain: number;
  damping: number;
  seed?: number;
  irDurationSec?: number;
  maxPoints?: number;
}

export interface FdnParameterSweepResult {
  cancelled: boolean;
  completedCount: number;
  totalPlanned: number;
  candidates: FdnCandidateEvaluation[];
  pareto: ParetoFrontResult<FdnCandidateEvaluation>;
  elapsedMs: number;
}

function indexOrDefault<T extends string>(arr: readonly T[], val: T | undefined, fallback = 0): number {
  if (!val) return fallback;
  const i = arr.indexOf(val);
  return i >= 0 ? i : fallback;
}

function rectTo2D(m: RectangularMatrixData): number[][] {
  const out: number[][] = [];
  for (let r = 0; r < m.rows; r++) {
    const row: number[] = [];
    for (let c = 0; c < m.cols; c++) {
      row.push(m.values[r * m.cols + c]);
    }
    out.push(row);
  }
  return out;
}

function makeSeededNoise(length: number, seed: number): Float32Array {
  let state = (seed >>> 0) || 1;
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    out[i] = ((state / 0xffffffff) * 2 - 1) * 0.5;
  }
  return out;
}

/**
 * Generates a ReactFlow VisualGraph for a True Stereo FDN candidate (with optional
 * causal `diffuserBank` stages at input and/or output).
 */
export function generateFdnCandidateVisualGraph(
  spec: FdnDesignerSpec,
  options: { includeLimiter?: boolean } = {},
): { nodes: VisualNodeLike[]; edges: VisualEdgeLike[] } {
  const nodes: VisualNodeLike[] = [];
  const edges: VisualEdgeLike[] = [];
  const includeLimiter = Boolean(options.includeLimiter);

  let x = 80;
  const y = 180;
  const stepX = 300;

  nodes.push({
    id: 'n_in',
    type: 'audioIn',
    position: { x, y },
    data: { type: 'audioIn', label: 'Audio In', params: {}, inputs: 0, outputs: 1 },
  });
  let prevId = 'n_in';
  x += stepX;

  if (spec.inputDiffuser?.enabled) {
    nodes.push({
      id: 'n_in_diff',
      type: 'diffuserBank',
      position: { x, y },
      data: {
        type: 'diffuserBank',
        label: 'Input Diffuser Bank',
        params: {
          stages: { value: spec.inputDiffuser.stages },
          strategy: { value: 2 },
          minDelayMs: { value: spec.inputDiffuser.minDelayMs },
          maxDelayMs: { value: spec.inputDiffuser.maxDelayMs },
          gain: { value: spec.inputDiffuser.gain },
          pattern: { value: 2 },
          seed: { value: spec.inputDiffuser.seed ?? spec.seed + 17 },
          stereoSpread: { value: spec.inputDiffuser.stereoSpread ?? 0.35 },
        },
        inputs: 1,
        outputs: 1,
      },
    });
    edges.push({
      id: `e_${prevId}_in_diff`,
      source: prevId,
      target: 'n_in_diff',
      sourceHandle: 'out-1',
      targetHandle: 'in-1',
    });
    prevId = 'n_in_diff';
    x += stepX;
  }

  const fdnParams: Record<string, any> = {
    dimension: { value: spec.dimension },
    matrixFamily: { value: indexOrDefault(FEEDBACK_MATRIX_FAMILY_INDEX, spec.matrixFamily, 0) },
    sparseMode: { value: indexOrDefault(FDN_SPARSE_MODE_INDEX, spec.sparseMode, 0) },
    injectionFamily: { value: indexOrDefault(INJECTION_FAMILY_INDEX, spec.injectionFamily, 0) },
    extractionFamily: { value: indexOrDefault(EXTRACTION_FAMILY_INDEX, spec.extractionFamily, 0) },
    coupling: { value: indexOrDefault(FDN_COUPLING_INDEX, spec.coupling, 0) },
    delayStrategy: { value: indexOrDefault(DIFFUSER_STRATEGY_INDEX, spec.delayStrategy as any, 2) },
    minDelayMs: { value: spec.minDelayMs },
    maxDelayMs: { value: spec.maxDelayMs },
    sizeScale: { value: spec.sizeScale ?? 1.0 },
    feedbackGain: { value: spec.feedbackGain },
    damping: { value: spec.damping },
    dryMix: { value: spec.dryMix ?? 0 },
    wetMix: { value: spec.wetMix ?? 1 },
    freeze: { value: spec.freeze ? 1 : 0 },
    seed: { value: spec.seed },
    absorptionMode: { value: indexOrDefault(ABSORPTION_MODE_INDEX, spec.absorptionMode, 0) },
    absorptionTopology: { value: indexOrDefault(ABSORPTION_TOPOLOGY_INDEX, spec.absorptionTopology, 0) },
    rt60Sec: { value: spec.rt60Sec ?? 2.0 },
    hfDecayRatio: { value: spec.hfDecayRatio ?? 0.5 },
    lfDecayRatio: { value: spec.lfDecayRatio ?? 1.0 },
    lfCrossoverHz: { value: spec.lfCrossoverHz ?? 250 },
    hfCrossoverHz: { value: spec.hfCrossoverHz ?? 3500 },
  };

  if (spec.modulationEnabled) {
    fdnParams.modulationEnabled = { value: 1 };
    fdnParams.modulationMode = {
      value: modulationModeNameToIndex(spec.modulationMode ?? 'multiRateSine'),
    };
    fdnParams.modDepthMs = { value: spec.modDepthMs ?? 0 };
    fdnParams.modRateHz = { value: spec.modRateHz ?? 0.45 };
    fdnParams.modRateSpread = { value: spec.modRateSpread ?? 0.25 };
    fdnParams.modPhaseMode = {
      value: modulationPhaseModeNameToIndex(spec.modPhaseMode ?? 'quadrature'),
    };
    fdnParams.modSeed = { value: spec.modSeed ?? spec.seed };
    fdnParams.modInterpolation = {
      value: interpolatorNameToIndex(spec.modInterpolation ?? 'cubic'),
    };
    fdnParams.modulationSafetyPolicy = {
      value: modulationSafetyPolicyToIndex(spec.modulationSafetyPolicy ?? 'balancedMusical'),
    };
    if (typeof spec.modLineMask === 'number') {
      fdnParams.modLineMask = { value: spec.modLineMask };
    }
    if (spec.modSmoothCurve) {
      fdnParams.modSmoothCurve = { value: indexOrDefault(SMOOTH_CURVE_INDEX, spec.modSmoothCurve, 0) };
    }
    if (spec.perLineDepthMs && spec.perLineDepthMs.length > 0) {
      fdnParams.perLineDepthMs = { value: [...spec.perLineDepthMs] };
    }
    if (spec.perLineRateHz && spec.perLineRateHz.length > 0) {
      fdnParams.perLineRateHz = { value: [...spec.perLineRateHz] };
    }
    if (spec.perLinePhaseNorm && spec.perLinePhaseNorm.length > 0) {
      fdnParams.perLinePhaseNorm = { value: [...spec.perLinePhaseNorm] };
    }
    if (spec.perLineSeeds && spec.perLineSeeds.length > 0) {
      fdnParams.perLineSeeds = { value: [...spec.perLineSeeds] };
    }
  }

  if (spec.customDelaysMs && spec.customDelaysMs.length > 0) {
    fdnParams.customDelaysMs = { value: [...spec.customDelaysMs] };
  }

  if (spec.customMatrixA) {
    fdnParams.matrixA = {
      type: 'matrix',
      rows: spec.customMatrixA.rows,
      cols: spec.customMatrixA.cols,
      value: rectTo2D(spec.customMatrixA),
    };
  }
  if (spec.customMatrixB) {
    fdnParams.matrixB = {
      type: 'matrix',
      rows: spec.customMatrixB.rows,
      cols: spec.customMatrixB.cols,
      value: rectTo2D(spec.customMatrixB),
    };
  }
  if (spec.customMatrixC) {
    fdnParams.matrixC = {
      type: 'matrix',
      rows: spec.customMatrixC.rows,
      cols: spec.customMatrixC.cols,
      value: rectTo2D(spec.customMatrixC),
    };
  }
  if (spec.customMatrixD) {
    fdnParams.matrixD = {
      type: 'matrix',
      rows: spec.customMatrixD.rows,
      cols: spec.customMatrixD.cols,
      value: rectTo2D(spec.customMatrixD),
    };
  }

  nodes.push({
    id: 'n_sfdn',
    type: 'stereoFdn',
    position: { x, y },
    data: {
      type: 'stereoFdn',
      label: spec.label || `True Stereo FDN-${spec.dimension}`,
      params: fdnParams,
      inputs: 1,
      outputs: 1,
    },
  });
  edges.push({
    id: `e_${prevId}_sfdn`,
    source: prevId,
    target: 'n_sfdn',
    sourceHandle: 'out-1',
    targetHandle: 'in-1',
  });
  prevId = 'n_sfdn';
  x += stepX;

  if (spec.outputDiffuser?.enabled) {
    nodes.push({
      id: 'n_out_diff',
      type: 'diffuserBank',
      position: { x, y },
      data: {
        type: 'diffuserBank',
        label: 'Output Diffuser Bank',
        params: {
          stages: { value: spec.outputDiffuser.stages },
          strategy: { value: 2 },
          minDelayMs: { value: spec.outputDiffuser.minDelayMs },
          maxDelayMs: { value: spec.outputDiffuser.maxDelayMs },
          gain: { value: spec.outputDiffuser.gain },
          pattern: { value: 2 },
          seed: { value: spec.outputDiffuser.seed ?? spec.seed + 53 },
          stereoSpread: { value: spec.outputDiffuser.stereoSpread ?? 0.4 },
        },
        inputs: 1,
        outputs: 1,
      },
    });
    edges.push({
      id: `e_${prevId}_out_diff`,
      source: prevId,
      target: 'n_out_diff',
      sourceHandle: 'out-1',
      targetHandle: 'in-1',
    });
    prevId = 'n_out_diff';
    x += stepX;
  }

  nodes.push({
    id: 'n_out',
    type: 'audioOut',
    position: { x, y },
    data: {
      type: 'audioOut',
      label: 'Audio Out',
      params: { gain: { value: 1.0 }, limiter: { value: includeLimiter ? 1 : 0 } },
      inputs: 1,
      outputs: 0,
    },
  });
  edges.push({
    id: `e_${prevId}_out`,
    source: prevId,
    target: 'n_out',
    sourceHandle: 'out-1',
    targetHandle: 'in-1',
  });

  return { nodes, edges };
}

/**
 * Evaluates a True Stereo FDN candidate through the real Causal Compiler + Causal Executor
 * + True Stereo Laboratory (2x2 IR capture & FFT SVD) + Decay + Guarded Mixing Time + Coloration.
 */
export function evaluateFdnCandidate(
  spec: FdnDesignerSpec,
  options: {
    irDurationSec?: number;
    maxDelayBudgetBytes?: number;
    includeIndependentNoiseCheck?: boolean;
  } = {},
): FdnCandidateEvaluation {
  const sampleRate = spec.sampleRate;
  const memoryProfile: MemoryProfile = spec.memoryProfile ?? 'compact';
  // M3.4.0-G: Adaptive capture duration derived from expected RT60 when not explicitly overridden
  const estimatedRt60Sec =
    spec.absorptionMode && spec.absorptionMode !== 'LEGACY_SCALAR_DAMPING' && spec.rt60Sec
      ? spec.rt60Sec * Math.max(1, spec.lfDecayRatio ?? 1, spec.hfDecayRatio ?? 1)
      : (() => {
          const avgDelaySec = ((spec.minDelayMs + spec.maxDelayMs) * 0.5) / 1000;
          const g = Math.max(0.05, Math.min(0.998, Math.abs(spec.feedbackGain || 0.84)));
          return (-3 * avgDelaySec) / Math.log10(g);
        })();
  const irDurationSec =
    options.irDurationSec ??
    Number(Math.max(1.25, Math.min(4.0, estimatedRt60Sec * 0.85)).toFixed(2));

  const layout = resolveStereoFdnLayout(
    {
      dimension: spec.dimension,
      matrixFamily: spec.matrixFamily,
      sparseMode: spec.sparseMode,
      injectionFamily: spec.injectionFamily,
      extractionFamily: spec.extractionFamily,
      coupling: spec.coupling,
      delayStrategy: spec.delayStrategy,
      minDelayMs: spec.minDelayMs,
      maxDelayMs: spec.maxDelayMs,
      sizeScale: spec.sizeScale,
      feedbackGain: spec.feedbackGain,
      damping: spec.damping,
      dryMix: spec.dryMix ?? 0,
      wetMix: spec.wetMix ?? 1,
      freeze: spec.freeze ? 1 : 0,
      seed: spec.seed,
      absorptionMode: spec.absorptionMode,
      absorptionTopology: spec.absorptionTopology,
      rt60Sec: spec.rt60Sec,
      hfDecayRatio: spec.hfDecayRatio,
      lfDecayRatio: spec.lfDecayRatio,
      lfCrossoverHz: spec.lfCrossoverHz,
      hfCrossoverHz: spec.hfCrossoverHz,
      modulationEnabled: spec.modulationEnabled,
      modulationMode: spec.modulationMode,
      modDepthMs: spec.modDepthMs,
      modRateHz: spec.modRateHz,
      modRateSpread: spec.modRateSpread,
      modPhaseMode: spec.modPhaseMode,
      modSeed: spec.modSeed,
      modInterpolation: spec.modInterpolation,
      modulationSafetyPolicy: spec.modulationSafetyPolicy,
      modLineMask: spec.modLineMask,
      modSmoothCurve: spec.modSmoothCurve,
      perLineDepthMs: spec.perLineDepthMs,
      perLineRateHz: spec.perLineRateHz,
      perLinePhaseNorm: spec.perLinePhaseNorm,
      perLineSeeds: spec.perLineSeeds,
      customDelaysMs: spec.customDelaysMs,
      matrixA: spec.customMatrixA ?? undefined,
      matrixB: spec.customMatrixB ?? undefined,
      matrixC: spec.customMatrixC ?? undefined,
      matrixD: spec.customMatrixD ?? undefined,
    },
    sampleRate,
    memoryProfile,
  );

  const matrixADiagnostics = analyzeSquareMatrix(layout.matrixA);
  const matrixBDiagnostics = analyzeInjectionMatrix(layout.matrixB);
  const matrixCDiagnostics = analyzeExtractionMatrix(layout.matrixC);

  const warnings: string[] = [
    ...matrixADiagnostics.warnings,
    ...matrixBDiagnostics.warnings,
    ...matrixCDiagnostics.warnings,
  ];

  const { nodes, edges } = generateFdnCandidateVisualGraph(spec, { includeLimiter: false });
  const compiled = compileVisualGraph(nodes, edges, {}, {
    sampleRate,
    memoryProfile,
    temporalSemantics: 'causal_topological_v1',
  });

  const normalized = normalizeDspGraph(nodes, edges, {});
  const sysClassRaw = normalized.graph
    ? classifyDspSystem(normalized.graph, sampleRate, false, 'causal_topological_v1')
    : { classification: 'UNKNOWN' as ExtendedSystemClass };
  const systemClass: ExtendedSystemClass = sysClassRaw.classification;

  const computeEstimatedOpsPerSample = (rp: ResourcePlan): number =>
    rp.computationalCost.addSubOpsPerSample +
    rp.computationalCost.mulOpsPerSample +
    rp.computationalCost.matrixMulOpsPerSample +
    rp.computationalCost.interpolationsPerSample +
    rp.computationalCost.transcendentalOpsPerSample;

  if (!compiled.ok || !compiled.ir) {
    return {
      id: spec.id,
      label: spec.label,
      spec,
      layout,
      compiledOk: false,
      feasible: false,
      infeasibleReason: compiled.diagnostics.map((d) => d.message).join('; ') || 'COMPILATION_FAILED',
      systemClass,
      memoryProfile,
      monoFdnDelayBytes: layout.monoDelayBytes,
      stereoEquivalentFdnDelayBytes: layout.stereoEquivalentDelayBytes,
      monoSavingsBytes: layout.savingsBytes,
      delayMemoryBytes: layout.monoDelayBytes,
      totalDelayMemoryBytes: layout.monoDelayBytes,
      totalMemoryBytes: layout.monoDelayBytes,
      totalTypedArrayBytes: 0,
      opsPerSample: 0,
      mixingTimeMs: null,
      earlyNed100ms: null,
      meanLateNed: null,
      colorationPeriodicity: null,
      crestFactorDb: null,
      stereoDecorrelation: null,
      fastPath: 'unknown',
      matrixADiagnostics,
      matrixBDiagnostics,
      matrixCDiagnostics,
      stereoLab: null,
      decay: { t20Sec: null, t30Sec: null, edtSec: null, r2T30: null, validT30: false },
      mixing: null,
      coloration: null,
      energyFlowLines: [],
      stereoFdnMemory: null,
      faultCount: 0,
      nonFiniteCount: 0,
      irPeak: 0,
      warnings,
    };
  }

  const executor = createCausalExecutor();
  const prep = executor.prepare(compiled.ir, {
    enableParamSmoothing: false,
    telemetryMode: 'offline',
  });

  if (!prep.ok) {
    executor.dispose();
    return {
      id: spec.id,
      label: spec.label,
      spec,
      layout,
      compiledOk: false,
      feasible: false,
      infeasibleReason: prep.diagnostics.map((d) => d.message).join('; ') || 'EXECUTOR_PREPARE_FAILED',
      systemClass,
      memoryProfile,
      monoFdnDelayBytes: layout.monoDelayBytes,
      stereoEquivalentFdnDelayBytes: layout.stereoEquivalentDelayBytes,
      monoSavingsBytes: layout.savingsBytes,
      delayMemoryBytes: layout.monoDelayBytes,
      totalDelayMemoryBytes: layout.monoDelayBytes,
      totalMemoryBytes: layout.monoDelayBytes,
      totalTypedArrayBytes: 0,
      opsPerSample: computeEstimatedOpsPerSample(compiled.ir.resourcePlan),
      mixingTimeMs: null,
      earlyNed100ms: null,
      meanLateNed: null,
      colorationPeriodicity: null,
      crestFactorDb: null,
      stereoDecorrelation: null,
      fastPath: 'unknown',
      matrixADiagnostics,
      matrixBDiagnostics,
      matrixCDiagnostics,
      stereoLab: null,
      decay: { t20Sec: null, t30Sec: null, edtSec: null, r2T30: null, validT30: false },
      mixing: null,
      coloration: null,
      energyFlowLines: [],
      stereoFdnMemory: null,
      faultCount: 0,
      nonFiniteCount: 0,
      irPeak: 0,
      warnings,
    };
  }

  const memStats = executor.getMemoryStats();
  const opsPerSample = computeEstimatedOpsPerSample(compiled.ir.resourcePlan);
  const totalDelayMemoryBytes = memStats.delayBufferBytes;
  const totalTypedArrayBytes = memStats.totalTypedArrayBytes;

  let feasible = true;
  let infeasibleReason: string | null = null;
  if (
    typeof options.maxDelayBudgetBytes === 'number' &&
    totalDelayMemoryBytes > options.maxDelayBudgetBytes
  ) {
    feasible = false;
    infeasibleReason = `EXCEEDS_MEMORY_BUDGET (${totalDelayMemoryBytes} B > ${options.maxDelayBudgetBytes} B)`;
  }

  // Capture 2x2 impulse responses (hLL, hLR, hRL, hRR)
  const ir2x2 = captureStereo2x2ImpulseResponses(
    (inL, inR) => {
      executor.reset();
      const outL = new Float32Array(inL.length);
      const outR = new Float32Array(inR.length);
      executor.processBlock(inL, inR, outL, outR, inL.length);
      return { outL, outR };
    },
    sampleRate,
    irDurationSec,
  );

  // Capture Energy Flow telemetry on a fresh center-mono impulse run
  executor.reset();
  const nLen = ir2x2.lengthSamples;
  const centerImp = new Float32Array(nLen);
  centerImp[0] = Math.SQRT1_2;
  const centerOutL = new Float32Array(nLen);
  const centerOutR = new Float32Array(nLen);
  executor.processBlock(centerImp, centerImp, centerOutL, centerOutR, nLen);
  const diag = executor.getDiagnostics();
  const sfdnTel = diag.nodeTelemetry.find((nt) => nt.nodeType === 'stereoFdn');
  const energyFlowLines = sfdnTel?.stereoFdnLines ?? [];
  const stereoFdnMemory = sfdnTel?.stereoFdnMemory ?? null;

  // Optional independent uncorrelated stereo excitation check
  let independentStereoCorrelation: number | null = null;
  if (options.includeIndependentNoiseCheck !== false) {
    executor.reset();
    const burstSamples = Math.min(nLen, Math.round(sampleRate * 0.25));
    const noiseL = makeSeededNoise(burstSamples, spec.seed + 101);
    const noiseR = makeSeededNoise(burstSamples, spec.seed + 7919);
    const oL = new Float32Array(burstSamples);
    const oR = new Float32Array(burstSamples);
    executor.processBlock(noiseL, noiseR, oL, oR, burstSamples);
    let eL = 0, eR = 0, dot = 0;
    for (let i = 0; i < burstSamples; i++) {
      eL += oL[i] * oL[i];
      eR += oR[i] * oR[i];
      dot += oL[i] * oR[i];
    }
    if (eL > 1e-18 && eR > 1e-18) {
      independentStereoCorrelation = Number(Math.max(-1, Math.min(1, dot / Math.sqrt(eL * eR))).toFixed(5));
    }
  }

  executor.dispose();

  const stereoLab = analyzeTrueStereo2x2(ir2x2, {
    independentStereoCorrelation,
    simultaneousCenter: { outL: centerOutL, outR: centerOutR },
  });

  if (stereoLab.frequency2x2.isGloballyRank1Collapsed) {
    warnings.push('2x2 Stereo Transfer Matrix is globally Rank-1 collapsed (pseudo-stereo / mono bottleneck).');
  }
  if (stereoLab.monoCompatibility.cancellationWarning) {
    warnings.push(
      `Mono sum cancellation warning (${stereoLab.monoCompatibility.monoSumDropDb.toFixed(2)} dB drop).`,
    );
  }

  // Peak & multichannel acoustic metrics on real simultaneous center-mono response (L, R, Energy-Sum, Mid, Side)
  let irPeak = 0;
  for (let i = 0; i < nLen; i++) {
    const a = Math.max(Math.abs(centerOutL[i]), Math.abs(centerOutR[i]));
    if (a > irPeak) irPeak = a;
  }

  const mcDecay = analyzeMultichannelStereoDecay(centerOutL, centerOutR, sampleRate);
  const decayRes = mcDecay.stereoEnergy;
  const mixingL = evaluateGuardedMixingTime(centerOutL, sampleRate);
  const mixingR = evaluateGuardedMixingTime(centerOutR, sampleRate);
  const colorationL = evaluateColorationMetrics(centerOutL, sampleRate, systemClass);
  const colorationR = evaluateColorationMetrics(centerOutR, sampleRate, systemClass);

  // M3.4.0-G: Never silently collapse unilateral mixing or coloration as full stereo
  const mixingLValid = mixingL.mixingTimeMs !== null;
  const mixingRValid = mixingR.mixingTimeMs !== null;
  const mixingPartial = mixingLValid !== mixingRValid;
  if (mixingPartial) {
    warnings.push(
      `Unilateral mixing time detected (L=${mixingLValid ? `${mixingL.mixingTimeMs} ms` : 'INVALID'}, R=${mixingRValid ? `${mixingR.mixingTimeMs} ms` : 'INVALID'}); flagged mixingPartial=true.`,
    );
  }
  const mixing = mixingLValid ? mixingL : mixingR;

  const colLValid = colorationL.periodicityIndex !== null && colorationL.crestFactorDb !== null;
  const colRValid = colorationR.periodicityIndex !== null && colorationR.crestFactorDb !== null;
  const colorationPartial = colLValid !== colRValid;
  if (colorationPartial) {
    warnings.push('Unilateral coloration metric detected (only one stereo channel valid); flagged colorationPartial=true.');
  }
  const coloration = colLValid ? colorationL : colorationR;
  const stereoCrestFactorDb =
    colorationL.crestFactorDb !== null && colorationR.crestFactorDb !== null
      ? Number(Math.max(colorationL.crestFactorDb, colorationR.crestFactorDb).toFixed(3))
      : colorationL.crestFactorDb ?? colorationR.crestFactorDb;

  const stereoDecorrelation =
    stereoLab.zeroLagCorrelationFull !== null
      ? Number((1 - Math.abs(stereoLab.zeroLagCorrelationFull)).toFixed(5))
      : null;

  return {
    id: spec.id,
    label: spec.label,
    spec,
    layout,
    compiledOk: true,
    feasible,
    infeasibleReason,
    systemClass,
    memoryProfile,
    monoFdnDelayBytes: layout.monoDelayBytes,
    stereoEquivalentFdnDelayBytes: layout.stereoEquivalentDelayBytes,
    monoSavingsBytes: layout.savingsBytes,
    delayMemoryBytes: totalDelayMemoryBytes,
    totalDelayMemoryBytes,
    totalMemoryBytes: totalTypedArrayBytes,
    totalTypedArrayBytes,
    opsPerSample,
    mixingTimeMs:
      mixingLValid && mixingRValid
        ? Number(((mixingL.mixingTimeMs! + mixingR.mixingTimeMs!) * 0.5).toFixed(2))
        : mixing.mixingTimeMs,
    earlyNed100ms:
      mixingL.meanNed0to100ms !== null && mixingR.meanNed0to100ms !== null
        ? Number(((mixingL.meanNed0to100ms + mixingR.meanNed0to100ms) * 0.5).toFixed(4))
        : mixing.meanNed0to100ms,
    meanLateNed:
      mixingL.meanLateNed !== null && mixingR.meanLateNed !== null
        ? Number(((mixingL.meanLateNed + mixingR.meanLateNed) * 0.5).toFixed(4))
        : mixing.meanLateNed,
    colorationPeriodicity:
      colorationL.periodicityIndex !== null && colorationR.periodicityIndex !== null
        ? Number(Math.max(colorationL.periodicityIndex, colorationR.periodicityIndex).toFixed(5))
        : colorationL.periodicityIndex ?? colorationR.periodicityIndex,
    crestFactorDb: stereoCrestFactorDb,
    stereoDecorrelation,
    fastPath: stereoFdnMemory?.fastPath ?? 'dense',
    matrixADiagnostics,
    matrixBDiagnostics,
    matrixCDiagnostics,
    stereoLab,
    decay: {
      t20Sec: decayRes.t20.valid ? decayRes.t20.valueSec : null,
      t30Sec: decayRes.t30.valid ? decayRes.t30.valueSec : null,
      edtSec: decayRes.edt.valid ? decayRes.edt.valueSec : null,
      r2T30: decayRes.t30.valid ? decayRes.t30.rSquared : null,
      validT30: decayRes.t30.valid,
      t30LeftSec: mcDecay.left.t30.valid ? mcDecay.left.t30.valueSec : null,
      t30RightSec: mcDecay.right.t30.valid ? mcDecay.right.t30.valueSec : null,
      t30StereoEnergySec: mcDecay.stereoEnergy.t30.valid ? mcDecay.stereoEnergy.t30.valueSec : null,
      t30MidSec: mcDecay.mid.t30.valid ? mcDecay.mid.t30.valueSec : null,
      t30SideSec: mcDecay.side.t30.valid ? mcDecay.side.t30.valueSec : null,
      statusStereoEnergy: mcDecay.statusStereoEnergy,
      doubleSlopeRatio: mcDecay.doubleSlopeRatio,
    },
    mixing,
    mixingRight: mixingR,
    mixingPartial,
    coloration,
    colorationRight: colorationR,
    colorationPartial,
    captureDurationSec: irDurationSec,
    energyFlowLines,
    stereoFdnMemory,
    faultCount: diag.faultCount,
    nonFiniteCount: diag.nonFiniteCount,
    irPeak: Number(irPeak.toFixed(6)),
    warnings,
  };
}

/**
 * Evaluates a stereo-duplicated external FDN-4 reference built from legacy-style
 * `fdn4` + 4 stereo `delay` lines (each stereo delay allocates 2x Float32 buffers!)
 * so Equal-Memory experiments prove real memory savings honestly.
 */
function evaluateStereoDuplicatedFdn4Reference(
  budgetBytes: number,
  sampleRate: number,
  irDurationSec = 1.1,
): FdnEqualMemoryEntry {
  const budgetKiB = budgetBytes / 1024;
  // Minimum musically usable 4-line FDN delays (prime-oriented ~12..34 ms -> ~4400 samples total)
  // Stereo duplicated = 8 bytes/sample * sum(cap_i)
  const targetTotalSamplesPerCh = Math.floor((budgetBytes * 0.85) / 8);
  const perLineAvgMs = ((targetTotalSamplesPerCh / 4) / sampleRate) * 1000;
  // Clamp to honest minimum usable FDN delay span (6ms..16ms minimum so we don't fake 0.1ms delays)
  const minMs = Math.max(6.5, Math.min(22, perLineAvgMs * 0.65));
  const maxMs = Math.max(15.5, Math.min(58, perLineAvgMs * 1.35));
  const ratios = [0, 0.31, 0.67, 1.0];
  const delaysMs = ratios.map((r) => Number((minMs + (maxMs - minMs) * r).toFixed(2)));

  const nodes: VisualNodeLike[] = [
    { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: { type: 'audioIn', label: 'In', params: {}, inputs: 0, outputs: 1 } },
    {
      id: 'mat',
      type: 'fdn4',
      position: { x: 200, y: 0 },
      data: {
        type: 'fdn4',
        label: 'FDN4 Matrix',
        params: {
          decay: { value: 0.84 },
          matrix: {
            type: 'matrix',
            size: 4,
            value: [
              [0.5, 0.5, 0.5, 0.5],
              [0.5, -0.5, 0.5, -0.5],
              [0.5, 0.5, -0.5, -0.5],
              [0.5, -0.5, -0.5, 0.5],
            ],
          },
        },
        inputs: 4,
        outputs: 4,
      },
    },
    ...delaysMs.map((d, idx) => ({
      id: `d${idx + 1}`,
      type: 'delay' as const,
      position: { x: 400, y: idx * 80 },
      data: {
        type: 'delay',
        label: `Stereo Delay ${idx + 1}`,
        params: { delayMs: { value: d }, feedback: { value: 0 } },
        inputs: 2,
        outputs: 1,
      },
    })),
    {
      id: 'mix',
      type: 'mixer',
      position: { x: 600, y: 0 },
      data: {
        type: 'mixer',
        label: 'Sum',
        params: {
          gain1: { value: 0.5 },
          gain2: { value: 0.5 },
          gain3: { value: 0.5 },
          gain4: { value: 0.5 },
          masterGain: { value: 1.0 },
        },
        inputs: 4,
        outputs: 1,
      },
    },
    { id: 'out', type: 'audioOut', position: { x: 800, y: 0 }, data: { type: 'audioOut', label: 'Out', params: { gain: { value: 1 }, limiter: { value: 0 } }, inputs: 1, outputs: 0 } },
  ];

  const edges: VisualEdgeLike[] = [
    { id: 'e_in1', source: 'in', target: 'd1', sourceHandle: 'out-1', targetHandle: 'in-1' },
    { id: 'e_in2', source: 'in', target: 'd2', sourceHandle: 'out-1', targetHandle: 'in-1' },
    { id: 'e_in3', source: 'in', target: 'd3', sourceHandle: 'out-1', targetHandle: 'in-1' },
    { id: 'e_in4', source: 'in', target: 'd4', sourceHandle: 'out-1', targetHandle: 'in-1' },
    { id: 'e_d1m', source: 'd1', target: 'mat', sourceHandle: 'out-1', targetHandle: 'in-1' },
    { id: 'e_d2m', source: 'd2', target: 'mat', sourceHandle: 'out-1', targetHandle: 'in-2' },
    { id: 'e_d3m', source: 'd3', target: 'mat', sourceHandle: 'out-1', targetHandle: 'in-3' },
    { id: 'e_d4m', source: 'd4', target: 'mat', sourceHandle: 'out-1', targetHandle: 'in-4' },
    { id: 'e_m1d', source: 'mat', target: 'd1', sourceHandle: 'out-1', targetHandle: 'in-1' },
    { id: 'e_m2d', source: 'mat', target: 'd2', sourceHandle: 'out-2', targetHandle: 'in-1' },
    { id: 'e_m3d', source: 'mat', target: 'd3', sourceHandle: 'out-3', targetHandle: 'in-1' },
    { id: 'e_m4d', source: 'mat', target: 'd4', sourceHandle: 'out-4', targetHandle: 'in-1' },
    { id: 'e_d1o', source: 'd1', target: 'mix', sourceHandle: 'out-1', targetHandle: 'in-1' },
    { id: 'e_d2o', source: 'd2', target: 'mix', sourceHandle: 'out-1', targetHandle: 'in-2' },
    { id: 'e_d3o', source: 'd3', target: 'mix', sourceHandle: 'out-1', targetHandle: 'in-3' },
    { id: 'e_d4o', source: 'd4', target: 'mix', sourceHandle: 'out-1', targetHandle: 'in-4' },
    { id: 'e_mo', source: 'mix', target: 'out', sourceHandle: 'out-1', targetHandle: 'in-1' },
  ];

  const compiled = compileVisualGraph(nodes, edges, {}, {
    sampleRate,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const executor = createCausalExecutor();
  const prep = compiled.ok && compiled.ir ? executor.prepare(compiled.ir, { enableParamSmoothing: false }) : null;
  if (!compiled.ok || !compiled.ir || !prep?.ok) {
    executor.dispose();
    return {
      budgetKiB,
      budgetBytes,
      topologyId: `stereo_dup_fdn4_${budgetKiB}k`,
      topologyLabel: 'Stereo-Duplicated FDN-4 Reference',
      architectureKind: 'stereo_duplicated_fdn_reference',
      feasible: false,
      infeasibleReason: 'COMPILE_OR_PREPARE_FAILED',
      actualDelayMemoryBytes: 0,
      totalTypedArrayBytes: 0,
      budgetUtilizationRatio: 0,
      monoSavingsBytes: 0,
      evaluation: null,
      summary: {
        dimension: 4,
        matrixFamily: 'hadamard',
        t30Sec: null,
        mixingTimeMs: null,
        earlyNed100ms: null,
        meanLateNed: null,
        iaccFull: null,
        iaccLate: null,
        zeroLagCorrFull: null,
        stereoDecorrelation: null,
        rank1Collapsed: false,
        monoDropDb: null,
        periodicityIndex: null,
        opsPerSample: 0,
      },
    };
  }

  const memStats = executor.getMemoryStats();
  const actualDelayMemoryBytes = memStats.delayBufferBytes;
  const feasible = actualDelayMemoryBytes <= budgetBytes;
  const ir2x2 = captureStereo2x2ImpulseResponses(
    (inL, inR) => {
      executor.reset();
      const outL = new Float32Array(inL.length);
      const outR = new Float32Array(inR.length);
      executor.processBlock(inL, inR, outL, outR, inL.length);
      return { outL, outR };
    },
    sampleRate,
    irDurationSec,
  );
  executor.dispose();

  const stereoLab = analyzeTrueStereo2x2(ir2x2);
  const centerL = new Float32Array(ir2x2.lengthSamples);
  for (let i = 0; i < centerL.length; i++) {
    centerL[i] = (ir2x2.hLL[i] + ir2x2.hRL[i]) * Math.SQRT1_2;
  }
  const decay = analyzeSchroederDecay(centerL, sampleRate);
  const mixing = evaluateGuardedMixingTime(centerL, sampleRate);
  const col = evaluateColorationMetrics(centerL, sampleRate, 'LTI');
  const lateWin = stereoLab.windows.find((w) => w.label === 'adaptive_late');

  return {
    budgetKiB,
    budgetBytes,
    topologyId: `stereo_dup_fdn4_${budgetKiB}k`,
    topologyLabel: 'Stereo-Duplicated FDN-4 Reference',
    architectureKind: 'stereo_duplicated_fdn_reference',
    feasible,
    infeasibleReason: feasible
      ? null
      : `EXCEEDS_MEMORY_BUDGET (${actualDelayMemoryBytes} B > ${budgetBytes} B)`,
    actualDelayMemoryBytes,
    totalTypedArrayBytes: memStats.totalTypedArrayBytes,
    budgetUtilizationRatio: Number((actualDelayMemoryBytes / budgetBytes).toFixed(4)),
    monoSavingsBytes: 0,
    evaluation: null,
    summary: {
      dimension: 4,
      matrixFamily: 'hadamard',
      t30Sec: decay.t30.valid ? decay.t30.valueSec : null,
      mixingTimeMs: mixing.mixingTimeMs,
      earlyNed100ms: mixing.meanNed0to100ms,
      meanLateNed: mixing.meanLateNed,
      iaccFull: stereoLab.iaccFull,
      iaccLate: lateWin?.iacc ?? null,
      zeroLagCorrFull: stereoLab.zeroLagCorrelationFull,
      stereoDecorrelation:
        stereoLab.zeroLagCorrelationFull !== null
          ? Number((1 - Math.abs(stereoLab.zeroLagCorrelationFull)).toFixed(5))
          : null,
      rank1Collapsed: stereoLab.frequency2x2.isGloballyRank1Collapsed,
      monoDropDb: stereoLab.monoCompatibility.monoSumDropDb,
      periodicityIndex: col.periodicityIndex,
      opsPerSample:
        compiled.ir.resourcePlan.computationalCost.addSubOpsPerSample +
        compiled.ir.resourcePlan.computationalCost.mulOpsPerSample +
        compiled.ir.resourcePlan.computationalCost.matrixMulOpsPerSample +
        compiled.ir.resourcePlan.computationalCost.interpolationsPerSample +
        compiled.ir.resourcePlan.computationalCost.transcendentalOpsPerSample,
    },
  };
}

/**
 * M3.2.52 — Equal-Memory FDN Comparison across 16, 32, 64, 128, 256 KiB budgets.
 * Never silently mutates or mislabels infeasible candidates.
 */
export function runFdnEqualMemoryComparison(
  budgetsKiB: number[] = [16, 32, 64, 128, 256],
  sampleRate = 48000,
  options: { irDurationSec?: number } = {},
): FdnEqualMemoryComparisonReport {
  const irDurationSec = options.irDurationSec ?? 1.1;
  const entries: FdnEqualMemoryEntry[] = [];
  const paretoByBudgetKiB: Record<number, string[]> = {};

  for (const budgetKiB of budgetsKiB) {
    const budgetBytes = Math.round(budgetKiB * 1024);
    const totalMonoSamplesBudget = Math.floor((budgetBytes * 0.92) / 4);

    // Derive honest delay ranges that target the mono budget for N=4 and N=8
    const avg4Ms = ((totalMonoSamplesBudget / 4) / sampleRate) * 1000;
    const min4Ms = Math.max(7.0, Math.min(28, Number((avg4Ms * 0.62).toFixed(2))));
    const max4Ms = Math.max(min4Ms + 6.0, Math.min(82, Number((avg4Ms * 1.38).toFixed(2))));

    const avg8Ms = ((totalMonoSamplesBudget / 8) / sampleRate) * 1000;
    const min8Ms = Math.max(6.5, Math.min(22, Number((avg8Ms * 0.6).toFixed(2))));
    const max8Ms = Math.max(min8Ms + 5.0, Math.min(68, Number((avg8Ms * 1.4).toFixed(2))));

    // For FDN-4 + Input Diffuser, reserve ~30% of budget for stereo 3-stage input diffuser
    const diffFdnSamples = Math.floor((budgetBytes * 0.58) / 4);
    const avg4DiffMs = ((diffFdnSamples / 4) / sampleRate) * 1000;
    const min4DiffMs = Math.max(6.5, Math.min(20, Number((avg4DiffMs * 0.62).toFixed(2))));
    const max4DiffMs = Math.max(min4DiffMs + 5.0, Math.min(54, Number((avg4DiffMs * 1.38).toFixed(2))));

    const specs: Array<{
      arch: FdnEqualMemoryEntry['architectureKind'];
      spec: FdnDesignerSpec;
    }> = [
      {
        arch: 'mono_stereo_fdn',
        spec: {
          id: `fdn4_hadamard_${budgetKiB}k`,
          label: 'FDN-4 Mono Hadamard',
          sampleRate,
          memoryProfile: 'compact',
          dimension: 4,
          matrixFamily: 'hadamard',
          injectionFamily: 'dualColumnOrthogonal',
          extractionFamily: 'orthogonal',
          coupling: 'independent',
          delayStrategy: 'primeOriented',
          minDelayMs: min4Ms,
          maxDelayMs: max4Ms,
          feedbackGain: 0.84,
          damping: 0.16,
          seed: 1337,
        },
      },
      {
        arch: 'mono_stereo_fdn',
        spec: {
          id: `fdn4_householder_${budgetKiB}k`,
          label: 'FDN-4 Mono Householder',
          sampleRate,
          memoryProfile: 'compact',
          dimension: 4,
          matrixFamily: 'householder',
          injectionFamily: 'dualColumnOrthogonal',
          extractionFamily: 'orthogonal',
          coupling: 'independent',
          delayStrategy: 'primeOriented',
          minDelayMs: min4Ms,
          maxDelayMs: max4Ms,
          feedbackGain: 0.84,
          damping: 0.16,
          seed: 1337,
        },
      },
      {
        arch: 'mono_stereo_fdn',
        spec: {
          id: `fdn8_hadamard_${budgetKiB}k`,
          label: 'FDN-8 Mono Hadamard',
          sampleRate,
          memoryProfile: 'compact',
          dimension: 8,
          matrixFamily: 'hadamard',
          injectionFamily: 'dualColumnOrthogonal',
          extractionFamily: 'orthogonal',
          coupling: 'independent',
          delayStrategy: 'primeOriented',
          minDelayMs: min8Ms,
          maxDelayMs: max8Ms,
          feedbackGain: 0.82,
          damping: 0.18,
          seed: 2027,
        },
      },
      {
        arch: 'mono_stereo_fdn',
        spec: {
          id: `fdn8_sparse_${budgetKiB}k`,
          label: 'FDN-8 Mono Sparse Orthogonal',
          sampleRate,
          memoryProfile: 'compact',
          dimension: 8,
          matrixFamily: 'sparseOrthogonal',
          sparseMode: 'butterfly',
          injectionFamily: 'hadamardColumns',
          extractionFamily: 'alternatingSigns',
          coupling: 'sharedBasis',
          delayStrategy: 'primeOriented',
          minDelayMs: min8Ms,
          maxDelayMs: max8Ms,
          feedbackGain: 0.82,
          damping: 0.18,
          seed: 2029,
        },
      },
      {
        arch: 'mono_stereo_fdn_diffused',
        spec: {
          id: `fdn4_diffused_${budgetKiB}k`,
          label: 'FDN-4 Mono + Input Diffuser',
          sampleRate,
          memoryProfile: 'compact',
          dimension: 4,
          matrixFamily: 'hadamard',
          injectionFamily: 'dualColumnOrthogonal',
          extractionFamily: 'orthogonal',
          coupling: 'independent',
          delayStrategy: 'primeOriented',
          minDelayMs: min4DiffMs,
          maxDelayMs: max4DiffMs,
          feedbackGain: 0.84,
          damping: 0.16,
          seed: 3137,
          inputDiffuser: {
            enabled: true,
            stages: budgetKiB <= 16 ? 2 : 3,
            minDelayMs: 2.3,
            maxDelayMs: budgetKiB <= 16 ? 6.7 : 11.3,
            gain: 0.62,
            stereoSpread: 0.35,
          },
        },
      },
    ];

    const budgetFeasibleForPareto: ParetoCandidateMetrics[] = [];

    for (const item of specs) {
      const ev = evaluateFdnCandidate(item.spec, {
        irDurationSec,
        maxDelayBudgetBytes: budgetBytes,
        includeIndependentNoiseCheck: false,
      });
      const lateWin = ev.stereoLab?.windows.find((w) => w.label === 'adaptive_late');
      entries.push({
        budgetKiB,
        budgetBytes,
        topologyId: item.spec.id,
        topologyLabel: item.spec.label,
        architectureKind: item.arch,
        feasible: ev.feasible && ev.compiledOk,
        infeasibleReason: ev.infeasibleReason,
        actualDelayMemoryBytes: ev.totalDelayMemoryBytes,
        totalTypedArrayBytes: ev.totalTypedArrayBytes,
        budgetUtilizationRatio: Number((ev.totalDelayMemoryBytes / budgetBytes).toFixed(4)),
        monoSavingsBytes: ev.monoSavingsBytes,
        evaluation: ev,
        summary: {
          dimension: item.spec.dimension,
          matrixFamily: item.spec.matrixFamily,
          t30Sec: ev.decay.t30Sec,
          mixingTimeMs: ev.mixingTimeMs,
          earlyNed100ms: ev.earlyNed100ms,
          meanLateNed: ev.meanLateNed,
          iaccFull: ev.stereoLab?.iaccFull ?? null,
          iaccLate: lateWin?.iacc ?? null,
          zeroLagCorrFull: ev.stereoLab?.zeroLagCorrelationFull ?? null,
          stereoDecorrelation: ev.stereoDecorrelation ?? null,
          rank1Collapsed: ev.stereoLab?.frequency2x2.isGloballyRank1Collapsed ?? false,
          monoDropDb: ev.stereoLab?.monoCompatibility.monoSumDropDb ?? null,
          periodicityIndex: ev.colorationPeriodicity,
          opsPerSample: ev.opsPerSample,
        },
      });
      if (ev.feasible && ev.compiledOk) {
        budgetFeasibleForPareto.push(ev);
      }
    }

    // Add honest stereo-duplicated FDN-4 reference
    const stereoDup = evaluateStereoDuplicatedFdn4Reference(budgetBytes, sampleRate, irDurationSec);
    entries.push(stereoDup);
    if (stereoDup.feasible) {
      budgetFeasibleForPareto.push({
        id: stereoDup.topologyId,
        label: stereoDup.topologyLabel,
        mixingTimeMs: stereoDup.summary.mixingTimeMs,
        earlyNed100ms: stereoDup.summary.earlyNed100ms,
        meanLateNed: stereoDup.summary.meanLateNed,
        delayMemoryBytes: stereoDup.actualDelayMemoryBytes,
        totalMemoryBytes: stereoDup.totalTypedArrayBytes,
        opsPerSample: stereoDup.summary.opsPerSample,
        colorationPeriodicity: stereoDup.summary.periodicityIndex,
        crestFactorDb: null,
        stereoDecorrelation: stereoDup.summary.stereoDecorrelation,
      });
    }

    const pareto = computeParetoFront(budgetFeasibleForPareto, {
      includeStereoDecorrelation: true,
      missingMetricPolicy: 'exclude_invalid_from_dominance',
    });
    paretoByBudgetKiB[budgetKiB] = pareto.paretoFront.map((p) => p.id);
  }

  return {
    sampleRate,
    budgetsKiB,
    entries,
    paretoByBudgetKiB,
    notes: [
      'True Stereo FDN candidates use real single-channel mono delay buffers (4 bytes/sample/line).',
      'Stereo-Duplicated FDN-4 Reference uses stereo external delay buffers (8 bytes/sample/line) for honest equal-memory comparison.',
      'Any candidate whose actualDelayMemoryBytes exceeds budgetBytes is explicitly marked feasible: false and excluded from Pareto dominance.',
    ],
  };
}

/**
 * M3.2.36 — Bounded FDN Parameter Sweep with Pareto front & cooperative cancellation.
 */
export function runFdnParameterSweep(
  config: FdnParameterSweepConfig,
  onProgress?: (completed: number, total: number, label: string) => void,
  shouldCancel?: () => boolean,
): FdnParameterSweepResult {
  const t0 = performance.now();
  const maxPoints = Math.max(1, Math.min(48, Math.round(config.maxPoints ?? 24)));
  const specs: FdnDesignerSpec[] = [];
  const seed = config.seed ?? 1337;

  outer: for (const dim of config.dimensions) {
    for (const family of config.matrixFamilies) {
      for (const inj of config.injectionFamilies) {
        for (const ext of config.extractionFamilies) {
          for (const coup of config.couplings) {
            if (specs.length >= maxPoints) break outer;
            specs.push({
              id: `fdn${dim}_${family}_${inj}_${ext}_${coup}`,
              label: `FDN-${dim} | ${family} | ${inj}/${ext}`,
              sampleRate: config.sampleRate,
              memoryProfile: config.memoryProfile ?? 'compact',
              dimension: dim,
              matrixFamily: family,
              injectionFamily: inj,
              extractionFamily: ext,
              coupling: coup,
              delayStrategy: config.delayStrategy,
              minDelayMs: config.minDelayMs,
              maxDelayMs: config.maxDelayMs,
              feedbackGain: config.feedbackGain,
              damping: config.damping,
              seed,
            });
          }
        }
      }
    }
  }

  const candidates: FdnCandidateEvaluation[] = [];
  let cancelled = false;
  for (let i = 0; i < specs.length; i++) {
    if (shouldCancel?.()) {
      cancelled = true;
      break;
    }
    const ev = evaluateFdnCandidate(specs[i], {
      irDurationSec: config.irDurationSec ?? 0.9,
      includeIndependentNoiseCheck: false,
    });
    candidates.push(ev);
    onProgress?.(i + 1, specs.length, specs[i].label);
  }

  const pareto = computeParetoFront(
    candidates.filter((c) => c.feasible && c.compiledOk),
    {
      includeStereoDecorrelation: true,
      missingMetricPolicy: 'exclude_invalid_from_dominance',
    },
  );
  const t1 = performance.now();

  return {
    cancelled,
    completedCount: candidates.length,
    totalPlanned: specs.length,
    candidates,
    pareto,
    elapsedMs: Number((t1 - t0).toFixed(2)),
  };
}

export function exportFdnCandidatesToCsv(candidates: FdnCandidateEvaluation[]): string {
  const headers = [
    'id',
    'label',
    'dimension',
    'matrixFamily',
    'injectionFamily',
    'extractionFamily',
    'coupling',
    'monoFdnDelayBytes',
    'totalDelayMemoryBytes',
    'opsPerSample',
    't30Sec',
    'mixingTimeMs',
    'earlyNed100ms',
    'meanLateNed',
    'iaccFull',
    'zeroLagCorrFull',
    'rank1Collapsed',
    'monoDropDb',
    'periodicityIndex',
    'orthogonalityErrorA',
    'spectralRadiusA',
  ];
  const rows = candidates.map((c) => [
    c.id,
    `"${c.label.replace(/"/g, '""')}"`,
    c.spec.dimension,
    c.spec.matrixFamily,
    c.spec.injectionFamily,
    c.spec.extractionFamily,
    c.spec.coupling,
    c.monoFdnDelayBytes,
    c.totalDelayMemoryBytes,
    c.opsPerSample,
    c.decay.t30Sec ?? '',
    c.mixingTimeMs ?? '',
    c.earlyNed100ms ?? '',
    c.meanLateNed ?? '',
    c.stereoLab?.iaccFull ?? '',
    c.stereoLab?.zeroLagCorrelationFull ?? '',
    c.stereoLab?.frequency2x2.isGloballyRank1Collapsed ?? '',
    c.stereoLab?.monoCompatibility.monoSumDropDb ?? '',
    c.colorationPeriodicity ?? '',
    c.matrixADiagnostics.orthogonalityErrorFrob,
    c.matrixADiagnostics.spectralRadiusEstimate,
  ]);
  return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
}

/**
 * Graph IR v2 -> Flat Prepared Execution Plan — Candles M2.2
 *
 * Strictly validates untrusted Graph IRs via `validateGraphIRForExecution()` before
 * allocating ANY memory or building instructions. Resolves all slot IDs, port bindings,
 * parameters, matrices, safe math ASTs, routing transfers, and circular buffers into
 * dense integer-indexed flat typed arrays so the hot loop performs ZERO string lookups,
 * ZERO map/object allocations, and ZERO dynamic code execution.
 */

import {
  CausalityAssumption,
  CompilerDiagnostic,
  createCompilerDiagnostic,
  GraphIR,
  IROperation,
  ParameterSlot,
  validateGraphIRForExecution,
} from '../../compiler';
import { DspNodeType } from '../../contract/types';
import { computeDiffuserBankLayout, computeNestedAllpassLayout } from '../../diffusion/nodeLayout';
import { createFeedbackMatrixApplicator } from '../../fdn/matrix/feedbackMatrices';
import {
  FdnDimension,
  FeedbackMatrixApplicator,
  RectangularMatrixData,
} from '../../fdn/matrix/types';
import {
  ABSORPTION_MODE_INDEX,
  ABSORPTION_TOPOLOGY_INDEX,
  AbsorptionModeName,
  AbsorptionTopologyName,
  resolveStereoFdnLayout,
} from '../../fdn/topology/stereoFdnLayout';
import {
  AbsorptionStabilityClass,
  analyzeAbsorptionStability,
  computePerLineBroadbandGain,
  designFdnAbsorption,
  FreezeEligibilityStatus,
  rt60ToDissipationRate,
} from '../../absorption';
import {
  writeBiquadHighShelfInto,
  writeBiquadLowShelfInto,
  writeFirstOrderShelfInto,
  writeOnePoleAbsorptionInto,
} from '../../absorption/shelving';
import type { StereoFdnExtractionTapPosition } from '../../fdn/analysis/transferMatrix';
import {
  getInterpolatorSpec,
  FractionalDelayInterpolator,
} from '../../primitives/fractionalDelay';
import {
  initSmoothRandomLineState,
  SMOOTH_RANDOM_CURVE_INDEX,
} from '../../modulation/smoothRandom';
import type {
  ModulationFreezePolicy,
  ModulationModeName,
} from '../../modulation/types';
import { MemoryProfile } from '../../memory/bufferPolicy';
import { computeBiquadCoeffsInto, computeOnePoleHpfAlpha, computeOnePoleLpfAlpha } from '../../primitives/filters';
import { DelayInterpolationMode } from '../../primitives/interpolation';
import { ClassifiedMatrix, classifyFlatMatrixExact } from '../../primitives/matrices';
import {
  clampVal,
  computeNyquistSafeCutoff,
  computeSmoothingCoeff,
  DSP_POLICY,
  DSP_PRECISION_POLICY,
} from '../../primitives/numericalPolicy';
import { SafeMathAstNode } from '../../primitives/safeMathExpr';
import {
  DEFAULT_EXECUTOR_MEMORY_LIMITS,
  EXECUTOR_STATE_LAYOUT_VERSION,
  ExecutorOptions,
  ExecutorTelemetryMode,
  MemoryBudgetLimits,
  MemoryPreflightEstimate,
  PreparedPlanSummary,
} from '../contract/executorTypes';

export enum InstructionOpcode {
  IO_INPUT = 0,
  IO_OUTPUT = 1,
  ROUTE_SIGNAL = 2,
  READ_STATE = 3,
  COMPUTE = 4,
  WRITE_STATE = 5,
}

export interface CompiledRoutePlan {
  outSlot: number;
  isControlPort: boolean;
  count: number;
  srcSlots: Int32Array;
  /** 0=both, 1=l, 2=r, 3=mono_sum */
  srcChannelCodes: Uint8Array;
  /** 0=both, 1=l, 2=r */
  dstChannelCodes: Uint8Array;
}

export interface NodeDelayBufferRuntime {
  nodeIdx: number;
  nodeId: string;
  nodeType: DspNodeType;
  /** Real allocated channel count: 1 for mono delay storage (stereoFdn), 2 for stereo delay nodes */
  channels: 1 | 2;
  bufferL: Float32Array;
  bufferR: Float32Array;
  capacitySamples: number;
  ptr: number;
  requestedDelayMs: number;
  modulationMarginMs: number;
}

export interface StereoFdnRuntimeData {
  dimension: FdnDimension;
  applicator: FeedbackMatrixApplicator;
  fastPathName: string;
  /** Rectangular B (N x 2) flattened row-major */
  matB: Float64Array;
  /** Rectangular C (2 x N) flattened row-major */
  matC: Float64Array;
  /** Direct D (2 x 2) flattened row-major */
  matD: Float64Array;
  hasCustomD: boolean;
  /** Sub-buffer byte/sample offsets inside the single mono Float32Array */
  lineOffsets: Int32Array;
  lineCaps: Int32Array;
  lineDelays: Int32Array;
  linePtrs: Int32Array;
  delaysMs: Float64Array;
  /** Zero-alloc subarray views into node state.f64 ([16..16+N] and [24..24+N]) */
  rView: Float64Array;
  aOutView: Float64Array;
  /** Per-line Energy Flow telemetry */
  linePeak: Float64Array;
  lineSumSq: Float64Array;
  lineFaults: Int32Array;
  /** M3.3.0-G: O(1) incremental active-window stored energy per line (resynced periodically) */
  lineStoredEnergy: Float64Array;
  rawDelayed: Float64Array;
  energyResyncCountdown: number;
  monoDelayBytes: number;
  stereoEquivalentDelayBytes: number;
  savingsBytes: number;
  /** M3.3: Per-line internal loop absorption runtime state (ZERO transcendentals in steady loop) */
  absorptionModeIndex: number; // 0=legacy, 1=broadband, 2=dualBand, 3=threeBand
  absorptionModeName: AbsorptionModeName;
  absorptionTopologyIndex: number; // 0=firstOrderShelf, 1=biquadShelf, 2=onePole
  absorptionTopologyName: AbsorptionTopologyName;
  sectionCount: 0 | 1 | 2;
  absG: Float64Array;
  s1_b0: Float64Array;
  s1_b1: Float64Array;
  s1_b2: Float64Array;
  s1_a1: Float64Array;
  s1_a2: Float64Array;
  s2_b0: Float64Array;
  s2_b1: Float64Array;
  s2_b2: Float64Array;
  s2_a1: Float64Array;
  s2_a2: Float64Array;
  s1_z1: Float64Array;
  s1_z2: Float64Array;
  s2_z1: Float64Array;
  s2_z2: Float64Array;
  /** M3.3.0-F: Explicit Freeze eligibility & loop stability classification */
  freezeEligibility: FreezeEligibilityStatus;
  freezePolicyReason: string;
  stabilityClass: AbsorptionStabilityClass;
  sufficientDissipationBound: number;
  /** M3.4.0-A/B/D: Pre-computed provable matrix bounds & tap convention for O(1) runtime guard */
  sigmaMaxAUpperBound: number;
  spectralRadiusA: number;
  minLineDelaySamples: number;
  minAllocatedHeadroomSamples: number;
  minCausalMarginSamples: number;
  extractionTapPosition: StereoFdnExtractionTapPosition;
  /** M3.4.0-E: Bounded O(1)-per-sample distributed Energy Flow resync cursors & read RMS */
  resyncLineIdx: number;
  resyncSamplePos: number;
  resyncLineAccum: number;
  lineReadSumSq: Float64Array;
  /** M3.3.29: Coherent dissipation-rate smoothing for absorption hot-updates (control-rate sub-blocks) */
  absUpdateStride: number;
  absUpdateCountdown: number;
  absSmoothingActive: number;
  absSmoothCoeff: number;
  smoothGammaMid: number;
  targetGammaMid: number;
  smoothHfRatio: number;
  targetHfRatio: number;
  smoothLfRatio: number;
  targetLfRatio: number;
  smoothLfHz: number;
  targetLfHz: number;
  smoothHfHz: number;
  targetHfHz: number;
  /** M3.4: Contiguous SoA modulation runtime state (0-length TypedArrays when static for 0 byte overhead) */
  modEnabled: number;
  modIsStaticFastPath: number;
  modModeIndex: number; // 0=none, 1=sine, 2=multiRateSine, 3=smoothRandom
  modModeName: ModulationModeName;
  modInterpIndex: number; // 0=integer, 1=linear, 2=cubic, 3=allpassExperimental
  modInterpName: FractionalDelayInterpolator;
  modSmoothCurveIndex: number;
  modFreezePolicy: ModulationFreezePolicy;
  modFreezeRampingToStatic: number;
  modBaseRateHz: number;
  modBaseDepthMs: number;
  modRateSpread: number;
  modDepthSmoothCoeff: number;
  modLineActive: Uint8Array;
  modPhase: Float64Array;
  modInitialPhaseNorm: Float64Array;
  modPhaseInc: Float64Array;
  modDepthTargetSamples: Float64Array;
  modDepthCurrSamples: Float64Array;
  modInitialDepthSamples: Float64Array;
  modLineDepthRatios: Float64Array;
  modLineRateMultipliers: Float64Array;
  modLineSeeds: Uint32Array;
  modPrngState: Uint32Array;
  modStartVal: Float64Array;
  modTargetVal: Float64Array;
  modStepPos: Float64Array;
  modStepInc: Float64Array;
  modAllpassXPrev: Float64Array;
  modAllpassYPrev: Float64Array;
  modInstDelaySamples: Float64Array;
  modLineMinCausal: Float64Array;
  modLineMaxDelay: Float64Array;
}

/**
 * Resets all M3.4 per-line modulation state deterministically to its exact t = 0 trajectory
 * (used at preparePlan, reset, panic, and fault recovery — ZERO Math.random()).
 */
export function resetStereoFdnModulationState(
  sfdn: StereoFdnRuntimeData,
  sampleRate: number,
): void {
  const dim = sfdn.dimension;
  sfdn.modFreezeRampingToStatic = 0;
  if (sfdn.modEnabled === 0 || sfdn.modPhase.length < dim) {
    sfdn.modIsStaticFastPath = 1;
    return;
  }
  const invSr = 1.0 / Math.max(8000, sampleRate);
  let anyActive = false;
  for (let i = 0; i < dim; i++) {
    const p0 = sfdn.modInitialPhaseNorm[i];
    sfdn.modPhase[i] = p0;
    const rateHz = sfdn.modBaseRateHz * sfdn.modLineRateMultipliers[i];
    sfdn.modPhaseInc[i] = rateHz * invSr;
    sfdn.modStepInc[i] = rateHz * invSr;
    const d0 = sfdn.modInitialDepthSamples[i];
    sfdn.modDepthTargetSamples[i] = d0;
    sfdn.modDepthCurrSamples[i] = d0;
    sfdn.modInstDelaySamples[i] = sfdn.lineDelays[i];
    sfdn.modAllpassXPrev[i] = 0;
    sfdn.modAllpassYPrev[i] = 0;
    if (sfdn.modModeIndex === 3) {
      initSmoothRandomLineState(
        sfdn.modPrngState,
        sfdn.modStartVal,
        sfdn.modTargetVal,
        sfdn.modStepPos,
        i,
        sfdn.modLineSeeds[i],
        p0,
      );
    }
    if (sfdn.modLineActive[i] === 1 && d0 > 0) {
      anyActive = true;
    }
  }
  sfdn.modIsStaticFastPath = anyActive ? 0 : 1;
}

export interface NodeStateRuntime {
  nodeIdx: number;
  nodeId: string;
  nodeType: DspNodeType;
  /** Scalar float64 state registers (filters, phases, envelopes, cached coeffs, etc.) */
  f64: Float64Array;
  /** Integer cursor/flag state registers (vizPtr, ping flags/timers, etc.) */
  i32: Int32Array;
  /** Optional 1024-sample probe buffer for oscilloscope/spectrum */
  vizBuffer: Float32Array | null;
  initialValuePolicy: 'zeroed_deterministic' | 'pitchshift_phase_0_25' | 'chorus_triphase';
}

export interface NodeRuntimeParam {
  name: string;
  slotId: string;
  valueKind: 'scalar' | 'matrix' | 'expression' | 'number_array';
  smoothingMs: number;
  smoothCoeff: number;
  cvSlot: number; // -1 if disconnected
  /** Index inside node's paramTarget / paramCurr / paramSmoothActive arrays */
  localIdx: number;
}

export interface NodeRuntimeDescriptor {
  nodeIdx: number;
  nodeId: string;
  nodeType: DspNodeType;
  bypassed: boolean;
  supportsStateSplit: boolean;
  hasDirectCompute: boolean;
  params: NodeRuntimeParam[];
  paramIndexByName: Record<string, number>;
  paramTargets: Float64Array;
  paramCurr: Float64Array;
  paramSmoothCoeffs: Float64Array;
  paramSmoothActive: Uint8Array;
  hasActiveSmoothing: number; // 0 or 1
  /** Fixed fast parameter slot lookup indices by common role (-1 if unused) */
  pDelayMs: number;
  pFeedback: number;
  pDamping: number;
  pGain: number;
  pCutoff: number;
  pFilterType: number;
  pFreq: number;
  pQ: number;
  pDecay: number;
  pSemitones: number;
  pWindowMs: number;
  pMix: number;
  pRate: number;
  pDepth: number;
  pStereoPhase: number;
  pDrive: number;
  pThreshold: number;
  pMode: number;
  pAttack: number;
  pRelease: number;
  pWidth: number;
  pPan: number;
  pValue: number;
  pMinVal: number;
  pMaxVal: number;
  pMasterGain: number;
  pGain1: number;
  pGain2: number;
  pGain3: number;
  pGain4: number;
  pT1: number;
  pG1: number;
  pT2: number;
  pG2: number;
  pT3: number;
  pG3: number;
  pT4: number;
  pG4: number;
  pLimiter: number;
  /** M3.1 causal diffusion fast param indices */
  pStages: number;
  pStrategy: number;
  pMinDelayMs: number;
  pMaxDelayMs: number;
  pPattern: number;
  pSeed: number;
  pStereoSpread: number;
  pLevels: number;
  pOuterDelayMs: number;
  pOuterGain: number;
  pMidDelayMs: number;
  pMidGain: number;
  pInnerDelayMs: number;
  pInnerGain: number;
  pModRateHz: number;
  pModDepthMs: number;
  pStereoPhaseDeg: number;
  pInterpMode: number;
  pAngleDeg: number;
  /** M3.2 True Stereo FDN fast param indices */
  pFeedbackGain: number;
  pDryMix: number;
  pWetMix: number;
  pFreeze: number;
  /** M3.3 Absorption fast param indices */
  pSizeScale: number;
  pAbsorptionMode: number;
  pAbsorptionTopology: number;
  pRt60Sec: number;
  pHfDecayRatio: number;
  pLfDecayRatio: number;
  pLfCrossoverHz: number;
  pHfCrossoverHz: number;
  /** M3.4 Modulation fast param indices */
  pModulationEnabled: number;
  pModulationMode: number;
  pModRateSpread: number;
  pModPhaseMode: number;
  pModSeed: number;
  pModInterpolation: number;
  pModulationSafetyPolicy: number;
  pModLineMask: number;
  pModSmoothCurve: number;
  /** Fixed CV signal slot indices by role (-1 if unconnected) */
  cvDelayMs: number;
  cvFeedback: number;
  cvDamping: number;
  cvGain: number;
  cvCutoff: number;
  cvFreq: number;
  cvQ: number;
  cvDecay: number;
  cvSemitones: number;
  cvWindowMs: number;
  cvMix: number;
  cvRate: number;
  cvDepth: number;
  cvStereoPhase: number;
  cvDrive: number;
  cvThreshold: number;
  cvAttack: number;
  cvRelease: number;
  cvWidth: number;
  cvPan: number;
  cvValue: number;
  cvMinVal: number;
  cvMaxVal: number;
  cvMasterGain: number;
  cvGain1: number;
  cvGain2: number;
  cvGain3: number;
  cvGain4: number;
  cvT1: number;
  cvG1: number;
  cvT2: number;
  cvG2: number;
  cvT3: number;
  cvG3: number;
  cvT4: number;
  cvG4: number;
  cvOuterGain: number;
  cvMidGain: number;
  cvInnerGain: number;
  cvModRateHz: number;
  cvModDepthMs: number;
  cvAngleDeg: number;
  cvFeedbackGain: number;
  cvDryMix: number;
  cvWetMix: number;
  /** Pre-classified FDN matrix (fdn4/fdn8 only) */
  matrix: ClassifiedMatrix | null;
  /** Pre-compiled True Stereo FDN mono delay & matrix runtime (stereoFdn only) */
  stereoFdn: StereoFdnRuntimeData | null;
  /** Pre-compiled safe math AST (math only) */
  mathAst: SafeMathAstNode | null;
  /** Whether filter coefficients need per-sample recomputation due to CV/mod input */
  isFilterDynamic: boolean;
  /** Linked state & buffer runtime indices (-1 if none) */
  stateIdx: number;
  bufferIdx: number;
  /** Recorded causality assumptions for this node */
  assumptions: CausalityAssumption[];
  /** Internal energy/peak telemetry counters */
  telPeak: number;
  telSumSq: number;
  telSumSqL: number;
  telSumSqR: number;
  telSampleCount: number;
  telWindowAccum: number;
  telWindowSamples: number;
  telLastWindowEnergy: number;
  telPrevWindowEnergy: number;
  telExcessiveAmplitudeCount: number;
  telNonFiniteCount: number;
  telRecoveryCount: number;
  /** Number of logical outputs tracked per sample (4 for fdn4, 8 for fdn8, 1 otherwise) */
  outCount: number;
  /** Per-output peak/energy telemetry for multi-output nodes (fdn4/fdn8) */
  outTelPeak: Float64Array | null;
  outTelSumSqL: Float64Array | null;
  outTelSumSqR: Float64Array | null;
}

export interface CompiledInstruction {
  step: number;
  opId: string;
  opcode: InstructionOpcode;
  nodeIdx: number;
  nodeType: DspNodeType;
  bypassed: boolean;
  /** For fdn4/fdn8 per-row compute (0..7), otherwise -1 */
  fdnRow: number;
  /** Primary output signal slot (-1 if none) */
  outSlot: number;
  /** Primary audio input signal slot (-1 if disconnected) */
  inPrimarySlot: number;
  /** Secondary/modulation audio input slot (in-2), -1 if disconnected */
  inModSlot: number;
  /** Internal delayed tap slot for split READ->COMPUTE->WRITE nodes (-1 if none) */
  delayedSlot: number;
  /** Multi-input slots (mixer in-1..4, math in-1..4, fdn in-1..8); -1 if disconnected */
  multiInSlots: Int32Array;
  /** All connected input signal slots read by this instruction (for diagnosticMode verification) */
  readSignalSlots: Int32Array;
  /** Routing plan when opcode === ROUTE_SIGNAL */
  routePlan: CompiledRoutePlan | null;
  /** Whether this instruction produces a node output that contributes to telemetry */
  isTelemetryOutput: boolean;
  /** Whether this instruction is the last output of a node in a sample (advances sample/window counter once) */
  isTelemetryAnchor: boolean;
}

export interface PreparedExecutionPlan {
  ir: GraphIR;
  sampleRate: number;
  invSr: number;
  srMs: number;
  nyquistSafe: number;
  memoryProfile: MemoryProfile;
  interpolationMode: DelayInterpolationMode;
  enableParamSmoothing: boolean;
  diagnosticMode: boolean;
  telemetryMode: ExecutorTelemetryMode;
  telemetryWindowSamples: number;
  /** Flat stereo signal slot storage: slot k -> [k*2] (L), [k*2+1] (R) */
  signalSlotCount: number;
  signalStorage: Float64Array;
  signalSlotIds: string[];
  /** Flat runtime tables */
  nodes: NodeRuntimeDescriptor[];
  nodeIndexById: Map<string, number>;
  states: NodeStateRuntime[];
  buffers: NodeDelayBufferRuntime[];
  instructions: CompiledInstruction[];
  /** Indices of audioFile nodes requiring external PCM assets */
  audioFileNodeIds: string[];
  stateLayoutVersion: number;
  memoryBudgetBytes: number | null;
  memoryLimits: MemoryBudgetLimits;
  preflightEstimate: MemoryPreflightEstimate;
  /** Memory accounting */
  signalStorageBytes: number;
  parameterStorageBytes: number;
  scalarStateBytes: number;
  delayBufferBytes: number;
  diagnosticBufferBytes: number;
  totalTypedArrayBytes: number;
  summary: PreparedPlanSummary;
}

export interface PreparePlanResult {
  ok: boolean;
  plan: PreparedExecutionPlan | null;
  diagnostics: CompilerDiagnostic[];
  preflight?: MemoryPreflightEstimate;
}

export function initNodeStateValues(st: NodeStateRuntime): void {
  st.f64.fill(0);
  st.i32.fill(0);
  if (st.vizBuffer) st.vizBuffer.fill(0);

  if (st.initialValuePolicy === 'pitchshift_phase_0_25') {
    st.f64[0] = 0.25; // phase
  } else if (st.initialValuePolicy === 'chorus_triphase') {
    st.f64[0] = 0; // phase1
    st.f64[1] = Math.PI / 2; // phase2
    st.f64[2] = Math.PI; // phase3
  } else if (st.nodeType === 'latency') {
    st.f64[0] = -1; // lastMeasuredMs
  }
}

export function recomputeNodeCachedCoeffs(
  node: NodeRuntimeDescriptor,
  state: NodeStateRuntime | null,
  sampleRate: number,
): void {
  if (!state) return;
  const f = state.f64;
  const t = node.nodeType;
  const getP = (idx: number, defVal: number) => (idx >= 0 ? node.paramCurr[idx] : defVal);

  if (t === 'lpf') {
    const cutoff = getP(node.pCutoff, 5000);
    f[2] = computeOnePoleLpfAlpha(cutoff, sampleRate);
    f[3] = cutoff;
  } else if (t === 'hpf') {
    const cutoff = getP(node.pCutoff, 100);
    f[4] = computeOnePoleHpfAlpha(cutoff, sampleRate);
    f[5] = cutoff;
  } else if (t === 'damping') {
    const cutoff = getP(node.pCutoff, 5000);
    const ftype = Math.round(getP(node.pFilterType, 0));
    state.i32[0] = ftype;
    f[4] = ftype === 0 ? computeOnePoleLpfAlpha(cutoff, sampleRate) : computeOnePoleHpfAlpha(cutoff, sampleRate);
    f[5] = cutoff;
  } else if (t === 'biquad') {
    const ftype = Math.round(getP(node.pFilterType, 0));
    const freq = getP(node.pFreq, 1000);
    const q = getP(node.pQ, 0.707);
    const gain = getP(node.pGain, 0);
    computeBiquadCoeffsInto(f, 8, ftype, freq, q, gain, sampleRate);
  } else if (t === 'envelope') {
    const attMs = clampVal(getP(node.pAttack, 10), 0.1, 5000);
    const relMs = clampVal(getP(node.pRelease, 100), 0.1, 10000);
    const srMs = sampleRate * 0.001;
    f[1] = Math.exp(-1.0 / (attMs * srMs));
    f[2] = Math.exp(-1.0 / (relMs * srMs));
  } else if (t === 'pitchShift') {
    const semi = clampVal(getP(node.pSemitones, 12), DSP_POLICY.pitchSemitones[0], DSP_POLICY.pitchSemitones[1]);
    const winMs = clampVal(getP(node.pWindowMs, 50), DSP_POLICY.pitchWindowMs[0], DSP_POLICY.pitchWindowMs[1]);
    const ratio = Math.pow(2, semi / 12.0);
    const winSamp = Math.max(4, winMs * 0.001 * sampleRate);
    f[1] = winSamp;
    f[2] = (1.0 - ratio) / winSamp;
  } else if (t === 'clamp') {
    f[1] = 1.0 - Math.exp(-1.0 / (0.002 * sampleRate)); // ~2ms attack
    f[2] = 1.0 - Math.exp(-1.0 / (0.04 * sampleRate));  // ~40ms release
  } else if (t === 'diffuserBank') {
    const layout = computeDiffuserBankLayout(
      {
        stages: getP(node.pStages, 4),
        strategy: getP(node.pStrategy, 2),
        minDelayMs: getP(node.pMinDelayMs, 3.2),
        maxDelayMs: getP(node.pMaxDelayMs, 18.5),
        pattern: getP(node.pPattern, 2),
        seed: getP(node.pSeed, 1337),
        stereoSpread: getP(node.pStereoSpread, 0),
      },
      sampleRate,
    );
    const i32 = state.i32;
    i32[40] = layout.stages;
    for (let k = 0; k < layout.stages; k++) {
      i32[k] = layout.stageOffsets[k];
      i32[8 + k] = layout.stageLenL[k];
      i32[16 + k] = layout.stageLenR[k];
      f[k] = layout.stageMults[k];
    }
  } else if (t === 'nestedAllpass') {
    const layout = computeNestedAllpassLayout(
      {
        levels: getP(node.pLevels, 2),
        outerDelayMs: getP(node.pOuterDelayMs, 14.3),
        midDelayMs: getP(node.pMidDelayMs, 7.7),
        innerDelayMs: getP(node.pInnerDelayMs, 4.1),
      },
      sampleRate,
    );
    const i32 = state.i32;
    i32[0] = layout.levels;
    i32[1] = layout.offOut;
    i32[2] = layout.lenOut;
    i32[4] = layout.offMid;
    i32[5] = layout.lenMid;
    i32[7] = layout.offIn;
    i32[8] = layout.lenIn;
  } else if (t === 'stereoFdn' && node.stereoFdn && node.stereoFdn.absorptionModeIndex >= 1) {
    const sfdn = node.stereoFdn;
    const rt60 = clampVal(getP(node.pRt60Sec, 2.0), 0.05, 60);
    const hfRatio = clampVal(getP(node.pHfDecayRatio, 0.55), 0.05, 2.0);
    const lfRatio = clampVal(getP(node.pLfDecayRatio, 1.1), 0.1, 2.5);
    const lfHz = clampVal(getP(node.pLfCrossoverHz, 250), 40, 2000);
    const hfHz = clampVal(getP(node.pHfCrossoverHz, 3500), 500, sampleRate * 0.45);
    sfdn.smoothGammaMid = rt60ToDissipationRate(rt60);
    sfdn.targetGammaMid = sfdn.smoothGammaMid;
    sfdn.smoothHfRatio = hfRatio;
    sfdn.targetHfRatio = hfRatio;
    sfdn.smoothLfRatio = lfRatio;
    sfdn.targetLfRatio = lfRatio;
    sfdn.smoothLfHz = lfHz;
    sfdn.targetLfHz = lfHz;
    sfdn.smoothHfHz = hfHz;
    sfdn.targetHfHz = hfHz;
    sfdn.absSmoothingActive = 0;
    sfdn.absUpdateCountdown = sfdn.absUpdateStride;
    recomputeStereoFdnAbsorptionCoeffs(sfdn, sampleRate, rt60, hfRatio, lfRatio, lfHz, hfHz);
  }
}

/**
 * Updates pre-allocated Float64Array per-line absorption coefficients in-place from
 * effective loop delays `sfdn.lineDelays` (NEVER buffer capacity!).
 * Called ONLY during plan preparation, parameter updates, or active control-rate smoothing sub-blocks
 * — NEVER in steady-state per-sample audio execution.
 */
export function recomputeStereoFdnAbsorptionCoeffs(
  sfdn: StereoFdnRuntimeData,
  sampleRate: number,
  rt60Sec: number,
  hfDecayRatio: number,
  lfDecayRatio: number,
  lfCrossoverHz: number,
  hfCrossoverHz: number,
): void {
  const modeIdx = sfdn.absorptionModeIndex;
  if (modeIdx === 0) {
    sfdn.sectionCount = 0;
    return;
  }
  const dim = sfdn.dimension;
  const sr = Math.max(8000, sampleRate);
  const tMid = Math.max(0.05, Math.min(60, rt60Sec));
  const tHf = Math.max(0.03, Math.min(60, tMid * Math.max(0.05, Math.min(2.0, hfDecayRatio))));
  const tLf = Math.max(0.05, Math.min(60, tMid * Math.max(0.1, Math.min(2.5, lfDecayRatio))));
  const fcHf = Math.max(500, Math.min(sr * 0.45, hfCrossoverHz));
  const fcLf = Math.max(40, Math.min(fcHf * 0.55, lfCrossoverHz));
  const topo = sfdn.absorptionTopologyIndex; // 0=firstOrderShelf, 1=biquadShelf, 2=onePole

  if (modeIdx === 1) {
    sfdn.sectionCount = 0;
    for (let i = 0; i < dim; i++) {
      sfdn.absG[i] = computePerLineBroadbandGain(sfdn.lineDelays[i], sr, tMid);
    }
    return;
  }

  if (modeIdx === 2) {
    sfdn.sectionCount = 1;
    for (let i = 0; i < dim; i++) {
      const m = sfdn.lineDelays[i];
      const gDc = computePerLineBroadbandGain(m, sr, tMid);
      const gNyq = computePerLineBroadbandGain(m, sr, tHf);
      sfdn.absG[i] = gDc;
      if (topo === 1) {
        writeBiquadHighShelfInto(
          sfdn.s1_b0,
          sfdn.s1_b1,
          sfdn.s1_b2,
          sfdn.s1_a1,
          sfdn.s1_a2,
          i,
          gDc,
          gNyq,
          fcHf,
          sr,
        );
      } else if (topo === 2) {
        writeOnePoleAbsorptionInto(
          sfdn.s1_b0,
          sfdn.s1_b1,
          sfdn.s1_b2,
          sfdn.s1_a1,
          sfdn.s1_a2,
          i,
          gDc,
          gNyq,
        );
      } else {
        writeFirstOrderShelfInto(
          sfdn.s1_b0,
          sfdn.s1_b1,
          sfdn.s1_b2,
          sfdn.s1_a1,
          sfdn.s1_a2,
          i,
          gDc,
          gNyq,
          fcHf,
          sr,
        );
      }
    }
    return;
  }

  // modeIdx === 3 (THREE_BAND_RT60) — M3.4.0-C: ZERO heap allocations in control-rate updates!
  sfdn.sectionCount = 2;
  for (let i = 0; i < dim; i++) {
    const m = sfdn.lineDelays[i];
    const gLf = computePerLineBroadbandGain(m, sr, tLf);
    const gMid = computePerLineBroadbandGain(m, sr, tMid);
    const gHf = computePerLineBroadbandGain(m, sr, tHf);
    sfdn.absG[i] = gMid;
    if (topo === 1) {
      writeBiquadLowShelfInto(
        sfdn.s1_b0,
        sfdn.s1_b1,
        sfdn.s1_b2,
        sfdn.s1_a1,
        sfdn.s1_a2,
        i,
        gLf,
        gMid,
        fcLf,
        sr,
      );
      writeBiquadHighShelfInto(
        sfdn.s2_b0,
        sfdn.s2_b1,
        sfdn.s2_b2,
        sfdn.s2_a1,
        sfdn.s2_a2,
        i,
        1.0,
        gHf / gMid,
        fcHf,
        sr,
      );
    } else if (topo === 2) {
      writeFirstOrderShelfInto(
        sfdn.s1_b0,
        sfdn.s1_b1,
        sfdn.s1_b2,
        sfdn.s1_a1,
        sfdn.s1_a2,
        i,
        gLf,
        gMid,
        fcLf,
        sr,
      );
      writeOnePoleAbsorptionInto(
        sfdn.s2_b0,
        sfdn.s2_b1,
        sfdn.s2_b2,
        sfdn.s2_a1,
        sfdn.s2_a2,
        i,
        1.0,
        Math.min(0.9999999, gHf / gMid),
      );
    } else {
      writeFirstOrderShelfInto(
        sfdn.s1_b0,
        sfdn.s1_b1,
        sfdn.s1_b2,
        sfdn.s1_a1,
        sfdn.s1_a2,
        i,
        gLf,
        gMid,
        fcLf,
        sr,
      );
      writeFirstOrderShelfInto(
        sfdn.s2_b0,
        sfdn.s2_b1,
        sfdn.s2_b2,
        sfdn.s2_a1,
        sfdn.s2_a2,
        i,
        1.0,
        gHf / gMid,
        fcHf,
        sr,
      );
    }
  }
}

function getF64StateSize(nodeType: DspNodeType): number {
  switch (nodeType) {
    case 'biquad':
      return 16; // [0..7]=x1L,x2L,y1L,y2L,x1R,x2R,y1R,y2R, [8..12]=b0,b1,b2,a1,a2
    case 'phaser':
      return 18; // [0]=phase, [2..9]=zL[8], [10..17]=zR[8]
    case 'diffuserBank':
      return 8; // [0..7]=stageMult[k]
    case 'lpf':
      return 4;  // [0]=z1L, [1]=z1R, [2]=alpha, [3]=cutoff
    case 'hpf':
    case 'damping':
      return 6;  // [0]=z1L, [1]=z1R, [2]=lastXL, [3]=lastXR, [4]=alpha, [5]=cutoff
    case 'comb':
      return 4;  // [0]=lastOutL, [1]=lastOutR
    case 'pitchShift':
      return 4;  // [0]=phase, [1]=cachedWinSamp, [2]=cachedPhaseInc
    case 'chorus':
      return 4;  // [0]=phase1, [1]=phase2, [2]=phase3
    case 'modAllpass':
      return 4;  // [0]=lfoPhase
    case 'nestedAllpass':
      return 2;
    case 'lfo':
    case 'tremolo':
      return 2;  // [0]=phase
    case 'envelope':
    case 'clamp':
      return 4;  // [0]=env, [1]=att, [2]=rel
    case 'latency':
      return 2;  // [0]=lastMeasuredMs
    case 'stereoFdn':
      return 32; // [0..7]=lpState, [8..15]=lpNext, [16..23]=rVec, [24..31]=aOut
    case 'oscilloscope':
    case 'spectrum':
      return 2;  // [0]=lastPostTime
    default:
      return 2;
  }
}

function getI32StateSize(nodeType: DspNodeType): number {
  switch (nodeType) {
    case 'diffuserBank':
      return 42;
    case 'nestedAllpass':
      return 12;
    case 'stereoFdn':
      return 32;
    default:
      return 4;
  }
}

function channelSourceCode(mode: string): number {
  if (mode === 'l') return 1;
  if (mode === 'r') return 2;
  if (mode === 'mono_sum') return 3;
  return 0;
}

function channelTargetCode(mode: string): number {
  if (mode === 'l') return 1;
  if (mode === 'r') return 2;
  return 0;
}

const SAFE_INT_LIMIT = Number.MAX_SAFE_INTEGER;

function safeAddBytes(a: number, b: number, overflowed: { flag: boolean }): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0) {
    overflowed.flag = true;
    return SAFE_INT_LIMIT;
  }
  if (a > SAFE_INT_LIMIT - b) {
    overflowed.flag = true;
    return SAFE_INT_LIMIT;
  }
  return a + b;
}

function safeMulBytes(a: number, b: number, overflowed: { flag: boolean }): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0) {
    overflowed.flag = true;
    return SAFE_INT_LIMIT;
  }
  if (a === 0 || b === 0) return 0;
  if (a > Math.floor(SAFE_INT_LIMIT / b)) {
    overflowed.flag = true;
    return SAFE_INT_LIMIT;
  }
  return a * b;
}

export function resolveMemoryLimits(options: ExecutorOptions = {}): MemoryBudgetLimits {
  const custom = options.memoryLimits ?? {};
  const budget =
    typeof options.memoryBudgetBytes === 'number' &&
    Number.isFinite(options.memoryBudgetBytes) &&
    options.memoryBudgetBytes > 0
      ? options.memoryBudgetBytes
      : typeof custom.memoryBudgetBytes === 'number' &&
          Number.isFinite(custom.memoryBudgetBytes) &&
          custom.memoryBudgetBytes > 0
        ? custom.memoryBudgetBytes
        : DEFAULT_EXECUTOR_MEMORY_LIMITS.memoryBudgetBytes;

  return {
    memoryBudgetBytes: budget,
    maxNodes:
      typeof custom.maxNodes === 'number' && custom.maxNodes > 0
        ? custom.maxNodes
        : DEFAULT_EXECUTOR_MEMORY_LIMITS.maxNodes,
    maxOperations:
      typeof custom.maxOperations === 'number' && custom.maxOperations > 0
        ? custom.maxOperations
        : DEFAULT_EXECUTOR_MEMORY_LIMITS.maxOperations,
    maxBuffers:
      typeof custom.maxBuffers === 'number' && custom.maxBuffers > 0
        ? custom.maxBuffers
        : DEFAULT_EXECUTOR_MEMORY_LIMITS.maxBuffers,
    maxBufferCapacitySamples:
      typeof custom.maxBufferCapacitySamples === 'number' && custom.maxBufferCapacitySamples > 0
        ? custom.maxBufferCapacitySamples
        : DEFAULT_EXECUTOR_MEMORY_LIMITS.maxBufferCapacitySamples,
    maxAggregateBufferSamples:
      typeof custom.maxAggregateBufferSamples === 'number' && custom.maxAggregateBufferSamples > 0
        ? custom.maxAggregateBufferSamples
        : DEFAULT_EXECUTOR_MEMORY_LIMITS.maxAggregateBufferSamples,
    maxAssetBytes:
      typeof custom.maxAssetBytes === 'number' && custom.maxAssetBytes > 0
        ? custom.maxAssetBytes
        : DEFAULT_EXECUTOR_MEMORY_LIMITS.maxAssetBytes,
  };
}

/**
 * M2.3.0-B: Calculates exact typed-array memory requirements directly from a validated GraphIR
 * using overflow-safe arithmetic (NEVER trusting `ir.resourcePlan`) and validates against
 * aggregate & transition-peak budgets STRICTLY BEFORE allocating any buffers.
 */
export function estimatePlanMemoryPreflight(
  ir: GraphIR,
  options: ExecutorOptions = {},
): MemoryPreflightEstimate {
  const limits = resolveMemoryLimits(options);
  const overflowed = { flag: false };
  const violations: string[] = [];

  const nodeCount = ir.nodeTemporalResolutions.length;
  const operationCount = ir.schedule ? ir.schedule.orderedOperationIds.length : ir.operations.length;
  const bufferCount = ir.bufferSlots.length;

  if (nodeCount > limits.maxNodes) {
    violations.push(`Node count (${nodeCount}) exceeds maxNodes limit (${limits.maxNodes}).`);
  }
  if (operationCount > limits.maxOperations) {
    violations.push(`Operation count (${operationCount}) exceeds maxOperations limit (${limits.maxOperations}).`);
  }
  if (bufferCount > limits.maxBuffers) {
    violations.push(`Buffer count (${bufferCount}) exceeds maxBuffers limit (${limits.maxBuffers}).`);
  }

  // 1. Signal storage: Float64Array(signalSlots.length * 2) = 16 bytes per slot
  const signalStorageBytes = safeMulBytes(ir.signalSlots.length, 16, overflowed);

  // 2. Parameter storage per node: paramTargets(8) + paramCurr(8) + paramSmoothCoeffs(8) + paramSmoothActive(1) = 25 bytes/slot + matrix bytes
  let parameterStorageBytes = 0;
  for (let i = 0; i < ir.parameterSlots.length; i++) {
    const pSlot = ir.parameterSlots[i];
    parameterStorageBytes = safeAddBytes(parameterStorageBytes, 25, overflowed);
    if (pSlot.value.kind === 'matrix') {
      const matElems = safeMulBytes(pSlot.value.rows, pSlot.value.columns, overflowed);
      const flatBytes = safeMulBytes(matElems, 8, overflowed);
      // Include conservative upper bound for optional Int32Array permutation table (rows * 4)
      const permBytes = safeMulBytes(pSlot.value.rows, 4, overflowed);
      parameterStorageBytes = safeAddBytes(parameterStorageBytes, flatBytes, overflowed);
      parameterStorageBytes = safeAddBytes(parameterStorageBytes, permBytes, overflowed);
    }
  }

  // 3. Scalar state & diagnostic ring buffers
  let scalarStateBytes = 0;
  let diagnosticBufferBytes = 0;
  for (let i = 0; i < ir.stateSlots.length; i++) {
    const stSlot = ir.stateSlots[i];
    const f64Bytes = safeMulBytes(getF64StateSize(stSlot.nodeType), 8, overflowed);
    const i32Bytes = safeMulBytes(getI32StateSize(stSlot.nodeType), 4, overflowed);
    scalarStateBytes = safeAddBytes(scalarStateBytes, f64Bytes, overflowed);
    scalarStateBytes = safeAddBytes(scalarStateBytes, i32Bytes, overflowed);
    if (stSlot.nodeType === 'oscilloscope' || stSlot.nodeType === 'spectrum') {
      diagnosticBufferBytes = safeAddBytes(diagnosticBufferBytes, 1024 * 4, overflowed);
    }
  }

  // Per-output FDN telemetry typed arrays (outTelPeak + outTelSumSqL + outTelSumSqR)
  for (let i = 0; i < ir.nodeTemporalResolutions.length; i++) {
    const nt = ir.nodeTemporalResolutions[i].nodeType;
    if (nt === 'fdn4' || nt === 'fdn8') {
      const rows = nt === 'fdn8' ? 8 : 4;
      diagnosticBufferBytes = safeAddBytes(diagnosticBufferBytes, rows * 8 * 3, overflowed);
    }
  }

  // 4. Circular delay buffers: mono (channels===1 -> 4 B/sample) or stereo (channels===2 -> 8 B/sample)
  let delayBufferBytes = 0;
  let aggregateBufferSamples = 0;
  let maxSingleBufferSamples = 0;
  for (let i = 0; i < ir.bufferSlots.length; i++) {
    const b = ir.bufferSlots[i];
    const cap = b.capacitySamples;
    if (!Number.isInteger(cap) || cap <= 0) {
      violations.push(`Buffer slot "${b.id}" on node "${b.nodeId}" has invalid capacitySamples (${String(cap)}).`);
      continue;
    }
    if (cap > maxSingleBufferSamples) maxSingleBufferSamples = cap;
    if (cap > limits.maxBufferCapacitySamples) {
      violations.push(
        `Buffer on node "${b.nodeId}" (${cap} samples) exceeds maxBufferCapacitySamples (${limits.maxBufferCapacitySamples}).`,
      );
    }
    aggregateBufferSamples = safeAddBytes(aggregateBufferSamples, cap, overflowed);
    const bytesPerSample = b.channels === 1 ? 4 : 8;
    const bufBytes = safeMulBytes(cap, bytesPerSample, overflowed);
    delayBufferBytes = safeAddBytes(delayBufferBytes, bufBytes, overflowed);
  }

  if (aggregateBufferSamples > limits.maxAggregateBufferSamples) {
    violations.push(
      `Aggregate delay buffer capacity (${aggregateBufferSamples} samples/ch) exceeds maxAggregateBufferSamples (${limits.maxAggregateBufferSamples}).`,
    );
  }

  // 5. Total candidate bytes + transition peak overhead (active plan + candidate + scratch/crossfade)
  let candidateTotalBytes = 0;
  candidateTotalBytes = safeAddBytes(candidateTotalBytes, signalStorageBytes, overflowed);
  candidateTotalBytes = safeAddBytes(candidateTotalBytes, parameterStorageBytes, overflowed);
  candidateTotalBytes = safeAddBytes(candidateTotalBytes, scalarStateBytes, overflowed);
  candidateTotalBytes = safeAddBytes(candidateTotalBytes, delayBufferBytes, overflowed);
  candidateTotalBytes = safeAddBytes(candidateTotalBytes, diagnosticBufferBytes, overflowed);

  const activePlanBytes =
    typeof options.activePlanBytes === 'number' &&
    Number.isFinite(options.activePlanBytes) &&
    options.activePlanBytes > 0
      ? Math.ceil(options.activePlanBytes)
      : 0;

  // Crossfade transition requires two 128-sample stereo scratch buffers (2 * 128 * 4 * 2 = 2048 B)
  // while simultaneously holding both active and candidate plans in memory.
  const transitionOverheadBytes =
    options.transitionMode === 'crossfade'
      ? 2048
      : options.transitionMode === 'state_transfer'
        ? 0
        : 0;

  let peakTotalBytes = safeAddBytes(candidateTotalBytes, activePlanBytes, overflowed);
  peakTotalBytes = safeAddBytes(peakTotalBytes, transitionOverheadBytes, overflowed);

  if (overflowed.flag) {
    violations.push('Numeric overflow occurred while calculating required plan memory.');
  }

  if (peakTotalBytes > limits.memoryBudgetBytes) {
    violations.push(
      activePlanBytes > 0
        ? `Transition peak memory (${peakTotalBytes} B = active ${activePlanBytes} B + candidate ${candidateTotalBytes} B + overhead ${transitionOverheadBytes} B) exceeds configured budget (${limits.memoryBudgetBytes} B).`
        : `Required executor typed-array memory (${candidateTotalBytes} B) exceeds configured budget (${limits.memoryBudgetBytes} B).`,
    );
  }

  return {
    ok: violations.length === 0,
    nodeCount,
    operationCount,
    bufferCount,
    aggregateBufferSamples,
    maxSingleBufferSamples,
    signalStorageBytes,
    parameterStorageBytes,
    scalarStateBytes,
    delayBufferBytes,
    diagnosticBufferBytes,
    candidateTotalBytes,
    activePlanBytes,
    transitionOverheadBytes,
    peakTotalBytes,
    budgetBytes: limits.memoryBudgetBytes,
    violations,
  };
}

export function prepareCausalPlan(
  irCandidate: GraphIR,
  options: ExecutorOptions = {},
): PreparePlanResult {
  // Step 1: Validate untrusted GraphIR strictly before any computation or allocation
  const validation = validateGraphIRForExecution(irCandidate);
  if (!validation.ok || !validation.ir || !validation.ir.schedule) {
    return { ok: false, plan: null, diagnostics: validation.diagnostics };
  }

  const ir = validation.ir;

  // Step 2 (M2.3.0-B): Recalculate exact memory footprint & enforce budget/limits BEFORE ANY ALLOCATION!
  const memoryLimits = resolveMemoryLimits(options);
  const preflight = estimatePlanMemoryPreflight(ir, options);
  if (!preflight.ok) {
    return {
      ok: false,
      plan: null,
      preflight,
      diagnostics: preflight.violations.map((msg) =>
        createCompilerDiagnostic('MEMORY_BUDGET_EXCEEDED', msg),
      ),
    };
  }

  const sampleRate = ir.sampleRate;
  const invSr = 1.0 / sampleRate;
  const srMs = sampleRate * 0.001;
  const nyquistSafe = computeNyquistSafeCutoff(sampleRate);
  const interpolationMode: DelayInterpolationMode =
    options.interpolationMode === 'linear' ? 'linear' : 'cubic';
  const enableParamSmoothing = options.enableParamSmoothing !== false;
  const diagnosticMode =
    Boolean(options.diagnosticMode) || options.diagnosticLevel === 'qualification';
  const telemetryMode: ExecutorTelemetryMode =
    options.telemetryMode ??
    (options.diagnosticLevel === 'diagnostic' || options.diagnosticLevel === 'qualification'
      ? 'diagnostic'
      : 'normal');
  const telemetryWindowSamples = Math.max(128, Math.round(sampleRate * 0.25));

  // Step 3: Allocate signal slots (budget already preflight-verified)
  const signalSlotIds = ir.signalSlots.map((s) => s.id);
  const signalIndexById = new Map<string, number>();
  for (let i = 0; i < signalSlotIds.length; i++) {
    signalIndexById.set(signalSlotIds[i], i);
  }
  const signalStorage = new Float64Array(signalSlotIds.length * 2);

  // 2. Group parameters, state, buffer, and assumptions per node
  const paramsByNode = new Map<string, ParameterSlot[]>();
  for (const p of ir.parameterSlots) {
    const list = paramsByNode.get(p.nodeId);
    if (list) list.push(p);
    else paramsByNode.set(p.nodeId, [p]);
  }

  const assumptionsByNode = new Map<string, CausalityAssumption[]>();
  for (const a of ir.causalityAssumptions) {
    const list = assumptionsByNode.get(a.nodeId);
    if (list) list.push(a);
    else assumptionsByNode.set(a.nodeId, [a]);
  }

  const stateSlotByNode = new Map<string, (typeof ir.stateSlots)[number]>();
  for (const st of ir.stateSlots) stateSlotByNode.set(st.nodeId, st);

  const bufferSlotByNode = new Map<string, (typeof ir.bufferSlots)[number]>();
  for (const buf of ir.bufferSlots) bufferSlotByNode.set(buf.nodeId, buf);

  const routeDescById = new Map<string, (typeof ir.routingDescriptors)[number]>();
  for (const rd of ir.routingDescriptors) routeDescById.set(rd.id, rd);

  const opById = new Map<string, IROperation>();
  for (const op of ir.operations) opById.set(op.id, op);

  // 3. Build dense NodeRuntimeDescriptor, NodeStateRuntime, NodeDelayBufferRuntime tables
  const nodes: NodeRuntimeDescriptor[] = [];
  const nodeIndexById = new Map<string, number>();
  const states: NodeStateRuntime[] = [];
  const buffers: NodeDelayBufferRuntime[] = [];
  const audioFileNodeIds: string[] = [];

  let parameterStorageBytes = 0;
  let scalarStateBytes = 0;
  let delayBufferBytes = 0;
  let diagnosticBufferBytes = 0;

  for (const res of ir.nodeTemporalResolutions) {
    const nodeIdx = nodes.length;
    nodeIndexById.set(res.nodeId, nodeIdx);
    if (res.nodeType === 'audioFile') {
      audioFileNodeIds.push(res.nodeId);
    }

    const nodeParams = paramsByNode.get(res.nodeId) ?? [];
    const paramTargets = new Float64Array(nodeParams.length);
    const paramCurr = new Float64Array(nodeParams.length);
    const paramSmoothCoeffs = new Float64Array(nodeParams.length);
    const paramSmoothActive = new Uint8Array(nodeParams.length);
    const paramIndexByName: Record<string, number> = {};
    const runtimeParams: NodeRuntimeParam[] = [];

    let matrix: ClassifiedMatrix | null = null;
    let mathAst: SafeMathAstNode | null = null;
    let rawStereoFdnMatrices: {
      matrixA?: RectangularMatrixData;
      matrixB?: RectangularMatrixData;
      matrixC?: RectangularMatrixData;
      matrixD?: RectangularMatrixData;
    } | null = null;
    let rawCustomDelaysMs: number[] | undefined;
    let rawPerLineDepthMs: number[] | undefined;
    let rawPerLineRateHz: number[] | undefined;
    let rawPerLinePhaseNorm: number[] | undefined;
    let rawPerLineSeeds: number[] | undefined;

    for (let i = 0; i < nodeParams.length; i++) {
      const pSlot = nodeParams[i];
      paramIndexByName[pSlot.paramName] = i;
      const cvSlot = pSlot.cvSignalSlotId ? (signalIndexById.get(pSlot.cvSignalSlotId) ?? -1) : -1;
      const smoothCoeff = enableParamSmoothing
        ? computeSmoothingCoeff(pSlot.smoothingTimeMs, sampleRate)
        : 1.0;

      if (pSlot.value.kind === 'scalar') {
        paramTargets[i] = pSlot.value.value;
        paramCurr[i] = pSlot.value.value;
      } else if (pSlot.value.kind === 'number_array') {
        if (res.nodeType === 'stereoFdn' && pSlot.value.values.length > 0) {
          if (pSlot.paramName === 'customDelaysMs') rawCustomDelaysMs = [...pSlot.value.values];
          else if (pSlot.paramName === 'perLineDepthMs') rawPerLineDepthMs = [...pSlot.value.values];
          else if (pSlot.paramName === 'perLineRateHz') rawPerLineRateHz = [...pSlot.value.values];
          else if (pSlot.paramName === 'perLinePhaseNorm') rawPerLinePhaseNorm = [...pSlot.value.values];
          else if (pSlot.paramName === 'perLineSeeds') rawPerLineSeeds = [...pSlot.value.values];
        }
      } else if (pSlot.value.kind === 'matrix') {
        if (res.nodeType === 'stereoFdn') {
          if (pSlot.value.rows > 0 && pSlot.value.columns > 0) {
            if (!rawStereoFdnMatrices) rawStereoFdnMatrices = {};
            const rect: RectangularMatrixData = {
              rows: pSlot.value.rows,
              cols: pSlot.value.columns,
              values: [...pSlot.value.coefficients],
            };
            if (pSlot.paramName === 'matrixA') rawStereoFdnMatrices.matrixA = rect;
            else if (pSlot.paramName === 'matrixB') rawStereoFdnMatrices.matrixB = rect;
            else if (pSlot.paramName === 'matrixC') rawStereoFdnMatrices.matrixC = rect;
            else if (pSlot.paramName === 'matrixD') rawStereoFdnMatrices.matrixD = rect;
          }
        } else {
          matrix = classifyFlatMatrixExact(pSlot.value.coefficients, pSlot.value.rows);
        }
      } else if (pSlot.value.kind === 'expression') {
        mathAst = pSlot.value.compiledAst;
      }
      paramSmoothCoeffs[i] = smoothCoeff;
      paramSmoothActive[i] = 0;

      runtimeParams.push({
        name: pSlot.paramName,
        slotId: pSlot.id,
        valueKind: pSlot.valueKind,
        smoothingMs: pSlot.smoothingTimeMs,
        smoothCoeff,
        cvSlot,
        localIdx: i,
      });
    }

    parameterStorageBytes +=
      paramTargets.byteLength +
      paramCurr.byteLength +
      paramSmoothCoeffs.byteLength +
      paramSmoothActive.byteLength +
      (matrix ? matrix.flat.byteLength + (matrix.perm ? matrix.perm.byteLength : 0) : 0);

    const pIdx = (name: string): number =>
      Object.prototype.hasOwnProperty.call(paramIndexByName, name) ? paramIndexByName[name] : -1;
    const cvIdx = (name: string): number => {
      const idx = pIdx(name);
      return idx >= 0 ? runtimeParams[idx].cvSlot : -1;
    };

    // Allocate explicit state runtime if needed
    let stateIdx = -1;
    const stSlot = stateSlotByNode.get(res.nodeId);
    if (stSlot) {
      stateIdx = states.length;
      const f64 = new Float64Array(getF64StateSize(res.nodeType));
      const i32 = new Int32Array(getI32StateSize(res.nodeType));
      const vizBuffer =
        res.nodeType === 'oscilloscope' || res.nodeType === 'spectrum'
          ? new Float32Array(1024)
          : null;
      const stRuntime: NodeStateRuntime = {
        nodeIdx,
        nodeId: res.nodeId,
        nodeType: res.nodeType,
        f64,
        i32,
        vizBuffer,
        initialValuePolicy: stSlot.initialValuePolicy,
      };
      initNodeStateValues(stRuntime);
      states.push(stRuntime);
      scalarStateBytes += f64.byteLength + i32.byteLength;
      if (vizBuffer) diagnosticBufferBytes += vizBuffer.byteLength;
    }

    // Allocate circular delay buffers if needed (mono channels===1 allocates ONLY bufferL!)
    let bufferIdx = -1;
    const bufSlot = bufferSlotByNode.get(res.nodeId);
    if (bufSlot) {
      bufferIdx = buffers.length;
      const cap = bufSlot.capacitySamples;
      const channels: 1 | 2 = bufSlot.channels === 1 ? 1 : 2;
      const bufferL = new Float32Array(cap);
      const bufferR = channels === 1 ? new Float32Array(0) : new Float32Array(cap);
      buffers.push({
        nodeIdx,
        nodeId: res.nodeId,
        nodeType: res.nodeType,
        channels,
        bufferL,
        bufferR,
        capacitySamples: cap,
        ptr: 0,
        requestedDelayMs: bufSlot.requestedDelayMs,
        modulationMarginMs: bufSlot.modulationMarginMs,
      });
      delayBufferBytes += bufferL.byteLength + bufferR.byteLength;
    }

    // Build True Stereo FDN runtime descriptor (mono delay packing + rectangular B/C + fast-path A)
    let stereoFdn: StereoFdnRuntimeData | null = null;
    if (res.nodeType === 'stereoFdn' && stateIdx >= 0) {
      const getScalar = (name: string, fallback: number): number => {
        const idx = pIdx(name);
        return idx >= 0 ? paramCurr[idx] : fallback;
      };
      const layout = resolveStereoFdnLayout(
        {
          dimension: getScalar('dimension', 4),
          matrixFamily: getScalar('matrixFamily', 0),
          sparseMode: getScalar('sparseMode', 0),
          injectionFamily: getScalar('injectionFamily', 0),
          extractionFamily: getScalar('extractionFamily', 0),
          coupling: getScalar('coupling', 0),
          delayStrategy: getScalar('delayStrategy', 2),
          minDelayMs: getScalar('minDelayMs', 11.3),
          maxDelayMs: getScalar('maxDelayMs', 37.9),
          sizeScale: getScalar('sizeScale', 1.0),
          feedbackGain: getScalar('feedbackGain', 0.84),
          damping: getScalar('damping', 0.18),
          dryMix: getScalar('dryMix', 0),
          wetMix: getScalar('wetMix', 1),
          freeze: getScalar('freeze', 0),
          seed: getScalar('seed', 1337),
          absorptionMode: getScalar('absorptionMode', 0),
          absorptionTopology: getScalar('absorptionTopology', 0),
          rt60Sec: getScalar('rt60Sec', 2.0),
          hfDecayRatio: getScalar('hfDecayRatio', 0.55),
          lfDecayRatio: getScalar('lfDecayRatio', 1.1),
          lfCrossoverHz: getScalar('lfCrossoverHz', 250),
          hfCrossoverHz: getScalar('hfCrossoverHz', 3500),
          modulationEnabled: getScalar('modulationEnabled', 0),
          modulationMode: getScalar('modulationMode', 0),
          modDepthMs: getScalar('modDepthMs', 0),
          modRateHz: getScalar('modRateHz', 0.45),
          modRateSpread: getScalar('modRateSpread', 0.25),
          modPhaseMode: getScalar('modPhaseMode', 1),
          modSeed: getScalar('modSeed', 1337),
          modInterpolation: getScalar('modInterpolation', 2),
          modulationSafetyPolicy: getScalar('modulationSafetyPolicy', 1),
          modLineMask: getScalar('modLineMask', 0),
          modSmoothCurve: getScalar('modSmoothCurve', 0),
          perLineDepthMs: rawPerLineDepthMs,
          perLineRateHz: rawPerLineRateHz,
          perLinePhaseNorm: rawPerLinePhaseNorm,
          perLineSeeds: rawPerLineSeeds,
          customDelaysMs: rawCustomDelaysMs,
          matrixA: rawStereoFdnMatrices?.matrixA,
          matrixB: rawStereoFdnMatrices?.matrixB,
          matrixC: rawStereoFdnMatrices?.matrixC,
          matrixD: rawStereoFdnMatrices?.matrixD,
        },
        sampleRate,
        ir.memoryProfile,
      );
      const dim = layout.dimension;
      const applicator = createFeedbackMatrixApplicator(layout.feedbackSpec);
      const lineOffsets = new Int32Array(dim);
      const lineCaps = new Int32Array(dim);
      const lineDelays = new Int32Array(dim);
      const linePtrs = new Int32Array(dim);
      const delaysMs = new Float64Array(dim);
      let cursor = 0;
      const modPlanPreview = layout.modulationPlan;
      let minLineDelaySamples = Number.POSITIVE_INFINITY;
      let minActiveModDelaySamples = Number.POSITIVE_INFINITY;
      let minAllocatedHeadroomAll = Number.POSITIVE_INFINITY;
      let minAllocatedHeadroomActive = Number.POSITIVE_INFINITY;
      for (let i = 0; i < dim; i++) {
        lineOffsets[i] = cursor;
        lineCaps[i] = layout.capacitiesSamples[i];
        lineDelays[i] = layout.effectiveDelaysSamples[i];
        delaysMs[i] = layout.delaysMs[i];
        cursor += layout.capacitiesSamples[i];
        if (layout.effectiveDelaysSamples[i] < minLineDelaySamples) {
          minLineDelaySamples = layout.effectiveDelaysSamples[i];
        }
        const availHeadroom = layout.capacitiesSamples[i] - layout.effectiveDelaysSamples[i] - layout.guardSamples[i];
        if (availHeadroom < minAllocatedHeadroomAll) {
          minAllocatedHeadroomAll = availHeadroom;
        }
        if (modPlanPreview.lines[i]?.active) {
          if (availHeadroom < minAllocatedHeadroomActive) {
            minAllocatedHeadroomActive = availHeadroom;
          }
          if (layout.effectiveDelaysSamples[i] < minActiveModDelaySamples) {
            minActiveModDelaySamples = layout.effectiveDelaysSamples[i];
          }
        }
      }
      if (!Number.isFinite(minLineDelaySamples)) minLineDelaySamples = 8;
      const minAllocatedHeadroomSamples = Number.isFinite(minAllocatedHeadroomActive)
        ? minAllocatedHeadroomActive
        : Number.isFinite(minAllocatedHeadroomAll)
          ? minAllocatedHeadroomAll
          : 0;
      const minModTargetDelaySamples = Number.isFinite(minActiveModDelaySamples)
        ? minActiveModDelaySamples
        : minLineDelaySamples;

      const stF64 = states[stateIdx].f64;
      const hasCustomD = Boolean(rawStereoFdnMatrices?.matrixD);
      const absModeIdx = layout.absorptionModeIndex;
      const absTopoIdx = layout.absorptionTopologyIndex;
      const initialAbsDesign = designFdnAbsorption(layout.effectiveDelaysSamples, sampleRate, {
        mode: layout.absorptionMode,
        topology: layout.absorptionTopology,
        rt60Sec: layout.rt60Sec,
        hfDecayRatio: layout.hfDecayRatio,
        lfDecayRatio: layout.lfDecayRatio,
        lfCrossoverHz: layout.lfCrossoverHz,
        hfCrossoverHz: layout.hfCrossoverHz,
      });
      const initialStability = analyzeAbsorptionStability(layout.matrixA, initialAbsDesign, {
        gridPoints: 48,
      });
      const absSmoothCoeff = enableParamSmoothing
        ? computeSmoothingCoeff(12, sampleRate)
        : 1.0;

      const modPlan = layout.modulationPlan;
      const interpSpec = getInterpolatorSpec(modPlan.interpolation);
      const minCausalDelay = Math.max(2, interpSpec.minCausalDelaySamples);
      const minCausalMarginSamples = Math.max(0, minModTargetDelaySamples - minCausalDelay - 1);
      const hasModArrays = !modPlan.isStaticBitExact;
      const modArrLen = hasModArrays ? dim : 0;
      const modDepthSmoothCoeff = enableParamSmoothing
        ? computeSmoothingCoeff(10, sampleRate)
        : 1.0;

      const modLineActive = new Uint8Array(modArrLen);
      const modPhase = new Float64Array(modArrLen);
      const modInitialPhaseNorm = new Float64Array(modArrLen);
      const modPhaseInc = new Float64Array(modArrLen);
      const modDepthTargetSamples = new Float64Array(modArrLen);
      const modDepthCurrSamples = new Float64Array(modArrLen);
      const modInitialDepthSamples = new Float64Array(modArrLen);
      const modLineDepthRatios = new Float64Array(modArrLen);
      const modLineRateMultipliers = new Float64Array(modArrLen);
      const modLineSeeds = new Uint32Array(modArrLen);
      const modPrngState = new Uint32Array(modArrLen);
      const modStartVal = new Float64Array(modArrLen);
      const modTargetVal = new Float64Array(modArrLen);
      const modStepPos = new Float64Array(modArrLen);
      const modStepInc = new Float64Array(modArrLen);
      const modAllpassXPrev = new Float64Array(modArrLen);
      const modAllpassYPrev = new Float64Array(modArrLen);
      const modInstDelaySamples = new Float64Array(modArrLen);
      const modLineMinCausal = new Float64Array(modArrLen);
      const modLineMaxDelay = new Float64Array(modArrLen);

      const modBaseRateHz = Math.max(0.02, getScalar('modRateHz', 0.45));
      const modBaseDepthMs = Math.max(0, getScalar('modDepthMs', 0));
      const modRateSpread = Math.max(0, Math.min(0.85, getScalar('modRateSpread', 0.25)));
      const baseDepthSamples = modBaseDepthMs * (sampleRate / 1000);

      if (hasModArrays) {
        for (let i = 0; i < dim; i++) {
          const ln = modPlan.lines[i];
          modLineActive[i] = ln.active ? 1 : 0;
          modInitialPhaseNorm[i] = ln.initialPhaseNorm;
          modInitialDepthSamples[i] = ln.active ? ln.depthSamples : 0;
          modLineDepthRatios[i] =
            ln.active && baseDepthSamples > 1e-9
              ? ln.depthSamples / baseDepthSamples
              : ln.active
                ? 1.0
                : 0.0;
          modLineRateMultipliers[i] = ln.rateHz / modBaseRateHz;
          modLineSeeds[i] = ln.seed >>> 0;
          modLineMinCausal[i] = minCausalDelay;
          modLineMaxDelay[i] = Math.max(
            minCausalDelay,
            lineCaps[i] - Math.max(2, interpSpec.posStencilMarginSamples + 1),
          );
        }
      }

      stereoFdn = {
        dimension: dim,
        applicator,
        fastPathName: applicator.fastPathKind,
        matB: Float64Array.from(layout.matrixB.values),
        matC: Float64Array.from(layout.matrixC.values),
        matD: Float64Array.from(layout.matrixD.values),
        hasCustomD,
        lineOffsets,
        lineCaps,
        lineDelays,
        linePtrs,
        delaysMs,
        rView: stF64.subarray(16, 16 + dim),
        aOutView: stF64.subarray(24, 24 + dim),
        linePeak: new Float64Array(dim),
        lineSumSq: new Float64Array(dim),
        lineFaults: new Int32Array(dim),
        lineStoredEnergy: new Float64Array(dim),
        rawDelayed: new Float64Array(dim),
        energyResyncCountdown: 4096,
        monoDelayBytes: layout.monoDelayBytes,
        stereoEquivalentDelayBytes: layout.stereoEquivalentDelayBytes,
        savingsBytes: layout.savingsBytes,
        absorptionModeIndex: absModeIdx,
        absorptionModeName: layout.absorptionMode,
        absorptionTopologyIndex: absTopoIdx,
        absorptionTopologyName: layout.absorptionTopology,
        sectionCount: absModeIdx === 3 ? 2 : absModeIdx === 2 ? 1 : 0,
        absG: new Float64Array(dim),
        s1_b0: new Float64Array(dim),
        s1_b1: new Float64Array(dim),
        s1_b2: new Float64Array(dim),
        s1_a1: new Float64Array(dim),
        s1_a2: new Float64Array(dim),
        s2_b0: new Float64Array(dim),
        s2_b1: new Float64Array(dim),
        s2_b2: new Float64Array(dim),
        s2_a1: new Float64Array(dim),
        s2_a2: new Float64Array(dim),
        s1_z1: new Float64Array(dim),
        s1_z2: new Float64Array(dim),
        s2_z1: new Float64Array(dim),
        s2_z2: new Float64Array(dim),
        freezeEligibility: initialStability.freezeEligibility,
        freezePolicyReason: initialStability.freezePolicyReason,
        stabilityClass: initialStability.stabilityClass,
        sufficientDissipationBound: initialStability.sufficientDissipationBound,
        sigmaMaxAUpperBound: initialStability.sigmaMaxAUpperBound,
        spectralRadiusA: initialStability.spectralRadiusA,
        minLineDelaySamples,
        minAllocatedHeadroomSamples,
        minCausalMarginSamples,
        extractionTapPosition: layout.extractionTapPosition,
        resyncLineIdx: 0,
        resyncSamplePos: 0,
        resyncLineAccum: 0,
        lineReadSumSq: new Float64Array(dim),
        absUpdateStride: 32,
        absUpdateCountdown: 32,
        absSmoothingActive: 0,
        absSmoothCoeff,
        smoothGammaMid: rt60ToDissipationRate(layout.rt60Sec),
        targetGammaMid: rt60ToDissipationRate(layout.rt60Sec),
        smoothHfRatio: layout.hfDecayRatio,
        targetHfRatio: layout.hfDecayRatio,
        smoothLfRatio: layout.lfDecayRatio,
        targetLfRatio: layout.lfDecayRatio,
        smoothLfHz: layout.lfCrossoverHz,
        targetLfHz: layout.lfCrossoverHz,
        smoothHfHz: layout.hfCrossoverHz,
        targetHfHz: layout.hfCrossoverHz,
        modEnabled: hasModArrays ? 1 : 0,
        modIsStaticFastPath: hasModArrays ? 0 : 1,
        modModeIndex: modPlan.modeIndex,
        modModeName: modPlan.mode,
        modInterpIndex: modPlan.interpolationIndex,
        modInterpName: modPlan.interpolation,
        modSmoothCurveIndex: SMOOTH_RANDOM_CURVE_INDEX[modPlan.smoothRandomCurve] ?? 0,
        modFreezePolicy: modPlan.freezePolicy,
        modFreezeRampingToStatic: 0,
        modBaseRateHz,
        modBaseDepthMs,
        modRateSpread,
        modDepthSmoothCoeff,
        modLineActive,
        modPhase,
        modInitialPhaseNorm,
        modPhaseInc,
        modDepthTargetSamples,
        modDepthCurrSamples,
        modInitialDepthSamples,
        modLineDepthRatios,
        modLineRateMultipliers,
        modLineSeeds,
        modPrngState,
        modStartVal,
        modTargetVal,
        modStepPos,
        modStepInc,
        modAllpassXPrev,
        modAllpassYPrev,
        modInstDelaySamples,
        modLineMinCausal,
        modLineMaxDelay,
      };
      resetStereoFdnModulationState(stereoFdn, sampleRate);
      if (absModeIdx >= 1) {
        recomputeStereoFdnAbsorptionCoeffs(
          stereoFdn,
          sampleRate,
          layout.rt60Sec,
          layout.hfDecayRatio,
          layout.lfDecayRatio,
          layout.lfCrossoverHz,
          layout.hfCrossoverHz,
        );
      }
      // Account for absorption state & coefficient arrays in scalarStateBytes
      // (Exact byte parity with M3.3 when static; honest accounting of modulation SoA arrays when active!)
      scalarStateBytes +=
        stereoFdn.absG.byteLength * 15 +
        stereoFdn.lineStoredEnergy.byteLength +
        stereoFdn.rawDelayed.byteLength;
      if (hasModArrays) {
        scalarStateBytes +=
          modLineActive.byteLength +
          modPhase.byteLength +
          modPhaseInc.byteLength +
          modDepthTargetSamples.byteLength +
          modDepthCurrSamples.byteLength +
          modLineDepthRatios.byteLength +
          modLineRateMultipliers.byteLength +
          modPrngState.byteLength +
          modStartVal.byteLength +
          modTargetVal.byteLength +
          modStepPos.byteLength +
          modStepInc.byteLength +
          modAllpassXPrev.byteLength +
          modAllpassYPrev.byteLength +
          modInstDelaySamples.byteLength;
      }
    }

    // Check if filter has dynamic modulation (in-2 connected or CV on cutoff/freq/q/gain)
    const hasModIn = ir.operations.some(
      (op) =>
        op.nodeId === res.nodeId &&
        op.inputBindings.some((b) => b.portId === 'in-2' && b.signalSlotId !== null),
    );
    const isFilterDynamic =
      hasModIn ||
      cvIdx('cutoff') >= 0 ||
      cvIdx('freq') >= 0 ||
      cvIdx('q') >= 0 ||
      cvIdx('gain') >= 0;

    const outCount = res.nodeType === 'fdn8' ? 8 : res.nodeType === 'fdn4' ? 4 : 1;
    const outTelPeak = outCount > 1 ? new Float64Array(outCount) : null;
    const outTelSumSqL = outCount > 1 ? new Float64Array(outCount) : null;
    const outTelSumSqR = outCount > 1 ? new Float64Array(outCount) : null;
    if (outTelPeak && outTelSumSqL && outTelSumSqR) {
      diagnosticBufferBytes +=
        outTelPeak.byteLength + outTelSumSqL.byteLength + outTelSumSqR.byteLength;
    }

    const desc: NodeRuntimeDescriptor = {
      nodeIdx,
      nodeId: res.nodeId,
      nodeType: res.nodeType,
      bypassed: res.bypassed,
      supportsStateSplit: res.supportsStateSplit,
      hasDirectCompute: res.computeInputPorts.length > 0,
      params: runtimeParams,
      paramIndexByName,
      paramTargets,
      paramCurr,
      paramSmoothCoeffs,
      paramSmoothActive,
      hasActiveSmoothing: 0,
      pDelayMs: pIdx('delayMs'),
      pFeedback: pIdx('feedback'),
      pDamping: pIdx('damping'),
      pGain: pIdx('gain'),
      pCutoff: pIdx('cutoff'),
      pFilterType: pIdx('filterType'),
      pFreq: pIdx('freq'),
      pQ: pIdx('q'),
      pDecay: pIdx('decay'),
      pSemitones: pIdx('semitones'),
      pWindowMs: pIdx('windowMs'),
      pMix: pIdx('mix'),
      pRate: pIdx('rate'),
      pDepth: pIdx('depth'),
      pStereoPhase: pIdx('stereoPhase'),
      pDrive: pIdx('drive'),
      pThreshold: pIdx('threshold'),
      pMode: pIdx('mode'),
      pAttack: pIdx('attack'),
      pRelease: pIdx('release'),
      pWidth: pIdx('width'),
      pPan: pIdx('pan'),
      pValue: pIdx('value'),
      pMinVal: pIdx('minVal'),
      pMaxVal: pIdx('maxVal'),
      pMasterGain: pIdx('masterGain'),
      pGain1: pIdx('gain1'),
      pGain2: pIdx('gain2'),
      pGain3: pIdx('gain3'),
      pGain4: pIdx('gain4'),
      pT1: pIdx('t1'),
      pG1: pIdx('g1'),
      pT2: pIdx('t2'),
      pG2: pIdx('g2'),
      pT3: pIdx('t3'),
      pG3: pIdx('g3'),
      pT4: pIdx('t4'),
      pG4: pIdx('g4'),
      pLimiter: pIdx('limiter'),
      pStages: pIdx('stages'),
      pStrategy: pIdx('strategy'),
      pMinDelayMs: pIdx('minDelayMs'),
      pMaxDelayMs: pIdx('maxDelayMs'),
      pPattern: pIdx('pattern'),
      pSeed: pIdx('seed'),
      pStereoSpread: pIdx('stereoSpread'),
      pLevels: pIdx('levels'),
      pOuterDelayMs: pIdx('outerDelayMs'),
      pOuterGain: pIdx('outerGain'),
      pMidDelayMs: pIdx('midDelayMs'),
      pMidGain: pIdx('midGain'),
      pInnerDelayMs: pIdx('innerDelayMs'),
      pInnerGain: pIdx('innerGain'),
      pModRateHz: pIdx('modRateHz'),
      pModDepthMs: pIdx('modDepthMs'),
      pStereoPhaseDeg: pIdx('stereoPhaseDeg'),
      pInterpMode: pIdx('interpMode'),
      pAngleDeg: pIdx('angleDeg'),
      pFeedbackGain: pIdx('feedbackGain'),
      pDryMix: pIdx('dryMix'),
      pWetMix: pIdx('wetMix'),
      pFreeze: pIdx('freeze'),
      pSizeScale: pIdx('sizeScale'),
      pAbsorptionMode: pIdx('absorptionMode'),
      pAbsorptionTopology: pIdx('absorptionTopology'),
      pRt60Sec: pIdx('rt60Sec'),
      pHfDecayRatio: pIdx('hfDecayRatio'),
      pLfDecayRatio: pIdx('lfDecayRatio'),
      pLfCrossoverHz: pIdx('lfCrossoverHz'),
      pHfCrossoverHz: pIdx('hfCrossoverHz'),
      pModulationEnabled: pIdx('modulationEnabled'),
      pModulationMode: pIdx('modulationMode'),
      pModRateSpread: pIdx('modRateSpread'),
      pModPhaseMode: pIdx('modPhaseMode'),
      pModSeed: pIdx('modSeed'),
      pModInterpolation: pIdx('modInterpolation'),
      pModulationSafetyPolicy: pIdx('modulationSafetyPolicy'),
      pModLineMask: pIdx('modLineMask'),
      pModSmoothCurve: pIdx('modSmoothCurve'),
      cvDelayMs: cvIdx('delayMs'),
      cvFeedback: cvIdx('feedback'),
      cvDamping: cvIdx('damping'),
      cvGain: cvIdx('gain'),
      cvCutoff: cvIdx('cutoff'),
      cvFreq: cvIdx('freq'),
      cvQ: cvIdx('q'),
      cvDecay: cvIdx('decay'),
      cvSemitones: cvIdx('semitones'),
      cvWindowMs: cvIdx('windowMs'),
      cvMix: cvIdx('mix'),
      cvRate: cvIdx('rate'),
      cvDepth: cvIdx('depth'),
      cvStereoPhase: cvIdx('stereoPhase'),
      cvDrive: cvIdx('drive'),
      cvThreshold: cvIdx('threshold'),
      cvAttack: cvIdx('attack'),
      cvRelease: cvIdx('release'),
      cvWidth: cvIdx('width'),
      cvPan: cvIdx('pan'),
      cvValue: cvIdx('value'),
      cvMinVal: cvIdx('minVal'),
      cvMaxVal: cvIdx('maxVal'),
      cvMasterGain: cvIdx('masterGain'),
      cvGain1: cvIdx('gain1'),
      cvGain2: cvIdx('gain2'),
      cvGain3: cvIdx('gain3'),
      cvGain4: cvIdx('gain4'),
      cvT1: cvIdx('t1'),
      cvG1: cvIdx('g1'),
      cvT2: cvIdx('t2'),
      cvG2: cvIdx('g2'),
      cvT3: cvIdx('t3'),
      cvG3: cvIdx('g3'),
      cvT4: cvIdx('t4'),
      cvG4: cvIdx('g4'),
      cvOuterGain: cvIdx('outerGain'),
      cvMidGain: cvIdx('midGain'),
      cvInnerGain: cvIdx('innerGain'),
      cvModRateHz: cvIdx('modRateHz'),
      cvModDepthMs: cvIdx('modDepthMs'),
      cvAngleDeg: cvIdx('angleDeg'),
      cvFeedbackGain: cvIdx('feedbackGain'),
      cvDryMix: cvIdx('dryMix'),
      cvWetMix: cvIdx('wetMix'),
      matrix,
      stereoFdn,
      mathAst,
      isFilterDynamic,
      stateIdx,
      bufferIdx,
      assumptions: assumptionsByNode.get(res.nodeId) ?? [],
      telPeak: 0,
      telSumSq: 0,
      telSumSqL: 0,
      telSumSqR: 0,
      telSampleCount: 0,
      telWindowAccum: 0,
      telWindowSamples: 0,
      telLastWindowEnergy: 0,
      telPrevWindowEnergy: 0,
      telExcessiveAmplitudeCount: 0,
      telNonFiniteCount: 0,
      telRecoveryCount: 0,
      outCount,
      outTelPeak,
      outTelSumSqL,
      outTelSumSqR,
    };

    recomputeNodeCachedCoeffs(desc, stateIdx >= 0 ? states[stateIdx] : null, sampleRate);
    nodes.push(desc);
  }

  // Post-allocation byte reconciliation (guaranteed <= preflight upper bound)
  const signalStorageBytes = signalStorage.byteLength;
  const totalTypedArrayBytes =
    signalStorageBytes +
    parameterStorageBytes +
    scalarStateBytes +
    delayBufferBytes +
    diagnosticBufferBytes;

  // 4. Lower scheduled operations into flat integer-indexed CompiledInstruction tape
  const orderedIds = ir.schedule.orderedOperationIds;
  const instructions: CompiledInstruction[] = [];
  let routingInstructionCount = 0;

  // Determine telemetry output ops (all FDN outputs + final output op of each node)
  // and telemetry anchor op (last output-producing op per node so sample/window counters tick ONCE per sample)
  const lastOutStepByNode = new Map<number, number>();
  const fdnOutputSteps = new Set<number>();
  for (let step = 0; step < orderedIds.length; step++) {
    const op = opById.get(orderedIds[step])!;
    if (op.kind === 'ROUTE_SIGNAL') continue;
    const nodeIdx = nodeIndexById.get(op.nodeId) ?? -1;
    if (nodeIdx >= 0 && (op.outputSignalSlotIds.length > 0 || op.kind === 'IO_OUTPUT')) {
      lastOutStepByNode.set(nodeIdx, step);
      if (op.nodeType === 'fdn4' || op.nodeType === 'fdn8') {
        fdnOutputSteps.add(step);
      }
    }
  }

  const bindingSlot = (op: IROperation, portId: string): number => {
    for (let i = 0; i < op.inputBindings.length; i++) {
      const b = op.inputBindings[i];
      if (b.portId === portId && b.signalSlotId !== null) {
        return signalIndexById.get(b.signalSlotId) ?? -1;
      }
    }
    return -1;
  };

  for (let step = 0; step < orderedIds.length; step++) {
    const op = opById.get(orderedIds[step])!;
    const nodeIdx = nodeIndexById.get(op.nodeId) ?? -1;
    const opcode: InstructionOpcode =
      op.kind === 'IO_INPUT'
        ? InstructionOpcode.IO_INPUT
        : op.kind === 'IO_OUTPUT'
          ? InstructionOpcode.IO_OUTPUT
          : op.kind === 'ROUTE_SIGNAL'
            ? InstructionOpcode.ROUTE_SIGNAL
            : op.kind === 'READ_STATE'
              ? InstructionOpcode.READ_STATE
              : op.kind === 'WRITE_STATE'
                ? InstructionOpcode.WRITE_STATE
                : InstructionOpcode.COMPUTE;

    let routePlan: CompiledRoutePlan | null = null;
    if (opcode === InstructionOpcode.ROUTE_SIGNAL) {
      routingInstructionCount++;
      const rd = routeDescById.get(op.routingDescriptorId!)!;
      const count = rd.transfers.length;
      const srcSlots = new Int32Array(count);
      const srcChannelCodes = new Uint8Array(count);
      const dstChannelCodes = new Uint8Array(count);
      for (let t = 0; t < count; t++) {
        const tr = rd.transfers[t];
        srcSlots[t] = signalIndexById.get(tr.sourceSignalSlotId) ?? -1;
        srcChannelCodes[t] = channelSourceCode(tr.sourceChannel);
        dstChannelCodes[t] = channelTargetCode(tr.targetChannel);
      }
      routePlan = {
        outSlot: signalIndexById.get(rd.outputSignalSlotId) ?? -1,
        isControlPort: rd.isControlPort,
        count,
        srcSlots,
        srcChannelCodes,
        dstChannelCodes,
      };
    }

    const outSlot =
      op.outputBindings.length > 0
        ? (signalIndexById.get(op.outputBindings[0].signalSlotId) ?? -1)
        : -1;

    let fdnRow = -1;
    if ((op.nodeType === 'fdn4' || op.nodeType === 'fdn8') && op.outputBindings.length > 0) {
      const outPort = op.outputBindings[0].portId;
      if (outPort.startsWith('out-')) {
        fdnRow = parseInt(outPort.slice(4), 10) - 1;
      }
    }

    // Resolve primary & modulation & delayed slots via explicit inputBindings (M2.2.0-C!)
    const inPrimarySlot =
      bindingSlot(op, 'in-1') >= 0 ? bindingSlot(op, 'in-1') : bindingSlot(op, 'in');
    const inModSlot = bindingSlot(op, 'in-2');
    const delayedSlot =
      bindingSlot(op, 'delayed') >= 0 ? bindingSlot(op, 'delayed') : bindingSlot(op, 'out');

    // Multi-input slots (fdn8=8, fdn4/mixer/math=4)
    let multiCount = 0;
    if (op.nodeType === 'fdn8') multiCount = 8;
    else if (op.nodeType === 'fdn4' || op.nodeType === 'mixer' || op.nodeType === 'math') multiCount = 4;
    const multiInSlots = new Int32Array(multiCount);
    for (let m = 0; m < multiCount; m++) {
      multiInSlots[m] = bindingSlot(op, `in-${m + 1}`);
    }

    // All connected signal slots read by this instruction (for diagnosticMode verification)
    const readSlotSet = new Set<number>();
    for (const sId of op.inputSignalSlotIds) {
      const idx = signalIndexById.get(sId);
      if (idx !== undefined) readSlotSet.add(idx);
    }
    const readSignalSlots = new Int32Array(readSlotSet.size);
    let rPos = 0;
    for (const idx of readSlotSet) readSignalSlots[rPos++] = idx;

    const isAnchor = lastOutStepByNode.get(nodeIdx) === step;
    instructions.push({
      step,
      opId: op.id,
      opcode,
      nodeIdx,
      nodeType: op.nodeType,
      bypassed: op.bypassed,
      fdnRow,
      outSlot,
      inPrimarySlot,
      inModSlot,
      delayedSlot,
      multiInSlots,
      readSignalSlots,
      routePlan,
      isTelemetryOutput: isAnchor || fdnOutputSteps.has(step),
      isTelemetryAnchor: isAnchor,
    });
  }

  const summary: PreparedPlanSummary = {
    nodeCount: nodes.length,
    instructionCount: instructions.length,
    signalSlotCount: signalSlotIds.length,
    parameterSlotCount: ir.parameterSlots.length,
    stateSlotCount: states.length,
    bufferSlotCount: buffers.length,
    routingInstructionCount,
    sampleRate,
    memoryProfile: ir.memoryProfile,
    precisionPolicy: DSP_PRECISION_POLICY,
    totalTypedArrayBytes,
    stateLayoutVersion: EXECUTOR_STATE_LAYOUT_VERSION,
    preflightEstimate: preflight,
  };

  return {
    ok: true,
    preflight,
    plan: {
      ir,
      sampleRate,
      invSr,
      srMs,
      nyquistSafe,
      memoryProfile: ir.memoryProfile,
      interpolationMode,
      enableParamSmoothing,
      diagnosticMode,
      telemetryMode,
      telemetryWindowSamples,
      signalSlotCount: signalSlotIds.length,
      signalStorage,
      signalSlotIds,
      nodes,
      nodeIndexById,
      states,
      buffers,
      instructions,
      audioFileNodeIds,
      stateLayoutVersion: EXECUTOR_STATE_LAYOUT_VERSION,
      memoryBudgetBytes: memoryLimits.memoryBudgetBytes,
      memoryLimits,
      preflightEstimate: preflight,
      signalStorageBytes,
      parameterStorageBytes,
      scalarStateBytes,
      delayBufferBytes,
      diagnosticBufferBytes,
      totalTypedArrayBytes,
      summary,
    },
    diagnostics: [],
  };
}

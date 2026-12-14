/**
 * Causal Execution Engine Public Contract & Diagnostic Types — Candles M2.3
 *
 * Pure TypeScript, zero React/DOM/WebAudio/AudioWorklet dependencies.
 * Designed for deterministic headless, offline, and real-time AudioWorklet execution
 * of Graph IR Schema v2 under `causal_topological_v1` semantics and future C++ parity.
 */

import {
  CompilerDiagnostic,
  GraphIR,
  ParameterUpdateAction,
  TemporalSemantics,
} from '../../compiler';
import { DspNodeType } from '../../contract/types';
import { MemoryProfile } from '../../memory/bufferPolicy';
import { DelayInterpolationMode } from '../../primitives/interpolation';
import { DspPrecisionPolicy } from '../../primitives/numericalPolicy';

export const EXECUTOR_STATE_LAYOUT_VERSION = 2 as const;

export type ExecutorTelemetryMode = 'normal' | 'diagnostic' | 'offline';

export type DiagnosticLevel = 'off' | 'normal' | 'diagnostic' | 'qualification';

export type PlanTransitionMemoryMode = 'replace' | 'state_transfer' | 'crossfade';

export interface MemoryBudgetLimits {
  /** Hard byte limit for total typed arrays (including transition peak when activePlanBytes > 0) */
  memoryBudgetBytes: number;
  /** Maximum node count allowed in a prepared plan */
  maxNodes: number;
  /** Maximum scheduled instruction count allowed */
  maxOperations: number;
  /** Maximum circular delay buffer slots allowed */
  maxBuffers: number;
  /** Maximum capacity in samples for a single circular buffer (per channel) */
  maxBufferCapacitySamples: number;
  /** Maximum aggregate sample capacity across all circular buffers (per channel) */
  maxAggregateBufferSamples: number;
  /** Maximum byte size for external audio assets */
  maxAssetBytes: number;
}

export const DEFAULT_EXECUTOR_MEMORY_LIMITS: MemoryBudgetLimits = {
  memoryBudgetBytes: 64 * 1024 * 1024, // 64 MB default operational cap
  maxNodes: 512,
  maxOperations: 4096,
  maxBuffers: 256,
  maxBufferCapacitySamples: 48000 * 30, // 30s @ 48 kHz per single delay line
  maxAggregateBufferSamples: 48000 * 120, // 120s aggregate per channel
  maxAssetBytes: 64 * 1024 * 1024,
};

export interface MemoryPreflightEstimate {
  ok: boolean;
  nodeCount: number;
  operationCount: number;
  bufferCount: number;
  aggregateBufferSamples: number;
  maxSingleBufferSamples: number;
  signalStorageBytes: number;
  parameterStorageBytes: number;
  scalarStateBytes: number;
  delayBufferBytes: number;
  diagnosticBufferBytes: number;
  candidateTotalBytes: number;
  activePlanBytes: number;
  transitionOverheadBytes: number;
  peakTotalBytes: number;
  budgetBytes: number;
  violations: string[];
}

export interface ExecutorOptions {
  /** Delay-line interpolation mode (default: 'cubic') */
  interpolationMode?: DelayInterpolationMode;
  /** Enable one-pole exponential parameter smoothing on hot updates (default: true) */
  enableParamSmoothing?: boolean;
  /**
   * When true, validates per-sample schedule invariants at runtime:
   *  - every consumed signal slot was written earlier in the same sample
   *  - every signal slot is written at most once per sample
   *  - every node smoother advances at most once per sample
   *  - delay buffer indices remain strictly in bounds
   */
  diagnosticMode?: boolean;
  /** Internal energy telemetry mode (default: 'normal') */
  telemetryMode?: ExecutorTelemetryMode;
  /** Optional unified diagnostic verbosity level */
  diagnosticLevel?: DiagnosticLevel;
  /** Optional hard byte limit enforced BEFORE allocation during prepare() */
  memoryBudgetBytes?: number;
  /** Optional fine-grained aggregate limits enforced BEFORE allocation */
  memoryLimits?: Partial<MemoryBudgetLimits>;
  /** Bytes currently held by an active plan when preparing a candidate plan during transition */
  activePlanBytes?: number;
  /** Transition mode used to compute peak memory overhead during preflight */
  transitionMode?: PlanTransitionMemoryMode;
}

export interface PreparedPlanSummary {
  nodeCount: number;
  instructionCount: number;
  signalSlotCount: number;
  parameterSlotCount: number;
  stateSlotCount: number;
  bufferSlotCount: number;
  routingInstructionCount: number;
  sampleRate: number;
  memoryProfile: MemoryProfile;
  precisionPolicy: DspPrecisionPolicy;
  totalTypedArrayBytes: number;
  stateLayoutVersion: number;
  preflightEstimate?: MemoryPreflightEstimate;
}

export interface ExecutorPrepareResult {
  ok: boolean;
  diagnostics: CompilerDiagnostic[];
  planSummary: PreparedPlanSummary | null;
  preflight?: MemoryPreflightEstimate;
}

export type ParameterUpdatePolicyAction =
  | 'HOT_UPDATE'
  | 'RECOMPILE_REQUIRED'
  | 'BUFFER_RESIZE_REQUIRED'
  | 'REJECTED'
  | 'RESET_REQUIRED';

export interface ParameterUpdateOptions {
  /**
   * Allow synchronous circular-buffer resize inside `updateParameter()`.
   * Default `true` for headless/offline backward compatibility; MUST be `false`
   * in the real-time AudioWorklet hot path so allocations never happen inside process().
   */
  allowSynchronousResize?: boolean;
  /** Optional override for global memory budget enforcement during resize */
  memoryBudgetBytes?: number;
}

export interface ParameterUpdateResult {
  ok: boolean;
  action: ParameterUpdateAction;
  policyAction: ParameterUpdatePolicyAction;
  applied: boolean;
  smoothingActive: boolean;
  bufferResized: boolean;
  nominalValue: number | string | number[][] | null;
  effectiveValue: number | string | number[][] | null;
  clamped: boolean;
  clampedReason?: string;
  reason: string;
}

export type NodeStateTransferDecisionKind =
  | 'full_transfer'
  | 'partial_transfer'
  | 'history_only'
  | 'reset_required'
  | 'incompatible';

export interface NodeStateTransferDecision {
  nodeId: string;
  nodeType: DspNodeType;
  decision: NodeStateTransferDecisionKind;
  transferredParams: string[];
  resetParams: string[];
  bufferAction: 'none' | 'copied' | 'resized' | 'reset';
  stateAction: 'none' | 'copied' | 'reset';
  reasons: string[];
}

export interface StateTransferReport {
  compatible: boolean;
  globalResetReason?: string;
  transferredNodeIds: string[];
  resizedBufferNodeIds: string[];
  resetNodeIds: string[];
  skippedIncompatible: Array<{ nodeId: string; reason: string }>;
  decisions: NodeStateTransferDecision[];
}

export interface RuntimeFaultEntry {
  code: string;
  message: string;
  nodeId: string | null;
  sampleIndex: number;
}

export interface RuntimeBufferLimitEvent {
  nodeId: string;
  nodeType: DspNodeType;
  paramName: string;
  requestedSamples: number;
  capacitySamples: number;
  count: number;
}

export interface RuntimeScheduleDiagnostics {
  enabled: boolean;
  samplesVerified: number;
  slotReadBeforeWriteViolations: number;
  slotDoubleWriteViolations: number;
  doubleSmoothingViolations: number;
  bufferBoundsViolations: number;
  violations: string[];
}

export interface ExecutorMemoryStats {
  profile: MemoryProfile;
  precisionPolicy: DspPrecisionPolicy;
  nodeCount: number;
  instructionCount: number;
  signalStorageBytes: number;
  parameterStorageBytes: number;
  scalarStateBytes: number;
  delayBufferBytes: number;
  diagnosticBufferBytes: number;
  audioFileBytes: number;
  totalTypedArrayBytes: number;
  bufferResizes: number;
  allocationsDuringProcess: number;
  perNode: Array<{
    nodeId: string;
    nodeType: DspNodeType;
    capacitySamples: number;
    allocatedBytes: number;
  }>;
}

export interface ExecutorNodeEnergyEntry {
  nodeId: string;
  nodeType: DspNodeType;
  energy: number;
  energyL: number;
  energyR: number;
  rms: number;
  capacitySamples: number;
}

export interface ExecutorInternalEnergyReport {
  totalBufferEnergy: number;
  maxNodeEnergy: number;
  rms: number;
  perNode: ExecutorNodeEnergyEntry[];
}

export interface ExecutorPerOutputTelemetry {
  outputPort: string;
  peak: number;
  energy: number;
  energyL: number;
  energyR: number;
  rms: number;
}

export interface StereoFdnLineTelemetry {
  lineIndex: number;
  delaySamples: number;
  delayMs: number;
  capacitySamples: number;
  monoBufferBytes: number;
  peak: number;
  rms: number;
  accumulatedEnergy: number;
  storedBufferEnergy: number;
  faultCount: number;
  /** M3.4: Read-tap RMS energy & instantaneous modulated delay diagnostics */
  readSignalRms?: number;
  allocatedCapacityEnergy?: number;
  instantaneousDelaySamples?: number;
  modDepthSamples?: number;
  modActive?: boolean;
}

export interface StereoFdnMemoryTelemetry {
  dimension: number;
  monoDelayBytes: number;
  stereoEquivalentDelayBytes: number;
  savingsBytes: number;
  fastPath: string;
  absorptionMode?: string;
  absorptionTopology?: string;
  freezeEligibility?: string;
  stabilityClass?: string;
  /** M3.4: Explicit extraction tap convention, modulation summary & energy window flag */
  extractionTapPosition?: string;
  sigmaMaxAUpperBound?: number;
  modulationEnabled?: boolean;
  modulationMode?: string;
  modulationInterpolation?: string;
  modulationFreezePolicy?: string;
  energyWindowTimeVarying?: boolean;
}

export interface ExecutorNodeTelemetrySnapshot {
  nodeId: string;
  nodeType: DspNodeType;
  peak: number;
  rms: number;
  sampleCount: number;
  outputCount: number;
  channelEnergyL: number;
  channelEnergyR: number;
  lastWindowEnergy: number;
  prevWindowEnergy: number;
  energyGrowthDetected: boolean;
  excessiveAmplitudeCount: number;
  nonFiniteCount: number;
  recoveryCount: number;
  perOutput?: ExecutorPerOutputTelemetry[];
  stereoFdnLines?: StereoFdnLineTelemetry[];
  stereoFdnMemory?: StereoFdnMemoryTelemetry;
}

export interface ExecutorDiagnostics {
  executorVersion: string;
  stateLayoutVersion: number;
  compilerVersion: string | null;
  irSchemaVersion: number | null;
  temporalSemantics: TemporalSemantics;
  precisionPolicy: DspPrecisionPolicy;
  interpolationMode: DelayInterpolationMode;
  enableParamSmoothing: boolean;
  telemetryMode: ExecutorTelemetryMode;
  sourceGraphSignature: string | null;
  compilationSignature: string | null;
  scheduleSignature: string | null;
  integrityHashSha256: string | null;
  sampleRate: number;
  samplesProcessed: number;
  blocksProcessed: number;
  resetCount: number;
  panicCount: number;
  paramUpdateCount: number;
  bufferResizeCount: number;
  faults: RuntimeFaultEntry[];
  faultCount: number;
  overflowCount: number;
  nonFiniteCount: number;
  recoveryCount: number;
  bufferLimitEvents: RuntimeBufferLimitEvent[];
  missingAudioAssetNodeIds: string[];
  scheduleDiagnostics: RuntimeScheduleDiagnostics;
  nodeTelemetry: ExecutorNodeTelemetrySnapshot[];
}

export interface ExecutorTraceDiffuserStageSnapshot {
  stageIndex: number;
  gain: number;
  delayLenL: number;
  delayLenR: number;
  ptrLBefore: number;
  ptrRBefore: number;
  ptrLAfter: number;
  ptrRAfter: number;
  delayedL: number;
  delayedR: number;
  writtenL: number;
  writtenR: number;
  outL: number;
  outR: number;
}

export interface ExecutorTraceDiffuserSnapshot {
  nodeId: string;
  inputL: number;
  inputR: number;
  baseGain: number;
  stages: ExecutorTraceDiffuserStageSnapshot[];
  outputL: number;
  outputR: number;
}

export interface ExecutorTraceFdnLineSnapshot {
  lineIndex: number;
  nominalDelaySamples: number;
  capacitySamples: number;
  instantDelaySamples: number;
  intDelayD0: number;
  fracMu: number;
  modActive: boolean;
  modMode: string;
  modInterpolation: string;
  modDepthTargetSamples: number;
  modDepthCurrSamplesBefore: number;
  modDepthCurrSamplesAfter: number;
  modPhaseBefore: number;
  modPhaseAfter: number;
  modPhaseInc: number;
  modOscOutput: number;
  modPrngStateBefore: number;
  modPrngStateAfter: number;
  writePtrBefore: number;
  writePtrAfter: number;
  readSample: number;
  absorbedSample: number;
  s1Z1Before: number;
  s1Z2Before: number;
  s2Z1Before: number;
  s2Z2Before: number;
  s1Z1After: number;
  s1Z2After: number;
  s2Z1After: number;
  s2Z2After: number;
  matrixOutSample: number;
  injectionSample: number;
  writtenSampleFloat64: number;
  writtenSampleFloat32: number;
  storedEnergyBefore: number;
  storedEnergyAfter: number;
}

export interface ExecutorTraceFdnSnapshot {
  nodeId: string;
  dimension: number;
  extractionTapPosition: string;
  freezeRequested: boolean;
  modFreezeRampingToStatic: boolean;
  effectiveFreeze: boolean;
  modIsStaticFastPathBefore: boolean;
  modIsStaticFastPathAfter: boolean;
  absSmoothingActiveBefore: boolean;
  absSmoothingActiveAfter: boolean;
  smoothRt60SecAfter: number;
  smoothHfRatioAfter: number;
  smoothLfRatioAfter: number;
  wetMix: number;
  dryMix: number;
  preMixWetL: number;
  preMixWetR: number;
  inputL: number;
  inputR: number;
  outputL: number;
  outputR: number;
  totalStoredEnergyBefore: number;
  totalStoredEnergyAfter: number;
  filterStateEnergyBefore: number;
  filterStateEnergyAfter: number;
  lines: ExecutorTraceFdnLineSnapshot[];
}

export interface ExecutorTraceSampleSnapshot {
  sampleIndex: number;
  samplesProcessedSinceReset: number;
  resetCount: number;
  sampleIndexConvention: 'ZERO_BASED_GLOBAL_SAMPLE';
  beforeAfterSemantics: 'BEFORE_CAPTURED_PRIOR_TO_INSTRUCTION_LOOP_AFTER_CAPTURED_POST_WRITE_STATE';
  inputL: number;
  inputR: number;
  outputL: number;
  outputR: number;
  activeSmoothNodeCountBefore: number;
  activeSmoothNodeCountAfter: number;
  diffusers: ExecutorTraceDiffuserSnapshot[];
  fdns: ExecutorTraceFdnSnapshot[];
  diagnostics: {
    nonFiniteCount: number;
    overflowCount: number;
    faultCount: number;
    recoveryCount: number;
  };
}

export interface ExecutorDetailedFdnEnergyBreakdown {
  nodeId: string;
  dimension: number;
  nominalWindowEnergy: number;
  fullCapacityEnergy: number;
  filterStateEnergy: number;
  perLineNominalEnergy: number[];
  perLineFullCapacityEnergy: number[];
  perLineFilterStateEnergy: number[];
}

export interface ExecutorDetailedInternalEnergyReport {
  totalBufferEnergy: number;
  totalFdnNominalWindowEnergy: number;
  totalFdnFullCapacityEnergy: number;
  totalFilterStateEnergy: number;
  totalTankEnergy: number;
  fdnEnergyWindowDefinition: 'NOMINAL_DELAY_WINDOW_M_I';
  perNode: ExecutorNodeEnergyEntry[];
  fdnBreakdown: ExecutorDetailedFdnEnergyBreakdown[];
}

export interface CausalExecutor {
  prepare(ir: GraphIR, options?: ExecutorOptions): ExecutorPrepareResult;
  processSample(inL: number, inR: number): readonly [number, number];
  processBlock(
    inL: Float32Array | Float64Array | null,
    inR: Float32Array | Float64Array | null,
    outL: Float32Array | Float64Array | null,
    outR: Float32Array | Float64Array | null,
    numSamples: number,
  ): void;
  reset(): void;
  panic(): void;
  updateParameter(
    nodeId: string,
    paramName: string,
    nextValue: number | string | number[][],
    options?: ParameterUpdateOptions,
  ): ParameterUpdateResult;
  transferCompatibleStateFrom(previous: CausalExecutor): StateTransferReport;
  setAudioFile(
    nodeId: string,
    bufferL: Float32Array,
    bufferR?: Float32Array | null,
    playing?: boolean,
  ): void;
  removeAudioFile?(nodeId: string): void;
  playAudioFile(nodeId: string, playing: boolean, resetPtr?: boolean): void;
  triggerLatencyPing(nodeId: string): void;
  getLatencyResult(nodeId: string): number | null;
  getInternalBufferEnergy(): ExecutorInternalEnergyReport;
  getDetailedInternalEnergy?(): ExecutorDetailedInternalEnergyReport;
  enableReferenceTrace?(checkpointSamples: number[]): void;
  disableReferenceTrace?(): void;
  clearReferenceTrace?(): void;
  getReferenceTraceSnapshots?(): ExecutorTraceSampleSnapshot[];
  getMemoryStats(): ExecutorMemoryStats;
  getDiagnostics(): ExecutorDiagnostics;
  getPreparedIR(): GraphIR | null;
  dispose(): void;
}

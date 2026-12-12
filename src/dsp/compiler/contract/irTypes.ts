/**
 * Serializable Graph IR, Schedule, Resource Plan & Diagnostics Schema — Candles M2.1
 *
 * Architectural Layer 3:
 *   Visual Graph (React Flow) -> Normalized DspGraph (Layer 2) -> Graph IR (Layer 3)
 *
 * Every type in this module is pure JSON-serializable data (no functions, no class
 * instances, no DOM/React/AudioWorklet references) so GraphIR can be deterministically
 * hashed, exported, validated, and consumed by future M2.2 JS/WASM/C++ backends.
 */

import { DspNodeType, SourceChannelMode } from '../../contract/types';
import { MemoryProfile } from '../../memory/bufferPolicy';
import { MatrixFastPathKind } from '../../primitives/matrices';
import { SafeMathAstNode } from '../../primitives/safeMathExpr';
import { GraphIRExecutionNotice, TemporalSemantics } from './temporalSemantics';

// ---------------------------------------------------------------------------
// 1. Diagnostics (M2.1.21)
// ---------------------------------------------------------------------------

export type CompilerDiagnosticSeverity = 'error' | 'warning' | 'info';

export type CompilerDiagnosticCode =
  | 'ALGEBRAIC_CYCLE'
  | 'UNSUPPORTED_PRIMITIVE_LOWERING'
  | 'UNKNOWN_TEMPORAL_DEPENDENCY'
  | 'INVALID_PORT_DEPENDENCY'
  | 'INVALID_STATE_ORDER'
  | 'UNRESOLVED_SIGNAL_SLOT'
  | 'INVALID_EXECUTION_SCHEDULE'
  | 'MEMORY_BUDGET_EXCEEDED'
  | 'PARAMETER_REQUIRES_RECOMPILE'
  | 'BYPASS_INVALIDATES_CAUSALITY'
  | 'LEGACY_ONLY_GRAPH'
  | 'INVALID_IR_SCHEMA'
  | 'UNSUPPORTED_IR_VERSION'
  | 'INVALID_PARAMETER_VALUE'
  | 'INVALID_PORT_BINDING'
  | 'UNSAFE_EXPRESSION'
  | 'MISSING_AUDIO_ASSET';

export interface CompilerDiagnostic {
  code: CompilerDiagnosticCode;
  severity: CompilerDiagnosticSeverity;
  message: string;
  nodeIds: string[];
  edgeIds: string[];
  portIds: string[];
  operationIds: string[];
  cyclePath?: string[];
  suggestion?: string;
}

// ---------------------------------------------------------------------------
// 2. Primitive Contracts & Parameter Classification (M2.1.6 – M2.1.10)
// ---------------------------------------------------------------------------

export type ParameterMutabilityClass = 'structural' | 'runtime_mutable' | 'conditional';

export type ParameterUpdateAction =
  | 'hot_update_only'
  | 'buffer_resize_required'
  | 'recompile_required_causality_change'
  | 'recompile_required_structural'
  | 'invalid_update';

export interface ParameterMutabilitySpec {
  name: string;
  mutability: ParameterMutabilityClass;
  canAffectDirectFeedthrough: boolean;
  canAffectBufferCapacity: boolean;
  canAffectRoutingOrTopology: boolean;
  conditionNote?: string;
}

export type DirectFeedthroughStatus = 'always' | 'never' | 'conditional';

export type ChannelCouplingMode =
  | 'independent_lr'
  | 'coupled_stereo'
  | 'mono_broadcast'
  | 'control_scalar';

export type NodeCategory =
  | 'io_source'
  | 'io_sink'
  | 'delay_stateful'
  | 'filter_stateful'
  | 'modulation_stateful'
  | 'matrix_memoryless'
  | 'mixing_memoryless'
  | 'nonlinear_stateful'
  | 'control_source'
  | 'control_math'
  | 'diagnostic_probe';

export interface ResolvedFeedthroughPair {
  inputPortId: string;
  outputPortId: string;
  isControlParam: boolean;
  hasDirectFeedthrough: boolean;
  channelCoupling: ChannelCouplingMode;
  reason: string;
  /** True when the feedthrough depends on a conditional parameter (e.g., mix, gain, bypass, tap delay) */
  isConditional: boolean;
}

export interface NodeTemporalResolution {
  nodeId: string;
  nodeType: DspNodeType;
  bypassed: boolean;
  isStateful: boolean;
  supportsStateSplit: boolean;
  minIntrinsicDelaySamples: number;
  /** Feedthrough pairs for all relevant input/param -> output ports of this node instance */
  feedthroughPairs: ResolvedFeedthroughPair[];
  /** True if bypass specifically introduced direct feedthrough that would not exist when active */
  bypassIntroducedDirectFeedthrough: boolean;
  /** Input/CV ports read during READ_STATE (when supportsStateSplit is true) */
  readStateInputPorts: string[];
  /** Input/CV ports read during COMPUTE (or single-op compute when not split) */
  computeInputPorts: string[];
  /** Input/CV ports read during WRITE_STATE (when supportsStateSplit is true) */
  writeStateInputPorts: string[];
  /** Parameter names consumed during READ_STATE (when supportsStateSplit is true) */
  readStateParams: string[];
  /** Parameter names consumed during COMPUTE (or single-op compute when not split) */
  computeParams: string[];
  /** Parameter names consumed during WRITE_STATE (when supportsStateSplit is true) */
  writeStateParams: string[];
  /** Output ports produced by READ_STATE (if split) or COMPUTE */
  primaryOutputPorts: string[];
  /** Explicit conditional causality assumptions relied upon by this resolution */
  causalityAssumptions: CausalityAssumption[];
  notes: string[];
}

export type CausalityAssumptionKind =
  | 'zero_gain'
  | 'full_wet_mix'
  | 'nonzero_tap_delay'
  | 'active_not_bypassed'
  | 'sparse_matrix_entry'
  | 'unused_math_var';

export interface CausalityAssumption {
  nodeId: string;
  nodeType: DspNodeType;
  paramName: string;
  kind: CausalityAssumptionKind;
  expectedValue: number | boolean | string;
  note: string;
}

// ---------------------------------------------------------------------------
// 3. Slots & Routing (M2.1.14, M2.1.15, M2.1.17)
// ---------------------------------------------------------------------------

export type SignalChannelLayout = 'stereo' | 'mono_control';

export interface SignalSlot {
  id: string;
  kind: 'signal';
  layout: SignalChannelLayout;
  producerOpId: string;
  sourceNodeId: string;
  sourcePortId: string;
  consumerOpIds: string[];
  /** Byte width per sample frame (stereo f32 = 8 bytes, mono control f32 = 4 bytes) */
  frameBytes: number;
}

export type IRParameterValue =
  | {
      kind: 'scalar';
      value: number;
    }
  | {
      kind: 'matrix';
      rows: number;
      columns: number;
      /** Full exact row-major IEEE-754 coefficients (length === rows * columns) */
      coefficients: number[];
      matrixKind: MatrixFastPathKind;
    }
  | {
      kind: 'number_array';
      values: number[];
    }
  | {
      kind: 'expression';
      source: string;
      compiledAst: SafeMathAstNode | null;
      parseError?: string;
    };

export interface ParameterSlot {
  id: string;
  kind: 'parameter';
  nodeId: string;
  nodeType: DspNodeType;
  paramName: string;
  valueKind: 'scalar' | 'matrix' | 'number_array' | 'expression';
  mutability: ParameterMutabilityClass;
  hasCvModulation: boolean;
  cvSignalSlotId: string | null;
  /** Full exact typed parameter value preserved for executable IR v2 */
  value: IRParameterValue;
  /** Parameter smoothing time constant in milliseconds (0 = unsmoothed) */
  smoothingTimeMs: number;
  /** Human-readable display summary (never used by the executor for math) */
  valueSummary: number | string;
}

export interface StateFieldSpec {
  name: string;
  format: 'float64' | 'int32' | 'float32_array';
  length: number;
  initialValue: number;
}

export interface StateSlot {
  id: string;
  kind: 'state';
  nodeId: string;
  nodeType: DspNodeType;
  stateKind:
    | 'circular_delay_cursor'
    | 'filter_memory'
    | 'oscillator_phase'
    | 'envelope_follower'
    | 'phaser_allpass_bank'
    | 'diagnostic_ring_buffer'
    | 'latency_probe_state'
    | 'audio_file_cursor'
    | 'diffuser_bank_state'
    | 'nested_allpass_state'
    | 'mod_allpass_state'
    | 'stereo_fdn_state';
  scalarFieldCount: number;
  logicalBytes: number;
  /** Explicit deterministic typed state field layout for M2.2 executor & future C++ codegen */
  fields: StateFieldSpec[];
  readerOpIds: string[];
  writerOpIds: string[];
  initialValuePolicy: 'zeroed_deterministic' | 'pitchshift_phase_0_25' | 'chorus_triphase';
}

export interface BufferSlot {
  id: string;
  kind: 'buffer';
  nodeId: string;
  nodeType: DspNodeType;
  channels: number;
  sampleFormat: 'float32';
  requestedDelayMs: number;
  modulationMarginMs: number;
  requiredSamples: number;
  interpolationGuardSamples: number;
  capacitySamples: number;
  allocatedBytes: number;
  profile: MemoryProfile;
  reason: string;
  readerOpIds: string[];
  writerOpIds: string[];
}

export interface CompiledEdgeTransfer {
  edgeId: string;
  sourceNodeId: string;
  sourcePortId: string;
  sourceSignalSlotId: string;
  sourceChannel: SourceChannelMode;
  targetChannel: 'l' | 'r' | 'both';
  /** Deterministic accumulation index (0..N-1) within fan-in target port */
  accumulationOrder: number;
}

export interface CompiledRoutingDescriptor {
  id: string;
  targetNodeId: string;
  targetPortId: string;
  isControlPort: boolean;
  outputSignalSlotId: string;
  transfers: CompiledEdgeTransfer[];
  fanInCount: number;
}

// ---------------------------------------------------------------------------
// 4. IR Operations & Traceability (M2.1.10, M2.1.14)
// ---------------------------------------------------------------------------

export type IROperationKind =
  | 'IO_INPUT'
  | 'IO_OUTPUT'
  | 'ROUTE_SIGNAL'
  | 'READ_STATE'
  | 'COMPUTE'
  | 'WRITE_STATE';

export interface OperationTraceability {
  dspNodeId: string;
  dspNodeType: DspNodeType;
  visualNodeId: string;
  macroOrigin?: {
    macroId: string;
    macroInstanceNodeId: string;
    internalNodeId: string;
  };
  sourceEdgeIds?: string[];
}

export interface OperationInputBinding {
  portId: string;
  /** Resolved signal slot ID, or null when the port is disconnected (uses defaultValue=0) */
  signalSlotId: string | null;
  isControlPort: boolean;
  defaultValue: number;
}

export interface OperationOutputBinding {
  portId: string;
  signalSlotId: string;
}

export interface IROperation {
  id: string;
  kind: IROperationKind;
  nodeId: string;
  nodeType: DspNodeType;
  label: string;
  bypassed: boolean;
  /** Explicit per-port input bindings preserving positional/port correspondence even for disconnected ports */
  inputBindings: OperationInputBinding[];
  /** Explicit per-port output bindings */
  outputBindings: OperationOutputBinding[];
  /** Connected signal slots read instantaneously during this operation */
  inputSignalSlotIds: string[];
  /** Signal slots written during this operation */
  outputSignalSlotIds: string[];
  /** Parameter slots consumed specifically by THIS operation phase */
  parameterSlotIds: string[];
  /** State slots read by this operation (previous-sample state for READ_STATE, or internal state) */
  readStateSlotIds: string[];
  /** State slots written by this operation (for next sample n+1) */
  writeStateSlotIds: string[];
  /** Delay buffer slots read by this operation */
  readBufferSlotIds: string[];
  /** Delay buffer slots written by this operation */
  writeBufferSlotIds: string[];
  /** Present when kind === 'ROUTE_SIGNAL' */
  routingDescriptorId?: string;
  /** Output ports produced by this op (for traceability) */
  outputPortIds: string[];
  /** Input ports consumed by this op (for traceability) */
  inputPortIds: string[];
  traceability: OperationTraceability;
}

// ---------------------------------------------------------------------------
// 5. Dependency Graph, SCC & Algebraic Cycles (M2.1.11 – M2.1.13)
// ---------------------------------------------------------------------------

export type DependencyEdgeKind =
  | 'instantaneous_signal'
  | 'instantaneous_param'
  | 'previous_state'
  | 'state_read_before_write'
  | 'structural';

export interface IRDependency {
  id: string;
  fromOpId: string;
  toOpId: string;
  kind: DependencyEdgeKind;
  /** True iff this dependency enforces `fromOpId` MUST execute before `toOpId` in sample `n` */
  enforcesWithinSampleOrder: boolean;
  /** True iff this edge belongs to the instantaneous signal/CV dataflow subgraph G_instantaneous */
  isInstantaneousDataflow: boolean;
  sourceNodeId: string;
  targetNodeId: string;
  sourcePortId?: string;
  targetPortId?: string;
  sourceEdgeId?: string;
  signalSlotId?: string;
  stateSlotId?: string;
  bufferSlotId?: string;
  reason: string;
}

export interface StronglyConnectedComponent {
  id: string;
  operationIds: string[];
  nodeIds: string[];
  isTrivial: boolean;
  hasSelfLoop: boolean;
  containsAlgebraicCycle: boolean;
}

export interface AlgebraicCycleReport {
  id: string;
  operationIds: string[];
  nodeIds: string[];
  edgeIds: string[];
  portIds: string[];
  cyclePath: string[];
  involvesCvDependency: boolean;
  involvesBypassedNode: boolean;
  involvesMacroExpandedNode: boolean;
  explanation: string;
  suggestions: string[];
}

export interface DependencyAnalysisSummary {
  totalOperations: number;
  totalDependencies: number;
  instantaneousSignalCount: number;
  instantaneousParamCount: number;
  previousStateCount: number;
  stateReadBeforeWriteCount: number;
  structuralCount: number;
  /** SCCs computed on the full dependency graph (including previous_state edges) — shows all feedback loops */
  fullGraphSccs: StronglyConnectedComponent[];
  /** SCCs computed strictly on the within-sample ordering graph (instantaneous + read-before-write) */
  instantaneousSccs: StronglyConnectedComponent[];
  algebraicCycles: AlgebraicCycleReport[];
  hasAlgebraicCycles: boolean;
}

// ---------------------------------------------------------------------------
// 6. Schedule & Verification (M2.1.16)
// ---------------------------------------------------------------------------

export interface ScheduleVerificationReport {
  valid: boolean;
  checkedOperationCount: number;
  checkedDependencyCount: number;
  allOperationsPresentOnce: boolean;
  allInstantaneousDepsSatisfied: boolean;
  allStateReadBeforeWriteSatisfied: boolean;
  allSignalSlotsDefinedBeforeUse: boolean;
  allParameterSlotsResolved: boolean;
  allStateAndBufferSlotsResolved: boolean;
  errors: string[];
}

export interface ExecutionSchedule {
  algorithm: 'kahn_deterministic_lexicographic';
  orderedOperationIds: string[];
  /** Logical topological depth (0 = sources / state reads with no instantaneous predecessors) */
  operationDepths: Record<string, number>;
  criticalPathLength: number;
  /** Deterministic SHA-256 hash of the ordered operation IDs and their dependency bindings */
  scheduleSignature: string;
  verification: ScheduleVerificationReport;
}

// ---------------------------------------------------------------------------
// 7. Resource Planning, Lifetimes & Cost Inventory (M2.1.18 – M2.1.20)
// ---------------------------------------------------------------------------

export interface SlotLifetime {
  slotId: string;
  layout: SignalChannelLayout;
  frameBytes: number;
  birthStep: number;
  lastUseStep: number;
  spanSteps: number;
  /** Preliminary greedy coloring register/alias group index (conceptual — does NOT mutate IR) */
  conceptualAliasGroup: number;
}

export interface ComputationalCostEstimate {
  /** Strictly per-sample static operation-count inventory (NOT fake MCPS or CPU %!) */
  addSubOpsPerSample: number;
  mulOpsPerSample: number;
  bufferReadsPerSample: number;
  bufferWritesPerSample: number;
  interpolationsPerSample: number;
  matrixMulOpsPerSample: number;
  transcendentalOpsPerSample: number;
  dynamicCoeffUpdatesPerSample: number;
  hasDataDependentOperations: boolean;
  dataDependentNodeIds: string[];
  disclaimer: string;
}

export interface ResourcePlan {
  sampleRate: number;
  memoryProfile: MemoryProfile;
  budgetBytes: number;
  exceedsBudget: boolean;
  /** Distinct honest memory categories (never conflates JS heap with MCU SRAM) */
  logicalSignalSlotBytes: number;
  logicalStateBytes: number;
  dspDelayBufferBytes: number;
  totalLogicalDspBytes: number;
  estimatedJsRuntimeOverheadBytes: number;
  estimatedTotalJsWorkingSetBytes: number;
  /** Conceptual C++/compiled backend footprint (flat typed buffers + scalar states + aliased signal registers) */
  conceptualCompiledBackendBytes: number;
  signalSlotCount: number;
  conceptualAliasedSignalSlotCount: number;
  conceptualSignalSlotSavingsBytes: number;
  parameterSlotCount: number;
  stateSlotCount: number;
  bufferSlotCount: number;
  slotLifetimes: SlotLifetime[];
  computationalCost: ComputationalCostEstimate;
  disclaimer: string;
}

// ---------------------------------------------------------------------------
// 8. Complete Graph IR & Compile Result (M2.1.4)
// ---------------------------------------------------------------------------

export interface GraphIRSignatures {
  /** Hash of normalized DspGraph + temporalSemantics (reuses M1.3.1 signature scheme) */
  sourceGraphSignature: string;
  /** Deterministic SHA-256 hash of canonical GraphIR structure (excluding volatile timestamps) */
  compilationSignature: string;
  /** Deterministic SHA-256 hash of ExecutionSchedule (null when compilation failed before scheduling) */
  scheduleSignature: string | null;
  /** Integrity SHA-256 over the full canonical serialized IR payload */
  integrityHashSha256: string;
}

export interface GraphIR {
  irSchemaVersion: number;
  compilerVersion: string;
  dspContractVersion: number;
  temporalSemantics: TemporalSemantics;
  executionNotice: GraphIRExecutionNotice;
  /** True if compiled with conservative direct-feedthrough assumptions for runtime-mutable/smoothed parameters */
  conservativeCausality: boolean;
  sampleRate: number;
  memoryProfile: MemoryProfile;
  sourceSummary: {
    originalVisualNodeCount?: number;
    expandedDspNodeCount: number;
    dspEdgeCount: number;
    macroExpandedNodeCount: number;
    presetName?: string;
  };
  nodeTemporalResolutions: NodeTemporalResolution[];
  /** Explicit conditional causality assumptions relied upon by the compiled schedule */
  causalityAssumptions: CausalityAssumption[];
  signalSlots: SignalSlot[];
  parameterSlots: ParameterSlot[];
  stateSlots: StateSlot[];
  bufferSlots: BufferSlot[];
  routingDescriptors: CompiledRoutingDescriptor[];
  operations: IROperation[];
  dependencies: IRDependency[];
  dependencyAnalysis: DependencyAnalysisSummary;
  schedule: ExecutionSchedule | null;
  resourcePlan: ResourcePlan;
  diagnostics: CompilerDiagnostic[];
  signatures: GraphIRSignatures;
}

export type CompileStatus = 'compiled' | 'compiled_with_warnings' | 'failed';

export interface CompileOptions {
  sampleRate?: number;
  memoryProfile?: MemoryProfile;
  temporalSemantics?: TemporalSemantics;
  memoryBudgetBytes?: number;
  presetName?: string;
  originalVisualNodeCount?: number;
  /**
   * Strategy A (M2.2.0-D): When true, runtime-mutable/smoothed conditional parameters
   * (allpass.gain, pitchShift.mix, chorus.mix, mixer gains, fdn decay) conservatively
   * preserve direct feedthrough so runtime updates & smoothing tails never invalidate the schedule.
   * Defaults to false (static zero-feedthrough specialization with strict runtime assumption checks).
   */
  conservativeCausality?: boolean;
}

export interface CompileResult {
  ok: boolean;
  status: CompileStatus;
  executionNotice: GraphIRExecutionNotice;
  ir: GraphIR | null;
  diagnostics: CompilerDiagnostic[];
  compileTimeMs: number;
  /** Explicit legacy-only classification when graph fails causal compilation due to algebraic cycle */
  legacyOnly: boolean;
}

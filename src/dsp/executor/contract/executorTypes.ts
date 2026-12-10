/**
 * Causal Execution Engine Public Contract & Diagnostic Types — Candles M2.2
 *
 * Pure TypeScript, zero React/DOM/WebAudio/AudioWorklet dependencies.
 * Designed for deterministic headless/offline execution of Graph IR Schema v2
 * under `causal_topological_v1` semantics and future C++ parity.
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

export type ExecutorTelemetryMode = 'normal' | 'diagnostic' | 'offline';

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
  /** Optional hard byte limit enforced during prepare() */
  memoryBudgetBytes?: number;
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
}

export interface ExecutorPrepareResult {
  ok: boolean;
  diagnostics: CompilerDiagnostic[];
  planSummary: PreparedPlanSummary | null;
}

export interface ParameterUpdateResult {
  ok: boolean;
  action: ParameterUpdateAction;
  applied: boolean;
  smoothingActive: boolean;
  bufferResized: boolean;
  reason: string;
}

export interface StateTransferReport {
  transferredNodeIds: string[];
  resizedBufferNodeIds: string[];
  resetNodeIds: string[];
  skippedIncompatible: Array<{ nodeId: string; reason: string }>;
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
  rms: number;
  capacitySamples: number;
}

export interface ExecutorInternalEnergyReport {
  totalBufferEnergy: number;
  maxNodeEnergy: number;
  rms: number;
  perNode: ExecutorNodeEnergyEntry[];
}

export interface ExecutorNodeTelemetrySnapshot {
  nodeId: string;
  nodeType: DspNodeType;
  peak: number;
  rms: number;
  sampleCount: number;
  lastWindowEnergy: number;
  prevWindowEnergy: number;
  excessiveAmplitudeCount: number;
  nonFiniteCount: number;
  recoveryCount: number;
}

export interface ExecutorDiagnostics {
  executorVersion: string;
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
  ): ParameterUpdateResult;
  transferCompatibleStateFrom(previous: CausalExecutor): StateTransferReport;
  setAudioFile(
    nodeId: string,
    bufferL: Float32Array,
    bufferR?: Float32Array | null,
    playing?: boolean,
  ): void;
  playAudioFile(nodeId: string, playing: boolean, resetPtr?: boolean): void;
  triggerLatencyPing(nodeId: string): void;
  getLatencyResult(nodeId: string): number | null;
  getInternalBufferEnergy(): ExecutorInternalEnergyReport;
  getMemoryStats(): ExecutorMemoryStats;
  getDiagnostics(): ExecutorDiagnostics;
  getPreparedIR(): GraphIR | null;
  dispose(): void;
}

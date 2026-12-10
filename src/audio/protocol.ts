/**
 * Versioned Main-Thread <-> AudioWorklet Runtime Message Protocol — Candles M2.3
 *
 * Pure TypeScript contract defining:
 *  - Explicit dual-engine selection (`legacy_jacobi_1sample` | `causal_topological_v1`)
 *  - Versioned request/response messages with `requestId`, `graphRevision`, `planRevision`
 *  - Explicit runtime lifecycle states (`IDLE`, `COMPILING`, `PREPARING`, `READY`, `ACTIVE`,
 *    `TRANSITIONING`, `REJECTED`, `ERROR`)
 *  - Audibly safe transition strategies (`state_preserving_swap`, `linear_crossfade`,
 *    `fade_out_swap_fade_in`)
 *  - Diagnostic levels (`off`, `normal`, `diagnostic`, `qualification`)
 */

import { CompilerDiagnostic, GraphIR, TemporalSemantics } from '../dsp/compiler';
import { DspGraph } from '../dsp/contract/types';
import {
  DiagnosticLevel,
  ExecutorDiagnostics,
  ExecutorMemoryStats,
  MemoryPreflightEstimate,
  ParameterUpdateResult,
  PreparedPlanSummary,
  StateTransferReport,
} from '../dsp/executor';
import { MemoryProfile } from '../dsp/memory/bufferPolicy';
import { DelayInterpolationMode } from '../dsp/primitives/interpolation';

export const RUNTIME_PROTOCOL_VERSION = 1 as const;

export type RuntimeEngineState =
  | 'IDLE'
  | 'COMPILING'
  | 'PREPARING'
  | 'READY'
  | 'ACTIVE'
  | 'TRANSITIONING'
  | 'REJECTED'
  | 'ERROR';

export type TransitionStrategy =
  | 'state_preserving_swap'
  | 'linear_crossfade'
  | 'fade_out_swap_fade_in';

export interface ProtocolEnvelope {
  schemaVersion: typeof RUNTIME_PROTOCOL_VERSION;
  requestId: number;
  graphRevision: number;
  planRevision: number;
  engineType: TemporalSemantics;
}

export interface ParameterUpdateItem {
  nodeId: string;
  paramName: string;
  value: number | string | number[][];
}

export interface PreparePlanOptions {
  memoryProfile?: MemoryProfile;
  interpolationMode?: DelayInterpolationMode;
  diagnosticLevel?: DiagnosticLevel;
  enableParamSmoothing?: boolean;
  memoryBudgetBytes?: number;
  transitionStrategy?: TransitionStrategy;
  preserveState?: boolean;
  resetState?: boolean;
}

export type WorkletInboundMessage =
  | (ProtocolEnvelope & {
      type: 'PREPARE_PLAN';
      ir?: GraphIR;
      legacyGraph?: DspGraph;
      options?: PreparePlanOptions;
      autoActivate?: boolean;
    })
  | (ProtocolEnvelope & {
      type: 'ACTIVATE_PLAN';
      transitionStrategy?: TransitionStrategy;
      preserveState?: boolean;
      resetState?: boolean;
    })
  | (ProtocolEnvelope & {
      type: 'UPDATE_PARAMETERS';
      updates: ParameterUpdateItem[];
      legacyGraph?: DspGraph;
      sentAtMs?: number;
    })
  | (ProtocolEnvelope & {
      type: 'SET_ENGINE';
      transitionStrategy?: TransitionStrategy;
    })
  | (ProtocolEnvelope & {
      type: 'RESET';
    })
  | (ProtocolEnvelope & {
      type: 'PANIC';
    })
  | (ProtocolEnvelope & {
      type: 'SET_AUDIO_ASSET';
      nodeId: string;
      left: Float32Array;
      right: Float32Array | null;
      assetSampleRate: number;
      playing: boolean;
    })
  | (ProtocolEnvelope & {
      type: 'REMOVE_AUDIO_ASSET';
      nodeId: string;
    })
  | (ProtocolEnvelope & {
      type: 'PLAY_AUDIO_ASSET';
      nodeId: string;
      playing: boolean;
      resetPtr?: boolean;
    })
  | (ProtocolEnvelope & {
      type: 'TRIGGER_LATENCY_PING';
      nodeId: string;
    })
  | (ProtocolEnvelope & {
      type: 'SET_DIAGNOSTIC_LEVEL';
      diagnosticLevel: DiagnosticLevel;
    })
  | (ProtocolEnvelope & {
      type: 'REQUEST_DIAGNOSTICS';
    })
  | (ProtocolEnvelope & {
      type: 'SET_INPUT_GAIN';
      value: number;
    });

export interface WorkletPerformanceSnapshot {
  protocolVersion: typeof RUNTIME_PROTOCOL_VERSION;
  activeEngine: TemporalSemantics;
  runtimeState: RuntimeEngineState;
  diagnosticLevel: DiagnosticLevel;
  sampleRate: number;
  quantumSize: number;
  quantumBudgetMs: number;
  clockAvailable: boolean;
  lastQuantumDurationMs: number | null;
  avgQuantumDurationMs: number | null;
  maxQuantumDurationMs: number | null;
  quantumBudgetFraction: number | null;
  quantaProcessed: number;
  samplesProcessed: number;
  activeGraphRevision: number;
  activePlanRevision: number;
  pendingPlanRevision: number | null;
  activeCompilationSignature: string | null;
  activeScheduleSignature: string | null;
  memoryBytes: number;
  audioAssetBytes: number;
  faultCount: number;
  bufferLimitCount: number;
  transitionCount: number;
  lastTransitionStrategy: TransitionStrategy | null;
  lastPrepareMs: number | null;
  lastParamUpdateApplyMs: number | null;
}

export interface WorkletDiagnosticsPayload {
  performance: WorkletPerformanceSnapshot;
  causalDiagnostics: ExecutorDiagnostics | null;
  causalMemoryStats: ExecutorMemoryStats | null;
  legacyFaultCount: number;
  legacyBufferLimitCount: number;
  audioAssets: Array<{
    nodeId: string;
    lengthSamples: number;
    channels: number;
    assetSampleRate: number;
    sampleRateMismatch: boolean;
    playing: boolean;
    cursor: number;
  }>;
}

export type WorkletOutboundMessage =
  | (ProtocolEnvelope & {
      type: 'PLAN_READY';
      prepareTimeMs: number;
      planSummary: PreparedPlanSummary | null;
      preflight?: MemoryPreflightEstimate;
      compilationSignature: string | null;
      scheduleSignature: string | null;
    })
  | (ProtocolEnvelope & {
      type: 'PLAN_ACTIVATED';
      transitionStrategy: TransitionStrategy;
      actualTransitionStrategy: TransitionStrategy;
      stateTransfer: StateTransferReport | null;
      compilationSignature: string | null;
      scheduleSignature: string | null;
      memoryBytes: number;
    })
  | (ProtocolEnvelope & {
      type: 'PLAN_REJECTED';
      reason: string;
      code: string;
      stale?: boolean;
      diagnostics?: CompilerDiagnostic[];
      preflight?: MemoryPreflightEstimate;
      activePlanPreserved: boolean;
    })
  | (ProtocolEnvelope & {
      type: 'PARAMETERS_APPLIED';
      results: ParameterUpdateResult[];
      sentAtMs?: number;
    })
  | (ProtocolEnvelope & {
      type: 'PARAMETERS_REJECTED';
      reason: string;
      results: ParameterUpdateResult[];
      requiresRecompile: boolean;
      requiresBufferResize: boolean;
      sentAtMs?: number;
    })
  | (ProtocolEnvelope & {
      type: 'ENGINE_CHANGED';
      previousEngine: TemporalSemantics;
      activeEngine: TemporalSemantics;
      runtimeState: RuntimeEngineState;
    })
  | (ProtocolEnvelope & {
      type: 'RESET_COMPLETE';
    })
  | (ProtocolEnvelope & {
      type: 'PANIC_COMPLETE';
    })
  | (ProtocolEnvelope & {
      type: 'AUDIO_ASSET_APPLIED';
      nodeId: string;
      sampleRateMismatch: boolean;
      assetSampleRate: number;
      runtimeSampleRate: number;
      warning?: string;
    })
  | (ProtocolEnvelope & {
      type: 'DIAGNOSTICS';
      payload: WorkletDiagnosticsPayload;
    })
  | {
      type: 'PEAK';
      l: number;
      r: number;
      performance?: WorkletPerformanceSnapshot;
    }
  | {
      type: 'VISUALIZER';
      nodeId: string;
      data: Float32Array;
    }
  | {
      type: 'LATENCY_RESULT';
      nodeId: string;
      ms: number;
    }
  | {
      type: 'FAULT';
      fault: { code: string; message: string; nodeId?: string | null; sampleIndex?: number };
    }
  | {
      type: 'BUFFER_LIMIT_WARNING';
      events: Array<{ nodeId: string; nodeType: string; paramName?: string; count: number }>;
    };

export interface RuntimeStatusSnapshot {
  selectedEngine: TemporalSemantics;
  activeEngine: TemporalSemantics;
  runtimeState: RuntimeEngineState;
  diagnosticLevel: DiagnosticLevel;
  conservativeCausality: boolean;
  editingGraphRevision: number;
  activeGraphRevision: number;
  activePlanRevision: number;
  pendingPlanRevision: number | null;
  activeDiffersFromEditing: boolean;
  lastCompileTimeMs: number | null;
  lastPrepareTimeMs: number | null;
  lastRejectionReason: string | null;
  lastRejectionDiagnostics: CompilerDiagnostic[];
  lastStateTransfer: StateTransferReport | null;
  lastTransitionStrategy: TransitionStrategy | null;
  performance: WorkletPerformanceSnapshot | null;
}

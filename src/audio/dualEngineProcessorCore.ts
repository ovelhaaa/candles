/**
 * Dual-Engine AudioWorklet Processor Core — Candles M2.3 / M3.1 Hardened
 *
 * Pure TypeScript, zero DOM/React dependencies — shared directly between:
 *   1. Real browser `AudioWorkletProcessor` (`src/audio/dualEngineWorklet.ts`)
 *   2. Deterministic headless Node integration & parity tests (`tests/integration/`)
 *
 * M3.1.0 Foundation Hardening guarantees:
 *   - M3.1.0-B: Honest peak memory accounting across active, outgoing, prepared, queued,
 *     audio assets, pre-allocated scratch buffers, and state-transfer temporary overhead.
 *     NEVER passes `activePlanBytes: 0` while an active plan is still resident.
 *   - M3.1.0-C: Real 5-state `fade_out_swap_fade_in` state machine
 *     (`ACTIVE_OLD -> FADE_OUT -> SWAP at 0 gain -> FADE_IN -> ACTIVE_NEW`), keeping the old
 *     engine alive through fade-out and swapping cleanly at exact zero gain.
 *   - M3.1.0-D: Strict revision validation on `UPDATE_PARAMETERS` (`engineType`, `planRevision`,
 *     monotonic `graphRevision`) with honest `PARAMETERS_APPLIED` / `PARAMETERS_REJECTED`.
 *   - M3.1.0-E: Arbitrary block sizes (16, 32, 64, 100, 128, 173, 192, 256, 512, ...) via
 *     zero-allocation `QUANTUM_SIZE` sub-block chunking over pre-allocated scratch buffers.
 *   - M3.1.0-G: Honest `prepareTimeMs: number | null` (`null` when clock unavailable, never `0`)
 *     and conservative preparation complexity bounds (`maxPreparedNodes`, `maxPreparedOperations`,
 *     `maxStateTransferBufferBytes`).
 */

import { TemporalSemantics } from '../dsp/compiler';
import { DspGraph } from '../dsp/contract/types';
import {
  CandlesCausalExecutor,
  DiagnosticLevel,
  ParameterUpdateResult,
  StateTransferReport,
} from '../dsp/executor';
import { createDspKernelModule } from '../dsp/runtime/reverbKernel.js';
import {
  PreparePlanOptions,
  RUNTIME_PROTOCOL_VERSION,
  RuntimeEngineState,
  TransitionReport,
  TransitionStrategy,
  WorkletDiagnosticsPayload,
  WorkletInboundMessage,
  WorkletMemoryBreakdown,
  WorkletOutboundMessage,
  WorkletPerformanceSnapshot,
} from './protocol';

const { ReverbDspKernel } = createDspKernelModule();

const QUANTUM_SIZE = 128;
const CROSSFADE_SAMPLES = 256; // ~5.33 ms @ 48 kHz (2 render quanta)
const FADE_OUT_IN_SAMPLES = 128; // ~2.67 ms @ 48 kHz (1 quantum out + 1 quantum in)
const PEAK_REPORT_INTERVAL_SAMPLES = 1440; // ~30 ms @ 48 kHz
const SCRATCH_BUFFER_COUNT = 10; // 10 pre-allocated Float32Array(128)
const SCRATCH_BUFFER_BYTES = SCRATCH_BUFFER_COUNT * QUANTUM_SIZE * 4;

const DEFAULT_MAX_PREPARED_NODES = 512;
const DEFAULT_MAX_PREPARED_OPERATIONS = 4096;
const DEFAULT_MAX_STATE_TRANSFER_BYTES = 32 * 1024 * 1024;

function getNowMs(clockOverride?: (() => number | null) | null): number | null {
  if (clockOverride !== undefined) {
    return clockOverride ? clockOverride() : null;
  }
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return null;
}

interface StoredAudioAsset {
  nodeId: string;
  left: Float32Array;
  right: Float32Array | null;
  assetSampleRate: number;
  playing: boolean;
  cursor: number;
}

interface PendingCausalCandidate {
  executor: CandlesCausalExecutor;
  graphRevision: number;
  planRevision: number;
  requestId: number;
  compilationSignature: string | null;
  scheduleSignature: string | null;
  memoryBytes: number;
  transitionStrategy: TransitionStrategy;
  preserveState: boolean;
  resetState: boolean;
  stateTransferTempBytes: number;
}

interface PendingLegacyCandidate {
  graph: DspGraph;
  graphRevision: number;
  planRevision: number;
  requestId: number;
  transitionStrategy: TransitionStrategy;
  resetState: boolean;
}

type FadePhase = 'none' | 'crossfade' | 'fade_out_then_swap' | 'fade_in';

export interface DualEngineCoreOptions {
  sampleRate: number;
  onPostMessage: (msg: WorkletOutboundMessage) => void;
  defaultMemoryBudgetBytes?: number;
  maxPreparedNodes?: number;
  maxPreparedOperations?: number;
  maxStateTransferBufferBytes?: number;
  clockOverride?: (() => number | null) | null;
}

export class DualEngineProcessorCore {
  private readonly sampleRate: number;
  private readonly postMessage: (msg: WorkletOutboundMessage) => void;
  private readonly defaultMemoryBudgetBytes: number;
  private readonly maxPreparedNodes: number;
  private readonly maxPreparedOperations: number;
  private readonly maxStateTransferBufferBytes: number;
  private readonly clockOverride?: (() => number | null) | null;

  // Dual engines (exact authoritative implementations — NO third DSP engine!)
  private legacyKernel: InstanceType<typeof ReverbDspKernel>;
  private activeCausal: CandlesCausalExecutor | null = null;
  private outgoingCausal: CandlesCausalExecutor | null = null;

  // Pending prepared plans awaiting quantum-boundary activation or fade-out completion
  private preparedCausal: PendingCausalCandidate | null = null;
  private queuedCausalActivation: PendingCausalCandidate | null = null;
  private queuedLegacyActivation: PendingLegacyCandidate | null = null;
  private fadeOutPendingCausal: PendingCausalCandidate | null = null;
  private fadeOutPendingLegacy: PendingLegacyCandidate | null = null;

  // Engine & lifecycle state
  private activeEngine: TemporalSemantics = 'legacy_jacobi_1sample';
  private runtimeState: RuntimeEngineState = 'IDLE';
  private diagnosticLevel: DiagnosticLevel = 'normal';
  private activeGraphRevision = 0;
  private activePlanRevision = 0;
  private highestSeenPlanRevision = 0;
  private activeCompilationSignature: string | null = null;
  private activeScheduleSignature: string | null = null;
  private inputGain = 1.0;

  // Transition state machine (zero allocations inside processQuantum!)
  private fadePhase: FadePhase = 'none';
  private fadeSamplesElapsed = 0;
  private fadeTotalSamples = CROSSFADE_SAMPLES;
  private transitionCount = 0;
  private lastTransitionStrategy: TransitionStrategy | null = null;

  // Pre-allocated 128-sample scratch buffers for zero-allocation sub-block chunking & crossfading
  private readonly scratchOutL = new Float32Array(QUANTUM_SIZE);
  private readonly scratchOutR = new Float32Array(QUANTUM_SIZE);
  private readonly scratchNewL = new Float32Array(QUANTUM_SIZE);
  private readonly scratchNewR = new Float32Array(QUANTUM_SIZE);
  private readonly scratchZeroL = new Float32Array(QUANTUM_SIZE);
  private readonly scratchZeroR = new Float32Array(QUANTUM_SIZE);
  private readonly scratchInL = new Float32Array(QUANTUM_SIZE);
  private readonly scratchInR = new Float32Array(QUANTUM_SIZE);
  private readonly scratchBlockL = new Float32Array(QUANTUM_SIZE);
  private readonly scratchBlockR = new Float32Array(QUANTUM_SIZE);

  // Retained audio assets across plan swaps & engine switches
  private audioAssets = new Map<string, StoredAudioAsset>();

  // Performance & timing telemetry
  private readonly clockAvailable: boolean;
  private quantaProcessed = 0;
  private samplesProcessed = 0;
  private lastQuantumDurationMs: number | null = null;
  private avgQuantumDurationMs: number | null = null;
  private maxQuantumDurationMs: number | null = null;
  private lastPrepareMs: number | null = null;
  private lastParamUpdateApplyMs: number | null = null;

  // Peak meter accumulator
  private peakAccL = 0;
  private peakAccR = 0;
  private samplesSincePeakReport = 0;
  private lastReportedFaultCount = 0;
  private lastReportedBufferLimitHits = 0;

  // Panic immediate silence flag
  private panicMuteQuantaRemaining = 0;

  constructor(options: DualEngineCoreOptions) {
    this.sampleRate = Number.isFinite(options.sampleRate) && options.sampleRate > 0 ? options.sampleRate : 48000;
    this.postMessage = options.onPostMessage;
    this.defaultMemoryBudgetBytes = options.defaultMemoryBudgetBytes ?? 64 * 1024 * 1024;
    this.maxPreparedNodes = options.maxPreparedNodes ?? DEFAULT_MAX_PREPARED_NODES;
    this.maxPreparedOperations = options.maxPreparedOperations ?? DEFAULT_MAX_PREPARED_OPERATIONS;
    this.maxStateTransferBufferBytes =
      options.maxStateTransferBufferBytes ?? DEFAULT_MAX_STATE_TRANSFER_BYTES;
    this.clockOverride = options.clockOverride;
    this.clockAvailable = getNowMs(this.clockOverride) !== null;
    this.legacyKernel = new ReverbDspKernel({
      sampleRate: this.sampleRate,
      memoryProfile: 'flexible',
      telemetryMode: 'normal',
      enableParamSmoothing: true,
    });
  }

  getActiveEngine(): TemporalSemantics {
    return this.activeEngine;
  }

  getRuntimeState(): RuntimeEngineState {
    return this.runtimeState;
  }

  getActiveCausalExecutor(): CandlesCausalExecutor | null {
    return this.activeCausal;
  }

  getLegacyKernel(): InstanceType<typeof ReverbDspKernel> {
    return this.legacyKernel;
  }

  getFadePhase(): FadePhase {
    return this.fadePhase;
  }

  private getCurrentActiveMemoryBytes(): number {
    if (this.activeEngine === 'causal_topological_v1' && this.activeCausal) {
      return this.activeCausal.getMemoryStats().totalTypedArrayBytes;
    }
    const mem = this.legacyKernel.getMemoryStats?.();
    return mem && typeof mem.totalBytes === 'number' ? mem.totalBytes : 0;
  }

  private getAudioAssetsTotalBytes(): number {
    let total = 0;
    for (const a of this.audioAssets.values()) {
      total += a.left.byteLength + (a.right && a.right !== a.left ? a.right.byteLength : 0);
    }
    return total;
  }

  /**
   * M3.1.0-B: Honest accounting of ALL resident memory in the Worklet core during transitions.
   */
  computeResidentMemoryBreakdown(
    stateTransferTempBytes = 0,
    budgetBytes = this.defaultMemoryBudgetBytes,
    options: { excludePreparedCausal?: boolean } = {},
  ): WorkletMemoryBreakdown {
    const activePlanBytes = this.getCurrentActiveMemoryBytes();
    const outgoingPlanBytes = this.outgoingCausal
      ? this.outgoingCausal.getMemoryStats().totalTypedArrayBytes
      : 0;
    const preparedPlanBytes =
      !options.excludePreparedCausal && this.preparedCausal ? this.preparedCausal.memoryBytes : 0;
    const queuedPlanBytes =
      (this.queuedCausalActivation ? this.queuedCausalActivation.memoryBytes : 0) +
      (this.fadeOutPendingCausal ? this.fadeOutPendingCausal.memoryBytes : 0);
    const audioAssetBytes = this.getAudioAssetsTotalBytes();
    const scratchBufferBytes = SCRATCH_BUFFER_BYTES;
    const totalResidentBytes =
      activePlanBytes +
      outgoingPlanBytes +
      preparedPlanBytes +
      queuedPlanBytes +
      audioAssetBytes +
      scratchBufferBytes +
      stateTransferTempBytes;

    return {
      activePlanBytes,
      outgoingPlanBytes,
      preparedPlanBytes,
      queuedPlanBytes,
      audioAssetBytes,
      scratchBufferBytes,
      stateTransferTempBytes,
      totalResidentBytes,
      budgetBytes,
    };
  }

  private syncAssetsToCausalExecutor(exec: CandlesCausalExecutor): void {
    const ir = exec.getPreparedIR();
    if (!ir) return;
    const nodeIds = new Set(ir.nodeTemporalResolutions.map((n) => n.nodeId));
    for (const [nodeId, asset] of this.audioAssets.entries()) {
      if (nodeIds.has(nodeId)) {
        exec.setAudioFile(nodeId, asset.left, asset.right, asset.playing);
      }
    }
  }

  private syncAssetsToLegacyKernel(): void {
    for (const [nodeId, asset] of this.audioAssets.entries()) {
      this.legacyKernel.setAudioFile(nodeId, asset.left, asset.right, asset.playing);
    }
  }

  buildPerformanceSnapshot(): WorkletPerformanceSnapshot {
    const quantumBudgetMs = (QUANTUM_SIZE / this.sampleRate) * 1000;
    const causalDiag = this.activeCausal ? this.activeCausal.getDiagnostics() : null;
    const legacyFaults = this.legacyKernel.totalFaultCount || 0;
    const legacyBufLimits = this.legacyKernel.getBufferLimitDiagnostics
      ? this.legacyKernel.getBufferLimitDiagnostics().reduce((s: number, e: { hitCount?: number }) => s + (e.hitCount || 0), 0)
      : 0;
    const causalBufLimits = causalDiag
      ? causalDiag.bufferLimitEvents.reduce((s, e) => s + e.count, 0)
      : 0;
    const memoryBreakdown = this.computeResidentMemoryBreakdown(0, this.defaultMemoryBudgetBytes);

    return {
      protocolVersion: RUNTIME_PROTOCOL_VERSION,
      activeEngine: this.activeEngine,
      runtimeState: this.runtimeState,
      diagnosticLevel: this.diagnosticLevel,
      sampleRate: this.sampleRate,
      quantumSize: QUANTUM_SIZE,
      quantumBudgetMs,
      clockAvailable: this.clockAvailable,
      lastQuantumDurationMs: this.lastQuantumDurationMs,
      avgQuantumDurationMs: this.avgQuantumDurationMs,
      maxQuantumDurationMs: this.maxQuantumDurationMs,
      quantumBudgetFraction:
        this.avgQuantumDurationMs !== null && quantumBudgetMs > 0
          ? this.avgQuantumDurationMs / quantumBudgetMs
          : null,
      quantaProcessed: this.quantaProcessed,
      samplesProcessed: this.samplesProcessed,
      activeGraphRevision: this.activeGraphRevision,
      activePlanRevision: this.activePlanRevision,
      pendingPlanRevision:
        this.fadeOutPendingCausal?.planRevision ??
        this.fadeOutPendingLegacy?.planRevision ??
        this.queuedCausalActivation?.planRevision ??
        this.preparedCausal?.planRevision ??
        this.queuedLegacyActivation?.planRevision ??
        null,
      activeCompilationSignature: this.activeCompilationSignature,
      activeScheduleSignature: this.activeScheduleSignature,
      memoryBytes: memoryBreakdown.activePlanBytes,
      totalResidentMemoryBytes: memoryBreakdown.totalResidentBytes,
      audioAssetBytes: memoryBreakdown.audioAssetBytes,
      memoryBreakdown,
      faultCount:
        this.activeEngine === 'causal_topological_v1'
          ? (causalDiag?.faultCount ?? 0)
          : legacyFaults,
      bufferLimitCount:
        this.activeEngine === 'causal_topological_v1'
          ? causalBufLimits
          : legacyBufLimits,
      transitionCount: this.transitionCount,
      lastTransitionStrategy: this.lastTransitionStrategy,
      lastPrepareMs: this.lastPrepareMs,
      lastParamUpdateApplyMs: this.lastParamUpdateApplyMs,
    };
  }

  buildDiagnosticsPayload(): WorkletDiagnosticsPayload {
    const legacyBufLimits = this.legacyKernel.getBufferLimitDiagnostics
      ? this.legacyKernel.getBufferLimitDiagnostics().reduce((s: number, e: { hitCount?: number }) => s + (e.hitCount || 0), 0)
      : 0;

    return {
      performance: this.buildPerformanceSnapshot(),
      causalDiagnostics: this.activeCausal ? this.activeCausal.getDiagnostics() : null,
      causalMemoryStats: this.activeCausal ? this.activeCausal.getMemoryStats() : null,
      legacyFaultCount: this.legacyKernel.totalFaultCount || 0,
      legacyBufferLimitCount: legacyBufLimits,
      audioAssets: Array.from(this.audioAssets.values()).map((a) => ({
        nodeId: a.nodeId,
        lengthSamples: a.left.length,
        channels: a.right ? 2 : 1,
        assetSampleRate: a.assetSampleRate,
        sampleRateMismatch: a.assetSampleRate > 0 && a.assetSampleRate !== this.sampleRate,
        playing: a.playing,
        cursor: a.cursor,
      })),
    };
  }

  handleMessage(msg: WorkletInboundMessage): void {
    if (!msg || typeof msg !== 'object') return;
    if (msg.schemaVersion !== RUNTIME_PROTOCOL_VERSION) {
      this.postMessage({
        type: 'PLAN_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: (msg as { requestId?: number }).requestId ?? 0,
        graphRevision: (msg as { graphRevision?: number }).graphRevision ?? 0,
        planRevision: (msg as { planRevision?: number }).planRevision ?? 0,
        engineType: this.activeEngine,
        reason: `Unsupported protocol schemaVersion '${String((msg as { schemaVersion?: unknown }).schemaVersion)}'.`,
        code: 'UNSUPPORTED_PROTOCOL_VERSION',
        activePlanPreserved: true,
      });
      return;
    }

    switch (msg.type) {
      case 'PREPARE_PLAN':
        this.handlePreparePlan(msg);
        break;
      case 'ACTIVATE_PLAN':
        this.handleActivatePlan(msg);
        break;
      case 'UPDATE_PARAMETERS':
        this.handleUpdateParameters(msg);
        break;
      case 'SET_ENGINE':
        this.handleSetEngine(msg);
        break;
      case 'RESET':
        this.handleReset(msg);
        break;
      case 'PANIC':
        this.handlePanic(msg);
        break;
      case 'SET_AUDIO_ASSET':
        this.handleSetAudioAsset(msg);
        break;
      case 'REMOVE_AUDIO_ASSET':
        this.handleRemoveAudioAsset(msg);
        break;
      case 'PLAY_AUDIO_ASSET':
        this.handlePlayAudioAsset(msg);
        break;
      case 'TRIGGER_LATENCY_PING':
        if (this.activeEngine === 'causal_topological_v1' && this.activeCausal) {
          this.activeCausal.triggerLatencyPing(msg.nodeId);
        } else {
          this.legacyKernel.triggerLatencyPing(msg.nodeId);
        }
        break;
      case 'SET_DIAGNOSTIC_LEVEL':
        this.diagnosticLevel = msg.diagnosticLevel;
        break;
      case 'SET_INPUT_GAIN':
        if (Number.isFinite(msg.value)) {
          this.inputGain = Math.max(0, Math.min(4, msg.value));
        }
        break;
      case 'REQUEST_DIAGNOSTICS':
        this.postMessage({
          type: 'DIAGNOSTICS',
          schemaVersion: RUNTIME_PROTOCOL_VERSION,
          requestId: msg.requestId,
          graphRevision: this.activeGraphRevision,
          planRevision: this.activePlanRevision,
          engineType: this.activeEngine,
          payload: this.buildDiagnosticsPayload(),
        });
        break;
    }
  }

  private handlePreparePlan(
    msg: Extract<WorkletInboundMessage, { type: 'PREPARE_PLAN' }>,
  ): void {
    // Reject stale plan revisions cleanly without disturbing active plan
    if (msg.planRevision < this.highestSeenPlanRevision) {
      this.postMessage({
        type: 'PLAN_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: msg.engineType,
        reason: `Stale planRevision ${msg.planRevision} ignored (latest is ${this.highestSeenPlanRevision}).`,
        code: 'STALE_PLAN_REVISION',
        stale: true,
        activePlanPreserved: true,
      });
      return;
    }

    const opts: PreparePlanOptions = msg.options ?? {};
    const requestedStrategy: TransitionStrategy = opts.transitionStrategy ?? 'state_preserving_swap';
    const preserveState = opts.preserveState !== false && !opts.resetState;
    const resetState = Boolean(opts.resetState);
    const t0 = getNowMs(this.clockOverride);

    if (msg.engineType === 'legacy_jacobi_1sample') {
      if (!msg.legacyGraph) {
        this.postMessage({
          type: 'PLAN_REJECTED',
          schemaVersion: RUNTIME_PROTOCOL_VERSION,
          requestId: msg.requestId,
          graphRevision: msg.graphRevision,
          planRevision: msg.planRevision,
          engineType: msg.engineType,
          reason: 'PREPARE_PLAN for legacy_jacobi_1sample requires a normalized legacyGraph.',
          code: 'MISSING_LEGACY_GRAPH',
          activePlanPreserved: true,
        });
        return;
      }

      this.highestSeenPlanRevision = msg.planRevision;
      const t1 = getNowMs(this.clockOverride);
      this.lastPrepareMs = t0 !== null && t1 !== null ? Number((t1 - t0).toFixed(3)) : null;

      this.postMessage({
        type: 'PLAN_READY',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: 'legacy_jacobi_1sample',
        prepareTimeMs: this.lastPrepareMs,
        planSummary: null,
        memoryBreakdown: this.computeResidentMemoryBreakdown(0, opts.memoryBudgetBytes ?? this.defaultMemoryBudgetBytes),
        compilationSignature: null,
        scheduleSignature: null,
      });

      this.queuedLegacyActivation = {
        graph: msg.legacyGraph,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        requestId: msg.requestId,
        transitionStrategy: requestedStrategy,
        resetState,
      };

      if (msg.autoActivate !== false) {
        this.scheduleLegacyActivation(this.queuedLegacyActivation);
      }
      return;
    }

    // Causal Topological v1 preparation (transactional: never touches activeCausal on failure!)
    if (!msg.ir) {
      this.postMessage({
        type: 'PLAN_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: 'causal_topological_v1',
        reason: 'PREPARE_PLAN for causal_topological_v1 requires a compiled GraphIR v2.',
        code: 'MISSING_GRAPH_IR',
        activePlanPreserved: true,
      });
      return;
    }

    if (msg.ir.sampleRate !== this.sampleRate) {
      this.postMessage({
        type: 'PLAN_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: 'causal_topological_v1',
        reason: `GraphIR sampleRate (${msg.ir.sampleRate} Hz) does not match AudioWorklet sampleRate (${this.sampleRate} Hz).`,
        code: 'SAMPLE_RATE_MISMATCH',
        activePlanPreserved: true,
      });
      return;
    }

    // M3.1.0-G: Conservative Worklet preparation complexity guards
    const maxNodes = opts.maxPreparedNodes ?? this.maxPreparedNodes;
    const maxOps = opts.maxPreparedOperations ?? this.maxPreparedOperations;
    const maxTransferBytes = opts.maxStateTransferBufferBytes ?? this.maxStateTransferBufferBytes;
    const irNodeCount = msg.ir.nodeTemporalResolutions.length;
    const irOpCount = msg.ir.operations.length;

    if (irNodeCount > maxNodes || irOpCount > maxOps) {
      this.postMessage({
        type: 'PLAN_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: 'causal_topological_v1',
        reason: `Candidate plan exceeds Worklet complexity limits (nodes=${irNodeCount}/${maxNodes}, operations=${irOpCount}/${maxOps}).`,
        code: 'PLAN_COMPLEXITY_LIMIT_EXCEEDED',
        activePlanPreserved: true,
      });
      return;
    }

    const prevState = this.runtimeState;
    if (this.runtimeState !== 'ACTIVE') {
      this.runtimeState = 'PREPARING';
    }

    const budgetBytes = opts.memoryBudgetBytes ?? this.defaultMemoryBudgetBytes;

    // Conservative state-transfer temporary workspace accounting (small metadata/mapping buffers)
    const activeCausalBytes = this.activeCausal
      ? this.activeCausal.getMemoryStats().totalTypedArrayBytes
      : 0;
    const stateTransferTempBytes =
      preserveState && !resetState && this.activeCausal
        ? Math.min(4096, Math.max(256, Math.ceil(activeCausalBytes * 0.005)))
        : 0;

    if (preserveState && !resetState && activeCausalBytes > maxTransferBytes) {
      this.runtimeState = prevState === 'ACTIVE' ? 'ACTIVE' : 'REJECTED';
      this.postMessage({
        type: 'PLAN_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: 'causal_topological_v1',
        reason: `State transfer active buffer footprint (${activeCausalBytes} B) exceeds maxStateTransferBufferBytes (${maxTransferBytes} B).`,
        code: 'STATE_TRANSFER_LIMIT_EXCEEDED',
        activePlanPreserved: true,
      });
      return;
    }

    // M3.1.0-B: Honest resident memory accounting during preparation.
    // All currently resident structures (active plan, outgoing crossfade plan, existing prepared
    // candidate, queued/fade-out plans, audio assets, scratch buffers, state-transfer temp overhead)
    // are strictly included. NEVER lie `activePlanBytes: 0` while `activeCausal` is still allocated!
    const residentBreakdown = this.computeResidentMemoryBreakdown(
      stateTransferTempBytes,
      budgetBytes,
      { excludePreparedCausal: false },
    );

    let effectiveStrategy = requestedStrategy;
    const candidate = new CandlesCausalExecutor();
    let prep = candidate.prepare(msg.ir, {
      interpolationMode: opts.interpolationMode ?? 'cubic',
      enableParamSmoothing: opts.enableParamSmoothing !== false,
      diagnosticLevel: opts.diagnosticLevel ?? this.diagnosticLevel,
      memoryBudgetBytes: budgetBytes,
      activePlanBytes: residentBreakdown.totalResidentBytes,
      transitionMode: effectiveStrategy === 'linear_crossfade' ? 'crossfade' : 'state_transfer',
    });

    // If `linear_crossfade` exceeds peak budget due to crossfade transition overhead,
    // downgrade transition strategy explicitly to `fade_out_swap_fade_in`, STILL accounting
    // honestly for ALL currently resident bytes (`residentBreakdown.totalResidentBytes`)!
    if (!prep.ok && effectiveStrategy === 'linear_crossfade') {
      effectiveStrategy = 'fade_out_swap_fade_in';
      prep = candidate.prepare(msg.ir, {
        interpolationMode: opts.interpolationMode ?? 'cubic',
        enableParamSmoothing: opts.enableParamSmoothing !== false,
        diagnosticLevel: opts.diagnosticLevel ?? this.diagnosticLevel,
        memoryBudgetBytes: budgetBytes,
        activePlanBytes: residentBreakdown.totalResidentBytes,
        transitionMode: 'state_transfer',
      });
    }

    const t1 = getNowMs(this.clockOverride);
    this.lastPrepareMs = t0 !== null && t1 !== null ? Number((t1 - t0).toFixed(3)) : null;

    if (!prep.ok || !prep.planSummary) {
      candidate.dispose();
      // Preserve active plan & state if active; otherwise mark REJECTED
      this.runtimeState = prevState === 'ACTIVE' ? 'ACTIVE' : 'REJECTED';
      this.postMessage({
        type: 'PLAN_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: 'causal_topological_v1',
        reason:
          prep.diagnostics.map((d) => `[${d.code}] ${d.message}`).join('; ') ||
          'Candidate plan preparation failed.',
        code: prep.diagnostics[0]?.code ?? 'PREPARE_FAILED',
        diagnostics: prep.diagnostics,
        preflight: prep.preflight,
        memoryBreakdown: residentBreakdown,
        activePlanPreserved: true,
      });
      return;
    }

    // Final exact post-allocation verification against peak memory budget
    const peakResidentAfterPrepare =
      residentBreakdown.totalResidentBytes + prep.planSummary.totalTypedArrayBytes;
    if (peakResidentAfterPrepare > budgetBytes) {
      candidate.dispose();
      this.runtimeState = prevState === 'ACTIVE' ? 'ACTIVE' : 'REJECTED';
      this.postMessage({
        type: 'PLAN_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: 'causal_topological_v1',
        reason: `Candidate plan peak resident memory (${peakResidentAfterPrepare} B) exceeds budget (${budgetBytes} B) while active plan remains resident.`,
        code: 'MEMORY_BUDGET_EXCEEDED',
        preflight: prep.preflight,
        memoryBreakdown: residentBreakdown,
        activePlanPreserved: true,
      });
      return;
    }

    // Dispose any previously prepared (unactivated) candidate now that new candidate is verified
    if (this.preparedCausal) {
      this.preparedCausal.executor.dispose();
      this.preparedCausal = null;
    }

    this.highestSeenPlanRevision = msg.planRevision;
    this.syncAssetsToCausalExecutor(candidate);

    const pending: PendingCausalCandidate = {
      executor: candidate,
      graphRevision: msg.graphRevision,
      planRevision: msg.planRevision,
      requestId: msg.requestId,
      compilationSignature: msg.ir.signatures.compilationSignature,
      scheduleSignature: msg.ir.signatures.scheduleSignature,
      memoryBytes: prep.planSummary.totalTypedArrayBytes,
      transitionStrategy: effectiveStrategy,
      preserveState,
      resetState,
      stateTransferTempBytes,
    };

    this.preparedCausal = pending;
    if (this.runtimeState !== 'ACTIVE') {
      this.runtimeState = 'READY';
    }

    this.postMessage({
      type: 'PLAN_READY',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: msg.requestId,
      graphRevision: msg.graphRevision,
      planRevision: msg.planRevision,
      engineType: 'causal_topological_v1',
      prepareTimeMs: this.lastPrepareMs,
      planSummary: prep.planSummary,
      preflight: prep.preflight,
      memoryBreakdown: this.computeResidentMemoryBreakdown(stateTransferTempBytes, budgetBytes),
      compilationSignature: pending.compilationSignature,
      scheduleSignature: pending.scheduleSignature,
    });

    if (msg.autoActivate !== false) {
      this.queueCausalActivation(pending);
      this.preparedCausal = null;
    }
  }

  private handleActivatePlan(
    msg: Extract<WorkletInboundMessage, { type: 'ACTIVATE_PLAN' }>,
  ): void {
    if (msg.engineType === 'legacy_jacobi_1sample') {
      if (!this.queuedLegacyActivation || this.queuedLegacyActivation.planRevision !== msg.planRevision) {
        this.postMessage({
          type: 'PLAN_REJECTED',
          schemaVersion: RUNTIME_PROTOCOL_VERSION,
          requestId: msg.requestId,
          graphRevision: msg.graphRevision,
          planRevision: msg.planRevision,
          engineType: 'legacy_jacobi_1sample',
          reason: `No prepared legacy plan matches planRevision ${msg.planRevision}.`,
          code: 'PLAN_NOT_PREPARED',
          activePlanPreserved: true,
        });
        return;
      }
      this.scheduleLegacyActivation({
        ...this.queuedLegacyActivation,
        transitionStrategy: msg.transitionStrategy ?? this.queuedLegacyActivation.transitionStrategy,
        resetState: msg.resetState ?? this.queuedLegacyActivation.resetState,
      });
      return;
    }

    if (!this.preparedCausal || this.preparedCausal.planRevision !== msg.planRevision) {
      this.postMessage({
        type: 'PLAN_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: 'causal_topological_v1',
        reason: `No prepared causal plan matches planRevision ${msg.planRevision}.`,
        code: 'PLAN_NOT_PREPARED',
        activePlanPreserved: true,
      });
      return;
    }

    const candidate = this.preparedCausal;
    this.preparedCausal = null;
    if (msg.transitionStrategy) candidate.transitionStrategy = msg.transitionStrategy;
    if (msg.preserveState !== undefined) candidate.preserveState = msg.preserveState;
    if (msg.resetState !== undefined) candidate.resetState = msg.resetState;
    candidate.requestId = msg.requestId;
    this.queueCausalActivation(candidate);
  }

  private queueCausalActivation(candidate: PendingCausalCandidate): void {
    // If we are already fading out toward a swap, safely replace the pending swap target
    if (this.fadePhase === 'fade_out_then_swap') {
      if (this.fadeOutPendingCausal) {
        this.fadeOutPendingCausal.executor.dispose();
      }
      this.fadeOutPendingLegacy = null;
      this.fadeOutPendingCausal = candidate;
      return;
    }

    if (this.queuedCausalActivation) {
      this.queuedCausalActivation.executor.dispose();
    }
    this.queuedCausalActivation = candidate;
    if (this.runtimeState === 'ACTIVE') {
      this.runtimeState = 'TRANSITIONING';
    }
  }

  private scheduleLegacyActivation(candidate: PendingLegacyCandidate): void {
    if (this.fadePhase === 'fade_out_then_swap') {
      if (this.fadeOutPendingCausal) {
        this.fadeOutPendingCausal.executor.dispose();
        this.fadeOutPendingCausal = null;
      }
      this.fadeOutPendingLegacy = candidate;
      return;
    }

    this.queuedLegacyActivation = candidate;
    if (this.runtimeState === 'ACTIVE') {
      this.runtimeState = 'TRANSITIONING';
    }
  }

  private hasActiveAudioPlan(): boolean {
    if (this.activeEngine === 'causal_topological_v1') {
      return this.activeCausal !== null;
    }
    return this.activePlanRevision > 0;
  }

  private commitQueuedSwapAtQuantumBoundary(): void {
    // 1. Causal activation
    if (this.queuedCausalActivation) {
      const next = this.queuedCausalActivation;
      this.queuedCausalActivation = null;

      const switchingEngine = this.activeEngine !== 'causal_topological_v1';
      const hadActivePlan = this.hasActiveAudioPlan();
      let actualStrategy: TransitionStrategy = next.transitionStrategy;

      if (switchingEngine && hadActivePlan && actualStrategy !== 'state_preserving_swap') {
        actualStrategy = 'fade_out_swap_fade_in';
      }

      // M3.1.0-C: Real fade_out -> swap at 0 gain -> fade_in state machine when an old plan is active!
      if (actualStrategy === 'fade_out_swap_fade_in' && hadActivePlan) {
        if (this.fadeOutPendingCausal) {
          this.fadeOutPendingCausal.executor.dispose();
        }
        this.fadeOutPendingLegacy = null;
        this.fadeOutPendingCausal = next;
        this.fadePhase = 'fade_out_then_swap';
        this.fadeSamplesElapsed = 0;
        this.fadeTotalSamples = FADE_OUT_IN_SAMPLES;
        this.runtimeState = 'TRANSITIONING';
        return;
      }

      this.finalizeCausalActivation(next, actualStrategy, false);
      return;
    }

    // 2. Legacy activation
    if (this.queuedLegacyActivation) {
      const next = this.queuedLegacyActivation;
      this.queuedLegacyActivation = null;

      const switchingEngine = this.activeEngine !== 'legacy_jacobi_1sample';
      const hadActivePlan = this.hasActiveAudioPlan();
      const actualStrategy: TransitionStrategy =
        switchingEngine && hadActivePlan ? 'fade_out_swap_fade_in' : next.transitionStrategy;

      if (actualStrategy === 'fade_out_swap_fade_in' && hadActivePlan) {
        if (this.fadeOutPendingCausal) {
          this.fadeOutPendingCausal.executor.dispose();
          this.fadeOutPendingCausal = null;
        }
        this.fadeOutPendingLegacy = next;
        this.fadePhase = 'fade_out_then_swap';
        this.fadeSamplesElapsed = 0;
        this.fadeTotalSamples = FADE_OUT_IN_SAMPLES;
        this.runtimeState = 'TRANSITIONING';
        return;
      }

      this.finalizeLegacyActivation(next, actualStrategy, false);
    }
  }

  /**
   * M3.1.0-C: Executes the atomic swap strictly at the zero-gain boundary after fade-out completes,
   * then enters `fade_in` from 0 -> 1 over FADE_OUT_IN_SAMPLES.
   */
  private completeFadeOutSwapAtZeroGain(): void {
    if (this.fadeOutPendingCausal) {
      const next = this.fadeOutPendingCausal;
      this.fadeOutPendingCausal = null;
      this.finalizeCausalActivation(next, 'fade_out_swap_fade_in', true);
      return;
    }
    if (this.fadeOutPendingLegacy) {
      const next = this.fadeOutPendingLegacy;
      this.fadeOutPendingLegacy = null;
      this.finalizeLegacyActivation(next, 'fade_out_swap_fade_in', true);
      return;
    }
    this.fadePhase = 'none';
    this.runtimeState = 'ACTIVE';
  }

  private finalizeCausalActivation(
    next: PendingCausalCandidate,
    actualStrategy: TransitionStrategy,
    completedFadeOut: boolean,
  ): void {
    const switchingEngine = this.activeEngine !== 'causal_topological_v1';
    let transferReport: StateTransferReport | null = null;

    if (this.outgoingCausal) {
      this.outgoingCausal.dispose();
      this.outgoingCausal = null;
    }

    let transitionDetails: TransitionReport = {
      fadeOutSamples: completedFadeOut ? FADE_OUT_IN_SAMPLES : 0,
      fadeInSamples: 0,
      swapBoundaryGain: completedFadeOut ? 0 : 1,
      stateTransferTempBytes: next.stateTransferTempBytes,
    };

    if (completedFadeOut) {
      // Old engine has just faded linearly to 0.0; swap cleanly at zero gain, then fade in
      if (!switchingEngine && this.activeCausal && next.preserveState && !next.resetState) {
        transferReport = next.executor.transferCompatibleStateFrom(this.activeCausal);
      }
      if (this.activeCausal) {
        this.activeCausal.dispose();
      }
      this.activeCausal = next.executor;
      this.activeEngine = 'causal_topological_v1';
      this.syncAssetsToCausalExecutor(this.activeCausal);
      this.fadePhase = 'fade_in';
      this.fadeSamplesElapsed = 0;
      this.fadeTotalSamples = FADE_OUT_IN_SAMPLES;
      transitionDetails = {
        fadeOutSamples: FADE_OUT_IN_SAMPLES,
        fadeInSamples: FADE_OUT_IN_SAMPLES,
        swapBoundaryGain: 0,
        stateTransferTempBytes: next.stateTransferTempBytes,
      };
    } else if (!this.activeCausal || switchingEngine) {
      if (this.activeCausal) {
        this.activeCausal.dispose();
      }
      this.activeCausal = next.executor;
      this.activeEngine = 'causal_topological_v1';
      this.syncAssetsToCausalExecutor(this.activeCausal);
      this.fadePhase = 'none';
    } else if (actualStrategy === 'state_preserving_swap' && next.preserveState && !next.resetState) {
      transferReport = next.executor.transferCompatibleStateFrom(this.activeCausal);
      this.activeCausal.dispose();
      this.activeCausal = next.executor;
      this.fadePhase = 'none';
    } else if (actualStrategy === 'linear_crossfade') {
      if (next.preserveState && !next.resetState) {
        transferReport = next.executor.transferCompatibleStateFrom(this.activeCausal);
      }
      this.outgoingCausal = this.activeCausal;
      this.activeCausal = next.executor;
      this.fadePhase = 'crossfade';
      this.fadeSamplesElapsed = 0;
      this.fadeTotalSamples = CROSSFADE_SAMPLES;
      transitionDetails = {
        fadeOutSamples: CROSSFADE_SAMPLES,
        fadeInSamples: CROSSFADE_SAMPLES,
        swapBoundaryGain: 1,
        stateTransferTempBytes: next.stateTransferTempBytes,
      };
    } else {
      if (next.preserveState && !next.resetState) {
        transferReport = next.executor.transferCompatibleStateFrom(this.activeCausal);
      }
      this.activeCausal.dispose();
      this.activeCausal = next.executor;
      this.fadePhase = 'none';
    }

    this.activeGraphRevision = next.graphRevision;
    this.activePlanRevision = next.planRevision;
    this.activeCompilationSignature = next.compilationSignature;
    this.activeScheduleSignature = next.scheduleSignature;
    this.transitionCount++;
    this.lastTransitionStrategy = actualStrategy;
    this.runtimeState = this.fadePhase === 'none' ? 'ACTIVE' : 'TRANSITIONING';
    this.lastReportedFaultCount = 0;
    this.lastReportedBufferLimitHits = 0;

    this.postMessage({
      type: 'PLAN_ACTIVATED',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: next.requestId,
      graphRevision: next.graphRevision,
      planRevision: next.planRevision,
      engineType: 'causal_topological_v1',
      transitionStrategy: next.transitionStrategy,
      actualTransitionStrategy: actualStrategy,
      stateTransfer: transferReport,
      transitionDetails,
      compilationSignature: next.compilationSignature,
      scheduleSignature: next.scheduleSignature,
      memoryBytes: next.memoryBytes,
      memoryBreakdown: this.computeResidentMemoryBreakdown(0, this.defaultMemoryBudgetBytes),
    });
  }

  private finalizeLegacyActivation(
    next: PendingLegacyCandidate,
    actualStrategy: TransitionStrategy,
    completedFadeOut: boolean,
  ): void {
    const switchingEngine = this.activeEngine !== 'legacy_jacobi_1sample';
    if (this.outgoingCausal) {
      this.outgoingCausal.dispose();
      this.outgoingCausal = null;
    }
    if (switchingEngine && this.activeCausal) {
      this.activeCausal.dispose();
      this.activeCausal = null;
    }

    this.activeEngine = 'legacy_jacobi_1sample';
    this.legacyKernel.setGraph(next.graph, this.sampleRate, { resetState: next.resetState });
    this.syncAssetsToLegacyKernel();

    this.activeGraphRevision = next.graphRevision;
    this.activePlanRevision = next.planRevision;
    this.activeCompilationSignature = null;
    this.activeScheduleSignature = null;
    this.transitionCount++;
    this.lastTransitionStrategy = actualStrategy;

    let transitionDetails: TransitionReport;
    if (completedFadeOut) {
      this.fadePhase = 'fade_in';
      this.fadeSamplesElapsed = 0;
      this.fadeTotalSamples = FADE_OUT_IN_SAMPLES;
      this.runtimeState = 'TRANSITIONING';
      transitionDetails = {
        fadeOutSamples: FADE_OUT_IN_SAMPLES,
        fadeInSamples: FADE_OUT_IN_SAMPLES,
        swapBoundaryGain: 0,
        stateTransferTempBytes: 0,
      };
    } else {
      this.fadePhase = 'none';
      this.runtimeState = 'ACTIVE';
      transitionDetails = {
        fadeOutSamples: 0,
        fadeInSamples: 0,
        swapBoundaryGain: 1,
        stateTransferTempBytes: 0,
      };
    }

    this.lastReportedFaultCount = this.legacyKernel.totalFaultCount || 0;

    this.postMessage({
      type: 'PLAN_ACTIVATED',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: next.requestId,
      graphRevision: next.graphRevision,
      planRevision: next.planRevision,
      engineType: 'legacy_jacobi_1sample',
      transitionStrategy: next.transitionStrategy,
      actualTransitionStrategy: actualStrategy,
      stateTransfer: null,
      transitionDetails,
      compilationSignature: null,
      scheduleSignature: null,
      memoryBytes: this.getCurrentActiveMemoryBytes(),
      memoryBreakdown: this.computeResidentMemoryBreakdown(0, this.defaultMemoryBudgetBytes),
    });
  }

  private handleUpdateParameters(
    msg: Extract<WorkletInboundMessage, { type: 'UPDATE_PARAMETERS' }>,
  ): void {
    const t0 = getNowMs(this.clockOverride);
    if (msg.engineType !== this.activeEngine) {
      this.postMessage({
        type: 'PARAMETERS_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: this.activeEngine,
        reason: `Parameter update targeted '${msg.engineType}' while active engine is '${this.activeEngine}'.`,
        code: 'ENGINE_MISMATCH',
        stale: false,
        results: [],
        requiresRecompile: false,
        requiresBufferResize: false,
        sentAtMs: msg.sentAtMs,
      });
      return;
    }

    // M3.1.0-D: Strict planRevision & graphRevision validation
    if (this.activePlanRevision > 0 && msg.planRevision !== this.activePlanRevision) {
      this.postMessage({
        type: 'PARAMETERS_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: this.activeEngine,
        reason: `Parameter update targeted planRevision ${msg.planRevision} while active planRevision is ${this.activePlanRevision}.`,
        code: 'STALE_PLAN_REVISION',
        stale: true,
        results: [],
        requiresRecompile: false,
        requiresBufferResize: false,
        sentAtMs: msg.sentAtMs,
      });
      return;
    }

    if (msg.graphRevision < this.activeGraphRevision) {
      this.postMessage({
        type: 'PARAMETERS_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: this.activeEngine,
        reason: `Out-of-order parameter update graphRevision ${msg.graphRevision} < activeGraphRevision ${this.activeGraphRevision}.`,
        code: 'STALE_GRAPH_REVISION',
        stale: true,
        results: [],
        requiresRecompile: false,
        requiresBufferResize: false,
        sentAtMs: msg.sentAtMs,
      });
      return;
    }

    if (this.activeEngine === 'legacy_jacobi_1sample') {
      if (msg.legacyGraph) {
        this.legacyKernel.updateParameters(msg.legacyGraph.nodes);
      }
      this.activeGraphRevision = Math.max(this.activeGraphRevision, msg.graphRevision);
      const t1 = getNowMs(this.clockOverride);
      this.lastParamUpdateApplyMs = t0 !== null && t1 !== null ? Number((t1 - t0).toFixed(4)) : null;
      this.postMessage({
        type: 'PARAMETERS_APPLIED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: this.activeGraphRevision,
        planRevision: this.activePlanRevision,
        engineType: 'legacy_jacobi_1sample',
        results: [],
        sentAtMs: msg.sentAtMs,
      });
      return;
    }

    if (!this.activeCausal) {
      this.postMessage({
        type: 'PARAMETERS_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: 'causal_topological_v1',
        reason: 'No active causal plan prepared.',
        code: 'NO_ACTIVE_PLAN',
        stale: false,
        results: [],
        requiresRecompile: true,
        requiresBufferResize: false,
        sentAtMs: msg.sentAtMs,
      });
      return;
    }

    const results: ParameterUpdateResult[] = [];
    let allApplied = true;
    let requiresRecompile = false;
    let requiresBufferResize = false;

    for (let i = 0; i < msg.updates.length; i++) {
      const u = msg.updates[i];
      // STRICT REAL-TIME SAFETY: allowSynchronousResize = false inside Worklet!
      const res = this.activeCausal.updateParameter(u.nodeId, u.paramName, u.value, {
        allowSynchronousResize: false,
      });
      results.push(res);
      if (!res.applied) {
        allApplied = false;
        if (res.policyAction === 'RECOMPILE_REQUIRED') requiresRecompile = true;
        if (res.policyAction === 'BUFFER_RESIZE_REQUIRED') requiresBufferResize = true;
      }
    }

    const t1 = getNowMs(this.clockOverride);
    this.lastParamUpdateApplyMs = t0 !== null && t1 !== null ? Number((t1 - t0).toFixed(4)) : null;

    if (allApplied) {
      this.activeGraphRevision = Math.max(this.activeGraphRevision, msg.graphRevision);
      this.postMessage({
        type: 'PARAMETERS_APPLIED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: this.activeGraphRevision,
        planRevision: this.activePlanRevision,
        engineType: 'causal_topological_v1',
        results,
        sentAtMs: msg.sentAtMs,
      });
    } else {
      this.postMessage({
        type: 'PARAMETERS_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: 'causal_topological_v1',
        reason:
          results
            .filter((r) => !r.applied)
            .map((r) => r.reason)
            .join('; ') || 'One or more parameter updates could not be hot-applied.',
        code: requiresRecompile
          ? 'RECOMPILE_REQUIRED'
          : requiresBufferResize
            ? 'BUFFER_RESIZE_REQUIRED'
            : 'PARAMETER_UPDATE_REJECTED',
        stale: false,
        results,
        requiresRecompile,
        requiresBufferResize,
        sentAtMs: msg.sentAtMs,
      });
    }
  }

  private handleSetEngine(msg: Extract<WorkletInboundMessage, { type: 'SET_ENGINE' }>): void {
    const prev = this.activeEngine;
    if (msg.engineType === prev) {
      this.postMessage({
        type: 'ENGINE_CHANGED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: this.activeGraphRevision,
        planRevision: this.activePlanRevision,
        engineType: this.activeEngine,
        previousEngine: prev,
        activeEngine: this.activeEngine,
        runtimeState: this.runtimeState,
      });
      return;
    }

    this.activeEngine = msg.engineType;
    if (this.outgoingCausal) {
      this.outgoingCausal.dispose();
      this.outgoingCausal = null;
    }
    if (this.fadeOutPendingCausal) {
      this.fadeOutPendingCausal.executor.dispose();
      this.fadeOutPendingCausal = null;
    }
    this.fadeOutPendingLegacy = null;
    this.fadePhase = 'none';
    if (this.activeEngine === 'causal_topological_v1' && !this.activeCausal) {
      this.runtimeState = 'IDLE';
    } else if (this.activeEngine === 'legacy_jacobi_1sample') {
      this.runtimeState = 'ACTIVE';
    }

    this.postMessage({
      type: 'ENGINE_CHANGED',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: msg.requestId,
      graphRevision: this.activeGraphRevision,
      planRevision: this.activePlanRevision,
      engineType: this.activeEngine,
      previousEngine: prev,
      activeEngine: this.activeEngine,
      runtimeState: this.runtimeState,
    });
  }

  private handleReset(msg: Extract<WorkletInboundMessage, { type: 'RESET' }>): void {
    if (this.activeEngine === 'causal_topological_v1' && this.activeCausal) {
      this.activeCausal.reset();
    } else {
      this.legacyKernel.resetAllStates();
    }
    for (const a of this.audioAssets.values()) {
      a.cursor = 0;
    }
    this.lastReportedFaultCount = 0;
    this.lastReportedBufferLimitHits = 0;
    this.postMessage({
      type: 'RESET_COMPLETE',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: msg.requestId,
      graphRevision: this.activeGraphRevision,
      planRevision: this.activePlanRevision,
      engineType: this.activeEngine,
    });
  }

  private handlePanic(msg: Extract<WorkletInboundMessage, { type: 'PANIC' }>): void {
    // Immediate silence for current & next quantum, then clean state zeroing
    this.panicMuteQuantaRemaining = 2;
    this.fadePhase = 'none';
    if (this.outgoingCausal) {
      this.outgoingCausal.dispose();
      this.outgoingCausal = null;
    }
    if (this.fadeOutPendingCausal) {
      this.fadeOutPendingCausal.executor.dispose();
      this.fadeOutPendingCausal = null;
    }
    this.fadeOutPendingLegacy = null;
    if (this.activeCausal) {
      this.activeCausal.panic();
    }
    this.legacyKernel.resetAllStates();
    this.peakAccL = 0;
    this.peakAccR = 0;
    this.postMessage({
      type: 'PANIC_COMPLETE',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: msg.requestId,
      graphRevision: this.activeGraphRevision,
      planRevision: this.activePlanRevision,
      engineType: this.activeEngine,
    });
  }

  private handleSetAudioAsset(
    msg: Extract<WorkletInboundMessage, { type: 'SET_AUDIO_ASSET' }>,
  ): void {
    const asset: StoredAudioAsset = {
      nodeId: msg.nodeId,
      left: msg.left,
      right: msg.right,
      assetSampleRate: msg.assetSampleRate,
      playing: msg.playing,
      cursor: 0,
    };
    this.audioAssets.set(msg.nodeId, asset);
    this.legacyKernel.setAudioFile(msg.nodeId, msg.left, msg.right, msg.playing);
    if (this.activeCausal) {
      this.activeCausal.setAudioFile(msg.nodeId, msg.left, msg.right, msg.playing);
    }
    if (this.preparedCausal) {
      this.preparedCausal.executor.setAudioFile(msg.nodeId, msg.left, msg.right, msg.playing);
    }

    const mismatch = msg.assetSampleRate > 0 && msg.assetSampleRate !== this.sampleRate;
    this.postMessage({
      type: 'AUDIO_ASSET_APPLIED',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: msg.requestId,
      graphRevision: this.activeGraphRevision,
      planRevision: this.activePlanRevision,
      engineType: this.activeEngine,
      nodeId: msg.nodeId,
      sampleRateMismatch: mismatch,
      assetSampleRate: msg.assetSampleRate,
      runtimeSampleRate: this.sampleRate,
      warning: mismatch
        ? `Audio asset sample rate (${msg.assetSampleRate} Hz) differs from runtime AudioContext (${this.sampleRate} Hz); played at native decoded sample buffer rate unless resampled.`
        : undefined,
    });
  }

  private handleRemoveAudioAsset(
    msg: Extract<WorkletInboundMessage, { type: 'REMOVE_AUDIO_ASSET' }>,
  ): void {
    this.audioAssets.delete(msg.nodeId);
    if (this.activeCausal && this.activeCausal.removeAudioFile) {
      this.activeCausal.removeAudioFile(msg.nodeId);
    }
    if (this.preparedCausal && this.preparedCausal.executor.removeAudioFile) {
      this.preparedCausal.executor.removeAudioFile(msg.nodeId);
    }
  }

  private handlePlayAudioAsset(
    msg: Extract<WorkletInboundMessage, { type: 'PLAY_AUDIO_ASSET' }>,
  ): void {
    const asset = this.audioAssets.get(msg.nodeId);
    if (asset) {
      asset.playing = msg.playing;
      if (msg.resetPtr) asset.cursor = 0;
    }
    this.legacyKernel.playAudioFile(msg.nodeId, msg.playing, Boolean(msg.resetPtr));
    if (this.activeCausal) {
      this.activeCausal.playAudioFile(msg.nodeId, msg.playing, Boolean(msg.resetPtr));
    }
  }

  /**
   * M3.1.0-E: Processes arbitrary audio block sizes (16, 32, 64, 100, 128, 173, 192, 256, 512, ...)
   * via zero-allocation `QUANTUM_SIZE` sub-block chunking over pre-allocated scratch buffers.
   */
  processQuantum(
    inL: Float32Array | null,
    inR: Float32Array | null,
    outL: Float32Array,
    outR: Float32Array,
    numSamples = outL.length,
  ): void {
    const totalSamples = Math.max(0, Math.min(numSamples, outL.length, outR.length));
    if (totalSamples === 0) return;

    const t0 = this.diagnosticLevel !== 'off' ? getNowMs(this.clockOverride) : null;

    // 1. Commit any queued swap at the start of the render block
    if (this.queuedCausalActivation || this.queuedLegacyActivation) {
      this.commitQueuedSwapAtQuantumBoundary();
    }

    // 2. Panic immediate silence window
    if (this.panicMuteQuantaRemaining > 0) {
      this.panicMuteQuantaRemaining--;
      outL.fill(0, 0, totalSamples);
      outR.fill(0, 0, totalSamples);
      this.quantaProcessed++;
      this.samplesProcessed += totalSamples;
      return;
    }

    // 3. Process full block in <= QUANTUM_SIZE sub-blocks with ZERO heap allocations
    let offset = 0;
    while (offset < totalSamples) {
      let chunk = Math.min(QUANTUM_SIZE, totalSamples - offset);

      // Split chunk cleanly at exact fade phase completion boundary so fade_out -> swap(0) -> fade_in
      // lands on the exact zero-gain sample regardless of caller block size!
      if (
        this.fadePhase === 'fade_out_then_swap' ||
        this.fadePhase === 'fade_in' ||
        this.fadePhase === 'crossfade'
      ) {
        const remainingPhase = Math.max(1, this.fadeTotalSamples - this.fadeSamplesElapsed);
        if (remainingPhase < chunk) {
          chunk = remainingPhase;
        }
      }

      this.processSubBlock(inL, inR, outL, outR, offset, chunk);
      offset += chunk;
    }

    // 4. Peak tracking & timing telemetry across full processed block
    for (let i = 0; i < totalSamples; i++) {
      const aL = Math.abs(outL[i]);
      const aR = Math.abs(outR[i]);
      if (aL > this.peakAccL) this.peakAccL = aL;
      if (aR > this.peakAccR) this.peakAccR = aR;
    }

    this.quantaProcessed++;
    this.samplesProcessed += totalSamples;
    this.samplesSincePeakReport += totalSamples;

    if (t0 !== null) {
      const t1 = getNowMs(this.clockOverride);
      if (t1 !== null) {
        const dt = t1 - t0;
        this.lastQuantumDurationMs = dt;
        if (this.avgQuantumDurationMs === null) {
          this.avgQuantumDurationMs = dt;
        } else {
          this.avgQuantumDurationMs = this.avgQuantumDurationMs * 0.92 + dt * 0.08;
        }
        if (this.maxQuantumDurationMs === null || dt > this.maxQuantumDurationMs) {
          this.maxQuantumDurationMs = dt;
        }
      }
    }

    // 5. Periodic outbound metering & fault reporting (~30 ms interval, never per-sample)
    if (this.samplesSincePeakReport >= PEAK_REPORT_INTERVAL_SAMPLES) {
      this.samplesSincePeakReport = 0;
      this.postMessage({
        type: 'PEAK',
        l: this.peakAccL,
        r: this.peakAccR,
        ...(this.diagnosticLevel !== 'off'
          ? { performance: this.buildPerformanceSnapshot() }
          : {}),
      });
      this.peakAccL = 0;
      this.peakAccR = 0;

      if (this.diagnosticLevel !== 'off') {
        this.reportNewFaultsAndLimits();
      }
    }
  }

  private processSubBlock(
    inL: Float32Array | null,
    inR: Float32Array | null,
    outL: Float32Array,
    outR: Float32Array,
    offset: number,
    count: number,
  ): void {
    // Prepare pre-allocated input scratch slice (zero TypedArray allocations)
    const gain = this.inputGain;
    let srcL: Float32Array;
    let srcR: Float32Array;
    if (!inL) {
      srcL = this.scratchZeroL;
      srcR = this.scratchZeroR;
    } else if (offset === 0 && gain === 1.0 && inL.length >= count && (!inR || inR.length >= count)) {
      srcL = inL;
      srcR = inR ?? inL;
    } else {
      for (let i = 0; i < count; i++) {
        const idx = offset + i;
        const lVal = idx < inL.length ? inL[idx] : 0;
        const rVal = inR ? (idx < inR.length ? inR[idx] : 0) : lVal;
        this.scratchInL[i] = lVal * gain;
        this.scratchInR[i] = rVal * gain;
      }
      srcL = this.scratchInL;
      srcR = this.scratchInR;
    }

    const dstL = this.scratchBlockL;
    const dstR = this.scratchBlockR;

    if (this.activeEngine === 'causal_topological_v1') {
      if (!this.activeCausal) {
        dstL.fill(0, 0, count);
        dstR.fill(0, 0, count);
      } else if (this.fadePhase === 'crossfade' && this.outgoingCausal) {
        this.outgoingCausal.processBlock(srcL, srcR, this.scratchOutL, this.scratchOutR, count);
        this.activeCausal.processBlock(srcL, srcR, this.scratchNewL, this.scratchNewR, count);
        const total = this.fadeTotalSamples;
        for (let i = 0; i < count; i++) {
          const w = Math.min(1.0, (this.fadeSamplesElapsed + i + 1) / total);
          const oneMinusW = 1.0 - w;
          dstL[i] = this.scratchOutL[i] * oneMinusW + this.scratchNewL[i] * w;
          dstR[i] = this.scratchOutR[i] * oneMinusW + this.scratchNewR[i] * w;
        }
        this.fadeSamplesElapsed += count;
        if (this.fadeSamplesElapsed >= total) {
          this.outgoingCausal.dispose();
          this.outgoingCausal = null;
          this.fadePhase = 'none';
          this.runtimeState = 'ACTIVE';
        }
      } else if (this.fadePhase === 'fade_out_then_swap') {
        this.activeCausal.processBlock(srcL, srcR, dstL, dstR, count);
        const total = this.fadeTotalSamples;
        for (let i = 0; i < count; i++) {
          const w = Math.max(0.0, 1.0 - (this.fadeSamplesElapsed + i + 1) / total);
          dstL[i] *= w;
          dstR[i] *= w;
        }
        this.fadeSamplesElapsed += count;
        if (this.fadeSamplesElapsed >= total) {
          this.completeFadeOutSwapAtZeroGain();
        }
      } else {
        this.activeCausal.processBlock(srcL, srcR, dstL, dstR, count);
        if (this.fadePhase === 'fade_in') {
          const total = this.fadeTotalSamples;
          for (let i = 0; i < count; i++) {
            const w = Math.min(1.0, (this.fadeSamplesElapsed + i + 1) / total);
            dstL[i] *= w;
            dstR[i] *= w;
          }
          this.fadeSamplesElapsed += count;
          if (this.fadeSamplesElapsed >= total) {
            this.fadePhase = 'none';
            this.runtimeState = 'ACTIVE';
          }
        }
      }
    } else {
      // Legacy Jacobi 1-sample engine (exact frozen ReverbDspKernel)
      this.legacyKernel.processBlock(srcL, srcR, dstL, dstR, count);
      if (this.fadePhase === 'fade_out_then_swap') {
        const total = this.fadeTotalSamples;
        for (let i = 0; i < count; i++) {
          const w = Math.max(0.0, 1.0 - (this.fadeSamplesElapsed + i + 1) / total);
          dstL[i] *= w;
          dstR[i] *= w;
        }
        this.fadeSamplesElapsed += count;
        if (this.fadeSamplesElapsed >= total) {
          this.completeFadeOutSwapAtZeroGain();
        }
      } else if (this.fadePhase === 'fade_in') {
        const total = this.fadeTotalSamples;
        for (let i = 0; i < count; i++) {
          const w = Math.min(1.0, (this.fadeSamplesElapsed + i + 1) / total);
          dstL[i] *= w;
          dstR[i] *= w;
        }
        this.fadeSamplesElapsed += count;
        if (this.fadeSamplesElapsed >= total) {
          this.fadePhase = 'none';
          this.runtimeState = 'ACTIVE';
        }
      }
    }

    for (let i = 0; i < count; i++) {
      outL[offset + i] = dstL[i];
      outR[offset + i] = dstR[i];
    }
  }

  private reportNewFaultsAndLimits(): void {
    if (this.activeEngine === 'causal_topological_v1' && this.activeCausal) {
      const diag = this.activeCausal.getDiagnostics();
      if (diag.faultCount > this.lastReportedFaultCount && diag.faults.length > 0) {
        this.lastReportedFaultCount = diag.faultCount;
        const latest = diag.faults[diag.faults.length - 1];
        this.postMessage({ type: 'FAULT', fault: latest });
      }
      const hits = diag.bufferLimitEvents.reduce((s, e) => s + e.count, 0);
      if (hits > this.lastReportedBufferLimitHits && diag.bufferLimitEvents.length > 0) {
        this.lastReportedBufferLimitHits = hits;
        this.postMessage({
          type: 'BUFFER_LIMIT_WARNING',
          events: diag.bufferLimitEvents.map((e) => ({
            nodeId: e.nodeId,
            nodeType: e.nodeType,
            paramName: e.paramName,
            count: e.count,
          })),
        });
      }
    } else {
      const totalFaults = this.legacyKernel.totalFaultCount || 0;
      if (totalFaults > this.lastReportedFaultCount && this.legacyKernel.faults?.length > 0) {
        this.lastReportedFaultCount = totalFaults;
        const latest = this.legacyKernel.faults[this.legacyKernel.faults.length - 1];
        this.postMessage({ type: 'FAULT', fault: latest });
      }
    }
  }
}

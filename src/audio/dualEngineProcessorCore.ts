/**
 * Dual-Engine AudioWorklet Processor Core — Candles M2.3
 *
 * Pure TypeScript, zero DOM/React dependencies — shared directly between:
 *   1. Real browser `AudioWorkletProcessor` (`src/audio/dualEngineWorklet.ts`)
 *   2. Deterministic headless Node integration & parity tests (`tests/integration/`)
 *
 * Architectural guarantees:
 *   - Uses the EXACT frozen `ReverbDspKernel` for `legacy_jacobi_1sample`
 *   - Uses the EXACT authoritative `CandlesCausalExecutor` for `causal_topological_v1`
 *   - ZERO third DSP implementation, ZERO `eval`/`new Function`, ZERO silent fallback to legacy
 *   - Transactional candidate plan preparation with preflight memory check (never breaks active plan)
 *   - Atomic plan swap at render-quantum boundaries (128 samples)
 *   - Audibly safe transition strategies:
 *       * `state_preserving_swap` (causality-safe state transfer + atomic swap)
 *       * `linear_crossfade` (256-sample pre-allocated linear ramp, zero heap allocs in process)
 *       * `fade_out_swap_fade_in` (bounded fallback when memory/CPU budget prohibits dual-plan overlap)
 *   - Zero dynamic allocations inside `processQuantum()` hot path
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
  TransitionStrategy,
  WorkletDiagnosticsPayload,
  WorkletInboundMessage,
  WorkletOutboundMessage,
  WorkletPerformanceSnapshot,
} from './protocol';

const { ReverbDspKernel } = createDspKernelModule();

const QUANTUM_SIZE = 128;
const CROSSFADE_SAMPLES = 256; // ~5.33 ms @ 48 kHz (2 render quanta)
const FADE_OUT_IN_SAMPLES = 128; // ~2.67 ms @ 48 kHz (1 quantum out + 1 quantum in)
const PEAK_REPORT_INTERVAL_SAMPLES = 1440; // ~30 ms @ 48 kHz

function getNowMs(): number | null {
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
}

export class DualEngineProcessorCore {
  private readonly sampleRate: number;
  private readonly postMessage: (msg: WorkletOutboundMessage) => void;
  private readonly defaultMemoryBudgetBytes: number;

  // Dual engines (exact authoritative implementations — NO third DSP engine!)
  private legacyKernel: InstanceType<typeof ReverbDspKernel>;
  private activeCausal: CandlesCausalExecutor | null = null;
  private outgoingCausal: CandlesCausalExecutor | null = null;

  // Pending prepared plans awaiting quantum-boundary activation
  private preparedCausal: PendingCausalCandidate | null = null;
  private queuedCausalActivation: PendingCausalCandidate | null = null;
  private queuedLegacyActivation: PendingLegacyCandidate | null = null;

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
  private pendingFadeSwapStrategy: TransitionStrategy = 'state_preserving_swap';
  private transitionCount = 0;
  private lastTransitionStrategy: TransitionStrategy | null = null;

  // Pre-allocated 128-sample scratch buffers for zero-allocation crossfading
  private readonly scratchOutL = new Float32Array(QUANTUM_SIZE);
  private readonly scratchOutR = new Float32Array(QUANTUM_SIZE);
  private readonly scratchNewL = new Float32Array(QUANTUM_SIZE);
  private readonly scratchNewR = new Float32Array(QUANTUM_SIZE);
  private readonly scratchZeroL = new Float32Array(QUANTUM_SIZE);
  private readonly scratchZeroR = new Float32Array(QUANTUM_SIZE);
  private readonly scratchInL = new Float32Array(QUANTUM_SIZE);
  private readonly scratchInR = new Float32Array(QUANTUM_SIZE);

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
    this.clockAvailable = getNowMs() !== null;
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
        this.queuedCausalActivation?.planRevision ??
        this.preparedCausal?.planRevision ??
        this.queuedLegacyActivation?.planRevision ??
        null,
      activeCompilationSignature: this.activeCompilationSignature,
      activeScheduleSignature: this.activeScheduleSignature,
      memoryBytes: this.getCurrentActiveMemoryBytes(),
      audioAssetBytes: this.getAudioAssetsTotalBytes(),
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
    const t0 = getNowMs();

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
      const t1 = getNowMs();
      this.lastPrepareMs = t0 !== null && t1 !== null ? Number((t1 - t0).toFixed(3)) : null;

      this.postMessage({
        type: 'PLAN_READY',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: 'legacy_jacobi_1sample',
        prepareTimeMs: this.lastPrepareMs ?? 0,
        planSummary: null,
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

    const prevState = this.runtimeState;
    if (this.runtimeState !== 'ACTIVE') {
      this.runtimeState = 'PREPARING';
    }

    const activeBytes = this.activeCausal ? this.activeCausal.getMemoryStats().totalTypedArrayBytes : 0;
    const budgetBytes = opts.memoryBudgetBytes ?? this.defaultMemoryBudgetBytes;

    // First attempt with requested transition mode; if crossfade exceeds transition peak budget,
    // downgrade transition strategy explicitly to `fade_out_swap_fade_in` (releasing old plan before peak overlap)
    let effectiveStrategy = requestedStrategy;
    const candidate = new CandlesCausalExecutor();
    let prep = candidate.prepare(msg.ir, {
      interpolationMode: opts.interpolationMode ?? 'cubic',
      enableParamSmoothing: opts.enableParamSmoothing !== false,
      diagnosticLevel: opts.diagnosticLevel ?? this.diagnosticLevel,
      memoryBudgetBytes: budgetBytes,
      activePlanBytes: activeBytes,
      transitionMode: effectiveStrategy === 'linear_crossfade' ? 'crossfade' : 'state_transfer',
    });

    if (!prep.ok && effectiveStrategy === 'linear_crossfade') {
      // Retry without crossfade scratch overhead (fade_out_swap_fade_in frees outgoing before activating)
      effectiveStrategy = 'fade_out_swap_fade_in';
      prep = candidate.prepare(msg.ir, {
        interpolationMode: opts.interpolationMode ?? 'cubic',
        enableParamSmoothing: opts.enableParamSmoothing !== false,
        diagnosticLevel: opts.diagnosticLevel ?? this.diagnosticLevel,
        memoryBudgetBytes: budgetBytes,
        activePlanBytes: 0,
        transitionMode: 'replace',
      });
    }

    const t1 = getNowMs();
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
        reason: prep.diagnostics.map((d) => `[${d.code}] ${d.message}`).join('; ') || 'Candidate plan preparation failed.',
        code: prep.diagnostics[0]?.code ?? 'PREPARE_FAILED',
        diagnostics: prep.diagnostics,
        preflight: prep.preflight,
        activePlanPreserved: true,
      });
      return;
    }

    // Dispose any previously prepared (unactivated) candidate before storing new candidate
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
      prepareTimeMs: this.lastPrepareMs ?? 0,
      planSummary: prep.planSummary,
      preflight: prep.preflight,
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
    if (this.queuedCausalActivation) {
      this.queuedCausalActivation.executor.dispose();
    }
    this.queuedCausalActivation = candidate;
    if (this.runtimeState === 'ACTIVE') {
      this.runtimeState = 'TRANSITIONING';
    }
  }

  private scheduleLegacyActivation(candidate: PendingLegacyCandidate): void {
    this.queuedLegacyActivation = candidate;
    if (this.runtimeState === 'ACTIVE') {
      this.runtimeState = 'TRANSITIONING';
    }
  }

  private commitQueuedSwapAtQuantumBoundary(): void {
    // 1. Causal activation
    if (this.queuedCausalActivation) {
      const next = this.queuedCausalActivation;
      this.queuedCausalActivation = null;

      const switchingEngine = this.activeEngine !== 'causal_topological_v1';
      let actualStrategy: TransitionStrategy = next.transitionStrategy;
      let transferReport: StateTransferReport | null = null;

      if (this.outgoingCausal) {
        this.outgoingCausal.dispose();
        this.outgoingCausal = null;
      }

      if (!this.activeCausal || switchingEngine) {
        // Switching from IDLE or from legacy -> causal: fade_out_swap_fade_in or direct activation
        if (this.activeCausal) {
          this.activeCausal.dispose();
        }
        this.activeCausal = next.executor;
        this.activeEngine = 'causal_topological_v1';
        this.syncAssetsToCausalExecutor(this.activeCausal);
        if (switchingEngine && actualStrategy !== 'state_preserving_swap') {
          this.fadePhase = 'fade_in';
          this.fadeSamplesElapsed = 0;
          this.fadeTotalSamples = FADE_OUT_IN_SAMPLES;
          actualStrategy = 'fade_out_swap_fade_in';
        } else {
          this.fadePhase = 'none';
        }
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
      } else {
        // fade_out_swap_fade_in: dispose previous cleanly and fade incoming in
        if (next.preserveState && !next.resetState) {
          transferReport = next.executor.transferCompatibleStateFrom(this.activeCausal);
        }
        this.activeCausal.dispose();
        this.activeCausal = next.executor;
        this.fadePhase = 'fade_in';
        this.fadeSamplesElapsed = 0;
        this.fadeTotalSamples = FADE_OUT_IN_SAMPLES;
        actualStrategy = 'fade_out_swap_fade_in';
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
        compilationSignature: next.compilationSignature,
        scheduleSignature: next.scheduleSignature,
        memoryBytes: next.memoryBytes,
      });
      return;
    }

    // 2. Legacy activation
    if (this.queuedLegacyActivation) {
      const next = this.queuedLegacyActivation;
      this.queuedLegacyActivation = null;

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
      this.lastTransitionStrategy = switchingEngine ? 'fade_out_swap_fade_in' : next.transitionStrategy;
      if (switchingEngine) {
        this.fadePhase = 'fade_in';
        this.fadeSamplesElapsed = 0;
        this.fadeTotalSamples = FADE_OUT_IN_SAMPLES;
        this.runtimeState = 'TRANSITIONING';
      } else {
        this.fadePhase = 'none';
        this.runtimeState = 'ACTIVE';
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
        actualTransitionStrategy: this.lastTransitionStrategy,
        stateTransfer: null,
        compilationSignature: null,
        scheduleSignature: null,
        memoryBytes: this.getCurrentActiveMemoryBytes(),
      });
    }
  }

  private handleUpdateParameters(
    msg: Extract<WorkletInboundMessage, { type: 'UPDATE_PARAMETERS' }>,
  ): void {
    const t0 = getNowMs();
    if (msg.engineType !== this.activeEngine) {
      this.postMessage({
        type: 'PARAMETERS_REJECTED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
        engineType: this.activeEngine,
        reason: `Parameter update targeted '${msg.engineType}' while active engine is '${this.activeEngine}'.`,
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
      const t1 = getNowMs();
      this.lastParamUpdateApplyMs = t0 !== null && t1 !== null ? Number((t1 - t0).toFixed(4)) : null;
      this.postMessage({
        type: 'PARAMETERS_APPLIED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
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

    const t1 = getNowMs();
    this.lastParamUpdateApplyMs = t0 !== null && t1 !== null ? Number((t1 - t0).toFixed(4)) : null;

    if (allApplied) {
      this.postMessage({
        type: 'PARAMETERS_APPLIED',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: msg.requestId,
        graphRevision: msg.graphRevision,
        planRevision: msg.planRevision,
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
   * Processes one audio render quantum (typically 128 frames) with zero heap allocations.
   */
  processQuantum(
    inL: Float32Array | null,
    inR: Float32Array | null,
    outL: Float32Array,
    outR: Float32Array,
    numSamples = outL.length,
  ): void {
    const t0 = this.diagnosticLevel !== 'off' ? getNowMs() : null;
    const count = Math.min(numSamples, QUANTUM_SIZE);

    // 1. Atomic plan swap strictly at render-quantum boundary
    if (this.queuedCausalActivation || this.queuedLegacyActivation) {
      this.commitQueuedSwapAtQuantumBoundary();
    }

    // 2. Panic immediate silence window
    if (this.panicMuteQuantaRemaining > 0) {
      this.panicMuteQuantaRemaining--;
      outL.fill(0, 0, count);
      outR.fill(0, 0, count);
      this.quantaProcessed++;
      this.samplesProcessed += count;
      return;
    }

    // 3. Apply input gain into pre-allocated scratch buffers (zero allocations)
    const gain = this.inputGain;
    let srcL: Float32Array;
    let srcR: Float32Array;
    if (!inL) {
      srcL = this.scratchZeroL;
      srcR = this.scratchZeroR;
    } else if (gain === 1.0) {
      srcL = inL;
      srcR = inR ?? inL;
    } else {
      for (let i = 0; i < count; i++) {
        this.scratchInL[i] = inL[i] * gain;
        this.scratchInR[i] = (inR ? inR[i] : inL[i]) * gain;
      }
      srcL = this.scratchInL;
      srcR = this.scratchInR;
    }

    // 4. Process through selected active engine
    if (this.activeEngine === 'causal_topological_v1') {
      if (!this.activeCausal) {
        outL.fill(0, 0, count);
        outR.fill(0, 0, count);
      } else if (this.fadePhase === 'crossfade' && this.outgoingCausal) {
        // Linear correlated crossfade between outgoing and incoming causal plans
        this.outgoingCausal.processBlock(srcL, srcR, this.scratchOutL, this.scratchOutR, count);
        this.activeCausal.processBlock(srcL, srcR, this.scratchNewL, this.scratchNewR, count);
        const total = this.fadeTotalSamples;
        for (let i = 0; i < count; i++) {
          const w = Math.min(1.0, (this.fadeSamplesElapsed + i + 1) / total);
          const oneMinusW = 1.0 - w;
          outL[i] = this.scratchOutL[i] * oneMinusW + this.scratchNewL[i] * w;
          outR[i] = this.scratchOutR[i] * oneMinusW + this.scratchNewR[i] * w;
        }
        this.fadeSamplesElapsed += count;
        if (this.fadeSamplesElapsed >= total) {
          this.outgoingCausal.dispose();
          this.outgoingCausal = null;
          this.fadePhase = 'none';
          this.runtimeState = 'ACTIVE';
        }
      } else {
        this.activeCausal.processBlock(srcL, srcR, outL, outR, count);
        if (this.fadePhase === 'fade_in') {
          const total = this.fadeTotalSamples;
          for (let i = 0; i < count; i++) {
            const w = Math.min(1.0, (this.fadeSamplesElapsed + i + 1) / total);
            outL[i] *= w;
            outR[i] *= w;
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
      this.legacyKernel.processBlock(srcL, srcR, outL, outR, count);
      if (this.fadePhase === 'fade_in') {
        const total = this.fadeTotalSamples;
        for (let i = 0; i < count; i++) {
          const w = Math.min(1.0, (this.fadeSamplesElapsed + i + 1) / total);
          outL[i] *= w;
          outR[i] *= w;
        }
        this.fadeSamplesElapsed += count;
        if (this.fadeSamplesElapsed >= total) {
          this.fadePhase = 'none';
          this.runtimeState = 'ACTIVE';
        }
      }
    }

    // 5. Peak tracking & timing telemetry
    for (let i = 0; i < count; i++) {
      const aL = Math.abs(outL[i]);
      const aR = Math.abs(outR[i]);
      if (aL > this.peakAccL) this.peakAccL = aL;
      if (aR > this.peakAccR) this.peakAccR = aR;
    }

    this.quantaProcessed++;
    this.samplesProcessed += count;
    this.samplesSincePeakReport += count;

    if (t0 !== null) {
      const t1 = getNowMs();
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

    // 6. Periodic outbound metering & fault reporting (~30 ms interval, never per-sample)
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

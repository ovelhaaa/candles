/**
 * Dual-Engine Real-Time AudioEngine Controller — Candles M2.3
 *
 * Manages:
 *   - Reproducible Vite-bundled dual-engine AudioWorklet (`legacy_jacobi_1sample` & `causal_topological_v1`)
 *   - Dedicated off-audio-thread Compiler Web Worker (`compilerWorker.ts`)
 *   - Versioned runtime message protocol (`src/audio/protocol.ts`)
 *   - Preservation of last valid active audio plan on algebraic cycles / compilation failures
 *   - Coalesced real-time parameter updates (never allocating in audio hot path; auto-recompiling when needed)
 *   - Audio asset retention across plan swaps & engine switches
 *   - Synchronized Audible A/B comparison playback (original gain vs explicitly labeled RMS level-matched)
 */

import dualEngineWorkletUrl from './dualEngineWorklet?worker&url';
import type { CompilerWorkerResponse } from './compilerWorker';
import {
  ParameterSyncState,
  PreparePlanOptions,
  RUNTIME_PROTOCOL_VERSION,
  RuntimeEngineState,
  RuntimeStatusSnapshot,
  TransitionStrategy,
  WorkletDiagnosticsPayload,
  WorkletInboundMessage,
  WorkletOutboundMessage,
  WorkletPerformanceSnapshot,
} from './protocol';
import { compileDspGraph, CompilerDiagnostic, CompileResult, TemporalSemantics } from '../dsp/compiler';
import {
  DspDiagnostic,
  DspGraph,
  GraphChangeKind,
  MacroDefLike,
  NormalizedGraphResult,
  RuntimeFault,
  VisualEdgeLike,
  VisualNodeLike,
} from '../dsp/contract/types';
import { DiagnosticLevel, StateTransferReport } from '../dsp/executor';
import { classifyGraphChange, normalizeDspGraph } from '../dsp/graph/normalizeGraph';
import {
  KernelBufferLimitEvent,
  KernelNodeTelemetry,
} from '../dsp/runtime/reverbKernel.js';
import { runAcousticAnalysis } from '../dsp/analysis';

export interface GraphSyncResult {
  applied: boolean;
  changeKind: GraphChangeKind;
  normalized: NormalizedGraphResult;
}

export interface IrAnalysisOptions {
  sampleRate?: number;
  disableLimiter?: boolean;
  blockSize?: number;
  temporalSemantics?: TemporalSemantics;
}

export interface IrAnalysisResult {
  buffer: AudioBuffer | null;
  channelL: Float32Array;
  channelR: Float32Array;
  sampleRate: number;
  rt60: number;
  rt60L: number;
  rt60R: number;
  edc: Float32Array;
  edcR: Float32Array;
  peakL: number;
  peakR: number;
  diagnostics: DspDiagnostic[];
  telemetry: Record<string, KernelNodeTelemetry>;
  faultCount: number;
}

export interface AudibleABState {
  isPlaying: boolean;
  activeSlot: 'A' | 'B';
  levelMatched: boolean;
  levelMatchGainDbB: number;
  labelA: string;
  labelB: string;
  durationSec: number;
}

interface CachedAudioAsset {
  nodeId: string;
  left: Float32Array;
  right: Float32Array | null;
  assetSampleRate: number;
  playing: boolean;
}

function extractParamDiff(
  prev: DspGraph | null,
  next: DspGraph,
): Array<{ nodeId: string; paramName: string; value: number | string | number[][] }> {
  const updates: Array<{ nodeId: string; paramName: string; value: number | string | number[][] }> = [];
  const prevById = new Map(prev ? prev.nodes.map((n) => [n.id, n]) : []);

  for (const node of next.nodes) {
    const prevNode = prevById.get(node.id);
    for (const [paramName, paramVal] of Object.entries(node.parameters)) {
      const prevVal = prevNode?.parameters[paramName];
      if (paramVal.kind === 'scalar') {
        if (!prevVal || prevVal.kind !== 'scalar' || prevVal.value !== paramVal.value) {
          updates.push({ nodeId: node.id, paramName, value: paramVal.value });
        }
      } else if (paramVal.kind === 'expression') {
        if (!prevVal || prevVal.kind !== 'expression' || prevVal.value !== paramVal.value) {
          updates.push({ nodeId: node.id, paramName, value: paramVal.value });
        }
      } else if (paramVal.kind === 'matrix') {
        if (
          !prevVal ||
          prevVal.kind !== 'matrix' ||
          JSON.stringify(prevVal.value) !== JSON.stringify(paramVal.value)
        ) {
          updates.push({ nodeId: node.id, paramName, value: paramVal.value });
        }
      }
    }
  }
  return updates;
}

function computeStereoRms(l: Float32Array, r: Float32Array): number {
  const n = Math.min(l.length, r.length);
  if (n === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    sumSq += 0.5 * (l[i] * l[i] + r[i] * r[i]);
  }
  return Math.sqrt(sumSq / n);
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  workletNode: AudioWorkletNode | null = null;
  isPlaying = false;

  osc: OscillatorNode | null = null;
  gain: GainNode | null = null;

  vizListeners: Record<string, ((buffer: Float32Array) => void)[]> = {};
  peakListeners: ((peakL: number, peakR: number) => void)[] = [];
  latencyListeners: Record<string, ((latencyMs: number) => void)[]> = {};
  faultListeners: ((fault: RuntimeFault) => void)[] = [];
  bufferLimitListeners: ((events: KernelBufferLimitEvent[]) => void)[] = [];
  runtimeStatusListeners: ((status: RuntimeStatusSnapshot) => void)[] = [];
  lastBufferLimitEvents: KernelBufferLimitEvent[] = [];

  mediaRecorder: MediaRecorder | null = null;
  recordedChunks: Blob[] = [];
  isRecording = false;
  mediaDest: MediaStreamAudioDestinationNode | null = null;

  lastNormalized: NormalizedGraphResult | null = null;
  lastValidNormalized: NormalizedGraphResult | null = null;
  lastActiveNormalized: NormalizedGraphResult | null = null;
  lastDiagnostics: DspDiagnostic[] = [];
  pendingStateReset = false;

  // Dual-engine M2.3 state
  selectedEngine: TemporalSemantics = 'legacy_jacobi_1sample';
  activeEngine: TemporalSemantics = 'legacy_jacobi_1sample';
  runtimeState: RuntimeEngineState = 'IDLE';
  diagnosticLevel: DiagnosticLevel = 'normal';
  conservativeCausality = false;
  defaultTransitionStrategy: TransitionStrategy = 'state_preserving_swap';

  private requestCounter = 0;
  private editingGraphRevision = 0;
  private requestedGraphRevision = 0;
  private confirmedGraphRevision = 0;
  private paramSyncState: ParameterSyncState = 'idle';
  private planRevisionCounter = 0;
  private activeGraphRevision = 0;
  private activePlanRevision = 0;
  private pendingPlanRevision: number | null = null;
  private lastCompileTimeMs: number | null = null;
  private lastPrepareTimeMs: number | null = null;
  private lastRejectionReason: string | null = null;
  private lastRejectionDiagnostics: CompilerDiagnostic[] = [];
  private lastStateTransfer: StateTransferReport | null = null;
  private lastTransitionStrategy: TransitionStrategy | null = null;
  private lastPerformance: WorkletPerformanceSnapshot | null = null;

  // Compiler Web Worker for off-audio-thread Graph IR compilation
  private compilerWorker: Worker | null = null;
  private latestCompileRequestId = 0;

  // Pending diagnostic request resolvers
  private pendingDiagnosticsResolvers = new Map<number, (payload: WorkletDiagnosticsPayload) => void>();

  // Retained audio assets so param/plan updates never re-transfer large PCM
  private cachedAudioAssets = new Map<string, CachedAudioAsset>();

  // Coalesced hot parameter update queue (main thread)
  private pendingParamUpdates = new Map<string, { nodeId: string; paramName: string; value: number | string | number[][] }>();
  private paramFlushScheduled = false;

  // Audible A/B playback controller state
  private abSourceA: AudioBufferSourceNode | null = null;
  private abSourceB: AudioBufferSourceNode | null = null;
  private abGainA: GainNode | null = null;
  private abGainB: GainNode | null = null;
  private abState: AudibleABState = {
    isPlaying: false,
    activeSlot: 'A',
    levelMatched: false,
    levelMatchGainDbB: 0,
    labelA: 'A',
    labelB: 'B',
    durationSec: 0,
  };
  private abListeners: ((state: AudibleABState) => void)[] = [];

  syncStats = {
    visualSkipped: 0,
    parametricUpdates: 0,
    structuralUpdates: 0,
    rejectedInvalid: 0,
    causalCompilations: 0,
    causalRejections: 0,
    causalActivations: 0,
  };

  private nextRequestId(): number {
    return ++this.requestCounter;
  }

  private nextPlanRevision(): number {
    return ++this.planRevisionCounter;
  }

  private emitRuntimeStatus(): void {
    const snap = this.getRuntimeStatus();
    for (let i = 0; i < this.runtimeStatusListeners.length; i++) {
      this.runtimeStatusListeners[i](snap);
    }
  }

  getRuntimeStatus(): RuntimeStatusSnapshot {
    return {
      selectedEngine: this.selectedEngine,
      activeEngine: this.activeEngine,
      runtimeState: this.runtimeState,
      diagnosticLevel: this.diagnosticLevel,
      conservativeCausality: this.conservativeCausality,
      editingGraphRevision: this.editingGraphRevision,
      requestedGraphRevision: this.requestedGraphRevision,
      confirmedGraphRevision: this.confirmedGraphRevision,
      paramSyncState: this.paramSyncState,
      activeGraphRevision: this.activeGraphRevision,
      activePlanRevision: this.activePlanRevision,
      pendingPlanRevision: this.pendingPlanRevision,
      activeDiffersFromEditing:
        this.editingGraphRevision > 0 &&
        (this.activeGraphRevision !== this.editingGraphRevision ||
          this.activeEngine !== this.selectedEngine),
      lastCompileTimeMs: this.lastCompileTimeMs,
      lastPrepareTimeMs: this.lastPrepareTimeMs,
      lastRejectionReason: this.lastRejectionReason,
      lastRejectionDiagnostics: [...this.lastRejectionDiagnostics],
      lastStateTransfer: this.lastStateTransfer,
      lastTransitionStrategy: this.lastTransitionStrategy,
      performance: this.lastPerformance,
    };
  }

  addRuntimeStatusListener(cb: (status: RuntimeStatusSnapshot) => void): () => void {
    this.runtimeStatusListeners.push(cb);
    return () => {
      this.runtimeStatusListeners = this.runtimeStatusListeners.filter((fn) => fn !== cb);
    };
  }

  private postToWorklet(msg: WorkletInboundMessage): void {
    if (!this.workletNode) return;
    this.workletNode.port.postMessage(msg);
  }

  private ensureCompilerWorker(): Worker | null {
    if (typeof Worker === 'undefined') return null;
    if (this.compilerWorker) return this.compilerWorker;
    try {
      this.compilerWorker = new Worker(new URL('./compilerWorker.ts', import.meta.url), {
        type: 'module',
      });
      return this.compilerWorker;
    } catch {
      return null;
    }
  }

  private compileOffAudioThread(
    graph: DspGraph,
    graphRevision: number,
    sampleRate: number,
  ): Promise<CompileResult> {
    const reqId = ++this.latestCompileRequestId;
    const worker = this.ensureCompilerWorker();
    const options = {
      sampleRate,
      memoryProfile: 'flexible' as const,
      temporalSemantics: 'causal_topological_v1' as const,
      conservativeCausality: this.conservativeCausality,
    };

    if (!worker) {
      return Promise.resolve(compileDspGraph(graph, options));
    }

    return new Promise<CompileResult>((resolve, reject) => {
      const onMessage = (ev: MessageEvent<CompilerWorkerResponse>) => {
        const data = ev.data;
        if (!data || data.requestId !== reqId) return;
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        if (data.type === 'COMPILE_RESULT' && data.result) {
          resolve(data.result);
        } else {
          reject(new Error(data.error || 'Compiler worker failed'));
        }
      };
      const onError = (ev: ErrorEvent) => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        // Graceful fallback to synchronous compilation if worker errors
        resolve(compileDspGraph(graph, options));
      };
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      worker.postMessage({
        type: 'COMPILE_GRAPH',
        requestId: reqId,
        graphRevision,
        graph,
        options,
      });
    });
  }

  async init(): Promise<void> {
    if (this.ctx && this.workletNode) return;
    this.ctx = new AudioContext();

    // Load Vite-bundled ES module AudioWorklet (works cleanly under `/` and `/candles/`, zero eval!)
    await this.ctx.audioWorklet.addModule(dualEngineWorkletUrl);

    this.workletNode = new AudioWorkletNode(this.ctx, 'candles-dual-engine-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });

    this.workletNode.port.onmessage = (e: MessageEvent<WorkletOutboundMessage>) => {
      this.handleWorkletMessage(e.data);
    };

    this.workletNode.connect(this.ctx.destination);

    // Sync diagnostic level
    this.postToWorklet({
      type: 'SET_DIAGNOSTIC_LEVEL',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: this.nextRequestId(),
      graphRevision: this.editingGraphRevision,
      planRevision: this.activePlanRevision,
      engineType: this.selectedEngine,
      diagnosticLevel: this.diagnosticLevel,
    });

    // Re-send any pre-loaded audio assets
    for (const asset of this.cachedAudioAssets.values()) {
      this.postToWorklet({
        type: 'SET_AUDIO_ASSET',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: this.nextRequestId(),
        graphRevision: this.editingGraphRevision,
        planRevision: this.activePlanRevision,
        engineType: this.selectedEngine,
        nodeId: asset.nodeId,
        left: asset.left,
        right: asset.right,
        assetSampleRate: asset.assetSampleRate,
        playing: asset.playing,
      });
    }

    // Flush the latest valid normalized graph into the newly initialized dual-engine worklet
    if (this.lastValidNormalized) {
      this.dispatchPlanForCurrentEngine(this.lastValidNormalized.graph, this.editingGraphRevision, {
        resetState: true,
        preserveState: false,
        transitionStrategy: 'state_preserving_swap',
      });
      this.pendingStateReset = false;
    }
  }

  private handleWorkletMessage(data: WorkletOutboundMessage): void {
    if (!data || typeof data !== 'object') return;

    switch (data.type) {
      case 'PEAK':
        if (data.performance) {
          this.lastPerformance = data.performance;
        }
        this.peakListeners.forEach((cb) => cb(data.l, data.r));
        break;
      case 'VISUALIZER': {
        const cbs = this.vizListeners[data.nodeId];
        if (cbs) cbs.forEach((cb) => cb(data.data));
        break;
      }
      case 'LATENCY_RESULT': {
        const cbs = this.latencyListeners[data.nodeId];
        if (cbs) cbs.forEach((cb) => cb(data.ms));
        break;
      }
      case 'FAULT': {
        const fault: RuntimeFault = {
          code: data.fault.code,
          nodeId: data.fault.nodeId ?? undefined,
          message: data.fault.message,
          sampleIndex: data.fault.sampleIndex,
        };
        this.faultListeners.forEach((cb) => cb(fault));
        break;
      }
      case 'BUFFER_LIMIT_WARNING': {
        const events: KernelBufferLimitEvent[] = data.events.map((e) => ({
          nodeId: e.nodeId,
          nodeType: e.nodeType,
          param: 'delayMs',
          maxRequestedSamples: 0,
          maxRequestedMs: 0,
          effectiveMaxSamples: 0,
          effectiveMaxMs: 0,
          capacitySamples: 0,
          hitCount: e.count,
          lastSampleIndex: 0,
        }));
        this.lastBufferLimitEvents = events;
        this.bufferLimitListeners.forEach((cb) => cb(events));
        break;
      }
      case 'PLAN_READY':
        this.lastPrepareTimeMs = data.prepareTimeMs;
        this.pendingPlanRevision = data.planRevision;
        if (this.runtimeState !== 'ACTIVE') {
          this.runtimeState = 'READY';
        }
        this.emitRuntimeStatus();
        break;
      case 'PLAN_ACTIVATED':
        this.activeEngine = data.engineType;
        this.activeGraphRevision = data.graphRevision;
        this.confirmedGraphRevision = data.graphRevision;
        this.activePlanRevision = data.planRevision;
        this.paramSyncState = 'confirmed';
        if (this.pendingPlanRevision === data.planRevision) {
          this.pendingPlanRevision = null;
        }
        this.lastStateTransfer = data.stateTransfer;
        this.lastTransitionStrategy = data.actualTransitionStrategy;
        this.lastRejectionReason = null;
        this.lastRejectionDiagnostics = [];
        this.runtimeState = 'ACTIVE';
        if (data.engineType === 'causal_topological_v1') {
          this.syncStats.causalActivations++;
        }
        if (this.lastValidNormalized) {
          this.lastActiveNormalized = this.lastValidNormalized;
        }
        this.emitRuntimeStatus();
        break;
      case 'PLAN_REJECTED':
        if (data.stale) return;
        this.syncStats.causalRejections++;
        this.lastRejectionReason = data.reason;
        this.lastRejectionDiagnostics = data.diagnostics ?? [];
        this.pendingPlanRevision = null;
        this.runtimeState = data.activePlanPreserved && this.activePlanRevision > 0 ? 'REJECTED' : 'ERROR';
        this.emitRuntimeStatus();
        break;
      case 'PARAMETERS_APPLIED':
        if (data.engineType === this.activeEngine && data.planRevision === this.activePlanRevision) {
          this.activeGraphRevision = Math.max(this.activeGraphRevision, data.graphRevision);
          this.confirmedGraphRevision = this.activeGraphRevision;
          if (this.confirmedGraphRevision >= this.requestedGraphRevision) {
            this.paramSyncState = 'confirmed';
          }
          this.emitRuntimeStatus();
        }
        break;
      case 'PARAMETERS_REJECTED':
        if (data.stale) return;
        this.paramSyncState = 'rejected';
        if (
          this.selectedEngine === 'causal_topological_v1' &&
          (data.requiresRecompile || data.requiresBufferResize) &&
          this.lastValidNormalized
        ) {
          // Automatic off-audio-thread recompile & atomic state-preserving swap for causality/resize transitions
          this.dispatchPlanForCurrentEngine(this.lastValidNormalized.graph, this.editingGraphRevision, {
            preserveState: true,
            resetState: false,
            transitionStrategy: this.defaultTransitionStrategy,
          });
        } else {
          this.emitRuntimeStatus();
        }
        break;
      case 'ENGINE_CHANGED':
        this.activeEngine = data.activeEngine;
        this.runtimeState = data.runtimeState;
        this.emitRuntimeStatus();
        break;
      case 'DIAGNOSTICS': {
        this.lastPerformance = data.payload.performance;
        const resolver = this.pendingDiagnosticsResolvers.get(data.requestId);
        if (resolver) {
          this.pendingDiagnosticsResolvers.delete(data.requestId);
          resolver(data.payload);
        }
        this.emitRuntimeStatus();
        break;
      }
      default:
        break;
    }
  }

  private dispatchPlanForCurrentEngine(
    graph: DspGraph,
    graphRevision: number,
    options: PreparePlanOptions = {},
  ): void {
    if (!this.workletNode || !this.ctx) return;
    const planRevision = this.nextPlanRevision();
    const requestId = this.nextRequestId();

    if (this.selectedEngine === 'legacy_jacobi_1sample') {
      this.pendingPlanRevision = planRevision;
      this.postToWorklet({
        type: 'PREPARE_PLAN',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId,
        graphRevision,
        planRevision,
        engineType: 'legacy_jacobi_1sample',
        legacyGraph: graph,
        options: {
          transitionStrategy: options.transitionStrategy ?? 'state_preserving_swap',
          resetState: Boolean(options.resetState),
          preserveState: options.preserveState !== false,
          diagnosticLevel: this.diagnosticLevel,
        },
        autoActivate: true,
      });
      this.emitRuntimeStatus();
      return;
    }

    // Causal Topological v1: compile off-audio-thread BEFORE messaging Worklet!
    const sampleRate = this.ctx.sampleRate;
    const compileReqRevision = graphRevision;
    this.runtimeState = 'COMPILING';
    this.emitRuntimeStatus();

    this.compileOffAudioThread(graph, compileReqRevision, sampleRate)
      .then((compileResult) => {
        // Drop stale compile result if user edited again or switched engine while compiling
        if (
          compileReqRevision !== this.editingGraphRevision ||
          this.selectedEngine !== 'causal_topological_v1'
        ) {
          return;
        }
        this.syncStats.causalCompilations++;
        this.lastCompileTimeMs = compileResult.compileTimeMs;

        if (!compileResult.ok || !compileResult.ir) {
          // NEVER silently fall back to legacy; preserve last valid active plan!
          this.syncStats.causalRejections++;
          this.lastRejectionDiagnostics = compileResult.diagnostics;
          this.lastRejectionReason =
            compileResult.diagnostics
              .filter((d) => d.severity === 'error')
              .map((d) => `[${d.code}] ${d.message}`)
              .join('; ') || 'Causal compilation failed.';
          this.runtimeState = 'REJECTED';
          this.emitRuntimeStatus();
          return;
        }

        this.runtimeState = 'PREPARING';
        this.pendingPlanRevision = planRevision;
        this.emitRuntimeStatus();

        this.postToWorklet({
          type: 'PREPARE_PLAN',
          schemaVersion: RUNTIME_PROTOCOL_VERSION,
          requestId,
          graphRevision: compileReqRevision,
          planRevision,
          engineType: 'causal_topological_v1',
          ir: compileResult.ir,
          options: {
            memoryProfile: 'flexible',
            interpolationMode: 'cubic',
            diagnosticLevel: this.diagnosticLevel,
            enableParamSmoothing: true,
            transitionStrategy: options.transitionStrategy ?? this.defaultTransitionStrategy,
            preserveState: options.preserveState !== false && !options.resetState,
            resetState: Boolean(options.resetState),
          },
          autoActivate: true,
        });
      })
      .catch((err) => {
        this.syncStats.causalRejections++;
        this.lastRejectionReason = err instanceof Error ? err.message : String(err);
        this.runtimeState = 'REJECTED';
        this.emitRuntimeStatus();
      });
  }

  /**
   * Explicitly switches the runtime execution engine between `legacy_jacobi_1sample`
   * and `causal_topological_v1`. Never falls back silently.
   */
  setExecutionEngine(
    engine: TemporalSemantics,
    options: { transitionStrategy?: TransitionStrategy } = {},
  ): void {
    if (engine !== 'legacy_jacobi_1sample' && engine !== 'causal_topological_v1') {
      return;
    }
    this.selectedEngine = engine;
    this.lastRejectionReason = null;
    this.lastRejectionDiagnostics = [];

    if (this.workletNode && this.ctx && this.lastValidNormalized) {
      this.dispatchPlanForCurrentEngine(this.lastValidNormalized.graph, this.editingGraphRevision, {
        transitionStrategy: options.transitionStrategy ?? 'fade_out_swap_fade_in',
        preserveState: false,
        resetState: true,
      });
    } else {
      this.emitRuntimeStatus();
    }
  }

  setConservativeCausality(enabled: boolean): void {
    this.conservativeCausality = Boolean(enabled);
    if (
      this.selectedEngine === 'causal_topological_v1' &&
      this.workletNode &&
      this.ctx &&
      this.lastValidNormalized
    ) {
      this.dispatchPlanForCurrentEngine(this.lastValidNormalized.graph, this.editingGraphRevision, {
        preserveState: true,
        resetState: false,
        transitionStrategy: this.defaultTransitionStrategy,
      });
    } else {
      this.emitRuntimeStatus();
    }
  }

  setDiagnosticLevel(level: DiagnosticLevel): void {
    this.diagnosticLevel = level;
    if (this.workletNode) {
      this.postToWorklet({
        type: 'SET_DIAGNOSTIC_LEVEL',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: this.nextRequestId(),
        graphRevision: this.editingGraphRevision,
        planRevision: this.activePlanRevision,
        engineType: this.activeEngine,
        diagnosticLevel: level,
      });
    }
    this.emitRuntimeStatus();
  }

  async requestWorkletDiagnostics(timeoutMs = 2000): Promise<WorkletDiagnosticsPayload | null> {
    if (!this.workletNode) return null;
    const requestId = this.nextRequestId();
    return new Promise<WorkletDiagnosticsPayload | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingDiagnosticsResolvers.delete(requestId);
        resolve(null);
      }, timeoutMs);
      this.pendingDiagnosticsResolvers.set(requestId, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
      this.postToWorklet({
        type: 'REQUEST_DIAGNOSTICS',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId,
        graphRevision: this.editingGraphRevision,
        planRevision: this.activePlanRevision,
        engineType: this.activeEngine,
      });
    });
  }

  requestStateResetOnNextSync() {
    this.pendingStateReset = true;
  }

  addVizListener(id: string, cb: (buffer: Float32Array) => void) {
    if (!this.vizListeners[id]) this.vizListeners[id] = [];
    this.vizListeners[id].push(cb);
  }

  removeVizListener(id: string, cb: (buffer: Float32Array) => void) {
    if (this.vizListeners[id]) {
      this.vizListeners[id] = this.vizListeners[id].filter((fn) => fn !== cb);
    }
  }

  addLatencyListener(id: string, cb: (ms: number) => void) {
    if (!this.latencyListeners[id]) this.latencyListeners[id] = [];
    this.latencyListeners[id].push(cb);
  }

  removeLatencyListener(id: string, cb: (ms: number) => void) {
    if (this.latencyListeners[id]) {
      this.latencyListeners[id] = this.latencyListeners[id].filter((fn) => fn !== cb);
    }
  }

  addFaultListener(cb: (fault: RuntimeFault) => void) {
    this.faultListeners.push(cb);
  }

  removeFaultListener(cb: (fault: RuntimeFault) => void) {
    this.faultListeners = this.faultListeners.filter((fn) => fn !== cb);
  }

  addBufferLimitListener(cb: (events: KernelBufferLimitEvent[]) => void) {
    this.bufferLimitListeners.push(cb);
  }

  removeBufferLimitListener(cb: (events: KernelBufferLimitEvent[]) => void) {
    this.bufferLimitListeners = this.bufferLimitListeners.filter((fn) => fn !== cb);
  }

  triggerLatencyPing(id: string) {
    if (this.workletNode) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      this.postToWorklet({
        type: 'TRIGGER_LATENCY_PING',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: this.nextRequestId(),
        graphRevision: this.activeGraphRevision,
        planRevision: this.activePlanRevision,
        engineType: this.activeEngine,
        nodeId: id,
      });
    }
  }

  addPeakListener(cb: (peakL: number, peakR: number) => void) {
    this.peakListeners.push(cb);
  }

  removePeakListener(cb: (peakL: number, peakR: number) => void) {
    this.peakListeners = this.peakListeners.filter((fn) => fn !== cb);
  }

  async loadAudioFileForNode(id: string, file: File): Promise<AudioBuffer> {
    if (!this.ctx || !this.workletNode) await this.init();

    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await this.ctx!.decodeAudioData(arrayBuffer);

    if (audioBuffer.sampleRate !== this.ctx!.sampleRate) {
      throw new Error(
        `Sample rate mismatch! File is ${audioBuffer.sampleRate}Hz but graph is running at ${this.ctx!.sampleRate}Hz. Please resample your audio.`,
      );
    }

    const bufferL = new Float32Array(audioBuffer.getChannelData(0));
    const bufferR =
      audioBuffer.numberOfChannels > 1 ? new Float32Array(audioBuffer.getChannelData(1)) : null;

    this.cachedAudioAssets.set(id, {
      nodeId: id,
      left: bufferL,
      right: bufferR,
      assetSampleRate: audioBuffer.sampleRate,
      playing: false,
    });

    this.postToWorklet({
      type: 'SET_AUDIO_ASSET',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: this.nextRequestId(),
      graphRevision: this.editingGraphRevision,
      planRevision: this.activePlanRevision,
      engineType: this.activeEngine,
      nodeId: id,
      left: bufferL,
      right: bufferR,
      assetSampleRate: audioBuffer.sampleRate,
      playing: false,
    });

    return audioBuffer;
  }

  async loadAudioUrlForNode(id: string, url: string): Promise<AudioBuffer> {
    if (!this.ctx || !this.workletNode) await this.init();

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to fetch audio: ${response.status} ${response.statusText}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    const audioBuffer = await this.ctx!.decodeAudioData(arrayBuffer);

    const bufferL = new Float32Array(audioBuffer.getChannelData(0));
    const bufferR =
      audioBuffer.numberOfChannels > 1 ? new Float32Array(audioBuffer.getChannelData(1)) : null;

    this.cachedAudioAssets.set(id, {
      nodeId: id,
      left: bufferL,
      right: bufferR,
      assetSampleRate: audioBuffer.sampleRate,
      playing: false,
    });

    this.postToWorklet({
      type: 'SET_AUDIO_ASSET',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: this.nextRequestId(),
      graphRevision: this.editingGraphRevision,
      planRevision: this.activePlanRevision,
      engineType: this.activeEngine,
      nodeId: id,
      left: bufferL,
      right: bufferR,
      assetSampleRate: audioBuffer.sampleRate,
      playing: false,
    });

    return audioBuffer;
  }

  removeAudioFileForNode(id: string): void {
    this.cachedAudioAssets.delete(id);
    if (!this.workletNode) return;
    this.postToWorklet({
      type: 'REMOVE_AUDIO_ASSET',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: this.nextRequestId(),
      graphRevision: this.editingGraphRevision,
      planRevision: this.activePlanRevision,
      engineType: this.activeEngine,
      nodeId: id,
    });
  }

  setAudioFilePlaying(id: string, playing: boolean, resetPtr = false) {
    const cached = this.cachedAudioAssets.get(id);
    if (cached) cached.playing = playing;
    if (!this.workletNode) return;
    if (playing && this.ctx?.state === 'suspended') {
      this.ctx.resume();
    }
    this.postToWorklet({
      type: 'PLAY_AUDIO_ASSET',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: this.nextRequestId(),
      graphRevision: this.activeGraphRevision,
      planRevision: this.activePlanRevision,
      engineType: this.activeEngine,
      nodeId: id,
      playing,
      resetPtr,
    });
  }

  playTestImpulse() {
    if (!this.ctx || !this.workletNode) return;
    if (this.ctx.state === 'suspended') this.ctx.resume();

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'square';
    osc.frequency.setValueAtTime(400, this.ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(40, this.ctx.currentTime + 0.1);

    gain.gain.setValueAtTime(1, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.1);

    osc.connect(gain);
    gain.connect(this.workletNode);

    osc.start();
    osc.stop(this.ctx.currentTime + 0.1);
  }

  private flushCoalescedParamUpdates(): void {
    this.paramFlushScheduled = false;
    if (!this.workletNode || this.pendingParamUpdates.size === 0) return;
    if (this.activeEngine !== 'causal_topological_v1' || this.activePlanRevision <= 0) {
      this.pendingParamUpdates.clear();
      return;
    }
    const updates = Array.from(this.pendingParamUpdates.values());
    this.pendingParamUpdates.clear();
    const sentAtMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.requestedGraphRevision = this.editingGraphRevision;
    this.paramSyncState = 'pending';
    this.postToWorklet({
      type: 'UPDATE_PARAMETERS',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: this.nextRequestId(),
      graphRevision: this.requestedGraphRevision,
      planRevision: this.activePlanRevision,
      engineType: 'causal_topological_v1',
      updates,
      sentAtMs,
    });
  }

  /**
   * Unified normalization & differential sync to the Dual-Engine AudioWorklet:
   * - Visual-only edits (move, select, zoom, auto-arrange) do NOT message the worklet.
   * - Parametric edits use hot-update fast path (coalesced on causal engine, never allocating).
   * - Structural edits compile off-audio-thread (causal) or prepare legacy plan and swap atomically.
   * - Invalid graphs or algebraic cycles preserve the last valid active runtime plan uninterrupted.
   */
  syncVisualGraph(
    nodes: VisualNodeLike[],
    edges: VisualEdgeLike[],
    macros: Record<string, MacroDefLike> = {},
    options: { force?: boolean; resetState?: boolean; transitionStrategy?: TransitionStrategy } = {},
  ): GraphSyncResult {
    const normalized = normalizeDspGraph(nodes, edges, macros);
    this.lastNormalized = normalized;
    this.lastDiagnostics = normalized.diagnostics;

    if (normalized.hasErrors) {
      this.syncStats.rejectedInvalid++;
      this.editingGraphRevision++;
      this.lastRejectionReason = normalized.diagnostics
        .filter((d) => d.severity === 'ERROR')
        .map((d) => `[${d.code}] ${d.message}`)
        .join('; ');
      this.runtimeState = this.activePlanRevision > 0 ? 'REJECTED' : 'ERROR';
      this.emitRuntimeStatus();
      return {
        applied: false,
        changeKind: 'structural',
        normalized,
      };
    }

    const shouldReset = Boolean(options.resetState || this.pendingStateReset);
    const prevValid = this.lastValidNormalized;
    const changeKind: GraphChangeKind =
      options.force || shouldReset
        ? 'structural'
        : classifyGraphChange(prevValid, normalized);

    this.lastValidNormalized = normalized;

    if (changeKind === 'visual') {
      this.syncStats.visualSkipped++;
      return { applied: false, changeKind, normalized };
    }

    this.editingGraphRevision++;

    if (!this.workletNode || !this.ctx) {
      return { applied: false, changeKind, normalized };
    }

    if (changeKind === 'parametric' && this.activeEngine === this.selectedEngine) {
      this.syncStats.parametricUpdates++;
      if (this.selectedEngine === 'legacy_jacobi_1sample') {
        const sentAtMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this.requestedGraphRevision = this.editingGraphRevision;
        this.paramSyncState = 'pending';
        this.postToWorklet({
          type: 'UPDATE_PARAMETERS',
          schemaVersion: RUNTIME_PROTOCOL_VERSION,
          requestId: this.nextRequestId(),
          graphRevision: this.requestedGraphRevision,
          planRevision: this.activePlanRevision,
          engineType: 'legacy_jacobi_1sample',
          updates: [],
          legacyGraph: normalized.graph,
          sentAtMs,
        });
        return { applied: true, changeKind, normalized };
      }

      // Causal hot-parameter update path with main-thread coalescing (never optimistically advances activeGraphRevision!)
      if (this.activePlanRevision > 0 && this.runtimeState === 'ACTIVE') {
        const diffs = extractParamDiff(prevValid?.graph ?? null, normalized.graph);
        if (diffs.length > 0) {
          for (const d of diffs) {
            this.pendingParamUpdates.set(`${d.nodeId}::${d.paramName}`, d);
          }
          this.requestedGraphRevision = this.editingGraphRevision;
          this.paramSyncState = 'pending';
          if (!this.paramFlushScheduled) {
            this.paramFlushScheduled = true;
            queueMicrotask(() => this.flushCoalescedParamUpdates());
          }
          return { applied: true, changeKind, normalized };
        }
      }
    }

    this.syncStats.structuralUpdates++;
    this.pendingStateReset = false;
    this.dispatchPlanForCurrentEngine(normalized.graph, this.editingGraphRevision, {
      resetState: shouldReset,
      preserveState: !shouldReset,
      transitionStrategy:
        options.transitionStrategy ??
        (shouldReset ? 'fade_out_swap_fade_in' : this.defaultTransitionStrategy),
    });
    return { applied: true, changeKind, normalized };
  }

  updateGraph(
    nodes: VisualNodeLike[],
    edges: VisualEdgeLike[],
    macros: Record<string, MacroDefLike> = {},
    options: { force?: boolean; resetState?: boolean } = {},
  ): GraphSyncResult {
    return this.syncVisualGraph(nodes, edges, macros, options);
  }

  reset(): void {
    if (!this.workletNode) return;
    this.postToWorklet({
      type: 'RESET',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: this.nextRequestId(),
      graphRevision: this.activeGraphRevision,
      planRevision: this.activePlanRevision,
      engineType: this.activeEngine,
    });
  }

  panic() {
    this.stopAudibleAB();
    if (this.workletNode) {
      this.postToWorklet({
        type: 'PANIC',
        schemaVersion: RUNTIME_PROTOCOL_VERSION,
        requestId: this.nextRequestId(),
        graphRevision: this.activeGraphRevision,
        planRevision: this.activePlanRevision,
        engineType: this.activeEngine,
      });
    }
  }

  async resumeContext() {
    if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
  }

  async suspendContext() {
    if (this.ctx && this.ctx.state === 'running') {
      await this.ctx.suspend();
    }
  }

  // ---------------------------------------------------------------------------
  // M2.3.14 — Synchronized Offline Audible A/B Playback (Legacy vs Causal)
  // ---------------------------------------------------------------------------
  addAudibleABListener(cb: (state: AudibleABState) => void): () => void {
    this.abListeners.push(cb);
    return () => {
      this.abListeners = this.abListeners.filter((fn) => fn !== cb);
    };
  }

  private emitABState(): void {
    const snap = { ...this.abState };
    this.abListeners.forEach((cb) => cb(snap));
  }

  getAudibleABState(): AudibleABState {
    return { ...this.abState };
  }

  async startAudibleAB(params: {
    aL: Float32Array;
    aR: Float32Array;
    bL: Float32Array;
    bR: Float32Array;
    sampleRate: number;
    labelA?: string;
    labelB?: string;
    initialSlot?: 'A' | 'B';
    levelMatched?: boolean;
  }): Promise<void> {
    this.stopAudibleAB();
    if (!this.ctx) {
      await this.init();
    }
    const ctx = this.ctx!;
    if (ctx.state === 'suspended') await ctx.resume();

    const len = Math.max(1, Math.min(params.aL.length, params.bL.length));
    const sr = params.sampleRate || ctx.sampleRate;
    const bufA = ctx.createBuffer(2, len, sr);
    bufA.copyToChannel(new Float32Array(params.aL.subarray(0, len)), 0);
    bufA.copyToChannel(new Float32Array(params.aR.subarray(0, len)), 1);

    const bufB = ctx.createBuffer(2, len, sr);
    bufB.copyToChannel(new Float32Array(params.bL.subarray(0, len)), 0);
    bufB.copyToChannel(new Float32Array(params.bR.subarray(0, len)), 1);

    const rmsA = computeStereoRms(params.aL, params.aR);
    const rmsB = computeStereoRms(params.bL, params.bR);
    let gainRatioB = 1.0;
    let gainDbB = 0;
    if (rmsA > 1e-8 && rmsB > 1e-8) {
      gainRatioB = Math.max(0.1, Math.min(10.0, rmsA / rmsB));
      gainDbB = 20 * Math.log10(gainRatioB);
    }

    const srcA = ctx.createBufferSource();
    const srcB = ctx.createBufferSource();
    srcA.buffer = bufA;
    srcB.buffer = bufB;

    const gA = ctx.createGain();
    const gB = ctx.createGain();
    const slot = params.initialSlot ?? 'A';
    const matched = Boolean(params.levelMatched);
    const bActiveGain = matched ? gainRatioB : 1.0;

    gA.gain.setValueAtTime(slot === 'A' ? 1.0 : 0.0, ctx.currentTime);
    gB.gain.setValueAtTime(slot === 'B' ? bActiveGain : 0.0, ctx.currentTime);

    srcA.connect(gA).connect(ctx.destination);
    srcB.connect(gB).connect(ctx.destination);

    srcA.onended = () => {
      if (this.abSourceA === srcA) {
        this.abState = { ...this.abState, isPlaying: false };
        this.emitABState();
      }
    };

    this.abSourceA = srcA;
    this.abSourceB = srcB;
    this.abGainA = gA;
    this.abGainB = gB;
    this.abState = {
      isPlaying: true,
      activeSlot: slot,
      levelMatched: matched,
      levelMatchGainDbB: Number(gainDbB.toFixed(2)),
      labelA: params.labelA ?? 'Legacy Jacobi',
      labelB: params.labelB ?? 'Causal Topological',
      durationSec: len / sr,
    };

    const startTime = ctx.currentTime + 0.02;
    srcA.start(startTime);
    srcB.start(startTime);
    this.emitABState();
  }

  switchAudibleABSlot(slot: 'A' | 'B'): void {
    this.abState = { ...this.abState, activeSlot: slot };
    if (this.ctx && this.abGainA && this.abGainB) {
      const now = this.ctx.currentTime;
      const bRatio = this.abState.levelMatched
        ? Math.pow(10, this.abState.levelMatchGainDbB / 20)
        : 1.0;
      this.abGainA.gain.cancelScheduledValues(now);
      this.abGainB.gain.cancelScheduledValues(now);
      this.abGainA.gain.setTargetAtTime(slot === 'A' ? 1.0 : 0.0, now, 0.005);
      this.abGainB.gain.setTargetAtTime(slot === 'B' ? bRatio : 0.0, now, 0.005);
    }
    this.emitABState();
  }

  setAudibleABLevelMatched(levelMatched: boolean): void {
    this.abState = { ...this.abState, levelMatched };
    if (this.abState.isPlaying) {
      this.switchAudibleABSlot(this.abState.activeSlot);
    } else {
      this.emitABState();
    }
  }

  stopAudibleAB(): void {
    try {
      this.abSourceA?.stop();
    } catch {
      // ignore already stopped
    }
    try {
      this.abSourceB?.stop();
    } catch {
      // ignore already stopped
    }
    this.abSourceA?.disconnect();
    this.abSourceB?.disconnect();
    this.abGainA?.disconnect();
    this.abGainB?.disconnect();
    this.abSourceA = null;
    this.abSourceB = null;
    this.abGainA = null;
    this.abGainB = null;
    if (this.abState.isPlaying) {
      this.abState = { ...this.abState, isPlaying: false };
      this.emitABState();
    }
  }

  startRecording() {
    if (!this.ctx || !this.workletNode) return;
    if (this.isRecording) return;

    if (!this.mediaDest) {
      this.mediaDest = this.ctx.createMediaStreamDestination();
      this.workletNode.connect(this.mediaDest);
    }

    this.recordedChunks = [];
    this.mediaRecorder = new MediaRecorder(this.mediaDest.stream, { mimeType: 'audio/webm' });

    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.recordedChunks.push(e.data);
    };

    this.mediaRecorder.onstop = async () => {
      const blob = new Blob(this.recordedChunks, { type: 'audio/webm' });
      const arrayBuffer = await blob.arrayBuffer();
      let audioBuffer: AudioBuffer;
      try {
        audioBuffer = await this.ctx!.decodeAudioData(arrayBuffer);
      } catch (e) {
        console.error('Failed to decode recorded audio', e);
        return;
      }

      const wavData = this.audioBufferToWav(audioBuffer);
      const wavBlob = new Blob([new DataView(wavData)], { type: 'audio/wav' });
      const url = URL.createObjectURL(wavBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'candles_export.wav';
      a.click();
      URL.revokeObjectURL(url);
    };

    this.mediaRecorder.start();
    this.isRecording = true;
  }

  stopRecording() {
    if (!this.isRecording || !this.mediaRecorder) return;
    this.mediaRecorder.stop();
    this.isRecording = false;
  }

  /**
   * Deterministic offline impulse response rendering delegated to src/dsp/analysis
   * (supports both `legacy_jacobi_1sample` and `causal_topological_v1`).
   */
  async analyzeIR(
    nodes: VisualNodeLike[],
    edges: VisualEdgeLike[],
    durationSec: number = 3.0,
    macros: Record<string, MacroDefLike> = {},
    options: IrAnalysisOptions = {},
  ): Promise<IrAnalysisResult> {
    const sampleRate = options.sampleRate ?? (this.ctx ? this.ctx.sampleRate : 48000);
    const blockSize = options.blockSize ?? 128;

    const full = runAcousticAnalysis(
      { nodes, edges, macros },
      {
        sampleRate,
        durationSec,
        blockSize,
        channelMode: 'dual-mono',
        limiterMode: options.disableLimiter ? 'off' : 'preset',
        memoryProfile: 'flexible',
        temporalSemantics: options.temporalSemantics ?? this.selectedEngine,
        excitation: { kind: 'unitImpulse', amplitude: 1.0 },
        computeOctaveBands: false,
        computeEchoDensity: false,
        computeSpectral: false,
      },
    );

    const { channelL, channelR, totalSamples } = full.render;
    let audioBuffer: AudioBuffer | null = null;
    if (this.ctx) {
      audioBuffer = this.ctx.createBuffer(2, totalSamples, sampleRate);
      audioBuffer.copyToChannel(channelL, 0);
      audioBuffer.copyToChannel(channelR, 1);
    } else if (typeof OfflineAudioContext !== 'undefined') {
      const tmpCtx = new OfflineAudioContext(2, totalSamples, sampleRate);
      audioBuffer = tmpCtx.createBuffer(2, totalSamples, sampleRate);
      audioBuffer.copyToChannel(channelL, 0);
      audioBuffer.copyToChannel(channelR, 1);
    }

    const rt60L =
      full.decayL.t20.valid && full.decayL.t20.valueSec !== null
        ? full.decayL.t20.valueSec
        : full.decayL.edt.valid && full.decayL.edt.valueSec !== null
          ? full.decayL.edt.valueSec
          : 0;
    const rt60R =
      full.decayR.t20.valid && full.decayR.t20.valueSec !== null
        ? full.decayR.t20.valueSec
        : full.decayR.edt.valid && full.decayR.edt.valueSec !== null
          ? full.decayR.edt.valueSec
          : 0;

    return {
      buffer: audioBuffer,
      channelL,
      channelR,
      sampleRate,
      rt60: rt60L,
      rt60L,
      rt60R,
      edc: full.decayL.edcCurveDb,
      edcR: full.decayR.edcCurveDb,
      peakL: full.render.peakL,
      peakR: full.render.peakR,
      diagnostics: full.render.diagnostics,
      telemetry: full.render.telemetry,
      faultCount: full.render.faultCount,
    };
  }

  audioBufferToWav(buffer: AudioBuffer) {
    const numChannels = buffer.numberOfChannels;
    const sampleRate = buffer.sampleRate;
    const format = 1; // PCM
    const bitDepth = 16;

    const result = new ArrayBuffer(44 + buffer.length * numChannels * 2);
    const view = new DataView(result);

    const writeString = (dv: DataView, offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        dv.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeString(view, 0, 'RIFF');
    view.setUint32(4, 36 + buffer.length * numChannels * 2, true);
    writeString(view, 8, 'WAVE');
    writeString(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, format, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * 2, true);
    view.setUint16(32, numChannels * 2, true);
    view.setUint16(34, bitDepth, true);
    writeString(view, 36, 'data');
    view.setUint32(40, buffer.length * numChannels * 2, true);

    let offset = 44;
    for (let i = 0; i < buffer.length; i++) {
      for (let channel = 0; channel < numChannels; channel++) {
        let sample = buffer.getChannelData(channel)[i];
        sample = Math.max(-1, Math.min(1, sample));
        sample = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        view.setInt16(offset, sample, true);
        offset += 2;
      }
    }
    return result;
  }
}

export const audioEngine = new AudioEngine();

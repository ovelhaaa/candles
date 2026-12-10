/**
 * Non-Blocking Acoustic Analysis Client (Web Worker Controller + Cooperative Chunked Fallback) — Candles M1.3.1 (M1.3.1-L)
 *
 * Guarantees:
 *   - Validates AnalysisConfig via centralized validator BEFORE spawning worker or allocating buffers
 *   - Concurrency limit = 1 (new request supersedes & cancels any previous job cleanly)
 *   - Monotonic jobId stale-result rejection (out-of-order results are never applied)
 *   - Hard cancellation via Worker.terminate() with clean buffer release and automatic respawn on next run
 *   - Explicit cooperative chunked async fallback when Web Workers are unavailable:
 *       * Enforces a conservative duration cap (15s) to prevent main-thread exhaustion
 *       * Processes DSP blocks in small slices yielding to the event loop so AbortSignal cancels mid-run
 *       * Appends an explicit caveat warning noting cooperative main-thread fallback execution
 */

import { DspDiagnostic, DspGraph } from '../../contract/types';
import { normalizeDspGraph } from '../../graph/normalizeGraph';
import { createDspKernelModule, KernelNodeTelemetry } from '../../runtime/reverbKernel.js';
import { generateStereoExcitation } from '../excitations/excitations';
import { computeAcousticMetricsFromRender, runAcousticAnalysisOnNormalizedGraph } from '../index';
import {
  AnalysisConfig,
  AnalysisResult,
  OfflineRenderResult,
  VisualGraphInput,
} from '../types';
import { assertValidAnalysisConfig } from '../validation/configValidator';
import { applyLimiterModeToGraph, RenderProgress } from './offlineRenderer';

const { ReverbDspKernel } = createDspKernelModule();

export const COOPERATIVE_FALLBACK_MAX_DURATION_SEC = 15;
const FALLBACK_BLOCKS_PER_SLICE = 16;

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export interface AcousticAnalysisClientOptions {
  /** Force cooperative chunked async fallback (useful for tests or Worker-less environments) */
  forceNoWorker?: boolean;
}

export class AcousticAnalysisClient {
  private worker: Worker | null = null;
  private activeJobId = 0;
  private activeReject: ((err: Error) => void) | null = null;
  private activeAbort: AbortController | null = null;
  private readonly forceNoWorker: boolean;

  constructor(options: AcousticAnalysisClientOptions = {}) {
    this.forceNoWorker = Boolean(options.forceNoWorker);
  }

  private spawnWorker(): Worker | null {
    if (this.forceNoWorker || typeof Worker === 'undefined') return null;
    try {
      return new Worker(new URL('./analysisWorker.ts', import.meta.url), { type: 'module' });
    } catch {
      return null;
    }
  }

  cancel(): void {
    this.activeJobId++;
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
      this.worker = null;
    }
    if (this.activeReject) {
      const rej = this.activeReject;
      this.activeReject = null;
      rej(new DOMException('Acoustic analysis cancelled', 'AbortError'));
    }
  }

  private async runCooperativeFallback(
    graph: DspGraph,
    diagnostics: DspDiagnostic[],
    config: AnalysisConfig,
    jobId: number,
    abort: AbortController,
    presetName?: string,
    onProgress?: (p: RenderProgress) => void,
  ): Promise<AnalysisResult> {
    const requestedDuration = config.adaptiveCapture?.enabled
      ? config.adaptiveCapture.maxDurationSec
      : config.durationSec;

    if (requestedDuration > COOPERATIVE_FALLBACK_MAX_DURATION_SEC) {
      throw new Error(
        `Web Worker is unavailable and requested capture duration (${requestedDuration}s) exceeds the safe main-thread cooperative fallback limit (${COOPERATIVE_FALLBACK_MAX_DURATION_SEC}s). Reduce duration or enable Web Workers.`,
      );
    }

    const fallbackWarning =
      'Executed via cooperative chunked main-thread fallback because Web Workers were unavailable.';

    const checkAbort = () => {
      if (abort.signal.aborted || jobId !== this.activeJobId) {
        throw new DOMException('Acoustic analysis cancelled', 'AbortError');
      }
    };

    // For causal_topological_v1 or complex modes (stereo-matrix / adaptiveCapture) within the 15s cap,
    // delegate directly to runAcousticAnalysisOnNormalizedGraph so causal execution semantics are honored.
    if (
      config.temporalSemantics === 'causal_topological_v1' ||
      config.channelMode === 'stereo-matrix' ||
      config.adaptiveCapture?.enabled
    ) {
      await yieldToEventLoop();
      checkAbort();
      const res = runAcousticAnalysisOnNormalizedGraph(graph, diagnostics, config, {
        presetName,
        onProgress,
        signal: abort.signal,
      });
      checkAbort();
      return {
        ...res,
        warnings: Array.from(new Set([...res.warnings, fallbackWarning])),
      };
    }

    // Standard single-pass cooperative chunked render yielding every FALLBACK_BLOCKS_PER_SLICE blocks
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const effectiveGraph = applyLimiterModeToGraph(graph, config.limiterMode);
    const sr = config.sampleRate;
    const blockSize = config.blockSize ?? 256;
    const totalSamples = Math.max(256, Math.round(config.durationSec * sr));

    await yieldToEventLoop();
    checkAbort();

    const exc = generateStereoExcitation(config.excitation, config.channelMode, sr, totalSamples);
    const kernel = new ReverbDspKernel({
      sampleRate: sr,
      memoryProfile: config.memoryProfile,
      telemetryMode: 'offline',
      enableParamSmoothing: false,
    });
    kernel.setGraph(effectiveGraph, sr, { resetState: true });

    const outL = new Float32Array(totalSamples);
    const outR = new Float32Array(totalSamples);

    let blocksInSlice = 0;
    for (let offset = 0; offset < totalSamples; offset += blockSize) {
      checkAbort();
      const count = Math.min(blockSize, totalSamples - offset);
      kernel.processBlock(
        exc.inL.subarray(offset, offset + count),
        exc.inR.subarray(offset, offset + count),
        outL.subarray(offset, offset + count),
        outR.subarray(offset, offset + count),
        count,
      );
      blocksInSlice++;
      if (blocksInSlice >= FALLBACK_BLOCKS_PER_SLICE) {
        blocksInSlice = 0;
        onProgress?.({
          phase: 'rendering',
          progress: Math.min(0.84, (offset / totalSamples) * 0.85),
          message: 'Rendering (cooperative fallback)...',
        });
        await yieldToEventLoop();
        checkAbort();
      }
    }

    let peakL = 0;
    let peakR = 0;
    let nonFiniteDetected = false;
    for (let i = 0; i < totalSamples; i++) {
      const vL = outL[i];
      const vR = outR[i];
      if (!Number.isFinite(vL) || !Number.isFinite(vR)) {
        nonFiniteDetected = true;
        continue;
      }
      const aL = Math.abs(vL);
      const aR = Math.abs(vR);
      if (aL > peakL) peakL = aL;
      if (aR > peakR) peakR = aR;
    }

    const telemetry: Record<string, KernelNodeTelemetry> = kernel.getTelemetrySnapshot();
    const recoveryCount = Object.values(telemetry).reduce((s, t) => s + (t.recoveryCount || 0), 0);
    const bufferLimitEvents = kernel.getBufferLimitDiagnostics();
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const render: OfflineRenderResult = {
      channelL: outL,
      channelR: outR,
      sampleRate: sr,
      durationSec: totalSamples / sr,
      totalSamples,
      primaryResponseMethod: 'single_pass',
      renderPassCount: 1,
      passSummaries: [
        {
          passName: 'single',
          peakL,
          peakR,
          faultCount: kernel.totalFaultCount,
          nonFiniteDetected,
          recoveryCount,
          bufferLimitHitCount: bufferLimitEvents.reduce((s, e) => s + e.hitCount, 0),
        },
      ],
      adaptiveStoppedEarly: false,
      peakL,
      peakR,
      faultCount: kernel.totalFaultCount,
      nonFiniteDetected,
      recoveryCount,
      runtimeFaults: [...kernel.faults],
      bufferLimitEvents,
      telemetry,
      diagnostics,
      graph: effectiveGraph,
      renderTimeMs: t1 - t0,
      executionMetadata: {
        seed: config.excitation.seed ?? 1337,
        limiterMode: config.limiterMode,
        memoryProfile: config.memoryProfile,
        blockSize,
        initialState: 'zeroed_deterministic',
        temporalSemantics: 'legacy_jacobi_1sample',
      },
    };

    await yieldToEventLoop();
    checkAbort();

    return computeAcousticMetricsFromRender(render, config, {
      presetName,
      onProgress,
      signal: abort.signal,
      tStart: t0,
      extraWarnings: [fallbackWarning],
    });
  }

  async run(
    input: VisualGraphInput,
    config: AnalysisConfig,
    onProgress?: (p: RenderProgress) => void,
  ): Promise<AnalysisResult> {
    // M1.3.1-G & L: Validate configuration strictly BEFORE cancelling/spawning/allocating
    const validConfig = assertValidAnalysisConfig(config);

    // Enforce concurrency limit = 1: cancel any previous in-flight run cleanly
    if (this.activeReject || this.activeAbort) {
      this.cancel();
    }

    const normalized = normalizeDspGraph(input.nodes, input.edges, input.macros ?? {});
    if (normalized.hasErrors) {
      const errMsgs = normalized.diagnostics
        .filter((d) => d.severity === 'ERROR')
        .map((d) => d.message)
        .join('; ');
      throw new Error(`Cannot analyze invalid DSP graph: ${errMsgs}`);
    }

    const jobId = ++this.activeJobId;
    const worker = this.worker ?? this.spawnWorker();
    this.worker = worker;

    if (worker) {
      return new Promise<AnalysisResult>((resolve, reject) => {
        this.activeReject = reject;

        worker.onmessage = (ev: MessageEvent) => {
          const data = ev.data;
          if (!data || data.jobId !== jobId || jobId !== this.activeJobId) {
            return; // Stale result strictly ignored
          }
          if (data.type === 'PROGRESS') {
            onProgress?.(data.progress);
          } else if (data.type === 'RESULT') {
            this.activeReject = null;
            resolve(data.result as AnalysisResult);
          } else if (data.type === 'ERROR') {
            this.activeReject = null;
            reject(new Error(data.message || 'Acoustic analysis worker error'));
          }
        };

        worker.onerror = (ev) => {
          if (jobId !== this.activeJobId) return;
          this.activeReject = null;
          this.worker?.terminate();
          this.worker = null;
          reject(new Error(ev.message || 'Acoustic analysis worker crashed'));
        };

        worker.postMessage({
          type: 'RUN_ANALYSIS',
          jobId,
          graph: normalized.graph,
          diagnostics: normalized.diagnostics,
          config: validConfig,
          presetName: input.presetName,
        });
      });
    }

    // Cooperative chunked async fallback when Worker is unavailable
    const abort = new AbortController();
    this.activeAbort = abort;
    try {
      return await this.runCooperativeFallback(
        normalized.graph,
        normalized.diagnostics,
        validConfig,
        jobId,
        abort,
        input.presetName,
        onProgress,
      );
    } finally {
      if (this.activeAbort === abort) this.activeAbort = null;
    }
  }
}

export const acousticAnalysisClient = new AcousticAnalysisClient();

/**
 * Non-Blocking Acoustic Analysis Client (Web Worker Controller) — Candles M1.3
 *
 * Manages:
 *   - Concurrency limit = 1 (new request supersedes & cancels any previous job)
 *   - Monotonic jobId stale-result rejection (out-of-order results are never applied)
 *   - Hard cancellation via Worker.terminate() (immediately releases temporary buffers & CPU)
 *   - Graceful fallback to cooperative async main-thread execution if Web Workers are unavailable
 */

import { normalizeDspGraph } from '../../graph/normalizeGraph';
import { runAcousticAnalysisOnNormalizedGraph } from '../index';
import { AnalysisConfig, AnalysisResult, VisualGraphInput } from '../types';
import { RenderProgress } from './offlineRenderer';

export class AcousticAnalysisClient {
  private worker: Worker | null = null;
  private activeJobId = 0;
  private activeReject: ((err: Error) => void) | null = null;
  private activeAbort: AbortController | null = null;

  private spawnWorker(): Worker | null {
    if (typeof Worker === 'undefined') return null;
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
      this.worker.terminate();
      this.worker = null;
    }
    if (this.activeReject) {
      const rej = this.activeReject;
      this.activeReject = null;
      rej(new DOMException('Acoustic analysis cancelled', 'AbortError'));
    }
  }

  async run(
    input: VisualGraphInput,
    config: AnalysisConfig,
    onProgress?: (p: RenderProgress) => void,
  ): Promise<AnalysisResult> {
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
          config,
          presetName: input.presetName,
        });
      });
    }

    // Fallback when Worker is unavailable: yield a microtask/frame then run with AbortController
    const abort = new AbortController();
    this.activeAbort = abort;
    await new Promise((r) => setTimeout(r, 0));
    if (abort.signal.aborted || jobId !== this.activeJobId) {
      throw new DOMException('Acoustic analysis cancelled', 'AbortError');
    }
    try {
      return runAcousticAnalysisOnNormalizedGraph(normalized.graph, normalized.diagnostics, config, {
        presetName: input.presetName,
        onProgress,
        signal: abort.signal,
      });
    } finally {
      if (this.activeAbort === abort) this.activeAbort = null;
    }
  }
}

export const acousticAnalysisClient = new AcousticAnalysisClient();

/**
 * Lab Experiment Worker Client — Candles M3.2 (M3.2.0-C & M3.2.37)
 *
 * Manages a dedicated Web Worker with:
 *   - Strictly monotonic Request IDs and stale-result rejection
 *   - Live progress callbacks
 *   - Hard cancellation via worker `terminate()` + clean recreate so long-running sweeps
 *     stop immediately without blocking UI or AudioWorklet playback
 *   - Graceful fallback for headless Node.js test environments where `Worker` is undefined
 */

import {
  EqualMemoryComparisonReport,
  ParameterSweepConfig,
  ParameterSweepResult,
  runBoundedParameterSweep,
  runEqualMemoryComparison,
} from '../dsp/diffusion/diffusionDesigner';
import {
  FdnDesignerSpec,
  FdnEqualMemoryComparisonReport,
  FdnParameterSweepConfig,
  FdnParameterSweepResult,
  runFdnEqualMemoryComparison,
  runFdnParameterSweep,
} from '../dsp/fdn/designer/fdnDesigner';
import {
  AbsorptionCalibrationResult,
  calibrateFdnAbsorption,
  CalibrationMode,
} from '../dsp/absorption';
import {
  captureLtvEnsembleImpulseResponses,
  runSustainedTonePitchBattery,
} from '../dsp/modulation/ltvLab';
import type { FractionalDelayInterpolator } from '../dsp/primitives/fractionalDelay';
import type { ModulationModeName } from '../dsp/modulation/types';
import type {
  LabWorkerRequest,
  LabWorkerResponse,
  ModulationAnalyzeResult,
  ModulationSweepResult,
} from './labExperimentWorker';

export type { ModulationAnalyzeResult, ModulationSweepEntry, ModulationSweepResult } from './labExperimentWorker';

export interface WorkerProgressInfo {
  completed: number;
  total: number;
  label?: string;
}

export interface LabWorkerExecutionMeta {
  executedInWorker: boolean;
  requestId: number;
  cancelled: boolean;
}

export class LabExperimentWorkerClient {
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private activeRequestId: number | null = null;
  private activeReject: ((err: Error) => void) | null = null;

  private ensureWorker(): Worker | null {
    if (typeof Worker === 'undefined') return null;
    if (this.worker) return this.worker;
    try {
      this.worker = new Worker(new URL('./labExperimentWorker.ts', import.meta.url), {
        type: 'module',
      });
      return this.worker;
    } catch {
      return null;
    }
  }

  public cancelActive(): void {
    const reqId = this.activeRequestId;
    if (reqId === null) return;
    this.activeRequestId = null;

    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'CANCEL', requestId: reqId } satisfies LabWorkerRequest);
        // Hard terminate & recreate guarantees immediate stop even mid-candidate!
        this.worker.terminate();
      } catch {
        // ignore termination errors
      }
      this.worker = null;
    }
    const reject = this.activeReject;
    this.activeReject = null;
    if (reject) {
      reject(new Error('WORKER_REQUEST_CANCELLED'));
    }
  }

  public dispose(): void {
    this.cancelActive();
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
  }

  public async runDiffusionEqualMemory(
    budgetsKiB: number[],
    sampleRate: number,
    onProgress?: (p: WorkerProgressInfo) => void,
  ): Promise<{ report: EqualMemoryComparisonReport; meta: LabWorkerExecutionMeta }> {
    // Supersede any stale running request
    if (this.activeRequestId !== null) {
      this.cancelActive();
    }
    const requestId = this.nextRequestId++;
    this.activeRequestId = requestId;

    const worker = this.ensureWorker();
    if (!worker) {
      onProgress?.({ completed: 0, total: budgetsKiB.length, label: 'Running in headless fallback' });
      const report = runEqualMemoryComparison(budgetsKiB, sampleRate);
      onProgress?.({ completed: budgetsKiB.length, total: budgetsKiB.length, label: 'Done' });
      if (this.activeRequestId === requestId) this.activeRequestId = null;
      return {
        report,
        meta: { executedInWorker: false, requestId, cancelled: false },
      };
    }

    return new Promise((resolve, reject) => {
      this.activeReject = reject;
      worker.onmessage = (ev: MessageEvent<LabWorkerResponse>) => {
        const msg = ev.data;
        // Strict stale-result rejection!
        if (!msg || msg.requestId !== requestId || this.activeRequestId !== requestId) return;

        if (msg.type === 'PROGRESS') {
          onProgress?.({ completed: msg.completed, total: msg.total, label: msg.label });
        } else if (msg.type === 'DIFFUSION_EQUAL_MEMORY_RESULT') {
          this.activeRequestId = null;
          this.activeReject = null;
          resolve({
            report: msg.report,
            meta: { executedInWorker: true, requestId, cancelled: false },
          });
        } else if (msg.type === 'ERROR') {
          this.activeRequestId = null;
          this.activeReject = null;
          reject(new Error(msg.error));
        }
      };

      worker.onerror = (err) => {
        if (this.activeRequestId !== requestId) return;
        this.activeRequestId = null;
        this.activeReject = null;
        reject(new Error(err.message || 'Lab worker error'));
      };

      worker.postMessage({
        type: 'DIFFUSION_EQUAL_MEMORY',
        requestId,
        budgetsKiB,
        sampleRate,
      } satisfies LabWorkerRequest);
    });
  }

  public async runDiffusionSweep(
    config: ParameterSweepConfig,
    onProgress?: (p: WorkerProgressInfo) => void,
  ): Promise<{ result: ParameterSweepResult; meta: LabWorkerExecutionMeta }> {
    if (this.activeRequestId !== null) {
      this.cancelActive();
    }
    const requestId = this.nextRequestId++;
    this.activeRequestId = requestId;

    const worker = this.ensureWorker();
    if (!worker) {
      const result = await runBoundedParameterSweep(config, (completed, total) =>
        onProgress?.({ completed, total }),
      );
      if (this.activeRequestId === requestId) this.activeRequestId = null;
      return {
        result,
        meta: { executedInWorker: false, requestId, cancelled: result.cancelled },
      };
    }

    return new Promise((resolve, reject) => {
      this.activeReject = reject;
      worker.onmessage = (ev: MessageEvent<LabWorkerResponse>) => {
        const msg = ev.data;
        if (!msg || msg.requestId !== requestId || this.activeRequestId !== requestId) return;

        if (msg.type === 'PROGRESS') {
          onProgress?.({ completed: msg.completed, total: msg.total, label: msg.label });
        } else if (msg.type === 'DIFFUSION_SWEEP_RESULT') {
          this.activeRequestId = null;
          this.activeReject = null;
          resolve({
            result: msg.result,
            meta: { executedInWorker: true, requestId, cancelled: msg.result.cancelled },
          });
        } else if (msg.type === 'ERROR') {
          this.activeRequestId = null;
          this.activeReject = null;
          reject(new Error(msg.error));
        }
      };

      worker.onerror = (err) => {
        if (this.activeRequestId !== requestId) return;
        this.activeRequestId = null;
        this.activeReject = null;
        reject(new Error(err.message || 'Lab worker error'));
      };

      worker.postMessage({
        type: 'DIFFUSION_SWEEP',
        requestId,
        config,
      } satisfies LabWorkerRequest);
    });
  }

  public async runFdnEqualMemory(
    budgetsKiB: number[],
    sampleRate: number,
    onProgress?: (p: WorkerProgressInfo) => void,
  ): Promise<{ report: FdnEqualMemoryComparisonReport; meta: LabWorkerExecutionMeta }> {
    if (this.activeRequestId !== null) {
      this.cancelActive();
    }
    const requestId = this.nextRequestId++;
    this.activeRequestId = requestId;

    const worker = this.ensureWorker();
    if (!worker) {
      onProgress?.({ completed: 0, total: budgetsKiB.length, label: 'Running FDN Equal-Memory in headless fallback' });
      const report = runFdnEqualMemoryComparison(budgetsKiB, sampleRate, { irDurationSec: 0.9 });
      onProgress?.({ completed: budgetsKiB.length, total: budgetsKiB.length, label: 'Done' });
      if (this.activeRequestId === requestId) this.activeRequestId = null;
      return {
        report,
        meta: { executedInWorker: false, requestId, cancelled: false },
      };
    }

    return new Promise((resolve, reject) => {
      this.activeReject = reject;
      worker.onmessage = (ev: MessageEvent<LabWorkerResponse>) => {
        const msg = ev.data;
        if (!msg || msg.requestId !== requestId || this.activeRequestId !== requestId) return;

        if (msg.type === 'PROGRESS') {
          onProgress?.({ completed: msg.completed, total: msg.total, label: msg.label });
        } else if (msg.type === 'FDN_EQUAL_MEMORY_RESULT') {
          this.activeRequestId = null;
          this.activeReject = null;
          resolve({
            report: msg.report,
            meta: { executedInWorker: true, requestId, cancelled: false },
          });
        } else if (msg.type === 'ERROR') {
          this.activeRequestId = null;
          this.activeReject = null;
          reject(new Error(msg.error));
        }
      };

      worker.onerror = (err) => {
        if (this.activeRequestId !== requestId) return;
        this.activeRequestId = null;
        this.activeReject = null;
        reject(new Error(err.message || 'Lab worker error'));
      };

      worker.postMessage({
        type: 'FDN_EQUAL_MEMORY',
        requestId,
        budgetsKiB,
        sampleRate,
      } satisfies LabWorkerRequest);
    });
  }

  public async runFdnSweep(
    config: FdnParameterSweepConfig,
    onProgress?: (p: WorkerProgressInfo) => void,
  ): Promise<{ result: FdnParameterSweepResult; meta: LabWorkerExecutionMeta }> {
    if (this.activeRequestId !== null) {
      this.cancelActive();
    }
    const requestId = this.nextRequestId++;
    this.activeRequestId = requestId;

    const worker = this.ensureWorker();
    if (!worker) {
      const result = runFdnParameterSweep(config, (completed, total, label) =>
        onProgress?.({ completed, total, label }),
      );
      if (this.activeRequestId === requestId) this.activeRequestId = null;
      return {
        result,
        meta: { executedInWorker: false, requestId, cancelled: result.cancelled },
      };
    }

    return new Promise((resolve, reject) => {
      this.activeReject = reject;
      worker.onmessage = (ev: MessageEvent<LabWorkerResponse>) => {
        const msg = ev.data;
        if (!msg || msg.requestId !== requestId || this.activeRequestId !== requestId) return;

        if (msg.type === 'PROGRESS') {
          onProgress?.({ completed: msg.completed, total: msg.total, label: msg.label });
        } else if (msg.type === 'FDN_SWEEP_RESULT') {
          this.activeRequestId = null;
          this.activeReject = null;
          resolve({
            result: msg.result,
            meta: { executedInWorker: true, requestId, cancelled: msg.result.cancelled },
          });
        } else if (msg.type === 'ERROR') {
          this.activeRequestId = null;
          this.activeReject = null;
          reject(new Error(msg.error));
        }
      };

      worker.onerror = (err) => {
        if (this.activeRequestId !== requestId) return;
        this.activeRequestId = null;
        this.activeReject = null;
        reject(new Error(err.message || 'Lab worker error'));
      };

      worker.postMessage({
        type: 'FDN_SWEEP',
        requestId,
        config,
      } satisfies LabWorkerRequest);
    });
  }

  public async runAbsorptionCalibration(
    spec: FdnDesignerSpec,
    options: {
      calibrationMode?: CalibrationMode;
      measureOnly?: boolean;
      maxIterations?: number;
      timeoutMs?: number;
      maxCaptureSec?: number;
    } = {},
    onProgress?: (p: WorkerProgressInfo) => void,
  ): Promise<{ result: AbsorptionCalibrationResult; meta: LabWorkerExecutionMeta }> {
    if (this.activeRequestId !== null) {
      this.cancelActive();
    }
    const requestId = this.nextRequestId++;
    this.activeRequestId = requestId;

    const worker = this.ensureWorker();
    if (!worker) {
      const result = calibrateFdnAbsorption(spec, {
        ...options,
        onProgress: (p) =>
          onProgress?.({ completed: p.iteration, total: p.maxIterations, label: p.phase }),
      });
      if (this.activeRequestId === requestId) this.activeRequestId = null;
      return {
        result,
        meta: { executedInWorker: false, requestId, cancelled: result.cancelled },
      };
    }

    return new Promise((resolve, reject) => {
      this.activeReject = reject;
      worker.onmessage = (ev: MessageEvent<LabWorkerResponse>) => {
        const msg = ev.data;
        if (!msg || msg.requestId !== requestId || this.activeRequestId !== requestId) return;

        if (msg.type === 'PROGRESS') {
          onProgress?.({ completed: msg.completed, total: msg.total, label: msg.label });
        } else if (msg.type === 'ABSORPTION_CALIBRATE_RESULT') {
          this.activeRequestId = null;
          this.activeReject = null;
          resolve({
            result: msg.result,
            meta: { executedInWorker: true, requestId, cancelled: msg.result.cancelled },
          });
        } else if (msg.type === 'ERROR') {
          this.activeRequestId = null;
          this.activeReject = null;
          reject(new Error(msg.error));
        }
      };

      worker.onerror = (err) => {
        if (this.activeRequestId !== requestId) return;
        this.activeRequestId = null;
        this.activeReject = null;
        reject(new Error(err.message || 'Lab worker error'));
      };

      worker.postMessage({
        type: 'ABSORPTION_CALIBRATE',
        requestId,
        spec,
        calibrationMode: options.calibrationMode,
        measureOnly: options.measureOnly,
        maxIterations: options.maxIterations,
        timeoutMs: options.timeoutMs,
        maxCaptureSec: options.maxCaptureSec,
      } satisfies LabWorkerRequest);
    });
  }

  public async runModulationAnalyze(
    spec: FdnDesignerSpec,
    options: { ensembleSize?: number; frequenciesHz?: number[] } = {},
    onProgress?: (p: WorkerProgressInfo) => void,
  ): Promise<{ result: ModulationAnalyzeResult; meta: LabWorkerExecutionMeta }> {
    if (this.activeRequestId !== null) {
      this.cancelActive();
    }
    const requestId = this.nextRequestId++;
    this.activeRequestId = requestId;

    const worker = this.ensureWorker();
    if (!worker) {
      const t0 = performance.now();
      const staticSpec: FdnDesignerSpec = {
        ...spec,
        modulationEnabled: false,
        modulationMode: 'none',
        modDepthMs: 0,
      };
      const staticEnsemble = captureLtvEnsembleImpulseResponses(staticSpec, { ensembleSize: 1, captureDurationSec: 1.5 });
      const modulatedEnsemble = captureLtvEnsembleImpulseResponses(spec, {
        ensembleSize: options.ensembleSize ?? 4,
        captureDurationSec: 1.5,
        staticRefPersistence: staticEnsemble.spectralPersistence,
      });
      const sustainedToneBattery = runSustainedTonePitchBattery(spec, {
        frequenciesHz: options.frequenciesHz ?? [220, 440, 1000, 2000],
        durationSec: 1.25,
        warmupSec: 0.4,
        compareWithStatic: true,
      });
      if (this.activeRequestId === requestId) this.activeRequestId = null;
      return {
        result: {
          staticEnsemble,
          modulatedEnsemble,
          sustainedToneBattery,
          elapsedMs: Number((performance.now() - t0).toFixed(2)),
        },
        meta: { executedInWorker: false, requestId, cancelled: false },
      };
    }

    return new Promise((resolve, reject) => {
      this.activeReject = reject;
      worker.onmessage = (ev: MessageEvent<LabWorkerResponse>) => {
        const msg = ev.data;
        if (!msg || msg.requestId !== requestId || this.activeRequestId !== requestId) return;
        if (msg.type === 'PROGRESS') {
          onProgress?.({ completed: msg.completed, total: msg.total, label: msg.label });
        } else if (msg.type === 'MODULATION_ANALYZE_RESULT') {
          this.activeRequestId = null;
          this.activeReject = null;
          resolve({
            result: msg.result,
            meta: { executedInWorker: true, requestId, cancelled: false },
          });
        } else if (msg.type === 'ERROR') {
          this.activeRequestId = null;
          this.activeReject = null;
          reject(new Error(msg.error));
        }
      };
      worker.onerror = (err) => {
        if (this.activeRequestId !== requestId) return;
        this.activeRequestId = null;
        this.activeReject = null;
        reject(new Error(err.message || 'Lab worker error'));
      };
      worker.postMessage({
        type: 'MODULATION_ANALYZE',
        requestId,
        spec,
        ensembleSize: options.ensembleSize,
        frequenciesHz: options.frequenciesHz,
      } satisfies LabWorkerRequest);
    });
  }

  public async runModulationSweep(
    params: {
      baseSpec: FdnDesignerSpec;
      modes: ModulationModeName[];
      depthsMs: number[];
      ratesHz: number[];
      interpolators: FractionalDelayInterpolator[];
      maxPoints?: number;
    },
    onProgress?: (p: WorkerProgressInfo) => void,
  ): Promise<{ result: ModulationSweepResult; meta: LabWorkerExecutionMeta }> {
    if (this.activeRequestId !== null) {
      this.cancelActive();
    }
    const requestId = this.nextRequestId++;
    this.activeRequestId = requestId;

    const worker = this.ensureWorker();
    if (!worker) {
      if (this.activeRequestId === requestId) this.activeRequestId = null;
      return {
        result: { cancelled: false, completedCount: 0, totalPlanned: 0, entries: [], elapsedMs: 0 },
        meta: { executedInWorker: false, requestId, cancelled: false },
      };
    }

    return new Promise((resolve, reject) => {
      this.activeReject = reject;
      worker.onmessage = (ev: MessageEvent<LabWorkerResponse>) => {
        const msg = ev.data;
        if (!msg || msg.requestId !== requestId || this.activeRequestId !== requestId) return;
        if (msg.type === 'PROGRESS') {
          onProgress?.({ completed: msg.completed, total: msg.total, label: msg.label });
        } else if (msg.type === 'MODULATION_SWEEP_RESULT') {
          this.activeRequestId = null;
          this.activeReject = null;
          resolve({
            result: msg.result,
            meta: { executedInWorker: true, requestId, cancelled: msg.result.cancelled },
          });
        } else if (msg.type === 'ERROR') {
          this.activeRequestId = null;
          this.activeReject = null;
          reject(new Error(msg.error));
        }
      };
      worker.onerror = (err) => {
        if (this.activeRequestId !== requestId) return;
        this.activeRequestId = null;
        this.activeReject = null;
        reject(new Error(err.message || 'Lab worker error'));
      };
      worker.postMessage({
        type: 'MODULATION_SWEEP',
        requestId,
        ...params,
      } satisfies LabWorkerRequest);
    });
  }
}

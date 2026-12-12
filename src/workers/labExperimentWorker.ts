/**
 * Dedicated Off-Main-Thread Lab Experiment Web Worker — Candles M3.2 (M3.2.0-C & M3.2.37)
 *
 * Executes heavy Diffusion Designer and FDN Designer operations completely off
 * the main UI thread (and completely isolated from the real-time AudioWorklet thread):
 *   - Diffusion Equal-Memory Comparison
 *   - Diffusion Bounded Parameter Sweeps
 *   - (Extended in Step 4 with FDN Candidate Evaluation, Equal-Memory FDN, and FDN Sweeps)
 *
 * Features:
 *   - Explicit `requestId` correlation for strict stale-result rejection
 *   - Incremental progress reporting per candidate
 *   - Cooperative cancellation between candidates (complemented by worker terminate+recreate on the client)
 */

import {
  DiffusionDesignerSpec,
  EqualMemoryComparisonReport,
  evaluateDiffusionCandidate,
  ParameterSweepConfig,
  ParameterSweepResult,
  runEqualMemoryComparison,
} from '../dsp/diffusion/diffusionDesigner';
import { computeParetoFront } from '../dsp/diffusion/paretoAndColoration';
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

export type LabWorkerRequest =
  | {
      type: 'DIFFUSION_EQUAL_MEMORY';
      requestId: number;
      budgetsKiB: number[];
      sampleRate: number;
    }
  | {
      type: 'DIFFUSION_SWEEP';
      requestId: number;
      config: ParameterSweepConfig;
    }
  | {
      type: 'FDN_EQUAL_MEMORY';
      requestId: number;
      budgetsKiB: number[];
      sampleRate: number;
    }
  | {
      type: 'FDN_SWEEP';
      requestId: number;
      config: FdnParameterSweepConfig;
    }
  | {
      type: 'ABSORPTION_CALIBRATE';
      requestId: number;
      spec: FdnDesignerSpec;
      calibrationMode?: CalibrationMode;
      measureOnly?: boolean;
      maxIterations?: number;
      timeoutMs?: number;
      maxCaptureSec?: number;
    }
  | {
      type: 'CANCEL';
      requestId: number;
    };

export type LabWorkerResponse =
  | {
      type: 'PROGRESS';
      requestId: number;
      completed: number;
      total: number;
      label?: string;
    }
  | {
      type: 'DIFFUSION_EQUAL_MEMORY_RESULT';
      requestId: number;
      report: EqualMemoryComparisonReport;
      elapsedMs: number;
    }
  | {
      type: 'DIFFUSION_SWEEP_RESULT';
      requestId: number;
      result: ParameterSweepResult;
    }
  | {
      type: 'FDN_EQUAL_MEMORY_RESULT';
      requestId: number;
      report: FdnEqualMemoryComparisonReport;
      elapsedMs: number;
    }
  | {
      type: 'FDN_SWEEP_RESULT';
      requestId: number;
      result: FdnParameterSweepResult;
    }
  | {
      type: 'ABSORPTION_CALIBRATE_RESULT';
      requestId: number;
      result: AbsorptionCalibrationResult;
    }
  | {
      type: 'ERROR';
      requestId: number;
      error: string;
    };

const cancelledRequests = new Set<number>();

function post(msg: LabWorkerResponse): void {
  (self as unknown as Worker).postMessage(msg);
}

self.onmessage = (event: MessageEvent<LabWorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'CANCEL') {
    cancelledRequests.add(msg.requestId);
    return;
  }

  try {
    if (msg.type === 'DIFFUSION_EQUAL_MEMORY') {
      const t0 = performance.now();
      const total = msg.budgetsKiB.length;
      post({ type: 'PROGRESS', requestId: msg.requestId, completed: 0, total, label: 'Starting Equal-Memory Lab...' });
      const entries: EqualMemoryComparisonReport['entries'] = [];
      const paretoByBudgetKiB: Record<number, string[]> = {};

      for (let i = 0; i < msg.budgetsKiB.length; i++) {
        if (cancelledRequests.has(msg.requestId)) {
          cancelledRequests.delete(msg.requestId);
          return;
        }
        const b = msg.budgetsKiB[i];
        const partial = runEqualMemoryComparison([b], msg.sampleRate);
        entries.push(...partial.entries);
        paretoByBudgetKiB[b] = partial.paretoByBudgetKiB[b] ?? [];
        post({
          type: 'PROGRESS',
          requestId: msg.requestId,
          completed: i + 1,
          total,
          label: `Evaluated ${b} KiB budget`,
        });
      }

      const t1 = performance.now();
      post({
        type: 'DIFFUSION_EQUAL_MEMORY_RESULT',
        requestId: msg.requestId,
        report: {
          sampleRate: msg.sampleRate,
          budgetsKiB: msg.budgetsKiB,
          entries,
          paretoByBudgetKiB,
        },
        elapsedMs: Number((t1 - t0).toFixed(2)),
      });
      return;
    }

    if (msg.type === 'DIFFUSION_SWEEP') {
      const t0 = performance.now();
      const config = msg.config;
      const maxPoints = Math.max(1, Math.min(48, Math.round(config.maxPoints ?? 36)));
      const specs: DiffusionDesignerSpec[] = [];

      outer: for (const strategy of config.strategies) {
        for (const stages of config.stagesList) {
          for (const baseGain of config.baseGains) {
            if (specs.length >= maxPoints) break outer;
            specs.push({
              id: `sweep_${config.family}_${strategy}_${stages}st_g${Math.round(baseGain * 100)}`,
              label: `${strategy} | ${stages}st | g=${baseGain.toFixed(2)}`,
              family: config.family,
              sampleRate: config.sampleRate,
              strategy,
              stages,
              levels: stages >= 5 ? 3 : 2,
              pattern: config.pattern,
              minDelayMs: config.minDelayMs,
              maxDelayMs: config.maxDelayMs,
              baseGain,
              outerGain: baseGain,
              midGain: Number((baseGain * 0.92).toFixed(3)),
              innerGain: Math.min(0.92, Number((baseGain * 1.04).toFixed(3))),
              stereoSpread: config.stereoSpread ?? 0.45,
              rotationDeg: config.rotationDeg ?? 32,
              modRateHz: config.modRateHz ?? 0.55,
              modDepthMs: config.modDepthMs ?? 0.65,
              seed: config.seed ?? 1337,
            });
          }
        }
      }

      const candidates = [];
      let cancelled = false;
      for (let i = 0; i < specs.length; i++) {
        if (cancelledRequests.has(msg.requestId)) {
          cancelled = true;
          cancelledRequests.delete(msg.requestId);
          break;
        }
        const ev = evaluateDiffusionCandidate(specs[i], {
          irDurationSec: config.irDurationSec ?? 0.45,
        });
        candidates.push(ev);
        post({
          type: 'PROGRESS',
          requestId: msg.requestId,
          completed: i + 1,
          total: specs.length,
          label: specs[i].label,
        });
      }

      const pareto = computeParetoFront(
        candidates.filter((c) => c.feasible && c.compiledOk),
        { includeStereoDecorrelation: config.family === 'stereoCascade' || (config.stereoSpread ?? 0) > 0 },
      );
      const t1 = performance.now();
      post({
        type: 'DIFFUSION_SWEEP_RESULT',
        requestId: msg.requestId,
        result: {
          cancelled,
          completedCount: candidates.length,
          totalPlanned: specs.length,
          candidates,
          pareto,
          elapsedMs: Number((t1 - t0).toFixed(2)),
        },
      });
      return;
    }

    if (msg.type === 'FDN_EQUAL_MEMORY') {
      const t0 = performance.now();
      const total = msg.budgetsKiB.length;
      post({ type: 'PROGRESS', requestId: msg.requestId, completed: 0, total, label: 'Starting FDN Equal-Memory...' });
      const entries: FdnEqualMemoryComparisonReport['entries'] = [];
      const paretoByBudgetKiB: Record<number, string[]> = {};
      let notes: string[] = [];

      for (let i = 0; i < msg.budgetsKiB.length; i++) {
        if (cancelledRequests.has(msg.requestId)) {
          cancelledRequests.delete(msg.requestId);
          return;
        }
        const b = msg.budgetsKiB[i];
        const partial = runFdnEqualMemoryComparison([b], msg.sampleRate, { irDurationSec: 0.9 });
        entries.push(...partial.entries);
        paretoByBudgetKiB[b] = partial.paretoByBudgetKiB[b] ?? [];
        notes = partial.notes;
        post({
          type: 'PROGRESS',
          requestId: msg.requestId,
          completed: i + 1,
          total,
          label: `Evaluated ${b} KiB FDN budget`,
        });
      }

      const t1 = performance.now();
      post({
        type: 'FDN_EQUAL_MEMORY_RESULT',
        requestId: msg.requestId,
        report: {
          sampleRate: msg.sampleRate,
          budgetsKiB: msg.budgetsKiB,
          entries,
          paretoByBudgetKiB,
          notes,
        },
        elapsedMs: Number((t1 - t0).toFixed(2)),
      });
      return;
    }

    if (msg.type === 'FDN_SWEEP') {
      const result = runFdnParameterSweep(
        msg.config,
        (completed, total, label) => {
          post({ type: 'PROGRESS', requestId: msg.requestId, completed, total, label });
        },
        () => cancelledRequests.has(msg.requestId),
      );
      cancelledRequests.delete(msg.requestId);
      post({
        type: 'FDN_SWEEP_RESULT',
        requestId: msg.requestId,
        result,
      });
      return;
    }

    if (msg.type === 'ABSORPTION_CALIBRATE') {
      const result = calibrateFdnAbsorption(msg.spec, {
        calibrationMode: msg.calibrationMode,
        measureOnly: msg.measureOnly,
        maxIterations: msg.maxIterations,
        timeoutMs: msg.timeoutMs,
        maxCaptureSec: msg.maxCaptureSec,
        onProgress: (p) => {
          post({
            type: 'PROGRESS',
            requestId: msg.requestId,
            completed: p.iteration,
            total: p.maxIterations,
            label: p.phase,
          });
        },
        isCancelled: () => cancelledRequests.has(msg.requestId),
      });
      cancelledRequests.delete(msg.requestId);
      post({
        type: 'ABSORPTION_CALIBRATE_RESULT',
        requestId: msg.requestId,
        result,
      });
      return;
    }
  } catch (err) {
    post({
      type: 'ERROR',
      requestId: msg.requestId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};

/**
 * Deterministic Offline Acoustic Renderer — Candles M1.3.1 (M1.3.1-A & M1.3.1-E)
 *
 * Reuses the exact shared ReverbDspKernel (zero DSP duplication) without disturbing
 * the live real-time AudioWorklet.
 *
 * M1.3.1-A (Stereo Matrix Integrity):
 *   - NEVER blindly synthesizes primary L/R response via `passL + passR` on NONLINEAR,
 *     UNKNOWN, LTV, or affine systems.
 *   - In `stereo-matrix` mode, executes a real simultaneous dual-channel capture for
 *     primary `channelL`/`channelR` PLUS separate L-only (`hLL`, `hRL`) and R-only (`hLR`, `hRR`)
 *     captures (3 passes total), computes exact superposition discrepancy `max |y_sim - (y_L+y_R)|`,
 *     aggregates faults/recoveries/bufferLimitEvents/telemetry across ALL passes, and labels
 *     individual captures honestly (`lti_transfer_matrix` vs `nonlinear_channel_captures`, etc.).
 *
 * M1.3.1-E (Qualified Adaptive Capture):
 *   - Never stops before excitation ends + longest static delay/feedforward path bound.
 *   - Inspects live internal kernel delay/filter buffer energy (`kernel.getInternalBufferEnergy()`)
 *     so sparse echoes or long pre-delays/feedback lines cannot trigger premature stop during silent gaps.
 *   - Automatically disables early stop (running to `maxDurationSec`) with explicit diagnostics
 *     when autonomous sources, affine offsets, continuous excitations, or modulated/unbounded delays exist.
 */

import {
  compileDspGraph,
  GRAPH_COMPILER_VERSION,
  GRAPH_EXECUTOR_VERSION,
  GRAPH_IR_SCHEMA_VERSION,
  GraphIR,
} from '../../compiler';
import { TemporalSemantics } from '../../compiler/contract/temporalSemantics';
import { DspGraph, DspNode, RuntimeFault } from '../../contract/types';
import { createCausalExecutor } from '../../executor';
import { normalizeDspGraph } from '../../graph/normalizeGraph';
import { createDspKernelModule, KernelBufferLimitEvent, KernelNodeTelemetry } from '../../runtime/reverbKernel.js';
import { classifyDspSystemStatic } from '../diagnostics/systemClassifier';
import { generateMonoExcitation, generateStereoExcitation } from '../excitations/excitations';
import { assertValidAnalysisConfig } from '../validation/configValidator';
import {
  AdaptiveCaptureDiagnostics,
  AnalysisConfig,
  LimiterAnalysisMode,
  OfflineRenderResult,
  RenderExecutionMetadata,
  StereoRenderPassSummary,
  StereoTransferMatrix,
  VisualGraphInput,
} from '../types';

const { ReverbDspKernel } = createDspKernelModule();

export interface RenderProgress {
  phase: 'rendering' | 'metrics';
  progress: number; // 0..1
  message: string;
}

export interface OfflineRenderCallbacks {
  onProgress?: (p: RenderProgress) => void;
  signal?: AbortSignal;
  /** Optional precompiled GraphIR v2 for exact `reexecute_original_ir` causal snapshot replay */
  precompiledIR?: GraphIR;
}

export function applyLimiterModeToGraph(graph: DspGraph, mode: LimiterAnalysisMode): DspGraph {
  if (mode === 'preset') return graph;
  const targetVal = mode === 'on' ? 1 : 0;
  return {
    ...graph,
    nodes: graph.nodes.map((n) =>
      n.type === 'audioOut'
        ? {
            ...n,
            parameters: {
              ...n.parameters,
              limiter: { kind: 'scalar' as const, value: targetVal },
            },
          }
        : n,
    ),
  };
}

interface SinglePassOutput {
  outL: Float32Array;
  outR: Float32Array;
  peakL: number;
  peakR: number;
  faultCount: number;
  runtimeFaults: RuntimeFault[];
  nonFiniteDetected: boolean;
  recoveryCount: number;
  bufferLimitEvents: KernelBufferLimitEvent[];
  telemetry: Record<string, KernelNodeTelemetry>;
  finalInternalBufferEnergy: number;
}

function sumRecoveryCount(telemetry: Record<string, KernelNodeTelemetry>): number {
  let total = 0;
  for (const key of Object.keys(telemetry)) {
    total += telemetry[key]?.recoveryCount ?? 0;
  }
  return total;
}

function mergeTelemetrySnapshots(
  snapshots: Record<string, KernelNodeTelemetry>[],
): Record<string, KernelNodeTelemetry> {
  const merged: Record<string, KernelNodeTelemetry> = {};
  for (const snap of snapshots) {
    for (const [id, t] of Object.entries(snap)) {
      const prev = merged[id];
      if (!prev) {
        merged[id] = {
          ...t,
          windowEnergies: [...t.windowEnergies],
        };
      } else {
        merged[id] = {
          nodeId: prev.nodeId,
          nodeType: prev.nodeType,
          peak: Math.max(prev.peak, t.peak),
          rms: Math.max(prev.rms, t.rms),
          lastWindowEnergy: Math.max(prev.lastWindowEnergy, t.lastWindowEnergy),
          prevWindowEnergy: Math.max(prev.prevWindowEnergy, t.prevWindowEnergy),
          windowGrowthRatio: Math.max(prev.windowGrowthRatio, t.windowGrowthRatio),
          windowEnergies: prev.windowEnergies,
          excessiveAmplitudeCount: prev.excessiveAmplitudeCount + t.excessiveAmplitudeCount,
          nonFiniteCount: prev.nonFiniteCount + t.nonFiniteCount,
          recoveryCount: prev.recoveryCount + t.recoveryCount,
        };
      }
    }
  }
  return merged;
}

function mergeBufferLimitEvents(eventsList: KernelBufferLimitEvent[][]): KernelBufferLimitEvent[] {
  const byNode = new Map<string, KernelBufferLimitEvent>();
  for (const events of eventsList) {
    for (const ev of events) {
      const existing = byNode.get(ev.nodeId);
      if (!existing) {
        byNode.set(ev.nodeId, { ...ev });
      } else {
        existing.hitCount += ev.hitCount;
        if (ev.maxRequestedSamples > existing.maxRequestedSamples) {
          existing.maxRequestedSamples = ev.maxRequestedSamples;
          existing.maxRequestedMs = ev.maxRequestedMs;
        }
        existing.lastSampleIndex = Math.max(existing.lastSampleIndex, ev.lastSampleIndex);
      }
    }
  }
  return Array.from(byNode.values());
}

interface OfflineEngineAdapter {
  processBlock(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, count: number): void;
  getTelemetrySnapshot(): Record<string, KernelNodeTelemetry>;
  getInternalBufferEnergy(): { totalEnergy: number };
  getFaultCount(): number;
  getRuntimeFaults(): RuntimeFault[];
  getBufferLimitDiagnostics(): KernelBufferLimitEvent[];
}

function compileGraphForCausalOffline(
  graph: DspGraph,
  sampleRate: number,
  memoryProfile: AnalysisConfig['memoryProfile'],
  conservativeCausality: boolean,
): GraphIR {
  const compiled = compileDspGraph(graph, {
    sampleRate,
    memoryProfile,
    conservativeCausality,
  });
  if (!compiled.ok || !compiled.ir) {
    const errMsgs = compiled.diagnostics
      .filter((d) => d.severity === 'error')
      .map((d) => `[${d.code}] ${d.message}`)
      .join('; ');
    throw new Error(`Cannot render graph under causal_topological_v1: ${errMsgs}`);
  }
  return compiled.ir;
}

function createOfflineEngineAdapter(
  graph: DspGraph,
  sampleRate: number,
  memoryProfile: AnalysisConfig['memoryProfile'],
  temporalSemantics: TemporalSemantics,
  compiledIR?: GraphIR,
): OfflineEngineAdapter {
  if (temporalSemantics === 'causal_topological_v1') {
    if (!compiledIR) {
      throw new Error('Internal error: compiled GraphIR is required for causal_topological_v1 offline rendering.');
    }
    const exec = createCausalExecutor();
    const prep = exec.prepare(compiledIR, {
      telemetryMode: 'offline',
      enableParamSmoothing: false,
      diagnosticMode: false,
    });
    if (!prep.ok) {
      const errMsgs = prep.diagnostics
        .filter((d) => d.severity === 'error')
        .map((d) => `[${d.code}] ${d.message}`)
        .join('; ');
      throw new Error(`Cannot prepare causal executor: ${errMsgs}`);
    }
    return {
      processBlock: (inL, inR, outL, outR, count) => exec.processBlock(inL, inR, outL, outR, count),
      getTelemetrySnapshot: () => {
        const raw = exec.getDiagnostics().nodeTelemetry;
        const mapped: Record<string, KernelNodeTelemetry> = {};
        for (const t of raw) {
          const growth =
            t.prevWindowEnergy > 1e-18 ? t.lastWindowEnergy / t.prevWindowEnergy : t.lastWindowEnergy > 0 ? 1 : 0;
          mapped[t.nodeId] = {
            nodeId: t.nodeId,
            nodeType: t.nodeType,
            peak: t.peak,
            rms: t.rms,
            lastWindowEnergy: t.lastWindowEnergy,
            prevWindowEnergy: t.prevWindowEnergy,
            windowGrowthRatio: growth,
            windowEnergies: [t.prevWindowEnergy, t.lastWindowEnergy],
            excessiveAmplitudeCount: t.excessiveAmplitudeCount,
            nonFiniteCount: t.nonFiniteCount,
            recoveryCount: t.recoveryCount,
          };
        }
        return mapped;
      },
      getInternalBufferEnergy: () => ({ totalEnergy: exec.getInternalBufferEnergy().totalBufferEnergy }),
      getFaultCount: () => exec.getDiagnostics().faultCount,
      getRuntimeFaults: () =>
        exec.getDiagnostics().faults.map((f) => ({
          code: f.code,
          nodeId: f.nodeId ?? 'executor',
          message: f.message,
          sampleIndex: f.sampleIndex,
        })),
      getBufferLimitDiagnostics: () =>
        exec.getDiagnostics().bufferLimitEvents.map((ev) => ({
          nodeId: ev.nodeId,
          nodeType: ev.nodeType,
          param: ev.paramName,
          hitCount: ev.count,
          maxRequestedSamples: ev.requestedSamples,
          maxRequestedMs: (ev.requestedSamples / sampleRate) * 1000,
          effectiveMaxSamples: ev.capacitySamples,
          effectiveMaxMs: (ev.capacitySamples / sampleRate) * 1000,
          capacitySamples: ev.capacitySamples,
          lastSampleIndex: exec.getDiagnostics().samplesProcessed,
        })),
    };
  }

  const kernel = new ReverbDspKernel({
    sampleRate,
    memoryProfile,
    telemetryMode: 'offline',
    enableParamSmoothing: false,
  });
  kernel.setGraph(graph, sampleRate, { resetState: true });
  return {
    processBlock: (inL, inR, outL, outR, count) => kernel.processBlock(inL, inR, outL, outR, count),
    getTelemetrySnapshot: () => kernel.getTelemetrySnapshot(),
    getInternalBufferEnergy: () => kernel.getInternalBufferEnergy(),
    getFaultCount: () => kernel.totalFaultCount,
    getRuntimeFaults: () => [...kernel.faults],
    getBufferLimitDiagnostics: () => kernel.getBufferLimitDiagnostics(),
  };
}

function renderSinglePass(
  graph: DspGraph,
  inL: Float32Array,
  inR: Float32Array,
  sampleRate: number,
  blockSize: number,
  memoryProfile: AnalysisConfig['memoryProfile'],
  temporalSemantics: TemporalSemantics,
  compiledIR?: GraphIR,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): SinglePassOutput {
  const totalSamples = inL.length;
  const engine = createOfflineEngineAdapter(graph, sampleRate, memoryProfile, temporalSemantics, compiledIR);

  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);

  const reportStride = Math.max(blockSize * 16, Math.floor(totalSamples / 20));
  let nextReport = reportStride;

  for (let offset = 0; offset < totalSamples; offset += blockSize) {
    if (signal?.aborted) {
      throw new DOMException('Acoustic analysis cancelled', 'AbortError');
    }
    const count = Math.min(blockSize, totalSamples - offset);
    engine.processBlock(
      inL.subarray(offset, offset + count),
      inR.subarray(offset, offset + count),
      outL.subarray(offset, offset + count),
      outR.subarray(offset, offset + count),
      count,
    );
    if (onProgress && offset >= nextReport) {
      onProgress(Math.min(1, offset / totalSamples));
      nextReport += reportStride;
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

  const telemetry = engine.getTelemetrySnapshot();
  const internalEnergy = engine.getInternalBufferEnergy();
  const recoveryCount = sumRecoveryCount(telemetry);

  return {
    outL,
    outR,
    peakL,
    peakR,
    faultCount: engine.getFaultCount(),
    runtimeFaults: engine.getRuntimeFaults(),
    nonFiniteDetected,
    recoveryCount,
    bufferLimitEvents: engine.getBufferLimitDiagnostics(),
    telemetry,
    finalInternalBufferEnergy: internalEnergy.totalEnergy,
  };
}

function getScalarParam(node: DspNode, key: string, fallback: number): number {
  const p = node.parameters[key];
  return p && p.kind === 'scalar' && Number.isFinite(p.value) ? p.value : fallback;
}

interface StaticDelayBounds {
  sumFeedforwardDelaySec: number;
  maxSingleDelaySec: number;
  hasDynamicOrUnknownDelay: boolean;
  dynamicDelayReason?: string;
}

/**
 * Computes conservative static lower bounds on delay arrival times for M1.3.1-E adaptive capture.
 */
function inspectStaticDelayBounds(
  graph: DspGraph,
  sampleRate: number,
  temporalSemantics: TemporalSemantics = 'legacy_jacobi_1sample',
): StaticDelayBounds {
  let sumMs = 0;
  let maxSingleMs = 0;
  let hasDynamicOrUnknownDelay = false;
  let dynamicDelayReason: string | undefined;

  const incomingByNode = new Map<string, typeof graph.edges>();
  for (const e of graph.edges) {
    const list = incomingByNode.get(e.targetNodeId) ?? [];
    list.push(e);
    incomingByNode.set(e.targetNodeId, list);
  }

  for (const node of graph.nodes) {
    if (node.bypassed) continue;
    const incoming = incomingByNode.get(node.id) ?? [];
    const hasDynamicDelayCv = incoming.some(
      (e) =>
        (node.type === 'modDelay' && e.targetPortId === 'in-2') ||
        e.targetPortId === 'param-delayMs' ||
        e.targetPortId === 'param-t1' ||
        e.targetPortId === 'param-t2' ||
        e.targetPortId === 'param-t3' ||
        e.targetPortId === 'param-t4' ||
        e.targetPortId === 'param-windowMs',
    );
    if (hasDynamicDelayCv) {
      hasDynamicOrUnknownDelay = true;
      dynamicDelayReason = `Node '${node.id}' (${node.type}) has dynamic delay modulation; cannot certify a static early-stop bound.`;
    }

    let nodeDelayMs = 0;
    if (node.type === 'delay' || node.type === 'modDelay') {
      nodeDelayMs = Math.max(0, getScalarParam(node, 'delayMs', node.type === 'modDelay' ? 20 : 50));
    } else if (node.type === 'comb') {
      nodeDelayMs = Math.max(0, getScalarParam(node, 'delayMs', 30));
    } else if (node.type === 'allpass') {
      nodeDelayMs = Math.max(0, getScalarParam(node, 'delayMs', 5));
    } else if (node.type === 'multitap') {
      nodeDelayMs = Math.max(
        getScalarParam(node, 't1', 10),
        getScalarParam(node, 't2', 25),
        getScalarParam(node, 't3', 45),
        getScalarParam(node, 't4', 70),
      );
    } else if (node.type === 'chorus') {
      nodeDelayMs = 20 + Math.max(0, getScalarParam(node, 'depth', 3));
    } else if (node.type === 'pitchShift') {
      nodeDelayMs = Math.max(2, getScalarParam(node, 'windowMs', 50));
    } else if (node.type === 'diffuserBank') {
      const stages = Math.max(2, Math.min(8, Math.round(getScalarParam(node, 'stages', 4))));
      const maxD = Math.max(1, getScalarParam(node, 'maxDelayMs', 18.5));
      nodeDelayMs = stages * maxD;
    } else if (node.type === 'nestedAllpass') {
      const levels = getScalarParam(node, 'levels', 2) >= 3 ? 3 : 2;
      nodeDelayMs =
        Math.max(0.5, getScalarParam(node, 'outerDelayMs', 14.3)) +
        (levels === 3 ? Math.max(0.5, getScalarParam(node, 'midDelayMs', 7.7)) : 0) +
        Math.max(0.5, getScalarParam(node, 'innerDelayMs', 4.1));
    } else if (node.type === 'modAllpass') {
      const depth = Math.max(0, getScalarParam(node, 'modDepthMs', 0.65));
      const rate = Math.max(0, getScalarParam(node, 'modRateHz', 0.55));
      if (depth > 0 && rate > 0) {
        hasDynamicOrUnknownDelay = true;
        dynamicDelayReason = `Node '${node.id}' (modAllpass) has active internal LFO delay modulation.`;
      }
      nodeDelayMs = Math.max(1, getScalarParam(node, 'delayMs', 11.7)) + depth;
    }

    if (nodeDelayMs > 0) {
      sumMs += nodeDelayMs;
      if (nodeDelayMs > maxSingleMs) maxSingleMs = nodeDelayMs;
    }
  }

  // Include legacy_jacobi_1sample hop latency bound only under legacy semantics
  const hopLatencySec = temporalSemantics === 'legacy_jacobi_1sample' ? graph.nodes.length / sampleRate : 0;
  return {
    sumFeedforwardDelaySec: sumMs / 1000 + hopLatencySec,
    maxSingleDelaySec: maxSingleMs / 1000,
    hasDynamicOrUnknownDelay,
    dynamicDelayReason,
  };
}

/**
 * Qualified Adaptive Capture (M1.3.1-E):
 *   - Respects excitation active duration, static feedforward/delay bounds, AND live internal
 *     kernel delay-buffer energy (`kernel.getInternalBufferEnergy()`).
 *   - Disables early stop cleanly (running to `maxDurationSec`) whenever a safe lower bound
 *     cannot be guaranteed (autonomous sources, affine offsets, continuous excitation, or
 *     dynamically modulated delay lines).
 */
function renderAdaptivePass(
  graph: DspGraph,
  config: AnalysisConfig,
  channelMode: 'left' | 'right' | 'dual-mono',
  temporalSemantics: TemporalSemantics,
  compiledIR?: GraphIR,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): SinglePassOutput & {
  stoppedEarly: boolean;
  adaptiveReason: string;
  adaptiveDiagnostics: AdaptiveCaptureDiagnostics;
} {
  const sr = config.sampleRate;
  const blockSize = config.blockSize ?? 256;
  const ac = config.adaptiveCapture!;
  const maxDur = Math.max(ac.initialDurationSec, Math.min(60, ac.maxDurationSec));
  const maxSamples = Math.max(256, Math.round(maxDur * sr));

  const exc = generateStereoExcitation(config.excitation, channelMode, sr, maxSamples);
  const sysStatic = classifyDspSystemStatic(graph);
  const delayBounds = inspectStaticDelayBounds(graph, sr, temporalSemantics);

  let earlyStopAllowed = true;
  let earlyStopDisabledReason: string | undefined;

  if (sysStatic.hasAutonomousSources) {
    earlyStopAllowed = false;
    earlyStopDisabledReason =
      'Early stop disabled: graph contains autonomous signal source(s) that may emit energy indefinitely.';
  } else if (sysStatic.hasAffineOffset) {
    earlyStopAllowed = false;
    earlyStopDisabledReason =
      'Early stop disabled: graph contains an affine DC offset violating H(0)=0; tail does not decay to zero.';
  } else if (exc.isContinuous) {
    earlyStopAllowed = false;
    earlyStopDisabledReason =
      `Early stop disabled: excitation '${config.excitation.kind}' is continuous across the full capture duration.`;
  } else if (delayBounds.hasDynamicOrUnknownDelay) {
    earlyStopAllowed = false;
    earlyStopDisabledReason =
      `Early stop disabled: ${delayBounds.dynamicDelayReason}`;
  }

  // Minimum observation MUST exceed excitation end + cumulative feedforward delay chain + 1 window
  const baseWinSec = Math.max(ac.windowSec || 0.5, Math.min(2.0, delayBounds.maxSingleDelaySec + 0.05));
  const requiredFloorSec = exc.activeDurationSec + delayBounds.sumFeedforwardDelaySec + baseWinSec;
  const effectiveMinObservationSec = Math.min(
    maxDur,
    Math.max(ac.initialDurationSec, ac.minObservationSec, requiredFloorSec),
  );
  const effectiveMinObsSamples = Math.min(maxSamples, Math.max(256, Math.round(effectiveMinObservationSec * sr)));
  const winSamples = Math.max(blockSize, Math.round(baseWinSec * sr));
  const thresholdLinear = Math.pow(10, (ac.residualEnergyDbThreshold ?? -65) / 10);

  const engine = createOfflineEngineAdapter(graph, sr, config.memoryProfile, temporalSemantics, compiledIR);

  const fullOutL = new Float32Array(maxSamples);
  const fullOutR = new Float32Array(maxSamples);

  let peakWindowEnergy = 0;
  let peakInternalEnergy = 0;
  let currentWindowEnergy = 0;
  let currentWindowCount = 0;
  let consecutiveQuietWindows = 0;
  let capturedSamples = maxSamples;
  let stoppedEarly = false;
  let lastWindowEnergy = 0;
  let lastInternalEnergy = 0;
  let adaptiveReason = earlyStopAllowed
    ? `Reached max adaptive duration (${maxDur.toFixed(2)}s).`
    : `${earlyStopDisabledReason} Captured full maxDurationSec (${maxDur.toFixed(2)}s).`;

  for (let offset = 0; offset < maxSamples; offset += blockSize) {
    if (signal?.aborted) {
      throw new DOMException('Acoustic analysis cancelled', 'AbortError');
    }
    const count = Math.min(blockSize, maxSamples - offset);
    const subL = fullOutL.subarray(offset, offset + count);
    const subR = fullOutR.subarray(offset, offset + count);
    engine.processBlock(
      exc.inL.subarray(offset, offset + count),
      exc.inR.subarray(offset, offset + count),
      subL,
      subR,
      count,
    );

    for (let i = 0; i < count; i++) {
      currentWindowEnergy += 0.5 * (subL[i] * subL[i] + subR[i] * subR[i]);
    }
    currentWindowCount += count;

    if (currentWindowCount >= winSamples) {
      if (currentWindowEnergy > peakWindowEnergy) {
        peakWindowEnergy = currentWindowEnergy;
      }
      lastWindowEnergy = currentWindowEnergy;
      const elapsed = offset + count;

      if (earlyStopAllowed && elapsed >= effectiveMinObsSamples) {
        const internal = engine.getInternalBufferEnergy();
        lastInternalEnergy = internal.totalEnergy;
        if (internal.totalEnergy > peakInternalEnergy) {
          peakInternalEnergy = internal.totalEnergy;
        }
        const refEnergy = Math.max(peakWindowEnergy, peakInternalEnergy, exc.energyL + exc.energyR);
        const outputQuiet =
          peakWindowEnergy > 1e-18
            ? currentWindowEnergy <= peakWindowEnergy * thresholdLinear
            : currentWindowEnergy <= 1e-18;
        const internalQuiet =
          refEnergy > 1e-18
            ? internal.totalEnergy <= refEnergy * thresholdLinear
            : internal.totalEnergy <= 1e-18;

        if (outputQuiet && internalQuiet) {
          consecutiveQuietWindows++;
          if (consecutiveQuietWindows >= 2) {
            capturedSamples = elapsed;
            stoppedEarly = true;
            adaptiveReason =
              `Output and internal delay-buffer energy both decayed below ${ac.residualEnergyDbThreshold} dB ` +
              `for 2 consecutive ${baseWinSec.toFixed(2)}s windows after excitation/delay bound (${effectiveMinObservationSec.toFixed(2)}s) at ${(elapsed / sr).toFixed(2)}s.`;
            break;
          }
        } else {
          consecutiveQuietWindows = 0;
        }
      } else if (earlyStopAllowed) {
        // Track peak internal energy before minObs as well so reference level is accurate
        const internal = engine.getInternalBufferEnergy();
        lastInternalEnergy = internal.totalEnergy;
        if (internal.totalEnergy > peakInternalEnergy) {
          peakInternalEnergy = internal.totalEnergy;
        }
      }

      currentWindowEnergy = 0;
      currentWindowCount = 0;
      if (onProgress) onProgress(Math.min(1, elapsed / maxSamples));
    }
  }

  const finalInternal = engine.getInternalBufferEnergy();
  lastInternalEnergy = finalInternal.totalEnergy;

  const outL = stoppedEarly ? fullOutL.slice(0, capturedSamples) : fullOutL;
  const outR = stoppedEarly ? fullOutR.slice(0, capturedSamples) : fullOutR;

  let peakL = 0;
  let peakR = 0;
  let nonFiniteDetected = false;
  for (let i = 0; i < outL.length; i++) {
    const vL = outL[i];
    const vR = outR[i];
    if (!Number.isFinite(vL) || !Number.isFinite(vR)) {
      nonFiniteDetected = true;
      continue;
    }
    if (Math.abs(vL) > peakL) peakL = Math.abs(vL);
    if (Math.abs(vR) > peakR) peakR = Math.abs(vR);
  }

  const telemetry = engine.getTelemetrySnapshot();
  const recoveryCount = sumRecoveryCount(telemetry);

  const adaptiveDiagnostics: AdaptiveCaptureDiagnostics = {
    requested: true,
    earlyStopAllowed,
    earlyStopDisabledReason,
    stoppedEarly,
    stopReason: adaptiveReason,
    excitationActiveSamples: exc.activeSamples,
    excitationEndSec: exc.activeDurationSec,
    staticMinDelayBoundSec: delayBounds.sumFeedforwardDelaySec,
    effectiveMinObservationSec,
    internalBufferEnergyChecked: true,
    finalInternalBufferEnergy: lastInternalEnergy,
    finalOutputWindowEnergy: lastWindowEnergy,
    peakOutputWindowEnergy: peakWindowEnergy,
    capturedDurationSec: outL.length / sr,
    maxDurationSec: maxDur,
  };

  return {
    outL,
    outR,
    peakL,
    peakR,
    faultCount: engine.getFaultCount(),
    runtimeFaults: engine.getRuntimeFaults(),
    nonFiniteDetected,
    recoveryCount,
    bufferLimitEvents: engine.getBufferLimitDiagnostics(),
    telemetry,
    finalInternalBufferEnergy: lastInternalEnergy,
    stoppedEarly,
    adaptiveReason,
    adaptiveDiagnostics,
  };
}

export function renderNormalizedGraphOffline(
  normalizedGraph: DspGraph,
  diagnostics: OfflineRenderResult['diagnostics'],
  rawConfig: AnalysisConfig,
  callbacks: OfflineRenderCallbacks = {},
): OfflineRenderResult {
  const config = assertValidAnalysisConfig(rawConfig, { graph: normalizedGraph });
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const sr = config.sampleRate;
  const blockSize = config.blockSize ?? 256;
  const graph = applyLimiterModeToGraph(normalizedGraph, config.limiterMode);

  const temporalSemantics: TemporalSemantics = config.temporalSemantics ?? 'legacy_jacobi_1sample';
  const conservativeCausality = Boolean(config.conservativeCausality);
  const compiledIR =
    temporalSemantics === 'causal_topological_v1'
      ? callbacks.precompiledIR ?? compileGraphForCausalOffline(graph, sr, config.memoryProfile, conservativeCausality)
      : undefined;

  if (compiledIR && compiledIR.sampleRate !== sr) {
    throw new Error(
      `Precompiled GraphIR sampleRate (${compiledIR.sampleRate} Hz) does not match requested analysis sampleRate (${sr} Hz).`,
    );
  }

  const executionMetadata: RenderExecutionMetadata = {
    seed: config.excitation.seed ?? 1337,
    limiterMode: config.limiterMode,
    memoryProfile: config.memoryProfile,
    blockSize,
    initialState: 'zeroed_deterministic',
    temporalSemantics,
    ...(compiledIR
      ? {
          compilerVersion: compiledIR.compilerVersion ?? GRAPH_COMPILER_VERSION,
          executorVersion: GRAPH_EXECUTOR_VERSION,
          irSchemaVersion: compiledIR.irSchemaVersion ?? GRAPH_IR_SCHEMA_VERSION,
          compilationSignature: compiledIR.signatures.compilationSignature,
          scheduleSignature: compiledIR.signatures.scheduleSignature ?? undefined,
          conservativeCausality,
        }
      : {}),
  };

  if (config.channelMode === 'stereo-matrix') {
    const totalSamples = Math.max(256, Math.round(config.durationSec * sr));
    const { signal: monoExc } = generateMonoExcitation(config.excitation, sr, totalSamples);
    const zeros = new Float32Array(totalSamples);
    const sysStatic = classifyDspSystemStatic(graph);
    const isLinearSuperpositionValid =
      sysStatic.classification === 'LTI' && !sysStatic.hasAffineOffset && !sysStatic.hasAutonomousSources;

    // Pass 1: Real simultaneous dual-channel capture (primary L/R response — NEVER fabricated via superposition!)
    const passSim = renderSinglePass(
      graph,
      monoExc,
      monoExc,
      sr,
      blockSize,
      config.memoryProfile,
      temporalSemantics,
      compiledIR,
      (f) => callbacks.onProgress?.({ phase: 'rendering', progress: f * 0.30, message: 'Rendering simultaneous L+R primary capture...' }),
      callbacks.signal,
    );

    // Pass 2: Excite Left input only -> outputs hLL (L) and hRL (R)
    const passL = renderSinglePass(
      graph,
      monoExc,
      zeros,
      sr,
      blockSize,
      config.memoryProfile,
      temporalSemantics,
      compiledIR,
      (f) => callbacks.onProgress?.({ phase: 'rendering', progress: 0.30 + f * 0.30, message: 'Rendering L-only -> (hLL, hRL)...' }),
      callbacks.signal,
    );

    // Pass 3: Excite Right input only -> outputs hLR (L) and hRR (R)
    const passR = renderSinglePass(
      graph,
      zeros,
      monoExc,
      sr,
      blockSize,
      config.memoryProfile,
      temporalSemantics,
      compiledIR,
      (f) => callbacks.onProgress?.({ phase: 'rendering', progress: 0.60 + f * 0.25, message: 'Rendering R-only -> (hLR, hRR)...' }),
      callbacks.signal,
    );

    // Quantify exact superposition discrepancy between simultaneous capture and (passL + passR)
    let superpositionDifferencePeak = 0;
    let simPeak = 1e-12;
    for (let i = 0; i < totalSamples; i++) {
      const sL = passSim.outL[i];
      const sR = passSim.outR[i];
      const absMax = Math.max(Math.abs(sL), Math.abs(sR));
      if (absMax > simPeak) simPeak = absMax;
      const diffL = Math.abs(sL - (passL.outL[i] + passR.outL[i]));
      const diffR = Math.abs(sR - (passL.outR[i] + passR.outR[i]));
      const d = Math.max(diffL, diffR);
      if (d > superpositionDifferencePeak) superpositionDifferencePeak = d;
    }
    const superpositionDifferenceRel = superpositionDifferencePeak / simPeak;

    const interpretation: StereoTransferMatrix['interpretation'] =
      isLinearSuperpositionValid
        ? 'lti_transfer_matrix'
        : sysStatic.classification === 'LTV'
          ? 'ltv_channel_captures'
          : sysStatic.classification === 'NONLINEAR'
            ? 'nonlinear_channel_captures'
            : 'unknown_channel_captures';

    const transferMatrix: StereoTransferMatrix = {
      hLL: passL.outL,
      hRL: passL.outR,
      hLR: passR.outL,
      hRR: passR.outR,
      sampleRate: sr,
      convention: 'output_input',
      interpretation,
      isLinearSuperpositionValid,
      primaryResponseMethod: 'simultaneous_capture',
      superpositionDifferencePeak,
      superpositionDifferenceRel,
    };

    const passSummaries: StereoRenderPassSummary[] = [
      {
        passName: 'simultaneous',
        peakL: passSim.peakL,
        peakR: passSim.peakR,
        faultCount: passSim.faultCount,
        nonFiniteDetected: passSim.nonFiniteDetected,
        recoveryCount: passSim.recoveryCount,
        bufferLimitHitCount: passSim.bufferLimitEvents.reduce((s, e) => s + e.hitCount, 0),
      },
      {
        passName: 'left_only',
        peakL: passL.peakL,
        peakR: passL.peakR,
        faultCount: passL.faultCount,
        nonFiniteDetected: passL.nonFiniteDetected,
        recoveryCount: passL.recoveryCount,
        bufferLimitHitCount: passL.bufferLimitEvents.reduce((s, e) => s + e.hitCount, 0),
      },
      {
        passName: 'right_only',
        peakL: passR.peakL,
        peakR: passR.peakR,
        faultCount: passR.faultCount,
        nonFiniteDetected: passR.nonFiniteDetected,
        recoveryCount: passR.recoveryCount,
        bufferLimitHitCount: passR.bufferLimitEvents.reduce((s, e) => s + e.hitCount, 0),
      },
    ];

    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      channelL: passSim.outL,
      channelR: passSim.outR,
      transferMatrix,
      sampleRate: sr,
      durationSec: totalSamples / sr,
      totalSamples,
      primaryResponseMethod: 'simultaneous_capture',
      renderPassCount: 3,
      passSummaries,
      adaptiveStoppedEarly: false,
      peakL: passSim.peakL,
      peakR: passSim.peakR,
      faultCount: passSim.faultCount + passL.faultCount + passR.faultCount,
      nonFiniteDetected: passSim.nonFiniteDetected || passL.nonFiniteDetected || passR.nonFiniteDetected,
      recoveryCount: passSim.recoveryCount + passL.recoveryCount + passR.recoveryCount,
      runtimeFaults: [...passSim.runtimeFaults, ...passL.runtimeFaults, ...passR.runtimeFaults].slice(0, 64),
      bufferLimitEvents: mergeBufferLimitEvents([
        passSim.bufferLimitEvents,
        passL.bufferLimitEvents,
        passR.bufferLimitEvents,
      ]),
      telemetry: mergeTelemetrySnapshots([passSim.telemetry, passL.telemetry, passR.telemetry]),
      diagnostics,
      graph,
      compiledIR,
      renderTimeMs: t1 - t0,
      executionMetadata,
    };
  }

  // Standard channel modes: 'left' | 'right' | 'dual-mono'
  if (config.adaptiveCapture?.enabled) {
    const res = renderAdaptivePass(
      graph,
      config,
      config.channelMode,
      temporalSemantics,
      compiledIR,
      (f) => callbacks.onProgress?.({ phase: 'rendering', progress: f * 0.85, message: 'Adaptive offline render...' }),
      callbacks.signal,
    );
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      channelL: res.outL,
      channelR: res.outR,
      sampleRate: sr,
      durationSec: res.outL.length / sr,
      totalSamples: res.outL.length,
      primaryResponseMethod: 'single_pass',
      renderPassCount: 1,
      passSummaries: [
        {
          passName: 'single',
          peakL: res.peakL,
          peakR: res.peakR,
          faultCount: res.faultCount,
          nonFiniteDetected: res.nonFiniteDetected,
          recoveryCount: res.recoveryCount,
          bufferLimitHitCount: res.bufferLimitEvents.reduce((s, e) => s + e.hitCount, 0),
        },
      ],
      adaptiveStoppedEarly: res.stoppedEarly,
      adaptiveReason: res.adaptiveReason,
      adaptiveDiagnostics: res.adaptiveDiagnostics,
      peakL: res.peakL,
      peakR: res.peakR,
      faultCount: res.faultCount,
      nonFiniteDetected: res.nonFiniteDetected,
      recoveryCount: res.recoveryCount,
      runtimeFaults: res.runtimeFaults,
      bufferLimitEvents: res.bufferLimitEvents,
      telemetry: res.telemetry,
      diagnostics,
      graph,
      compiledIR,
      renderTimeMs: t1 - t0,
      executionMetadata,
    };
  }

  const totalSamples = Math.max(256, Math.round(config.durationSec * sr));
  const exc = generateStereoExcitation(config.excitation, config.channelMode, sr, totalSamples);
  const res = renderSinglePass(
    graph,
    exc.inL,
    exc.inR,
    sr,
    blockSize,
    config.memoryProfile,
    temporalSemantics,
    compiledIR,
    (f) => callbacks.onProgress?.({ phase: 'rendering', progress: f * 0.85, message: 'Rendering offline DSP kernel...' }),
    callbacks.signal,
  );
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    channelL: res.outL,
    channelR: res.outR,
    sampleRate: sr,
    durationSec: totalSamples / sr,
    totalSamples,
    primaryResponseMethod: 'single_pass',
    renderPassCount: 1,
    passSummaries: [
      {
        passName: 'single',
        peakL: res.peakL,
        peakR: res.peakR,
        faultCount: res.faultCount,
        nonFiniteDetected: res.nonFiniteDetected,
        recoveryCount: res.recoveryCount,
        bufferLimitHitCount: res.bufferLimitEvents.reduce((s, e) => s + e.hitCount, 0),
      },
    ],
    adaptiveStoppedEarly: false,
    peakL: res.peakL,
    peakR: res.peakR,
    faultCount: res.faultCount,
    nonFiniteDetected: res.nonFiniteDetected,
    recoveryCount: res.recoveryCount,
    runtimeFaults: res.runtimeFaults,
    bufferLimitEvents: res.bufferLimitEvents,
    telemetry: res.telemetry,
    diagnostics,
    graph,
    compiledIR,
    renderTimeMs: t1 - t0,
    executionMetadata,
  };
}

export function renderVisualGraphOffline(
  input: VisualGraphInput,
  config: AnalysisConfig,
  callbacks: OfflineRenderCallbacks = {},
): OfflineRenderResult {
  const validConfig = assertValidAnalysisConfig(config);
  const normalized = normalizeDspGraph(input.nodes, input.edges, input.macros ?? {});
  if (normalized.hasErrors) {
    const errMsgs = normalized.diagnostics
      .filter((d) => d.severity === 'ERROR')
      .map((d) => d.message)
      .join('; ');
    throw new Error(`Cannot analyze invalid DSP graph: ${errMsgs}`);
  }
  return renderNormalizedGraphOffline(normalized.graph, normalized.diagnostics, validConfig, callbacks);
}

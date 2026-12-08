/**
 * Deterministic Offline Acoustic Renderer — Candles M1.3
 *
 * Reuses the exact shared ReverbDspKernel (zero DSP duplication) without disturbing
 * the live real-time AudioWorklet. Supports:
 *   - 'left', 'right', 'dual-mono', and full 2x2 'stereo-matrix' (hLL, hLR, hRL, hRR)
 *   - Limiter mode: 'off' (default scientific reference), 'on', or 'preset' (applied to
 *     a cloned normalized DspGraph without mutating the user's editor state)
 *   - Adaptive capture mode with residual energy threshold & minimum observation time
 *     (safe for long pre-delay and sparse early echoes)
 *   - Progress callbacks & cooperative AbortSignal cancellation
 */

import { DspGraph } from '../../contract/types';
import { normalizeDspGraph } from '../../graph/normalizeGraph';
import { createDspKernelModule, KernelBufferLimitEvent } from '../../runtime/reverbKernel.js';
import { generateMonoExcitation, generateStereoExcitation } from '../excitations/excitations';
import {
  AnalysisConfig,
  LimiterAnalysisMode,
  OfflineRenderResult,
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

function renderSinglePass(
  graph: DspGraph,
  inL: Float32Array,
  inR: Float32Array,
  sampleRate: number,
  blockSize: number,
  memoryProfile: AnalysisConfig['memoryProfile'],
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): {
  outL: Float32Array;
  outR: Float32Array;
  peakL: number;
  peakR: number;
  faultCount: number;
  nonFiniteDetected: boolean;
  bufferLimitEvents: KernelBufferLimitEvent[];
  telemetry: ReturnType<InstanceType<typeof ReverbDspKernel>['getTelemetrySnapshot']>;
} {
  const totalSamples = inL.length;
  const kernel = new ReverbDspKernel({
    sampleRate,
    memoryProfile,
    telemetryMode: 'offline',
    enableParamSmoothing: false,
  });
  kernel.setGraph(graph, sampleRate, { resetState: true });

  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);

  const reportStride = Math.max(blockSize * 16, Math.floor(totalSamples / 20));
  let nextReport = reportStride;

  for (let offset = 0; offset < totalSamples; offset += blockSize) {
    if (signal?.aborted) {
      throw new DOMException('Acoustic analysis cancelled', 'AbortError');
    }
    const count = Math.min(blockSize, totalSamples - offset);
    kernel.processBlock(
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

  return {
    outL,
    outR,
    peakL,
    peakR,
    faultCount: kernel.totalFaultCount,
    nonFiniteDetected,
    bufferLimitEvents: kernel.getBufferLimitDiagnostics(),
    telemetry: kernel.getTelemetrySnapshot(),
  };
}

/**
 * Renders an adaptive duration capture by streaming in window chunks until either:
 *   - maxDurationSec is reached, OR
 *   - elapsed >= minObservationSec AND signal energy was seen AND consecutive tail windows
 *     stay below `residualEnergyDbThreshold` relative to the peak window energy.
 */
function renderAdaptivePass(
  graph: DspGraph,
  config: AnalysisConfig,
  channelMode: 'left' | 'right' | 'dual-mono',
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): {
  outL: Float32Array;
  outR: Float32Array;
  peakL: number;
  peakR: number;
  faultCount: number;
  nonFiniteDetected: boolean;
  bufferLimitEvents: KernelBufferLimitEvent[];
  telemetry: ReturnType<InstanceType<typeof ReverbDspKernel>['getTelemetrySnapshot']>;
  stoppedEarly: boolean;
  adaptiveReason: string;
} {
  const sr = config.sampleRate;
  const blockSize = config.blockSize ?? 256;
  const ac = config.adaptiveCapture!;
  const maxDur = Math.max(ac.initialDurationSec, Math.min(60, ac.maxDurationSec));
  const maxSamples = Math.max(256, Math.round(maxDur * sr));
  const initialSamples = Math.min(maxSamples, Math.max(256, Math.round(ac.initialDurationSec * sr)));
  const minObsSamples = Math.min(maxSamples, Math.max(256, Math.round(ac.minObservationSec * sr)));
  const winSamples = Math.max(blockSize, Math.round((ac.windowSec || 0.5) * sr));
  const thresholdLinear = Math.pow(10, (ac.residualEnergyDbThreshold ?? -65) / 10);

  const exc = generateStereoExcitation(config.excitation, channelMode, sr, maxSamples);

  const kernel = new ReverbDspKernel({
    sampleRate: sr,
    memoryProfile: config.memoryProfile,
    telemetryMode: 'offline',
    enableParamSmoothing: false,
  });
  kernel.setGraph(graph, sr, { resetState: true });

  const fullOutL = new Float32Array(maxSamples);
  const fullOutR = new Float32Array(maxSamples);

  let peakWindowEnergy = 0;
  let currentWindowEnergy = 0;
  let currentWindowCount = 0;
  let consecutiveQuietWindows = 0;
  let capturedSamples = maxSamples;
  let stoppedEarly = false;
  let adaptiveReason = `Reached max adaptive duration (${maxDur.toFixed(1)}s).`;

  for (let offset = 0; offset < maxSamples; offset += blockSize) {
    if (signal?.aborted) {
      throw new DOMException('Acoustic analysis cancelled', 'AbortError');
    }
    const count = Math.min(blockSize, maxSamples - offset);
    const subL = fullOutL.subarray(offset, offset + count);
    const subR = fullOutR.subarray(offset, offset + count);
    kernel.processBlock(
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
      const elapsed = offset + count;
      // Require BOTH initialDurationSec (or minObservationSec) AND having observed non-zero energy
      // so long pre-delays or sparse initial reflections never trigger premature stop!
      if (elapsed >= Math.max(initialSamples, minObsSamples)) {
        if (peakWindowEnergy > 1e-18 && currentWindowEnergy <= peakWindowEnergy * thresholdLinear) {
          consecutiveQuietWindows++;
          if (consecutiveQuietWindows >= 2) {
            capturedSamples = elapsed;
            stoppedEarly = true;
            adaptiveReason = `Tail decayed below ${ac.residualEnergyDbThreshold} dB for 2 consecutive ${(ac.windowSec || 0.5).toFixed(2)}s windows at ${(elapsed / sr).toFixed(2)}s.`;
            break;
          }
        } else {
          consecutiveQuietWindows = 0;
        }
      }
      currentWindowEnergy = 0;
      currentWindowCount = 0;
      if (onProgress) onProgress(Math.min(1, elapsed / maxSamples));
    }
  }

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

  return {
    outL,
    outR,
    peakL,
    peakR,
    faultCount: kernel.totalFaultCount,
    nonFiniteDetected,
    bufferLimitEvents: kernel.getBufferLimitDiagnostics(),
    telemetry: kernel.getTelemetrySnapshot(),
    stoppedEarly,
    adaptiveReason,
  };
}

export function renderNormalizedGraphOffline(
  normalizedGraph: DspGraph,
  diagnostics: OfflineRenderResult['diagnostics'],
  config: AnalysisConfig,
  callbacks: OfflineRenderCallbacks = {},
): OfflineRenderResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const sr = config.sampleRate;
  const blockSize = config.blockSize ?? 256;
  const graph = applyLimiterModeToGraph(normalizedGraph, config.limiterMode);

  if (config.channelMode === 'stereo-matrix') {
    const totalSamples = Math.max(256, Math.round(config.durationSec * sr));
    const { signal: monoExc } = generateMonoExcitation(config.excitation, sr, totalSamples);
    const zeros = new Float32Array(totalSamples);

    // Pass 1: Excite Left input only -> outputs hLL (L) and hRL (R)
    const passL = renderSinglePass(
      graph,
      monoExc,
      zeros,
      sr,
      blockSize,
      config.memoryProfile,
      (f) => callbacks.onProgress?.({ phase: 'rendering', progress: f * 0.45, message: 'Rendering L -> (hLL, hRL)...' }),
      callbacks.signal,
    );

    // Pass 2: Excite Right input only -> outputs hLR (L) and hRR (R)
    const passR = renderSinglePass(
      graph,
      zeros,
      monoExc,
      sr,
      blockSize,
      config.memoryProfile,
      (f) => callbacks.onProgress?.({ phase: 'rendering', progress: 0.45 + f * 0.45, message: 'Rendering R -> (hLR, hRR)...' }),
      callbacks.signal,
    );

    // Combined dual-mono view for primary L/R curves (exact superposition for LTI, reference render for display)
    const channelL = new Float32Array(totalSamples);
    const channelR = new Float32Array(totalSamples);
    let peakL = 0;
    let peakR = 0;
    for (let i = 0; i < totalSamples; i++) {
      const vL = passL.outL[i] + passR.outL[i];
      const vR = passL.outR[i] + passR.outR[i];
      channelL[i] = vL;
      channelR[i] = vR;
      if (Math.abs(vL) > peakL) peakL = Math.abs(vL);
      if (Math.abs(vR) > peakR) peakR = Math.abs(vR);
    }

    const transferMatrix: StereoTransferMatrix = {
      hLL: passL.outL,
      hRL: passL.outR,
      hLR: passR.outL,
      hRR: passR.outR,
      sampleRate: sr,
      convention: 'output_input',
    };

    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      channelL,
      channelR,
      transferMatrix,
      sampleRate: sr,
      durationSec: totalSamples / sr,
      totalSamples,
      adaptiveStoppedEarly: false,
      peakL,
      peakR,
      faultCount: passL.faultCount + passR.faultCount,
      nonFiniteDetected: passL.nonFiniteDetected || passR.nonFiniteDetected,
      bufferLimitEvents: [...passL.bufferLimitEvents, ...passR.bufferLimitEvents],
      telemetry: passL.telemetry,
      diagnostics,
      graph,
      renderTimeMs: t1 - t0,
    };
  }

  // Standard channel modes: 'left' | 'right' | 'dual-mono'
  if (config.adaptiveCapture?.enabled) {
    const res = renderAdaptivePass(
      graph,
      config,
      config.channelMode,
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
      adaptiveStoppedEarly: res.stoppedEarly,
      adaptiveReason: res.adaptiveReason,
      peakL: res.peakL,
      peakR: res.peakR,
      faultCount: res.faultCount,
      nonFiniteDetected: res.nonFiniteDetected,
      bufferLimitEvents: res.bufferLimitEvents,
      telemetry: res.telemetry,
      diagnostics,
      graph,
      renderTimeMs: t1 - t0,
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
    adaptiveStoppedEarly: false,
    peakL: res.peakL,
    peakR: res.peakR,
    faultCount: res.faultCount,
    nonFiniteDetected: res.nonFiniteDetected,
    bufferLimitEvents: res.bufferLimitEvents,
    telemetry: res.telemetry,
    diagnostics,
    graph,
    renderTimeMs: t1 - t0,
  };
}

export function renderVisualGraphOffline(
  input: VisualGraphInput,
  config: AnalysisConfig,
  callbacks: OfflineRenderCallbacks = {},
): OfflineRenderResult {
  const normalized = normalizeDspGraph(input.nodes, input.edges, input.macros ?? {});
  if (normalized.hasErrors) {
    const errMsgs = normalized.diagnostics
      .filter((d) => d.severity === 'ERROR')
      .map((d) => d.message)
      .join('; ');
    throw new Error(`Cannot analyze invalid DSP graph: ${errMsgs}`);
  }
  return renderNormalizedGraphOffline(normalized.graph, normalized.diagnostics, config, callbacks);
}

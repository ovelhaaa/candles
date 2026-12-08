/**
 * Acoustic Analysis High-Level Orchestrator — Candles M1.3
 *
 * Unified entry point for headless tests, report generators, and browser Web Worker.
 * Runs deterministic offline rendering on the shared ReverbDspKernel and computes all
 * requested acoustic metrics with full provenance and non-fatal warning aggregation.
 */

import { DspDiagnostic, DspGraph } from '../contract/types';
import { normalizeDspGraph } from '../graph/normalizeGraph';
import { analyzeOctaveBands } from './decay/octaveBands';
import { analyzeSchroederDecay } from './decay/schroeder';
import { analyzeEchoDensity } from './density/echoDensity';
import { classifyDspSystem } from './diagnostics/systemClassifier';
import { OfflineRenderCallbacks, renderNormalizedGraphOffline } from './render/offlineRenderer';
import { analyzeSpectrumAndStft } from './spectral/spectralAnalysis';
import { analyzeStereoResponse } from './stereo/stereoAnalysis';
import { computeDspGraphSignature } from './comparison/snapshots';
import {
  AnalysisConfig,
  AnalysisResult,
  DEFAULT_ANALYSIS_CONFIG,
  VisualGraphInput,
} from './types';

export * from './types';
export * from './excitations/excitations';
export * from './diagnostics/systemClassifier';
export * from './render/offlineRenderer';
export * from './decay/schroeder';
export * from './decay/octaveBands';
export * from './density/echoDensity';
export * from './stereo/stereoAnalysis';
export * from './spectral/fft';
export * from './spectral/spectralAnalysis';
export * from './comparison/snapshots';
export * from './comparison/abCompare';
export * from './export/exporters';

const RUNTIME_VERSION = 'candles-m1.3.0';

let analysisCounter = 0;

export function runAcousticAnalysisOnNormalizedGraph(
  graph: DspGraph,
  diagnostics: DspDiagnostic[],
  partialConfig: Partial<AnalysisConfig> = {},
  callbacks: OfflineRenderCallbacks & { presetName?: string } = {},
): AnalysisResult {
  const tStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const config: AnalysisConfig = {
    ...DEFAULT_ANALYSIS_CONFIG,
    ...partialConfig,
    excitation: {
      ...DEFAULT_ANALYSIS_CONFIG.excitation,
      ...(partialConfig.excitation ?? {}),
    },
    adaptiveCapture: partialConfig.adaptiveCapture
      ? { ...DEFAULT_ANALYSIS_CONFIG.adaptiveCapture!, ...partialConfig.adaptiveCapture }
      : DEFAULT_ANALYSIS_CONFIG.adaptiveCapture,
  };

  const render = renderNormalizedGraphOffline(graph, diagnostics, config, callbacks);
  if (callbacks.signal?.aborted) {
    throw new DOMException('Acoustic analysis cancelled', 'AbortError');
  }

  callbacks.onProgress?.({ phase: 'metrics', progress: 0.88, message: 'Classifying system & Schroeder decay...' });
  const system = classifyDspSystem(render.graph, render.sampleRate, Boolean(config.runEmpiricalProbes));
  const decayL = analyzeSchroederDecay(render.channelL, render.sampleRate);
  const decayR = analyzeSchroederDecay(render.channelR, render.sampleRate);

  callbacks.onProgress?.({ phase: 'metrics', progress: 0.92, message: 'Computing octave-band RT60 & stereo...' });
  const octaveBandsL =
    config.computeOctaveBands !== false
      ? analyzeOctaveBands(render.channelL, render.sampleRate)
      : undefined;
  const octaveBandsR =
    config.computeOctaveBands !== false
      ? analyzeOctaveBands(render.channelR, render.sampleRate)
      : undefined;

  const stereo = analyzeStereoResponse(
    render.channelL,
    render.channelR,
    render.sampleRate,
    render.transferMatrix,
  );

  callbacks.onProgress?.({ phase: 'metrics', progress: 0.96, message: 'Computing echo density & FFT/STFT...' });
  const echoDensityL =
    config.computeEchoDensity !== false
      ? analyzeEchoDensity(render.channelL, render.sampleRate, {
          windowMs: config.echoDensityWindowMs,
          mixingThreshold: config.mixingThreshold,
          mixingPersistenceMs: config.mixingPersistenceMs,
        })
      : undefined;
  const echoDensityR =
    config.computeEchoDensity !== false
      ? analyzeEchoDensity(render.channelR, render.sampleRate, {
          windowMs: config.echoDensityWindowMs,
          mixingThreshold: config.mixingThreshold,
          mixingPersistenceMs: config.mixingPersistenceMs,
        })
      : undefined;

  const spectral =
    config.computeSpectral !== false
      ? analyzeSpectrumAndStft(render.channelL, render.channelR, render.sampleRate, {
          stftFftSize: config.stftFftSize,
          stftHopSize: config.stftHopSize,
          systemClass: system.classification,
          excitationKind: config.excitation.kind,
          excitationAmplitude: config.excitation.amplitude,
        })
      : undefined;

  const warnings: string[] = [
    ...system.interpretationWarnings,
    ...decayL.warnings,
    ...stereo.warnings,
    ...(spectral?.warnings ?? []),
  ];
  if (render.faultCount > 0) {
    warnings.push(`DSP runtime recorded ${render.faultCount} numerical safety fault(s) during capture.`);
  }
  if (render.bufferLimitEvents.length > 0) {
    const totalHits = render.bufferLimitEvents.reduce((s, e) => s + e.hitCount, 0);
    warnings.push(
      `Delay buffer capacity reached on ${render.bufferLimitEvents.length} node(s) (${totalHits} sample clamp hits).`,
    );
  }
  if (config.excitation.kind === 'logSineSweep') {
    warnings.push(
      'Logarithmic sine sweep is an experimental excitation probe; full inverse-filter deconvolution is not claimed.',
    );
  }

  const tEnd = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const id = `an_${Date.now().toString(36)}_${(++analysisCounter).toString(36)}`;
  const graphSignature = computeDspGraphSignature(render.graph);

  callbacks.onProgress?.({ phase: 'metrics', progress: 1, message: 'Complete' });

  return {
    id,
    provenance: {
      timestampIso: new Date().toISOString(),
      runtimeVersion: RUNTIME_VERSION,
      temporalSemantics: 'legacy_jacobi_1sample',
      graphSignature,
      presetName: callbacks.presetName,
      config,
      computeTimeMs: Number((tEnd - tStart).toFixed(2)),
    },
    system,
    render,
    decayL,
    decayR,
    octaveBandsL,
    octaveBandsR,
    echoDensityL,
    echoDensityR,
    stereo,
    spectral,
    warnings: Array.from(new Set(warnings)),
  };
}

export function runAcousticAnalysis(
  input: VisualGraphInput,
  partialConfig: Partial<AnalysisConfig> = {},
  callbacks: OfflineRenderCallbacks = {},
): AnalysisResult {
  const normalized = normalizeDspGraph(input.nodes, input.edges, input.macros ?? {});
  if (normalized.hasErrors) {
    const errMsgs = normalized.diagnostics
      .filter((d) => d.severity === 'ERROR')
      .map((d) => d.message)
      .join('; ');
    throw new Error(`Cannot analyze invalid DSP graph: ${errMsgs}`);
  }
  return runAcousticAnalysisOnNormalizedGraph(normalized.graph, normalized.diagnostics, partialConfig, {
    ...callbacks,
    presetName: input.presetName,
  });
}

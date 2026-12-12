/**
 * Acoustic Analysis High-Level Orchestrator — Candles M1.3.1 (Acoustic Integrity & Release Qualification)
 *
 * Unified entry point for headless tests, report generators, and browser Web Worker.
 * Enforces centralized config validation & memory budget checks, runs deterministic offline
 * rendering on the shared ReverbDspKernel, and computes all requested acoustic metrics with
 * full provenance, measurementValidity propagation, and non-fatal warning aggregation.
 */

import { DspDiagnostic, DspGraph } from '../contract/types';
import { normalizeDspGraph } from '../graph/normalizeGraph';
import { analyzeOctaveBands } from './decay/octaveBands';
import { analyzeSchroederDecay } from './decay/schroeder';
import { analyzeEchoDensity } from './density/echoDensity';
import { classifyDspSystem } from './diagnostics/systemClassifier';
import { getExcitationTimingInfo } from './excitations/excitations';
import { OfflineRenderCallbacks, renderNormalizedGraphOffline } from './render/offlineRenderer';
import { analyzeSpectrumAndStft } from './spectral/spectralAnalysis';
import { analyzeStereoResponse } from './stereo/stereoAnalysis';
import { computeDspGraphSignature } from './comparison/snapshots';
import { assertValidAnalysisConfig } from './validation/configValidator';
import {
  ACOUSTIC_METRICS_VERSION,
  ANALYSIS_RUNTIME_VERSION,
  AnalysisConfig,
  AnalysisResult,
  DEFAULT_ANALYSIS_CONFIG,
  MeasurementValidity,
  VisualGraphInput,
} from './types';

export * from './types';
export * from './validation/configValidator';
export * from './excitations/excitations';
export * from './diagnostics/systemClassifier';
export * from './render/offlineRenderer';
export * from './render/analysisClient';
export * from './decay/schroeder';
export * from './decay/octaveBands';
export * from './density/echoDensity';
export * from './stereo/stereoAnalysis';
export * from './spectral/fft';
export * from './spectral/spectralAnalysis';
export * from './comparison/snapshots';
export * from './comparison/abCompare';
export * from './comparison/semanticsCompare';
export * from './export/exporters';
export * from './calibration';

const TEMPORAL_SEMANTICS = 'legacy_jacobi_1sample';

let analysisCounter = 0;

function worstValidity(a: MeasurementValidity, b: MeasurementValidity): MeasurementValidity {
  if (a === 'invalid' || b === 'invalid') return 'invalid';
  if (a === 'valid_with_caveats' || b === 'valid_with_caveats') return 'valid_with_caveats';
  return 'valid';
}

export function computeAcousticMetricsFromRender(
  render: import('./types').OfflineRenderResult,
  config: AnalysisConfig,
  callbacks: OfflineRenderCallbacks & { presetName?: string; tStart?: number; extraWarnings?: string[] } = {},
): AnalysisResult {
  const tStart = callbacks.tStart ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());
  if (callbacks.signal?.aborted) {
    throw new DOMException('Acoustic analysis cancelled', 'AbortError');
  }

  callbacks.onProgress?.({ phase: 'metrics', progress: 0.88, message: 'Classifying system & Schroeder decay...' });
  const temporalSemantics = render.executionMetadata.temporalSemantics ?? TEMPORAL_SEMANTICS;
  const system = classifyDspSystem(
    render.graph,
    render.sampleRate,
    Boolean(config.runEmpiricalProbes),
    temporalSemantics,
  );
  const timing = getExcitationTimingInfo(config.excitation, render.sampleRate, render.totalSamples);

  const totalBufferLimitHits = render.bufferLimitEvents.reduce((s, e) => s + e.hitCount, 0);
  const internalBufferResidualEnergy = render.adaptiveDiagnostics?.finalInternalBufferEnergy;

  let renderValidity: MeasurementValidity = 'valid';
  const renderValidityReasons: string[] = [];

  if (render.nonFiniteDetected || render.recoveryCount > 0) {
    renderValidity = 'invalid';
    renderValidityReasons.push(
      `DSP runtime recorded non-finite output or numerical recovery (nonFinite=${render.nonFiniteDetected}, recoveries=${render.recoveryCount}, faults=${render.faultCount}).`,
    );
  } else if (render.faultCount > 0) {
    renderValidity = worstValidity(renderValidity, 'valid_with_caveats');
    renderValidityReasons.push(
      `DSP runtime recorded ${render.faultCount} numerical safety fault(s) during capture.`,
    );
  }

  if (totalBufferLimitHits > 0) {
    renderValidity = worstValidity(renderValidity, 'valid_with_caveats');
    renderValidityReasons.push(
      `Delay buffer capacity reached on ${render.bufferLimitEvents.length} node(s) (${totalBufferLimitHits} sample clamp hits).`,
    );
  }

  if (render.adaptiveDiagnostics?.earlyStopDisabledReason) {
    renderValidity = worstValidity(renderValidity, 'valid_with_caveats');
    renderValidityReasons.push(render.adaptiveDiagnostics.earlyStopDisabledReason);
  }

  if (system.classification === 'LTV' || system.classification === 'NONLINEAR' || system.classification === 'UNKNOWN') {
    renderValidity = worstValidity(renderValidity, 'valid_with_caveats');
    renderValidityReasons.push(
      `System classified as ${system.classification}: metrics reflect this specific excitation and initial state rather than a universal LTI impulse response.`,
    );
  }

  const schroederOpts = {
    excitationKind: config.excitation.kind,
    excitationActiveSamples: timing.activeSamples,
    excitationIsContinuous: timing.isContinuous,
    internalBufferResidualEnergy,
    runtimeFaultCount: render.faultCount,
    runtimeNonFiniteDetected: render.nonFiniteDetected,
    runtimeRecoveryCount: render.recoveryCount,
    bufferLimitHitCount: totalBufferLimitHits,
  };

  const decayL = analyzeSchroederDecay(render.channelL, render.sampleRate, schroederOpts);
  const decayR = analyzeSchroederDecay(render.channelR, render.sampleRate, schroederOpts);

  if (callbacks.signal?.aborted) {
    throw new DOMException('Acoustic analysis cancelled', 'AbortError');
  }

  callbacks.onProgress?.({ phase: 'metrics', progress: 0.92, message: 'Computing octave-band RT60 & stereo...' });
  const octaveBandsL =
    config.computeOctaveBands !== false
      ? analyzeOctaveBands(render.channelL, render.sampleRate, {
          excitationKind: config.excitation.kind,
          excitationActiveSamples: timing.activeSamples,
          excitationIsContinuous: timing.isContinuous,
          measurementValidity: worstValidity(renderValidity, decayL.measurementValidity),
          validityReasons: [...renderValidityReasons, ...decayL.validityReasons],
        })
      : undefined;
  const octaveBandsR =
    config.computeOctaveBands !== false
      ? analyzeOctaveBands(render.channelR, render.sampleRate, {
          excitationKind: config.excitation.kind,
          excitationActiveSamples: timing.activeSamples,
          excitationIsContinuous: timing.isContinuous,
          measurementValidity: worstValidity(renderValidity, decayR.measurementValidity),
          validityReasons: [...renderValidityReasons, ...decayR.validityReasons],
        })
      : undefined;

  const stereo = analyzeStereoResponse(
    render.channelL,
    render.channelR,
    render.sampleRate,
    render.transferMatrix,
    {
      primaryResponseMethod: render.primaryResponseMethod,
      measurementValidity: renderValidity,
      validityReasons: renderValidityReasons,
    },
  );

  if (callbacks.signal?.aborted) {
    throw new DOMException('Acoustic analysis cancelled', 'AbortError');
  }

  callbacks.onProgress?.({ phase: 'metrics', progress: 0.96, message: 'Computing echo density & FFT/STFT...' });
  const echoDensityL =
    config.computeEchoDensity !== false
      ? analyzeEchoDensity(render.channelL, render.sampleRate, {
          windowMs: config.echoDensityWindowMs,
          mixingThreshold: config.mixingThreshold,
          mixingPersistenceMs: config.mixingPersistenceMs,
          measurementValidity: renderValidity,
          validityReasons: renderValidityReasons,
        })
      : undefined;
  const echoDensityR =
    config.computeEchoDensity !== false
      ? analyzeEchoDensity(render.channelR, render.sampleRate, {
          windowMs: config.echoDensityWindowMs,
          mixingThreshold: config.mixingThreshold,
          mixingPersistenceMs: config.mixingPersistenceMs,
          measurementValidity: renderValidity,
          validityReasons: renderValidityReasons,
        })
      : undefined;

  const spectral =
    config.computeSpectral !== false
      ? analyzeSpectrumAndStft(render.channelL, render.channelR, render.sampleRate, {
          spectralMode: config.spectralMode,
          spectralRegion: config.spectralRegion,
          maxGlobalFftSize: config.maxGlobalFftSize,
          spectrogramChannel: config.spectrogramChannel,
          stftFftSize: config.stftFftSize,
          stftHopSize: config.stftHopSize,
          systemClass: system.classification,
          excitationKind: config.excitation.kind,
          excitationAmplitude: config.excitation.amplitude,
          measurementValidity: renderValidity,
          validityReasons: renderValidityReasons,
        })
      : undefined;

  let overallValidity: MeasurementValidity = renderValidity;
  overallValidity = worstValidity(overallValidity, decayL.measurementValidity);
  overallValidity = worstValidity(overallValidity, decayR.measurementValidity);
  overallValidity = worstValidity(overallValidity, stereo.measurementValidity);
  if (spectral) overallValidity = worstValidity(overallValidity, spectral.measurementValidity);
  if (octaveBandsL) overallValidity = worstValidity(overallValidity, octaveBandsL.measurementValidity);

  const validityReasons = Array.from(
    new Set([
      ...renderValidityReasons,
      ...decayL.validityReasons,
      ...decayR.validityReasons,
      ...stereo.validityReasons,
      ...(spectral?.validityReasons ?? []),
    ]),
  );

  const warnings: string[] = [
    ...system.interpretationWarnings,
    ...decayL.warnings,
    ...stereo.warnings,
    ...(spectral?.warnings ?? []),
    ...(callbacks.extraWarnings ?? []),
  ];
  if (render.faultCount > 0) {
    warnings.push(`DSP runtime recorded ${render.faultCount} numerical safety fault(s) during capture.`);
  }
  if (render.bufferLimitEvents.length > 0) {
    warnings.push(
      `Delay buffer capacity reached on ${render.bufferLimitEvents.length} node(s) (${totalBufferLimitHits} sample clamp hits).`,
    );
  }
  if (render.adaptiveDiagnostics?.earlyStopDisabledReason) {
    warnings.push(render.adaptiveDiagnostics.earlyStopDisabledReason);
  }
  if (config.excitation.kind === 'logSineSweep') {
    warnings.push(
      'Logarithmic sine sweep is an experimental excitation probe; full inverse-filter deconvolution is not claimed.',
    );
  }

  const tEnd = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const id = `an_${Date.now().toString(36)}_${(++analysisCounter).toString(36)}`;
  const graphSignature = computeDspGraphSignature(render.graph, temporalSemantics);

  callbacks.onProgress?.({ phase: 'metrics', progress: 1, message: 'Complete' });

  return {
    id,
    provenance: {
      timestampIso: new Date().toISOString(),
      runtimeVersion: ANALYSIS_RUNTIME_VERSION,
      acousticMetricsVersion: ACOUSTIC_METRICS_VERSION,
      dspContractVersion: render.graph.schemaVersion,
      temporalSemantics,
      compilerVersion: render.executionMetadata.compilerVersion,
      executorVersion: render.executionMetadata.executorVersion,
      irSchemaVersion: render.executionMetadata.irSchemaVersion,
      compilationSignature: render.executionMetadata.compilationSignature,
      scheduleSignature: render.executionMetadata.scheduleSignature,
      conservativeCausality: render.executionMetadata.conservativeCausality,
      interpolationMode: 'linear',
      precisionPolicy: 'float32_audio_float64_accum',
      graphSignature,
      presetName: callbacks.presetName,
      config,
      computeTimeMs: Number((tEnd - tStart).toFixed(2)),
      primaryResponseMethod: render.primaryResponseMethod,
      renderPassCount: render.renderPassCount,
    },
    measurementValidity: overallValidity,
    validityReasons,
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

export function runAcousticAnalysisOnNormalizedGraph(
  graph: DspGraph,
  diagnostics: DspDiagnostic[],
  partialConfig: Partial<AnalysisConfig> = {},
  callbacks: OfflineRenderCallbacks & { presetName?: string } = {},
): AnalysisResult {
  const tStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const mergedConfig: AnalysisConfig = {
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

  // M1.3.1-G / M2.1.0-A: Centralized schema & combined DSP+analysis memory budget validation before allocation
  const config = assertValidAnalysisConfig(mergedConfig, { graph });

  const render = renderNormalizedGraphOffline(graph, diagnostics, config, callbacks);
  return computeAcousticMetricsFromRender(render, config, { ...callbacks, tStart });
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

/**
 * Acoustic Analysis Core Types — Candles M1.3.1 (Acoustic Integrity & Release Qualification)
 *
 * Explicit, versioned types for deterministic offline acoustic characterization,
 * conservative system classification, Schroeder decay estimation with provenance/validity,
 * octave-band RT60, Abel-Huang echo density, stereo transfer matrices, full-IR FFT &
 * multichannel STFT spectral analysis, reproducible versioned snapshots, and A/B comparisons.
 */

import { TemporalSemantics } from '../compiler/contract/temporalSemantics';
import { GraphIR } from '../compiler';
import { DspDiagnostic, DspGraph, MacroDefLike, RuntimeFault, VisualEdgeLike, VisualNodeLike } from '../contract/types';
import { DelayInterpolationMode } from '../primitives/interpolation';
import { MemoryProfile } from '../memory/bufferPolicy';
import { KernelBufferLimitEvent, KernelNodeTelemetry } from '../runtime/reverbKernel.js';

export const ANALYSIS_RUNTIME_VERSION = 'candles-m2.3';
export const ACOUSTIC_METRICS_VERSION = 'm1.3.1';
export const ANALYSIS_SNAPSHOT_VERSION = 2 as const;

export type SnapshotRerunMode = 'reexecute_original_ir' | 'recompile_historical_graph';

export type ExcitationKind =
  | 'unitImpulse'
  | 'scaledImpulse'
  | 'sine'
  | 'toneBurst'
  | 'whiteNoise'
  | 'noiseBurstSilence'
  | 'pinkNoise'
  | 'logSineSweep'
  | 'multitone';

export type AnalysisChannelMode = 'left' | 'right' | 'dual-mono' | 'stereo-matrix';

export type LimiterAnalysisMode = 'off' | 'on' | 'preset';

export type SystemClass = 'LTI' | 'LTV' | 'NONLINEAR' | 'UNKNOWN';

export type SpectralMode = 'full' | 'region' | 'preview';

export type SpectrogramChannelMode = 'combinedEnergy' | 'left' | 'right' | 'mid' | 'side';

export type MeasurementValidity = 'valid' | 'valid_with_caveats' | 'invalid';

export interface SpectralRegionConfig {
  startSec: number;
  endSec: number;
}

export interface ExcitationConfig {
  kind: ExcitationKind;
  amplitude: number; // default 1.0 (or 0.5 for burst/noise)
  frequencyHz?: number; // for sine / toneBurst
  startFreqHz?: number; // for logSineSweep
  endFreqHz?: number; // for logSineSweep
  frequenciesHz?: number[]; // for multitone
  activeDurationSec?: number; // for toneBurst / noiseBurstSilence / logSineSweep
  fadeInMs?: number;
  fadeOutMs?: number;
  seed?: number; // deterministic PRNG seed for noise signals
}

export interface AdaptiveCaptureConfig {
  enabled: boolean;
  initialDurationSec: number; // e.g. 5
  maxDurationSec: number; // e.g. 30 or 60
  minObservationSec: number; // minimum time before allowing early stop (handles pre-delay)
  residualEnergyDbThreshold: number; // e.g. -65 dB relative to peak window energy
  windowSec: number; // observation window for tail decay check (default 0.5s)
}

export interface AnalysisConfig {
  sampleRate: number;
  durationSec: number;
  blockSize?: number;
  channelMode: AnalysisChannelMode;
  limiterMode: LimiterAnalysisMode;
  memoryProfile: MemoryProfile;
  excitation: ExcitationConfig;
  adaptiveCapture?: AdaptiveCaptureConfig;
  /** Whether to run optional empirical LTI/LTV/nonlinear probes (adds small extra render time) */
  runEmpiricalProbes?: boolean;
  /** Compute full octave-band RT60 (default true) */
  computeOctaveBands?: boolean;
  /** Compute Abel & Huang normalized echo density + mixing time (default true) */
  computeEchoDensity?: boolean;
  /** Compute FFT magnitude spectrum + STFT spectrogram (default true) */
  computeSpectral?: boolean;
  /** Spectral analysis coverage mode: 'full' (entire IR, default), 'region', or 'preview' */
  spectralMode?: SpectralMode;
  /** Optional explicit region [startSec, endSec] when spectralMode === 'region' */
  spectralRegion?: SpectralRegionConfig;
  /** Optional explicit max global FFT size (power of 2, bounded by validator) */
  maxGlobalFftSize?: number;
  /** Spectrogram channel representation (default 'combinedEnergy', never cancels L = -R) */
  spectrogramChannel?: SpectrogramChannelMode;
  /** Echo density window duration in ms (default 20 ms) */
  echoDensityWindowMs?: number;
  /** Echo density mixing threshold (default 0.9) */
  mixingThreshold?: number;
  /** Echo density persistence duration above threshold in ms (default 20 ms) */
  mixingPersistenceMs?: number;
  /** STFT FFT size (power of 2, default 2048) */
  stftFftSize?: number;
  /** STFT hop size (default 512) */
  stftHopSize?: number;
  /** Temporal execution semantics (default 'legacy_jacobi_1sample'; 'causal_topological_v1' for M2.2 headless causal engine) */
  temporalSemantics?: TemporalSemantics;
  /** Optional M2.2 conservative causality compilation flag (only applies when temporalSemantics === 'causal_topological_v1') */
  conservativeCausality?: boolean;
}

export const DEFAULT_ANALYSIS_CONFIG: AnalysisConfig = {
  sampleRate: 48000,
  durationSec: 5.0,
  blockSize: 256,
  channelMode: 'dual-mono',
  limiterMode: 'off',
  memoryProfile: 'flexible',
  excitation: {
    kind: 'unitImpulse',
    amplitude: 1.0,
    seed: 1337,
  },
  adaptiveCapture: {
    enabled: false,
    initialDurationSec: 5.0,
    maxDurationSec: 30.0,
    minObservationSec: 1.5,
    residualEnergyDbThreshold: -65,
    windowSec: 0.5,
  },
  runEmpiricalProbes: false,
  computeOctaveBands: true,
  computeEchoDensity: true,
  computeSpectral: true,
  spectralMode: 'full',
  spectrogramChannel: 'combinedEnergy',
  echoDensityWindowMs: 20,
  mixingThreshold: 0.9,
  mixingPersistenceMs: 20,
  stftFftSize: 2048,
  stftHopSize: 512,
  temporalSemantics: 'legacy_jacobi_1sample',
  conservativeCausality: false,
};

export interface EmpiricalProbeResult {
  ran: boolean;
  repeatabilityMaxDiff: number;
  isDeterministic: boolean;
  zeroInputMaxAbs: number;
  zeroInputPassed: boolean;
  homogeneityMaxRelError: number;
  homogeneityPassed: boolean;
  additivityMaxRelError: number;
  additivityPassed: boolean;
  amplitudeSensitivityDiff: number;
  timeShiftMaxRelError: number;
  timeShiftPassed: boolean;
  /**
   * Empirical falsification result only: finite probes can falsify LTI/LTV (proving NONLINEAR or LTV),
   * but passing finite probes NEVER mathematically proves a system is universally LTI.
   */
  inferredClass: SystemClass;
  falsifiedLti: boolean;
  falsifiedLinearity: boolean;
  falsifiedTimeInvariance: boolean;
  notes: string[];
}

export interface SystemClassification {
  classification: SystemClass;
  staticClassification: SystemClass;
  isLinear: boolean | null;
  isTimeInvariant: boolean | null;
  hasAffineOffset: boolean;
  hasAutonomousSources: boolean;
  reasons: string[];
  activeNonLinearNodes: string[];
  activeTimeVaryingNodes: string[];
  activeAffineNodes: string[];
  activeAutonomousNodes: string[];
  audioDerivedCvNodes: string[];
  unknownNodes: string[];
  bypassedOrDisconnectedIgnored: string[];
  limiterEffectiveActive: boolean;
  /** Warnings explaining metric interpretation caveats for LTV/NONLINEAR/UNKNOWN systems */
  interpretationWarnings: string[];
  empiricalProbes?: EmpiricalProbeResult;
}

/**
 * Full 2x2 stereo impulse/excitation transfer matrix or individual channel-excitation captures.
 * Convention: first index = OUTPUT channel, second index = INPUT channel:
 *   - hLL: output L when exciting input L only
 *   - hRL: output R when exciting input L only (L -> R crosstalk)
 *   - hLR: output L when exciting input R only (R -> L crosstalk)
 *   - hRR: output R when exciting input R only
 */
export interface StereoTransferMatrix {
  hLL: Float32Array;
  hLR: Float32Array;
  hRL: Float32Array;
  hRR: Float32Array;
  sampleRate: number;
  convention: 'output_input';
  /** Honest scientific label: only LTI systems yield a universal linear transfer matrix */
  interpretation:
    | 'lti_transfer_matrix'
    | 'ltv_channel_captures'
    | 'nonlinear_channel_captures'
    | 'unknown_channel_captures';
  isLinearSuperpositionValid: boolean;
  primaryResponseMethod: 'simultaneous_capture' | 'lti_superposition';
  /** When simultaneous capture + L/R captures are executed, records max |y_sim - (y_L + y_R)| */
  superpositionDifferencePeak?: number;
  superpositionDifferenceRel?: number;
}

export interface StereoRenderPassSummary {
  passName: 'single' | 'simultaneous' | 'left_only' | 'right_only';
  peakL: number;
  peakR: number;
  faultCount: number;
  nonFiniteDetected: boolean;
  recoveryCount: number;
  bufferLimitHitCount: number;
}

export interface AdaptiveCaptureDiagnostics {
  requested: boolean;
  earlyStopAllowed: boolean;
  earlyStopDisabledReason?: string;
  stoppedEarly: boolean;
  stopReason: string;
  excitationActiveSamples: number;
  excitationEndSec: number;
  staticMinDelayBoundSec: number;
  effectiveMinObservationSec: number;
  internalBufferEnergyChecked: boolean;
  finalInternalBufferEnergy: number;
  finalOutputWindowEnergy: number;
  peakOutputWindowEnergy: number;
  capturedDurationSec: number;
  maxDurationSec: number;
}

export interface RenderExecutionMetadata {
  seed: number;
  limiterMode: LimiterAnalysisMode;
  memoryProfile: MemoryProfile;
  blockSize: number;
  initialState: 'zeroed_deterministic';
  temporalSemantics: TemporalSemantics;
  compilerVersion?: string;
  executorVersion?: string;
  irSchemaVersion?: number;
  compilationSignature?: string;
  scheduleSignature?: string;
  conservativeCausality?: boolean;
}

export interface OfflineRenderResult {
  channelL: Float32Array;
  channelR: Float32Array;
  transferMatrix?: StereoTransferMatrix;
  sampleRate: number;
  durationSec: number;
  totalSamples: number;
  primaryResponseMethod: 'single_pass' | 'simultaneous_capture' | 'lti_superposition';
  renderPassCount: number;
  passSummaries: StereoRenderPassSummary[];
  adaptiveStoppedEarly: boolean;
  adaptiveReason?: string;
  adaptiveDiagnostics?: AdaptiveCaptureDiagnostics;
  peakL: number;
  peakR: number;
  faultCount: number;
  nonFiniteDetected: boolean;
  recoveryCount: number;
  runtimeFaults: RuntimeFault[];
  bufferLimitEvents: KernelBufferLimitEvent[];
  telemetry: Record<string, KernelNodeTelemetry>;
  diagnostics: DspDiagnostic[];
  graph: DspGraph;
  /** Present when rendered under `causal_topological_v1`: exact compiled GraphIR v2 executed */
  compiledIR?: GraphIR;
  renderTimeMs: number;
  executionMetadata: RenderExecutionMetadata;
}

export interface DecayMetric {
  label: 'EDT' | 'T20' | 'T30';
  valueSec: number | null;
  slopeDbPerSecond: number | null;
  interceptDb: number | null;
  rSquared: number | null;
  sampleCount: number;
  timeRangeSec: [number, number] | null;
  dynamicRangeDb: number;
  residualErrorDb: number | null;
  valid: boolean;
  warnings: string[];
}

export type SignalEnergyStatus =
  | 'valid'
  | 'silent'
  | 'insufficient_dynamic_range'
  | 'truncated'
  | 'non_decaying'
  | 'diverging'
  | 'non_finite';

export interface TruncationDiagnostics {
  isTruncated: boolean;
  tailEnergyRatio: number; // energy in last 10% / total energy
  endLevelDb: number; // average dB level in final 5% relative to peak 5%
  finalEdcDb: number; // EDC value near 95% of buffer
  tailSlopeDbPerSec: number | null;
  recommendedMinDurationSec: number | null;
  internalBufferResidualEnergy?: number;
  warnings: string[];
}

export interface TemporalEnergyBand {
  label: string;
  startMs: number;
  endMs: number | null; // null = to end of capture
  energy: number;
  fraction: number;
  dbRelativeToTotal: number;
}

export interface ClarityAndEnergyMetrics {
  c50Db: number | null;
  c80Db: number | null;
  d50: number | null; // 0..1 ratio (multiply by 100 for %)
  centerTimeMs: number | null;
  directPeakSampleIndex: number;
  directPeakTimeMs: number;
  preDelayMs: number;
  temporalBands: TemporalEnergyBand[];
}

export interface DecayOriginMetadata {
  excitationKind: ExcitationKind;
  excitationStartSample: number;
  excitationEndSample: number;
  excitationEndSec: number;
  onsetSample: number;
  onsetTimeMs: number;
  directPeakSample: number;
  directPeakTimeMs: number;
  decayAnalysisStartSample: number;
  decayAnalysisStartSec: number;
  isProlongedExcitation: boolean;
  decayInterpretation: 'impulse_rt60' | 'interrupted_observed_decay' | 'continuous_excitation_not_rt60';
  note: string;
}

export interface SchroederEdcResult {
  status: SignalEnergyStatus;
  measurementValidity: MeasurementValidity;
  validityReasons: string[];
  origin: DecayOriginMetadata;
  totalEnergy: number;
  peakAmplitude: number;
  dynamicRangeDb: number;
  /** Decimated dB curve for UI plotting (derived strictly after full-resolution Float64 EDC calculation) */
  edcCurveDb: Float32Array;
  edcTimesSec: Float32Array;
  edt: DecayMetric;
  t20: DecayMetric;
  t30: DecayMetric;
  truncation: TruncationDiagnostics;
  clarity: ClarityAndEnergyMetrics;
  warnings: string[];
}

export interface OctaveBandResult {
  centerFreqHz: number;
  lowFreqHz: number;
  highFreqHz: number;
  bandEnergy: number;
  relativeLevelDb: number;
  edt: DecayMetric;
  t20: DecayMetric;
  t30: DecayMetric;
  filterRingingGuardMs: number;
  valid: boolean;
  warnings: string[];
}

export interface OctaveBandAnalysis {
  filterTopology: string;
  filterOrder: number;
  measurementValidity: MeasurementValidity;
  validityReasons: string[];
  bands: OctaveBandResult[];
  notes: string[];
}

export interface EchoDensityResult {
  windowMs: number;
  mixingThreshold: number;
  mixingPersistenceMs: number;
  /** Reference Gaussian constant erfc(1/sqrt(2)) ≈ 0.3173105078629141 */
  gaussianNormalizationConstant: number;
  measurementValidity: MeasurementValidity;
  validityReasons: string[];
  timesSec: Float32Array;
  ned: Float32Array;
  peakNed: number;
  meanLateNed: number;
  mixingTimeMs: number | null;
  mixingConfidence: 'high' | 'medium' | 'low' | 'unreached';
  mixingDefinition: string;
  warnings: string[];
}

export interface StereoTransferMatrixMetrics {
  energyLL: number;
  energyLR: number;
  energyRL: number;
  energyRR: number;
  crosstalkLtoRDb: number | null; // 10*log10(E_RL / E_LL)
  crosstalkRtoLDb: number | null; // 10*log10(E_LR / E_RR)
  lrBalanceDb: number | null; // 10*log10(E_RR / E_LL)
  isSymmetric: boolean;
  symmetryDiffDb: number | null;
  interpretation: StereoTransferMatrix['interpretation'];
  isLinearSuperpositionValid: boolean;
  superpositionDifferencePeak?: number;
  superpositionDifferenceRel?: number;
}

export interface StereoMetrics {
  /** Explicitly notes that electrical interchannel correlation is NOT physical binaural IACC */
  disclaimer: string;
  measurementValidity: MeasurementValidity;
  validityReasons: string[];
  primaryResponseMethod: OfflineRenderResult['primaryResponseMethod'];
  globalCorrelation: number | null;
  earlyCorrelation: number | null; // 0..80 ms
  lateCorrelation: number | null; // > 80 ms
  maxAbsCrossCorrelation: number | null;
  maxCrossCorrelationLagSamples: number;
  maxCrossCorrelationLagMs: number;
  windowTimesSec: Float32Array;
  windowedCorrelation: Float32Array;
  midEnergy: number;
  sideEnergy: number;
  sideToMidRatioDb: number | null;
  stereoWidthIndex: number | null; // sideEnergy / (midEnergy + sideEnergy) in [0, 1]
  channelEnergyL: number;
  channelEnergyR: number;
  lrEnergyBalanceDb: number | null;
  transferMatrixMetrics?: StereoTransferMatrixMetrics;
  warnings: string[];
}

export interface SpectralCoverage {
  mode: SpectralMode;
  originalSamples: number;
  analyzedSamples: number;
  originalDurationSec: number;
  analyzedDurationSec: number;
  regionStartSec: number;
  regionEndSec: number;
  fftSize: number;
  binSpacingHz: number;
  windowType: 'rectangular' | 'hann';
  coverageRatio: number;
  isTruncated: boolean;
  zeroPaddedSamples: number;
  resolutionNote: string;
  warnings: string[];
}

export interface StftSpectrogramData {
  fftSize: number;
  hopSize: number;
  windowType: 'hann';
  channelMode: SpectrogramChannelMode;
  normalizationNote: string;
  dbFloor: number;
  numFrames: number;
  numBins: number;
  timesSec: Float32Array;
  frequenciesHz: Float32Array;
  /** Row-major Float32Array [frame * numBins + bin] in dB */
  magnitudesDb: Float32Array;
  minDb: number;
  maxDb: number;
}

export interface SpectralResult {
  /** Clearly labels LTI transfer function magnitude vs LTV/nonlinear excitation response spectrum */
  spectrumKind: 'transfer_function_magnitude' | 'excitation_response_spectrum';
  spectrumLabel: string;
  measurementValidity: MeasurementValidity;
  validityReasons: string[];
  coverage: SpectralCoverage;
  fftSize: number;
  sampleRate: number;
  frequenciesHz: Float32Array;
  magnitudeDbL: Float32Array;
  magnitudeDbR: Float32Array;
  /** Downsampled log-spaced points for lightweight UI plotting */
  plotFreqHz: Float32Array;
  plotMagDbL: Float32Array;
  plotMagDbR: Float32Array;
  stft?: StftSpectrogramData;
  warnings: string[];
}

export interface AnalysisProvenance {
  timestampIso: string;
  runtimeVersion: string;
  acousticMetricsVersion: string;
  dspContractVersion: number;
  temporalSemantics: TemporalSemantics;
  compilerVersion?: string;
  executorVersion?: string;
  irSchemaVersion?: number;
  compilationSignature?: string;
  scheduleSignature?: string;
  conservativeCausality?: boolean;
  interpolationMode?: DelayInterpolationMode;
  precisionPolicy?: string;
  graphSignature: string;
  presetName?: string;
  config: AnalysisConfig;
  computeTimeMs: number;
  primaryResponseMethod: OfflineRenderResult['primaryResponseMethod'];
  renderPassCount: number;
}

export interface AnalysisResult {
  id: string;
  provenance: AnalysisProvenance;
  measurementValidity: MeasurementValidity;
  validityReasons: string[];
  system: SystemClassification;
  render: OfflineRenderResult;
  decayL: SchroederEdcResult;
  decayR: SchroederEdcResult;
  octaveBandsL?: OctaveBandAnalysis;
  octaveBandsR?: OctaveBandAnalysis;
  echoDensityL?: EchoDensityResult;
  echoDensityR?: EchoDensityResult;
  stereo: StereoMetrics;
  spectral?: SpectralResult;
  warnings: string[];
}

export interface SnapshotAssetReference {
  nodeId: string;
  fileName: string;
  status: string;
  note: string;
}

export interface SnapshotDiagnosticsSummary {
  faultCount: number;
  nonFiniteDetected: boolean;
  recoveryCount: number;
  bufferLimitHitCount: number;
  measurementValidity: MeasurementValidity;
  validityReasons: string[];
  primaryResponseMethod: OfflineRenderResult['primaryResponseMethod'];
  spectralCoverage?: SpectralCoverage;
  adaptiveDiagnostics?: AdaptiveCaptureDiagnostics;
  decayOriginL?: DecayOriginMetadata;
}

/**
 * Versioned Analysis Snapshot:
 *   - kind === 'reproducible' (v2 default): embeds immutable normalized DspGraph + full execution
 *     parameters + diagnostics + asset references so the exact measurement can be re-executed and
 *     verified later without mutating the active editor graph.
 *   - kind === 'summary' (compact or migrated legacy M1.3 v1 snapshot): preserves summary metrics
 *     and plotted curves for A/B comparison, honestly marked as non-re-executable.
 */
export interface AnalysisSnapshot {
  id: string;
  name: string;
  snapshotVersion?: 1 | 2;
  kind?: 'reproducible' | 'summary';
  dspContractVersion?: number;
  acousticMetricsVersion?: string;
  createdAtIso: string;
  graphSignature: string;
  provenance: AnalysisProvenance;
  system: SystemClassification;
  /** Present when kind === 'reproducible': immutable normalized executable DSP graph */
  normalizedGraph?: DspGraph;
  /** Present for reproducible causal snapshots: exact compiled GraphIR v2 for `reexecute_original_ir` mode */
  compiledIR?: GraphIR;
  assetReferences?: SnapshotAssetReference[];
  diagnostics?: SnapshotDiagnosticsSummary;
  summary: {
    durationSec: number;
    sampleRate: number;
    peakL: number;
    peakR: number;
    faultCount: number;
    bufferLimitHitCount: number;
    statusL: SignalEnergyStatus;
    statusR: SignalEnergyStatus;
    edtL: DecayMetric;
    t20L: DecayMetric;
    t30L: DecayMetric;
    t20R: DecayMetric;
    t30R: DecayMetric;
    c50DbL: number | null;
    c80DbL: number | null;
    d50L: number | null;
    centerTimeMsL: number | null;
    mixingTimeMsL: number | null;
    mixingConfidenceL: EchoDensityResult['mixingConfidence'] | null;
    globalCorrelation: number | null;
    earlyCorrelation: number | null;
    lateCorrelation: number | null;
    sideToMidRatioDb: number | null;
    stereoWidthIndex: number | null;
  };
  curves: {
    edcTimesSec: number[];
    edcDbL: number[];
    edcDbR: number[];
    octaveBandsL: { centerFreqHz: number; t20Sec: number | null; t30Sec: number | null; edtSec: number | null; valid: boolean }[];
    nedTimesSec: number[];
    nedL: number[];
    plotFreqHz: number[];
    plotMagDbL: number[];
  };
}

export interface MetricDelta {
  label: string;
  unit: string;
  a: number | null;
  b: number | null;
  deltaAbs: number | null;
  deltaPct: number | null;
  comparable: boolean;
  note?: string;
}

export interface ABComparisonResult {
  snapshotA: AnalysisSnapshot;
  snapshotB: AnalysisSnapshot;
  compatible: boolean;
  compatibilityWarnings: string[];
  exploratoryOnly: boolean;
  sameGraphSignature: boolean;
  deltas: MetricDelta[];
  octaveBandDeltas: {
    centerFreqHz: number;
    t20A: number | null;
    t20B: number | null;
    deltaAbsSec: number | null;
    deltaPct: number | null;
  }[];
}

export interface VisualGraphInput {
  nodes: VisualNodeLike[];
  edges: VisualEdgeLike[];
  macros?: Record<string, MacroDefLike>;
  presetName?: string;
}

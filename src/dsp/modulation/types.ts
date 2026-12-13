/**
 * Advanced Modulation & Fractional Delay Types — Candles M3.4
 *
 * Pure TypeScript, zero React/DOM/WebAudio dependencies.
 */

import type { FractionalDelayInterpolator } from '../primitives/fractionalDelay';
import type { FdnDimension } from '../fdn/matrix/types';

export type ModulationModeName = 'none' | 'sine' | 'multiRateSine' | 'smoothRandom';

export const MODULATION_MODE_NAMES: readonly ModulationModeName[] = [
  'none',
  'sine',
  'multiRateSine',
  'smoothRandom',
] as const;

export type ModulationPhaseModeName =
  | 'uniformSpread'
  | 'quadrature'
  | 'alternating'
  | 'independentSeeded'
  | 'rateSpread'
  | 'custom';

export const MODULATION_PHASE_MODE_NAMES: readonly ModulationPhaseModeName[] = [
  'uniformSpread',
  'quadrature',
  'alternating',
  'independentSeeded',
  'rateSpread',
  'custom',
] as const;

export type SmoothRandomCurveName = 'smoothstep' | 'raisedCosine' | 'cubicHermite' | 'linear';

export type ModulationSafetyPolicyName = 'strictConservative' | 'balancedMusical' | 'experimental';

export const MODULATION_SAFETY_POLICY_NAMES: readonly ModulationSafetyPolicyName[] = [
  'strictConservative',
  'balancedMusical',
  'experimental',
] as const;

export type MusicalModulationCharacter = 'static' | 'subtle' | 'organic' | 'creative';

export type ModulationFreezePolicy =
  | 'STATIC_SAFE_FREEZE'
  | 'MODULATED_FREEZE_REJECTED';

export type ModulationParameterImpact =
  | 'HOT_UPDATE'
  | 'RECOMPILE_REQUIRED'
  | 'BUFFER_RESIZE_REQUIRED'
  | 'RESET_REQUIRED'
  | 'REJECTED';

export type RuntimeParamUpdateDisposition =
  | 'APPLIED'
  | 'PENDING_SMOOTHING'
  | 'REJECTED'
  | 'NO_CHANGE';

export interface StereoFdnModulationSpec {
  /** Master enable flag (false OR modDepthMs === 0 -> bit-exact static integer path!) */
  enabled: boolean;
  /** Modulation generator mode */
  mode: ModulationModeName;
  /** Peak modulation excursion amplitude in milliseconds (>= 0) */
  depthMs: number;
  /** Base modulation rate in Hz (for sine/multiRateSine) or target update rate in Hz (smoothRandom) */
  rateHz: number;
  /** Rate dispersion ratio across lines [0..1] (e.g. 0.25 spreads rates +/-25% incommensurately) */
  rateSpread: number;
  /** Phase distribution strategy across FDN delay lines */
  phaseMode: ModulationPhaseModeName;
  /** Deterministic PRNG / phase seed (integer >= 1) */
  seed: number;
  /** Fractional delay interpolator */
  interpolation: FractionalDelayInterpolator;
  /** Safety & headroom policy */
  safetyPolicy: ModulationSafetyPolicyName;
  /** Smooth random transition curve */
  smoothRandomCurve?: SmoothRandomCurveName;
  /** Optional bitmask / boolean array for selective line modulation (default: all lines active) */
  activeLineMask?: number; // bit i = 1 -> line i modulated; 0 or >= (1<<N)-1 -> all lines active
  /** Optional explicit per-line depth overrides in ms (length N) */
  perLineDepthMs?: number[];
  /** Optional explicit per-line rate overrides in Hz (length N) */
  perLineRateHz?: number[];
  /** Optional explicit per-line initial phase overrides in [0, 1) (length N) */
  perLinePhaseNorm?: number[];
  /** Optional explicit per-line PRNG seed overrides (length N) */
  perLineSeeds?: number[];
}

export interface PerLineModulationConfig {
  lineIndex: number;
  active: boolean;
  depthMs: number;
  depthSamples: number;
  rateHz: number;
  initialPhaseNorm: number; // [0, 1)
  seed: number;
}

export interface ResolvedModulationPlan {
  enabled: boolean;
  isStaticBitExact: boolean;
  mode: ModulationModeName;
  modeIndex: number;
  interpolation: FractionalDelayInterpolator;
  interpolationIndex: number;
  phaseMode: ModulationPhaseModeName;
  phaseModeIndex: number;
  safetyPolicy: ModulationSafetyPolicyName;
  safetyPolicyIndex: number;
  smoothRandomCurve: SmoothRandomCurveName;
  activeLineCount: number;
  dimension: FdnDimension;
  sampleRate: number;
  lines: PerLineModulationConfig[];
  maxDepthMs: number;
  maxDepthSamples: number;
  /** Nominal integer delay m_i (preserved unchanged for absorption calibration!) */
  nominalDelaysSamples: number[];
  /** Minimum instantaneous causal delay m_i - a_i per line */
  minInstantDelaysSamples: number[];
  /** Maximum instantaneous causal delay m_i + a_i per line */
  maxInstantDelaysSamples: number[];
  /** Allocated modulation headroom samples per line (0 when static in compact profile!) */
  headroomSamplesPerLine: number[];
  /** Interpolator guard samples per line */
  guardSamplesPerLine: number[];
  /** Total circular buffer capacity per line */
  capacitiesSamples: number[];
  /** Analytical peak pitch deviation across all active lines (cents) */
  estimatedPeakPitchCents: number;
  /** Analytical RMS delay velocity across all active lines (samples/sample) */
  estimatedRmsVelocity: number;
  /** Analytical peak delay velocity across all active lines (samples/sample) */
  estimatedPeakVelocity: number;
  /** Freeze behavior under this modulation plan */
  freezePolicy: ModulationFreezePolicy;
  /** True if interpolator or settings are experimental */
  isExperimental: boolean;
  experimentalTag: string | null;
  causallyValid: boolean;
  warnings: string[];
}

export type PitchRegimeClass =
  | 'STATIC'
  | 'LOW_ESTIMATED_PITCH_DEVIATION'
  | 'MODERATE_ESTIMATED_PITCH_DEVIATION'
  | 'NOTICEABLE_MOTION'
  | 'CREATIVE_CHORUS';

export interface PitchDeviationEstimate {
  /** Peak instantaneous fractional rate change |dm/dt| in samples/sample (dimensionless) */
  maxVelocitySamplesPerSample: number;
  /** RMS fractional rate change in samples/sample */
  rmsVelocitySamplesPerSample: number;
  /** Exact ideal single-line peak pitch shift upward: +1200 * log2(1 + v_max) */
  peakPitchCentsUp: number;
  /** Exact ideal single-line peak pitch shift downward: 1200 * log2(1 - v_max) */
  peakPitchCentsDown: number;
  /** Maximum absolute pitch deviation in cents */
  peakPitchCentsAbs: number;
  /** Perceptual regime classification (analytical indicator — NOT a substitute for listening!) */
  regime: PitchRegimeClass;
  /** True if instantaneous velocity exceeds safe pitch threshold (> 15 cents) */
  excessivePitchWarning: boolean;
  note: string;
}

export interface ModulationTrajectorySummary {
  /** Explicitly identifies whether data came from offline formula preview or captured live runtime */
  source: 'THEORETICAL_PREVIEW' | 'CAPTURED_RUNTIME';
  durationSec: number;
  sampleRate: number;
  downsampleStride: number;
  timeSec: number[];
  perLineDeltaMs: number[][];
  perLineStats: Array<{
    lineIndex: number;
    active: boolean;
    minDeltaMs: number;
    maxDeltaMs: number;
    rmsDeltaMs: number;
    rmsVelocity: number;
    peakVelocity: number;
    peakPitchCents: number;
  }>;
  excursionSumRmsMs: number;
  excursionSumPeakMs: number;
  maxPairwiseCorrelation: number;
  meanAbsPairwiseCorrelation: number;
}

export interface ModulationResourceBreakdown {
  dimension: FdnDimension;
  memoryProfile: 'compact' | 'flexible';
  mode: ModulationModeName;
  interpolation: FractionalDelayInterpolator;
  activeLineCount: number;
  nominalDelayBytes: number;
  headroomBytes: number;
  guardBytes: number;
  totalDelayBufferBytes: number;
  modulatorStateBytes: number;
  interpolatorStateBytes: number;
  totalModulationOverheadBytes: number;
  /** M3.5.0-H: Explicitly separated shared LUT / read-only table / scratch / I/O / stack accounting */
  sharedLutRamBytes: number;
  readOnlyTablesBytes: number;
  coefficientsBytes: number;
  scratchBytes: number;
  audioIoBuffersBytes: number;
  estimatedStackBytes: number;
  peakTransitionBytes: number;
  opsPerSample: {
    modulatorAddSub: number;
    modulatorMul: number;
    interpolatorAddSub: number;
    interpolatorMul: number;
    transcendentalInAudioLoop: 0;
    totalModulationFlops: number;
  };
  theoreticalMcuNotes: Array<{
    target: 'STM32H743' | 'ESP32-S3' | 'ESP32-P4' | 'RP2350';
    clockMHz: number;
    fpuKind: string;
    estimatedExtraMacsPerSample: number;
    analyticalNote: string;
  }>;
}

/**
 * Frequency-Dependent Absorption & RT60 Calibration Types — Candles M3.3
 *
 * Pure TypeScript, zero React/DOM/WebAudio dependencies.
 */

import type { AbsorptionModeName, AbsorptionTopologyName } from '../fdn/topology/stereoFdnLayout';
import type { DecayRegressionStatus } from '../analysis/decay/schroeder';
import type { SquareMatrixDiagnostics } from '../fdn/matrix/types';

export type AbsorptionMode = AbsorptionModeName;
export type AbsorptionFilterTopology = AbsorptionTopologyName;

export type AbsorptionStabilityClass =
  | 'GUARANTEED_PASSIVE_SUFFICIENT'
  | 'PASSIVE_AT_CHECKED_GRID'
  | 'MARGINALLY_LOSSLESS'
  | 'EXPANSIVE_OR_UNSTABLE'
  | 'INVALID_COEFFICIENTS';

/**
 * M3.4.0-A: Explicit mathematical evidence tier distinguishing proven analytical bounds
 * from numerical estimates and sampled frequency-grid checks.
 */
export type StabilityEvidenceTier =
  | 'CERTIFIED_UNDER_STATED_ASSUMPTIONS'
  | 'CONSERVATIVELY_BOUNDED'
  | 'CHECKED_ON_GRID_ONLY'
  | 'EMPIRICALLY_TESTED'
  | 'POTENTIALLY_EXPANSIVE'
  | 'UNVERIFIED'
  | 'INVALID';

export type FreezeEligibilityStatus =
  | 'FREEZE_SUPPORTED'
  | 'FREEZE_REQUIRES_ATTENUATION'
  | 'FREEZE_UNVERIFIED'
  | 'FREEZE_REJECTED';

/**
 * M3.5.0-D: Distinguishes certified lossless unitary operators from contractive dissipative operators
 * so dissipative matrices NEVER promise indefinite lossless sustain.
 */
export type FreezeOperatorClass =
  | 'LOSSLESS_UNITARY'
  | 'CONTRACTIVE_DISSIPATIVE'
  | 'NON_NORMAL_TRANSIENT'
  | 'EXPANSIVE_UNSAFE'
  | 'UNVERIFIED';

/**
 * M3.5.0-C: Explicit separation between proven static stability, static conservative bounds,
 * and LTV empirically qualified / unqualified / expansive regimes.
 */
export type LtvStabilityClassification =
  | 'STATIC_PROVEN_PASSIVE'
  | 'STATIC_CONSERVATIVE_BOUND'
  | 'LTV_EMPIRICALLY_QUALIFIED'
  | 'LTV_UNQUALIFIED'
  | 'POTENTIALLY_EXPANSIVE';

export type CalibrationStatus =
  | 'DESIGNED'
  | 'MEASURED'
  | 'CALIBRATED'
  | 'PARTIALLY_CALIBRATED'
  | 'NOT_CONVERGED'
  | 'INVALID';

export type CalibrationMode = 'broadband' | 'dualBand' | 'threeBand';

export interface AbsorptionTargetSpec {
  mode: AbsorptionMode;
  topology: AbsorptionFilterTopology;
  /** Target broadband or mid-band RT60 in seconds */
  rt60Sec: number;
  /** Target high-frequency decay ratio: T60_HF = rt60Sec * hfDecayRatio */
  hfDecayRatio: number;
  /** Target low-frequency decay ratio (3-band): T60_LF = rt60Sec * lfDecayRatio */
  lfDecayRatio: number;
  /** Low-band crossover frequency in Hz (3-band) */
  lfCrossoverHz: number;
  /** High-band crossover frequency in Hz (dual-band & 3-band) */
  hfCrossoverHz: number;
}

/**
 * Second-order section (also holds 1st-order sections with b2=0, a2=0).
 * Difference equation (Direct Form II Transposed):
 *   y[n] = b0 * x[n] + s1
 *   s1   = b1 * x[n] - a1 * y[n] + s2
 *   s2   = b2 * x[n] - a2 * y[n]
 * Transfer function:
 *   H(z) = (b0 + b1 z^-1 + b2 z^-2) / (1 + a1 z^-1 + a2 z^-2)
 */
export interface SosSectionCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export interface PerLineAbsorptionCoeffs {
  lineIndex: number;
  /** Effective integer loop delay m_i in samples (NEVER buffer capacity!) */
  effectiveDelaySamples: number;
  /** Effective delay in seconds D_i = m_i / fs */
  effectiveDelaySec: number;
  /** Broadband scalar gain g_i (for mode === BROADBAND_RT60 or base gain) */
  broadbandGain: number;
  /** Target exact DC gain g_LF = 10^(-3 * D_i / T60_LF) */
  targetGainDc: number;
  /** Target exact mid-band gain g_MID = 10^(-3 * D_i / T60_MID) */
  targetGainMid: number;
  /** Target exact Nyquist gain g_HF = 10^(-3 * D_i / T60_HF) */
  targetGainNyq: number;
  /** Number of active cascaded SOS sections (0 = pure scalar gain, 1 = dual-band, 2 = three-band) */
  sectionCount: 0 | 1 | 2;
  /** First SOS section (active when sectionCount >= 1) */
  sec1: SosSectionCoeffs;
  /** Second SOS section (active when sectionCount === 2) */
  sec2: SosSectionCoeffs;
  /** Maximum pole radius across all active sections (must be < 1) */
  maxPoleRadius: number;
  /** Measured magnitude at DC (0 Hz) */
  actualGainDc: number;
  /** Measured magnitude at Nyquist (fs/2) */
  actualGainNyq: number;
  /** Maximum magnitude |H_i(e^{j\omega})| including exact analytical SOS stationary points */
  peakMagnitude: number;
  /** Proven analytical upper bound on sup_omega |H_i(e^{j\omega})| (product of exact section peaks) */
  peakMagnitudeAnalyticalUpperBound?: number;
  /** Frequency where peakMagnitude occurred (Hz) */
  peakMagnitudeFreqHz: number;
  /** True if all coefficients are finite, poles < 1, and peakMagnitude <= 1 + eps */
  strictlyPassive: boolean;
  /** Optional Float32 quantization gain error estimate */
  float32GainErrorDb: number;
  warnings: string[];
}

export interface FdnAbsorptionDesign {
  sampleRate: number;
  dimension: number;
  spec: AbsorptionTargetSpec;
  lines: PerLineAbsorptionCoeffs[];
  maxLineGainAcrossAllFreqs: number;
  /** M3.4.0-A: Rigorous analytical upper bound on max_{i,omega} |H_i(e^{j\omega})| */
  maxLineGainAnalyticalUpperBound?: number;
  maxPoleRadiusOverall: number;
  allFinite: boolean;
  allPolesInsideUnitCircle: boolean;
  allLinesStrictlyPassive: boolean;
  warnings: string[];
}

export interface AbsorptionStabilityReport {
  stabilityClass: AbsorptionStabilityClass;
  /** M3.4.0-A: Honest evidence tier separating analytical proof from grid checks & estimates */
  evidenceTier: StabilityEvidenceTier;
  /** Stated assumptions under which the bound holds (e.g. LTI, integer delay, Float64 exact arithmetic) */
  assumptions: string[];
  freezeEligibility: FreezeEligibilityStatus;
  freezeOperatorClass?: FreezeOperatorClass;
  freezePolicyReason: string;
  matrixADiagnostics: SquareMatrixDiagnostics;
  /** Power-iteration / numerical estimate of sigma_max(A) (diagnostic lower bound) */
  sigmaMaxA: number;
  /** M3.4.0-A: Rigorous mathematically proven upper bound on sigma_max(A) */
  sigmaMaxAUpperBound: number;
  /** Method that yielded the tightest proven upper bound on sigma_max(A) */
  sigmaMaxBoundMethod: 'ORTHOGONAL_DEFECT' | 'JACOBI_GERSHGORIN_CERTIFIED' | 'HOLDER_L1_LINF' | 'FROBENIUS' | 'INVALID';
  spectralRadiusA: number;
  maxPerLineFilterGain: number;
  /** M3.4.0-A: Rigorous analytical upper bound on max_{i,omega} |H_i(e^{j\omega})| */
  maxPerLineFilterGainUpperBound: number;
  /** Rigorous sufficient upper bound: sigmaMaxAUpperBound * maxPerLineFilterGainUpperBound */
  sufficientDissipationBound: number;
  /** Tighter per-frequency matrix 2-norm sampled on finite grid (NOT an analytical upper bound!) */
  maxFrequencyLoopNorm2: number;
  maxFrequencyLoopNorm2FreqHz: number;
  /** Maximum spectral radius of A * diag(H_i(f)) across evaluated grid */
  maxFrequencySpectralRadius: number;
  allPolesInsideUnitCircle: boolean;
  maxPoleRadius: number;
  /**
   * M3.4.0-A: TRUE ONLY when proven passive via rigorous analytical upper bounds
   * (`GUARANTEED_PASSIVE_SUFFICIENT`). NEVER true for grid-only checks (`PASSIVE_AT_CHECKED_GRID`)!
   */
  isGuaranteedPassive: boolean;
  /** True when the finite frequency grid check passed (< 1), even if sufficient upper bound >= 1 */
  isPassiveAtCheckedGrid: boolean;
  warnings: string[];
}

export interface DecayProfilePreset {
  id: string;
  name: string;
  category: 'musical_profile' | 'material_abstraction';
  description: string;
  /** Explicit honesty note distinguishing musical abstractions from physical material databases */
  scientificNote: string;
  mode: AbsorptionMode;
  topology: AbsorptionFilterTopology;
  rt60Sec: number;
  hfDecayRatio: number;
  lfDecayRatio: number;
  lfCrossoverHz: number;
  hfCrossoverHz: number;
}

export interface OctaveBandCalibrationPoint {
  centerFreqHz: number;
  targetRt60Sec: number;
  measuredRt60Sec: number | null;
  metricUsed: 'T30' | 'T20' | 'EDT' | 'NONE';
  rSquared: number | null;
  status: DecayRegressionStatus;
  validForCalibration: boolean;
  filterRingingGuardMs: number;
  relativeErrorPct: number | null;
  absErrorSec: number | null;
  logRatioError: number | null;
  warnings: string[];
}

export interface AbsorptionCalibrationIteration {
  iteration: number;
  params: {
    rt60Sec: number;
    hfDecayRatio: number;
    lfDecayRatio: number;
  };
  measuredBroadbandSec: number | null;
  rmsLogError: number;
  maxAbsRelErrorPct: number;
  validBandCount: number;
  /** M3.4.0-F: Band retention integrity for this candidate */
  retainedBaselineBands?: number;
  lostBaselineBands?: number[];
  accepted?: boolean;
  elapsedMs: number;
}

export interface CalibrationBandIntegrity {
  originallyValidBandsHz: number[];
  finalValidBandsHz: number[];
  retainedValidBandsHz: number[];
  lostBandsHz: number[];
  recoveredBandsHz: number[];
  coverageRatio: number;
  requiredRegionsCovered: boolean;
  maxBandRelErrorWithinTol: boolean;
}

export interface AbsorptionCalibrationResult {
  status: CalibrationStatus;
  calibrationMode: CalibrationMode;
  sampleRate: number;
  dimension: number;
  captureDurationSec: number;
  /** Analytical design target (before numerical calibration) */
  targetSpec: AbsorptionTargetSpec;
  /** Calibrated parameters (only applied to canvas when user explicitly clicks Apply!) */
  calibratedSpec: AbsorptionTargetSpec;
  beforeBroadbandRt60Sec: number | null;
  afterBroadbandRt60Sec: number | null;
  beforeBands: OctaveBandCalibrationPoint[];
  afterBands: OctaveBandCalibrationPoint[];
  beforeRmsLogError: number | null;
  afterRmsLogError: number | null;
  beforeMaxRelErrorPct: number | null;
  afterMaxRelErrorPct: number | null;
  /** M3.4.0-F: Explicit band retention & region coverage audit */
  bandIntegrity?: CalibrationBandIntegrity;
  iterations: AbsorptionCalibrationIteration[];
  iterationCount: number;
  cancelled: boolean;
  elapsedMs: number;
  provenance: {
    timestampIso: string;
    irSignature?: string;
    method: string;
    hardMaxIterations: number;
    hardTimeoutMs: number;
  };
  warnings: string[];
}

export interface AbsorptionResourceEstimate {
  mode: AbsorptionMode;
  topology: AbsorptionFilterTopology;
  dimension: number;
  filterStateFloat64Count: number;
  filterStateBytes: number;
  filterCoeffFloat64Count: number;
  filterCoeffBytes: number;
  scratchFloat64Count: number;
  scratchBytes: number;
  totalAbsorptionOverheadBytes: number;
  opsPerSampleAbsorption: {
    mul: number;
    addSub: number;
    transcendentalInAudioLoop: 0;
    totalFlopsPerSample: number;
  };
  /** Explicitly theoretical analytical estimates — NEVER extrapolated from JS timings */
  theoreticalMcuNotes: Array<{
    target: 'STM32H743' | 'ESP32-S3' | 'ESP32-P4' | 'RP2350';
    clockMHz: number;
    fpuKind: string;
    estimatedMacsPerSample: number;
    analyticalNote: string;
  }>;
}

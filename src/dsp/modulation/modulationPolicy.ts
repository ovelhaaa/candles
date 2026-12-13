/**
 * Modulation Policy, Headroom Planning, Freeze Safety & Runtime Update Guard — Candles M3.4
 *
 * Covers:
 *   - M3.4.0-B: Runtime parameter update safety validation (guards RT60 / ratio / modDepth / freeze
 *     without running heavy SVD on the audio thread!).
 *   - M3.4.27–M3.4.30: Exact per-interpolator guard samples, Compact vs. Flexible headroom,
 *     strict separation between nominal delay m_i (for absorption!) and allocated capacity.
 *   - M3.4.33: Freeze under modulation policy (STATIC_SAFE_FREEZE ramps modulation to 0 before
 *     entering static lossless Freeze; NEVER runs lossless unity gain with unqualified LTV modulation!).
 *   - M3.4.69–M3.4.71: Parameter impact classification & strict import validation.
 */

import {
  FractionalDelayInterpolator,
  getInterpolatorSpec,
  interpolatorNameToIndex,
  resolveInterpolatorName,
} from '../primitives/fractionalDelay';
import { computePerLineBroadbandGain } from '../absorption/broadband';
import type { FreezeEligibilityStatus } from '../absorption/types';
import type { FdnDimension } from '../fdn/matrix/types';
import type { MemoryProfile } from '../memory/bufferPolicy';
import { generateModulationPhases, generateModulationRates } from './phaseDistribution';
import { estimateLinePitchDeviation } from './pitchAnalysis';
import { deriveLinePrngSeed } from './smoothRandom';
import {
  MODULATION_MODE_NAMES,
  MODULATION_PHASE_MODE_NAMES,
  MODULATION_SAFETY_POLICY_NAMES,
  ModulationFreezePolicy,
  ModulationModeName,
  ModulationParameterImpact,
  ModulationPhaseModeName,
  ModulationSafetyPolicyName,
  MusicalModulationCharacter,
  PerLineModulationConfig,
  ResolvedModulationPlan,
  SmoothRandomCurveName,
  StereoFdnModulationSpec,
} from './types';

export const MAX_COMPACT_MOD_DEPTH_MS = 4.0;
export const MAX_FLEXIBLE_MOD_DEPTH_MS = 8.0;
export const FLEXIBLE_EXTRA_HEADROOM_MS = 2.0;

export function resolveModulationModeName(
  val: number | string | undefined,
  fallback: ModulationModeName = 'none',
): ModulationModeName {
  if (typeof val === 'string') {
    if ((MODULATION_MODE_NAMES as readonly string[]).includes(val)) {
      return val as ModulationModeName;
    }
    return fallback;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    const idx = Math.max(0, Math.min(MODULATION_MODE_NAMES.length - 1, Math.round(val)));
    return MODULATION_MODE_NAMES[idx];
  }
  return fallback;
}

export function modulationModeNameToIndex(mode: ModulationModeName): number {
  const idx = MODULATION_MODE_NAMES.indexOf(mode);
  return idx >= 0 ? idx : 0;
}

export function resolveModulationPhaseModeName(
  val: number | string | undefined,
  fallback: ModulationPhaseModeName = 'quadrature',
): ModulationPhaseModeName {
  if (typeof val === 'string') {
    if ((MODULATION_PHASE_MODE_NAMES as readonly string[]).includes(val)) {
      return val as ModulationPhaseModeName;
    }
    return fallback;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    const idx = Math.max(0, Math.min(MODULATION_PHASE_MODE_NAMES.length - 1, Math.round(val)));
    return MODULATION_PHASE_MODE_NAMES[idx];
  }
  return fallback;
}

export function modulationPhaseModeNameToIndex(mode: ModulationPhaseModeName): number {
  const idx = MODULATION_PHASE_MODE_NAMES.indexOf(mode);
  return idx >= 0 ? idx : 1;
}

export function resolveModulationSafetyPolicyName(
  val: number | string | undefined,
  fallback: ModulationSafetyPolicyName = 'balancedMusical',
): ModulationSafetyPolicyName {
  if (typeof val === 'string') {
    if ((MODULATION_SAFETY_POLICY_NAMES as readonly string[]).includes(val)) {
      return val as ModulationSafetyPolicyName;
    }
    return fallback;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    const idx = Math.max(
      0,
      Math.min(MODULATION_SAFETY_POLICY_NAMES.length - 1, Math.round(val)),
    );
    return MODULATION_SAFETY_POLICY_NAMES[idx];
  }
  return fallback;
}

export function modulationSafetyPolicyToIndex(policy: ModulationSafetyPolicyName): number {
  const idx = MODULATION_SAFETY_POLICY_NAMES.indexOf(policy);
  return idx >= 0 ? idx : 1;
}

/**
 * Maps Musical character preset selector to deterministic DSP modulation parameters.
 */
export function getMusicalCharacterDefaults(character: MusicalModulationCharacter): {
  enabled: boolean;
  mode: ModulationModeName;
  depthMs: number;
  rateHz: number;
  rateSpread: number;
  phaseMode: ModulationPhaseModeName;
  interpolation: FractionalDelayInterpolator;
} {
  switch (character) {
    case 'static':
      return {
        enabled: false,
        mode: 'none',
        depthMs: 0,
        rateHz: 0.4,
        rateSpread: 0.2,
        phaseMode: 'quadrature',
        interpolation: 'cubic',
      };
    case 'subtle':
      return {
        enabled: true,
        mode: 'multiRateSine',
        depthMs: 0.35,
        rateHz: 0.38,
        rateSpread: 0.25,
        phaseMode: 'quadrature',
        interpolation: 'cubic',
      };
    case 'organic':
      return {
        enabled: true,
        mode: 'smoothRandom',
        depthMs: 0.65,
        rateHz: 0.55,
        rateSpread: 0.3,
        phaseMode: 'independentSeeded',
        interpolation: 'cubic',
      };
    case 'creative':
      return {
        enabled: true,
        mode: 'multiRateSine',
        depthMs: 1.8,
        rateHz: 1.15,
        rateSpread: 0.35,
        phaseMode: 'rateSpread',
        interpolation: 'cubic',
      };
  }
}

/**
 * Computes the complete causal modulation & buffer headroom plan for a True Stereo FDN.
 *
 * CRITICAL BIT-EXACT INVARIANT:
 *   When `!spec.enabled || spec.mode === 'none' || maxDepthMs <= 0`:
 *     - `isStaticBitExact === true`
 *     - In `compact` profile, `headroomSamplesPerLine` is `[0, ..., 0]` and `guardSamplesPerLine`
 *       matches M3.2/M3.3 exact `guardSamples = 4` so delay RAM & all 18 frozen baselines stay 100% bit-exact!
 */
export function resolveModulationPlan(
  dimension: FdnDimension,
  nominalDelaysSamples: readonly number[],
  sampleRate: number,
  memoryProfile: MemoryProfile,
  spec: Partial<StereoFdnModulationSpec> | undefined,
): ResolvedModulationPlan {
  const sr = Math.max(8000, sampleRate);
  const srMs = sr / 1000;
  const warnings: string[] = [];

  const mode: ModulationModeName = spec?.mode ?? 'none';
  const enabledFlag = Boolean(spec?.enabled) && mode !== 'none';
  const safetyPolicy: ModulationSafetyPolicyName = spec?.safetyPolicy ?? 'balancedMusical';
  const smoothRandomCurve: SmoothRandomCurveName = spec?.smoothRandomCurve ?? 'smoothstep';
  const interpolation: FractionalDelayInterpolator = resolveInterpolatorName(
    spec?.interpolation,
    'cubic',
  );
  const interpSpec = getInterpolatorSpec(interpolation);
  const phaseMode: ModulationPhaseModeName = spec?.phaseMode ?? 'quadrature';
  const masterSeed =
    typeof spec?.seed === 'number' && Number.isFinite(spec.seed) && spec.seed >= 1
      ? Math.trunc(spec.seed)
      : 1337;

  const maxAllowedDepthMs =
    safetyPolicy === 'strictConservative'
      ? 2.0
      : memoryProfile === 'compact'
        ? MAX_COMPACT_MOD_DEPTH_MS
        : MAX_FLEXIBLE_MOD_DEPTH_MS;

  const baseDepthMs = enabledFlag
    ? Math.max(0, Math.min(maxAllowedDepthMs, Number.isFinite(spec?.depthMs) ? spec!.depthMs! : 0))
    : 0;
  const baseRateHz = Math.max(
    0.02,
    Math.min(12.0, Number.isFinite(spec?.rateHz) ? spec!.rateHz! : 0.45),
  );
  const rateSpread = Math.max(
    0,
    Math.min(0.85, Number.isFinite(spec?.rateSpread) ? spec!.rateSpread! : 0.25),
  );

  const phases = generateModulationPhases(dimension, phaseMode, masterSeed, spec?.perLinePhaseNorm);
  const rates = generateModulationRates(dimension, baseRateHz, rateSpread, mode, spec?.perLineRateHz);

  const fullMask = (1 << dimension) - 1;
  const rawMask =
    typeof spec?.activeLineMask === 'number' && Number.isFinite(spec.activeLineMask)
      ? Math.trunc(spec.activeLineMask) & fullMask
      : fullMask;
  const effectiveMask = rawMask === 0 ? fullMask : rawMask;

  const lines: PerLineModulationConfig[] = [];
  let activeLineCount = 0;
  let maxDepthMs = 0;
  let maxDepthSamples = 0;

  for (let i = 0; i < dimension; i++) {
    const maskActive = ((effectiveMask >> i) & 1) === 1;
    const rawLineDepth =
      Array.isArray(spec?.perLineDepthMs) &&
      spec!.perLineDepthMs!.length === dimension &&
      Number.isFinite(spec!.perLineDepthMs![i])
        ? Math.max(0, Math.min(maxAllowedDepthMs, spec!.perLineDepthMs![i]))
        : baseDepthMs;
    const depthMs = enabledFlag && maskActive ? rawLineDepth : 0;
    const depthSamples = depthMs * srMs;
    const active = enabledFlag && maskActive && depthMs > 0;
    if (active) activeLineCount++;
    if (depthMs > maxDepthMs) maxDepthMs = depthMs;
    if (depthSamples > maxDepthSamples) maxDepthSamples = depthSamples;

    const lineSeed =
      Array.isArray(spec?.perLineSeeds) &&
      spec!.perLineSeeds!.length === dimension &&
      Number.isFinite(spec!.perLineSeeds![i]) &&
      spec!.perLineSeeds![i] >= 1
        ? Math.trunc(spec!.perLineSeeds![i])
        : deriveLinePrngSeed(masterSeed, i);

    lines.push({
      lineIndex: i,
      active,
      depthMs,
      depthSamples,
      rateHz: rates[i],
      initialPhaseNorm: phases[i],
      seed: lineSeed,
    });
  }

  const isStaticBitExact = !enabledFlag || activeLineCount === 0 || maxDepthMs <= 0;

  // Compute exact causal bounds, guard samples, and headroom per line
  const nominalCopy = nominalDelaysSamples.map((m) => Math.max(8, Math.round(m)));
  const minInstantDelaysSamples: number[] = [];
  const maxInstantDelaysSamples: number[] = [];
  const headroomSamplesPerLine: number[] = [];
  const guardSamplesPerLine: number[] = [];
  const capacitiesSamples: number[] = [];
  let causallyValid = true;

  const minCausalDelay = Math.max(2, interpSpec.minCausalDelaySamples);

  for (let i = 0; i < dimension; i++) {
    const m0 = nominalCopy[i];
    const line = lines[i];
    const dSamp = line.active ? line.depthSamples : 0;

    // Enforce causal minimum delay m_i - a_i >= minCausalDelay
    const maxSafeExcursion = Math.max(0, m0 - minCausalDelay - 1);
    if (dSamp > maxSafeExcursion) {
      warnings.push(
        `Line ${i} requested modulation excursion (${dSamp.toFixed(1)} smp) exceeds causal safe margin for m_${i}=${m0} smp (minCausal=${minCausalDelay}); clamped to ${maxSafeExcursion.toFixed(1)} smp.`,
      );
      line.depthSamples = maxSafeExcursion;
      line.depthMs = maxSafeExcursion / srMs;
      if (maxSafeExcursion <= 0) {
        line.active = false;
        causallyValid = false;
      }
    }

    const effDepthSamp = line.active ? line.depthSamples : 0;
    const minD = m0 - effDepthSamp;
    const maxD = m0 + effDepthSamp;
    minInstantDelaysSamples.push(Number(minD.toFixed(4)));
    maxInstantDelaysSamples.push(Number(maxD.toFixed(4)));

    if (minD < minCausalDelay - 1e-6) {
      causallyValid = false;
      warnings.push(`Line ${i} minimum instantaneous delay (${minD.toFixed(2)}) violates causal bound >= ${minCausalDelay}.`);
    }

    // M3.4.29: Compact vs Flexible headroom policy (preserving exact M3.2/M3.3 capacity when static!)
    const guard = isStaticBitExact ? 4 : Math.max(4, interpSpec.bufferGuardSamples);
    let headroom = 0;
    if (!isStaticBitExact) {
      // Compact: exact ceil(depthSamples) + 2 samples safety margin
      // Flexible: ceil(depthSamples) + extra headroom for hot depth increases without reallocation
      const extraFlex = memoryProfile === 'flexible' ? Math.ceil(FLEXIBLE_EXTRA_HEADROOM_MS * srMs) : 0;
      headroom = Math.ceil(effDepthSamp) + 2 + extraFlex;
    } else if (memoryProfile === 'flexible') {
      // Preserve M3.2/M3.3 exact flexible margin when static!
      headroom = Math.ceil(2.5 * srMs);
    }

    guardSamplesPerLine.push(guard);
    headroomSamplesPerLine.push(headroom);
    capacitiesSamples.push(m0 + guard + headroom);
  }

  // Analytical peak pitch & velocity summary across active lines
  let estimatedPeakPitchCents = 0;
  let estimatedPeakVelocity = 0;
  let sumVelSq = 0;
  let activeForVel = 0;
  for (const line of lines) {
    if (!line.active) continue;
    const est = estimateLinePitchDeviation(mode, line.depthMs, line.rateHz, sr, smoothRandomCurve);
    if (est.peakPitchCentsAbs > estimatedPeakPitchCents) {
      estimatedPeakPitchCents = est.peakPitchCentsAbs;
    }
    if (est.maxVelocitySamplesPerSample > estimatedPeakVelocity) {
      estimatedPeakVelocity = est.maxVelocitySamplesPerSample;
    }
    sumVelSq += est.rmsVelocitySamplesPerSample * est.rmsVelocitySamplesPerSample;
    activeForVel++;
  }
  const estimatedRmsVelocity = activeForVel > 0 ? Math.sqrt(sumVelSq / activeForVel) : 0;

  if (!isStaticBitExact && interpSpec.isExperimental) {
    warnings.push(
      `${interpSpec.experimentalTag}: 1st-order Thiran all-pass fractional delay is experimental under time-varying modulation and NOT proven LTV energy-passive.`,
    );
  }
  if (estimatedPeakPitchCents > 15.0) {
    warnings.push(
      `Peak analytical pitch deviation (${estimatedPeakPitchCents.toFixed(2)} cents) exceeds 15 cents (audible vibrato/chorus regime).`,
    );
  }

  // Freeze policy under modulation (M3.4.33):
  //   - Static or FIR interpolator (linear/cubic): STATIC_SAFE_FREEZE (smoothly ramps mod depth -> 0 before lossless freeze)
  //   - Experimental stateful all-pass interpolator: MODULATED_FREEZE_REJECTED unless static
  const freezePolicy: ModulationFreezePolicy =
    !isStaticBitExact && interpSpec.isExperimental
      ? 'MODULATED_FREEZE_REJECTED'
      : 'STATIC_SAFE_FREEZE';

  return {
    enabled: !isStaticBitExact,
    isStaticBitExact,
    mode: isStaticBitExact ? 'none' : mode,
    modeIndex: isStaticBitExact ? 0 : modulationModeNameToIndex(mode),
    interpolation,
    interpolationIndex: interpolatorNameToIndex(interpolation),
    phaseMode,
    phaseModeIndex: modulationPhaseModeNameToIndex(phaseMode),
    safetyPolicy,
    safetyPolicyIndex: modulationSafetyPolicyToIndex(safetyPolicy),
    smoothRandomCurve,
    activeLineCount,
    dimension,
    sampleRate: sr,
    lines,
    maxDepthMs: Number(maxDepthMs.toFixed(4)),
    maxDepthSamples: Number(maxDepthSamples.toFixed(4)),
    nominalDelaysSamples: nominalCopy,
    minInstantDelaysSamples,
    maxInstantDelaysSamples,
    headroomSamplesPerLine,
    guardSamplesPerLine,
    capacitiesSamples,
    estimatedPeakPitchCents: Number(estimatedPeakPitchCents.toFixed(4)),
    estimatedRmsVelocity: Number(estimatedRmsVelocity.toFixed(8)),
    estimatedPeakVelocity: Number(estimatedPeakVelocity.toFixed(8)),
    freezePolicy,
    isExperimental: !isStaticBitExact && (interpSpec.isExperimental || safetyPolicy === 'experimental'),
    experimentalTag: !isStaticBitExact ? interpSpec.experimentalTag : null,
    causallyValid,
    warnings,
  };
}

/**
 * M3.4.70: Classifies parameter impact for every `stereoFdn` modulation parameter.
 */
export function classifyStereoFdnModulationParamImpact(
  paramName: string,
  requestedValue: number,
  currentHeadroomSamples: number,
  sampleRate: number,
): { impact: ModulationParameterImpact; reason: string } {
  if (!Number.isFinite(requestedValue)) {
    return { impact: 'REJECTED', reason: `Parameter "${paramName}" value must be finite.` };
  }
  switch (paramName) {
    case 'modRateHz':
      if (requestedValue < 0.02 || requestedValue > 12.0) {
        return { impact: 'REJECTED', reason: `modRateHz (${requestedValue}) outside safe bounds [0.02, 12.0] Hz.` };
      }
      return { impact: 'HOT_UPDATE', reason: 'Modulation rate updates phase increments continuously without resetting phase.' };

    case 'modRateSpread':
      if (requestedValue < 0 || requestedValue > 0.85) {
        return { impact: 'REJECTED', reason: `modRateSpread (${requestedValue}) outside [0, 0.85].` };
      }
      return { impact: 'HOT_UPDATE', reason: 'Rate spread updates per-line phase increments cleanly.' };

    case 'modDepthMs': {
      if (requestedValue < 0 || requestedValue > MAX_FLEXIBLE_MOD_DEPTH_MS) {
        return {
          impact: 'REJECTED',
          reason: `modDepthMs (${requestedValue} ms) outside safe bounds [0, ${MAX_FLEXIBLE_MOD_DEPTH_MS}] ms.`,
        };
      }
      const reqSamples = requestedValue * (sampleRate / 1000);
      if (reqSamples > Math.max(0, currentHeadroomSamples - 2)) {
        return {
          impact: 'BUFFER_RESIZE_REQUIRED',
          reason: `Requested modDepthMs (${requestedValue.toFixed(2)} ms = ${reqSamples.toFixed(1)} smp) exceeds pre-allocated buffer headroom (${currentHeadroomSamples} smp); recompilation / buffer resize required.`,
        };
      }
      return { impact: 'HOT_UPDATE', reason: 'Depth fits within pre-allocated headroom; smoothed cleanly in real time.' };
    }

    case 'modulationEnabled':
    case 'modulationMode':
    case 'modInterpolation':
    case 'modulationSafetyPolicy':
    case 'modLineMask':
      return {
        impact: 'RECOMPILE_REQUIRED',
        reason: `Changing "${paramName}" alters buffer headroom, guard stencil, or generator structure; requires deterministic plan recompile.`,
      };

    case 'modPhaseMode':
    case 'modSeed':
      return {
        impact: 'RESET_REQUIRED',
        reason: `Changing "${paramName}" changes deterministic initial phase/PRNG trajectories; requires recompile/reset.`,
      };

    default:
      return { impact: 'HOT_UPDATE', reason: 'Standard runtime parameter.' };
  }
}

/**
 * M3.4.0-B: O(N) Audio-Thread Safe Runtime Parameter Update Guard!
 *
 * Pre-computed `sigmaMaxUpperBound` and `spectralRadiusA` (computed ONCE at preparePlan, NEVER on
 * audio thread!) allow validating RT60 / decay-ratio / modDepth / freeze updates in O(N) time with
 * ZERO allocations and ZERO SVD/power-iteration in the audio thread.
 */
export interface RuntimeUpdateValidationResult {
  allowed: boolean;
  reason: string;
  estimatedPeakLoopBound: number;
}

export function validateStereoFdnRuntimeParamUpdate(params: {
  paramName: string;
  requestedValue: number;
  sigmaMaxAUpperBound: number;
  spectralRadiusA: number;
  freezeEligibility: FreezeEligibilityStatus;
  freezeModPolicy: ModulationFreezePolicy;
  isModulationActive: boolean;
  minLineDelaySamples: number;
  sampleRate: number;
  currentRt60Sec: number;
  currentHfDecayRatio: number;
  currentLfDecayRatio: number;
  absorptionModeIndex: number;
  allocatedHeadroomSamples: number;
  minCausalMarginSamples: number;
}): RuntimeUpdateValidationResult {
  const {
    paramName,
    requestedValue,
    sigmaMaxAUpperBound,
    freezeEligibility,
    freezeModPolicy,
    isModulationActive,
    minLineDelaySamples,
    sampleRate,
    currentRt60Sec,
    currentHfDecayRatio,
    currentLfDecayRatio,
    absorptionModeIndex,
    allocatedHeadroomSamples,
    minCausalMarginSamples,
  } = params;

  if (!Number.isFinite(requestedValue)) {
    return {
      allowed: false,
      reason: `Rejected non-finite update for "${paramName}".`,
      estimatedPeakLoopBound: Number.POSITIVE_INFINITY,
    };
  }

  // 1. Freeze guard (M3.3.0-F + M3.4.33)
  if (paramName === 'freeze' && requestedValue >= 0.5) {
    if (freezeEligibility !== 'FREEZE_SUPPORTED') {
      return {
        allowed: false,
        reason: `Freeze rejected (${freezeEligibility}): feedback matrix A is not certified passive for lossless Freeze.`,
        estimatedPeakLoopBound: sigmaMaxAUpperBound,
      };
    }
    if (isModulationActive && freezeModPolicy === 'MODULATED_FREEZE_REJECTED') {
      return {
        allowed: false,
        reason: 'Freeze rejected (MODULATED_FREEZE_REJECTED): experimental all-pass fractional delay cannot enter lossless Freeze while modulated.',
        estimatedPeakLoopBound: sigmaMaxAUpperBound,
      };
    }
    return { allowed: true, reason: 'Freeze accepted under STATIC_SAFE_FREEZE policy.', estimatedPeakLoopBound: sigmaMaxAUpperBound };
  }

  // 2. Modulation depth headroom & causal minimum delay guard
  if (paramName === 'modDepthMs') {
    if (requestedValue < 0 || requestedValue > MAX_FLEXIBLE_MOD_DEPTH_MS) {
      return {
        allowed: false,
        reason: `Rejected modDepthMs=${requestedValue}: outside [0, ${MAX_FLEXIBLE_MOD_DEPTH_MS}] ms.`,
        estimatedPeakLoopBound: 0,
      };
    }
    const reqSamples = requestedValue * (sampleRate / 1000);
    if (reqSamples > Math.max(0, allocatedHeadroomSamples - 1)) {
      return {
        allowed: false,
        reason: `Rejected modDepthMs=${requestedValue.toFixed(2)} ms (${reqSamples.toFixed(1)} smp): exceeds pre-allocated headroom (${allocatedHeadroomSamples} smp). Recompile required.`,
        estimatedPeakLoopBound: 0,
      };
    }
    if (reqSamples > Math.max(0, minCausalMarginSamples)) {
      return {
        allowed: false,
        reason: `Rejected modDepthMs=${requestedValue.toFixed(2)} ms: violates minimum causal delay margin (${minCausalMarginSamples.toFixed(1)} smp).`,
        estimatedPeakLoopBound: 0,
      };
    }
    return { allowed: true, reason: 'Modulation depth fits pre-allocated headroom and causal bounds.', estimatedPeakLoopBound: 0 };
  }

  if (paramName === 'modRateHz') {
    if (requestedValue < 0.02 || requestedValue > 12.0) {
      return {
        allowed: false,
        reason: `Rejected modRateHz=${requestedValue}: outside [0.02, 12.0] Hz.`,
        estimatedPeakLoopBound: 0,
      };
    }
    return { allowed: true, reason: 'Modulation rate valid.', estimatedPeakLoopBound: 0 };
  }

  // 3. M3.4.0-B: Guard RT60 / decay ratio increases against slightly expansive matrices!
  if (
    absorptionModeIndex >= 1 &&
    (paramName === 'rt60Sec' || paramName === 'hfDecayRatio' || paramName === 'lfDecayRatio')
  ) {
    const candRt60 = paramName === 'rt60Sec' ? requestedValue : currentRt60Sec;
    const candHf = paramName === 'hfDecayRatio' ? requestedValue : currentHfDecayRatio;
    const candLf = paramName === 'lfDecayRatio' ? requestedValue : currentLfDecayRatio;
    if (candRt60 < 0.05 || candRt60 > 60 || candHf < 0.05 || candHf > 2.0 || candLf < 0.1 || candLf > 2.5) {
      return {
        allowed: false,
        reason: `Rejected out-of-range absorption parameter "${paramName}"=${requestedValue}.`,
        estimatedPeakLoopBound: Number.POSITIVE_INFINITY,
      };
    }
    // Worst-case (longest) band RT60 across DC/Mid/Nyq for shortest delay line gives the largest per-line gain g_max!
    const maxBandRt60 =
      absorptionModeIndex === 1
        ? candRt60
        : absorptionModeIndex === 2
          ? Math.max(candRt60, candRt60 * candHf)
          : Math.max(candRt60, candRt60 * candHf, candRt60 * candLf);

    const worstLineGain = computePerLineBroadbandGain(
      Math.max(1, minLineDelaySamples),
      sampleRate,
      maxBandRt60,
    );
    const staticLoopBound = sigmaMaxAUpperBound * worstLineGain;
    // M3.5.0-C: staticLoopBound is a STATIC conservative bound only (NOT a general LTV stability proof).
    // Enforce stricter margin (1e-6 on sigma_max_UB) and additional LTV safety margin when modulation is active.
    const ltvMargin = isModulationActive ? 2e-5 : 1e-5;

    if (sigmaMaxAUpperBound > 1.0 + 1e-6 && staticLoopBound >= 1.0 - ltvMargin) {
      return {
        allowed: false,
        reason: `Rejected "${paramName}"=${requestedValue.toFixed(3)}: static conservative loop bound ${staticLoopBound.toFixed(6)} >= ${(1 - ltvMargin).toFixed(6)} on matrix A (sigma_max_UB=${sigmaMaxAUpperBound.toFixed(6)}); prior valid state preserved.`,
        estimatedPeakLoopBound: staticLoopBound,
      };
    }
    return {
      allowed: true,
      reason: isModulationActive
        ? `Static conservative loop bound ${staticLoopBound.toFixed(6)} < 1.0 (necessary check only; LTV stability requires empirical stress qualification).`
        : `Static conservative loop bound ${staticLoopBound.toFixed(6)} < 1.0.`,
      estimatedPeakLoopBound: staticLoopBound,
    };
  }

  return { allowed: true, reason: 'Parameter update valid.', estimatedPeakLoopBound: 0 };
}

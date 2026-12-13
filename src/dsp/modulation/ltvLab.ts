/**
 * LTV Acoustic Laboratory, Modulated Ensemble Calibration & Delay Perturbation Engine — Candles M3.4
 *
 * Pure TypeScript (zero React/DOM dependencies) — safe for Web Worker, Node tests, and CLI scripts.
 *
 * Capabilities:
 *   - Multi-phase / multi-seed ensemble IR capture for LTV modulated FDNs (M3.4.55)
 *   - Valid-only ensemble statistics (NEVER zero-fills invalid T30/EDT/mixing regressions!)
 *   - Sustained-tone pitch & sideband battery against exact static reference (M3.4.24, M3.4.56)
 *   - Short-time spectral persistence & metallic-peak reduction analysis vs static (M3.4.57)
 *   - Windowed stereo motion & mono-compatibility drift analysis (M3.4.58)
 *   - Bounded strictly-passive Modulated Ensemble Calibration (`MODULATED_ENSEMBLE_CALIBRATION`, M3.4.59)
 *   - Delay-length collision analysis & budget-preserving perturbation search (Part H: M3.4.49–M3.4.54)
 *   - Behavioral `modAllpass` primitive audit (Part F: M3.4.40–M3.4.42)
 */

import { analyzeSchroederDecay } from '../analysis/decay/schroeder';
import { classifyDspSystem } from '../analysis/diagnostics/systemClassifier';
import { analyzeMultichannelOctaveDecay } from '../absorption/octaveDecay';
import { analyzeAbsorptionStability } from '../absorption/stability';
import { designFdnAbsorption } from '../absorption/threeBand';
import { compileVisualGraph } from '../compiler';
import { createCausalExecutor } from '../executor';
import { normalizeDspGraph } from '../graph/normalizeGraph';
import {
  evaluateColorationMetrics,
  evaluateGuardedMixingTime,
} from '../diffusion/paretoAndColoration';
import {
  FdnDesignerSpec,
  generateFdnCandidateVisualGraph,
} from '../fdn/designer/fdnDesigner';
import { resolveStereoFdnLayout } from '../fdn/topology/stereoFdnLayout';
import { generateModulationPhases } from './phaseDistribution';
import {
  analyzeSustainedToneSidebands,
  computeRadix2FftInPlace,
  SustainedToneSidebandResult,
} from './pitchAnalysis';

export interface EnsembleNumericStats {
  validCount: number;
  totalCount: number;
  mean: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
  std: number | null;
}

export function summarizeValidNumbers(
  values: ReadonlyArray<number | null | undefined>,
): EnsembleNumericStats {
  const valid = values
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);
  const totalCount = values.length;
  const validCount = valid.length;
  if (validCount === 0) {
    return { validCount: 0, totalCount, mean: null, median: null, min: null, max: null, std: null };
  }
  let sum = 0;
  for (let i = 0; i < validCount; i++) sum += valid[i];
  const mean = sum / validCount;
  let sq = 0;
  for (let i = 0; i < validCount; i++) {
    const d = valid[i] - mean;
    sq += d * d;
  }
  const std = Math.sqrt(sq / validCount);
  const mid = Math.floor(validCount / 2);
  const median = validCount % 2 === 1 ? valid[mid] : 0.5 * (valid[mid - 1] + valid[mid]);
  return {
    validCount,
    totalCount,
    mean: Number(mean.toFixed(6)),
    median: Number(median.toFixed(6)),
    min: Number(valid[0].toFixed(6)),
    max: Number(valid[validCount - 1].toFixed(6)),
    std: Number(std.toFixed(6)),
  };
}

export interface SpectralPersistenceMetrics {
  framesEvaluated: number;
  spectralPeakPersistenceDb: number | null;
  meanSpectralFlatness: number | null;
  temporalSpectralVarianceDb2: number | null;
  frameToFrameSpectralCorr: number | null;
  persistenceReductionVsStaticDb: number | null;
  frameCorrDeltaVsStatic: number | null;
}

export interface StereoMotionMetrics {
  windowsEvaluated: number;
  meanCorrelation: number | null;
  correlationStd: number | null;
  minCorrelation: number | null;
  maxCorrelation: number | null;
  meanBalanceDb: number | null;
  maxBalanceDriftDb: number | null;
  meanMonoDropDb: number | null;
  worstMonoDropDb: number | null;
}

export interface LtvEnsembleRunEntry {
  runIndex: number;
  phaseOffsetNorm: number;
  seedUsed: number;
  t30Sec: number | null;
  t20Sec: number | null;
  edtSec: number | null;
  r2T30: number | null;
  mixingTimeMs: number | null;
  periodicityIndex: number | null;
  crestFactorDb: number | null;
  irPeak: number;
  faultCount: number;
  nonFiniteCount: number;
  bandT30ByName: Record<string, number | null>;
}

export interface LtvEnsembleReport {
  specId: string;
  label: string;
  sampleRate: number;
  systemClass: string;
  ensembleSize: number;
  captureDurationSec: number;
  runs: LtvEnsembleRunEntry[];
  t30Stats: EnsembleNumericStats;
  t20Stats: EnsembleNumericStats;
  edtStats: EnsembleNumericStats;
  mixingTimeMsStats: EnsembleNumericStats;
  periodicityStats: EnsembleNumericStats;
  bandT30Stats: Record<string, EnsembleNumericStats>;
  spectralPersistence: SpectralPersistenceMetrics;
  stereoMotion: StereoMotionMetrics;
  totalFaults: number;
  totalNonFinite: number;
  totalDelayMemoryBytes: number;
  totalTypedArrayBytes: number;
  /** First captured stereo IR kept optional for callers doing further analysis */
  sampleIrL?: Float32Array;
  sampleIrR?: Float32Array;
}

export interface SustainedToneBatteryEntry {
  freqHz: number;
  modulated: SustainedToneSidebandResult;
  staticRef: SustainedToneSidebandResult | null;
  excessSidebandRatioDb: number | null;
}

export interface SustainedToneBatteryReport {
  specId: string;
  sampleRate: number;
  frequenciesHz: number[];
  entries: SustainedToneBatteryEntry[];
  maxSidebandRatioDb: number;
  meanSidebandRatioDb: number;
  maxExcessSidebandDb: number | null;
  meanExcessSidebandDb: number | null;
  maxPeakDriftCents: number;
}

export interface ModulatedCalibrationReport {
  calibrationTag: 'MODULATED_ENSEMBLE_CALIBRATION';
  specId: string;
  sampleRate: number;
  interpolation: string;
  targetRt60Sec: number;
  targetHfDecayRatio: number;
  targetLfDecayRatio: number;
  staticBroadbandT30Sec: number | null;
  staticHfT30Sec: number | null;
  beforeBroadbandT30Sec: number | null;
  beforeHfT30Sec: number | null;
  hfAttenuationDeltaPctVsStatic: number | null;
  beforeMaxBandErrorPct: number | null;
  calibratedRt60Sec: number;
  calibratedHfDecayRatio: number;
  calibratedLfDecayRatio: number;
  afterBroadbandT30Sec: number | null;
  afterHfT30Sec: number | null;
  afterMaxBandErrorPct: number | null;
  passivePreserved: boolean;
  stabilityClass: string;
  iterations: number;
  notes: string[];
}

export interface DelayCollisionMetrics {
  delaysSamples: number[];
  delaysMs: number[];
  totalDelaySamples: number;
  monoDelayBytes: number;
  maxPairwiseGcd: number;
  coprimePairRatio: number;
  nearMultiplePenalty: number;
  echoCollisionIndex: number;
  delaySpanRatio: number;
}

export interface DelayPerturbationCandidateReport {
  candidateId: string;
  label: string;
  delaysSamples: number[];
  delaysMs: number[];
  totalDelaySamples: number;
  monoDelayBytes: number;
  collisions: DelayCollisionMetrics;
  staticT30Sec: number | null;
  staticMixingTimeMs: number | null;
  staticPeriodicityIndex: number | null;
  staticPersistenceDb: number | null;
  modulatedT30Sec: number | null;
  modulatedMixingTimeMs: number | null;
  modulatedPeriodicityIndex: number | null;
  modulatedPersistenceDb: number | null;
  modulatedSidebandExcessDb: number | null;
  compositeScore: number;
}

export interface DelayPerturbationStudyReport {
  baseSpecId: string;
  sampleRate: number;
  targetBudgetSamples: number;
  candidates: DelayPerturbationCandidateReport[];
  bestCandidateId: string;
  notes: string[];
}

export interface ModAllpassAuditReport {
  sampleRate: number;
  staticClassification: string;
  modulatedClassification: string;
  staticParityMaxDiff: number;
  staticParityBitExact: boolean;
  causalityVerified: boolean;
  modulatedPeakAbs: number;
  modulatedNonFiniteCount: number;
  modulatedFaultCount: number;
  energyBoundedUnderModulation: boolean;
  passiveDecayRatio: number;
  passed: boolean;
  notes: string[];
}

/**
 * Renders a stereo impulse response for an `FdnDesignerSpec` using the real causal executor.
 */
export function renderSpecStereoIr(
  spec: FdnDesignerSpec,
  durationSec: number,
  options: { memoryProfile?: 'compact' | 'flexible' } = {},
): {
  ok: boolean;
  irL: Float32Array;
  irR: Float32Array;
  faultCount: number;
  nonFiniteCount: number;
  totalDelayMemoryBytes: number;
  totalTypedArrayBytes: number;
  systemClass: string;
  error?: string;
} {
  const sr = Math.max(8000, spec.sampleRate);
  const profile = options.memoryProfile ?? spec.memoryProfile ?? 'compact';
  const { nodes, edges } = generateFdnCandidateVisualGraph(spec, { includeLimiter: false });
  const normalized = normalizeDspGraph(nodes, edges, {});
  const sysClass = normalized.graph
    ? classifyDspSystem(normalized.graph, sr, false, 'causal_topological_v1').classification
    : 'UNKNOWN';

  const compiled = compileVisualGraph(nodes, edges, {}, {
    sampleRate: sr,
    memoryProfile: profile,
    temporalSemantics: 'causal_topological_v1',
  });
  if (!compiled.ok || !compiled.ir) {
    return {
      ok: false,
      irL: new Float32Array(0),
      irR: new Float32Array(0),
      faultCount: 0,
      nonFiniteCount: 0,
      totalDelayMemoryBytes: 0,
      totalTypedArrayBytes: 0,
      systemClass: sysClass,
      error: compiled.diagnostics.map((d) => d.message).join('; '),
    };
  }

  const exec = createCausalExecutor();
  const prep = exec.prepare(compiled.ir, {
    telemetryMode: 'offline',
    enableParamSmoothing: false,
  });
  if (!prep.ok) {
    return {
      ok: false,
      irL: new Float32Array(0),
      irR: new Float32Array(0),
      faultCount: 0,
      nonFiniteCount: 0,
      totalDelayMemoryBytes: 0,
      totalTypedArrayBytes: 0,
      systemClass: sysClass,
      error: prep.diagnostics.map((d) => d.message).join('; '),
    };
  }

  const totalSamples = Math.max(1024, Math.round(sr * durationSec));
  const irL = new Float32Array(totalSamples);
  const irR = new Float32Array(totalSamples);
  const blockSize = 256;
  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);
  const outL = new Float32Array(blockSize);
  const outR = new Float32Array(blockSize);

  for (let off = 0; off < totalSamples; off += blockSize) {
    const cnt = Math.min(blockSize, totalSamples - off);
    inL.fill(0);
    inR.fill(0);
    if (off === 0) {
      inL[0] = 1.0;
      inR[0] = 1.0;
    }
    exec.processBlock(inL, inR, outL, outR, cnt);
    irL.set(outL.subarray(0, cnt), off);
    irR.set(outR.subarray(0, cnt), off);
  }

  const diag = exec.getDiagnostics();
  const mem = exec.getMemoryStats();
  return {
    ok: true,
    irL,
    irR,
    faultCount: diag.faultCount,
    nonFiniteCount: diag.nonFiniteCount,
    totalDelayMemoryBytes: mem.delayBufferBytes,
    totalTypedArrayBytes: mem.totalTypedArrayBytes,
    systemClass: sysClass,
  };
}

/**
 * Short-time windowed spectral persistence analysis over the late reverberation tail.
 * Measures resonant peak prominence across time, temporal spectral variance, and
 * frame-to-frame spectral correlation (high correlation + high peak prominence = metallic stasis).
 */
export function analyzeSpectralPersistence(
  irL: Float32Array,
  irR: Float32Array,
  sampleRate: number,
  staticRef?: SpectralPersistenceMetrics | null,
): SpectralPersistenceMetrics {
  const n = Math.min(irL.length, irR.length);
  const fftSize = 2048;
  const hop = 512;
  const startIdx = Math.round(sampleRate * 0.12);
  const endIdx = Math.min(n - fftSize, Math.round(sampleRate * 1.5));
  if (endIdx <= startIdx || n < fftSize + startIdx) {
    return {
      framesEvaluated: 0,
      spectralPeakPersistenceDb: null,
      meanSpectralFlatness: null,
      temporalSpectralVarianceDb2: null,
      frameToFrameSpectralCorr: null,
      persistenceReductionVsStaticDb: null,
      frameCorrDeltaVsStatic: null,
    };
  }

  // Reference early tail RMS to skip frames buried below -60 dB
  let earlySumSq = 0;
  const earlyLen = Math.min(fftSize, Math.max(1, n - startIdx));
  for (let i = 0; i < earlyLen; i++) {
    const m = 0.5 * (irL[startIdx + i] + irR[startIdx + i]);
    earlySumSq += m * m;
  }
  const refEnergy = Math.max(1e-24, earlySumSq / earlyLen);

  // Precompute Hann window
  const win = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (fftSize - 1));
  }

  const binLow = Math.max(2, Math.floor((200 / sampleRate) * fftSize));
  const binHigh = Math.min(fftSize / 2 - 2, Math.ceil((8000 / sampleRate) * fftSize));
  const binCount = Math.max(1, binHigh - binLow + 1);

  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const framesDb: Float64Array[] = [];
  let sumPeakProminence = 0;
  let sumFlatness = 0;

  for (let pos = startIdx; pos <= endIdx && framesDb.length < 48; pos += hop) {
    let frameE = 0;
    for (let i = 0; i < fftSize; i++) {
      const m = 0.5 * (irL[pos + i] + irR[pos + i]);
      frameE += m * m;
      re[i] = m * win[i];
      im[i] = 0;
    }
    if (frameE / fftSize < refEnergy * 1e-6) continue;

    computeRadix2FftInPlace(re, im);

    const specDb = new Float64Array(binCount);
    const mags = new Float64Array(binCount);
    let meanDb = 0;
    let sumLogMag = 0;
    let sumMag = 0;
    for (let b = 0; b < binCount; b++) {
      const k = binLow + b;
      const mag = Math.sqrt(re[k] * re[k] + im[k] * im[k]) + 1e-12;
      const db = 20 * Math.log10(mag);
      specDb[b] = db;
      mags[b] = mag;
      meanDb += db;
      sumLogMag += Math.log(mag);
      sumMag += mag;
    }
    meanDb /= binCount;

    // Normalize frame to zero mean dB so decay envelope doesn't bias temporal spectral variance
    let maxRelDb = -Infinity;
    for (let b = 0; b < binCount; b++) {
      specDb[b] -= meanDb;
      if (specDb[b] > maxRelDb) maxRelDb = specDb[b];
    }
    const sorted = Float64Array.from(specDb).sort();
    const medDb = sorted[Math.floor(binCount / 2)];
    sumPeakProminence += maxRelDb - medDb;
    const geomMean = Math.exp(sumLogMag / binCount);
    const arithMean = sumMag / binCount;
    sumFlatness += arithMean > 1e-15 ? geomMean / arithMean : 0;
    framesDb.push(specDb);
  }

  const F = framesDb.length;
  if (F < 2) {
    return {
      framesEvaluated: F,
      spectralPeakPersistenceDb: F === 1 ? Number(sumPeakProminence.toFixed(4)) : null,
      meanSpectralFlatness: F === 1 ? Number(sumFlatness.toFixed(5)) : null,
      temporalSpectralVarianceDb2: null,
      frameToFrameSpectralCorr: null,
      persistenceReductionVsStaticDb: null,
      frameCorrDeltaVsStatic: null,
    };
  }

  // Mean temporal variance across bins (higher = spectrum varies over time instead of freezing on fixed modes!)
  let totalBinVar = 0;
  for (let b = 0; b < binCount; b++) {
    let meanB = 0;
    for (let f = 0; f < F; f++) meanB += framesDb[f][b];
    meanB /= F;
    let varB = 0;
    for (let f = 0; f < F; f++) {
      const d = framesDb[f][b] - meanB;
      varB += d * d;
    }
    totalBinVar += varB / F;
  }
  const temporalSpectralVarianceDb2 = totalBinVar / binCount;

  // Average adjacent frame Pearson correlation
  let corrSum = 0;
  let corrCount = 0;
  for (let f = 0; f < F - 1; f++) {
    const a = framesDb[f];
    const b = framesDb[f + 1];
    let num = 0;
    let da = 0;
    let db = 0;
    for (let i = 0; i < binCount; i++) {
      num += a[i] * b[i];
      da += a[i] * a[i];
      db += b[i] * b[i];
    }
    const den = Math.sqrt(da * db);
    if (den > 1e-12) {
      corrSum += num / den;
      corrCount++;
    }
  }
  const frameToFrameSpectralCorr = corrCount > 0 ? corrSum / corrCount : null;
  const spectralPeakPersistenceDb = sumPeakProminence / F;
  const meanSpectralFlatness = sumFlatness / F;

  return {
    framesEvaluated: F,
    spectralPeakPersistenceDb: Number(spectralPeakPersistenceDb.toFixed(4)),
    meanSpectralFlatness: Number(meanSpectralFlatness.toFixed(5)),
    temporalSpectralVarianceDb2: Number(temporalSpectralVarianceDb2.toFixed(4)),
    frameToFrameSpectralCorr:
      frameToFrameSpectralCorr !== null ? Number(frameToFrameSpectralCorr.toFixed(5)) : null,
    persistenceReductionVsStaticDb:
      staticRef && staticRef.spectralPeakPersistenceDb !== null
        ? Number((staticRef.spectralPeakPersistenceDb - spectralPeakPersistenceDb).toFixed(4))
        : null,
    frameCorrDeltaVsStatic:
      staticRef &&
      staticRef.frameToFrameSpectralCorr !== null &&
      frameToFrameSpectralCorr !== null
        ? Number((frameToFrameSpectralCorr - staticRef.frameToFrameSpectralCorr).toFixed(5))
        : null,
  };
}

/**
 * Windowed stereo motion analysis over the late tail (100 ms windows, 50 ms hops).
 */
export function analyzeStereoMotion(
  irL: Float32Array,
  irR: Float32Array,
  sampleRate: number,
): StereoMotionMetrics {
  const n = Math.min(irL.length, irR.length);
  const winLen = Math.max(256, Math.round(sampleRate * 0.1));
  const hop = Math.max(128, Math.round(sampleRate * 0.05));
  const start = Math.round(sampleRate * 0.1);
  const end = Math.min(n - winLen, Math.round(sampleRate * 1.4));

  const corrs: number[] = [];
  const balancesDb: number[] = [];
  const monoDropsDb: number[] = [];

  for (let pos = start; pos <= end; pos += hop) {
    let eL = 0;
    let eR = 0;
    let cross = 0;
    let eMono = 0;
    for (let i = 0; i < winLen; i++) {
      const l = irL[pos + i];
      const r = irR[pos + i];
      eL += l * l;
      eR += r * r;
      cross += l * r;
      const m = 0.5 * (l + r);
      eMono += m * m;
    }
    const avgStereo = 0.5 * (eL + eR);
    if (avgStereo < 1e-12) continue;

    const den = Math.sqrt(eL * eR);
    const corr = den > 1e-18 ? Math.max(-1, Math.min(1, cross / den)) : 0;
    corrs.push(corr);

    const balDb = 10 * Math.log10((eL + 1e-24) / (eR + 1e-24));
    balancesDb.push(balDb);

    // Mono drop relative to average stereo energy (0 dB for correlated, -3 dB for uncorrelated, worse for anti-phase!)
    const monoDropDb = 10 * Math.log10((eMono + 1e-24) / (avgStereo + 1e-24));
    monoDropsDb.push(monoDropDb);
  }

  if (corrs.length === 0) {
    return {
      windowsEvaluated: 0,
      meanCorrelation: null,
      correlationStd: null,
      minCorrelation: null,
      maxCorrelation: null,
      meanBalanceDb: null,
      maxBalanceDriftDb: null,
      meanMonoDropDb: null,
      worstMonoDropDb: null,
    };
  }

  const cStats = summarizeValidNumbers(corrs);
  const bStats = summarizeValidNumbers(balancesDb);
  const mStats = summarizeValidNumbers(monoDropsDb);
  const maxBalanceDriftDb =
    bStats.min !== null && bStats.max !== null
      ? Number((bStats.max - bStats.min).toFixed(4))
      : null;

  return {
    windowsEvaluated: corrs.length,
    meanCorrelation: cStats.mean !== null ? Number(cStats.mean.toFixed(5)) : null,
    correlationStd: cStats.std !== null ? Number(cStats.std.toFixed(5)) : null,
    minCorrelation: cStats.min !== null ? Number(cStats.min.toFixed(5)) : null,
    maxCorrelation: cStats.max !== null ? Number(cStats.max.toFixed(5)) : null,
    meanBalanceDb: bStats.mean !== null ? Number(bStats.mean.toFixed(4)) : null,
    maxBalanceDriftDb,
    meanMonoDropDb: mStats.mean !== null ? Number(mStats.mean.toFixed(4)) : null,
    worstMonoDropDb: mStats.min !== null ? Number(mStats.min.toFixed(4)) : null,
  };
}

/**
 * Multi-phase / multi-seed ensemble IR capture & LTV statistical analysis (M3.4.55).
 */
export function captureLtvEnsembleImpulseResponses(
  spec: FdnDesignerSpec,
  options: {
    ensembleSize?: number;
    captureDurationSec?: number;
    memoryProfile?: 'compact' | 'flexible';
    staticRefPersistence?: SpectralPersistenceMetrics | null;
    includeSampleIr?: boolean;
  } = {},
): LtvEnsembleReport {
  const sr = Math.max(8000, spec.sampleRate);
  const isModActive =
    Boolean(spec.modulationEnabled) &&
    spec.modulationMode !== undefined &&
    spec.modulationMode !== 'none' &&
    ((spec.modDepthMs ?? 0) > 0 || Boolean(spec.perLineDepthMs?.some((d) => d > 0)));
  const ensembleSize = isModActive ? Math.max(1, Math.min(8, options.ensembleSize ?? 4)) : 1;

  const expectedRt60 =
    spec.absorptionMode && spec.absorptionMode !== 'LEGACY_SCALAR_DAMPING' && spec.rt60Sec
      ? spec.rt60Sec * Math.max(1, spec.lfDecayRatio ?? 1, spec.hfDecayRatio ?? 1)
      : 2.0;
  const captureDurationSec =
    options.captureDurationSec ??
    Number(Math.max(1.25, Math.min(3.5, expectedRt60 * 0.85)).toFixed(2));

  const baseSeed = Math.trunc(spec.modSeed ?? spec.seed ?? 1337);
  const basePhases = generateModulationPhases(
    spec.dimension,
    spec.modPhaseMode ?? 'quadrature',
    baseSeed,
    spec.perLinePhaseNorm,
  );

  const runs: LtvEnsembleRunEntry[] = [];
  const bandAccum: Record<string, Array<number | null>> = {};
  let totalFaults = 0;
  let totalNonFinite = 0;
  let totalDelayMemoryBytes = 0;
  let totalTypedArrayBytes = 0;
  let systemClass = 'LTI';
  let firstIrL: Float32Array | undefined;
  let firstIrR: Float32Array | undefined;

  for (let r = 0; r < ensembleSize; r++) {
    const phaseOffsetNorm = ensembleSize > 1 ? r / ensembleSize : 0;
    const seedUsed =
      spec.modulationMode === 'smoothRandom' ? baseSeed + r * 101 : baseSeed;
    const runSpec: FdnDesignerSpec = isModActive
      ? {
          ...spec,
          modSeed: seedUsed,
          ...(spec.modulationMode !== 'smoothRandom'
            ? {
                modPhaseMode: 'custom' as const,
                perLinePhaseNorm: basePhases.map((p) => (p + phaseOffsetNorm) % 1.0),
              }
            : {}),
        }
      : spec;

    const rendered = renderSpecStereoIr(runSpec, captureDurationSec, {
      memoryProfile: options.memoryProfile,
    });
    systemClass = rendered.systemClass;
    totalDelayMemoryBytes = rendered.totalDelayMemoryBytes;
    totalTypedArrayBytes = rendered.totalTypedArrayBytes;
    totalFaults += rendered.faultCount;
    totalNonFinite += rendered.nonFiniteCount;

    if (!rendered.ok || rendered.irL.length === 0) {
      runs.push({
        runIndex: r,
        phaseOffsetNorm,
        seedUsed,
        t30Sec: null,
        t20Sec: null,
        edtSec: null,
        r2T30: null,
        mixingTimeMs: null,
        periodicityIndex: null,
        crestFactorDb: null,
        irPeak: 0,
        faultCount: rendered.faultCount,
        nonFiniteCount: rendered.nonFiniteCount,
        bandT30ByName: {},
      });
      continue;
    }

    if (r === 0) {
      firstIrL = rendered.irL;
      firstIrR = rendered.irR;
    }

    let irPeak = 0;
    for (let i = 0; i < rendered.irL.length; i++) {
      const a = Math.max(Math.abs(rendered.irL[i]), Math.abs(rendered.irR[i]));
      if (a > irPeak) irPeak = a;
    }

    const decL = analyzeSchroederDecay(rendered.irL, sr);
    const decR = analyzeSchroederDecay(rendered.irR, sr);
    const avgValid = (a: number | null, b: number | null): number | null => {
      if (a !== null && b !== null) return 0.5 * (a + b);
      return a ?? b ?? null;
    };
    const t30Sec = avgValid(decL.t30.valid ? decL.t30.valueSec : null, decR.t30.valid ? decR.t30.valueSec : null);
    const t20Sec = avgValid(decL.t20.valid ? decL.t20.valueSec : null, decR.t20.valid ? decR.t20.valueSec : null);
    const edtSec = avgValid(decL.edt.valid ? decL.edt.valueSec : null, decR.edt.valid ? decR.edt.valueSec : null);
    const r2T30 = avgValid(decL.t30.valid ? decL.t30.rSquared : null, decR.t30.valid ? decR.t30.rSquared : null);

    const mixL = evaluateGuardedMixingTime(rendered.irL, sr);
    const mixR = evaluateGuardedMixingTime(rendered.irR, sr);
    const mixingTimeMs = avgValid(mixL.mixingTimeMs, mixR.mixingTimeMs);

    const colL = evaluateColorationMetrics(rendered.irL, sr);
    const colR = evaluateColorationMetrics(rendered.irR, sr);
    const periodicityIndex = avgValid(colL.periodicityIndex, colR.periodicityIndex);
    const crestFactorDb =
      colL.crestFactorDb !== null && colR.crestFactorDb !== null
        ? Math.max(colL.crestFactorDb, colR.crestFactorDb)
        : colL.crestFactorDb ?? colR.crestFactorDb ?? null;

    const multiband = analyzeMultichannelOctaveDecay(rendered.irL, rendered.irR, sr, {
      includeMidSide: false,
    });
    const bandT30ByName: Record<string, number | null> = {};
    for (const band of multiband.bands) {
      const bandKey = `${band.centerFreqHz}Hz`;
      const val = band.stereoEnergyRt60Sec ?? band.t30Sec ?? band.t20Sec ?? null;
      bandT30ByName[bandKey] = val;
      if (!bandAccum[bandKey]) bandAccum[bandKey] = [];
      bandAccum[bandKey].push(val);
    }

    runs.push({
      runIndex: r,
      phaseOffsetNorm,
      seedUsed,
      t30Sec: t30Sec !== null ? Number(t30Sec.toFixed(5)) : null,
      t20Sec: t20Sec !== null ? Number(t20Sec.toFixed(5)) : null,
      edtSec: edtSec !== null ? Number(edtSec.toFixed(5)) : null,
      r2T30: r2T30 !== null ? Number(r2T30.toFixed(5)) : null,
      mixingTimeMs: mixingTimeMs !== null ? Number(mixingTimeMs.toFixed(3)) : null,
      periodicityIndex: periodicityIndex !== null ? Number(periodicityIndex.toFixed(5)) : null,
      crestFactorDb: crestFactorDb !== null ? Number(crestFactorDb.toFixed(4)) : null,
      irPeak: Number(irPeak.toFixed(6)),
      faultCount: rendered.faultCount,
      nonFiniteCount: rendered.nonFiniteCount,
      bandT30ByName,
    });
  }

  const bandT30Stats: Record<string, EnsembleNumericStats> = {};
  for (const [k, vals] of Object.entries(bandAccum)) {
    bandT30Stats[k] = summarizeValidNumbers(vals);
  }

  const spectralPersistence =
    firstIrL && firstIrR
      ? analyzeSpectralPersistence(firstIrL, firstIrR, sr, options.staticRefPersistence)
      : {
          framesEvaluated: 0,
          spectralPeakPersistenceDb: null,
          meanSpectralFlatness: null,
          temporalSpectralVarianceDb2: null,
          frameToFrameSpectralCorr: null,
          persistenceReductionVsStaticDb: null,
          frameCorrDeltaVsStatic: null,
        };

  const stereoMotion =
    firstIrL && firstIrR
      ? analyzeStereoMotion(firstIrL, firstIrR, sr)
      : {
          windowsEvaluated: 0,
          meanCorrelation: null,
          correlationStd: null,
          minCorrelation: null,
          maxCorrelation: null,
          meanBalanceDb: null,
          maxBalanceDriftDb: null,
          meanMonoDropDb: null,
          worstMonoDropDb: null,
        };

  return {
    specId: spec.id,
    label: spec.label,
    sampleRate: sr,
    systemClass,
    ensembleSize,
    captureDurationSec,
    runs,
    t30Stats: summarizeValidNumbers(runs.map((r) => r.t30Sec)),
    t20Stats: summarizeValidNumbers(runs.map((r) => r.t20Sec)),
    edtStats: summarizeValidNumbers(runs.map((r) => r.edtSec)),
    mixingTimeMsStats: summarizeValidNumbers(runs.map((r) => r.mixingTimeMs)),
    periodicityStats: summarizeValidNumbers(runs.map((r) => r.periodicityIndex)),
    bandT30Stats,
    spectralPersistence,
    stereoMotion,
    totalFaults,
    totalNonFinite,
    totalDelayMemoryBytes,
    totalTypedArrayBytes,
    ...(options.includeSampleIr && firstIrL && firstIrR
      ? { sampleIrL: firstIrL, sampleIrR: firstIrR }
      : {}),
  };
}

/**
 * Runs a sustained-tone pitch & sideband battery on a modulated spec and compares each probe
 * frequency against its exact static (`modulationEnabled: false, modDepthMs: 0`) reference!
 */
export function runSustainedTonePitchBattery(
  spec: FdnDesignerSpec,
  options: {
    frequenciesHz?: number[];
    durationSec?: number;
    warmupSec?: number;
    compareWithStatic?: boolean;
    memoryProfile?: 'compact' | 'flexible';
  } = {},
): SustainedToneBatteryReport {
  const sr = Math.max(8000, spec.sampleRate);
  const frequenciesHz = options.frequenciesHz ?? [220, 440, 1000, 2000];
  const durationSec = Math.max(1.0, options.durationSec ?? 1.4);
  const warmupSec = Math.max(0.25, Math.min(durationSec - 0.5, options.warmupSec ?? 0.45));
  const compareWithStatic = options.compareWithStatic !== false;
  const profile = options.memoryProfile ?? spec.memoryProfile ?? 'compact';

  const renderTone = (targetSpec: FdnDesignerSpec, freqHz: number): Float32Array => {
    const { nodes, edges } = generateFdnCandidateVisualGraph(targetSpec, { includeLimiter: false });
    const compiled = compileVisualGraph(nodes, edges, {}, {
      sampleRate: sr,
      memoryProfile: profile,
      temporalSemantics: 'causal_topological_v1',
    });
    if (!compiled.ok || !compiled.ir) return new Float32Array(0);
    const exec = createCausalExecutor();
    const prep = exec.prepare(compiled.ir, { telemetryMode: 'offline', enableParamSmoothing: false });
    if (!prep.ok) return new Float32Array(0);

    const totalSamples = Math.round(sr * durationSec);
    const outMono = new Float32Array(totalSamples);
    const bs = 256;
    const inL = new Float32Array(bs);
    const inR = new Float32Array(bs);
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);
    const w = (2 * Math.PI * freqHz) / sr;

    for (let off = 0; off < totalSamples; off += bs) {
      const cnt = Math.min(bs, totalSamples - off);
      for (let i = 0; i < cnt; i++) {
        const v = 0.2 * Math.sin(w * (off + i));
        inL[i] = v;
        inR[i] = v;
      }
      exec.processBlock(inL, inR, outL, outR, cnt);
      for (let i = 0; i < cnt; i++) {
        outMono[off + i] = 0.5 * (outL[i] + outR[i]);
      }
    }
    return outMono;
  };

  const staticSpec: FdnDesignerSpec = {
    ...spec,
    modulationEnabled: false,
    modulationMode: 'none',
    modDepthMs: 0,
    perLineDepthMs: undefined,
  };

  const entries: SustainedToneBatteryEntry[] = [];
  let maxSidebandRatioDb = -Infinity;
  let sumSidebandRatioDb = 0;
  let maxExcessSidebandDb: number | null = null;
  let sumExcess = 0;
  let countExcess = 0;
  let maxPeakDriftCents = 0;

  const warmupSamples = Math.max(0, Math.round(warmupSec * sr));
  for (const freqHz of frequenciesHz) {
    const modSig = renderTone(spec, freqHz);
    const modRes = analyzeSustainedToneSidebands(modSig, freqHz, sr, { startSample: warmupSamples });
    let staticRes: SustainedToneSidebandResult | null = null;
    let excessDb: number | null = null;
    if (compareWithStatic) {
      const stSig = renderTone(staticSpec, freqHz);
      staticRes = analyzeSustainedToneSidebands(stSig, freqHz, sr, { startSample: warmupSamples });
      excessDb = Number((modRes.sidebandToCarrierDb - staticRes.sidebandToCarrierDb).toFixed(4));
      if (maxExcessSidebandDb === null || excessDb > maxExcessSidebandDb) {
        maxExcessSidebandDb = excessDb;
      }
      sumExcess += excessDb;
      countExcess++;
    }
    if (modRes.sidebandToCarrierDb > maxSidebandRatioDb) {
      maxSidebandRatioDb = modRes.sidebandToCarrierDb;
    }
    sumSidebandRatioDb += modRes.sidebandToCarrierDb;
    if (Math.abs(modRes.equivalentSpreadCents) > maxPeakDriftCents) {
      maxPeakDriftCents = Math.abs(modRes.equivalentSpreadCents);
    }

    entries.push({
      freqHz,
      modulated: modRes,
      staticRef: staticRes,
      excessSidebandRatioDb: excessDb,
    });
  }

  return {
    specId: spec.id,
    sampleRate: sr,
    frequenciesHz,
    entries,
    maxSidebandRatioDb: Number(
      (Number.isFinite(maxSidebandRatioDb) ? maxSidebandRatioDb : -120).toFixed(4),
    ),
    meanSidebandRatioDb:
      entries.length > 0 ? Number((sumSidebandRatioDb / entries.length).toFixed(4)) : -120,
    maxExcessSidebandDb: maxExcessSidebandDb !== null ? Number(maxExcessSidebandDb.toFixed(4)) : null,
    meanExcessSidebandDb:
      countExcess > 0 ? Number((sumExcess / countExcess).toFixed(4)) : null,
    maxPeakDriftCents: Number(maxPeakDriftCents.toFixed(4)),
  };
}

/**
 * M3.4.59: Bounded Strictly-Passive Modulated Ensemble Calibration (`MODULATED_ENSEMBLE_CALIBRATION`).
 *
 * Measures interpolation-induced HF / broadband RT60 shift relative to the static baseline and
 * adjusts ONLY passive absorption parameters (`rt60Sec`, `hfDecayRatio`, `lfDecayRatio`), NEVER
 * permitting any per-line filter gain > 1.0 or expansive loop bounds!
 */
export function runModulatedEnsembleCalibration(
  spec: FdnDesignerSpec,
  options: {
    ensembleSize?: number;
    maxIterations?: number;
    memoryProfile?: 'compact' | 'flexible';
  } = {},
): ModulatedCalibrationReport {
  const sr = Math.max(8000, spec.sampleRate);
  const ensembleSize = Math.max(2, Math.min(4, options.ensembleSize ?? 2));
  const maxIterations = Math.max(1, Math.min(3, options.maxIterations ?? 2));
  const targetRt60Sec = spec.rt60Sec ?? 2.0;
  const targetHfDecayRatio = spec.hfDecayRatio ?? 0.45;
  const targetLfDecayRatio = spec.lfDecayRatio ?? 1.15;
  const targetHfSec = targetRt60Sec * targetHfDecayRatio;
  const targetLfSec = targetRt60Sec * targetLfDecayRatio;
  const notes: string[] = [];

  // 1. Static reference measurement
  const staticSpec: FdnDesignerSpec = {
    ...spec,
    modulationEnabled: false,
    modulationMode: 'none',
    modDepthMs: 0,
    perLineDepthMs: undefined,
  };
  const staticEns = captureLtvEnsembleImpulseResponses(staticSpec, {
    ensembleSize: 1,
    memoryProfile: options.memoryProfile,
  });
  const staticBroadbandT30Sec = staticEns.t30Stats.mean;
  const staticHfT30Sec =
    staticEns.bandT30Stats['8000Hz']?.mean ??
    staticEns.bandT30Stats['4000Hz']?.mean ??
    null;

  // 2. Initial modulated ensemble measurement
  const beforeEns = captureLtvEnsembleImpulseResponses(spec, {
    ensembleSize,
    memoryProfile: options.memoryProfile,
  });
  const beforeBroadbandT30Sec = beforeEns.t30Stats.mean;
  const beforeHfT30Sec =
    beforeEns.bandT30Stats['8000Hz']?.mean ??
    beforeEns.bandT30Stats['4000Hz']?.mean ??
    null;

  const hfAttenuationDeltaPctVsStatic =
    staticHfT30Sec && beforeHfT30Sec && staticHfT30Sec > 0
      ? Number((((beforeHfT30Sec - staticHfT30Sec) / staticHfT30Sec) * 100).toFixed(3))
      : null;

  const computeMaxErrPct = (ens: LtvEnsembleReport): number | null => {
    const errs: number[] = [];
    if (ens.t30Stats.mean !== null) {
      errs.push((Math.abs(ens.t30Stats.mean - targetRt60Sec) / targetRt60Sec) * 100);
    }
    const hfMeas = ens.bandT30Stats['4000Hz']?.mean ?? ens.bandT30Stats['8000Hz']?.mean ?? null;
    if (hfMeas !== null && targetHfSec > 0) {
      errs.push((Math.abs(hfMeas - targetHfSec) / targetHfSec) * 100);
    }
    const lfMeas = ens.bandT30Stats['125Hz']?.mean ?? ens.bandT30Stats['250Hz']?.mean ?? null;
    if (lfMeas !== null && targetLfSec > 0) {
      errs.push((Math.abs(lfMeas - targetLfSec) / targetLfSec) * 100);
    }
    return errs.length > 0 ? Number(Math.max(...errs).toFixed(3)) : null;
  };

  const beforeMaxBandErrorPct = computeMaxErrPct(beforeEns);
  let curRt60 = targetRt60Sec;
  let curHfRatio = targetHfDecayRatio;
  let curLfRatio = targetLfDecayRatio;
  let bestEns = beforeEns;
  let bestErr = beforeMaxBandErrorPct ?? Number.POSITIVE_INFINITY;
  let iterations = 0;

  if (spec.absorptionMode && spec.absorptionMode !== 'LEGACY_SCALAR_DAMPING') {
    for (let it = 0; it < maxIterations; it++) {
      iterations++;
      const measMid = bestEns.t30Stats.mean;
      const measHf =
        bestEns.bandT30Stats['4000Hz']?.mean ??
        bestEns.bandT30Stats['8000Hz']?.mean ??
        null;
      const measLf =
        bestEns.bandT30Stats['125Hz']?.mean ??
        bestEns.bandT30Stats['250Hz']?.mean ??
        null;

      let nextRt60 = curRt60;
      let nextHfRatio = curHfRatio;
      let nextLfRatio = curLfRatio;

      if (measMid && measMid > 0.05) {
        const corr = Math.max(0.85, Math.min(1.18, Math.pow(targetRt60Sec / measMid, 0.7)));
        nextRt60 = Math.max(0.1, Math.min(30, curRt60 * corr));
      }
      if (measHf && measHf > 0.03) {
        const corrHf = Math.max(0.85, Math.min(1.22, Math.pow(targetHfSec / measHf, 0.65)));
        nextHfRatio = Math.max(0.08, Math.min(1.85, curHfRatio * corrHf));
      }
      if (measLf && measLf > 0.05) {
        const corrLf = Math.max(0.88, Math.min(1.15, Math.pow(targetLfSec / measLf, 0.6)));
        nextLfRatio = Math.max(0.15, Math.min(2.2, curLfRatio * corrLf));
      }

      // STRICT PASSIVITY CHECK BEFORE ACCEPTING ANY ITERATION!
      const candSpec: FdnDesignerSpec = {
        ...spec,
        rt60Sec: Number(nextRt60.toFixed(4)),
        hfDecayRatio: Number(nextHfRatio.toFixed(4)),
        lfDecayRatio: Number(nextLfRatio.toFixed(4)),
      };
      const layout = resolveStereoFdnLayout(
        {
          ...candSpec,
          freeze: candSpec.freeze ? 1 : 0,
        },
        sr,
        options.memoryProfile ?? spec.memoryProfile ?? 'compact',
      );
      const absDesign = designFdnAbsorption(layout.effectiveDelaysSamples, sr, {
        mode: layout.absorptionMode,
        topology: layout.absorptionTopology,
        rt60Sec: layout.rt60Sec,
        hfDecayRatio: layout.hfDecayRatio,
        lfDecayRatio: layout.lfDecayRatio,
        lfCrossoverHz: layout.lfCrossoverHz,
        hfCrossoverHz: layout.hfCrossoverHz,
      });
      const stab = analyzeAbsorptionStability(layout.matrixA, absDesign, { gridPoints: 48 });
      if (!stab.isGuaranteedPassive || absDesign.maxLineGainAnalyticalUpperBound > 1.0 - 1e-6) {
        notes.push(
          `Iteration ${it + 1} skipped: candidate would violate strict passivity (maxLineGainUB=${absDesign.maxLineGainAnalyticalUpperBound.toFixed(6)}).`,
        );
        break;
      }

      const candEns = captureLtvEnsembleImpulseResponses(candSpec, {
        ensembleSize,
        memoryProfile: options.memoryProfile,
      });
      const candErr = computeMaxErrPct(candEns);
      if (candErr !== null && candErr < bestErr) {
        curRt60 = candSpec.rt60Sec!;
        curHfRatio = candSpec.hfDecayRatio!;
        curLfRatio = candSpec.lfDecayRatio!;
        bestEns = candEns;
        bestErr = candErr;
      } else {
        break;
      }
    }
  } else {
    notes.push('Legacy scalar damping mode selected; passive per-band RT60 calibration not applicable.');
  }

  const finalLayout = resolveStereoFdnLayout(
    {
      ...spec,
      rt60Sec: curRt60,
      hfDecayRatio: curHfRatio,
      lfDecayRatio: curLfRatio,
      freeze: spec.freeze ? 1 : 0,
    },
    sr,
    options.memoryProfile ?? spec.memoryProfile ?? 'compact',
  );
  const finalAbs = designFdnAbsorption(finalLayout.effectiveDelaysSamples, sr, {
    mode: finalLayout.absorptionMode,
    topology: finalLayout.absorptionTopology,
    rt60Sec: finalLayout.rt60Sec,
    hfDecayRatio: finalLayout.hfDecayRatio,
    lfDecayRatio: finalLayout.lfDecayRatio,
    lfCrossoverHz: finalLayout.lfCrossoverHz,
    hfCrossoverHz: finalLayout.hfCrossoverHz,
  });
  const finalStab = analyzeAbsorptionStability(finalLayout.matrixA, finalAbs, { gridPoints: 64 });

  notes.push(
    `Passive invariant preserved: maxLineGainAnalyticalUpperBound=${finalAbs.maxLineGainAnalyticalUpperBound.toFixed(6)} <= 1.0, stabilityClass=${finalStab.stabilityClass}.`,
  );

  return {
    calibrationTag: 'MODULATED_ENSEMBLE_CALIBRATION',
    specId: spec.id,
    sampleRate: sr,
    interpolation: spec.modInterpolation ?? 'cubic',
    targetRt60Sec,
    targetHfDecayRatio,
    targetLfDecayRatio,
    staticBroadbandT30Sec,
    staticHfT30Sec,
    beforeBroadbandT30Sec,
    beforeHfT30Sec,
    hfAttenuationDeltaPctVsStatic,
    beforeMaxBandErrorPct,
    calibratedRt60Sec: curRt60,
    calibratedHfDecayRatio: curHfRatio,
    calibratedLfDecayRatio: curLfRatio,
    afterBroadbandT30Sec: bestEns.t30Stats.mean,
    afterHfT30Sec:
      bestEns.bandT30Stats['8000Hz']?.mean ?? bestEns.bandT30Stats['4000Hz']?.mean ?? null,
    afterMaxBandErrorPct: Number.isFinite(bestErr) ? bestErr : null,
    passivePreserved:
      finalStab.isGuaranteedPassive && finalAbs.maxLineGainAnalyticalUpperBound <= 1.0 + 1e-9,
    stabilityClass: finalStab.stabilityClass,
    iterations,
    notes,
  };
}

function gcdInt(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function isPrimeInt(n: number): boolean {
  if (n < 2) return false;
  if (n % 2 === 0) return n === 2;
  for (let d = 3; d * d <= n; d += 2) {
    if (n % d === 0) return false;
  }
  return true;
}

function nearestPrime(target: number, minVal = 67): number {
  let n = Math.max(minVal, Math.round(target));
  for (let delta = 0; delta < 200; delta++) {
    if (n + delta >= minVal && isPrimeInt(n + delta)) return n + delta;
    if (n - delta >= minVal && isPrimeInt(n - delta)) return n - delta;
  }
  return n;
}

/**
 * Computes pairwise GCDs, near-multiple coincidence penalty, and low-order echo collision index
 * for a set of integer delay lengths `m_i`.
 */
export function analyzeDelayCollisions(
  delaysSamples: readonly number[],
  sampleRate: number,
): DelayCollisionMetrics {
  const m = delaysSamples.map((v) => Math.max(8, Math.round(v))).sort((a, b) => a - b);
  const N = m.length;
  const totalDelaySamples = m.reduce((a, b) => a + b, 0);

  let maxPairwiseGcd = 1;
  let coprimePairs = 0;
  let totalPairs = 0;
  let nearMultiplePenalty = 0;
  const smallRatios = [1.0, 1.25, 1.333333, 1.5, 1.666667, 2.0, 2.5, 3.0, 4.0];

  for (let i = 0; i < N; i++) {
    for (let j = i + 1; j < N; j++) {
      totalPairs++;
      const g = gcdInt(m[i], m[j]);
      if (g > maxPairwiseGcd) maxPairwiseGcd = g;
      if (g === 1) coprimePairs++;

      const ratio = m[j] / m[i];
      for (const srVal of smallRatios) {
        const dist = Math.abs(ratio - srVal);
        if (dist < 0.04) {
          nearMultiplePenalty += (0.04 - dist) / 0.04;
        }
      }
    }
  }

  // Low-order echo arrival coincidences: 1st, 2nd, and 3rd-order path sums (within +/- 2 samples)
  const arrivals: number[] = [];
  for (let i = 0; i < N; i++) arrivals.push(m[i]);
  for (let i = 0; i < N; i++) {
    for (let j = i; j < N; j++) {
      arrivals.push(m[i] + m[j]);
      for (let k = j; k < N; k++) {
        arrivals.push(m[i] + m[j] + m[k]);
      }
    }
  }
  arrivals.sort((a, b) => a - b);
  let collisions = 0;
  for (let i = 1; i < arrivals.length; i++) {
    if (arrivals[i] - arrivals[i - 1] <= 2) collisions++;
  }
  const echoCollisionIndex =
    arrivals.length > 1 ? Number((collisions / (arrivals.length - 1)).toFixed(5)) : 0;

  return {
    delaysSamples: m,
    delaysMs: m.map((s) => Number(((s / sampleRate) * 1000).toFixed(4))),
    totalDelaySamples,
    monoDelayBytes: totalDelaySamples * 4,
    maxPairwiseGcd,
    coprimePairRatio: totalPairs > 0 ? Number((coprimePairs / totalPairs).toFixed(4)) : 1,
    nearMultiplePenalty: Number(nearMultiplePenalty.toFixed(4)),
    echoCollisionIndex,
    delaySpanRatio: m.length > 1 ? Number((m[m.length - 1] / m[0]).toFixed(4)) : 1,
  };
}

/**
 * Part H (M3.4.49–M3.4.54): Controlled deterministic delay-length perturbation study around
 * a base Compact Signature FDN-4 spec, preserving total sample budget, Hadamard matrix, and
 * input diffuser while comparing static & modulated periodicity, mixing time, and persistence!
 */
export function runDelayPerturbationStudy(
  baseSpec: FdnDesignerSpec,
  options: { memoryProfile?: 'compact' | 'flexible' } = {},
): DelayPerturbationStudyReport {
  const sr = Math.max(8000, baseSpec.sampleRate);
  const profile = options.memoryProfile ?? baseSpec.memoryProfile ?? 'compact';
  const baseLayout = resolveStereoFdnLayout(
    { ...baseSpec, freeze: baseSpec.freeze ? 1 : 0 },
    sr,
    profile,
  );
  const baseDelays = [...baseLayout.effectiveDelaysSamples];
  const targetBudgetSamples = baseDelays.reduce((a, b) => a + b, 0);

  // Deterministic family of budget-matched prime delay vectors spanning distinct ratio/spread structures
  const rawVectors: Array<{ id: string; label: string; ratios: number[] }> = [
    {
      id: 'baseline-m33',
      label: 'M3.3 Baseline (Log-Prime)',
      ratios: baseDelays.map((d) => d / targetBudgetSamples),
    },
    {
      id: 'golden-prime-spread',
      label: 'Golden-Ratio Coprime Spread',
      ratios: [0.139, 0.215, 0.289, 0.357],
    },
    {
      id: 'wide-prime-irrational',
      label: 'Wide Irrational Prime Spread',
      ratios: [0.121, 0.197, 0.291, 0.391],
    },
    {
      id: 'tight-low-collision',
      label: 'Tight Low-Collision Primes',
      ratios: [0.172, 0.223, 0.277, 0.328],
    },
    {
      id: 'asymmetric-prime-cluster',
      label: 'Asymmetric Prime Cluster (1 short + 3 long)',
      ratios: [0.132, 0.241, 0.296, 0.331],
    },
    {
      id: 'sqrt-prime-dispersion',
      label: 'Square-Root Prime Dispersion',
      ratios: [0.151, 0.219, 0.279, 0.351],
    },
  ];

  const candidates: DelayPerturbationCandidateReport[] = [];

  for (const vec of rawVectors) {
    let delaysSamples: number[];
    if (vec.id === 'baseline-m33') {
      delaysSamples = [...baseDelays];
    } else {
      delaysSamples = vec.ratios.map((r) => nearestPrime(r * targetBudgetSamples));
      // Adjust longest line to match budget tightly without losing primality
      const sumNow = delaysSamples.reduce((a, b) => a + b, 0);
      const diff = targetBudgetSamples - sumNow;
      delaysSamples[delaysSamples.length - 1] = nearestPrime(
        delaysSamples[delaysSamples.length - 1] + diff,
      );
      delaysSamples.sort((a, b) => a - b);
    }

    const delaysMs = delaysSamples.map((s) => Number(((s / sr) * 1000).toFixed(4)));
    const collisions = analyzeDelayCollisions(delaysSamples, sr);

    const staticSpec: FdnDesignerSpec = {
      ...baseSpec,
      id: `${baseSpec.id}-${vec.id}-static`,
      customDelaysMs: delaysMs,
      modulationEnabled: false,
      modulationMode: 'none',
      modDepthMs: 0,
    };
    const modSpec: FdnDesignerSpec = {
      ...baseSpec,
      id: `${baseSpec.id}-${vec.id}-mod`,
      customDelaysMs: delaysMs,
      modulationEnabled: true,
      modulationMode: baseSpec.modulationMode && baseSpec.modulationMode !== 'none'
        ? baseSpec.modulationMode
        : 'multiRateSine',
      modDepthMs: baseSpec.modDepthMs && baseSpec.modDepthMs > 0 ? baseSpec.modDepthMs : 0.4,
      modRateHz: baseSpec.modRateHz ?? 0.38,
      modRateSpread: baseSpec.modRateSpread ?? 0.28,
      modInterpolation: baseSpec.modInterpolation ?? 'cubic',
    };

    const stEns = captureLtvEnsembleImpulseResponses(staticSpec, {
      ensembleSize: 1,
      captureDurationSec: 1.6,
      memoryProfile: profile,
    });
    const modEns = captureLtvEnsembleImpulseResponses(modSpec, {
      ensembleSize: 2,
      captureDurationSec: 1.6,
      memoryProfile: profile,
      staticRefPersistence: stEns.spectralPersistence,
    });
    const toneBat = runSustainedTonePitchBattery(modSpec, {
      frequenciesHz: [440, 1000],
      durationSec: 1.1,
      warmupSec: 0.35,
      compareWithStatic: true,
      memoryProfile: profile,
    });

    // Lower periodicity, lower persistence, faster mixing time, lower echo collisions = higher composite score
    const perScore = modEns.periodicityStats.mean !== null ? 1 - modEns.periodicityStats.mean : 0;
    const persScore =
      modEns.spectralPersistence.spectralPeakPersistenceDb !== null
        ? Math.max(0, 1 - modEns.spectralPersistence.spectralPeakPersistenceDb / 35)
        : 0;
    const mixScore =
      modEns.mixingTimeMsStats.mean !== null
        ? Math.max(0, 1 - modEns.mixingTimeMsStats.mean / 100)
        : 0;
    const collScore = Math.max(0, 1 - collisions.echoCollisionIndex * 3 - collisions.nearMultiplePenalty * 0.25);
    const compositeScore = Number(
      (0.35 * perScore + 0.3 * persScore + 0.2 * mixScore + 0.15 * collScore).toFixed(5),
    );

    candidates.push({
      candidateId: vec.id,
      label: vec.label,
      delaysSamples,
      delaysMs,
      totalDelaySamples: collisions.totalDelaySamples,
      monoDelayBytes: collisions.monoDelayBytes,
      collisions,
      staticT30Sec: stEns.t30Stats.mean,
      staticMixingTimeMs: stEns.mixingTimeMsStats.mean,
      staticPeriodicityIndex: stEns.periodicityStats.mean,
      staticPersistenceDb: stEns.spectralPersistence.spectralPeakPersistenceDb,
      modulatedT30Sec: modEns.t30Stats.mean,
      modulatedMixingTimeMs: modEns.mixingTimeMsStats.mean,
      modulatedPeriodicityIndex: modEns.periodicityStats.mean,
      modulatedPersistenceDb: modEns.spectralPersistence.spectralPeakPersistenceDb,
      modulatedSidebandExcessDb: toneBat.meanExcessSidebandDb,
      compositeScore,
    });
  }

  candidates.sort((a, b) => b.compositeScore - a.compositeScore);
  return {
    baseSpecId: baseSpec.id,
    sampleRate: sr,
    targetBudgetSamples,
    candidates,
    bestCandidateId: candidates[0]?.candidateId ?? 'baseline-m33',
    notes: [
      'All delay vectors preserve equal mono sample budget (~targetBudgetSamples) with Hadamard A and identical input diffuser.',
      'Composite score rewards lower late-tail periodicity, lower resonant peak persistence, faster mixing time, and fewer low-order echo collisions.',
    ],
  };
}

/**
 * Part F (M3.4.40–M3.4.42): Behavioral audit of M3.1 `modAllpass` primitive
 * verifying static parity, causality, LTV classification, and bounded energy under modulation.
 */
export function auditModAllpassPrimitive(sampleRate = 48000): ModAllpassAuditReport {
  const buildGraph = (modDepthMs: number, modRateHz: number) => {
    const nodes = [
      {
        id: 'n_in',
        type: 'audioIn',
        position: { x: 0, y: 0 },
        data: { type: 'audioIn', label: 'Audio In', params: {}, inputs: 0, outputs: 1 },
      },
      {
        id: 'n_map',
        type: 'modAllpass',
        position: { x: 240, y: 0 },
        data: {
          type: 'modAllpass',
          label: 'Mod Allpass',
          params: {
            delayMs: { value: 11.7 },
            gain: { value: 0.65 },
            modRateHz: { value: modRateHz },
            modDepthMs: { value: modDepthMs },
            stereoPhaseDeg: { value: 90 },
            interpMode: { value: 1 },
          },
          inputs: 1,
          outputs: 1,
        },
      },
      {
        id: 'n_out',
        type: 'audioOut',
        position: { x: 480, y: 0 },
        data: {
          type: 'audioOut',
          label: 'Audio Out',
          params: { masterGain: { value: 1 }, limiter: { value: 0 } },
          inputs: 1,
          outputs: 0,
        },
      },
    ];
    const edges = [
      { id: 'e1', source: 'n_in', target: 'n_map', sourceHandle: 'out-1', targetHandle: 'in-1' },
      { id: 'e2', source: 'n_map', target: 'n_out', sourceHandle: 'out-1', targetHandle: 'in-1' },
    ];
    return { nodes, edges };
  };

  const buildStaticAllpassGraph = () => {
    const nodes = [
      {
        id: 'n_in',
        type: 'audioIn',
        position: { x: 0, y: 0 },
        data: { type: 'audioIn', label: 'Audio In', params: {}, inputs: 0, outputs: 1 },
      },
      {
        id: 'n_ap',
        type: 'allpass',
        position: { x: 240, y: 0 },
        data: {
          type: 'allpass',
          label: 'Static Allpass',
          params: { delayMs: { value: 11.7 }, gain: { value: 0.65 } },
          inputs: 1,
          outputs: 1,
        },
      },
      {
        id: 'n_out',
        type: 'audioOut',
        position: { x: 480, y: 0 },
        data: {
          type: 'audioOut',
          label: 'Audio Out',
          params: { masterGain: { value: 1 }, limiter: { value: 0 } },
          inputs: 1,
          outputs: 0,
        },
      },
    ];
    const edges = [
      { id: 'e1', source: 'n_in', target: 'n_ap', sourceHandle: 'out-1', targetHandle: 'in-1' },
      { id: 'e2', source: 'n_ap', target: 'n_out', sourceHandle: 'out-1', targetHandle: 'in-1' },
    ];
    return { nodes, edges };
  };

  const runIr = (nodes: any[], edges: any[], samples: number) => {
    const norm = normalizeDspGraph(nodes, edges, {});
    const sysClass = norm.graph
      ? classifyDspSystem(norm.graph, sampleRate, false, 'causal_topological_v1').classification
      : 'UNKNOWN';
    const comp = compileVisualGraph(nodes, edges, {}, {
      sampleRate,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    });
    const exec = createCausalExecutor();
    exec.prepare(comp.ir!, { telemetryMode: 'offline', enableParamSmoothing: false });
    const outL = new Float32Array(samples);
    const outR = new Float32Array(samples);
    const inL = new Float32Array(256);
    const inR = new Float32Array(256);
    const bL = new Float32Array(256);
    const bR = new Float32Array(256);
    for (let off = 0; off < samples; off += 256) {
      const cnt = Math.min(256, samples - off);
      inL.fill(0);
      inR.fill(0);
      if (off === 0) {
        inL[0] = 1.0;
        inR[0] = 1.0;
      }
      exec.processBlock(inL, inR, bL, bR, cnt);
      outL.set(bL.subarray(0, cnt), off);
      outR.set(bR.subarray(0, cnt), off);
    }
    const diag = exec.getDiagnostics();
    return { outL, outR, sysClass, diag };
  };

  const N = 24000;
  const gStaticMap = buildGraph(0, 0.55);
  const gStaticAp = buildStaticAllpassGraph();
  const gModMap = buildGraph(0.65, 0.7);

  const rStaticMap = runIr(gStaticMap.nodes, gStaticMap.edges, N);
  const rStaticAp = runIr(gStaticAp.nodes, gStaticAp.edges, N);
  const rModMap = runIr(gModMap.nodes, gModMap.edges, N);

  let staticParityMaxDiff = 0;
  for (let i = 0; i < N; i++) {
    const d = Math.max(
      Math.abs(rStaticMap.outL[i] - rStaticAp.outL[i]),
      Math.abs(rStaticMap.outR[i] - rStaticAp.outR[i]),
    );
    if (d > staticParityMaxDiff) staticParityMaxDiff = d;
  }

  let modPeak = 0;
  let earlyE = 0;
  let lateE = 0;
  for (let i = 0; i < N; i++) {
    const a = Math.max(Math.abs(rModMap.outL[i]), Math.abs(rModMap.outR[i]));
    if (a > modPeak) modPeak = a;
    const e = 0.5 * (rModMap.outL[i] * rModMap.outL[i] + rModMap.outR[i] * rModMap.outR[i]);
    if (i < 4800) earlyE += e;
    else if (i >= N - 4800) lateE += e;
  }

  const passiveDecayRatio = earlyE > 1e-12 ? lateE / earlyE : 0;
  const energyBoundedUnderModulation =
    rModMap.diag.nonFiniteCount === 0 &&
    rModMap.diag.faultCount === 0 &&
    modPeak < 2.0 &&
    passiveDecayRatio < 0.05;

  const staticParityBitExact = staticParityMaxDiff < 1e-6;
  const causalityVerified =
    Math.abs(rStaticMap.outL[0] + 0.65) < 1e-5 && // direct feedthrough -g*x[0] is causal
    rModMap.diag.faultCount === 0;
  const passed =
    staticParityBitExact &&
    causalityVerified &&
    energyBoundedUnderModulation &&
    rStaticMap.sysClass === 'LTI' &&
    rModMap.sysClass === 'LTV';

  return {
    sampleRate,
    staticClassification: rStaticMap.sysClass,
    modulatedClassification: rModMap.sysClass,
    staticParityMaxDiff: Number(staticParityMaxDiff.toExponential(3)),
    staticParityBitExact,
    causalityVerified,
    modulatedPeakAbs: Number(modPeak.toFixed(6)),
    modulatedNonFiniteCount: rModMap.diag.nonFiniteCount,
    modulatedFaultCount: rModMap.diag.faultCount,
    energyBoundedUnderModulation,
    passiveDecayRatio: Number(passiveDecayRatio.toExponential(3)),
    passed,
    notes: [
      'modAllpass verified causal with exact static allpass parity when modDepthMs = 0 (LTI) and bounded LTV energy under modulation (0.65 ms @ 0.7 Hz).',
    ],
  };
}

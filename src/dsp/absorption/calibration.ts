/**
 * Bounded Off-Main-Thread RT60 & Multiband Absorption Calibration Engine — Candles M3.3
 *
 * Pure TypeScript, zero React/DOM dependencies (safe for Web Worker, CLI, and Vitest).
 *
 * Strictly separates:
 *   1. Analytical design (`DESIGNED`): closed-form per-line g_i and shelf coefficients from effective m_i
 *   2. Measurement (`MEASURED`): real CausalExecutor impulse capture + multichannel Schroeder & octave-band decay
 *   3. Bounded numerical refinement (`CALIBRATED` | `PARTIALLY_CALIBRATED` | `NOT_CONVERGED` | `INVALID`):
 *      damped multiplicative coordinate refinement with hard iteration/timeout caps and cooperative cancellation.
 *
 * Scientific honesty:
 *   - Never claims global optimality
 *   - Excludes invalid / truncated / filter-ringing-limited bands from the objective
 *   - Rejects any non-passive or unstable candidate step
 *   - Never silently mutates the active graph or canvas state
 */

import { analyzeSchroederDecay } from '../analysis/decay/schroeder';
import { compileVisualGraph } from '../compiler';
import { createCausalExecutor } from '../executor';
import { FdnDesignerSpec, generateFdnCandidateVisualGraph } from '../fdn/designer/fdnDesigner';
import { resolveStereoFdnLayout } from '../fdn/topology/stereoFdnLayout';
import { evaluateTargetRt60AtFreq } from './decayCurve';
import { analyzeMultichannelOctaveDecay, buildOctaveCalibrationPoints } from './octaveDecay';
import { analyzeAbsorptionStability } from './stability';
import { designFdnAbsorption } from './threeBand';
import {
  AbsorptionCalibrationIteration,
  AbsorptionCalibrationResult,
  AbsorptionTargetSpec,
  CalibrationMode,
  CalibrationStatus,
  OctaveBandCalibrationPoint,
} from './types';

export interface CalibrationOptions {
  /** Override calibration mode (otherwise inferred from spec.absorptionMode) */
  calibrationMode?: CalibrationMode;
  /** If true, performs only analytical design + real measurement (returns MEASURED) */
  measureOnly?: boolean;
  /** Maximum numerical refinement iterations (hard-capped at 10, default 6) */
  maxIterations?: number;
  /** Hard wall-clock budget in ms (hard-capped at 12000, default 10000) */
  timeoutMs?: number;
  /** Maximum impulse response capture length in seconds (hard-capped at 16, default 8) */
  maxCaptureSec?: number;
  /** Optional progress callback for Worker UI updates */
  onProgress?: (progress: {
    iteration: number;
    maxIterations: number;
    rmsLogError: number | null;
    elapsedMs: number;
    phase: string;
  }) => void;
  /** Cooperative cancellation check */
  isCancelled?: () => boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function inferCalibrationMode(spec: FdnDesignerSpec): CalibrationMode {
  if (spec.absorptionMode === 'THREE_BAND_RT60') return 'threeBand';
  if (spec.absorptionMode === 'DUAL_BAND_RT60') return 'dualBand';
  return 'broadband';
}

function buildTargetSpecFromDesignerSpec(
  spec: FdnDesignerSpec,
  mode: CalibrationMode,
): AbsorptionTargetSpec {
  const absorptionMode =
    mode === 'threeBand'
      ? 'THREE_BAND_RT60'
      : mode === 'dualBand'
        ? 'DUAL_BAND_RT60'
        : 'BROADBAND_RT60';
  return {
    mode: absorptionMode,
    topology: spec.absorptionTopology ?? 'firstOrderShelf',
    rt60Sec: clamp(spec.rt60Sec ?? 2.0, 0.05, 60),
    hfDecayRatio: clamp(spec.hfDecayRatio ?? 0.55, 0.05, 2.0),
    lfDecayRatio: clamp(spec.lfDecayRatio ?? 1.1, 0.1, 2.5),
    lfCrossoverHz: clamp(spec.lfCrossoverHz ?? 250, 40, 2000),
    hfCrossoverHz: clamp(spec.hfCrossoverHz ?? 3500, 500, Math.min(18000, spec.sampleRate * 0.45)),
  };
}

interface MeasurementSnapshot {
  ok: boolean;
  irSignature?: string;
  broadbandRt60Sec: number | null;
  bands: OctaveBandCalibrationPoint[];
  rmsLogError: number | null;
  maxAbsRelErrorPct: number | null;
  validBandCount: number;
  isPassive: boolean;
  warnings: string[];
}

function measureCandidateAbsorption(
  baseSpec: FdnDesignerSpec,
  candidateTarget: AbsorptionTargetSpec,
  referenceTarget: AbsorptionTargetSpec,
  captureDurationSec: number,
): MeasurementSnapshot {
  const warnings: string[] = [];
  const evalSpec: FdnDesignerSpec = {
    ...baseSpec,
    absorptionMode: candidateTarget.mode,
    absorptionTopology: candidateTarget.topology,
    rt60Sec: candidateTarget.rt60Sec,
    hfDecayRatio: candidateTarget.hfDecayRatio,
    lfDecayRatio: candidateTarget.lfDecayRatio,
    lfCrossoverHz: candidateTarget.lfCrossoverHz,
    hfCrossoverHz: candidateTarget.hfCrossoverHz,
    // Calibration measures wet impulse tail cleanly without dry click contamination
    dryMix: 0,
    wetMix: 1,
    freeze: false,
  };

  let layout;
  try {
    layout = resolveStereoFdnLayout(
      {
        dimension: evalSpec.dimension,
        matrixFamily: evalSpec.matrixFamily,
        sparseMode: evalSpec.sparseMode,
        injectionFamily: evalSpec.injectionFamily,
        extractionFamily: evalSpec.extractionFamily,
        coupling: evalSpec.coupling,
        delayStrategy: evalSpec.delayStrategy,
        minDelayMs: evalSpec.minDelayMs,
        maxDelayMs: evalSpec.maxDelayMs,
        sizeScale: evalSpec.sizeScale ?? 1.0,
        seed: evalSpec.seed,
        customDelaysMs: evalSpec.customDelaysMs,
        matrixA: evalSpec.customMatrixA ?? undefined,
        matrixB: evalSpec.customMatrixB ?? undefined,
        matrixC: evalSpec.customMatrixC ?? undefined,
        matrixD: evalSpec.customMatrixD ?? undefined,
        absorptionMode: candidateTarget.mode,
        absorptionTopology: candidateTarget.topology,
        rt60Sec: candidateTarget.rt60Sec,
        hfDecayRatio: candidateTarget.hfDecayRatio,
        lfDecayRatio: candidateTarget.lfDecayRatio,
        lfCrossoverHz: candidateTarget.lfCrossoverHz,
        hfCrossoverHz: candidateTarget.hfCrossoverHz,
      },
      evalSpec.sampleRate,
      evalSpec.memoryProfile ?? 'flexible',
    );
  } catch (err) {
    return {
      ok: false,
      broadbandRt60Sec: null,
      bands: [],
      rmsLogError: null,
      maxAbsRelErrorPct: null,
      validBandCount: 0,
      isPassive: false,
      warnings: [err instanceof Error ? err.message : String(err)],
    };
  }

  const design = designFdnAbsorption(
    layout.effectiveDelaysSamples,
    evalSpec.sampleRate,
    candidateTarget,
  );
  const stability = analyzeAbsorptionStability(layout.matrixA, design, { gridPoints: 64 });
  if (!stability.isGuaranteedPassive) {
    return {
      ok: false,
      broadbandRt60Sec: null,
      bands: [],
      rmsLogError: null,
      maxAbsRelErrorPct: null,
      validBandCount: 0,
      isPassive: false,
      warnings: [
        `Candidate rejected by stability policy (${stability.stabilityClass}, sup ||A*H(f)||_2 = ${stability.maxFrequencyLoopNorm2.toFixed(4)}).`,
        ...stability.warnings,
      ],
    };
  }

  const graph = generateFdnCandidateVisualGraph(evalSpec, { includeLimiter: false });
  const compiled = compileVisualGraph(graph.nodes, graph.edges, {}, {
    sampleRate: evalSpec.sampleRate,
    memoryProfile: evalSpec.memoryProfile ?? 'flexible',
    temporalSemantics: 'causal_topological_v1',
  });
  if (!compiled.ok || !compiled.ir) {
    return {
      ok: false,
      broadbandRt60Sec: null,
      bands: [],
      rmsLogError: null,
      maxAbsRelErrorPct: null,
      validBandCount: 0,
      isPassive: true,
      warnings: ['Causal graph compilation failed during calibration measurement.'],
    };
  }

  const exec = createCausalExecutor();
  const prep = exec.prepare(compiled.ir, {
    enableParamSmoothing: false,
    telemetryMode: 'offline',
  });
  if (!prep.ok) {
    exec.dispose();
    return {
      ok: false,
      broadbandRt60Sec: null,
      bands: [],
      rmsLogError: null,
      maxAbsRelErrorPct: null,
      validBandCount: 0,
      isPassive: true,
      warnings: ['CausalExecutor prepare() failed during calibration measurement.'],
    };
  }

  const totalSamples = Math.max(4096, Math.round(evalSpec.sampleRate * captureDurationSec));
  const inL = new Float32Array(totalSamples);
  const inR = new Float32Array(totalSamples);
  // Real simultaneous stereo center impulse (unit total energy: (1/sqrt(2))^2 + (1/sqrt(2))^2 = 1)
  inL[0] = Math.SQRT1_2;
  inR[0] = Math.SQRT1_2;

  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);
  const blockSize = 128;
  const bInL = new Float32Array(blockSize);
  const bInR = new Float32Array(blockSize);
  const bOutL = new Float32Array(blockSize);
  const bOutR = new Float32Array(blockSize);

  for (let off = 0; off < totalSamples; off += blockSize) {
    const len = Math.min(blockSize, totalSamples - off);
    bInL.fill(0);
    bInR.fill(0);
    for (let i = 0; i < len; i++) {
      bInL[i] = inL[off + i];
      bInR[i] = inR[off + i];
    }
    exec.processBlock(bInL, bInR, bOutL, bOutR, len);
    for (let i = 0; i < len; i++) {
      outL[off + i] = bOutL[i];
      outR[off + i] = bOutR[i];
    }
  }
  exec.dispose();

  // Energy-summed broadband stereo envelope (phase-cancellation immune)
  const stereoEnv = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    stereoEnv[i] = Math.hypot(outL[i], outR[i]);
  }
  const bbDecay = analyzeSchroederDecay(stereoEnv, evalSpec.sampleRate, { plotPoints: 64 });
  const broadbandRt60Sec =
    bbDecay.t30.valid && bbDecay.t30.valueSec !== null
      ? Number(bbDecay.t30.valueSec.toFixed(4))
      : bbDecay.t20.valid && bbDecay.t20.valueSec !== null
        ? Number(bbDecay.t20.valueSec.toFixed(4))
        : bbDecay.edt.valid && bbDecay.edt.valueSec !== null
          ? Number(bbDecay.edt.valueSec.toFixed(4))
          : null;

  const octaveReport = analyzeMultichannelOctaveDecay(outL, outR, evalSpec.sampleRate, {
    includeMidSide: false,
  });
  const bands = buildOctaveCalibrationPoints(octaveReport, referenceTarget);

  const validBands = bands.filter(
    (b) => b.validForCalibration && b.logRatioError !== null && b.relativeErrorPct !== null,
  );
  let rmsLogError: number | null = null;
  let maxAbsRelErrorPct: number | null = null;
  if (validBands.length > 0) {
    let sumSq = 0;
    let maxRel = 0;
    for (const b of validBands) {
      const e = b.logRatioError!;
      sumSq += e * e;
      const r = Math.abs(b.relativeErrorPct!);
      if (r > maxRel) maxRel = r;
    }
    rmsLogError = Number(Math.sqrt(sumSq / validBands.length).toFixed(5));
    maxAbsRelErrorPct = Number(maxRel.toFixed(2));
  } else if (broadbandRt60Sec !== null && referenceTarget.mode === 'BROADBAND_RT60') {
    const lr = Math.log(broadbandRt60Sec / referenceTarget.rt60Sec);
    rmsLogError = Number(Math.abs(lr).toFixed(5));
    maxAbsRelErrorPct = Number(
      (Math.abs((broadbandRt60Sec - referenceTarget.rt60Sec) / referenceTarget.rt60Sec) * 100).toFixed(2),
    );
  }

  warnings.push(...octaveReport.warnings);

  return {
    ok: true,
    irSignature: compiled.ir.signatures.compilationSignature,
    broadbandRt60Sec,
    bands,
    rmsLogError,
    maxAbsRelErrorPct,
    validBandCount: validBands.length,
    isPassive: true,
    warnings,
  };
}

/**
 * Runs bounded analytical + numerical RT60 / multiband calibration against real CausalExecutor IRs.
 */
export function calibrateFdnAbsorption(
  spec: FdnDesignerSpec,
  options: CalibrationOptions = {},
): AbsorptionCalibrationResult {
  const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  const calibrationMode = options.calibrationMode ?? inferCalibrationMode(spec);
  const hardMaxIterations = clamp(Math.trunc(options.maxIterations ?? 6), 1, 10);
  const hardTimeoutMs = clamp(Math.trunc(options.timeoutMs ?? 10000), 500, 12000);
  const maxCaptureSec = clamp(options.maxCaptureSec ?? 8.0, 2.0, 16.0);

  const targetSpec = buildTargetSpecFromDesignerSpec(spec, calibrationMode);
  const maxTargetT60 = Math.max(
    targetSpec.rt60Sec,
    calibrationMode === 'threeBand' ? targetSpec.rt60Sec * targetSpec.lfDecayRatio : targetSpec.rt60Sec,
    calibrationMode !== 'broadband' ? targetSpec.rt60Sec * targetSpec.hfDecayRatio : targetSpec.rt60Sec,
  );
  // Capture window sufficient for T30/T20 regression without hanging browser/worker
  const captureDurationSec = Number(
    clamp(Math.max(2.2, maxTargetT60 * 1.45), 2.2, maxCaptureSec).toFixed(2),
  );

  const warnings: string[] = [];
  if (maxTargetT60 * 1.45 > maxCaptureSec) {
    warnings.push(
      `Target max RT60 (${maxTargetT60.toFixed(2)}s) exceeds fast capture cap (${maxCaptureSec.toFixed(1)}s); long-decay bands may use T20 or be marked truncated.`,
    );
  }

  options.onProgress?.({
    iteration: 0,
    maxIterations: hardMaxIterations,
    rmsLogError: null,
    elapsedMs: 0,
    phase: 'Measuring analytical design baseline...',
  });

  // Iteration 0: pure analytical design measurement
  const initial = measureCandidateAbsorption(spec, targetSpec, targetSpec, captureDurationSec);
  warnings.push(...initial.warnings);

  if (!initial.ok || !initial.isPassive) {
    return {
      status: 'INVALID',
      calibrationMode,
      sampleRate: spec.sampleRate,
      dimension: spec.dimension,
      captureDurationSec,
      targetSpec,
      calibratedSpec: { ...targetSpec },
      beforeBroadbandRt60Sec: initial.broadbandRt60Sec,
      afterBroadbandRt60Sec: initial.broadbandRt60Sec,
      beforeBands: initial.bands,
      afterBands: initial.bands,
      beforeRmsLogError: initial.rmsLogError,
      afterRmsLogError: initial.rmsLogError,
      beforeMaxRelErrorPct: initial.maxAbsRelErrorPct,
      afterMaxRelErrorPct: initial.maxAbsRelErrorPct,
      iterations: [],
      iterationCount: 0,
      cancelled: false,
      elapsedMs: Number((nowMs() - startMs).toFixed(1)),
      provenance: {
        timestampIso: new Date().toISOString(),
        irSignature: initial.irSignature,
        method: 'analytical_plus_bounded_damped_ratio_refinement_v1',
        hardMaxIterations,
        hardTimeoutMs,
      },
      warnings: Array.from(new Set(warnings)),
    };
  }

  const iterations: AbsorptionCalibrationIteration[] = [
    {
      iteration: 0,
      params: {
        rt60Sec: targetSpec.rt60Sec,
        hfDecayRatio: targetSpec.hfDecayRatio,
        lfDecayRatio: targetSpec.lfDecayRatio,
      },
      measuredBroadbandSec: initial.broadbandRt60Sec,
      rmsLogError: initial.rmsLogError ?? Number.POSITIVE_INFINITY,
      maxAbsRelErrorPct: initial.maxAbsRelErrorPct ?? Number.POSITIVE_INFINITY,
      validBandCount: initial.validBandCount,
      elapsedMs: Number((nowMs() - startMs).toFixed(1)),
    },
  ];

  const baselineValidSet = new Set(
    initial.bands.filter((b) => b.validForCalibration).map((b) => b.centerFreqHz),
  );
  const originallyValidBandsHz = Array.from(baselineValidSet).sort((a, b) => a - b);

  const computeBandIntegrity = (
    bands: OctaveBandCalibrationPoint[],
    maxRelTolPct: number,
  ) => {
    const finalValidBandsHz = bands
      .filter((b) => b.validForCalibration)
      .map((b) => b.centerFreqHz)
      .sort((a, b) => a - b);
    const finalSet = new Set(finalValidBandsHz);
    const retainedValidBandsHz = originallyValidBandsHz.filter((f) => finalSet.has(f));
    const lostBandsHz = originallyValidBandsHz.filter((f) => !finalSet.has(f));
    const recoveredBandsHz = finalValidBandsHz.filter((f) => !baselineValidSet.has(f));
    const coverageRatio = bands.length > 0 ? finalValidBandsHz.length / bands.length : 0;

    let requiredRegionsCovered = finalValidBandsHz.length >= 1;
    if (calibrationMode === 'dualBand') {
      const hasLowMid = finalValidBandsHz.some(
        (f) => f <= Math.max(1000, targetSpec.hfCrossoverHz * 0.65),
      );
      const hasHigh = finalValidBandsHz.some(
        (f) => f >= Math.min(4000, targetSpec.hfCrossoverHz * 0.75),
      );
      requiredRegionsCovered = finalValidBandsHz.length >= 4 && hasLowMid && hasHigh;
    } else if (calibrationMode === 'threeBand') {
      const hasLf = finalValidBandsHz.some(
        (f) => f <= Math.max(250, targetSpec.lfCrossoverHz * 1.25),
      );
      const hasMid = finalValidBandsHz.some(
        (f) =>
          f > Math.max(250, targetSpec.lfCrossoverHz * 1.1) &&
          f < Math.min(4000, targetSpec.hfCrossoverHz * 0.9),
      );
      const hasHf = finalValidBandsHz.some(
        (f) => f >= Math.min(4000, targetSpec.hfCrossoverHz * 0.75),
      );
      requiredRegionsCovered = finalValidBandsHz.length >= 4 && hasLf && hasMid && hasHf;
    }

    const validRelErrors = bands
      .filter((b) => b.validForCalibration && b.relativeErrorPct !== null)
      .map((b) => Math.abs(b.relativeErrorPct!));
    const maxRel = validRelErrors.length > 0 ? Math.max(...validRelErrors) : Number.POSITIVE_INFINITY;
    const maxBandRelErrorWithinTol =
      calibrationMode === 'broadband'
        ? true
        : Number.isFinite(maxRel) && maxRel <= maxRelTolPct;

    return {
      originallyValidBandsHz,
      finalValidBandsHz,
      retainedValidBandsHz,
      lostBandsHz,
      recoveredBandsHz,
      coverageRatio: Number(coverageRatio.toFixed(4)),
      requiredRegionsCovered,
      maxBandRelErrorWithinTol,
    };
  };

  if (options.measureOnly) {
    return {
      status: 'MEASURED',
      calibrationMode,
      sampleRate: spec.sampleRate,
      dimension: spec.dimension,
      captureDurationSec,
      targetSpec,
      calibratedSpec: { ...targetSpec },
      beforeBroadbandRt60Sec: initial.broadbandRt60Sec,
      afterBroadbandRt60Sec: initial.broadbandRt60Sec,
      beforeBands: initial.bands,
      afterBands: initial.bands,
      beforeRmsLogError: initial.rmsLogError,
      afterRmsLogError: initial.rmsLogError,
      beforeMaxRelErrorPct: initial.maxAbsRelErrorPct,
      afterMaxRelErrorPct: initial.maxAbsRelErrorPct,
      bandIntegrity: computeBandIntegrity(initial.bands, 18),
      iterations,
      iterationCount: 0,
      cancelled: false,
      elapsedMs: Number((nowMs() - startMs).toFixed(1)),
      provenance: {
        timestampIso: new Date().toISOString(),
        irSignature: initial.irSignature,
        method: 'analytical_measurement_only_v1',
        hardMaxIterations,
        hardTimeoutMs,
      },
      warnings: Array.from(new Set(warnings)),
    };
  }

  let bestSpec: AbsorptionTargetSpec = { ...targetSpec };
  let bestMeas: MeasurementSnapshot = initial;
  let currentSpec: AbsorptionTargetSpec = { ...targetSpec };
  let currentMeas: MeasurementSnapshot = initial;
  let stepDamping = 0.75;
  let cancelled = false;

  const targetRmsTol = calibrationMode === 'broadband' ? 0.035 : 0.055;
  const maxBandRelTolPct = calibrationMode === 'broadband' ? 12 : 18;

  for (let iter = 1; iter <= hardMaxIterations; iter++) {
    if (options.isCancelled?.()) {
      cancelled = true;
      warnings.push(`Calibration cancelled by user before iteration ${iter}.`);
      break;
    }
    const elapsed = nowMs() - startMs;
    if (elapsed >= hardTimeoutMs) {
      warnings.push(
        `Calibration stopped at iteration ${iter - 1} due to hard timeout budget (${hardTimeoutMs} ms).`,
      );
      break;
    }
    const bestIntegrityNow = computeBandIntegrity(bestMeas.bands, maxBandRelTolPct);
    if (
      bestMeas.rmsLogError !== null &&
      bestMeas.rmsLogError <= targetRmsTol &&
      bestIntegrityNow.requiredRegionsCovered &&
      bestIntegrityNow.maxBandRelErrorWithinTol &&
      bestIntegrityNow.lostBandsHz.length === 0
    ) {
      break;
    }

    options.onProgress?.({
      iteration: iter,
      maxIterations: hardMaxIterations,
      rmsLogError: bestMeas.rmsLogError,
      elapsedMs: Number(elapsed.toFixed(1)),
      phase: `Refining ${calibrationMode} parameters (iteration ${iter}/${hardMaxIterations})...`,
    });

    const nextSpec: AbsorptionTargetSpec = { ...currentSpec };
    const validBands = currentMeas.bands.filter(
      (b) => b.validForCalibration && b.measuredRt60Sec !== null && b.measuredRt60Sec > 1e-4,
    );

    if (calibrationMode === 'broadband') {
      let ratio = 1.0;
      if (currentMeas.broadbandRt60Sec !== null && currentMeas.broadbandRt60Sec > 1e-4) {
        ratio = targetSpec.rt60Sec / currentMeas.broadbandRt60Sec;
      } else if (validBands.length > 0) {
        let sumLog = 0;
        for (const b of validBands) {
          sumLog += Math.log(b.targetRt60Sec / b.measuredRt60Sec!);
        }
        ratio = Math.exp(sumLog / validBands.length);
      } else {
        warnings.push('No valid broadband or octave decay metric available for update.');
        break;
      }
      nextSpec.rt60Sec = Number(
        clamp(currentSpec.rt60Sec * Math.pow(ratio, stepDamping), 0.05, 60).toFixed(4),
      );
    } else if (calibrationMode === 'dualBand') {
      const lowMid = validBands.filter((b) => b.centerFreqHz <= Math.max(1000, targetSpec.hfCrossoverHz * 0.45));
      const high = validBands.filter((b) => b.centerFreqHz >= Math.min(4000, targetSpec.hfCrossoverHz * 0.85));

      let midRatio = 1.0;
      if (lowMid.length > 0) {
        const meanLog =
          lowMid.reduce((acc, b) => acc + Math.log(b.targetRt60Sec / b.measuredRt60Sec!), 0) /
          lowMid.length;
        midRatio = Math.exp(meanLog);
      } else if (currentMeas.broadbandRt60Sec !== null && currentMeas.broadbandRt60Sec > 1e-4) {
        midRatio = targetSpec.rt60Sec / currentMeas.broadbandRt60Sec;
      }

      let hfRatioCorr = 1.0;
      if (high.length > 0) {
        const meanLogHf =
          high.reduce((acc, b) => acc + Math.log(b.targetRt60Sec / b.measuredRt60Sec!), 0) /
          high.length;
        hfRatioCorr = Math.exp(meanLogHf) / Math.max(0.25, midRatio);
      }

      nextSpec.rt60Sec = Number(
        clamp(currentSpec.rt60Sec * Math.pow(midRatio, stepDamping), 0.05, 60).toFixed(4),
      );
      nextSpec.hfDecayRatio = Number(
        clamp(currentSpec.hfDecayRatio * Math.pow(hfRatioCorr, stepDamping), 0.06, 1.95).toFixed(4),
      );
    } else {
      const lfBands = validBands.filter((b) => b.centerFreqHz <= Math.max(250, targetSpec.lfCrossoverHz * 1.15));
      const midBands = validBands.filter(
        (b) =>
          b.centerFreqHz > Math.max(250, targetSpec.lfCrossoverHz * 1.15) &&
          b.centerFreqHz < Math.min(4000, targetSpec.hfCrossoverHz * 0.85),
      );
      const hfBands = validBands.filter((b) => b.centerFreqHz >= Math.min(4000, targetSpec.hfCrossoverHz * 0.85));

      let midRatio = 1.0;
      if (midBands.length > 0) {
        const meanLog =
          midBands.reduce((acc, b) => acc + Math.log(b.targetRt60Sec / b.measuredRt60Sec!), 0) /
          midBands.length;
        midRatio = Math.exp(meanLog);
      } else if (currentMeas.broadbandRt60Sec !== null && currentMeas.broadbandRt60Sec > 1e-4) {
        midRatio = targetSpec.rt60Sec / currentMeas.broadbandRt60Sec;
      }

      let lfRatioCorr = 1.0;
      if (lfBands.length > 0) {
        const meanLogLf =
          lfBands.reduce((acc, b) => acc + Math.log(b.targetRt60Sec / b.measuredRt60Sec!), 0) /
          lfBands.length;
        lfRatioCorr = Math.exp(meanLogLf) / Math.max(0.25, midRatio);
      }

      let hfRatioCorr = 1.0;
      if (hfBands.length > 0) {
        const meanLogHf =
          hfBands.reduce((acc, b) => acc + Math.log(b.targetRt60Sec / b.measuredRt60Sec!), 0) /
          hfBands.length;
        hfRatioCorr = Math.exp(meanLogHf) / Math.max(0.25, midRatio);
      }

      nextSpec.rt60Sec = Number(
        clamp(currentSpec.rt60Sec * Math.pow(midRatio, stepDamping), 0.05, 60).toFixed(4),
      );
      nextSpec.lfDecayRatio = Number(
        clamp(currentSpec.lfDecayRatio * Math.pow(lfRatioCorr, stepDamping), 0.12, 2.4).toFixed(4),
      );
      nextSpec.hfDecayRatio = Number(
        clamp(currentSpec.hfDecayRatio * Math.pow(hfRatioCorr, stepDamping), 0.06, 1.95).toFixed(4),
      );
    }

    const candMeas = measureCandidateAbsorption(spec, nextSpec, targetSpec, captureDurationSec);
    const iterElapsed = Number((nowMs() - startMs).toFixed(1));

    if (!candMeas.ok || !candMeas.isPassive || candMeas.rmsLogError === null) {
      stepDamping *= 0.5;
      warnings.push(`Iteration ${iter} rejected (stability or measurement guard); reducing step damping.`);
      continue;
    }

    // M3.4.0-F: Comparable-band integrity guard — NEVER prefer an iteration that dropped a hard band
    const candIntegrity = computeBandIntegrity(candMeas.bands, maxBandRelTolPct);
    const bestIntegrity = computeBandIntegrity(bestMeas.bands, maxBandRelTolPct);
    const droppedHardBand =
      candIntegrity.lostBandsHz.length > bestIntegrity.lostBandsHz.length ||
      candMeas.validBandCount < bestMeas.validBandCount;

    let strictlyBetterOnComparableSet = false;
    if (!droppedHardBand) {
      if (bestMeas.rmsLogError === null) {
        strictlyBetterOnComparableSet = true;
      } else if (candMeas.validBandCount > bestMeas.validBandCount) {
        strictlyBetterOnComparableSet = candMeas.rmsLogError <= bestMeas.rmsLogError * 1.12;
      } else {
        strictlyBetterOnComparableSet = candMeas.rmsLogError < bestMeas.rmsLogError;
      }
    }

    iterations.push({
      iteration: iter,
      params: {
        rt60Sec: nextSpec.rt60Sec,
        hfDecayRatio: nextSpec.hfDecayRatio,
        lfDecayRatio: nextSpec.lfDecayRatio,
      },
      measuredBroadbandSec: candMeas.broadbandRt60Sec,
      rmsLogError: candMeas.rmsLogError,
      maxAbsRelErrorPct: candMeas.maxAbsRelErrorPct ?? 0,
      validBandCount: candMeas.validBandCount,
      retainedBaselineBands: candIntegrity.retainedValidBandsHz.length,
      lostBaselineBands: candIntegrity.lostBandsHz,
      accepted: strictlyBetterOnComparableSet,
      elapsedMs: iterElapsed,
    });

    if (strictlyBetterOnComparableSet) {
      bestSpec = nextSpec;
      bestMeas = candMeas;
      currentSpec = nextSpec;
      currentMeas = candMeas;
    } else {
      if (droppedHardBand) {
        warnings.push(
          `Iteration ${iter} rejected by M3.4.0-F band-retention guard (dropped valid band(s): ${candIntegrity.lostBandsHz.join(', ')} Hz).`,
        );
      }
      stepDamping = Math.max(0.2, stepDamping * 0.5);
    }
  }

  const finalBandIntegrity = computeBandIntegrity(bestMeas.bands, maxBandRelTolPct);
  if (finalBandIntegrity.lostBandsHz.length > 0) {
    warnings.push(
      `Calibration lost ${finalBandIntegrity.lostBandsHz.length} originally valid octave band(s): ${finalBandIntegrity.lostBandsHz.join(', ')} Hz.`,
    );
  }
  if (!finalBandIntegrity.maxBandRelErrorWithinTol && calibrationMode !== 'broadband') {
    warnings.push(
      `Maximum single-band relative error (${bestMeas.maxAbsRelErrorPct?.toFixed(2) ?? 'N/A'}%) exceeds strict ${maxBandRelTolPct}% per-band tolerance.`,
    );
  }

  // M3.4.0-F: Honest status classification requiring RMS + max per-band error + region coverage + band retention
  let status: CalibrationStatus;
  if (bestMeas.rmsLogError === null || (bestMeas.validBandCount === 0 && bestMeas.broadbandRt60Sec === null)) {
    status = 'INVALID';
  } else if (
    !cancelled &&
    bestMeas.rmsLogError <= targetRmsTol &&
    finalBandIntegrity.requiredRegionsCovered &&
    finalBandIntegrity.maxBandRelErrorWithinTol &&
    finalBandIntegrity.lostBandsHz.length === 0
  ) {
    status = 'CALIBRATED';
  } else if (
    bestMeas.rmsLogError <= 0.16 ||
    (initial.rmsLogError !== null &&
      bestMeas.rmsLogError < initial.rmsLogError * 0.92 &&
      finalBandIntegrity.lostBandsHz.length === 0)
  ) {
    status = 'PARTIALLY_CALIBRATED';
  } else {
    status = 'NOT_CONVERGED';
  }

  void evaluateTargetRt60AtFreq(targetSpec, 1000, spec.sampleRate);

  return {
    status,
    calibrationMode,
    sampleRate: spec.sampleRate,
    dimension: spec.dimension,
    captureDurationSec,
    targetSpec,
    calibratedSpec: bestSpec,
    beforeBroadbandRt60Sec: initial.broadbandRt60Sec,
    afterBroadbandRt60Sec: bestMeas.broadbandRt60Sec,
    beforeBands: initial.bands,
    afterBands: bestMeas.bands,
    beforeRmsLogError: initial.rmsLogError,
    afterRmsLogError: bestMeas.rmsLogError,
    beforeMaxRelErrorPct: initial.maxAbsRelErrorPct,
    afterMaxRelErrorPct: bestMeas.maxAbsRelErrorPct,
    bandIntegrity: finalBandIntegrity,
    iterations,
    iterationCount: Math.max(0, iterations.length - 1),
    cancelled,
    elapsedMs: Number((nowMs() - startMs).toFixed(1)),
    provenance: {
      timestampIso: new Date().toISOString(),
      irSignature: bestMeas.irSignature ?? initial.irSignature,
      method: 'analytical_plus_bounded_damped_ratio_refinement_v2_band_guarded',
      hardMaxIterations,
      hardTimeoutMs,
    },
    warnings: Array.from(new Set(warnings)),
  };
}

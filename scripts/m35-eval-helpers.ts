/**
 * Candles M3.5 — Shared Evaluation & Provenance Helpers for Controlled Experiments
 *
 * Ensures every M3.5 experiment measures identical, honest metrics across
 * Regime A (Same Topology), Regime B (Equal Decay), Regime C (Equal Memory),
 * and Regime D (Equal Processing Budget).
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { compileVisualGraph } from '../src/dsp/compiler';
import { createCausalExecutor } from '../src/dsp/executor';
import { analyzeSchroederDecay } from '../src/dsp/analysis/decay/schroeder';
import { analyzeEchoDensity } from '../src/dsp/analysis/density/echoDensity';
import { analyzeStereoResponse } from '../src/dsp/analysis/stereo/stereoAnalysis';
import { analyzeMultichannelOctaveDecay } from '../src/dsp/absorption/octaveDecay';
import { analyzeAbsorptionStability, classifyLtvStability } from '../src/dsp/absorption/stability';
import { designFdnAbsorption } from '../src/dsp/absorption/threeBand';
import {
  evaluateColorationMetrics,
  evaluateGuardedMixingTime,
} from '../src/dsp/diffusion/paretoAndColoration';
import { resolveStereoFdnLayout } from '../src/dsp/fdn/topology/stereoFdnLayout';
import {
  classifyPitchRegime,
  estimateModulationResources,
} from '../src/dsp/modulation';
import { analyzeSustainedToneSidebands } from '../src/dsp/modulation/pitchAnalysis';
import type { VisualEdgeLike, VisualNodeLike } from '../src/dsp/contract/types';
import type { MemoryProfile } from '../src/dsp/memory/bufferPolicy';

export const REPORTS_DIR = path.resolve(process.cwd(), 'reports');
fs.mkdirSync(REPORTS_DIR, { recursive: true });

export function getHonestProvenance(sampleRate = 48000) {
  try {
    const sha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const branch = execSync('git rev-parse --abbrev-ref HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return {
      gitMetadataAvailable: true,
      commitSha: sha,
      branch,
      timestampIso: new Date().toISOString(),
      sampleRate,
    };
  } catch {
    return {
      gitMetadataAvailable: false,
      commitSha: 'unavailable_no_git_in_sandbox',
      branch: null,
      timestampIso: new Date().toISOString(),
      sampleRate,
    };
  }
}

export function writeJsonReport(filename: string, payload: unknown): string {
  const outPath = path.join(REPORTS_DIR, filename);
  fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return outPath;
}

export interface FullGraphEvaluation {
  id: string;
  label: string;
  sampleRate: number;
  memoryProfile: MemoryProfile;
  compiledOk: boolean;
  graphSignature: string;
  systemClass: 'LTI' | 'LTV';
  resources: {
    delayRamBytes: number;
    delayRamKiB: number;
    fdnDelayRamBytes: number;
    diffuserDelayRamBytes: number;
    instanceTypedArrayRamBytes: number;
    instanceTypedArrayRamKiB: number;
    sharedSineLutBytes: number;
    sharedSineLutKiB: number;
    totalWithSharedLutBytes: number;
    totalWithSharedLutKiB: number;
    modulationFlopsPerSample: number;
    estimatedTotalFlopsPerSample: number;
    modulatedLinesCount: number;
    fdnDimension: number;
    extractionTapPosition: string | null;
  };
  stability: {
    freezeEligibility: string | null;
    freezeOperatorClass: string | null;
    ltvStabilityClass: string | null;
    sigmaMaxA: number | null;
    sigmaMaxUpperBound: number | null;
    worstLineGain: number | null;
    staticLoopBound: number | null;
    faultCount: number;
    nonFiniteCount: number;
    recoveryEventCount: number;
  };
  acoustics: {
    t30Sec: number | null;
    t20Sec: number | null;
    edtSec: number | null;
    r2T30: number | null;
    mixingTimeStandardMs: number | null;
    mixingTimeGuardedMs: number | null;
    meanLateNed: number | null;
    periodicityIndex: number | null;
    crestFactorDb: number | null;
    earlyCorrelation: number | null;
    lateCorrelation: number | null;
    globalCorrelation: number | null;
    monoCompatibilityDropDb: number | null;
    octaveBandT30Sec: Record<string, number | null>;
    hfToMidDecayRatio: number | null;
    lfToMidDecayRatio: number | null;
    estimatedMaxPitchCents: number;
    pitchRegime: string;
    sustainedToneSidebandRatioDb: number | null;
    irPeak: number;
  };
}

export function cloneGraphWithFdnOverrides(
  nodes: VisualNodeLike[],
  edges: VisualEdgeLike[],
  fdnOverrides: Record<string, number> = {},
): { nodes: VisualNodeLike[]; edges: VisualEdgeLike[] } {
  const cNodes: VisualNodeLike[] = JSON.parse(JSON.stringify(nodes));
  const cEdges: VisualEdgeLike[] = JSON.parse(JSON.stringify(edges));
  const fdn = cNodes.find((n) => n.type === 'stereoFdn');
  if (fdn?.data?.params) {
    for (const [k, v] of Object.entries(fdnOverrides)) {
      if ((fdn.data.params as any)[k]) (fdn.data.params as any)[k].value = v;
      else (fdn.data.params as any)[k] = { value: v };
    }
  }
  const out = cNodes.find((n) => n.type === 'audioOut');
  if (out?.data?.params && (out.data.params as any).limiter) {
    (out.data.params as any).limiter.value = 0; // Always limiter OFF for scientific analysis
  }
  return { nodes: cNodes, edges: cEdges };
}

export function evaluateVisualReverbGraph(
  id: string,
  label: string,
  nodes: VisualNodeLike[],
  edges: VisualEdgeLike[],
  options: {
    sampleRate?: number;
    memoryProfile?: MemoryProfile;
    durationSec?: number;
    runPitchBattery?: boolean;
  } = {},
): FullGraphEvaluation {
  const sampleRate = options.sampleRate ?? 48000;
  const memoryProfile = options.memoryProfile ?? 'compact';
  const durationSec = options.durationSec ?? 4.0;
  const runPitchBattery = options.runPitchBattery ?? false;

  const { nodes: cleanNodes, edges: cleanEdges } = cloneGraphWithFdnOverrides(nodes, edges);

  const compiled = compileVisualGraph(cleanNodes, cleanEdges, {}, {
    sampleRate,
    memoryProfile,
    temporalSemantics: 'causal_topological_v1',
    presetName: label,
  });
  if (!compiled.ok || !compiled.ir) {
    throw new Error(`Compile failed for ${id}: ${compiled.diagnostics[0]?.message ?? 'unknown'}`);
  }

  const exec = createCausalExecutor();
  const prep = exec.prepare(compiled.ir, { enableParamSmoothing: false, telemetryMode: 'offline' });
  if (!prep.ok) {
    throw new Error(`Prepare failed for ${id}: ${prep.diagnostics.map((d) => d.message).join('; ')}`);
  }
  const totalSamples = Math.floor(sampleRate * durationSec);
  const inL = new Float32Array(totalSamples);
  const inR = new Float32Array(totalSamples);
  inL[0] = 1.0;
  inR[0] = 1.0;

  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);
  const blockSize = 128;
  for (let off = 0; off < totalSamples; off += blockSize) {
    const len = Math.min(blockSize, totalSamples - off);
    exec.processBlock(
      inL.subarray(off, off + len),
      inR.subarray(off, off + len),
      outL.subarray(off, off + len),
      outR.subarray(off, off + len),
      len,
    );
  }

  const diag = exec.getDiagnostics();
  const mem = exec.getMemoryStats();
  exec.dispose();

  // Inspect stereoFdn layout & resource planning
  const fdnNode = cleanNodes.find((n) => n.type === 'stereoFdn');
  let fdnDimension = 4;
  let extractionTapPosition: string | null = null;
  let fdnDelayRamBytes = 0;
  let modFlops = 0;
  let modulatedLinesCount = 0;
  let sharedSineLutBytes = 0;
  let estimatedMaxPitchCents = 0;
  let pitchRegime: string = 'STATIC_ZERO_DEVIATION';
  let freezeEligibility: string | null = null;
  let freezeOperatorClass: string | null = null;
  let ltvStabilityClass: string | null = null;
  let sigmaMaxA: number | null = null;
  let sigmaMaxUpperBound: number | null = null;
  let worstLineGain: number | null = null;
  let staticLoopBound: number | null = null;
  let systemClass: 'LTI' | 'LTV' = 'LTI';
  let estimatedTotalFlops = 0;

  if (fdnNode) {
    const rawFdnParams: Record<string, any> = {};
    for (const [k, v] of Object.entries((fdnNode.data?.params ?? {}) as Record<string, any>)) {
      rawFdnParams[k] = v && typeof v === 'object' && 'value' in v ? v.value : v;
    }
    const layout = resolveStereoFdnLayout(rawFdnParams, sampleRate, memoryProfile);
    fdnDimension = layout.dimension;
    extractionTapPosition = layout.extractionTapPosition;
    fdnDelayRamBytes = layout.monoDelayBytes;
    const modPlan = layout.modulationPlan;
    const modRes = estimateModulationResources(modPlan, memoryProfile);
    modFlops = modRes.opsPerSample.totalModulationFlops;
    modulatedLinesCount = modPlan.activeLineCount;
    sharedSineLutBytes = modRes.sharedLutRamBytes;
    systemClass = modPlan.enabled && modulatedLinesCount > 0 ? 'LTV' : 'LTI';

    if (systemClass === 'LTV') {
      estimatedMaxPitchCents = Number(modPlan.estimatedPeakPitchCents.toFixed(4));
      pitchRegime = classifyPitchRegime(estimatedMaxPitchCents);
    }

    const absDesign = designFdnAbsorption(layout.effectiveDelaysSamples, sampleRate, {
      mode: layout.absorptionMode,
      topology: layout.absorptionTopology,
      rt60Sec: layout.rt60Sec,
      hfDecayRatio: layout.hfDecayRatio,
      lfDecayRatio: layout.lfDecayRatio,
      lfCrossoverHz: layout.lfCrossoverHz,
      hfCrossoverHz: layout.hfCrossoverHz,
    });
    const stab = analyzeAbsorptionStability(layout.matrixA, absDesign);
    const ltvStab = classifyLtvStability({
      isModulationActive: modPlan.enabled,
      isExperimentalInterpolator: modPlan.isExperimental,
      staticStabilityClass: stab.stabilityClass,
      staticLoopBound: stab.sufficientDissipationBound,
      maxDelayVelocitySamplesPerSample: modPlan.estimatedPeakVelocity,
      rt60Sec: absDesign.spec.rt60Sec,
      empiricallyStressQualified: false,
    });
    freezeEligibility = stab.freezeEligibility;
    freezeOperatorClass = stab.freezeOperatorClass ?? null;
    ltvStabilityClass = ltvStab.classification;
    sigmaMaxA = stab.sigmaMaxA;
    sigmaMaxUpperBound = stab.sigmaMaxAUpperBound;
    worstLineGain = stab.maxPerLineFilterGainUpperBound;
    staticLoopBound = stab.sufficientDissipationBound;

    // Coarse analytical FLOPs/sample breakdown (matrix fast path + absorption + modulation + diffusers)
    const matrixFlops =
      layout.matrixFamily === 'hadamard'
        ? fdnDimension * Math.log2(fdnDimension) + fdnDimension
        : layout.matrixFamily === 'householder'
          ? 3 * fdnDimension
          : 2 * fdnDimension * fdnDimension;
    const absFlopsPerLine =
      layout.absorptionMode === 'THREE_BAND_RT60' ? 18 : layout.absorptionMode === 'DUAL_BAND_RT60' ? 10 : 4;
    const diffNodes = cleanNodes.filter((n) => n.type === 'diffuserBank');
    const totalDiffStages = diffNodes.reduce((acc, n) => {
      const raw = (n.data?.params as any)?.stages;
      const val = raw && typeof raw === 'object' && 'value' in raw ? Number(raw.value) : Number(raw ?? 0);
      return acc + Math.max(1, Math.round(val));
    }, 0);
    // Stereo diffuser stage: 2 channels × ~6 FLOPs/stage
    const diffFlops = totalDiffStages * 12;
    estimatedTotalFlops = Math.round(matrixFlops + fdnDimension * (absFlopsPerLine + 6) + modFlops + diffFlops + 16);
  }

  const diffuserDelayRamBytes = Math.max(0, mem.delayBufferBytes - fdnDelayRamBytes);

  // Acoustics
  const decay = analyzeSchroederDecay(outL, sampleRate);
  const ned = analyzeEchoDensity(outL, sampleRate);
  const guardedMixing = evaluateGuardedMixingTime(outL, sampleRate);
  const coloration = evaluateColorationMetrics(outL, sampleRate);
  const stereo = analyzeStereoResponse(outL, outR, sampleRate);
  const octave = analyzeMultichannelOctaveDecay(outL, outR, sampleRate);

  const octaveBandT30Sec: Record<string, number | null> = {};
  for (const b of octave.bands) {
    const val = b.stereoEnergyRt60Sec ?? b.t30Sec ?? b.leftRt60Sec;
    octaveBandT30Sec[`${b.centerFreqHz}Hz`] = val !== null ? Number(val.toFixed(4)) : null;
  }
  const midT30 = octaveBandT30Sec['1000Hz'] ?? octaveBandT30Sec['500Hz'] ?? decay.t30.valueSec;
  const hfT30 = octaveBandT30Sec['4000Hz'] ?? octaveBandT30Sec['8000Hz'];
  const lfT30 = octaveBandT30Sec['125Hz'] ?? octaveBandT30Sec['250Hz'];

  // Mono compatibility drop (dB): 20*log10(rms(0.5*(L+R)) / sqrt(0.5*(rmsL^2 + rmsR^2)))
  let sumL2 = 0;
  let sumR2 = 0;
  let sumM2 = 0;
  let irPeak = 0;
  for (let i = 0; i < totalSamples; i++) {
    const l = outL[i];
    const r = outR[i];
    const m = 0.5 * (l + r);
    sumL2 += l * l;
    sumR2 += r * r;
    sumM2 += m * m;
    irPeak = Math.max(irPeak, Math.abs(l), Math.abs(r));
  }
  const rmsStereo = Math.sqrt(0.5 * (sumL2 + sumR2) / Math.max(1, totalSamples));
  const rmsMono = Math.sqrt(sumM2 / Math.max(1, totalSamples));
  const monoCompatibilityDropDb =
    rmsStereo > 1e-12 && rmsMono > 1e-12 ? Number((20 * Math.log10(rmsMono / rmsStereo)).toFixed(3)) : null;

  // Optional sustained 440 Hz tone sideband battery
  let sustainedToneSidebandRatioDb: number | null = null;
  if (runPitchBattery) {
    const execTone = createCausalExecutor();
    execTone.prepare(compiled.ir, { enableParamSmoothing: false, telemetryMode: 'offline' });
    // Measure actual near-carrier energy after a settling interval. At 48 kHz
    // 2^20 samples give 0.046 Hz/bin (the BH carrier exclusion is +/-4 bins).
    // Closer components remain unresolved; this is not total FM sideband energy.
    const fftSize = 2 ** 20;
    const settleSamples = Math.ceil(sampleRate * Math.max(3, durationSec));
    const toneLen = settleSamples + fftSize;
    const tInL = new Float32Array(toneLen);
    const tInR = new Float32Array(toneLen);
    const tOutL = new Float32Array(toneLen);
    const tOutR = new Float32Array(toneLen);
    for (let i = 0; i < toneLen; i++) {
      const s = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
      tInL[i] = s;
      tInR[i] = s;
    }
    for (let off = 0; off < toneLen; off += blockSize) {
      const len = Math.min(blockSize, toneLen - off);
      execTone.processBlock(
        tInL.subarray(off, off + len),
        tInR.subarray(off, off + len),
        tOutL.subarray(off, off + len),
        tOutR.subarray(off, off + len),
        len,
      );
    }
    execTone.dispose();
    const sb = analyzeSustainedToneSidebands(tOutL, 440, sampleRate, { startSample: settleSamples, fftSize });
    // A missing/very weak carrier is not a meaningful ratio.
    sustainedToneSidebandRatioDb = sb.carrierLevelDb > -120 && Number.isFinite(sb.sidebandToCarrierDb)
      ? Number(sb.sidebandToCarrierDb.toFixed(2)) : null;
  }

  return {
    id,
    label,
    sampleRate,
    memoryProfile,
    compiledOk: true,
    graphSignature: compiled.ir.signatures.sourceGraphSignature,
    systemClass,
    resources: {
      delayRamBytes: mem.delayBufferBytes,
      delayRamKiB: Number((mem.delayBufferBytes / 1024).toFixed(2)),
      fdnDelayRamBytes,
      diffuserDelayRamBytes,
      instanceTypedArrayRamBytes: mem.totalTypedArrayBytes,
      instanceTypedArrayRamKiB: Number((mem.totalTypedArrayBytes / 1024).toFixed(2)),
      sharedSineLutBytes,
      sharedSineLutKiB: Number((sharedSineLutBytes / 1024).toFixed(2)),
      totalWithSharedLutBytes: mem.totalTypedArrayBytes + sharedSineLutBytes,
      totalWithSharedLutKiB: Number(((mem.totalTypedArrayBytes + sharedSineLutBytes) / 1024).toFixed(2)),
      modulationFlopsPerSample: modFlops,
      estimatedTotalFlopsPerSample: estimatedTotalFlops,
      modulatedLinesCount,
      fdnDimension,
      extractionTapPosition,
    },
    stability: {
      freezeEligibility,
      freezeOperatorClass,
      ltvStabilityClass,
      sigmaMaxA,
      sigmaMaxUpperBound,
      worstLineGain,
      staticLoopBound,
      faultCount: diag.nonFiniteCount + diag.overflowCount + diag.faultCount,
      nonFiniteCount: diag.nonFiniteCount,
      recoveryEventCount: diag.recoveryCount,
    },
    acoustics: {
      t30Sec: decay.t30.valid && decay.t30.valueSec !== null ? Number(decay.t30.valueSec.toFixed(4)) : null,
      t20Sec: decay.t20.valid && decay.t20.valueSec !== null ? Number(decay.t20.valueSec.toFixed(4)) : null,
      edtSec: decay.edt.valid && decay.edt.valueSec !== null ? Number(decay.edt.valueSec.toFixed(4)) : null,
      r2T30: decay.t30.valid && decay.t30.rSquared !== null ? Number(decay.t30.rSquared.toFixed(4)) : null,
      mixingTimeStandardMs: ned.mixingTimeMs !== null ? Number(ned.mixingTimeMs.toFixed(2)) : null,
      mixingTimeGuardedMs: guardedMixing.mixingTimeMs !== null ? Number(guardedMixing.mixingTimeMs.toFixed(2)) : null,
      meanLateNed: Number(ned.meanLateNed.toFixed(4)),
      periodicityIndex: Number(coloration.periodicityIndex.toFixed(4)),
      crestFactorDb: Number(coloration.crestFactorDb.toFixed(2)),
      earlyCorrelation: stereo.earlyCorrelation !== null ? Number(stereo.earlyCorrelation.toFixed(4)) : null,
      lateCorrelation: stereo.lateCorrelation !== null ? Number(stereo.lateCorrelation.toFixed(4)) : null,
      globalCorrelation: stereo.globalCorrelation !== null ? Number(stereo.globalCorrelation.toFixed(4)) : null,
      monoCompatibilityDropDb,
      octaveBandT30Sec,
      hfToMidDecayRatio: midT30 && hfT30 ? Number((hfT30 / midT30).toFixed(3)) : null,
      lfToMidDecayRatio: midT30 && lfT30 ? Number((lfT30 / midT30).toFixed(3)) : null,
      estimatedMaxPitchCents,
      pitchRegime,
      sustainedToneSidebandRatioDb,
      irPeak: Number(irPeak.toFixed(6)),
    },
  };
}

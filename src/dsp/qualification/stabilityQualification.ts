/**
 * Extended Stability & Freeze Qualification Harness — Candles M3.5 (M3.5.0-D & M3.5.0-F)
 *
 * Pure TypeScript, zero DOM/WebAudio dependencies.
 *
 * Monitors strictly with limiter = OFF:
 *   - nonFiniteCount, overflowCount, numericalFaultCount, recoveryEventCount
 *   - peakAmplitude, overallRmsDb, postExcitationTailRmsDb
 *   - internal energy trajectory (start/mid/late window), energyGrowthRatio
 *   - per-line FDN energy distribution (read/write energy)
 *   - filter state finiteness & buffer bounds compliance
 *
 * Rejection rule (M3.5.0-F):
 *   NEVER approves a configuration that depends on automatic recovery events or clipping!
 */

import { compileVisualGraph } from '../compiler';
import type { VisualEdgeLike, VisualNodeLike } from '../contract/types';
import { createCausalExecutor } from '../executor';
import type { MemoryProfile } from '../memory/bufferPolicy';

export type StabilityExcitationKind =
  | 'impulse'
  | 'repeatedImpulses'
  | 'noiseBurst'
  | 'sustainedNoise'
  | 'multitone'
  | 'sine'
  | 'syntheticChords'
  | 'antiphase'
  | 'stereoIndependent';

export interface ParameterAutomationEvent {
  atSample: number;
  nodeId: string;
  paramName: string;
  value: number;
}

export interface ExtendedStabilityCaseOptions {
  id: string;
  label: string;
  nodes: VisualNodeLike[];
  edges: VisualEdgeLike[];
  sampleRate?: number;
  blockSize?: number;
  durationSec: number;
  excitation: StabilityExcitationKind;
  excitationDurationSec?: number;
  memoryProfile?: MemoryProfile;
  automation?: ParameterAutomationEvent[];
  /** Maximum allowed peak amplitude (default 12.0; high sustained noise may reach ~4–8 without clipping) */
  maxAllowedPeak?: number;
  /** If true, verifies post-excitation tail decays (energyEnd <= energyMid * maxGrowthRatio) */
  expectDecayAfterExcitation?: boolean;
  /** Maximum permitted late-to-mid energy ratio during passive decay or freeze sustain */
  maxEnergyGrowthRatio?: number;
}

export interface ExtendedStabilityResult {
  id: string;
  label: string;
  compiledOk: boolean;
  preparedOk: boolean;
  sampleRate: number;
  blockSize: number;
  durationSec: number;
  excitation: StabilityExcitationKind;
  limiterEnabled: false;
  nonFiniteCount: number;
  overflowCount: number;
  numericalFaultCount: number;
  recoveryEventCount: number;
  peakAmplitude: number;
  overallRmsDb: number;
  postExcitationRmsDb: number | null;
  windowEnergyFirstSec: number;
  windowEnergyMidSec: number;
  windowEnergyFinalSec: number;
  energyGrowthRatioLateVsMid: number | null;
  perLineMeanEnergy: number[];
  automationAppliedCount: number;
  automationRejectedCount: number;
  passed: boolean;
  failureReasons: string[];
}

function makeSeededPrng(seed: number) {
  let s = (seed >>> 0) || 1337;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 0xffffffff) * 2 - 1;
  };
}

function forceLimiterOffNodes(nodes: VisualNodeLike[]): VisualNodeLike[] {
  return nodes.map((n) => {
    if (n.type !== 'audioOut') return n;
    const params = { ...(n.data?.params ?? {}) };
    if (params.limiter) {
      params.limiter = { ...params.limiter, value: 0 };
    } else {
      params.limiter = { value: 0 };
    }
    return {
      ...n,
      data: {
        ...n.data,
        params,
      },
    };
  });
}

export function runExtendedStabilityCase(opts: ExtendedStabilityCaseOptions): ExtendedStabilityResult {
  const sr = opts.sampleRate ?? 48000;
  const blockSize = opts.blockSize ?? 128;
  const totalSamples = Math.max(blockSize, Math.round(sr * opts.durationSec));
  const excSamples = Math.round(
    sr * (opts.excitationDurationSec ?? (opts.excitation === 'noiseBurst' ? 0.5 : opts.durationSec)),
  );
  const failureReasons: string[] = [];

  const safeNodes = forceLimiterOffNodes(opts.nodes);
  const comp = compileVisualGraph(safeNodes, opts.edges, {}, {
    sampleRate: sr,
    memoryProfile: opts.memoryProfile ?? 'compact',
    temporalSemantics: 'causal_topological_v1',
  });

  if (!comp.ok || !comp.ir) {
    return {
      id: opts.id,
      label: opts.label,
      compiledOk: false,
      preparedOk: false,
      sampleRate: sr,
      blockSize,
      durationSec: opts.durationSec,
      excitation: opts.excitation,
      limiterEnabled: false,
      nonFiniteCount: 0,
      overflowCount: 0,
      numericalFaultCount: 0,
      recoveryEventCount: 0,
      peakAmplitude: 0,
      overallRmsDb: -160,
      postExcitationRmsDb: null,
      windowEnergyFirstSec: 0,
      windowEnergyMidSec: 0,
      windowEnergyFinalSec: 0,
      energyGrowthRatioLateVsMid: null,
      perLineMeanEnergy: [],
      automationAppliedCount: 0,
      automationRejectedCount: 0,
      passed: false,
      failureReasons: ['Graph compilation failed'],
    };
  }

  const exec = createCausalExecutor();
  const prep = exec.prepare(comp.ir, {
    enableParamSmoothing: true,
    telemetryMode: 'diagnostic',
    diagnosticMode: false,
  });

  if (!prep.ok) {
    exec.dispose();
    return {
      id: opts.id,
      label: opts.label,
      compiledOk: true,
      preparedOk: false,
      sampleRate: sr,
      blockSize,
      durationSec: opts.durationSec,
      excitation: opts.excitation,
      limiterEnabled: false,
      nonFiniteCount: 0,
      overflowCount: 0,
      numericalFaultCount: 0,
      recoveryEventCount: 0,
      peakAmplitude: 0,
      overallRmsDb: -160,
      postExcitationRmsDb: null,
      windowEnergyFirstSec: 0,
      windowEnergyMidSec: 0,
      windowEnergyFinalSec: 0,
      energyGrowthRatioLateVsMid: null,
      perLineMeanEnergy: [],
      automationAppliedCount: 0,
      automationRejectedCount: 0,
      passed: false,
      failureReasons: [`Executor prepare failed: ${prep.diagnostics.map((d) => d.message).join('; ')}`],
    };
  }

  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);
  const outL = new Float32Array(blockSize);
  const outR = new Float32Array(blockSize);
  const prngL = makeSeededPrng(3501);
  const prngR = makeSeededPrng(7507);

  const sortedAuto = [...(opts.automation ?? [])].sort((a, b) => a.atSample - b.atSample);
  let autoIdx = 0;
  let automationAppliedCount = 0;
  let automationRejectedCount = 0;

  let peak = 0;
  let sumSqAll = 0;
  let sumSqPostExc = 0;
  let postExcCount = 0;
  let nonFiniteOut = 0;

  const winSamples = Math.min(sr, Math.max(blockSize, Math.floor(totalSamples / 3)));
  const midStart = Math.max(winSamples, Math.floor(totalSamples * 0.5 - winSamples * 0.5));
  const endStart = Math.max(0, totalSamples - winSamples);
  let energyFirst = 0;
  let energyMid = 0;
  let energyFinal = 0;

  const chordFreqs = [220, 277.18, 329.63, 440, 554.37, 659.25];
  const multiFreqs = [137, 440, 1180, 3150, 7400];

  for (let sampleBase = 0; sampleBase < totalSamples; sampleBase += blockSize) {
    const frames = Math.min(blockSize, totalSamples - sampleBase);

    while (autoIdx < sortedAuto.length && sortedAuto[autoIdx].atSample <= sampleBase) {
      const ev = sortedAuto[autoIdx++];
      const res = exec.updateParameter(ev.nodeId, ev.paramName, ev.value);
      if (res.applied) automationAppliedCount++;
      else automationRejectedCount++;
    }

    for (let i = 0; i < frames; i++) {
      const n = sampleBase + i;
      let xL = 0;
      let xR = 0;
      const active = n < excSamples;
      if (active) {
        const t = n / sr;
        switch (opts.excitation) {
          case 'impulse':
            if (n === 0) {
              xL = 1.0;
              xR = 1.0;
            }
            break;
          case 'repeatedImpulses':
            if (n % Math.round(sr * 0.4) === 0) {
              xL = 0.9;
              xR = 0.9;
            }
            break;
          case 'noiseBurst':
          case 'sustainedNoise':
            xL = prngL() * 0.2;
            xR = prngR() * 0.2;
            break;
          case 'sine':
            xL = Math.sin(2 * Math.PI * 440 * t) * 0.25;
            xR = xL;
            break;
          case 'multitone': {
            let s = 0;
            for (let k = 0; k < multiFreqs.length; k++) s += Math.sin(2 * Math.PI * multiFreqs[k] * t);
            xL = (s / multiFreqs.length) * 0.3;
            xR = xL;
            break;
          }
          case 'syntheticChords': {
            const env = Math.exp(-((n % Math.round(sr * 1.5)) / (sr * 0.6)));
            let sL = 0;
            let sR = 0;
            for (let k = 0; k < chordFreqs.length; k++) {
              const v = Math.sin(2 * Math.PI * chordFreqs[k] * t);
              if (k % 2 === 0) sL += v;
              else sR += v;
            }
            xL = (sL / 3) * 0.28 * env;
            xR = (sR / 3) * 0.28 * env;
            break;
          }
          case 'antiphase':
            xL = prngL() * 0.22;
            xR = -xL;
            break;
          case 'stereoIndependent':
            xL = Math.sin(2 * Math.PI * 330 * t) * 0.2 + prngL() * 0.08;
            xR = Math.sin(2 * Math.PI * 495 * t) * 0.2 + prngR() * 0.08;
            break;
        }
      }
      inL[i] = xL;
      inR[i] = xR;
    }

    exec.processBlock(inL, inR, outL, outR, frames);

    for (let i = 0; i < frames; i++) {
      const n = sampleBase + i;
      const yL = outL[i];
      const yR = outR[i];
      if (!Number.isFinite(yL) || !Number.isFinite(yR)) {
        nonFiniteOut++;
        continue;
      }
      const mag = Math.max(Math.abs(yL), Math.abs(yR));
      if (mag > peak) peak = mag;
      const e = 0.5 * (yL * yL + yR * yR);
      sumSqAll += e;
      if (n >= excSamples) {
        sumSqPostExc += e;
        postExcCount++;
      }
      if (n < winSamples) energyFirst += e;
      if (n >= midStart && n < midStart + winSamples) energyMid += e;
      if (n >= endStart) energyFinal += e;
    }
  }

  const diag = exec.getDiagnostics();
  const fdnTelemetry = diag.nodeTelemetry.find((t) => t.nodeType === 'stereoFdn');
  const perLineMeanEnergy: number[] = [];
  if (fdnTelemetry?.stereoFdnLines) {
    for (const line of fdnTelemetry.stereoFdnLines) {
      const rms = line.readSignalRms ?? line.rms ?? 0;
      perLineMeanEnergy.push(Number((rms * rms).toExponential(4)));
    }
  }
  exec.dispose();

  const totalNonFinite = diag.nonFiniteCount + nonFiniteOut;
  const overflowCount = diag.overflowCount;
  const numericalFaultCount = diag.faultCount;
  const recoveryEventCount = diag.recoveryCount;

  const overallRmsDb = 10 * Math.log10(Math.max(1e-24, sumSqAll / totalSamples));
  const postExcitationRmsDb =
    postExcCount > 0 ? 10 * Math.log10(Math.max(1e-24, sumSqPostExc / postExcCount)) : null;

  const growthRatio = energyMid > 1e-18 ? energyFinal / energyMid : null;

  const maxAllowedPeak = opts.maxAllowedPeak ?? 14.0;
  if (totalNonFinite > 0) failureReasons.push(`Non-finite samples detected (${totalNonFinite})`);
  if (overflowCount > 0) failureReasons.push(`Numerical overflows detected (${overflowCount})`);
  if (recoveryEventCount > 0) failureReasons.push(`State recovery events triggered (${recoveryEventCount}); hidden instability rejected`);
  if (numericalFaultCount > 0) failureReasons.push(`Executor numerical faults recorded (${numericalFaultCount})`);
  if (peak > maxAllowedPeak) failureReasons.push(`Peak amplitude ${peak.toFixed(4)} exceeded limit ${maxAllowedPeak}`);
  if (
    opts.expectDecayAfterExcitation &&
    growthRatio !== null &&
    growthRatio > (opts.maxEnergyGrowthRatio ?? 1.05)
  ) {
    failureReasons.push(
      `Late energy grew relative to mid window (ratio ${growthRatio.toFixed(4)} > ${(opts.maxEnergyGrowthRatio ?? 1.05).toFixed(3)})`,
    );
  }

  return {
    id: opts.id,
    label: opts.label,
    compiledOk: true,
    preparedOk: true,
    sampleRate: sr,
    blockSize,
    durationSec: opts.durationSec,
    excitation: opts.excitation,
    limiterEnabled: false,
    nonFiniteCount: totalNonFinite,
    overflowCount,
    numericalFaultCount,
    recoveryEventCount,
    peakAmplitude: Number(peak.toFixed(6)),
    overallRmsDb: Number(overallRmsDb.toFixed(2)),
    postExcitationRmsDb: postExcitationRmsDb !== null ? Number(postExcitationRmsDb.toFixed(2)) : null,
    windowEnergyFirstSec: Number(energyFirst.toExponential(4)),
    windowEnergyMidSec: Number(energyMid.toExponential(4)),
    windowEnergyFinalSec: Number(energyFinal.toExponential(4)),
    energyGrowthRatioLateVsMid: growthRatio !== null ? Number(growthRatio.toFixed(5)) : null,
    perLineMeanEnergy,
    automationAppliedCount,
    automationRejectedCount,
    passed: failureReasons.length === 0,
    failureReasons,
  };
}

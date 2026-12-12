/**
 * Candles M3.3 — Controlled Broadband RT60 Calibration & Invariance Experiment
 *
 * Writes: reports/m3_3_broadband_rt60_validation.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import {
  calibrateFdnAbsorption,
  computePerLineBroadbandGain,
  designFdnAbsorption,
} from '../src/dsp/absorption';
import { compileVisualGraph } from '../src/dsp/compiler';
import { prepareCausalPlan } from '../src/dsp/executor/preparation/preparePlan';
import {
  FdnDesignerSpec,
  generateFdnCandidateVisualGraph,
} from '../src/dsp/fdn/designer/fdnDesigner';

function getProvenance() {
  try {
    const sha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return { gitMetadataAvailable: true, commitSha: sha };
  } catch {
    return { gitMetadataAvailable: false, commitSha: 'unavailable_no_git_in_sandbox' };
  }
}

async function main() {
  const sampleRate = 48000;
  const targetsSec = [0.5, 1.0, 2.0, 4.0, 8.0];
  const dimensions: Array<2 | 4 | 8> = [2, 4, 8];

  const sweeps: Array<Record<string, unknown>> = [];

  for (const dim of dimensions) {
    for (const targetRt60 of targetsSec) {
      const spec: FdnDesignerSpec = {
        id: `rt60_n${dim}_${targetRt60}s`,
        label: `FDN-${dim} Broadband ${targetRt60}s`,
        sampleRate,
        memoryProfile: 'compact',
        dimension: dim,
        matrixFamily: 'hadamard',
        injectionFamily: 'dualColumnOrthogonal',
        extractionFamily: 'orthogonal',
        coupling: 'independent',
        delayStrategy: 'primeOriented',
        minDelayMs: dim === 2 ? 19.0 : 13.7,
        maxDelayMs: dim === 2 ? 31.0 : dim === 4 ? 37.9 : 53.3,
        feedbackGain: 0.85,
        damping: 0.0,
        dryMix: 0,
        wetMix: 1.0,
        freeze: false,
        seed: 3300 + dim,
        absorptionMode: 'BROADBAND_RT60',
        absorptionTopology: 'firstOrderShelf',
        rt60Sec: targetRt60,
        hfDecayRatio: 1.0,
        lfDecayRatio: 1.0,
        lfCrossoverHz: 250,
        hfCrossoverHz: 3500,
      };

      const cal = calibrateFdnAbsorption(spec, {
        calibrationMode: 'broadband',
        maxIterations: 4,
        maxCaptureSec: Math.min(10.0, Math.max(2.5, targetRt60 * 1.35)),
        timeoutMs: 9000,
      });

      const beforeErrPct =
        cal.beforeBroadbandRt60Sec !== null
          ? Number((((cal.beforeBroadbandRt60Sec - targetRt60) / targetRt60) * 100).toFixed(2))
          : null;
      const afterErrPct =
        cal.afterBroadbandRt60Sec !== null
          ? Number((((cal.afterBroadbandRt60Sec - targetRt60) / targetRt60) * 100).toFixed(2))
          : null;

      sweeps.push({
        dimension: dim,
        targetRt60Sec: targetRt60,
        status: cal.status,
        beforeBroadbandRt60Sec: cal.beforeBroadbandRt60Sec,
        afterBroadbandRt60Sec: cal.afterBroadbandRt60Sec,
        beforeRelErrorPct: beforeErrPct,
        afterRelErrorPct: afterErrPct,
        calibratedRt60ParamSec: cal.calibratedSpec.rt60Sec,
        iterationCount: cal.iterationCount,
        elapsedMs: cal.elapsedMs,
      });
    }
  }

  // Compact vs Flexible profile invariance check (must produce bit-exact m_i and g_i!)
  const invSpec: FdnDesignerSpec = {
    id: 'compact_vs_flex',
    label: 'Compact vs Flexible Invariance',
    sampleRate,
    memoryProfile: 'compact',
    dimension: 4,
    matrixFamily: 'hadamard',
    injectionFamily: 'dualColumnOrthogonal',
    extractionFamily: 'orthogonal',
    coupling: 'independent',
    delayStrategy: 'primeOriented',
    minDelayMs: 13.7,
    maxDelayMs: 39.7,
    customDelaysMs: [17.3, 23.9, 31.7, 43.1],
    feedbackGain: 0.85,
    damping: 0.0,
    dryMix: 0,
    wetMix: 1.0,
    freeze: false,
    seed: 3301,
    absorptionMode: 'BROADBAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    rt60Sec: 2.5,
    hfDecayRatio: 1.0,
    lfDecayRatio: 1.0,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3500,
  };
  const { nodes, edges } = generateFdnCandidateVisualGraph(invSpec, { includeLimiter: false });
  const cCompact = compileVisualGraph(nodes, edges, {}, {
    sampleRate,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const cFlex = compileVisualGraph(nodes, edges, {}, {
    sampleRate,
    memoryProfile: 'flexible',
    temporalSemantics: 'causal_topological_v1',
  });
  const sCompact = prepareCausalPlan(cCompact.ir!).plan!.nodes.find((n) => n.nodeType === 'stereoFdn')!.stereoFdn!;
  const sFlex = prepareCausalPlan(cFlex.ir!).plan!.nodes.find((n) => n.nodeType === 'stereoFdn')!.stereoFdn!;

  let maxDelayDiff = 0;
  let maxGainDiff = 0;
  for (let i = 0; i < 4; i++) {
    maxDelayDiff = Math.max(maxDelayDiff, Math.abs(sCompact.lineDelays[i] - sFlex.lineDelays[i]));
    maxGainDiff = Math.max(maxGainDiff, Math.abs(sCompact.absG[i] - sFlex.absG[i]));
  }
  const exactExpectedG = Array.from(sCompact.lineDelays).map((m) => computePerLineBroadbandGain(m, sampleRate, 2.5));
  const designCheck = designFdnAbsorption(Array.from(sCompact.lineDelays), sampleRate, {
    mode: 'BROADBAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 2.5,
    hfDecayRatio: 1.0,
    lfDecayRatio: 1.0,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3500,
  });

  const validAfterErrors = sweeps
    .map((s) => s.afterRelErrorPct as number | null)
    .filter((v): v is number => v !== null)
    .map((v) => Math.abs(v));
  const meanAbsRelErrPct =
    validAfterErrors.length > 0
      ? Number((validAfterErrors.reduce((a, b) => a + b, 0) / validAfterErrors.length).toFixed(2))
      : null;
  const maxAbsRelErrPct =
    validAfterErrors.length > 0 ? Number(Math.max(...validAfterErrors).toFixed(2)) : null;

  const passed =
    maxDelayDiff === 0 &&
    maxGainDiff === 0 &&
    designCheck.allLinesStrictlyPassive &&
    validAfterErrors.length === sweeps.length &&
    (maxAbsRelErrPct ?? 999) < 8.0;

  const report = {
    schemaVersion: 1,
    milestone: 'M3.3',
    reportType: 'broadband_rt60_validation',
    generatedAtIso: new Date().toISOString(),
    provenance: getProvenance(),
    status: passed ? 'PASS' : 'FAIL',
    sampleRate,
    summary: {
      totalCases: sweeps.length,
      meanAbsRelErrorPct: meanAbsRelErrPct,
      maxAbsRelErrorPct: maxAbsRelErrPct,
      compactVsFlexibleEffectiveDelayDiff: maxDelayDiff,
      compactVsFlexibleGainDiff: maxGainDiff,
      compactCapacitySamples: Array.from(sCompact.lineCaps),
      flexibleCapacitySamples: Array.from(sFlex.lineCaps),
      effectiveDelaysSamples: Array.from(sCompact.lineDelays),
      exactPerLineGains: exactExpectedG.map((g) => Number(g.toFixed(8))),
    },
    cases: sweeps,
  };

  fs.mkdirSync(path.resolve('reports'), { recursive: true });
  const outPath = path.resolve('reports/m3_3_broadband_rt60_validation.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(
    `[experiment:rt60] status=${report.status} cases=${sweeps.length} meanAbsErr=${meanAbsRelErrPct}% maxAbsErr=${maxAbsRelErrPct}% -> ${outPath}`,
  );
  if (!passed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

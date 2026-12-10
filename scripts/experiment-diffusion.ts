/**
 * Candles M3.1 — Controlled Diffusion & Equal-Memory Experiments (M3.1.21)
 *
 * Runs:
 *   - E1–E7 Isolated Diffusion Topology Benchmark (Cascade Linear/Geometric/Prime/Decorrelated,
 *     Nested 2L, Nested 3L, Modulated LTV)
 *   - Per-stage Cascade Diffusion Profile (1..8 stages)
 *   - Equal-Memory Comparison Lab across 8, 16, 32, 64, 128 KiB delay budgets (48 kHz)
 *   - Multi-phase LTV Modulated All-Pass Sensitivity Sweep
 *   - Stereo Diffusion Matrix (6 architectures × 5 input polarities)
 *
 * Outputs:
 *   - reports/m3_1_diffusion_experiments.json
 *   - reports/m3_1_equal_memory_experiments.json
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_DESIGNER_SPEC,
  DiffusionDesignerSpec,
  evaluateDiffusionCandidate,
  evaluateStereoQualification,
  measureDiffusionByStage,
  renderStereoDiffuser,
  runEqualMemoryComparison,
  simulateModulatedAllpassRef,
  StereoDiffusionMode,
  evaluateGuardedMixingTime,
  evaluateColorationMetrics,
} from '../src/dsp/diffusion';

const SAMPLE_RATE = 48000;

function main() {
  const reportsDir = path.resolve('reports');
  fs.mkdirSync(reportsDir, { recursive: true });

  // 1. E1–E7 Isolated Diffusion Benchmark
  const eSpecs: DiffusionDesignerSpec[] = [
    {
      ...DEFAULT_DESIGNER_SPEC,
      id: 'E1_cascade_linear_4st',
      label: 'E1: Cascade 4st Linear',
      family: 'cascade',
      stages: 4,
      strategy: 'linear',
      pattern: 'alternating',
      minDelayMs: 3.1,
      maxDelayMs: 17.9,
      baseGain: 0.68,
      stereoSpread: 0,
    },
    {
      ...DEFAULT_DESIGNER_SPEC,
      id: 'E2_cascade_geometric_4st',
      label: 'E2: Cascade 4st Geometric',
      family: 'cascade',
      stages: 4,
      strategy: 'geometric',
      pattern: 'alternating',
      minDelayMs: 3.1,
      maxDelayMs: 17.9,
      baseGain: 0.68,
      stereoSpread: 0,
    },
    {
      ...DEFAULT_DESIGNER_SPEC,
      id: 'E3_cascade_prime_4st',
      label: 'E3: Cascade 4st Prime-Oriented',
      family: 'cascade',
      stages: 4,
      strategy: 'primeOriented',
      pattern: 'alternating',
      minDelayMs: 3.1,
      maxDelayMs: 17.9,
      baseGain: 0.68,
      stereoSpread: 0,
    },
    {
      ...DEFAULT_DESIGNER_SPEC,
      id: 'E4_cascade_decorrelated_6st',
      label: 'E4: Cascade 6st Decorrelated',
      family: 'cascade',
      stages: 6,
      strategy: 'decorrelated',
      pattern: 'alternating',
      minDelayMs: 2.3,
      maxDelayMs: 18.7,
      baseGain: 0.68,
      stereoSpread: 0.35,
    },
    {
      ...DEFAULT_DESIGNER_SPEC,
      id: 'E5_nested_2level',
      label: 'E5: Nested 2-Level Causal',
      family: 'nested',
      levels: 2,
      outerDelayMs: 16.3,
      outerGain: 0.65,
      innerDelayMs: 4.7,
      innerGain: 0.68,
    },
    {
      ...DEFAULT_DESIGNER_SPEC,
      id: 'E6_nested_3level',
      label: 'E6: Nested 3-Level Causal',
      family: 'nested',
      levels: 3,
      outerDelayMs: 19.7,
      outerGain: 0.63,
      midDelayMs: 9.7,
      midGain: 0.59,
      innerDelayMs: 4.1,
      innerGain: 0.66,
    },
    {
      ...DEFAULT_DESIGNER_SPEC,
      id: 'E7_modulated_3st_ltv',
      label: 'E7: Modulated 3-Stage LTV',
      family: 'modulated',
      stages: 3,
      minDelayMs: 5.3,
      maxDelayMs: 17.9,
      baseGain: 0.66,
      modRateHz: 0.55,
      modDepthMs: 0.65,
      pattern: 'alternating',
    },
  ];

  const isolatedBenchmark = eSpecs.map((spec) => {
    const ev = evaluateDiffusionCandidate(spec, { irDurationSec: 0.6 });
    return {
      id: ev.id,
      label: ev.label,
      family: spec.family,
      systemClass: ev.systemClass,
      compiledOk: ev.compiledOk,
      totalDelayMsL: ev.totalDelayMsL,
      totalDelayMsR: ev.totalDelayMsR,
      delayBufferBytes: ev.memory.delayBufferBytes,
      totalWithScratchBytes: ev.memory.totalWithScratchBytes,
      opsPerSample: ev.opsPerSample,
      mixingTimeValid: ev.mixingTime.valid,
      mixingTimeMs: ev.mixingTimeMs,
      mixingTimeInvalidReason: ev.mixingTime.invalidReason,
      earlyNed50ms: ev.mixingTime.earlyNed50ms,
      earlyNed100ms: ev.earlyNed100ms,
      meanLateNed: ev.meanLateNed,
      peakNed: ev.mixingTime.peakNed,
      magnitudeRippleDb: ev.coloration.magnitudeRippleDb,
      spectralFlatnessDb: ev.coloration.spectralFlatnessDb,
      periodicityIndex: ev.coloration.periodicityIndex,
      crestFactorDb: ev.coloration.crestFactorDb,
      lateIacc: ev.stereo.lateIacc,
      monoSumDropDb: ev.stereo.monoSumDropDb,
    };
  });

  // 2. Per-Stage Cascade Diffusion Profile (1..8 stages)
  const stageProfile = measureDiffusionByStage(
    {
      stages: 8,
      sampleRate: SAMPLE_RATE,
      strategy: 'primeOriented',
      minDelayMs: 2.3,
      maxDelayMs: 21.7,
      pattern: 'alternating',
      baseGain: 0.68,
      seed: 1337,
    },
    { durationSec: 0.5 },
  );

  // 3. Modulated LTV Multi-Phase Realization Sweep (4 initial phases)
  const modPhases = [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5];
  const imp = new Float64Array(Math.round(SAMPLE_RATE * 0.5));
  imp[0] = 1.0;
  const modPhaseResults = modPhases.map((phi, idx) => {
    const sim = simulateModulatedAllpassRef(imp, {
      delayMs: 11.7,
      gain: 0.68,
      modRateHz: 0.65,
      modDepthMs: 0.75,
      initialPhaseRad: phi,
      interpolationMode: 'cubic',
      sampleRate: SAMPLE_RATE,
    });
    const f32 = Float32Array.from(sim.output);
    const mt = evaluateGuardedMixingTime(f32, SAMPLE_RATE);
    const col = evaluateColorationMetrics(f32, SAMPLE_RATE, 'LTV');
    return {
      phaseIdx: idx,
      initialPhaseDeg: Number(((phi * 180) / Math.PI).toFixed(1)),
      minObservedDelaySamples: Number(sim.minObservedDelaySamples.toFixed(3)),
      maxObservedDelaySamples: Number(sim.maxObservedDelaySamples.toFixed(3)),
      impulseEnergy: Number(sim.impulseEnergy.toFixed(6)),
      crestFactorDb: col.crestFactorDb,
      periodicityIndex: col.periodicityIndex,
      peakNed: mt.peakNed,
      mixingTimeValid: mt.valid,
      mixingTimeMs: mt.mixingTimeMs,
    };
  });

  // 4. Stereo Diffusion 6 Modes × 5 Inputs Matrix
  const stereoN = Math.round(SAMPLE_RATE * 0.4);
  const inputs: Record<
    'mono' | 'leftOnly' | 'rightOnly' | 'antiPhase' | 'independentStereo',
    [Float32Array, Float32Array]
  > = {
    mono: [new Float32Array(stereoN), new Float32Array(stereoN)],
    leftOnly: [new Float32Array(stereoN), new Float32Array(stereoN)],
    rightOnly: [new Float32Array(stereoN), new Float32Array(stereoN)],
    antiPhase: [new Float32Array(stereoN), new Float32Array(stereoN)],
    independentStereo: [new Float32Array(stereoN), new Float32Array(stereoN)],
  };
  inputs.mono[0][0] = 1;
  inputs.mono[1][0] = 1;
  inputs.leftOnly[0][0] = 1;
  inputs.rightOnly[1][0] = 1;
  inputs.antiPhase[0][0] = 1;
  inputs.antiPhase[1][0] = -1;
  inputs.independentStereo[0][0] = 1;
  inputs.independentStereo[1][19] = 1;

  const stereoModes: StereoDiffusionMode[] = [
    'dualMono',
    'distinctGains',
    'distinctDelays',
    'independentMod',
    'crossDiffusion',
    'orthogonalRotation',
  ];

  const stereoMatrix: any[] = [];
  for (const mode of stereoModes) {
    for (const [inputKind, [inL, inR]] of Object.entries(inputs) as Array<
      ['mono' | 'leftOnly' | 'rightOnly' | 'antiPhase' | 'independentStereo', [Float32Array, Float32Array]]
    >) {
      const rendered = renderStereoDiffuser(inL, inR, {
        mode,
        stages: 4,
        sampleRate: SAMPLE_RATE,
        strategy: 'primeOriented',
        minDelayMs: 3.1,
        maxDelayMs: 17.9,
        pattern: 'alternating',
        baseGain: 0.68,
        rotationDeg: 35,
        seed: 1337,
      });
      const qual = evaluateStereoQualification(inL, inR, rendered.left, rendered.right, SAMPLE_RATE, mode, inputKind);
      stereoMatrix.push(qual);
    }
  }

  const diffReport = {
    schemaVersion: 1,
    milestone: 'M3.1',
    reportType: 'diffusion_controlled_experiments',
    generatedAt: new Date().toISOString(),
    sampleRate: SAMPLE_RATE,
    isolatedBenchmarkE1toE7: isolatedBenchmark,
    cascadeStageProfile1to8: stageProfile.stageProfiles.map((s) => ({
      stageCount: s.stageCount,
      stageDelayMs: s.stageDelayMs,
      stageDelaySamples: s.stageDelaySamples,
      stageGain: s.stageGain,
      cumulativeDelayMs: s.cumulativeDelayMs,
      cumulativeDelayBytesStereoF32: s.cumulativeDelayBytesStereoF32,
      impulseEnergy: s.impulseEnergy,
      crestFactorDb: s.crestFactorDb,
      earlyNed50ms: s.mixingTime.earlyNed50ms,
      earlyNed100ms: s.mixingTime.earlyNed100ms,
      meanLateNed: s.mixingTime.meanLateNed,
      peakNed: s.mixingTime.peakNed,
      mixingTimeValid: s.mixingTime.valid,
      mixingTimeMs: s.mixingTime.mixingTimeMs,
      periodicityIndex: s.coloration.periodicityIndex,
    })),
    modulatedLtvPhaseSweep: modPhaseResults,
    stereoMatrix6x5: stereoMatrix,
  };

  // 5. Equal-Memory Experiments (8, 16, 32, 64, 128 KiB)
  const eqMem = runEqualMemoryComparison([8, 16, 32, 64, 128], SAMPLE_RATE);
  const eqReport = {
    schemaVersion: 1,
    milestone: 'M3.1',
    reportType: 'equal_memory_experiments',
    generatedAt: new Date().toISOString(),
    sampleRate: eqMem.sampleRate,
    budgetsKiB: eqMem.budgetsKiB,
    paretoByBudgetKiB: eqMem.paretoByBudgetKiB,
    entries: eqMem.entries.map((e) => ({
      budgetKiB: e.budgetKiB,
      budgetBytes: e.budgetBytes,
      topologyId: e.topologyId,
      topologyLabel: e.topologyLabel,
      family: e.family,
      systemClass: e.systemClass,
      feasible: e.feasible,
      infeasibleReason: e.infeasibleReason,
      delayBufferBytes: e.delayBufferBytes,
      nonDelayOverheadBytes: e.nonDelayOverheadBytes,
      totalWithScratchBytes: e.totalWithScratchBytes,
      budgetUtilizationPct: e.budgetUtilizationPct,
      mixingTimeValid: e.mixingTimeValid,
      mixingTimeMs: e.mixingTimeMs,
      earlyNed50ms: e.earlyNed50ms,
      earlyNed100ms: e.earlyNed100ms,
      meanLateNed: e.meanLateNed,
      periodicityIndex: e.periodicityIndex,
      crestFactorDb: e.crestFactorDb,
      lateIacc: e.lateIacc,
      opsPerSample: e.opsPerSample,
    })),
  };

  const diffPath = path.join(reportsDir, 'm3_1_diffusion_experiments.json');
  const eqPath = path.join(reportsDir, 'm3_1_equal_memory_experiments.json');
  fs.writeFileSync(diffPath, JSON.stringify(diffReport, null, 2) + '\n', 'utf8');
  fs.writeFileSync(eqPath, JSON.stringify(eqReport, null, 2) + '\n', 'utf8');

  console.log(`Wrote ${diffPath}`);
  console.log(`Wrote ${eqPath}`);
  console.log(`Isolated E1-E7 count: ${isolatedBenchmark.length}, Equal-Memory rows: ${eqReport.entries.length}`);
}

main();

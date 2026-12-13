/**
 * Candles M3.5 — Micro, Velvet, Horizon, Multi-Objective Pareto, Oscillator/LUT,
 * and Embedded Resource Inventory Experiments
 *
 * Generates 6 scientific reports:
 *   1. reports/m3_5_micro_candidates.json
 *   2. reports/m3_5_velvet_candidates.json
 *   3. reports/m3_5_horizon_candidates.json
 *   4. reports/m3_5_pareto_analysis.json
 *   5. reports/m3_5_oscillator_comparison.json
 *   6. reports/m3_5_resource_inventory.json
 */

import {
  getSignatureSeriesCandidateById,
  SIGNATURE_SERIES_PRESETS,
} from '../src/config/signatureSeriesPresets';
import { evaluateSineLutVariants, SINE_LUT_SHARED_BYTES } from '../src/dsp/modulation/oscillators';
import { estimatePreDelayMemoryBytes } from '../src/dsp/architectures/candidateSchema';
import { compileVisualGraph } from '../src/dsp/compiler';
import { createCausalExecutor } from '../src/dsp/executor';
import {
  cloneGraphWithFdnOverrides,
  evaluateVisualReverbGraph,
  FullGraphEvaluation,
  getHonestProvenance,
  writeJsonReport,
} from './m35-eval-helpers';

const SAMPLE_RATE = 48000;
const provenance = getHonestProvenance(SAMPLE_RATE);

console.log('=== Candles M3.5 Families, Pareto, Oscillators & Resource Inventory ===');

// ---------------------------------------------------------------------------
// 1. Signature Micro Candidates + Progressive Resource Reduction Ladder
// ---------------------------------------------------------------------------
const sigSelective = getSignatureSeriesCandidateById('sig-v1-selective')!;
const micro16k = getSignatureSeriesCandidateById('sig-micro-16k')!;
const micro8k = getSignatureSeriesCandidateById('sig-micro-8k-exp')!;

const micro12kNodesEdges = cloneGraphWithFdnOverrides(micro16k.nodes, micro16k.edges, {
  minDelayMs: 5.3,
  maxDelayMs: 15.7,
  rt60Sec: 1.5,
});
const micro16kStatic = cloneGraphWithFdnOverrides(micro16k.nodes, micro16k.edges, {
  modulationEnabled: 0,
  modulationMode: 0,
  modDepthMs: 0,
});
const micro16kSmoothRandom = cloneGraphWithFdnOverrides(micro16k.nodes, micro16k.edges, {
  modulationEnabled: 1,
  modulationMode: 3,
  modInterpolation: 2,
  modLineMask: 12,
  modDepthMs: 0.42,
  modRateHz: 0.48,
  modSmoothCurve: 2,
});

const microLadder = [
  {
    step: 'L0_SIGNATURE_24K_REF',
    targetKiB: 24,
    eval: evaluateVisualReverbGraph('ladder_sig_24k', 'L0: Signature Selective (Ref, RT60=1.8s)', cloneGraphWithFdnOverrides(sigSelective.nodes, sigSelective.edges, { rt60Sec: 1.8 }).nodes, sigSelective.edges, { durationSec: 3.5 }),
  },
  {
    step: 'L1_MICRO_16K_SELECTIVE_CUBIC',
    targetKiB: 16,
    eval: evaluateVisualReverbGraph('sig-micro-16k', micro16k.name, micro16k.nodes, micro16k.edges, { durationSec: 3.5, runPitchBattery: true }),
  },
  {
    step: 'L2_MICRO_16K_STATIC_LTI',
    targetKiB: 16,
    eval: evaluateVisualReverbGraph('micro_16k_static', 'Micro 16K Static LTI', micro16kStatic.nodes, micro16kStatic.edges, { durationSec: 3.5 }),
  },
  {
    step: 'L3_MICRO_16K_SMOOTHRANDOM_NOLUT',
    targetKiB: 16,
    eval: evaluateVisualReverbGraph('micro_16k_drift', 'Micro 16K SmoothRandom (0 B LUT)', micro16kSmoothRandom.nodes, micro16kSmoothRandom.edges, { durationSec: 3.5 }),
  },
  {
    step: 'L4_MICRO_12K_INTERMEDIATE',
    targetKiB: 12,
    eval: evaluateVisualReverbGraph('micro_12k', 'Micro 12K Intermediate', micro12kNodesEdges.nodes, micro12kNodesEdges.edges, { durationSec: 3.2 }),
  },
  {
    step: 'L5_MICRO_8K_EXPERIMENTAL',
    targetKiB: 8,
    eval: evaluateVisualReverbGraph('sig-micro-8k-exp', micro8k.name, micro8k.nodes, micro8k.edges, { durationSec: 2.8, runPitchBattery: true }),
  },
];

writeJsonReport('m3_5_micro_candidates.json', {
  milestone: 'M3.5',
  experiment: 'SIGNATURE_MICRO_RESOURCE_REDUCTION_LADDER',
  provenance,
  primaryEmbeddedCandidateId: 'sig-micro-16k',
  experimental8kId: 'sig-micro-8k-exp',
  listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
  budgetChecks: {
    micro16kUnder16KiB: microLadder[1].eval.resources.delayRamBytes <= 16384,
    micro8kUnder8KiB: microLadder[5].eval.resources.delayRamBytes <= 8192,
  },
  reductionLadder: microLadder,
});
console.log('  -> wrote reports/m3_5_micro_candidates.json');

// ---------------------------------------------------------------------------
// 2. Velvet Candidates (Compact <=32 KiB & Standard <=64 KiB)
// ---------------------------------------------------------------------------
const velvetCompact = getSignatureSeriesCandidateById('velvet-v1-compact')!;
const velvetStandard = getSignatureSeriesCandidateById('velvet-v1-standard')!;
const velvetCompactHadamard = cloneGraphWithFdnOverrides(velvetCompact.nodes, velvetCompact.edges, { matrixFamily: 0 });
const velvetStandardHouseholder = cloneGraphWithFdnOverrides(velvetStandard.nodes, velvetStandard.edges, { matrixFamily: 1 });

const velvetEvaluations = [
  evaluateVisualReverbGraph(velvetCompact.id, velvetCompact.name, velvetCompact.nodes, velvetCompact.edges, { durationSec: 4.0, runPitchBattery: true }),
  evaluateVisualReverbGraph('velvet_compact_hadamard', 'Velvet Compact (Hadamard Contrast)', velvetCompactHadamard.nodes, velvetCompactHadamard.edges, { durationSec: 4.0 }),
  evaluateVisualReverbGraph(velvetStandard.id, velvetStandard.name, velvetStandard.nodes, velvetStandard.edges, { durationSec: 4.0, runPitchBattery: true }),
  evaluateVisualReverbGraph('velvet_standard_householder', 'Velvet Standard (Householder Contrast)', velvetStandardHouseholder.nodes, velvetStandardHouseholder.edges, { durationSec: 4.0 }),
];

writeJsonReport('m3_5_velvet_candidates.json', {
  milestone: 'M3.5',
  experiment: 'VELVET_HIGH_DENSITY_FAMILY',
  provenance,
  primaryFamilyCandidateId: 'velvet-v1-standard',
  compactCandidateId: 'velvet-v1-compact',
  listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
  budgetChecks: {
    velvetCompactUnder32KiB: velvetEvaluations[0].resources.delayRamBytes <= 32768,
    velvetStandardUnder64KiB: velvetEvaluations[2].resources.delayRamBytes <= 65536,
  },
  candidates: velvetEvaluations,
});
console.log('  -> wrote reports/m3_5_velvet_candidates.json');

// ---------------------------------------------------------------------------
// 3. Horizon Candidates (Balanced, Dark, Airy, Decay 2..12s & Freeze Qualification)
// ---------------------------------------------------------------------------
const horizonBalanced = getSignatureSeriesCandidateById('horizon-v1-balanced')!;
const horizonDark = getSignatureSeriesCandidateById('horizon-v1-dark')!;
const horizonAiry = cloneGraphWithFdnOverrides(horizonBalanced.nodes, horizonBalanced.edges, {
  rt60Sec: 6.0,
  lfDecayRatio: 0.88,
  hfDecayRatio: 0.74,
  hfCrossoverHz: 3800,
});

const horizonEvaluations = [
  evaluateVisualReverbGraph(horizonBalanced.id, horizonBalanced.name, horizonBalanced.nodes, horizonBalanced.edges, { durationSec: 8.0, runPitchBattery: true }),
  evaluateVisualReverbGraph(horizonDark.id, horizonDark.name, horizonDark.nodes, horizonDark.edges, { durationSec: 9.5, runPitchBattery: true }),
  evaluateVisualReverbGraph('horizon_airy_6s', 'Horizon Airy Variant (6s, LF 0.88, HF 0.74)', horizonAiry.nodes, horizonAiry.edges, { durationSec: 8.0 }),
];

const horizonDecaySweep = [2.0, 4.0, 6.0, 8.0, 12.0].map((rt) => {
  const g = cloneGraphWithFdnOverrides(horizonBalanced.nodes, horizonBalanced.edges, { rt60Sec: rt });
  const dur = Math.min(14.0, Math.max(4.0, rt * 1.25));
  const ev = evaluateVisualReverbGraph(`horizon_rt_${rt}`, `Horizon Balanced RT60=${rt}s`, g.nodes, g.edges, {
    durationSec: dur,
  });
  const errPct = ev.acoustics.t30Sec !== null ? Number((((ev.acoustics.t30Sec - rt) / rt) * 100).toFixed(2)) : null;
  return { targetRt60Sec: rt, relativeErrorPct: errPct, eval: ev };
});

// Horizon Freeze Entry -> 10s Hold -> Exit qualification (limiter OFF)
const horizonFreezeQualification = (() => {
  const compiled = compileVisualGraph(horizonBalanced.nodes, horizonBalanced.edges, {}, {
    sampleRate: SAMPLE_RATE,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
    presetName: 'Horizon Freeze Qualification',
  });
  const exec = createCausalExecutor();
  exec.prepare(compiled.ir!, { enableParamSmoothing: true, telemetryMode: 'offline' });
  const blockSize = 128;
  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);
  const outL = new Float32Array(blockSize);
  const outR = new Float32Array(blockSize);

  const runBlocks = (count: number, exciteFirstBlock: boolean) => {
    let sumSq = 0;
    let peak = 0;
    for (let b = 0; b < count; b++) {
      inL.fill(0);
      inR.fill(0);
      if (exciteFirstBlock && b === 0) {
        for (let i = 0; i < 64; i++) {
          const s = 0.4 * Math.sin((2 * Math.PI * 330 * i) / SAMPLE_RATE);
          inL[i] = s;
          inR[i] = s;
        }
      }
      exec.processBlock(inL, inR, outL, outR, blockSize);
      for (let i = 0; i < blockSize; i++) {
        const a = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
        if (a > peak) peak = a;
        sumSq += 0.5 * (outL[i] * outL[i] + outR[i] * outR[i]);
      }
    }
    return { rms: Math.sqrt(sumSq / (count * blockSize)), peak };
  };

  // 1s excitation & tail build -> engage freeze -> hold 10s (measure early vs late) -> disengage freeze -> 3s natural decay
  const build = runBlocks(Math.floor(SAMPLE_RATE / blockSize), true);
  exec.updateParameter('fdn', 'freeze', 1);
  const freezeEarly = runBlocks(Math.floor((2 * SAMPLE_RATE) / blockSize), false);
  const freezeMid = runBlocks(Math.floor((4 * SAMPLE_RATE) / blockSize), false);
  const freezeLate = runBlocks(Math.floor((4 * SAMPLE_RATE) / blockSize), false);
  exec.updateParameter('fdn', 'freeze', 0);
  const exitDecay = runBlocks(Math.floor((3 * SAMPLE_RATE) / blockSize), false);
  const diag = exec.getDiagnostics();
  exec.dispose();

  const holdDriftDb =
    freezeMid.rms > 1e-12 && freezeLate.rms > 1e-12
      ? Number((20 * Math.log10(freezeLate.rms / freezeMid.rms)).toFixed(4))
      : null;

  return {
    freezeMode: 'STATIC_SAFE_FREEZE',
    holdDurationSec: 10.0,
    buildRms: Number(build.rms.toExponential(4)),
    freezeEarlyRms: Number(freezeEarly.rms.toExponential(4)),
    freezeMidRms: Number(freezeMid.rms.toExponential(4)),
    freezeLateRms: Number(freezeLate.rms.toExponential(4)),
    exitDecayRms: Number(exitDecay.rms.toExponential(4)),
    lateVsMidHoldDriftDb: holdDriftDb,
    peakDuringHold: Number(Math.max(freezeEarly.peak, freezeMid.peak, freezeLate.peak).toFixed(6)),
    faultCount: diag.nonFiniteCount + diag.overflowCount + diag.faultCount,
    recoveryEventCount: diag.recoveryCount,
    passed:
      diag.nonFiniteCount === 0 &&
      diag.overflowCount === 0 &&
      diag.faultCount === 0 &&
      diag.recoveryCount === 0 &&
      holdDriftDb !== null &&
      Math.abs(holdDriftDb) < 0.5 &&
      exitDecay.rms < freezeLate.rms,
  };
})();

writeJsonReport('m3_5_horizon_candidates.json', {
  milestone: 'M3.5',
  experiment: 'HORIZON_ATMOSPHERIC_FAMILY',
  provenance,
  primaryFamilyCandidateId: 'horizon-v1-balanced',
  listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
  candidates: horizonEvaluations,
  decaySweep: horizonDecaySweep,
  freezeQualification: horizonFreezeQualification,
});
console.log('  -> wrote reports/m3_5_horizon_candidates.json');

// ---------------------------------------------------------------------------
// 4. Multi-Objective Pareto Analysis Across All 12 Signature Series Candidates
//    (NEVER collapsing into a single arbitrary quality score!)
// ---------------------------------------------------------------------------
const all12Evals: Array<{ family: string; budgetKiB: number; eval: FullGraphEvaluation }> = SIGNATURE_SERIES_PRESETS.map((p) => {
  const dur = p.family === 'horizon' ? 8.0 : p.family === 'signature_micro' ? 3.5 : 4.5;
  return {
    family: p.family,
    budgetKiB: p.delayBudgetTargetKiB,
    eval: evaluateVisualReverbGraph(p.id, p.name, p.nodes, p.edges, { durationSec: dur }),
  };
});

// Compute true multi-objective non-dominated Pareto fronts on explicit 2D/3D planes:
// Plane 1: Minimize Delay RAM (bytes) AND Minimize Mixing Time (ms) AND Minimize Periodicity Index
function computeNonDominatedIds(
  items: Array<{ id: string; objectives: number[] }>,
): string[] {
  const nonDominated: string[] = [];
  for (let i = 0; i < items.length; i++) {
    let dominated = false;
    for (let j = 0; j < items.length; j++) {
      if (i === j) continue;
      const allLe = items[j].objectives.every((v, k) => v <= items[i].objectives[k] + 1e-9);
      const anyLt = items[j].objectives.some((v, k) => v < items[i].objectives[k] - 1e-9);
      if (allLe && anyLt) {
        dominated = true;
        break;
      }
    }
    if (!dominated) nonDominated.push(items[i].id);
  }
  return nonDominated;
}

const paretoMemoryVsDensity = computeNonDominatedIds(
  all12Evals.map((x) => ({
    id: x.eval.id,
    objectives: [
      x.eval.resources.delayRamBytes,
      x.eval.acoustics.mixingTimeStandardMs ?? 9999,
      x.eval.acoustics.periodicityIndex ?? 9999,
    ],
  })),
);

const paretoFlopsVsDensity = computeNonDominatedIds(
  all12Evals.map((x) => ({
    id: x.eval.id,
    objectives: [
      x.eval.resources.estimatedTotalFlopsPerSample,
      x.eval.acoustics.mixingTimeStandardMs ?? 9999,
      x.eval.acoustics.periodicityIndex ?? 9999,
    ],
  })),
);

writeJsonReport('m3_5_pareto_analysis.json', {
  milestone: 'M3.5',
  experiment: 'MULTI_OBJECTIVE_PARETO_FRONT',
  provenance,
  methodologyNote:
    'Strict Pareto dominance across independent physical/acoustic axes; NO composite single-number quality score is invented.',
  planes: {
    memoryVsMixingTimeVsPeriodicity: {
      objectivesMinimized: ['delayRamBytes', 'mixingTimeStandardMs', 'periodicityIndex'],
      nonDominatedCandidateIds: paretoMemoryVsDensity,
    },
    flopsVsMixingTimeVsPeriodicity: {
      objectivesMinimized: ['estimatedTotalFlopsPerSample', 'mixingTimeStandardMs', 'periodicityIndex'],
      nonDominatedCandidateIds: paretoFlopsVsDensity,
    },
  },
  candidates: all12Evals.map((x) => ({
    id: x.eval.id,
    name: x.eval.label,
    family: x.family,
    delayBudgetTargetKiB: x.budgetKiB,
    delayRamBytes: x.eval.resources.delayRamBytes,
    delayRamKiB: x.eval.resources.delayRamKiB,
    instanceTypedArrayRamKiB: x.eval.resources.instanceTypedArrayRamKiB,
    sharedSineLutKiB: x.eval.resources.sharedSineLutKiB,
    estimatedTotalFlopsPerSample: x.eval.resources.estimatedTotalFlopsPerSample,
    modulationFlopsPerSample: x.eval.resources.modulationFlopsPerSample,
    t30Sec: x.eval.acoustics.t30Sec,
    mixingTimeStandardMs: x.eval.acoustics.mixingTimeStandardMs,
    mixingTimeGuardedMs: x.eval.acoustics.mixingTimeGuardedMs,
    periodicityIndex: x.eval.acoustics.periodicityIndex,
    lateCorrelation: x.eval.acoustics.lateCorrelation,
    estimatedMaxPitchCents: x.eval.acoustics.estimatedMaxPitchCents,
    pitchRegime: x.eval.acoustics.pitchRegime,
    onMemoryDensityPareto: paretoMemoryVsDensity.includes(x.eval.id),
    onFlopsDensityPareto: paretoFlopsVsDensity.includes(x.eval.id),
  })),
});
console.log('  -> wrote reports/m3_5_pareto_analysis.json');

// ---------------------------------------------------------------------------
// 5. M3.5.0-H — Oscillator, Sine LUT Size & Q32 Integer Phase Study
// ---------------------------------------------------------------------------
const lutStudy = evaluateSineLutVariants({ sizes: [128, 256, 512, 1024, 4096], durationSec: 5.0 });
writeJsonReport('m3_5_oscillator_comparison.json', {
  milestone: 'M3.5',
  experiment: 'M3.5.0-H_LUT_SIZE_PRECISION_AND_Q32_PHASE',
  provenance,
  currentJsSharedSineLutBytes: SINE_LUT_SHARED_BYTES,
  currentJsSharedSineLutKiB: Number((SINE_LUT_SHARED_BYTES / 1024).toFixed(2)),
  recommendationForCppReference: {
    preferredLut: '512-point or 1024-point Float32 const ROM table in Flash (2052 B or 4100 B ROM, 0 B SRAM) with Uint32 Q32 phase accumulator',
    lutFreeAlternative: 'SmoothRandom (Xorshift32 + cubic-Hermite interpolation): 0 B LUT ROM/SRAM, deterministic integer PRNG state',
  },
  variants: lutStudy,
});
console.log('  -> wrote reports/m3_5_oscillator_comparison.json');

// ---------------------------------------------------------------------------
// 6. Comprehensive Resource Inventory + Analytical Embedded Profiles + Multi-FX Suitability
// ---------------------------------------------------------------------------
const preDelay50ms = estimatePreDelayMemoryBytes(50, SAMPLE_RATE);
const preDelay100ms = estimatePreDelayMemoryBytes(100, SAMPLE_RATE);

const targetProfiles = [
  {
    mcu: 'STM32H743',
    sramKiB: 1024,
    flashKiB: 2048,
    fpu: 'Cortex-M7 double+single precision FPU @ 480 MHz',
    analysisType: 'ANALYTICAL_MEMORY_AND_FLOP_BUDGET_ONLY_NOT_SILICON_BENCHMARK',
  },
  {
    mcu: 'RP2350',
    sramKiB: 520,
    flashKiB: 4096,
    fpu: 'Dual Cortex-M33 single-precision FPU @ 150 MHz',
    analysisType: 'ANALYTICAL_MEMORY_AND_FLOP_BUDGET_ONLY_NOT_SILICON_BENCHMARK',
  },
  {
    mcu: 'ESP32-S3',
    sramKiB: 512,
    flashKiB: 8192,
    fpu: 'Dual Xtensa LX7 single-precision FPU + SIMD @ 240 MHz',
    analysisType: 'ANALYTICAL_MEMORY_AND_FLOP_BUDGET_ONLY_NOT_SILICON_BENCHMARK',
  },
  {
    mcu: 'ESP32-P4',
    sramKiB: 768,
    flashKiB: 16384,
    fpu: 'Dual RISC-V RV32IMAFC single-precision FPU @ 400 MHz',
    analysisType: 'ANALYTICAL_MEMORY_AND_FLOP_BUDGET_ONLY_NOT_SILICON_BENCHMARK',
  },
];

const inventoryEntries = all12Evals.map(({ family, budgetKiB, eval: ev }) => {
  // Analytical C++ Float32 SRAM estimate (delay buffers + filter/mod states + coeffs + 128-frame stereo I/O scratch)
  const cppDelayFloat32Bytes = ev.resources.delayRamBytes;
  const cppStateAndCoeffsBytes = Math.max(512, ev.resources.instanceTypedArrayRamBytes - ev.resources.delayRamBytes);
  const cppAudioIo128Bytes = 128 * 2 * 2 * 4; // 2048 B stereo in+out
  const cppScratchBytes = 512;
  const cppFlashRomTableBytes = ev.resources.sharedSineLutBytes > 0 ? 2052 : 0; // 512+1 Float32 ROM table in Flash
  const cppTotalInstanceSramBytes = cppDelayFloat32Bytes + cppStateAndCoeffsBytes + cppAudioIo128Bytes + cppScratchBytes;

  return {
    id: ev.id,
    name: ev.label,
    family,
    delayBudgetTargetKiB: budgetKiB,
    jsRuntimeInventory: {
      delayRamBytes: ev.resources.delayRamBytes,
      fdnDelayRamBytes: ev.resources.fdnDelayRamBytes,
      diffuserDelayRamBytes: ev.resources.diffuserDelayRamBytes,
      instanceTypedArrayRamBytes: ev.resources.instanceTypedArrayRamBytes,
      sharedSineLutRamBytes: ev.resources.sharedSineLutBytes,
      totalJsWithSharedLutBytes: ev.resources.totalWithSharedLutBytes,
    },
    cppAnalyticalEstimate: {
      delayFloat32SramBytes: cppDelayFloat32Bytes,
      stateAndCoeffsSramBytes: cppStateAndCoeffsBytes,
      audioIo128BlockBytes: cppAudioIo128Bytes,
      scratchAndStackBytes: cppScratchBytes,
      totalInstanceSramBytes: cppTotalInstanceSramBytes,
      totalInstanceSramKiB: Number((cppTotalInstanceSramBytes / 1024).toFixed(2)),
      readOnlyFlashLutBytes: cppFlashRomTableBytes,
      estimatedTotalFlopsPerSample: ev.resources.estimatedTotalFlopsPerSample,
      estimatedMflopsAt48kHz: Number(((ev.resources.estimatedTotalFlopsPerSample * 48000) / 1e6).toFixed(2)),
      multiFxChainSuitability:
        cppTotalInstanceSramBytes <= 24 * 1024
          ? 'EXCELLENT_MULTI_FX_BUDGET'
          : cppTotalInstanceSramBytes <= 40 * 1024
            ? 'GOOD_COMPACT_MULTI_FX'
            : 'STANDARD_DEDICATED_OR_LARGE_SRAM',
    },
    mcuFitAnalytical: targetProfiles.map((m) => ({
      mcu: m.mcu,
      sramUsagePct: Number(((cppTotalInstanceSramBytes / (m.sramKiB * 1024)) * 100).toFixed(2)),
      fitsWith64KiBMultiFxHeadroom: cppTotalInstanceSramBytes + 65536 <= m.sramKiB * 1024,
    })),
  };
});

writeJsonReport('m3_5_resource_inventory.json', {
  milestone: 'M3.5',
  experiment: 'SEPARATED_RESOURCE_INVENTORY_AND_EMBEDDED_PROFILES',
  provenance,
  honestyDisclaimer:
    'JS/TypedArray measurements are exact runtime allocations. C++ / MCU SRAM and MFLOPS numbers are analytical engineering estimates — NOT physical MCU silicon benchmarks.',
  separatePreDelayBudgets: {
    preDelay50msStereoFloat32: preDelay50ms,
    preDelay100msStereoFloat32: preDelay100ms,
  },
  targetProfiles,
  candidates: inventoryEntries,
});
console.log('  -> wrote reports/m3_5_resource_inventory.json');

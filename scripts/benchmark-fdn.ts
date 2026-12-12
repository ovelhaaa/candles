/**
 * Candles M3.2 — Headless True Stereo FDN Performance & Memory Benchmarks
 *
 * Benchmarks:
 *   - stereoFdn N in {2, 4, 8} across fast-path and dense matrix families:
 *       hadamard (FWHT O(N log N)), householder (O(N)), givens, sparseOrthogonal (butterfly), custom (dense O(N^2))
 *   - FDN-4 + Input Diffuser vs Stereo-Duplicated FDN-4 Reference
 *   - All 7 Stereo FDN Lab presets (48 kHz / 128 samples) + multi-rate (44.1 / 48 / 96 kHz)
 *
 * Standardized Terminology (M3.2.0-I):
 *   - processingLoad = processingTime / availableAudioTime (< 1.0 = faster than real-time)
 *   - realTimeSpeedFactor = availableAudioTime / processingTime (> 1.0 = faster than real-time)
 *
 * Scientific Disclaimer:
 *   Host Node.js V8 timings MUST NEVER be extrapolated to embedded MCU CPU load.
 *   The MCU section provides strictly THEORETICAL static RAM footprint & analytical MAC/sample
 *   bounds derived solely from N, buffer capacities, and matrix operation counts.
 *
 * Output:
 *   - reports/m3_2_benchmarks.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { STEREO_FDN_LAB_PRESETS } from '../src/config/stereoFdnPresets';
import { NODE_TYPES } from '../src/config/nodeTypes';
import { compileVisualGraph } from '../src/dsp/compiler';
import { prepareCausalPlan } from '../src/dsp/executor/preparation/preparePlan';
import { CandlesCausalExecutor } from '../src/dsp/executor/runtime/causalExecutor';
import {
  generateFdnCandidateVisualGraph,
  FdnDimension,
  FeedbackMatrixFamily,
} from '../src/dsp/fdn';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx];
}

function theoreticalMatrixOpsPerSample(n: FdnDimension, family: FeedbackMatrixFamily): number {
  // Counting floating-point multiply-add operations per sample for y = A * r
  switch (family) {
    case 'hadamard':
      // FWHT: N * log2(N) adds + N scale muls
      return n * Math.log2(n) + n;
    case 'householder':
      // Dot product (N) + scale/sub (2N)
      return 3 * n;
    case 'sparseOrthogonal':
      // Butterfly: (N/2) pairs * 4 muls + 2 adds per stage, 2 stages
      return Math.round(n * 4);
    case 'givens':
      // N/2 rotations * ~4 ops per stage
      return n * 4;
    case 'custom':
    case 'randomOrthogonal':
    default:
      // Dense N*N multiply-accumulate = 2*N^2 FLOPs (N^2 MACs)
      return n * n * 2;
  }
}

function benchmarkGraph(
  id: string,
  label: string,
  nodes: any[],
  edges: any[],
  sampleRate: number,
  blockSize: number,
  extraMeta: Record<string, unknown> = {},
  warmupBlocks = 25,
  measuredBlocks = 160,
) {
  const c = compileVisualGraph(nodes, edges, {}, {
    sampleRate,
    memoryProfile: 'flexible',
    temporalSemantics: 'causal_topological_v1',
    presetName: label,
  });
  if (!c.ok || !c.ir) {
    throw new Error(`Benchmark compile failed for ${label}: ${JSON.stringify(c.diagnostics)}`);
  }

  const prepPlan = prepareCausalPlan(c.ir, { interpolationMode: 'cubic' });
  if (!prepPlan.ok || !prepPlan.plan) {
    throw new Error(`Benchmark preparePlan failed for ${label}`);
  }

  const exec = new CandlesCausalExecutor();
  const prep = exec.prepare(c.ir, { interpolationMode: 'cubic' });
  if (!prep.ok) {
    throw new Error(`Benchmark exec.prepare failed for ${label}`);
  }

  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);
  const outL = new Float32Array(blockSize);
  const outR = new Float32Array(blockSize);
  inL[0] = 1.0;
  inR[0] = 0.7;

  for (let b = 0; b < warmupBlocks; b++) {
    exec.processBlock(inL, inR, outL, outR, blockSize);
    if (b === 0) {
      inL[0] = 0;
      inR[0] = 0;
    }
  }

  const timesMs: number[] = [];
  for (let b = 0; b < measuredBlocks; b++) {
    const t0 = performance.now();
    exec.processBlock(inL, inR, outL, outR, blockSize);
    const t1 = performance.now();
    timesMs.push(t1 - t0);
  }
  timesMs.sort((a, b) => a - b);

  const diag = exec.getDiagnostics();
  const medianMs = percentile(timesMs, 0.5);
  const p95Ms = percentile(timesMs, 0.95);
  const p99Ms = percentile(timesMs, 0.99);
  const blockBudgetMs = (blockSize / sampleRate) * 1000;
  const processingLoadMedian = medianMs / blockBudgetMs;
  const processingLoadP95 = p95Ms / blockBudgetMs;
  const realTimeSpeedFactorMedian = blockBudgetMs / Math.max(1e-6, medianMs);
  const realTimeSpeedFactorP95 = blockBudgetMs / Math.max(1e-6, p95Ms);
  const nsPerSampleMedian = (medianMs * 1e6) / blockSize;

  const sfdnMem = diag.nodeTelemetry.find((t) => t.nodeType === 'stereoFdn')?.stereoFdnMemory ?? null;

  return {
    id,
    label,
    sampleRate,
    blockSize,
    blockBudgetMs: Number(blockBudgetMs.toFixed(4)),
    medianBlockMs: Number(medianMs.toFixed(5)),
    p95BlockMs: Number(p95Ms.toFixed(5)),
    p99BlockMs: Number(p99Ms.toFixed(5)),
    nsPerSampleMedian: Number(nsPerSampleMedian.toFixed(1)),
    processingLoadMedian: Number(processingLoadMedian.toFixed(5)),
    processingLoadP95: Number(processingLoadP95.toFixed(5)),
    realTimeSpeedFactorMedian: Number(realTimeSpeedFactorMedian.toFixed(2)),
    realTimeSpeedFactorP95: Number(realTimeSpeedFactorP95.toFixed(2)),
    instructionCount: prepPlan.plan.instructions.length,
    delayBufferBytes: prepPlan.plan.delayBufferBytes,
    scalarStateBytes: prepPlan.plan.scalarStateBytes,
    totalTypedArrayBytes: prepPlan.plan.totalTypedArrayBytes,
    monoDelayBytes: sfdnMem?.monoDelayBytes ?? null,
    stereoEquivalentDelayBytes: sfdnMem?.stereoEquivalentDelayBytes ?? null,
    ramSavingsBytes: sfdnMem?.savingsBytes ?? null,
    faultCount: diag.faultCount,
    ...extraMeta,
  };
}

/**
 * Builds an explicit Stereo-Duplicated FDN-4 reference using 4 separate stereo `delay`
 * nodes + a `matrix4x4` node (allocating 8 channels of delay RAM instead of 4 mono lines).
 */
function buildStereoDuplicatedFdn4Reference() {
  const mkNode = (id: string, type: keyof typeof NODE_TYPES, x: number, y: number, params: Record<string, number> = {}) => {
    const def = JSON.parse(JSON.stringify(NODE_TYPES[type]));
    for (const [k, v] of Object.entries(params)) {
      if (def.params?.[k]) def.params[k].value = v;
    }
    return { id, type, position: { x, y }, data: def };
  };
  const nodes = [
    mkNode('in', 'audioIn', 0, 0),
    mkNode('d1', 'delay', 200, 0, { delayMs: 11.3, feedback: 0 }),
    mkNode('d2', 'delay', 200, 100, { delayMs: 17.9, feedback: 0 }),
    mkNode('d3', 'delay', 200, 200, { delayMs: 23.7, feedback: 0 }),
    mkNode('d4', 'delay', 200, 300, { delayMs: 31.1, feedback: 0 }),
    mkNode('m', 'fdn4', 450, 150, { decay: 0.84 }),
    mkNode('out', 'audioOut', 700, 150, { gain: 1, limiter: 0 }),
  ];
  const edges = [
    { id: 'e1', source: 'in', target: 'd1', sourceHandle: 'out-1', targetHandle: 'in-1' },
    { id: 'e2', source: 'in', target: 'd2', sourceHandle: 'out-1', targetHandle: 'in-1' },
    { id: 'e3', source: 'in', target: 'd3', sourceHandle: 'out-1', targetHandle: 'in-1' },
    { id: 'e4', source: 'in', target: 'd4', sourceHandle: 'out-1', targetHandle: 'in-1' },
    { id: 'e5', source: 'd1', target: 'm', sourceHandle: 'out-1', targetHandle: 'in-1' },
    { id: 'e6', source: 'd2', target: 'm', sourceHandle: 'out-1', targetHandle: 'in-2' },
    { id: 'e7', source: 'd3', target: 'm', sourceHandle: 'out-1', targetHandle: 'in-3' },
    { id: 'e8', source: 'd4', target: 'm', sourceHandle: 'out-1', targetHandle: 'in-4' },
    { id: 'e9', source: 'm', target: 'd1', sourceHandle: 'out-1', targetHandle: 'in-1' },
    { id: 'e10', source: 'm', target: 'd2', sourceHandle: 'out-2', targetHandle: 'in-1' },
    { id: 'e11', source: 'm', target: 'd3', sourceHandle: 'out-3', targetHandle: 'in-1' },
    { id: 'e12', source: 'm', target: 'd4', sourceHandle: 'out-4', targetHandle: 'in-1' },
    { id: 'e13', source: 'm', target: 'out', sourceHandle: 'out-1', targetHandle: 'in-1' },
  ];
  return { nodes, edges };
}

function buildTheoreticalMcuEstimates() {
  const targets = [
    {
      target: 'STM32H743',
      architecture: 'ARM Cortex-M7 (FPU, 480 MHz)',
      sramKiB: 512,
      theoreticalPeakMflops: 480,
    },
    {
      target: 'ESP32-S3',
      architecture: 'Xtensa LX7 dual-core (240 MHz)',
      sramKiB: 512,
      theoreticalPeakMflops: 240,
    },
    {
      target: 'ESP32-P4',
      architecture: 'RISC-V RV32IMAFC dual-core (400 MHz)',
      sramKiB: 768,
      theoreticalPeakMflops: 400,
    },
    {
      target: 'RP2350',
      architecture: 'ARM Cortex-M33 dual-core (150 MHz, single-precision FPU)',
      sramKiB: 520,
      theoreticalPeakMflops: 150,
    },
  ];

  const configs: Array<{
    id: string;
    dimension: FdnDimension;
    matrixFamily: FeedbackMatrixFamily;
    monoDelayBytesAt48k: number;
    stereoDupBytesAt48k: number;
    theoreticalFlopsPerSample: number;
  }> = [
    {
      id: 'fdn4_hadamard_compact_32k',
      dimension: 4,
      matrixFamily: 'hadamard',
      monoDelayBytesAt48k: 16384,
      stereoDupBytesAt48k: 32768,
      // Read/Write + 1-pole damping + B (2N) + C (2N) + FWHT (N log2 N + N)
      theoreticalFlopsPerSample: 4 * 6 + 4 * 4 + theoreticalMatrixOpsPerSample(4, 'hadamard'),
    },
    {
      id: 'fdn8_hadamard_compact_64k',
      dimension: 8,
      matrixFamily: 'hadamard',
      monoDelayBytesAt48k: 49152,
      stereoDupBytesAt48k: 98304,
      theoreticalFlopsPerSample: 8 * 6 + 8 * 4 + theoreticalMatrixOpsPerSample(8, 'hadamard'),
    },
    {
      id: 'fdn8_dense_orthogonal_64k',
      dimension: 8,
      matrixFamily: 'randomOrthogonal',
      monoDelayBytesAt48k: 49152,
      stereoDupBytesAt48k: 98304,
      theoreticalFlopsPerSample: 8 * 6 + 8 * 4 + theoreticalMatrixOpsPerSample(8, 'randomOrthogonal'),
    },
  ];

  const sampleRate = 48000;
  return {
    strictlyTheoretical: true,
    disclaimer:
      'STRICTLY THEORETICAL ANALYTICAL BOUNDS ONLY. Computed solely from static Float32 delay buffer sizing (4 * sum(c_i) bytes) and algebraic FLOP counts at 48 kHz. Host Node.js V8 benchmark numbers are NEVER extrapolated to embedded MCU CPU load, cache behavior, or DMA overhead.',
    sampleRate,
    entries: configs.flatMap((cfg) => {
      const mflopsRequired = (cfg.theoreticalFlopsPerSample * sampleRate) / 1e6;
      const monoKiB = cfg.monoDelayBytesAt48k / 1024;
      const dupKiB = cfg.stereoDupBytesAt48k / 1024;
      return targets.map((mcu) => ({
        configId: cfg.id,
        dimension: cfg.dimension,
        matrixFamily: cfg.matrixFamily,
        target: mcu.target,
        architecture: mcu.architecture,
        monoDelayKiB: Number(monoKiB.toFixed(2)),
        stereoDuplicatedDelayKiB: Number(dupKiB.toFixed(2)),
        sramUtilizationMonoPct: Number(((monoKiB / mcu.sramKiB) * 100).toFixed(2)),
        sramUtilizationStereoDupPct: Number(((dupKiB / mcu.sramKiB) * 100).toFixed(2)),
        theoreticalFlopsPerSample: cfg.theoreticalFlopsPerSample,
        theoreticalMflopsAt48k: Number(mflopsRequired.toFixed(3)),
        theoreticalComputeBoundPct: Number(((mflopsRequired / mcu.theoreticalPeakMflops) * 100).toFixed(3)),
      }));
    }),
  };
}

function main() {
  const reportsDir = path.resolve('reports');
  fs.mkdirSync(reportsDir, { recursive: true });

  const sampleRate = 48000;
  const blockSize = 128;

  // 1. Matrix family x Dimension fast-path vs dense comparison
  const families: FeedbackMatrixFamily[] = ['hadamard', 'householder', 'givens', 'sparseOrthogonal', 'randomOrthogonal'];
  const dimensions: FdnDimension[] = [2, 4, 8];
  const matrixBenchmarks: any[] = [];

  for (const dim of dimensions) {
    for (const family of families) {
      const g = generateFdnCandidateVisualGraph({
        id: `bench_fdn${dim}_${family}`,
        label: `FDN-${dim} ${family}`,
        sampleRate,
        memoryProfile: 'flexible',
        dimension: dim,
        matrixFamily: family,
        injectionFamily: 'dualColumnOrthogonal',
        extractionFamily: 'orthogonal',
        coupling: 'independent',
        delayStrategy: 'primeOriented',
        minDelayMs: 11.3,
        maxDelayMs: 37.9,
        feedbackGain: 0.84,
        damping: 0.15,
        seed: 1337,
      });
      matrixBenchmarks.push(
        benchmarkGraph(
          `fdn${dim}_${family}`,
          `FDN-${dim} ${family}`,
          g.nodes,
          g.edges,
          sampleRate,
          blockSize,
          {
            dimension: dim,
            matrixFamily: family,
            theoreticalMatrixOpsPerSample: theoreticalMatrixOpsPerSample(dim, family),
          },
        ),
      );
    }
  }

  // 2. Mono True Stereo FDN-4 vs Stereo-Duplicated FDN-4 Reference
  const monoFdn4 = generateFdnCandidateVisualGraph({
    id: 'bench_mono_fdn4',
    label: 'True Stereo Mono FDN-4',
    sampleRate,
    memoryProfile: 'flexible',
    dimension: 4,
    matrixFamily: 'hadamard',
    injectionFamily: 'dualColumnOrthogonal',
    extractionFamily: 'orthogonal',
    coupling: 'independent',
    delayStrategy: 'primeOriented',
    minDelayMs: 11.3,
    maxDelayMs: 31.1,
    feedbackGain: 0.84,
    damping: 0.0,
    seed: 1337,
  });
  const monoWithDiffuser = generateFdnCandidateVisualGraph({
    id: 'bench_mono_fdn4_diff',
    label: 'True Stereo Mono FDN-4 + Input Diffuser',
    sampleRate,
    memoryProfile: 'flexible',
    dimension: 4,
    matrixFamily: 'hadamard',
    injectionFamily: 'dualColumnOrthogonal',
    extractionFamily: 'orthogonal',
    coupling: 'independent',
    delayStrategy: 'primeOriented',
    minDelayMs: 11.3,
    maxDelayMs: 31.1,
    feedbackGain: 0.84,
    damping: 0.16,
    inputDiffuser: {
      enabled: true,
      stages: 3,
      minDelayMs: 2.3,
      maxDelayMs: 9.7,
      gain: 0.62,
      stereoSpread: 0.35,
    },
    seed: 1337,
  });
  const stereoDupRef = buildStereoDuplicatedFdn4Reference();

  const monoFdn4Bench = benchmarkGraph('mono_fdn4', 'True Stereo Mono FDN-4', monoFdn4.nodes, monoFdn4.edges, sampleRate, blockSize);
  const monoDiffBench = benchmarkGraph(
    'mono_fdn4_input_diff',
    'True Stereo Mono FDN-4 + 3-Stage Input Diffuser',
    monoWithDiffuser.nodes,
    monoWithDiffuser.edges,
    sampleRate,
    blockSize,
  );
  const stereoDupBench = benchmarkGraph(
    'stereo_duplicated_fdn4_ref',
    'Stereo-Duplicated 4x Delay + Matrix4x4 Reference',
    stereoDupRef.nodes,
    stereoDupRef.edges,
    sampleRate,
    blockSize,
  );

  // 3. All 7 Stereo FDN Lab Presets (48 kHz / 128 samples, plus 44.1 / 96 kHz for Compact & Dense Eight)
  const presetBenchmarks: any[] = [];
  for (const preset of STEREO_FDN_LAB_PRESETS) {
    const rates =
      preset.id === 'm32-compact-stereo-tank' || preset.id === 'm32-dense-eight'
        ? [44100, 48000, 96000]
        : [48000];
    for (const sr of rates) {
      presetBenchmarks.push(
        benchmarkGraph(preset.id, preset.name, preset.nodes, preset.edges, sr, 128, {
          dimension: preset.dimension,
          matrixFamily: preset.matrixFamily,
        }),
      );
    }
  }

  const allRuns = [...matrixBenchmarks, monoFdn4Bench, monoDiffBench, stereoDupBench, ...presetBenchmarks];
  const allRealTimeOk = allRuns.every((r) => r.processingLoadP95 < 1.0 && r.faultCount === 0);

  const report = {
    schemaVersion: 1,
    milestone: 'M3.2',
    reportType: 'fdn_benchmarks',
    generatedAt: new Date().toISOString(),
    status: allRealTimeOk ? 'PASS' : 'FAIL',
    environment: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      disclaimer:
        'Measured in headless Node.js V8 on the host CPU. Host JS timings MUST NEVER be extrapolated to embedded MCU, C++, or WASM hardware.',
    },
    terminology: {
      processingLoad: 'processingTime / availableAudioTime (< 1.0 means faster than real-time)',
      realTimeSpeedFactor: 'availableAudioTime / processingTime (> 1.0 means faster than real-time)',
    },
    matrixBenchmarks,
    monoVsStereoDuplicated: {
      trueStereoMonoFdn4: monoFdn4Bench,
      trueStereoMonoFdn4WithInputDiffuser: monoDiffBench,
      stereoDuplicatedFdn4Reference: stereoDupBench,
      delayRamReductionPct: Number(
        (
          ((stereoDupBench.delayBufferBytes - monoFdn4Bench.delayBufferBytes) /
            Math.max(1, stereoDupBench.delayBufferBytes)) *
          100
        ).toFixed(2),
      ),
      speedupRatioMedian: Number(
        (stereoDupBench.medianBlockMs / Math.max(1e-6, monoFdn4Bench.medianBlockMs)).toFixed(3),
      ),
    },
    presetBenchmarks,
    theoreticalMcuEstimates: buildTheoreticalMcuEstimates(),
  };

  const outPath = path.join(reportsDir, 'm3_2_benchmarks.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${outPath} (${allRuns.length} benchmark runs, status=${report.status})`);
  console.log(
    `Mono FDN-4 delay RAM: ${monoFdn4Bench.delayBufferBytes} B vs Stereo-Duplicated Ref: ${stereoDupBench.delayBufferBytes} B (${report.monoVsStereoDuplicated.delayRamReductionPct}% smaller)`,
  );
}

main();

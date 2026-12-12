/**
 * Candles M3.1 — Headless Diffusion Performance & Memory Benchmarks (M3.1.35)
 *
 * Benchmarks:
 *   - All 7 Diffusion Lab presets + specialized vs expanded primitive macro comparison
 *   - Sample rates: 44.1 kHz, 48 kHz, 96 kHz
 *   - Block sizes: 64 and 128 samples
 *   - Metrics: median, P95, P99 block time (ms), Real-Time Factor (RTF), exact memory breakdown
 *
 * Explicit Scientific Disclaimer:
 *   Timings are measured in Node.js V8 on the host CPU and MUST NOT be extrapolated to
 *   embedded MCU / C++ / WASM targets.
 *
 * Output:
 *   - reports/m3_1_benchmarks.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DIFFUSION_LAB_PRESETS } from '../src/config/diffusionPresets';
import { compileVisualGraph } from '../src/dsp/compiler';
import { CandlesCausalExecutor } from '../src/dsp/executor/runtime/causalExecutor';
import { prepareCausalPlan } from '../src/dsp/executor/preparation/preparePlan';
import { buildExpandedDiffuserBankGraph, buildExpandedNested2Graph } from '../src/dsp/diffusion';
import { NODE_TYPES } from '../src/config/nodeTypes';

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx];
}

function benchmarkGraph(
  id: string,
  label: string,
  nodes: any[],
  edges: any[],
  sampleRate: number,
  blockSize: number,
  warmupBlocks = 25,
  measuredBlocks = 150,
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
  inR[0] = 1.0;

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

  const medianMs = percentile(timesMs, 0.5);
  const p95Ms = percentile(timesMs, 0.95);
  const p99Ms = percentile(timesMs, 0.99);
  const blockBudgetMs = (blockSize / sampleRate) * 1000;
  // Standardized M3.2.0-I benchmark terminology:
  //   processingLoad = processingTime / availableAudioTime (< 1.0 means faster than real-time)
  //   realTimeSpeedFactor = availableAudioTime / processingTime (> 1.0 means faster than real-time)
  const processingLoadMedian = medianMs / blockBudgetMs;
  const processingLoadP95 = p95Ms / blockBudgetMs;
  const realTimeSpeedFactorMedian = blockBudgetMs / Math.max(1e-6, medianMs);
  const realTimeSpeedFactorP95 = blockBudgetMs / Math.max(1e-6, p95Ms);

  return {
    id,
    label,
    sampleRate,
    blockSize,
    blockBudgetMs: Number(blockBudgetMs.toFixed(4)),
    medianBlockMs: Number(medianMs.toFixed(5)),
    p95BlockMs: Number(p95Ms.toFixed(5)),
    p99BlockMs: Number(p99Ms.toFixed(5)),
    processingLoadMedian: Number(processingLoadMedian.toFixed(5)),
    processingLoadP95: Number(processingLoadP95.toFixed(5)),
    realTimeSpeedFactorMedian: Number(realTimeSpeedFactorMedian.toFixed(2)),
    realTimeSpeedFactorP95: Number(realTimeSpeedFactorP95.toFixed(2)),
    // Retained for backward compatibility with M3.1 consumers (identical to processingLoad)
    rtfMedian: Number(processingLoadMedian.toFixed(5)),
    rtfP95: Number(processingLoadP95.toFixed(5)),
    instructionCount: prepPlan.plan.instructions.length,
    delayBufferBytes: prepPlan.plan.delayBufferBytes,
    scalarStateBytes: prepPlan.plan.scalarStateBytes,
    totalTypedArrayBytes: prepPlan.plan.totalTypedArrayBytes,
  };
}

function main() {
  const reportsDir = path.resolve('reports');
  fs.mkdirSync(reportsDir, { recursive: true });

  // 1. All 7 Diffusion Lab Presets across 44.1 / 48 / 96 kHz & 64 / 128 block sizes
  const presetBenchmarks: any[] = [];
  for (const preset of DIFFUSION_LAB_PRESETS) {
    for (const sr of [44100, 48000, 96000]) {
      for (const blockSize of [64, 128]) {
        presetBenchmarks.push(
          benchmarkGraph(preset.id, preset.name, preset.nodes, preset.edges, sr, blockSize),
        );
      }
    }
  }

  // 2. Specialized Node vs Expanded Primitive Macro Comparison (48 kHz, 128 samples)
  const bankDef = JSON.parse(JSON.stringify(NODE_TYPES.diffuserBank));
  bankDef.params.stages.value = 6;
  bankDef.params.strategy.value = 2;
  bankDef.params.minDelayMs.value = 2.5;
  bankDef.params.maxDelayMs.value = 18.5;
  bankDef.params.gain.value = 0.68;
  bankDef.params.pattern.value = 2;
  bankDef.params.stereoSpread.value = 0;

  const specBankNodes = [
    { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: JSON.parse(JSON.stringify(NODE_TYPES.audioIn)) },
    { id: 'db', type: 'diffuserBank', position: { x: 200, y: 0 }, data: bankDef },
    { id: 'out', type: 'audioOut', position: { x: 400, y: 0 }, data: { ...JSON.parse(JSON.stringify(NODE_TYPES.audioOut)), params: { gain: { value: 1 }, limiter: { value: 0 } } } },
  ];
  const specBankEdges = [
    { id: 'e1', source: 'in', target: 'db', sourceHandle: 'out', targetHandle: 'in' },
    { id: 'e2', source: 'db', target: 'out', sourceHandle: 'out', targetHandle: 'in' },
  ];
  const expBank = buildExpandedDiffuserBankGraph({
    stages: 6,
    sampleRate: 48000,
    strategy: 'primeOriented',
    minDelayMs: 2.5,
    maxDelayMs: 18.5,
    pattern: 'alternating',
    baseGain: 0.68,
    seed: 1337,
  });

  const nestDef = JSON.parse(JSON.stringify(NODE_TYPES.nestedAllpass));
  nestDef.params.levels.value = 2;
  nestDef.params.outerDelayMs.value = 14.3;
  nestDef.params.outerGain.value = 0.65;
  nestDef.params.innerDelayMs.value = 4.1;
  nestDef.params.innerGain.value = 0.68;
  const specNestNodes = [
    { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: JSON.parse(JSON.stringify(NODE_TYPES.audioIn)) },
    { id: 'na', type: 'nestedAllpass', position: { x: 200, y: 0 }, data: nestDef },
    { id: 'out', type: 'audioOut', position: { x: 400, y: 0 }, data: { ...JSON.parse(JSON.stringify(NODE_TYPES.audioOut)), params: { gain: { value: 1 }, limiter: { value: 0 } } } },
  ];
  const specNestEdges = [
    { id: 'e1', source: 'in', target: 'na', sourceHandle: 'out', targetHandle: 'in' },
    { id: 'e2', source: 'na', target: 'out', sourceHandle: 'out', targetHandle: 'in' },
  ];
  const expNest = buildExpandedNested2Graph({
    sampleRate: 48000,
    outerDelayMs: 14.3,
    outerGain: 0.65,
    innerDelayMs: 4.1,
    innerGain: 0.68,
  });

  const bankSpecRes = benchmarkGraph('spec_bank_6', 'Specialized diffuserBank (6st)', specBankNodes, specBankEdges, 48000, 128);
  const bankExpRes = benchmarkGraph('exp_bank_6', 'Expanded 6x allpass Macro', expBank.nodes, expBank.edges, 48000, 128);
  const nestSpecRes = benchmarkGraph('spec_nest_2', 'Specialized nestedAllpass (2L)', specNestNodes, specNestEdges, 48000, 128);
  const nestExpRes = benchmarkGraph('exp_nest_2', 'Expanded 2L Nested Primitive Graph', expNest.nodes, expNest.edges, 48000, 128);

  const report = {
    schemaVersion: 1,
    milestone: 'M3.1',
    reportType: 'diffusion_benchmarks',
    generatedAt: new Date().toISOString(),
    environment: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      disclaimer:
        'Measured in headless Node.js V8 on the host CPU. Do NOT extrapolate these JS timings to embedded MCU, C++, or WASM hardware.',
    },
    specializedVsExpanded: {
      diffuserBank6Stage: {
        specialized: bankSpecRes,
        expanded: bankExpRes,
        speedupRatioMedian: Number((bankExpRes.medianBlockMs / Math.max(1e-6, bankSpecRes.medianBlockMs)).toFixed(3)),
        delayMemoryReductionPct: Number(
          (((bankExpRes.delayBufferBytes - bankSpecRes.delayBufferBytes) / Math.max(1, bankExpRes.delayBufferBytes)) * 100).toFixed(2),
        ),
      },
      nestedAllpass2Level: {
        specialized: nestSpecRes,
        expanded: nestExpRes,
        speedupRatioMedian: Number((nestExpRes.medianBlockMs / Math.max(1e-6, nestSpecRes.medianBlockMs)).toFixed(3)),
        delayMemoryReductionPct: Number(
          (((nestExpRes.delayBufferBytes - nestSpecRes.delayBufferBytes) / Math.max(1, nestExpRes.delayBufferBytes)) * 100).toFixed(2),
        ),
      },
    },
    presetBenchmarks,
  };

  const outPath = path.join(reportsDir, 'm3_1_benchmarks.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${outPath} (${presetBenchmarks.length} preset runs + specialized vs expanded)`);
  console.log(
    `diffuserBank 6st speedup: ${report.specializedVsExpanded.diffuserBank6Stage.speedupRatioMedian}x, delay RAM savings: ${report.specializedVsExpanded.diffuserBank6Stage.delayMemoryReductionPct}%`,
  );
  console.log(
    `nestedAllpass 2L speedup: ${report.specializedVsExpanded.nestedAllpass2Level.speedupRatioMedian}x, delay RAM savings: ${report.specializedVsExpanded.nestedAllpass2Level.delayMemoryReductionPct}%`,
  );
}

main();

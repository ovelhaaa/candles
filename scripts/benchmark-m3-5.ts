/**
 * Candles M3.5 — Multi-Rate & Multi-Block Performance Benchmarks
 *
 * Generates: reports/m3_5_benchmarks.json
 *
 * Honesty contract:
 *   Measures actual Node.js / V8 CausalExecutor wall-clock timing across
 *   44.1 / 48 / 96 kHz and block sizes 32 / 64 / 128 / 256, plus parameter
 *   automation overhead. NEVER extrapolates JS timings to MCU CPU cycles.
 */

import { performance } from 'node:perf_hooks';
import { compileVisualGraph } from '../src/dsp/compiler';
import { createCausalExecutor } from '../src/dsp/executor';
import { getSignatureSeriesCandidateById } from '../src/config/signatureSeriesPresets';
import { getHonestProvenance, writeJsonReport } from './m35-eval-helpers';

const provenance = getHonestProvenance(48000);

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))));
  return sorted[idx];
}

function benchmarkCandidate(
  candidateId: string,
  sampleRate: number,
  blockSize: number,
  blocks = 240,
  withAutomation = false,
) {
  const cand = getSignatureSeriesCandidateById(candidateId)!;
  const compiled = compileVisualGraph(cand.nodes, cand.edges, {}, {
    sampleRate,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
    presetName: cand.name,
  });
  if (!compiled.ok || !compiled.ir) {
    throw new Error(`Benchmark compile failed for ${candidateId}`);
  }
  const exec = createCausalExecutor();
  exec.prepare(compiled.ir, { enableParamSmoothing: withAutomation, telemetryMode: 'offline' });

  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);
  const outL = new Float32Array(blockSize);
  const outR = new Float32Array(blockSize);
  inL[0] = 0.5;
  inR[0] = 0.5;

  // Warmup
  for (let w = 0; w < 30; w++) {
    exec.processBlock(inL, inR, outL, outR, blockSize);
    inL[0] = 0;
    inR[0] = 0;
  }

  const blockTimesMs: number[] = [];
  for (let b = 0; b < blocks; b++) {
    if (withAutomation && b % 4 === 0) {
      const rt = 1.6 + 1.2 * Math.sin(b * 0.15);
      exec.updateParameter('fdn', 'rt60Sec', rt);
      exec.updateParameter('fdn', 'hfDecayRatio', 0.42 + 0.12 * Math.cos(b * 0.11));
    }
    const t0 = performance.now();
    exec.processBlock(inL, inR, outL, outR, blockSize);
    const dt = performance.now() - t0;
    blockTimesMs.push(dt);
  }

  const sorted = [...blockTimesMs].sort((a, b) => a - b);
  const meanMs = blockTimesMs.reduce((a, b) => a + b, 0) / blockTimesMs.length;
  const blockBudgetMs = (blockSize / sampleRate) * 1000;
  const realtimeFactor = meanMs > 1e-9 ? blockBudgetMs / meanMs : 9999;
  const diag = exec.getDiagnostics();
  exec.dispose();

  return {
    candidateId,
    name: cand.name,
    sampleRate,
    blockSize,
    blocksMeasured: blocks,
    withAutomation,
    blockBudgetMs: Number(blockBudgetMs.toFixed(4)),
    meanBlockMs: Number(meanMs.toFixed(5)),
    medianBlockMs: Number(quantile(sorted, 0.5).toFixed(5)),
    p95BlockMs: Number(quantile(sorted, 0.95).toFixed(5)),
    p99BlockMs: Number(quantile(sorted, 0.99).toFixed(5)),
    worstBlockMs: Number(sorted[sorted.length - 1].toFixed(5)),
    realtimeFactor: Number(realtimeFactor.toFixed(2)),
    cpuBudgetUsagePct: Number(((meanMs / blockBudgetMs) * 100).toFixed(2)),
    faultCount: diag.nonFiniteCount + diag.overflowCount + diag.faultCount,
  };
}

console.log('=== Candles M3.5 Multi-Rate & Multi-Block Benchmarks ===');

const coreCandidates = [
  'sig-v1-static',
  'sig-v1-selective',
  'sig-v1-organic',
  'sig-v1-drift',
  'sig-micro-16k',
  'velvet-v1-standard',
  'horizon-v1-balanced',
];

// Matrix 1: All 7 core candidates at 48 kHz × 128 frames
const baseline48k128 = coreCandidates.map((id) => benchmarkCandidate(id, 48000, 128, 300, false));

// Matrix 2: Signature Selective & Horizon Balanced across 44.1 / 48 / 96 kHz × 32 / 64 / 128 / 256
const multiRateMultiBlock: Array<ReturnType<typeof benchmarkCandidate>> = [];
for (const id of ['sig-v1-selective', 'sig-micro-16k', 'velvet-v1-standard', 'horizon-v1-balanced']) {
  for (const sr of [44100, 48000, 96000]) {
    for (const bs of [32, 64, 128, 256]) {
      multiRateMultiBlock.push(benchmarkCandidate(id, sr, bs, 180, false));
    }
  }
}

// Matrix 3: Automation overhead on Signature Selective & Horizon Balanced @ 48 kHz / 128
const automationBenchmarks = ['sig-v1-selective', 'horizon-v1-balanced'].map((id) => {
  const plain = benchmarkCandidate(id, 48000, 128, 240, false);
  const auto = benchmarkCandidate(id, 48000, 128, 240, true);
  return {
    candidateId: id,
    plainMeanBlockMs: plain.meanBlockMs,
    automatedMeanBlockMs: auto.meanBlockMs,
    overheadPct: Number((((auto.meanBlockMs - plain.meanBlockMs) / Math.max(1e-6, plain.meanBlockMs)) * 100).toFixed(2)),
    automatedRealtimeFactor: auto.realtimeFactor,
    faultCount: auto.faultCount,
  };
});

writeJsonReport('m3_5_benchmarks.json', {
  milestone: 'M3.5',
  experiment: 'MULTI_RATE_MULTI_BLOCK_BENCHMARKS',
  provenance,
  runtimeEnvironment: {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    honestyNote: 'Host Node.js / V8 wall-clock timings ONLY — never extrapolated to STM32/RP2350/ESP32 MCU cycles.',
  },
  baseline48k128,
  multiRateMultiBlock,
  automationOverhead: automationBenchmarks,
  allRealtimeHeadroomPositive:
    baseline48k128.every((r) => r.realtimeFactor > 1.0 && r.faultCount === 0) &&
    multiRateMultiBlock.every((r) => r.realtimeFactor > 1.0 && r.faultCount === 0),
});

console.log('  -> wrote reports/m3_5_benchmarks.json');
for (const r of baseline48k128) {
  console.log(
    `     ${r.candidateId.padEnd(22)} 48k/128: mean=${r.meanBlockMs.toFixed(4)}ms p95=${r.p95BlockMs.toFixed(4)}ms RTF=${r.realtimeFactor}x`,
  );
}

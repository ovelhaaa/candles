/**
 * M1.2.11 & M1.2.12 — Reproducible Benchmark Comparison & Memory Efficiency Report
 *
 * Compares the M1.2 DSP kernel directly against the untouched pre-M1.2 baseline
 * (`reports/m1_2_baseline.json`) across:
 * - All 9 factory presets
 * - Sample rates: 44100, 48000, 96000 Hz
 * - Block sizes: 32, 64, 128, 256 samples
 * - Buffer allocation policies: `flexible` (default) and `compact`
 * - Telemetry modes: `normal` vs `diagnostic` (to measure exact overhead)
 * - Warm-up + repeated trials (median, P95, worst per-block microseconds, RTF, init time)
 * - Zero reallocations during `processBlock()` verification
 *
 * Writes:
 * - reports/m1_2_benchmark_comparison.json
 * - reports/m1_2_memory_report.json
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

import { PRESETS } from '../src/config/presets';
import { normalizeDspGraph } from '../src/dsp/graph/normalizeGraph';
import { createDspKernelModule } from '../src/dsp/runtime/reverbKernel.js';
import { allFinite, impulse, peakAmplitude, signalEnergy } from '../tests/helpers/signals';

const { ReverbDspKernel } = createDspKernelModule();

const SAMPLE_RATES = [44100, 48000, 96000] as const;
const BLOCK_SIZES = [32, 64, 128, 256] as const;
const REPEATED_TRIALS = 5;

function getCommitHash(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
  } catch {
    return 'unavailable (workspace is not a git repository; reference baseline 7421633e64f891f1f923c566d8c9887269a79c24)';
  }
}

function cloneWithLimiter(nodes: any[], limiterValue: 0 | 1): any[] {
  return nodes.map((n) => {
    if (n.type !== 'audioOut') return n;
    return {
      ...n,
      data: {
        ...n.data,
        params: {
          ...(n.data?.params || {}),
          limiter: {
            ...(n.data?.params?.limiter || { min: 0, max: 1, step: 1, label: 'Limiter' }),
            value: limiterValue,
          },
        },
      },
    };
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx];
}

function runSinglePass(
  preset: (typeof PRESETS)[number],
  sampleRate: number,
  blockSize: number,
  durationSec: number,
  limiter: 0 | 1,
  options: { bufferMode?: 'flexible' | 'compact'; telemetryMode?: 'normal' | 'diagnostic' | 'offline' } = {},
) {
  const nodes = cloneWithLimiter(preset.nodes as any[], limiter);
  const normalized = normalizeDspGraph(nodes, preset.edges as any[]);
  const lengthSamples = Math.round(sampleRate * durationSec);
  const inL = impulse(lengthSamples, 0, 1.0);
  const inR = impulse(lengthSamples, 0, 1.0);

  const initT0 = performance.now();
  const kernel = new ReverbDspKernel({
    sampleRate,
    memoryProfile: options.bufferMode ?? 'flexible',
    telemetryMode: options.telemetryMode ?? 'normal',
  });
  kernel.setGraph(normalized.graph, sampleRate, { resetState: true });
  const initMs = performance.now() - initT0;
  const memBefore = kernel.getMemoryStats();

  const outL = new Float32Array(lengthSamples);
  const outR = new Float32Array(lengthSamples);
  const bInL = new Float32Array(blockSize);
  const bInR = new Float32Array(blockSize);
  const bOutL = new Float32Array(blockSize);
  const bOutR = new Float32Array(blockSize);

  const blockTimesUs: number[] = [];
  const tStart = performance.now();
  let blocks = 0;

  for (let offset = 0; offset < lengthSamples; offset += blockSize) {
    const count = Math.min(blockSize, lengthSamples - offset);
    bInL.fill(0);
    bInR.fill(0);
    bInL.set(inL.subarray(offset, offset + count));
    bInR.set(inR.subarray(offset, offset + count));

    const bt0 = performance.now();
    kernel.processBlock(bInL, bInR, bOutL, bOutR, count);
    const bt1 = performance.now();
    blockTimesUs.push((bt1 - bt0) * 1000);

    outL.set(bOutL.subarray(0, count), offset);
    outR.set(bOutR.subarray(0, count), offset);
    blocks++;
  }
  const renderMs = performance.now() - tStart;
  const memAfter = kernel.getMemoryStats();

  blockTimesUs.sort((a, b) => a - b);
  const medianBlockUs = percentile(blockTimesUs, 0.5);
  const p95BlockUs = percentile(blockTimesUs, 0.95);
  const maxBlockUs = blockTimesUs[blockTimesUs.length - 1] || 0;

  const audioDurationMs = (lengthSamples / sampleRate) * 1000;
  const avgBlockUs = (renderMs * 1000) / Math.max(1, blocks);
  const blockBudgetUs = (blockSize / sampleRate) * 1e6;
  const realtimeFactor = renderMs > 0 ? audioDurationMs / renderMs : 0;

  const peakL = peakAmplitude(outL);
  const peakR = peakAmplitude(outR);
  const peak = Math.max(peakL, peakR);
  const energyL = signalEnergy(outL);
  const finiteOnly = allFinite(outL) && allFinite(outR);

  return {
    sampleRate,
    blockSize,
    limiter,
    durationSec,
    bufferMode: options.bufferMode ?? 'flexible',
    telemetryMode: options.telemetryMode ?? 'normal',
    nodeCount: normalized.graph.nodes.length,
    edgeCount: normalized.graph.edges.length,
    initMs: Number(initMs.toFixed(3)),
    bufferBytes: memAfter.bufferBytes,
    bufferMB: Number((memAfter.bufferBytes / (1024 * 1024)).toFixed(4)),
    reallocationsDuringProcess: memAfter.reallocationsDuringProcess,
    bufferChangedDuringProcess: memAfter.bufferBytes !== memBefore.bufferBytes,
    perNodeMemory: memAfter.perNode,
    renderMs: Number(renderMs.toFixed(2)),
    avgBlockUs: Number(avgBlockUs.toFixed(2)),
    medianBlockUs: Number(medianBlockUs.toFixed(2)),
    p95BlockUs: Number(p95BlockUs.toFixed(2)),
    maxBlockUs: Number(maxBlockUs.toFixed(2)),
    blockBudgetUs: Number(blockBudgetUs.toFixed(2)),
    realtimeFactor: Number(realtimeFactor.toFixed(2)),
    peakOutput: Number(peak.toFixed(6)),
    energyL: Number(energyL.toFixed(6)),
    finiteOnly,
    runtimeFaults: kernel.faults.length,
  };
}

function runRepeatedBenchmark(
  preset: (typeof PRESETS)[number],
  sampleRate: number,
  blockSize: number,
  durationSec: number,
  limiter: 0 | 1,
  trials: number,
  options: { bufferMode?: 'flexible' | 'compact'; telemetryMode?: 'normal' | 'diagnostic' | 'offline' } = {},
) {
  // Explicit warm-up pass for this preset/config
  runSinglePass(preset, sampleRate, blockSize, 0.25, limiter, options);

  const runs = [];
  for (let t = 0; t < trials; t++) {
    runs.push(runSinglePass(preset, sampleRate, blockSize, durationSec, limiter, options));
  }

  const renderMsArr = runs.map((r) => r.renderMs).sort((a, b) => a - b);
  const rtfArr = runs.map((r) => r.realtimeFactor).sort((a, b) => a - b);
  const medianBlockArr = runs.map((r) => r.medianBlockUs).sort((a, b) => a - b);
  const p95BlockArr = runs.map((r) => r.p95BlockUs).sort((a, b) => a - b);
  const maxBlockArr = runs.map((r) => r.maxBlockUs).sort((a, b) => a - b);
  const initMsArr = runs.map((r) => r.initMs).sort((a, b) => a - b);
  const last = runs[runs.length - 1];

  return {
    trials,
    sampleRate,
    blockSize,
    limiter,
    durationSec,
    bufferMode: last.bufferMode,
    telemetryMode: last.telemetryMode,
    nodeCount: last.nodeCount,
    edgeCount: last.edgeCount,
    bufferBytes: last.bufferBytes,
    bufferMB: last.bufferMB,
    reallocationsDuringProcess: runs.reduce((acc, r) => acc + r.reallocationsDuringProcess, 0),
    initMsMedian: Number(percentile(initMsArr, 0.5).toFixed(3)),
    renderMsMedian: Number(percentile(renderMsArr, 0.5).toFixed(2)),
    renderMsMin: renderMsArr[0],
    renderMsMax: renderMsArr[renderMsArr.length - 1],
    medianBlockUs: Number(percentile(medianBlockArr, 0.5).toFixed(2)),
    p95BlockUs: Number(percentile(p95BlockArr, 0.5).toFixed(2)),
    worstBlockUs: maxBlockArr[maxBlockArr.length - 1],
    blockBudgetUs: last.blockBudgetUs,
    realtimeFactorMedian: Number(percentile(rtfArr, 0.5).toFixed(2)),
    peakOutput: last.peakOutput,
    energyL: last.energyL,
    finiteOnly: runs.every((r) => r.finiteOnly),
    runtimeFaults: runs.reduce((acc, r) => acc + r.runtimeFaults, 0),
  };
}

function main() {
  const reportsDir = path.resolve(process.cwd(), 'reports');
  const baselinePath = path.join(reportsDir, 'm1_2_baseline.json');
  if (!fs.existsSync(baselinePath)) {
    throw new Error(`Missing pre-M1.2 baseline at ${baselinePath}`);
  }
  const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  const baselineById = new Map<string, any>();
  for (const p of baseline.presets) {
    baselineById.set(p.id, p);
  }

  console.log('Running M1.2 benchmark comparison & memory report against untouched baseline...');

  // Global JIT warm-up
  runSinglePass(PRESETS[2], 48000, 128, 0.5, 0);
  runSinglePass(PRESETS[8], 48000, 128, 0.5, 0);

  const benchmarkPresets: any[] = [];
  const memoryPresets: any[] = [];

  let totalBaselineBytes48k = 0;
  let totalFlexibleBytes48k = 0;
  let totalCompactBytes48k = 0;
  let totalReallocationsDuringProcess = 0;

  for (const preset of PRESETS) {
    const basePreset = baselineById.get(preset.id);
    const base48Off = basePreset?.bySampleRateLimiterOff?.['48000'];

    // 1. Repeated 48 kHz / 128-sample benchmark (normal vs diagnostic telemetry)
    const normal48 = runRepeatedBenchmark(preset, 48000, 128, 1.0, 0, REPEATED_TRIALS, {
      bufferMode: 'flexible',
      telemetryMode: 'normal',
    });
    const diag48 = runRepeatedBenchmark(preset, 48000, 128, 1.0, 0, 3, {
      bufferMode: 'flexible',
      telemetryMode: 'diagnostic',
    });

    // 2. Sample rate matrix (44.1 / 48 / 96 kHz, limiter OFF)
    const bySampleRate: Record<string, any> = {};
    for (const sr of SAMPLE_RATES) {
      const m = runRepeatedBenchmark(preset, sr, 128, 1.0, 0, 3, {
        bufferMode: 'flexible',
        telemetryMode: 'normal',
      });
      const baseSr = basePreset?.bySampleRateLimiterOff?.[String(sr)];
      bySampleRate[String(sr)] = {
        ...m,
        baselineRenderMs: baseSr?.renderMs ?? null,
        baselineRtf: baseSr?.realtimeFactor ?? null,
        speedupFactor: baseSr && m.renderMsMedian > 0 ? Number((baseSr.renderMs / m.renderMsMedian).toFixed(2)) : null,
      };
    }

    // 3. Block size matrix at 48 kHz (32, 64, 128, 256)
    const byBlockSize48k: Record<string, any> = {};
    for (const bs of BLOCK_SIZES) {
      const m = runRepeatedBenchmark(preset, 48000, bs, 1.0, 0, 3, {
        bufferMode: 'flexible',
        telemetryMode: 'normal',
      });
      const baseBs = basePreset?.byBlockSize48k?.[String(bs)];
      byBlockSize48k[String(bs)] = {
        ...m,
        baselineRenderMs: baseBs?.renderMs ?? null,
        baselineRtf: baseBs?.realtimeFactor ?? null,
        speedupFactor: baseBs && m.renderMsMedian > 0 ? Number((baseBs.renderMs / m.renderMsMedian).toFixed(2)) : null,
      };
    }

    // 4. Memory comparison across sample rates & modes (`flexible` vs `compact` vs baseline)
    const memBySampleRate: Record<string, any> = {};
    let perNode48Flexible: any[] = [];
    let perNode48Compact: any[] = [];

    for (const sr of SAMPLE_RATES) {
      const baseSrBytes = basePreset?.bySampleRateLimiterOff?.[String(sr)]?.bufferBytes ?? 0;
      const flexRun = runSinglePass(preset, sr, 128, 0.05, 0, { bufferMode: 'flexible' });
      const compRun = runSinglePass(preset, sr, 128, 0.05, 0, { bufferMode: 'compact' });

      if (sr === 48000) {
        perNode48Flexible = flexRun.perNodeMemory;
        perNode48Compact = compRun.perNodeMemory;
        totalBaselineBytes48k += baseSrBytes;
        totalFlexibleBytes48k += flexRun.bufferBytes;
        totalCompactBytes48k += compRun.bufferBytes;
      }

      const flexReductionPct =
        baseSrBytes > 0 ? Number((((baseSrBytes - flexRun.bufferBytes) / baseSrBytes) * 100).toFixed(2)) : 0;
      const compReductionPct =
        baseSrBytes > 0 ? Number((((baseSrBytes - compRun.bufferBytes) / baseSrBytes) * 100).toFixed(2)) : 0;

      memBySampleRate[String(sr)] = {
        baselineBytes: baseSrBytes,
        baselineMB: Number((baseSrBytes / (1024 * 1024)).toFixed(4)),
        flexibleBytes: flexRun.bufferBytes,
        flexibleMB: flexRun.bufferMB,
        flexibleReductionPct: flexReductionPct,
        compactBytes: compRun.bufferBytes,
        compactMB: compRun.bufferMB,
        compactReductionPct: compReductionPct,
        reallocationsDuringProcess: flexRun.reallocationsDuringProcess + compRun.reallocationsDuringProcess,
      };
    }

    totalReallocationsDuringProcess += normal48.reallocationsDuringProcess;

    const speedup48 =
      base48Off && normal48.renderMsMedian > 0
        ? Number((base48Off.renderMs / normal48.renderMsMedian).toFixed(2))
        : null;
    const telemetryOverheadPct =
      normal48.renderMsMedian > 0
        ? Number((((diag48.renderMsMedian - normal48.renderMsMedian) / normal48.renderMsMedian) * 100).toFixed(2))
        : 0;

    benchmarkPresets.push({
      id: preset.id,
      name: preset.name,
      baseline48k: base48Off
        ? {
            renderMs: base48Off.renderMs,
            medianBlockUs: base48Off.medianBlockUs,
            p95BlockUs: base48Off.p95BlockUs,
            maxBlockUs: base48Off.maxBlockUs,
            realtimeFactor: base48Off.realtimeFactor,
            bufferBytes: base48Off.bufferBytes,
            bufferMB: base48Off.bufferMB,
            peakOutputLimiterOff: base48Off.peakOutput,
            instabilityWarning: base48Off.instabilityWarning,
          }
        : null,
      m12Normal48k: normal48,
      m12Diagnostic48k: diag48,
      comparison48k: {
        speedupFactor: speedup48,
        telemetryDiagnosticOverheadPct: telemetryOverheadPct,
        memoryReductionFlexiblePct: memBySampleRate['48000'].flexibleReductionPct,
        memoryReductionCompactPct: memBySampleRate['48000'].compactReductionPct,
      },
      bySampleRate,
      byBlockSize48k,
    });

    memoryPresets.push({
      id: preset.id,
      name: preset.name,
      nodeCount: normal48.nodeCount,
      bySampleRate: memBySampleRate,
      perNodeBreakdown48k: {
        flexible: perNode48Flexible,
        compact: perNode48Compact,
      },
    });

    console.log(
      `  [${preset.id}] 48kHz: base=${base48Off?.renderMs}ms (${base48Off?.realtimeFactor}x) -> M1.2=${normal48.renderMsMedian}ms (${normal48.realtimeFactorMedian}x, ${speedup48}x faster) | mem=${memBySampleRate['48000'].baselineMB}MB -> flex=${memBySampleRate['48000'].flexibleMB}MB (-${memBySampleRate['48000'].flexibleReductionPct}%) / compact=${memBySampleRate['48000'].compactMB}MB (-${memBySampleRate['48000'].compactReductionPct}%)`,
    );
  }

  const speedups48 = benchmarkPresets
    .map((p) => p.comparison48k.speedupFactor)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const avgSpeedup48 =
    speedups48.length > 0 ? Number((speedups48.reduce((a, b) => a + b, 0) / speedups48.length).toFixed(2)) : 1;

  const totalFlexibleReductionPct =
    totalBaselineBytes48k > 0
      ? Number((((totalBaselineBytes48k - totalFlexibleBytes48k) / totalBaselineBytes48k) * 100).toFixed(2))
      : 0;
  const totalCompactReductionPct =
    totalBaselineBytes48k > 0
      ? Number((((totalBaselineBytes48k - totalCompactBytes48k) / totalBaselineBytes48k) * 100).toFixed(2))
      : 0;

  const envInfo = {
    nodeVersion: process.version,
    platform: os.platform(),
    arch: os.arch(),
    cpuModel: os.cpus()[0]?.model || 'unknown',
    cpuCount: os.cpus().length,
  };

  const benchmarkReport = {
    milestone: 'M1.2',
    reportType: 'benchmark_comparison',
    generatedAt: new Date().toISOString(),
    commit: getCommitHash(),
    baselineFile: 'reports/m1_2_baseline.json',
    baselineGeneratedAt: baseline.generatedAt,
    environment: envInfo,
    methodology: {
      sampleRates: [...SAMPLE_RATES],
      blockSizes: [...BLOCK_SIZES],
      durationSec: 1.0,
      repeatedTrialsAt48k: REPEATED_TRIALS,
      warmupPerformed: true,
      limiterState: 'OFF (0)',
    },
    caveats: [
      'Measurements were captured in Node.js / V8 (JavaScript), subject to JIT tiering and host garbage collection.',
      'Offline median/average block execution time and Real-Time Factor (RTF) do NOT constitute a hard real-time audio deadline guarantee; tail latency (p95 / worstBlockUs) and OS/AudioWorklet scheduling jitter must be considered separately.',
      'JavaScript benchmarks MUST NOT be linearly extrapolated to C++, WASM, or microcontroller targets (STM32, ESP32, RP2350).',
    ],
    summary: {
      presetsBenchmarked: benchmarkPresets.length,
      averageSpeedup48k: avgSpeedup48,
      minSpeedup48k: Math.min(...speedups48),
      maxSpeedup48k: Math.max(...speedups48),
      totalReallocationsDuringProcess,
      allFinite: benchmarkPresets.every((p) => p.m12Normal48k.finiteOnly),
      totalRuntimeFaults: benchmarkPresets.reduce((acc, p) => acc + p.m12Normal48k.runtimeFaults, 0),
    },
    presets: benchmarkPresets,
  };

  const memoryReport = {
    milestone: 'M1.2',
    reportType: 'memory_efficiency',
    generatedAt: new Date().toISOString(),
    commit: getCommitHash(),
    baselineFile: 'reports/m1_2_baseline.json',
    environment: envInfo,
    summary48k: {
      totalBaselineBytes: totalBaselineBytes48k,
      totalBaselineMB: Number((totalBaselineBytes48k / (1024 * 1024)).toFixed(4)),
      totalFlexibleBytes: totalFlexibleBytes48k,
      totalFlexibleMB: Number((totalFlexibleBytes48k / (1024 * 1024)).toFixed(4)),
      flexibleReductionPct: totalFlexibleReductionPct,
      totalCompactBytes: totalCompactBytes48k,
      totalCompactMB: Number((totalCompactBytes48k / (1024 * 1024)).toFixed(4)),
      compactReductionPct: totalCompactReductionPct,
      reallocationsDuringProcess: totalReallocationsDuringProcess,
    },
    presets: memoryPresets,
  };

  const benchOut = path.join(reportsDir, 'm1_2_benchmark_comparison.json');
  const memOut = path.join(reportsDir, 'm1_2_memory_report.json');
  fs.writeFileSync(benchOut, JSON.stringify(benchmarkReport, null, 2) + '\n', 'utf8');
  fs.writeFileSync(memOut, JSON.stringify(memoryReport, null, 2) + '\n', 'utf8');

  console.log(`\nSummary (48 kHz across all 9 presets):`);
  console.log(`  Average CPU speedup: ${avgSpeedup48}x (min=${Math.min(...speedups48)}x, max=${Math.max(...speedups48)}x)`);
  console.log(
    `  Total delay-buffer memory: ${memoryReport.summary48k.totalBaselineMB} MB -> Flexible ${memoryReport.summary48k.totalFlexibleMB} MB (-${totalFlexibleReductionPct}%) / Compact ${memoryReport.summary48k.totalCompactMB} MB (-${totalCompactReductionPct}%)`,
  );
  console.log(`  Reallocations during processBlock: ${totalReallocationsDuringProcess}`);
  console.log(`Wrote ${benchOut}`);
  console.log(`Wrote ${memOut}`);
}

main();

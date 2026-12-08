/**
 * M1.2.0 — Reproducible Quantitative Baseline Generator
 *
 * Captures the exact pre-M1.2 (M1.1) DSP runtime metrics BEFORE any M1.2 DSP modifications:
 * - All 9 factory presets
 * - Sample rates: 44100, 48000, 96000 Hz
 * - Block sizes: 32, 64, 128, 256 samples
 * - Limiter enabled (1) and disabled (0)
 * - Memory allocated, render duration, per-block time, real-time factor
 * - Output peak, RMS, accumulated energy, internal state peaks, NaN/Inf & fault counts
 *
 * Writes reports/m1_2_baseline.json without touching reports/m1_1_validation_report.json.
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

function inspectInternalStatePeaks(kernel: any): {
  maxNodeOutputPeak: number;
  maxBufferPeak: number;
  nonFiniteStates: number;
  topNodes: Array<{ id: string; type: string; peak: number }>;
} {
  let maxNodeOutputPeak = 0;
  let maxBufferPeak = 0;
  let nonFiniteStates = 0;
  const nodePeaks: Array<{ id: string; type: string; peak: number }> = [];

  for (const [id, s] of Object.entries<any>(kernel.state)) {
    let localPeak = Math.max(Math.abs(s.outL || 0), Math.abs(s.outR || 0));
    if (!Number.isFinite(s.outL) || !Number.isFinite(s.outR)) nonFiniteStates++;

    if (Array.isArray(s.outs)) {
      for (const o of s.outs) {
        if (!Number.isFinite(o.L) || !Number.isFinite(o.R)) nonFiniteStates++;
        localPeak = Math.max(localPeak, Math.abs(o.L || 0), Math.abs(o.R || 0));
      }
    }
    if (localPeak > maxNodeOutputPeak) maxNodeOutputPeak = localPeak;

    let bufPeak = 0;
    for (const buf of [s.bufferL, s.bufferR]) {
      if (buf && buf.length) {
        for (let i = 0; i < buf.length; i++) {
          const v = buf[i];
          if (!Number.isFinite(v)) {
            nonFiniteStates++;
          } else {
            const a = Math.abs(v);
            if (a > bufPeak) bufPeak = a;
          }
        }
      }
    }
    if (bufPeak > maxBufferPeak) maxBufferPeak = bufPeak;
    nodePeaks.push({
      id,
      type: s.nodeType,
      peak: Number(Math.max(localPeak, bufPeak).toFixed(6)),
    });
  }

  nodePeaks.sort((a, b) => b.peak - a.peak);
  return {
    maxNodeOutputPeak: Number(maxNodeOutputPeak.toFixed(6)),
    maxBufferPeak: Number(maxBufferPeak.toFixed(6)),
    nonFiniteStates,
    topNodes: nodePeaks.slice(0, 5),
  };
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

function renderPresetOnce(
  preset: (typeof PRESETS)[number],
  sampleRate: number,
  blockSize: number,
  durationSec: number,
  limiter: 0 | 1,
) {
  const nodes = cloneWithLimiter(preset.nodes as any[], limiter);
  const normalized = normalizeDspGraph(nodes, preset.edges as any[]);
  const lengthSamples = Math.round(sampleRate * durationSec);
  const inL = impulse(lengthSamples, 0, 1.0);
  const inR = impulse(lengthSamples, 0, 1.0);

  const kernel = new ReverbDspKernel({ sampleRate });
  kernel.setGraph(normalized.graph, sampleRate, { resetState: true });
  const mem = kernel.getMemoryStats();

  const outL = new Float32Array(lengthSamples);
  const outR = new Float32Array(lengthSamples);
  const bInL = new Float32Array(blockSize);
  const bInR = new Float32Array(blockSize);
  const bOutL = new Float32Array(blockSize);
  const bOutR = new Float32Array(blockSize);

  // Measure per-block times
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

  blockTimesUs.sort((a, b) => a - b);
  const medianBlockUs = blockTimesUs[Math.floor(blockTimesUs.length * 0.5)] || 0;
  const p95BlockUs = blockTimesUs[Math.floor(blockTimesUs.length * 0.95)] || 0;
  const maxBlockUs = blockTimesUs[blockTimesUs.length - 1] || 0;

  const audioDurationMs = (lengthSamples / sampleRate) * 1000;
  const avgBlockUs = (renderMs * 1000) / Math.max(1, blocks);
  const blockBudgetUs = (blockSize / sampleRate) * 1e6;
  const realtimeFactor = renderMs > 0 ? audioDurationMs / renderMs : 0;

  const peakL = peakAmplitude(outL);
  const peakR = peakAmplitude(outR);
  const peak = Math.max(peakL, peakR);
  const energyL = signalEnergy(outL);
  const energyR = signalEnergy(outR);
  const rmsL = Math.sqrt(energyL / lengthSamples);
  const rmsR = Math.sqrt(energyR / lengthSamples);
  const finiteOnly = allFinite(outL) && allFinite(outR);

  // Windowed energy trend (first half vs second half of 1s IR)
  const half = Math.floor(lengthSamples / 2);
  const firstHalfEnergy = signalEnergy(outL.subarray(0, half));
  const secondHalfEnergy = signalEnergy(outL.subarray(half));
  const energyGrowthRatio = firstHalfEnergy > 1e-12 ? secondHalfEnergy / firstHalfEnergy : 0;

  const statePeaks = inspectInternalStatePeaks(kernel);

  return {
    sampleRate,
    blockSize,
    limiter,
    durationSec,
    nodeCount: normalized.graph.nodes.length,
    edgeCount: normalized.graph.edges.length,
    bufferBytes: mem.bufferBytes,
    bufferMB: Number((mem.bufferBytes / (1024 * 1024)).toFixed(4)),
    renderMs: Number(renderMs.toFixed(2)),
    avgBlockUs: Number(avgBlockUs.toFixed(2)),
    medianBlockUs: Number(medianBlockUs.toFixed(2)),
    p95BlockUs: Number(p95BlockUs.toFixed(2)),
    maxBlockUs: Number(maxBlockUs.toFixed(2)),
    blockBudgetUs: Number(blockBudgetUs.toFixed(2)),
    realtimeFactor: Number(realtimeFactor.toFixed(2)),
    peakOutput: Number(peak.toFixed(6)),
    peakL: Number(peakL.toFixed(6)),
    peakR: Number(peakR.toFixed(6)),
    rmsL: Number(rmsL.toFixed(6)),
    rmsR: Number(rmsR.toFixed(6)),
    energyL: Number(energyL.toFixed(6)),
    energyR: Number(energyR.toFixed(6)),
    firstHalfEnergyL: Number(firstHalfEnergy.toFixed(6)),
    secondHalfEnergyL: Number(secondHalfEnergy.toFixed(6)),
    energyGrowthRatio: Number(energyGrowthRatio.toFixed(4)),
    finiteOnly,
    runtimeFaults: kernel.faults.length,
    instabilityWarning:
      !finiteOnly ||
      kernel.faults.length > 0 ||
      (limiter === 0 && (peak > 10 || energyGrowthRatio > 1.05)),
    internalStatePeaks: statePeaks,
  };
}

function main() {
  console.log('Capturing M1.2.0 baseline (pre-M1.2 runtime)...');

  // Warm-up V8 JIT before recording baseline timings
  renderPresetOnce(PRESETS[2], 48000, 128, 0.25, 1);
  renderPresetOnce(PRESETS[8], 48000, 128, 0.25, 1);

  const presetsBaseline: Array<Record<string, unknown>> = [];

  for (const preset of PRESETS) {
    const bySampleRateLimiterOn: Record<string, unknown> = {};
    const bySampleRateLimiterOff: Record<string, unknown> = {};

    for (const sr of SAMPLE_RATES) {
      bySampleRateLimiterOn[String(sr)] = renderPresetOnce(preset, sr, 128, 1.0, 1);
      bySampleRateLimiterOff[String(sr)] = renderPresetOnce(preset, sr, 128, 1.0, 0);
    }

    // Block size matrix at 48 kHz (limiter OFF to expose raw amplitudes & block invariance)
    const byBlockSize48k: Record<string, unknown> = {};
    for (const bs of BLOCK_SIZES) {
      byBlockSize48k[String(bs)] = renderPresetOnce(preset, 48000, bs, 1.0, 0);
    }

    presetsBaseline.push({
      id: preset.id,
      name: preset.name,
      bySampleRateLimiterOn,
      bySampleRateLimiterOff,
      byBlockSize48k,
    });
    const limOff48 = bySampleRateLimiterOff['48000'] as any;
    const limOn48 = bySampleRateLimiterOn['48000'] as any;
    console.log(
      `  [${preset.id}] 48kHz: mem=${limOn48.bufferMB}MB | RTF=${limOn48.realtimeFactor}x | peak(lim=1)=${limOn48.peakOutput} | peak(lim=0)=${limOff48.peakOutput} | energy(lim=0)=${limOff48.energyL} | growth=${limOff48.energyGrowthRatio} | warn=${limOff48.instabilityWarning}`,
    );
  }

  const report = {
    milestone: 'M1.2.0',
    phase: 'baseline-pre-m1-2',
    generatedAt: new Date().toISOString(),
    commit: getCommitHash(),
    environment: {
      nodeVersion: process.version,
      platform: os.platform(),
      arch: os.arch(),
      cpuModel: os.cpus()[0]?.model || 'unknown',
      cpuCount: os.cpus().length,
    },
    sampleRates: [...SAMPLE_RATES],
    blockSizes: [...BLOCK_SIZES],
    durationSec: 1.0,
    presets: presetsBaseline,
  };

  const outDir = path.resolve(process.cwd(), 'reports');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'm1_2_baseline.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Baseline written to ${outPath}`);
}

main();

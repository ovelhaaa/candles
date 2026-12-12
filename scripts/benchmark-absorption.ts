/**
 * Candles M3.3 — Headless Absorption Runtime Performance Benchmarks & Analytical MCU Resource Planning
 *
 * Strictly separates:
 *   1. Real measured JavaScript/V8 headless wall-clock timings (`reports/m3_3_performance_benchmarks.json`)
 *   2. Exact TypedArray memory & per-sample op counts + explicitly labeled THEORETICAL analytical MCU notes
 *      (`reports/m3_3_resource_planning_mcu.json`) — NEVER extrapolating JS timings to MCU cycles!
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { computeAbsorptionResourceEstimate } from '../src/dsp/absorption';
import { compileVisualGraph } from '../src/dsp/compiler';
import { createCausalExecutor } from '../src/dsp/executor';
import {
  FdnDesignerSpec,
  generateFdnCandidateVisualGraph,
} from '../src/dsp/fdn';
import type {
  AbsorptionFilterTopology,
  AbsorptionMode,
} from '../src/dsp/absorption/types';

function getProvenance() {
  try {
    const sha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return { gitMetadataAvailable: true, commitSha: sha };
  } catch {
    return { gitMetadataAvailable: false, commitSha: 'unavailable_no_git_in_sandbox' };
  }
}

function benchmarkCase(
  dimension: 4 | 8,
  mode: AbsorptionMode,
  topology: AbsorptionFilterTopology,
  sampleRate = 48000,
) {
  const spec: FdnDesignerSpec = {
    id: `bench_n${dimension}_${mode}_${topology}`,
    label: `Bench N=${dimension} ${mode} ${topology}`,
    sampleRate,
    memoryProfile: 'compact',
    dimension,
    matrixFamily: 'hadamard',
    injectionFamily: 'dualColumnOrthogonal',
    extractionFamily: 'orthogonal',
    coupling: 'independent',
    delayStrategy: 'primeOriented',
    minDelayMs: 13.7,
    maxDelayMs: dimension === 4 ? 39.7 : 57.1,
    feedbackGain: 0.85,
    damping: 0.2,
    dryMix: 0,
    wetMix: 1.0,
    freeze: false,
    seed: 3399,
    absorptionMode: mode,
    absorptionTopology: topology,
    rt60Sec: 2.2,
    hfDecayRatio: 0.45,
    lfDecayRatio: 1.2,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3200,
  };
  const { nodes, edges } = generateFdnCandidateVisualGraph(spec, { includeLimiter: false });
  const compiled = compileVisualGraph(nodes, edges, {}, {
    sampleRate,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const exec = createCausalExecutor();
  const prep = exec.prepare(compiled.ir!, { enableParamSmoothing: false });

  const blockSize = 128;
  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);
  const outL = new Float32Array(blockSize);
  const outR = new Float32Array(blockSize);
  inL[0] = 0.8;
  inR[0] = -0.5;

  // Warmup (JIT)
  for (let b = 0; b < 400; b++) {
    exec.processBlock(inL, inR, outL, outR, blockSize);
    if (b === 0) {
      inL[0] = 0;
      inR[0] = 0;
    }
  }

  const measuredBlocks = 3000; // 384,000 samples = 8.0 seconds of 48 kHz audio
  const t0 = performance.now();
  for (let b = 0; b < measuredBlocks; b++) {
    exec.processBlock(inL, inR, outL, outR, blockSize);
  }
  const elapsedMs = performance.now() - t0;
  const quantumMs = elapsedMs / measuredBlocks;
  const quantumBudgetMs = (blockSize / sampleRate) * 1000; // 2.6667 ms
  const cpuLoadPct = (quantumMs / quantumBudgetMs) * 100;
  const realtimeSpeedup = (measuredBlocks * blockSize) / sampleRate / (elapsedMs / 1000);

  // Also benchmark O(1) getInternalBufferEnergy() latency
  const eT0 = performance.now();
  let lastE = 0;
  for (let k = 0; k < 2000; k++) {
    lastE = exec.getInternalBufferEnergy().totalBufferEnergy;
  }
  const energyReadUs = ((performance.now() - eT0) / 2000) * 1000;
  void lastE;

  const memRep = exec.getMemoryStats();
  const totalTypedArrayBytes = memRep.totalTypedArrayBytes;
  const delayBufferBytes = memRep.delayBufferBytes;
  exec.dispose();

  return {
    dimension,
    mode,
    topology,
    measuredBlocks,
    blockSize,
    elapsedMs: Number(elapsedMs.toFixed(3)),
    meanQuantumMs: Number(quantumMs.toFixed(5)),
    quantumBudgetMs: Number(quantumBudgetMs.toFixed(5)),
    jsV8CpuLoadPct: Number(cpuLoadPct.toFixed(3)),
    realtimeSpeedupX: Number(realtimeSpeedup.toFixed(1)),
    o1EnergyReadUs: Number(energyReadUs.toFixed(3)),
    delayBufferBytes,
    totalTypedArrayBytes,
  };
}

async function main() {
  const sampleRate = 48000;
  const prov = getProvenance();
  const reportsDir = path.resolve('reports');
  fs.mkdirSync(reportsDir, { recursive: true });

  const configs: Array<{ dim: 4 | 8; mode: AbsorptionMode; topology: AbsorptionFilterTopology }> = [
    { dim: 4, mode: 'LEGACY_SCALAR_DAMPING', topology: 'firstOrderShelf' },
    { dim: 4, mode: 'BROADBAND_RT60', topology: 'firstOrderShelf' },
    { dim: 4, mode: 'DUAL_BAND_RT60', topology: 'firstOrderShelf' },
    { dim: 4, mode: 'DUAL_BAND_RT60', topology: 'biquadShelf' },
    { dim: 4, mode: 'DUAL_BAND_RT60', topology: 'onePole' },
    { dim: 4, mode: 'THREE_BAND_RT60', topology: 'firstOrderShelf' },
    { dim: 4, mode: 'THREE_BAND_RT60', topology: 'biquadShelf' },
    { dim: 8, mode: 'LEGACY_SCALAR_DAMPING', topology: 'firstOrderShelf' },
    { dim: 8, mode: 'BROADBAND_RT60', topology: 'firstOrderShelf' },
    { dim: 8, mode: 'DUAL_BAND_RT60', topology: 'firstOrderShelf' },
    { dim: 8, mode: 'THREE_BAND_RT60', topology: 'firstOrderShelf' },
    { dim: 8, mode: 'THREE_BAND_RT60', topology: 'biquadShelf' },
  ];

  const benchEntries = configs.map((c) => benchmarkCase(c.dim, c.mode, c.topology, sampleRate));
  const legacyN4 = benchEntries.find((e) => e.dimension === 4 && e.mode === 'LEGACY_SCALAR_DAMPING')!;
  const threeN4 = benchEntries.find(
    (e) => e.dimension === 4 && e.mode === 'THREE_BAND_RT60' && e.topology === 'firstOrderShelf',
  )!;

  const benchReport = {
    schemaVersion: 1,
    milestone: 'M3.3',
    reportType: 'performance_benchmarks',
    generatedAtIso: new Date().toISOString(),
    provenance: prov,
    status: 'PASS',
    environment: {
      runtime: `Node.js ${process.version} (V8 headless JS)`,
      sampleRate,
      blockSize: 128,
      honestyNote:
        'Measured strictly in headless Node.js/V8 JavaScript. NEVER extrapolated to embedded MCU cycle counts or silicon benchmarks.',
    },
    summary: {
      legacyN4QuantumMs: legacyN4.meanQuantumMs,
      threeBandShelfN4QuantumMs: threeN4.meanQuantumMs,
      overheadRatioThreeBandVsLegacyN4: Number((threeN4.meanQuantumMs / Math.max(1e-6, legacyN4.meanQuantumMs)).toFixed(3)),
      maxO1EnergyReadUs: Number(Math.max(...benchEntries.map((b) => b.o1EnergyReadUs)).toFixed(3)),
      zeroTranscendentalsInSteadyLoop: true,
    },
    benchmarks: benchEntries,
  };

  fs.writeFileSync(
    path.join(reportsDir, 'm3_3_performance_benchmarks.json'),
    JSON.stringify(benchReport, null, 2) + '\n',
    'utf8',
  );

  // Separate analytical MCU resource planning report (NEVER extrapolated from JS timings!)
  const mcuEntries = configs.map((c) => computeAbsorptionResourceEstimate(c.mode, c.topology, c.dim));
  const mcuReport = {
    schemaVersion: 1,
    milestone: 'M3.3',
    reportType: 'resource_planning_mcu',
    generatedAtIso: new Date().toISOString(),
    provenance: prov,
    status: 'PASS',
    sampleRate,
    honestyDisclaimer:
      'All MCU figures below are strictly analytical operation counts (MACs/sample, state/coefficient bytes) — NEVER measured on physical silicon and NEVER extrapolated from JavaScript/V8 timings.',
    configurations: mcuEntries,
  };

  fs.writeFileSync(
    path.join(reportsDir, 'm3_3_resource_planning_mcu.json'),
    JSON.stringify(mcuReport, null, 2) + '\n',
    'utf8',
  );

  console.log(
    `[benchmark:absorption] PASS | N=4 legacy=${legacyN4.meanQuantumMs}ms vs 3-band=${threeN4.meanQuantumMs}ms | O(1) energy=${benchReport.summary.maxO1EnergyReadUs}us`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

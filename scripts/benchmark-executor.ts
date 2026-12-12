/**
 * Candles M2.2 — Head-to-Head Legacy vs Causal Executor Benchmark Suite
 * (`npm run benchmark:executor`)
 *
 * Compares legacy `ReverbDspKernel` (`legacy_jacobi_1sample`) against the
 * IR-driven `CandlesCausalExecutor` (`causal_topological_v1`) across 7
 * representative topologies in headless Node.js (V8):
 *   1. minimal_passthrough
 *   2. cascade_8_filters
 *   3. parallel_4_delays
 *   4. schroeder_4comb_2allpass (factory preset: schroeder-classic)
 *   5. fdn4_hadamard (factory preset: fdn-reverb)
 *   6. fdn8_householder (8-line FDN8 + delays + damping + Householder 8x8)
 *   7. large_preset_blackhole (largest factory preset: blackhole)
 *
 * Separates JIT warm-up from measured steady-state 128-sample block loops,
 * reports compile / prepare / reset timings, diagnosticMode overhead, and
 * exact typed-array memory footprint.
 *
 * Scientific caveat: Headless Node.js (V8) benchmarks measure single-thread
 * JS/TypedArray throughput; they do NOT constitute browser AudioWorklet
 * real-time thread qualification or hard-realtime GC-free proof.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import {
  compileDspGraph,
  GRAPH_COMPILER_VERSION,
  GRAPH_EXECUTOR_VERSION,
  GRAPH_IR_SCHEMA_VERSION,
} from '../src/dsp/compiler';
import { PRIMITIVE_SPECS } from '../src/dsp/contract/primitives';
import { DSP_GRAPH_SCHEMA_VERSION, DspEdge, DspGraph, DspNode, DspNodeType } from '../src/dsp/contract/types';
import { createCausalExecutor } from '../src/dsp/executor';
import { normalizeDspGraph } from '../src/dsp/graph/normalizeGraph';
import { createDspKernelModule } from '../src/dsp/runtime/reverbKernel.js';
import { PRESETS } from '../src/config/presets';

const { ReverbDspKernel } = createDspKernelModule();

const SAMPLE_RATE = 48000;
const BLOCK_SIZE = 128;
const BLOCK_DURATION_MS = (BLOCK_SIZE / SAMPLE_RATE) * 1000; // 2.666667 ms @ 48 kHz

function makeNode(id: string, type: DspNodeType, overrides: Record<string, number> = {}): DspNode {
  const spec = PRIMITIVE_SPECS[type];
  const parameters: DspNode['parameters'] = {};
  for (const [k, pSpec] of Object.entries(spec.params)) {
    const raw = Object.prototype.hasOwnProperty.call(overrides, k) ? overrides[k] : pSpec.defaultValue;
    if (pSpec.kind === 'scalar') parameters[k] = { kind: 'scalar', value: Number(raw) };
    else if (pSpec.kind === 'expression') parameters[k] = { kind: 'expression', value: String(raw) };
    else if (pSpec.kind === 'number_array') parameters[k] = { kind: 'number_array', value: [] };
    else parameters[k] = { kind: 'matrix', size: pSpec.size, value: pSpec.defaultValue };
  }
  return {
    id,
    type,
    inputs: spec.inputs.map((p) => ({ ...p })),
    outputs: spec.outputs.map((p) => ({ ...p })),
    parameters,
    bypassed: false,
  };
}

function makeEdge(id: string, s: string, sp: string, t: string, tp: string): DspEdge {
  return {
    id,
    sourceNodeId: s,
    sourcePortId: sp,
    targetNodeId: t,
    targetPortId: tp,
    routing: { source: 'both', target: 'both' },
  };
}

function buildMinimalPassthrough(): DspGraph {
  return {
    schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
    nodes: [makeNode('in', 'audioIn'), makeNode('out', 'audioOut', { limiter: 0 })],
    edges: [makeEdge('e1', 'in', 'out', 'out', 'in')],
  };
}

function buildCascade8Filters(): DspGraph {
  const nodes: DspNode[] = [makeNode('in', 'audioIn')];
  const edges: DspEdge[] = [];
  let prev = 'in';
  for (let i = 0; i < 8; i++) {
    const id = `f_${i}`;
    const type: DspNodeType = i % 2 === 0 ? 'lpf' : 'hpf';
    nodes.push(makeNode(id, type, { cutoff: i % 2 === 0 ? 6000 - i * 400 : 120 + i * 30 }));
    edges.push(makeEdge(`e_${i}`, prev, 'out', id, 'in-1'));
    prev = id;
  }
  nodes.push(makeNode('out', 'audioOut', { limiter: 0 }));
  edges.push(makeEdge('e_out', prev, 'out', 'out', 'in'));
  return { schemaVersion: DSP_GRAPH_SCHEMA_VERSION, nodes, edges };
}

function buildParallel4Delays(): DspGraph {
  const delays = [11.3, 17.9, 23.1, 31.7];
  const nodes: DspNode[] = [
    makeNode('in', 'audioIn'),
    makeNode('mix', 'mixer', { gain1: 0.25, gain2: 0.25, gain3: 0.25, gain4: 0.25, masterGain: 1 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges: DspEdge[] = [];
  for (let i = 0; i < 4; i++) {
    const id = `d_${i}`;
    nodes.push(makeNode(id, 'delay', { delayMs: delays[i], feedback: 0.45 }));
    edges.push(makeEdge(`e_in_${i}`, 'in', 'out', id, 'in-1'));
    edges.push(makeEdge(`e_mix_${i}`, id, 'out', 'mix', `in-${i + 1}`));
  }
  edges.push(makeEdge('e_out', 'mix', 'out', 'out', 'in'));
  return { schemaVersion: DSP_GRAPH_SCHEMA_VERSION, nodes, edges };
}

function buildFdn8Householder(): DspGraph {
  const primes = [19.3, 23.7, 29.1, 31.7, 37.3, 41.9, 43.3, 47.9];
  const nodes: DspNode[] = [
    makeNode('in', 'audioIn'),
    makeNode('fdn', 'fdn8', { decay: 0.8 }),
    makeNode('mix', 'mixer', { gain1: 0.25, gain2: 0.25, gain3: 0.25, gain4: 0.25, masterGain: 1 }),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges: DspEdge[] = [];
  for (let i = 0; i < 8; i++) {
    const dId = `d${i + 1}`;
    const dpId = `dp${i + 1}`;
    nodes.push(makeNode(dId, 'delay', { delayMs: primes[i], feedback: 0 }));
    nodes.push(makeNode(dpId, 'damping', { cutoff: 5500, filterType: 0 }));
    edges.push(makeEdge(`e_in_${i}`, 'in', 'out', dId, 'in-1'));
    edges.push(makeEdge(`e_d_dp_${i}`, dId, 'out', dpId, 'in-1'));
    edges.push(makeEdge(`e_dp_fdn_${i}`, dpId, 'out', 'fdn', `in-${i + 1}`));
    edges.push(makeEdge(`e_fdn_d_${i}`, 'fdn', `out-${i + 1}`, dId, 'in-1'));
    if (i < 4) edges.push(makeEdge(`e_tap_${i}`, dId, 'out', 'mix', `in-${i + 1}`));
  }
  edges.push(makeEdge('e_out', 'mix', 'out', 'out', 'in'));
  return { schemaVersion: DSP_GRAPH_SCHEMA_VERSION, nodes, edges };
}

function round(v: number, digits = 4): number {
  const m = Math.pow(10, digits);
  return Math.round(v * m) / m;
}

export interface TopologyBenchmarkResult {
  name: string;
  dspNodeCount: number;
  dspEdgeCount: number;
  irOperationCount: number;
  instructionCount: number;
  sampleRate: number;
  blockSize: number;
  warmupBlocks: number;
  measuredBlocks: number;
  measuredSamples: number;
  lifecycleMs: {
    compileMedianMs: number;
    prepareMedianMs: number;
    resetMedianMs: number;
  };
  legacy: {
    totalMs: number;
    msPerBlock128: number;
    samplesPerSec: number;
    realtimeHeadroomRatio: number;
  };
  causal: {
    totalMs: number;
    msPerBlock128: number;
    samplesPerSec: number;
    realtimeHeadroomRatio: number;
  };
  causalDiagnosticMode: {
    totalMs: number;
    msPerBlock128: number;
    samplesPerSec: number;
    diagnosticOverheadRatio: number;
  };
  speedupCausalVsLegacy: number;
  memoryTypedArraysBytes: {
    signalStorageBytes: number;
    parameterStorageBytes: number;
    scalarStateBytes: number;
    delayBufferBytes: number;
    totalTypedArrayBytes: number;
  };
}

function median(vals: number[]): number {
  const s = [...vals].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

function benchmarkTopology(
  name: string,
  graph: DspGraph,
  warmupBlocks: number,
  measuredBlocks: number,
): TopologyBenchmarkResult {
  // Lifecycle timings: compile, prepare, reset
  const compileSamples: number[] = [];
  let compiled = compileDspGraph(graph, { sampleRate: SAMPLE_RATE, memoryProfile: 'flexible' });
  if (!compiled.ok || !compiled.ir) {
    throw new Error(`Benchmark topology "${name}" failed to compile.`);
  }
  const ir = compiled.ir;

  for (let i = 0; i < 5; i++) compileDspGraph(graph, { sampleRate: SAMPLE_RATE, memoryProfile: 'flexible' });
  for (let i = 0; i < 15; i++) {
    const t0 = performance.now();
    compiled = compileDspGraph(graph, { sampleRate: SAMPLE_RATE, memoryProfile: 'flexible' });
    compileSamples.push(performance.now() - t0);
  }

  const exec = createCausalExecutor();
  const prepareSamples: number[] = [];
  for (let i = 0; i < 5; i++) exec.prepare(ir, { enableParamSmoothing: true, diagnosticMode: false, telemetryMode: 'normal' });
  let lastPrep = exec.prepare(ir, { enableParamSmoothing: true, diagnosticMode: false, telemetryMode: 'normal' });
  for (let i = 0; i < 15; i++) {
    const t0 = performance.now();
    lastPrep = exec.prepare(ir, { enableParamSmoothing: true, diagnosticMode: false, telemetryMode: 'normal' });
    prepareSamples.push(performance.now() - t0);
  }
  if (!lastPrep.ok || !lastPrep.planSummary) {
    throw new Error(`Benchmark topology "${name}" failed to prepare.`);
  }

  const resetSamples: number[] = [];
  for (let i = 0; i < 5; i++) exec.reset();
  for (let i = 0; i < 15; i++) {
    const t0 = performance.now();
    exec.reset();
    resetSamples.push(performance.now() - t0);
  }

  const mem = exec.getMemoryStats();

  // Deterministic non-zero excitation block (avoids denormal/zero short-circuits)
  const inL = new Float32Array(BLOCK_SIZE);
  const inR = new Float32Array(BLOCK_SIZE);
  for (let i = 0; i < BLOCK_SIZE; i++) {
    inL[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE);
    inR[i] = 0.25 * Math.cos((2 * Math.PI * 660 * i) / SAMPLE_RATE);
  }
  const outL = new Float32Array(BLOCK_SIZE);
  const outR = new Float32Array(BLOCK_SIZE);

  // 1. Legacy ReverbDspKernel
  const legacyKernel = new ReverbDspKernel({
    sampleRate: SAMPLE_RATE,
    memoryProfile: 'flexible',
    telemetryMode: 'normal',
    enableParamSmoothing: true,
  });
  legacyKernel.setGraph(graph, SAMPLE_RATE, { resetState: true });
  for (let b = 0; b < warmupBlocks; b++) legacyKernel.processBlock(inL, inR, outL, outR, BLOCK_SIZE);
  const legT0 = performance.now();
  for (let b = 0; b < measuredBlocks; b++) legacyKernel.processBlock(inL, inR, outL, outR, BLOCK_SIZE);
  const legTotalMs = Math.max(1e-6, performance.now() - legT0);

  // 2. Causal Executor (production mode: diagnosticMode=false, telemetryMode=normal)
  exec.reset();
  for (let b = 0; b < warmupBlocks; b++) exec.processBlock(inL, inR, outL, outR, BLOCK_SIZE);
  const cauT0 = performance.now();
  for (let b = 0; b < measuredBlocks; b++) exec.processBlock(inL, inR, outL, outR, BLOCK_SIZE);
  const cauTotalMs = Math.max(1e-6, performance.now() - cauT0);

  // 3. Causal Executor (diagnosticMode=true)
  const diagExec = createCausalExecutor();
  diagExec.prepare(ir, { enableParamSmoothing: true, diagnosticMode: true, telemetryMode: 'normal' });
  const diagBlocks = Math.max(100, Math.floor(measuredBlocks / 4));
  for (let b = 0; b < Math.min(warmupBlocks, 50); b++) diagExec.processBlock(inL, inR, outL, outR, BLOCK_SIZE);
  const diagT0 = performance.now();
  for (let b = 0; b < diagBlocks; b++) diagExec.processBlock(inL, inR, outL, outR, BLOCK_SIZE);
  const diagTotalMs = Math.max(1e-6, performance.now() - diagT0);

  const measuredSamples = measuredBlocks * BLOCK_SIZE;
  const diagSamples = diagBlocks * BLOCK_SIZE;

  const legMsPerBlock = legTotalMs / measuredBlocks;
  const legSps = (measuredSamples / legTotalMs) * 1000;
  const cauMsPerBlock = cauTotalMs / measuredBlocks;
  const cauSps = (measuredSamples / cauTotalMs) * 1000;
  const diagMsPerBlock = diagTotalMs / diagBlocks;
  const diagSps = (diagSamples / diagTotalMs) * 1000;

  return {
    name,
    dspNodeCount: graph.nodes.length,
    dspEdgeCount: graph.edges.length,
    irOperationCount: ir.operations.length,
    instructionCount: lastPrep.planSummary.instructionCount,
    sampleRate: SAMPLE_RATE,
    blockSize: BLOCK_SIZE,
    warmupBlocks,
    measuredBlocks,
    measuredSamples,
    lifecycleMs: {
      compileMedianMs: round(median(compileSamples), 3),
      prepareMedianMs: round(median(prepareSamples), 3),
      resetMedianMs: round(median(resetSamples), 3),
    },
    legacy: {
      totalMs: round(legTotalMs, 3),
      msPerBlock128: round(legMsPerBlock, 5),
      samplesPerSec: Math.round(legSps),
      realtimeHeadroomRatio: round(BLOCK_DURATION_MS / legMsPerBlock, 2),
    },
    causal: {
      totalMs: round(cauTotalMs, 3),
      msPerBlock128: round(cauMsPerBlock, 5),
      samplesPerSec: Math.round(cauSps),
      realtimeHeadroomRatio: round(BLOCK_DURATION_MS / cauMsPerBlock, 2),
    },
    causalDiagnosticMode: {
      totalMs: round(diagTotalMs, 3),
      msPerBlock128: round(diagMsPerBlock, 5),
      samplesPerSec: Math.round(diagSps),
      diagnosticOverheadRatio: round(diagMsPerBlock / cauMsPerBlock, 3),
    },
    speedupCausalVsLegacy: round(cauSps / legSps, 3),
    memoryTypedArraysBytes: {
      signalStorageBytes: mem.signalStorageBytes,
      parameterStorageBytes: mem.parameterStorageBytes,
      scalarStateBytes: mem.scalarStateBytes,
      delayBufferBytes: mem.delayBufferBytes,
      totalTypedArrayBytes: mem.totalTypedArrayBytes,
    },
  };
}

export function runExecutorBenchmarks() {
  const schroeder = PRESETS.find((p) => p.id === 'schroeder') ?? PRESETS[0];
  const fdn4Preset = PRESETS.find((p) => p.id === 'fdn-reverb')!;
  const giantSpacePreset = PRESETS.find((p) => p.id === 'giant-space-fdn8') ?? PRESETS[PRESETS.length - 1];

  const topologies: Array<{ name: string; graph: DspGraph; warmup: number; measured: number }> = [
    { name: 'minimal_passthrough', graph: buildMinimalPassthrough(), warmup: 200, measured: 4000 },
    { name: 'cascade_8_filters', graph: buildCascade8Filters(), warmup: 200, measured: 3000 },
    { name: 'parallel_4_delays', graph: buildParallel4Delays(), warmup: 200, measured: 2500 },
    {
      name: 'schroeder_4comb_2allpass',
      graph: normalizeDspGraph(schroeder.nodes as any, schroeder.edges as any, {}).graph,
      warmup: 200,
      measured: 2000,
    },
    {
      name: 'fdn4_hadamard',
      graph: normalizeDspGraph(fdn4Preset.nodes as any, fdn4Preset.edges as any, {}).graph,
      warmup: 200,
      measured: 1500,
    },
    { name: 'fdn8_householder', graph: buildFdn8Householder(), warmup: 150, measured: 1000 },
    {
      name: 'large_preset_giant_space_fdn8',
      graph: normalizeDspGraph(giantSpacePreset.nodes as any, giantSpacePreset.edges as any, {}).graph,
      warmup: 150,
      measured: 1000,
    },
  ];

  const results = topologies.map((t) => benchmarkTopology(t.name, t.graph, t.warmup, t.measured));

  const report = {
    schemaVersion: 1,
    milestone: 'M2.2',
    reportName: 'm2_2_executor_benchmarks',
    generatedAt: new Date().toISOString(),
    versions: {
      irSchemaVersion: GRAPH_IR_SCHEMA_VERSION,
      compilerVersion: GRAPH_COMPILER_VERSION,
      executorVersion: GRAPH_EXECUTOR_VERSION,
    },
    environment: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      cpuModel: os.cpus()[0]?.model ?? 'unknown',
      cpuCount: os.cpus().length,
    },
    protocol: {
      sampleRate: SAMPLE_RATE,
      blockSize: BLOCK_SIZE,
      blockDurationMsAt48kHz: round(BLOCK_DURATION_MS, 6),
      telemetryMode: 'normal',
      enableParamSmoothing: true,
      memoryProfile: 'flexible',
    },
    methodologyAndCaveats: {
      summary:
        'Head-to-head headless Node.js (V8) steady-state 128-sample block benchmark comparing legacy ReverbDspKernel (legacy_jacobi_1sample) vs CandlesCausalExecutor (causal_topological_v1), with explicit JIT warm-up before timed loops.',
      allocationNote:
        'CandlesCausalExecutor performs zero explicit JavaScript heap allocations inside processBlock() in steady state (pre-allocated Float32Array/Float64Array/Int32Array pools). However, V8 JIT compilation, hidden-class transitions, and runtime GC internals are outside JS user-code guarantees; therefore this benchmark does NOT claim hard-realtime GC-free proof.',
      audioWorkletNote:
        'Headless Node.js throughput is indicative of algorithmic cost only. Browser AudioWorklet thread scheduling, SharedArrayBuffer/MessagePort overhead, and live audio jitter qualification are deferred to Milestone M2.3.',
    },
    summary: {
      topologyCount: results.length,
      minSpeedupCausalVsLegacy: round(Math.min(...results.map((r) => r.speedupCausalVsLegacy)), 3),
      maxSpeedupCausalVsLegacy: round(Math.max(...results.map((r) => r.speedupCausalVsLegacy)), 3),
      geometricMeanSpeedupCausalVsLegacy: round(
        Math.exp(results.reduce((s, r) => s + Math.log(r.speedupCausalVsLegacy), 0) / results.length),
        3,
      ),
      minCausalRealtimeHeadroomRatio: round(Math.min(...results.map((r) => r.causal.realtimeHeadroomRatio)), 2),
      maxDiagnosticOverheadRatio: round(
        Math.max(...results.map((r) => r.causalDiagnosticMode.diagnosticOverheadRatio)),
        3,
      ),
    },
    benchmarks: results,
  };

  const outPath = path.resolve(process.cwd(), 'reports/m2_2_executor_benchmarks.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  return report;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('benchmark-executor.ts')) {
  const rep = runExecutorBenchmarks();
  console.log(`M2.2 executor benchmarks written (${rep.benchmarks.length} topologies):`);
  for (const b of rep.benchmarks) {
    console.log(
      `  - ${b.name.padEnd(26)} | legacy=${b.legacy.msPerBlock128.toFixed(4)}ms/blk (${b.legacy.realtimeHeadroomRatio}x RT) | causal=${b.causal.msPerBlock128.toFixed(4)}ms/blk (${b.causal.realtimeHeadroomRatio}x RT) | ratio=${b.speedupCausalVsLegacy}x | mem=${(b.memoryTypedArraysBytes.totalTypedArrayBytes / 1024).toFixed(1)} KiB`,
    );
  }
}

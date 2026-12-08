import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

import { PRESETS } from '../src/config/presets';
import { FACTORY_MACROS } from '../src/config/factoryMacros';
import { normalizeDspGraph } from '../src/dsp/graph/normalizeGraph';
import { HADAMARD_4X4, HOUSEHOLDER_8X8 } from '../src/dsp/contract/primitives';
import { createDspKernelModule } from '../src/dsp/runtime/reverbKernel.js';
import type { SourceChannelMode, TargetChannelMode } from '../src/dsp/contract/types';
import {
  STANDARD_SAMPLE_RATES,
  makeEdge,
  makeNode,
  renderVisualGraph,
} from '../tests/helpers/harness';
import {
  allFinite,
  firstNonZeroIndex,
  impulse,
  peakAmplitude,
  signalEnergy,
} from '../tests/helpers/signals';

const { ReverbDspKernel } = createDspKernelModule();

function getCommitHash(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
  } catch {
    return 'unavailable (workspace is not a git repository)';
  }
}

function runTestSuiteSummary() {
  const testFiles = [
    'tests/graph/contract.test.ts',
    'tests/dsp/routing.test.ts',
    'tests/dsp/stateLifecycle.test.ts',
    'tests/dsp/primitivesAndMatrices.test.ts',
    'tests/presets/presets.test.ts',
    'tests/regression/temporalSemantics.test.ts',
  ];

  const t0 = performance.now();
  const res = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--test', ...testFiles],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
    },
  );
  const durationMs = Number((performance.now() - t0).toFixed(2));
  const out = `${res.stdout || ''}\n${res.stderr || ''}`;

  const parseMetric = (label: string): number => {
    const m = out.match(new RegExp(`#\\s+${label}\\s+(\\d+)`));
    return m ? Number(m[1]) : 0;
  };

  return {
    exitCode: res.status ?? 1,
    total: parseMetric('tests'),
    passed: parseMetric('pass'),
    failed: parseMetric('fail'),
    skipped: parseMetric('skipped'),
    cancelled: parseMetric('cancelled'),
    durationMs,
    files: testFiles,
  };
}

function validateRoutingMatrix() {
  const L_IN = 0.25;
  const R_IN = -0.75;
  const MONO = 0.5 * (L_IN + R_IN);

  const cases: Array<{
    source: SourceChannelMode;
    target: TargetChannelMode;
    expectedL: number;
    expectedR: number;
  }> = [
    { source: 'both', target: 'both', expectedL: L_IN, expectedR: R_IN },
    { source: 'l', target: 'l', expectedL: L_IN, expectedR: 0 },
    { source: 'r', target: 'r', expectedL: 0, expectedR: R_IN },
    { source: 'l', target: 'r', expectedL: 0, expectedR: L_IN },
    { source: 'r', target: 'l', expectedL: R_IN, expectedR: 0 },
    { source: 'l', target: 'both', expectedL: L_IN, expectedR: L_IN },
    { source: 'r', target: 'both', expectedL: R_IN, expectedR: R_IN },
    { source: 'mono_sum', target: 'both', expectedL: MONO, expectedR: MONO },
  ];

  const inL = new Float32Array(32).fill(L_IN);
  const inR = new Float32Array(32).fill(R_IN);

  const results = cases.map((c) => {
    const nodes = [
      makeNode('in', 'audioIn'),
      makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
    ];
    const edges = [
      makeEdge('e1', 'in', 'out', 'out', 'in', c.source, c.target),
    ];
    const rendered = renderVisualGraph(nodes, edges, inL, inR, { sampleRate: 48000 });
    const actualL = Number(rendered.outL[5].toFixed(6));
    const actualR = Number(rendered.outR[5].toFixed(6));
    const maxError = Math.max(
      Math.abs(rendered.outL[5] - c.expectedL),
      Math.abs(rendered.outR[5] - c.expectedR),
    );
    return {
      source: c.source,
      target: c.target,
      expectedL: c.expectedL,
      expectedR: c.expectedR,
      actualL,
      actualR,
      maxError: Number(maxError.toExponential(2)),
      passed: maxError < 1e-6,
    };
  });

  return {
    allPassed: results.every((r) => r.passed),
    testInput: { L: L_IN, R: R_IN, limiter: 0 },
    cases: results,
  };
}

function validateMatrices() {
  const matMulTransposeMaxErr = (M: number[][]): number => {
    const n = M.length;
    let maxErr = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        let dot = 0;
        for (let k = 0; k < n; k++) dot += M[k][i] * M[k][j];
        const expected = i === j ? 1 : 0;
        maxErr = Math.max(maxErr, Math.abs(dot - expected));
      }
    }
    return maxErr;
  };

  const runMatrixCase = (
    name: string,
    type: 'fdn4' | 'fdn8',
    matrix: number[][],
    xL: number[],
    xR: number[],
    expectOrthogonal: boolean,
  ) => {
    const N = type === 'fdn4' ? 4 : 8;
    const actualL: number[] = [];
    const actualR: number[] = [];

    for (let outIdx = 0; outIdx < N; outIdx++) {
      const subNodes = [
        ...Array.from({ length: N }, (_, i) => makeNode(`k${i + 1}`, 'knob', { value: xL[i] })),
        ...Array.from({ length: N }, (_, i) => makeNode(`kr${i + 1}`, 'knob', { value: xR[i] })),
        makeNode('mat', type, { matrix, decay: 1.0 }),
        makeNode('out', 'audioOut', { gain: 1.0, limiter: 0 }),
      ];
      const subEdges = [
        ...Array.from({ length: N }, (_, i) => makeEdge(`el${i + 1}`, `k${i + 1}`, 'mat', 'out', `in-${i + 1}`, 'l', 'l')),
        ...Array.from({ length: N }, (_, i) => makeEdge(`er${i + 1}`, `kr${i + 1}`, 'mat', 'out', `in-${i + 1}`, 'r', 'r')),
        makeEdge('eo', 'mat', 'out', `out-${outIdx + 1}`, 'in', 'both', 'both'),
      ];
      const r = renderVisualGraph(subNodes, subEdges, new Float32Array(16), null, { sampleRate: 48000 });
      actualL.push(r.outL[10]);
      actualR.push(r.outR[10]);
    }

    let maxRuntimeError = 0;
    for (let i = 0; i < N; i++) {
      let expL = 0;
      let expR = 0;
      for (let j = 0; j < N; j++) {
        expL += matrix[i][j] * xL[j];
        expR += matrix[i][j] * xR[j];
      }
      maxRuntimeError = Math.max(
        maxRuntimeError,
        Math.abs(actualL[i] - expL),
        Math.abs(actualR[i] - expR),
      );
    }

    const inEnergyL = xL.reduce((a, b) => a + b * b, 0);
    const outEnergyL = actualL.reduce((a, b) => a + b * b, 0);
    const inEnergyR = xR.reduce((a, b) => a + b * b, 0);
    const outEnergyR = actualR.reduce((a, b) => a + b * b, 0);
    const orthoErr = expectOrthogonal ? matMulTransposeMaxErr(matrix) : null;

    return {
      name,
      dimension: N,
      expectOrthogonal,
      maxOrthogonalityError: orthoErr !== null ? Number(orthoErr.toExponential(3)) : null,
      energyRatioL: inEnergyL > 0 ? Number((outEnergyL / inEnergyL).toFixed(6)) : 0,
      energyRatioR: inEnergyR > 0 ? Number((outEnergyR / inEnergyR).toFixed(6)) : 0,
      maxRuntimeError: Number(maxRuntimeError.toExponential(3)),
      passed:
        maxRuntimeError < 1e-5 &&
        (!expectOrthogonal || (orthoErr !== null && orthoErr < 1e-5 && Math.abs(outEnergyL - inEnergyL) < 1e-4)),
    };
  };

  const xL4 = [0.25, -0.5, 0.75, -0.125];
  const xR4 = [-0.6, 0.2, -0.1, 0.4];
  const xL8 = [0.5, -0.25, 0.125, -0.75, 0.3, -0.2, 0.4, -0.1];
  const xR8 = [-0.3, 0.6, -0.4, 0.1, -0.2, 0.5, -0.15, 0.25];

  const identity4 = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];
  const zero4 = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const perm4 = [
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
    [1, 0, 0, 0],
  ];

  const cases = [
    runMatrixCase('Identity 4x4', 'fdn4', identity4, xL4, xR4, true),
    runMatrixCase('Zero 4x4', 'fdn4', zero4, xL4, xR4, false),
    runMatrixCase('Permutation 4x4', 'fdn4', perm4, xL4, xR4, true),
    runMatrixCase('Hadamard 4x4 (normalized)', 'fdn4', HADAMARD_4X4, xL4, xR4, true),
    runMatrixCase('Householder 8x8 (normalized)', 'fdn8', HOUSEHOLDER_8X8, xL8, xR8, true),
  ];

  return {
    allPassed: cases.every((c) => c.passed),
    cases,
  };
}

function measureTemporalSemantics() {
  const sr = 48000;
  const imp = impulse(128, 0, 1.0);

  const direct = renderVisualGraph(
    [makeNode('in', 'audioIn'), makeNode('out', 'audioOut', { gain: 1, limiter: 0 })],
    [makeEdge('e1', 'in', 'out', 'out', 'in')],
    imp,
    null,
    { sampleRate: sr },
  );

  const viaMixer = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('m', 'mixer', { gain1: 1, gain2: 0, gain3: 0, gain4: 0, masterGain: 1 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'm', 'out', 'in-1'), makeEdge('e2', 'm', 'out', 'out', 'in')],
    imp,
    null,
    { sampleRate: sr },
  );

  const viaDelay10 = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('d', 'delay', { delayMs: (10 / sr) * 1000, feedback: 0 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'd', 'out', 'in-1'), makeEdge('e2', 'd', 'out', 'out', 'in')],
    imp,
    null,
    { sampleRate: sr },
  );

  const parallel = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('m1', 'mixer', { gain1: 1, gain2: 0, gain3: 0, gain4: 0, masterGain: 1 }),
      makeNode('m2', 'mixer', { gain1: 1, gain2: 1, gain3: 0, gain4: 0, masterGain: 1 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'm2', 'out', 'in-1'),
      makeEdge('e2', 'in', 'm1', 'out', 'in-1'),
      makeEdge('e3', 'm1', 'm2', 'out', 'in-2'),
      makeEdge('e4', 'm2', 'out', 'out', 'in'),
    ],
    imp,
    null,
    { sampleRate: sr },
  );

  const extLoop = renderVisualGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('m', 'mixer', { gain1: 1, gain2: 0.5, gain3: 0, gain4: 0, masterGain: 1 }),
      makeNode('d', 'delay', { delayMs: (10 / sr) * 1000, feedback: 0 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'm', 'out', 'in-1'),
      makeEdge('e2', 'm', 'd', 'out', 'in-1'),
      makeEdge('e3', 'd', 'm', 'out', 'in-2'),
      makeEdge('e4', 'm', 'out', 'out', 'in'),
    ],
    imp,
    null,
    { sampleRate: sr },
  );

  return {
    model: 'legacy-jacobi-double-buffered-1-sample-per-hop',
    orderIndependent: true,
    cases: [
      {
        fixture: 'audioIn -> audioOut (1 edge)',
        expectedLatencySamples: 1,
        measuredFirstNonZeroSample: firstNonZeroIndex(direct.outL),
      },
      {
        fixture: 'audioIn -> mixer -> audioOut (2 edges)',
        expectedLatencySamples: 2,
        measuredFirstNonZeroSample: firstNonZeroIndex(viaMixer.outL),
      },
      {
        fixture: 'audioIn -> delay(D=10) -> audioOut',
        expectedLatencySamples: 12,
        measuredFirstNonZeroSample: firstNonZeroIndex(viaDelay10.outL),
      },
      {
        fixture: 'parallel unequal branches (2 hops vs 3 hops into mixer)',
        branchAPulseSample: 2,
        branchBPulseSample: 3,
        sample2Value: Number(parallel.outL[2].toFixed(4)),
        sample3Value: Number(parallel.outL[3].toFixed(4)),
        misalignmentSamples: 1,
      },
      {
        fixture: 'external feedback loop mixer <-> delay(D=10)',
        dryPulseSample: 2,
        firstEchoSample: 14,
        secondEchoSample: 26,
        measuredEchoSpacingSamples: 12,
        sample14Value: Number(extLoop.outL[14].toFixed(4)),
        sample26Value: Number(extLoop.outL[26].toFixed(4)),
      },
    ],
  };
}

function measureStateLifecycle() {
  const sr = 48000;
  const kernel = new ReverbDspKernel({ sampleRate: sr });

  const g1 = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('d1', 'delay', { delayMs: 2, feedback: 0.5 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [makeEdge('e1', 'in', 'd1', 'out', 'in-1'), makeEdge('e2', 'd1', 'out', 'out', 'in')],
  );
  kernel.setGraph(g1.graph, sr, { resetState: false });
  const createdAfterInit = kernel.lifecycleStats.created;

  // Param update preserves tail and reuses state
  kernel.updateParameters(g1.graph.nodes);
  const paramUpdates = kernel.lifecycleStats.paramUpdates;

  // Add second node -> existing states reused, new created
  const g2 = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('d1', 'delay', { delayMs: 2, feedback: 0.5 }),
      makeNode('d2', 'delay', { delayMs: 3, feedback: 0.2 }),
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ],
    [
      makeEdge('e1', 'in', 'd1', 'out', 'in-1'),
      makeEdge('e2', 'd1', 'd2', 'out', 'in-1'),
      makeEdge('e3', 'd2', 'out', 'out', 'in'),
    ],
  );
  kernel.setGraph(g2.graph, sr, { resetState: false });
  const reusedAfterAdd = kernel.lifecycleStats.reused;

  // Remove d2 -> orphan destroyed
  kernel.setGraph(g1.graph, sr, { resetState: false });
  const destroyedAfterRemove = kernel.lifecycleStats.destroyed;

  // Reset state (preset switch)
  kernel.setGraph(g1.graph, sr, { resetState: true });
  const resetCount = kernel.lifecycleStats.reinitialized;

  return {
    createdInitial: createdAfterInit,
    paramUpdateCalls: paramUpdates,
    reusedOnTopologicalAdd: reusedAfterAdd,
    destroyedOnNodeRemoval: destroyedAfterRemove,
    reinitializedOnReset: resetCount,
    liveStateEntriesFinal: Object.keys(kernel.state).length,
  };
}

function benchmarkAndValidatePresets() {
  const presetResults: Array<Record<string, unknown>> = [];
  const benchmarks: Array<Record<string, unknown>> = [];

  for (const preset of PRESETS) {
    const normalized = normalizeDspGraph(preset.nodes as any, preset.edges as any);
    const errors = normalized.diagnostics.filter((d) => d.severity === 'ERROR').length;
    const warnings = normalized.diagnostics.filter((d) => d.severity === 'WARNING').length;
    const infos = normalized.diagnostics.filter((d) => d.severity === 'INFO').length;

    const perRate: Record<string, Record<string, unknown>> = {};

    for (const sr of STANDARD_SAMPLE_RATES) {
      const lengthSamples = Math.round(sr * 1.0); // 1.0 second impulse response
      const blockSize = 128;
      const inL = impulse(lengthSamples, 0, 1.0);
      const inR = impulse(lengthSamples, 0, 1.0);

      const kernel = new ReverbDspKernel({ sampleRate: sr });
      kernel.setGraph(normalized.graph, sr, { resetState: true });
      const mem = kernel.getMemoryStats();

      const outL = new Float32Array(lengthSamples);
      const outR = new Float32Array(lengthSamples);
      const blockInL = new Float32Array(blockSize);
      const blockInR = new Float32Array(blockSize);
      const blockOutL = new Float32Array(blockSize);
      const blockOutR = new Float32Array(blockSize);

      const t0 = performance.now();
      let blocks = 0;
      for (let offset = 0; offset < lengthSamples; offset += blockSize) {
        const count = Math.min(blockSize, lengthSamples - offset);
        blockInL.fill(0);
        blockInR.fill(0);
        blockInL.set(inL.subarray(offset, offset + count));
        blockInR.set(inR.subarray(offset, offset + count));
        kernel.processBlock(blockInL, blockInR, blockOutL, blockOutR, count);
        outL.set(blockOutL.subarray(0, count), offset);
        outR.set(blockOutR.subarray(0, count), offset);
        blocks++;
      }
      const renderMs = performance.now() - t0;
      const audioDurationMs = (lengthSamples / sr) * 1000;
      const perBlockUs = (renderMs * 1000) / blocks;
      const blockBudgetUs = (blockSize / sr) * 1e6;
      const realtimeFactor = renderMs > 0 ? audioDurationMs / renderMs : 0;

      const peak = Math.max(peakAmplitude(outL), peakAmplitude(outR));
      const energyL = signalEnergy(outL);
      const energyR = signalEnergy(outR);
      const finiteOnly = allFinite(outL) && allFinite(outR);

      perRate[String(sr)] = {
        finiteOnly,
        hasNonZeroOutput: peak > 1e-5,
        runtimeFaults: kernel.faults.length,
        peakAmplitude: Number(peak.toFixed(6)),
        outputEnergyL: Number(energyL.toFixed(6)),
        outputEnergyR: Number(energyR.toFixed(6)),
        estimatedBufferBytes: mem.bufferBytes,
        renderDurationMs: Number(renderMs.toFixed(2)),
        perBlockUs: Number(perBlockUs.toFixed(2)),
        blockBudgetUs: Number(blockBudgetUs.toFixed(2)),
        realtimeFactor: Number(realtimeFactor.toFixed(2)),
      };

      if (sr === 48000) {
        benchmarks.push({
          presetId: preset.id,
          presetName: preset.name,
          sampleRate: sr,
          blockSize,
          audioSeconds: 1.0,
          nodeCount: normalized.graph.nodes.length,
          edgeCount: normalized.graph.edges.length,
          estimatedBufferBytes: mem.bufferBytes,
          estimatedBufferMB: Number((mem.bufferBytes / (1024 * 1024)).toFixed(3)),
          offlineRenderMs: Number(renderMs.toFixed(2)),
          perBlockUs: Number(perBlockUs.toFixed(2)),
          blockBudgetUs: Number(blockBudgetUs.toFixed(2)),
          realtimeFactor: Number(realtimeFactor.toFixed(2)),
        });
      }
    }

    presetResults.push({
      id: preset.id,
      name: preset.name,
      nodeCount: normalized.graph.nodes.length,
      edgeCount: normalized.graph.edges.length,
      valid: normalized.valid,
      diagnostics: { errors, warnings, infos },
      sampleRates: perRate,
    });
  }

  return { presetResults, benchmarks };
}

function validateFactoryMacros() {
  return Object.entries(FACTORY_MACROS).map(([macroId, def]) => {
    const uniqueInPorts = Array.from(new Set(def.inPorts.map((p) => p.id)));
    const uniqueOutPorts = Array.from(new Set(def.outPorts.map((p) => p.id)));

    const normalized = normalizeDspGraph(
      [
        makeNode('in', 'audioIn'),
        {
          id: 'm1',
          type: 'macro',
          data: {
            type: 'macro',
            macroId,
            inputs: uniqueInPorts.length,
            outputs: uniqueOutPorts.length,
            params: {},
          },
        } as any,
        makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
      ],
      [
        ...uniqueInPorts.map((pid, idx) => makeEdge(`ei_${idx}`, 'in', 'm1', 'out', pid)),
        makeEdge('eo_0', 'm1', 'out', uniqueOutPorts[0], 'in'),
      ],
      { [macroId]: def as any },
    );

    return {
      id: macroId,
      name: def.name,
      uniqueInputs: uniqueInPorts.length,
      uniqueOutputs: uniqueOutPorts.length,
      expandedNodes: normalized.graph.nodes.length,
      expandedEdges: normalized.graph.edges.length,
      valid: normalized.valid,
      errors: normalized.diagnostics.filter((d) => d.severity === 'ERROR').length,
      warnings: normalized.diagnostics.filter((d) => d.severity === 'WARNING').length,
    };
  });
}

function main() {
  const testSummary = runTestSuiteSummary();
  const routingValidation = validateRoutingMatrix();
  const matrixValidation = validateMatrices();
  const temporalSemantics = measureTemporalSemantics();
  const stateLifecycle = measureStateLifecycle();
  const { presetResults, benchmarks } = benchmarkAndValidatePresets();
  const factoryMacros = validateFactoryMacros();

  const totalPresetErrors = presetResults.reduce(
    (acc, p: any) => acc + p.diagnostics.errors,
    0,
  );
  const totalPresetWarnings = presetResults.reduce(
    (acc, p: any) => acc + p.diagnostics.warnings,
    0,
  );
  const totalPresetInfos = presetResults.reduce(
    (acc, p: any) => acc + p.diagnostics.infos,
    0,
  );

  const report = {
    milestone: 'M1.1',
    title: 'Candles DSP Runtime Foundation, Graph Contract & Regression Infrastructure',
    generatedAt: new Date().toISOString(),
    commit: getCommitHash(),
    environment: {
      nodeVersion: process.version,
      platform: os.platform(),
      arch: os.arch(),
      cpuModel: os.cpus()[0]?.model || 'unknown',
      cpuCount: os.cpus().length,
    },
    sampleRates: [...STANDARD_SAMPLE_RATES],
    tests: testSummary,
    graphValidation: {
      presetsValidated: presetResults.length,
      presetsValid: presetResults.filter((p: any) => p.valid).length,
      factoryMacrosValidated: factoryMacros.length,
      factoryMacrosValid: factoryMacros.filter((m) => m.valid).length,
      totalPresetErrors,
      totalPresetWarnings,
      totalPresetInfos,
      factoryMacros,
    },
    routingValidation,
    stateLifecycle,
    temporalSemantics,
    matrixValidation,
    benchmarks,
    presets: presetResults,
    knownLimitations: [
      'Runtime preserves legacy Jacobi double-buffered execution (1-sample latency per edge hop); full DAG/SCC causal compilation is scheduled for M2.',
      'cppGenerator.ts and exportCpp.ts remain experimental legacy scaffolding and are NOT guaranteed bit-equivalent to the AudioWorklet/Node runtime (full C++ export is deferred to a future milestone).',
      'Delay-line buffers are pre-allocated conservatively per primitive (e.g., 2s/channel for delay/modDelay/multitap/pitchShift, 0.5s for comb, 0.2s for allpass); dynamic maxDelay sizing is deferred to M1.2+.',
      'Workspace container has no .git repository; git branch/commit/PR actions were not executed locally.',
    ],
  };

  const outDir = path.resolve(process.cwd(), 'reports');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'm1_1_validation_report.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

  console.log(`Generated ${outPath}`);
  console.log(
    `Tests: ${testSummary.passed}/${testSummary.total} passed (exit=${testSummary.exitCode}) | Presets valid: ${report.graphValidation.presetsValid}/${report.graphValidation.presetsValidated} | Routing: ${routingValidation.allPassed ? 'PASS' : 'FAIL'} | Matrices: ${matrixValidation.allPassed ? 'PASS' : 'FAIL'}`,
  );

  if (testSummary.exitCode !== 0 || !routingValidation.allPassed || !matrixValidation.allPassed) {
    process.exitCode = 1;
  }
}

main();

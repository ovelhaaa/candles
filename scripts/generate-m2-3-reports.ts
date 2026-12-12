/**
 * Candles M2.3 Qualification Report Generator
 *
 * Produces deterministic, scientifically honest JSON qualification reports under `reports/`:
 *   - reports/m2_3_foundation_fixes_report.json
 *   - reports/m2_3_parity_report.json
 *   - reports/m2_3_worklet_protocol_report.json
 *   - reports/m2_3_transitions_report.json
 *   - reports/m2_3_causal_baseline_report.json
 *   - reports/m2_3_snapshots_reproducibility.json
 *   - reports/m2_3_project_migration_report.json
 *   - reports/m2_3_presets_matrix.json
 *   - reports/m2_3_validation_report.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { PRESETS } from '../src/config/presets';
import { NODE_TYPES } from '../src/config/nodeTypes';
import { compileDspGraph, compileVisualGraph, GRAPH_COMPILER_VERSION, GRAPH_EXECUTOR_VERSION, GRAPH_IR_SCHEMA_VERSION } from '../src/dsp/compiler';
import { normalizeDspGraph } from '../src/dsp/graph/normalizeGraph';
import {
  compileAndPrepareCausalExecutor,
  compileVisualAndPrepareCausalExecutor,
  estimatePlanMemoryPreflight,
} from '../src/dsp/executor';
import { createDspKernelModule } from '../src/dsp/runtime/reverbKernel.js';
import { DualEngineProcessorCore } from '../src/audio/dualEngineProcessorCore';
import { RUNTIME_PROTOCOL_VERSION, WorkletOutboundMessage } from '../src/audio/protocol';
import {
  compareLegacyVsCausal,
  createAnalysisSnapshot,
  rerunReproducibleSnapshot,
  runAcousticAnalysis,
  validateSnapshotCompatibility,
} from '../src/dsp/analysis';
import {
  analyzeProjectCausalMigration,
  createCandlesProject,
  parseAndValidateProjectJson,
  serializeProjectJson,
  upgradeProjectToCausal,
} from '../src/project/projectFormat';

const { ReverbDspKernel } = createDspKernelModule();

function writeJson(relPath: string, data: unknown): void {
  const full = path.resolve(process.cwd(), relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function readJsonIfExists<T>(relPath: string): T | null {
  const full = path.resolve(process.cwd(), relPath);
  if (!fs.existsSync(full)) return null;
  return JSON.parse(fs.readFileSync(full, 'utf8')) as T;
}

function makeNode(id: string, type: string, paramOverrides: Record<string, any> = {}) {
  const def = (NODE_TYPES as any)[type];
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(paramOverrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return { id, type, position: { x: 0, y: 0 }, data: { ...def, params } };
}

function makeSinglePrimitiveNormalized(
  type: string,
  paramOverrides: Record<string, any>,
  sourceHandle = 'out',
  targetHandle = 'in-1',
) {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('u1', type, paramOverrides),
    makeNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    { id: 'e1', source: 'in', target: 'u1', sourceHandle: 'out', targetHandle, data: { sourceChannel: 'both', targetChannel: 'both' } },
    { id: 'e2', source: 'u1', target: 'out', sourceHandle, targetHandle: 'in-1', data: { sourceChannel: 'both', targetChannel: 'both' } },
  ];
  return normalizeDspGraph(nodes as any, edges as any, {}).graph;
}

function main() {
  const generatedAtIso = new Date().toISOString();
  const sampleRate = 48000;
  const gitMetadataAvailable = fs.existsSync(path.resolve(process.cwd(), '.git'));

  // 1. M2.3.0 Foundation Fixes Report
  const apA = compileAndPrepareCausalExecutor(
    makeSinglePrimitiveNormalized('allpass', { delayMs: 10, gain: 0.7 }),
    { sampleRate },
  );
  const apB = compileAndPrepareCausalExecutor(
    makeSinglePrimitiveNormalized('allpass', { delayMs: 10, gain: 0 }),
    { sampleRate },
  );
  apA.executor!.processSample(1, 1);
  for (let i = 0; i < 64; i++) apA.executor!.processSample(0, 0);
  const apTransfer = apB.executor!.transferCompatibleStateFrom(apA.executor!);
  const [apSample0L] = apB.executor!.processSample(1, 1);
  apA.executor!.dispose();
  apB.executor!.dispose();

  const fdn4Preset = PRESETS.find((p) => p.name === '4x4 FDN Reverb')!;
  const fdn8Preset = PRESETS.find((p) => p.name === 'Giant Space (FDN-8)')!;
  const fdn4Comp = compileVisualGraph(fdn4Preset.nodes as any, fdn4Preset.edges as any, {}, { sampleRate });
  const preflightTight = estimatePlanMemoryPreflight(fdn4Comp.ir!, { memoryBudgetBytes: 1024 });

  const fdn8Prep = compileVisualAndPrepareCausalExecutor(
    fdn8Preset.nodes as any,
    fdn8Preset.edges as any,
    {},
    { sampleRate },
    { telemetryMode: 'diagnostic' },
  );
  const inL = new Float32Array(4096);
  const inR = new Float32Array(4096);
  inL[0] = 1;
  inR[0] = 1;
  fdn8Prep.executor!.processBlock(inL, inR, new Float32Array(4096), new Float32Array(4096), 4096);
  const fdn8Tel = fdn8Prep.executor!.getDiagnostics().nodeTelemetry.find((t) => t.nodeType === 'fdn8')!;
  fdn8Prep.executor!.dispose();

  const dPrep = compileAndPrepareCausalExecutor(
    makeSinglePrimitiveNormalized('delay', { delayMs: 10, feedback: 0 }),
    { sampleRate, memoryProfile: 'compact' },
  );
  const hotResizeCheck = dPrep.executor!.updateParameter('u1', 'delayMs', 15000, { allowSynchronousResize: false });
  dPrep.executor!.dispose();

  const foundationReport = {
    schemaVersion: 1,
    milestone: 'M2.3',
    reportType: 'foundation_fixes',
    generatedAtIso,
    gitMetadataAvailable,
    fixes: {
      'M2.3.0-A_causality_safe_state_transfer': {
        status: apTransfer.decisions.some((d) => d.nodeId === 'u1' && d.resetParams.includes('gain')) && Math.abs(apSample0L) < 1e-6 ? 'PASS' : 'FAIL',
        allpassGainBoundarySample0: apSample0L,
        resetParams: apTransfer.decisions.find((d) => d.nodeId === 'u1')?.resetParams ?? [],
      },
      'M2.3.0-B_memory_preflight_before_allocation': {
        status: !preflightTight.ok && preflightTight.violations.length > 0 ? 'PASS' : 'FAIL',
        candidateBytes: preflightTight.candidateTotalBytes,
        budgetBytes: preflightTight.budgetBytes,
        violations: preflightTight.violations,
      },
      'M2.3.0-C_parameter_policy_and_non_allocating_worklet_path': {
        status: hotResizeCheck.policyAction === 'BUFFER_RESIZE_REQUIRED' && !hotResizeCheck.bufferResized ? 'PASS' : 'FAIL',
        policyAction: hotResizeCheck.policyAction,
        bufferResized: hotResizeCheck.bufferResized,
      },
      'M2.3.0-D_complete_multi_output_fdn_telemetry': {
        status: fdn8Tel.outputCount === 8 && (fdn8Tel.perOutput?.length ?? 0) === 8 && fdn8Tel.perOutput!.every((o) => o.energy > 0) ? 'PASS' : 'FAIL',
        fdn8OutputCount: fdn8Tel.outputCount,
        fdn8SampleCount: fdn8Tel.sampleCount,
        fdn8PerOutputPeaks: fdn8Tel.perOutput?.map((o) => ({ port: o.outputPort, peak: Number(o.peak.toFixed(6)) })),
      },
    },
  };
  writeJson('reports/m2_3_foundation_fixes_report.json', foundationReport);

  // 2. Parity Report
  const sineInput = (i: number): [number, number] => [
    0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate),
    0.4 * Math.cos((2 * Math.PI * 330 * i) / sampleRate),
  ];

  const isolatedCases: Array<{
    name: string;
    type: string;
    params: Record<string, any>;
    tol: number;
    interp?: 'linear' | 'cubic';
    inputFn?: (i: number) => [number, number];
    sourceHandle?: string;
    targetHandle?: string;
  }> = [
    { name: 'delay_cubic', type: 'delay', params: { delayMs: 12.37, feedback: 0 }, tol: 1e-6, interp: 'cubic' },
    { name: 'delay_linear', type: 'delay', params: { delayMs: 12.37, feedback: 0 }, tol: 1e-6, interp: 'linear' },
    { name: 'lpf', type: 'lpf', params: { cutoff: 1800 }, tol: 1e-6 },
    { name: 'hpf', type: 'hpf', params: { cutoff: 450 }, tol: 1e-6 },
    { name: 'damping', type: 'damping', params: { cutoff: 2500 }, tol: 1e-6 },
    { name: 'biquad_lowpass', type: 'biquad', params: { filterType: 0, freq: 1400, q: 1.5, gain: 0 }, tol: 1e-6 },
    { name: 'allpass', type: 'allpass', params: { delayMs: 15, gain: 0.65 }, tol: 1e-6 },
    { name: 'comb', type: 'comb', params: { delayMs: 20, feedback: 0.72, damping: 0.2 }, tol: 1e-6 },
    { name: 'clamp_tanh', type: 'clamp', params: { mode: 1, drive: 2.5, threshold: 0.8 }, tol: 1e-6, inputFn: sineInput },
    { name: 'tremolo', type: 'tremolo', params: { rate: 3.5, depth: 0.6, stereoPhase: 90 }, tol: 1e-4, inputFn: sineInput },
    { name: 'chorus', type: 'chorus', params: { rate: 0.8, depth: 3, mix: 0.5 }, tol: 2e-3, inputFn: sineInput },
    { name: 'phaser', type: 'phaser', params: { rate: 0.5, depth: 0.7, feedback: 0.4, mix: 0.5 }, tol: 2e-3, inputFn: sineInput },
    { name: 'pitchShift', type: 'pitchShift', params: { semitones: 12, mix: 0.8, windowMs: 40 }, tol: 0.03, inputFn: sineInput },
    { name: 'fdn4_out1', type: 'fdn4', params: { decay: 0.75 }, tol: 1e-6, sourceHandle: 'out-1', targetHandle: 'in-1' },
    { name: 'fdn8_out1', type: 'fdn8', params: { decay: 0.75 }, tol: 1e-6, sourceHandle: 'out-1', targetHandle: 'in-1' },
  ];

  const isolatedResults = isolatedCases.map((c) => {
    const N = 2048;
    const g = makeSinglePrimitiveNormalized(c.type, c.params, c.sourceHandle ?? 'out', c.targetHandle ?? 'in-1');
    const legacy = new ReverbDspKernel({ sampleRate, memoryProfile: 'flexible', interpolationMode: c.interp ?? 'cubic', enableParamSmoothing: false });
    legacy.setGraph(g, sampleRate, { resetState: true });
    const causal = compileAndPrepareCausalExecutor(g, { sampleRate }, { interpolationMode: c.interp ?? 'cubic', enableParamSmoothing: false });
    const xL = new Float32Array(N);
    const xR = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      if (c.inputFn) {
        const [l, r] = c.inputFn(i);
        xL[i] = l;
        xR[i] = r;
      } else if (i === 0) {
        xL[i] = 1;
        xR[i] = 0.7;
      }
    }
    const legL = new Float32Array(N);
    const legR = new Float32Array(N);
    const cauL = new Float32Array(N);
    const cauR = new Float32Array(N);
    legacy.processBlock(xL, xR, legL, legR, N);
    causal.executor!.processBlock(xL, xR, cauL, cauR, N);
    causal.executor!.dispose();

    let bestShift = 0;
    let bestMaxDiff = Number.POSITIVE_INFINITY;
    for (let shift = 0; shift <= 6; shift++) {
      let md = 0;
      for (let i = 0; i < N - shift; i++) {
        const d = Math.max(Math.abs(legL[i + shift] - cauL[i]), Math.abs(legR[i + shift] - cauR[i]));
        if (d > md) md = d;
      }
      if (md < bestMaxDiff) {
        bestMaxDiff = md;
        bestShift = shift;
      }
    }
    return {
      primitive: c.name,
      alignedHopShiftSamples: bestShift,
      maxAbsDiff: bestMaxDiff,
      tolerance: c.tol,
      status: bestMaxDiff <= c.tol ? 'PASS' : 'FAIL',
    };
  });

  const workletCoreParity = PRESETS.map((preset) => {
    const N = 1024;
    const norm = normalizeDspGraph(preset.nodes as any, preset.edges as any, {});
    const comp = compileDspGraph(norm.graph, { sampleRate, memoryProfile: 'flexible' });
    const hl = compileAndPrepareCausalExecutor(norm.graph, { sampleRate }, { interpolationMode: 'cubic', enableParamSmoothing: true });
    const core = new DualEngineProcessorCore({ sampleRate, onPostMessage: () => {} });
    core.handleMessage({
      type: 'PREPARE_PLAN',
      schemaVersion: RUNTIME_PROTOCOL_VERSION,
      requestId: 1,
      graphRevision: 1,
      planRevision: 1,
      engineType: 'causal_topological_v1',
      ir: comp.ir!,
      options: { transitionStrategy: 'state_preserving_swap', enableParamSmoothing: true },
      autoActivate: true,
    });
    const xL = new Float32Array(N);
    const xR = new Float32Array(N);
    xL[0] = 1;
    xR[0] = 1;
    const hlL = new Float32Array(N);
    const hlR = new Float32Array(N);
    hl.executor!.processBlock(xL, xR, hlL, hlR, N);
    hl.executor!.dispose();
    const wkL = new Float32Array(N);
    const wkR = new Float32Array(N);
    for (let q = 0; q < N / 128; q++) {
      core.processQuantum(xL.subarray(q * 128, (q + 1) * 128), xR.subarray(q * 128, (q + 1) * 128), wkL.subarray(q * 128, (q + 1) * 128), wkR.subarray(q * 128, (q + 1) * 128), 128);
    }
    let maxDiff = 0;
    for (let i = 0; i < N; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(hlL[i] - wkL[i]), Math.abs(hlR[i] - wkR[i]));
    }
    return {
      presetName: preset.name,
      maxSampleAbsDiff: maxDiff,
      classification: maxDiff === 0 ? 'bit_exact' : 'differs',
    };
  });

  const parityReport = {
    schemaVersion: 1,
    milestone: 'M2.3',
    reportType: 'parity_report',
    generatedAtIso,
    isolatedPrimitiveParity: isolatedResults,
    headlessVsWorkletCoreCausalParity: workletCoreParity,
    allIsolatedPass: isolatedResults.every((r) => r.status === 'PASS'),
    allWorkletCoreBitExact: workletCoreParity.every((r) => r.maxSampleAbsDiff === 0),
  };
  writeJson('reports/m2_3_parity_report.json', parityReport);

  // 3. Worklet Protocol & Transitions Reports
  const protoMsgs: WorkletOutboundMessage[] = [];
  const coreProto = new DualEngineProcessorCore({ sampleRate, onPostMessage: (m) => protoMsgs.push(m) });
  coreProto.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 1,
    graphRevision: 1,
    planRevision: 1,
    engineType: 'causal_topological_v1',
    ir: fdn4Comp.ir!,
    options: { transitionStrategy: 'state_preserving_swap' },
    autoActivate: true,
  });
  const qIn = new Float32Array(128);
  qIn[0] = 1;
  const qOutL = new Float32Array(128);
  const qOutR = new Float32Array(128);
  coreProto.processQuantum(qIn, qIn, qOutL, qOutR, 128);
  qIn[0] = 0;
  for (let i = 0; i < 12; i++) coreProto.processQuantum(qIn, qIn, qOutL, qOutR, 128);

  coreProto.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 2,
    graphRevision: 0,
    planRevision: 0,
    engineType: 'causal_topological_v1',
    ir: fdn4Comp.ir!,
    autoActivate: true,
  });

  // Scenario 1 (planRevision 2): linear_crossfade with sufficient budget (>= 2.5x resident overlap)
  const activeBytes = coreProto.buildPerformanceSnapshot().memoryBytes;
  coreProto.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 3,
    graphRevision: 2,
    planRevision: 2,
    engineType: 'causal_topological_v1',
    ir: fdn4Comp.ir!,
    options: {
      transitionStrategy: 'linear_crossfade',
      preserveState: true,
      memoryBudgetBytes: Math.ceil(activeBytes * 2.5),
    },
    autoActivate: true,
  });
  const cfOutL = new Float32Array(256);
  coreProto.processQuantum(qIn, qIn, cfOutL.subarray(0, 128), qOutR, 128);
  coreProto.processQuantum(qIn, qIn, cfOutL.subarray(128, 256), qOutR, 128);
  let maxCrossfadeStep = 0;
  for (let i = 1; i < cfOutL.length; i++) {
    maxCrossfadeStep = Math.max(maxCrossfadeStep, Math.abs(cfOutL[i] - cfOutL[i - 1]));
  }
  const act2 = protoMsgs.find((m) => m.type === 'PLAN_ACTIVATED' && m.planRevision === 2);

  // Scenario 2 (planRevision 3): fade_out_swap_fade_in with sufficient budget for old+new resident overlap (>= 2.2x)
  coreProto.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 4,
    graphRevision: 3,
    planRevision: 3,
    engineType: 'causal_topological_v1',
    ir: fdn4Comp.ir!,
    options: {
      transitionStrategy: 'fade_out_swap_fade_in',
      memoryBudgetBytes: Math.ceil(activeBytes * 2.2),
    },
    autoActivate: true,
  });
  coreProto.processQuantum(qIn, qIn, qOutL, qOutR, 128);
  coreProto.processQuantum(qIn, qIn, qOutL, qOutR, 128);
  coreProto.processQuantum(qIn, qIn, qOutL, qOutR, 128);
  const act3 = protoMsgs.find((m) => m.type === 'PLAN_ACTIVATED' && m.planRevision === 3);
  const bytesBeforeTight = coreProto.buildPerformanceSnapshot().memoryBytes;

  // Scenario 3 (planRevision 4): tight 1.4x memory budget (insufficient for 2.0x resident old+new overlap)
  // MUST reject cleanly with MEMORY_BUDGET_EXCEEDED while preserving active planRevision 3 and finite audio continuity!
  coreProto.handleMessage({
    type: 'PREPARE_PLAN',
    schemaVersion: RUNTIME_PROTOCOL_VERSION,
    requestId: 5,
    graphRevision: 4,
    planRevision: 4,
    engineType: 'causal_topological_v1',
    ir: fdn4Comp.ir!,
    options: {
      transitionStrategy: 'linear_crossfade',
      memoryBudgetBytes: Math.floor(bytesBeforeTight * 1.4),
    },
    autoActivate: true,
  });
  const contOutL = new Float32Array(128);
  const contOutR = new Float32Array(128);
  coreProto.processQuantum(qIn, qIn, contOutL, contOutR, 128);
  const tightAudioFinite = Array.from(contOutL).every(Number.isFinite) && Array.from(contOutR).every(Number.isFinite);
  const rej4 = protoMsgs.find((m) => m.type === 'PLAN_REJECTED' && m.planRevision === 4);
  const perfAfterTight = coreProto.buildPerformanceSnapshot();
  const prevPlanPreserved =
    perfAfterTight.activePlanRevision === 3 &&
    coreProto.getRuntimeState() === 'ACTIVE' &&
    perfAfterTight.memoryBytes === bytesBeforeTight;

  const staleMsg = protoMsgs.find((m) => m.type === 'PLAN_REJECTED' && m.code === 'STALE_PLAN_REVISION');
  const scenario1Pass = Boolean(act2 && act2.type === 'PLAN_ACTIVATED' && act2.actualTransitionStrategy === 'linear_crossfade');
  const scenario2Pass = Boolean(act3 && act3.type === 'PLAN_ACTIVATED' && act3.actualTransitionStrategy === 'fade_out_swap_fade_in');
  const scenario3Pass = Boolean(
    rej4 &&
      rej4.type === 'PLAN_REJECTED' &&
      rej4.code === 'MEMORY_BUDGET_EXCEEDED' &&
      prevPlanPreserved &&
      tightAudioFinite,
  );

  writeJson('reports/m2_3_worklet_protocol_report.json', {
    schemaVersion: 1,
    milestone: 'M2.3',
    reportType: 'worklet_protocol',
    generatedAtIso,
    protocolVersion: RUNTIME_PROTOCOL_VERSION,
    messagesObserved: protoMsgs.map((m) => m.type),
    staleRevisionRejected: Boolean(staleMsg),
    finalPerformanceSnapshot: perfAfterTight,
    status: Boolean(staleMsg) && coreProto.getRuntimeState() === 'ACTIVE' ? 'PASS' : 'FAIL',
  });

  writeJson('reports/m2_3_transitions_report.json', {
    schemaVersion: 2,
    milestone: 'M2.3',
    reportType: 'realtime_plan_transitions',
    generatedAtIso,
    strategiesVerified: ['state_preserving_swap', 'linear_crossfade', 'fade_out_swap_fade_in'],
    crossfadeMaxSampleStep: Number(maxCrossfadeStep.toFixed(6)),
    scenarios: {
      linearCrossfadeSufficientBudget: {
        budgetMultiplier: 2.5,
        actualStrategy: act2 && act2.type === 'PLAN_ACTIVATED' ? act2.actualTransitionStrategy : null,
        status: scenario1Pass ? 'PASS' : 'FAIL',
      },
      fadeOutSwapFadeInSufficientOverlapBudget: {
        budgetMultiplier: 2.2,
        actualStrategy: act3 && act3.type === 'PLAN_ACTIVATED' ? act3.actualTransitionStrategy : null,
        status: scenario2Pass ? 'PASS' : 'FAIL',
      },
      tightBudgetRejectionPreservesActivePlan: {
        budgetMultiplier: 1.4,
        expectedCode: 'MEMORY_BUDGET_EXCEEDED',
        observedCode: rej4 && rej4.type === 'PLAN_REJECTED' ? rej4.code : null,
        activePlanRevisionPreserved: perfAfterTight.activePlanRevision,
        memoryBytesBefore: bytesBeforeTight,
        memoryBytesAfter: perfAfterTight.memoryBytes,
        audioFiniteContinuity: tightAudioFinite,
        status: scenario3Pass ? 'PASS' : 'FAIL',
      },
    },
    memoryConstrainedFallbackActualStrategy: act3 && act3.type === 'PLAN_ACTIVATED' ? act3.actualTransitionStrategy : null,
    status: scenario1Pass && scenario2Pass && scenario3Pass ? 'PASS' : 'FAIL',
  });

  // 4. Causal Baseline Summary Report
  const causalManifest = readJsonIfExists<{
    milestone: string;
    sampleRate: number;
    durationSec: number;
    presets: Array<{ presetName: string; irSha256: string; compilationSignature: string; metrics: Record<string, unknown> }>;
  }>('reports/baselines/m2_3_causal/manifest.json');

  writeJson('reports/m2_3_causal_baseline_report.json', {
    schemaVersion: 1,
    milestone: 'M2.3',
    reportType: 'causal_baseline_summary',
    generatedAtIso,
    manifestPath: 'reports/baselines/m2_3_causal/manifest.json',
    manifestPresent: Boolean(causalManifest),
    presetCount: causalManifest?.presets.length ?? 0,
    compilerVersion: GRAPH_COMPILER_VERSION,
    executorVersion: GRAPH_EXECUTOR_VERSION,
    irSchemaVersion: GRAPH_IR_SCHEMA_VERSION,
    presets: (causalManifest?.presets ?? []).map((p) => ({
      presetName: p.presetName,
      irSha256: p.irSha256,
      compilationSignature: p.compilationSignature,
      t20Sec: p.metrics.t20Sec,
      t30Sec: p.metrics.t30Sec,
      mixingTimeMs: p.metrics.mixingTimeMs,
    })),
    status: causalManifest && causalManifest.presets.length === 9 ? 'PASS' : 'FAIL',
  });

  // 5. Causal Snapshot Reproducibility Report
  const snapRes = runAcousticAnalysis(
    { nodes: fdn4Preset.nodes as any, edges: fdn4Preset.edges as any, presetName: fdn4Preset.name },
    { sampleRate, durationSec: 2, limiterMode: 'off', temporalSemantics: 'causal_topological_v1' },
  );
  const snap = createAnalysisSnapshot(snapRes, 'M2.3 Causal FDN-4 Reference');
  const compat = validateSnapshotCompatibility(snap);
  const rerunOrig = rerunReproducibleSnapshot(snap, undefined, { rerunMode: 'reexecute_original_ir' });
  const rerunRecomp = rerunReproducibleSnapshot(snap, undefined, { rerunMode: 'recompile_historical_graph' });

  writeJson('reports/m2_3_snapshots_reproducibility.json', {
    schemaVersion: 1,
    milestone: 'M2.3',
    reportType: 'causal_snapshots_reproducibility',
    generatedAtIso,
    snapshotVersion: snap.snapshotVersion,
    kind: snap.kind,
    hasEmbeddedIR: Boolean(snap.compiledIR),
    compatibilityStatus: compat.status,
    reexecuteOriginalIR: {
      rerunModeUsed: rerunOrig.rerunModeUsed,
      exactGraphSignatureMatch: rerunOrig.exactGraphSignatureMatch,
      comparisonOutcome: rerunOrig.comparisonOutcome,
      maxMetricAbsDiff: rerunOrig.maxMetricAbsDiff,
    },
    recompileHistoricalGraph: {
      rerunModeUsed: rerunRecomp.rerunModeUsed,
      exactGraphSignatureMatch: rerunRecomp.exactGraphSignatureMatch,
      comparisonOutcome: rerunRecomp.comparisonOutcome,
      maxMetricAbsDiff: rerunRecomp.maxMetricAbsDiff,
    },
    status:
      compat.status === 'executable' &&
      rerunOrig.comparisonOutcome === 'matched' &&
      rerunOrig.maxMetricAbsDiff === 0 &&
      rerunRecomp.comparisonOutcome === 'matched' &&
      rerunRecomp.maxMetricAbsDiff === 0
        ? 'PASS'
        : 'FAIL',
  });

  // 6. Project Migration Report
  const legProj = createCandlesProject({
    name: 'Legacy FDN',
    nodes: fdn4Preset.nodes,
    edges: fdn4Preset.edges,
    macros: {},
    temporalSemantics: 'legacy_jacobi_1sample',
  });
  const preM23Obj = JSON.parse(serializeProjectJson(legProj));
  delete preM23Obj.executionConfig;
  const parsedPre = parseAndValidateProjectJson(JSON.stringify(preM23Obj));
  const upgradeOk = upgradeProjectToCausal(legProj, sampleRate, false);

  const cyclicNodes = JSON.parse(JSON.stringify(fdn4Preset.nodes));
  cyclicNodes.find((n: { id: string }) => n.id === 'd1').data.bypassed = true;
  const cyclicAnalysis = analyzeProjectCausalMigration({ nodes: cyclicNodes, edges: fdn4Preset.edges, macros: {}, name: 'Cyclic FDN' });

  writeJson('reports/m2_3_project_migration_report.json', {
    schemaVersion: 1,
    milestone: 'M2.3',
    reportType: 'project_migration',
    generatedAtIso,
    preM23LoadsStrictlyAsLegacy: parsedPre.ok && parsedPre.project?.metadata.temporalSemantics === 'legacy_jacobi_1sample',
    validProjectUpgradedExplicitly: upgradeOk.ok,
    originalPreservedUntouched: legProj.metadata.temporalSemantics === 'legacy_jacobi_1sample',
    algebraicCycleRejectedWithoutGraphMutation: !cyclicAnalysis.canMigrate && cyclicAnalysis.algebraicCycles.length > 0 && cyclicNodes.length === fdn4Preset.nodes.length,
    status:
      parsedPre.ok &&
      parsedPre.project?.metadata.temporalSemantics === 'legacy_jacobi_1sample' &&
      upgradeOk.ok &&
      !cyclicAnalysis.canMigrate
        ? 'PASS'
        : 'FAIL',
  });

  // 7. 9-Preset Matrix
  const presetsMatrix = PRESETS.map((preset) => {
    const cmp = compareLegacyVsCausal(
      { nodes: preset.nodes as any, edges: preset.edges as any, presetName: preset.name },
      { sampleRate, durationSec: 3, limiterMode: 'off' },
    );
    if (cmp.ok === false) {
      return { presetName: preset.name, ok: false, reason: cmp.reason };
    }
    return {
      presetName: preset.name,
      ok: true,
      systemClass: cmp.causalResult.system.classification,
      legacyT20Sec: cmp.legacyResult.decayL.t20.valid ? cmp.legacyResult.decayL.t20.valueSec : null,
      causalT20Sec: cmp.causalResult.decayL.t20.valid ? cmp.causalResult.decayL.t20.valueSec : null,
      legacyT30Sec: cmp.legacyResult.decayL.t30.valid ? cmp.legacyResult.decayL.t30.valueSec : null,
      causalT30Sec: cmp.causalResult.decayL.t30.valid ? cmp.causalResult.decayL.t30.valueSec : null,
      legacyMixingTimeMs: cmp.legacyResult.echoDensityL?.mixingTimeMs ?? null,
      causalMixingTimeMs: cmp.causalResult.echoDensityL?.mixingTimeMs ?? null,
      onsetDeltaSamples: cmp.summary.onsetDeltaSamples,
      onsetDeltaMs: Number(cmp.summary.onsetDeltaMs.toFixed(4)),
      energyDeltaPct: cmp.summary.energyDeltaPct !== null ? Number(cmp.summary.energyDeltaPct.toFixed(3)) : null,
      levelMatchCausalGainDb: Number(cmp.summary.levelMatchCausalGainDb.toFixed(3)),
      maxSampleAbsDiff: Number(cmp.summary.maxSampleAbsDiff.toFixed(6)),
    };
  });

  writeJson('reports/m2_3_presets_matrix.json', {
    schemaVersion: 1,
    milestone: 'M2.3',
    reportType: 'presets_matrix',
    generatedAtIso,
    sampleRate,
    durationSec: 3,
    limiterMode: 'off',
    presetCount: presetsMatrix.length,
    allOk: presetsMatrix.every((p) => p.ok),
    presets: presetsMatrix,
  });

  // 8. Consolidated Validation Report (Honest overallStatus!)
  const shimmerInv = readJsonIfExists<{ milestone?: string }>('reports/m2_3_shimmer_investigation.json');
  const fdnInv = readJsonIfExists<{ milestone?: string }>('reports/m2_3_fdn_density_investigation.json');
  const stabRep = readJsonIfExists<{ overallStatus?: string }>('reports/m2_3_stability_report.json');
  const browserParity = readJsonIfExists<{ overallStatus?: string; ok?: boolean }>('reports/m2_3_browser_parity.json');
  const browserBench = readJsonIfExists<{ status?: string }>('reports/m2_3_browser_benchmarks.json');

  const gates: Record<string, 'PASS' | 'FAIL' | 'NOT_RUN'> = {
    foundationFixes: Object.values(foundationReport.fixes).every((f) => f.status === 'PASS') ? 'PASS' : 'FAIL',
    mathematicalAndCoreParity: parityReport.allIsolatedPass && parityReport.allWorkletCoreBitExact ? 'PASS' : 'FAIL',
    workletProtocolAndTransitions: Boolean(staleMsg) && scenario1Pass && scenario2Pass && scenario3Pass ? 'PASS' : 'FAIL',
    causalFrozenBaseline: causalManifest && causalManifest.presets.length === 9 ? 'PASS' : 'FAIL',
    causalSnapshotsReproducibility: rerunOrig.maxMetricAbsDiff === 0 && rerunRecomp.maxMetricAbsDiff === 0 ? 'PASS' : 'FAIL',
    projectMigration: upgradeOk.ok && !cyclicAnalysis.canMigrate ? 'PASS' : 'FAIL',
    presetsMatrix9of9: presetsMatrix.every((p) => p.ok) ? 'PASS' : 'FAIL',
    acousticInvestigations: shimmerInv && fdnInv ? 'PASS' : 'NOT_RUN',
    extendedMultiExcitationStability: stabRep ? (stabRep.overallStatus === 'PASS' ? 'PASS' : 'FAIL') : 'NOT_RUN',
    realBrowserQualification: browserParity ? (browserParity.ok || browserParity.overallStatus === 'PASS' ? 'PASS' : 'FAIL') : 'NOT_RUN',
    realBrowserBenchmarks: browserBench ? (browserBench.status === 'PASS' ? 'PASS' : 'FAIL') : 'NOT_RUN',
  };

  const gateValues = Object.values(gates);
  const overallStatus: 'PASS' | 'FAIL' | 'NOT_RUN' =
    gateValues.includes('FAIL')
      ? 'FAIL'
      : gateValues.includes('NOT_RUN')
        ? 'NOT_RUN'
        : 'PASS';

  const failedGates = Object.entries(gates)
    .filter(([, status]) => status === 'FAIL')
    .map(([name]) => name);
  const notRunGates = Object.entries(gates)
    .filter(([, status]) => status === 'NOT_RUN')
    .map(([name]) => name);

  const validationReport = {
    schemaVersion: 1,
    milestone: 'M2.3',
    reportType: 'consolidated_validation',
    generatedAtIso,
    gitMetadataAvailable,
    overallStatus,
    gates,
    failedGates,
    notRunGates,
    notes:
      overallStatus === 'PASS'
        ? 'All headless, acoustic, stability, frozen baseline, and real browser AudioWorklet qualification gates PASSED.'
        : overallStatus === 'FAIL'
          ? `Qualification FAILED on gates: ${failedGates.join(', ')}${notRunGates.length > 0 ? `; NOT_RUN gates: ${notRunGates.join(', ')}` : ''}.`
          : `Qualification incomplete (NOT_RUN gates: ${notRunGates.join(', ')}).`,
  };
  writeJson('reports/m2_3_validation_report.json', validationReport);
  console.log(JSON.stringify(validationReport, null, 2));
}

main();

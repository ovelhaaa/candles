/**
 * Candles M2.2 — Comprehensive Qualification Report Generator (`npm run report:m2-2`)
 *
 * Executes real headless compilation, causal execution, offline acoustic analysis,
 * legacy-vs-causal comparison, extended stability checks, memory layout accounting,
 * benchmarks, and non-destructive legacy golden baseline verification to generate
 * all 13 mandatory M2.2 JSON reports under `reports/` plus provisional causal
 * baseline metadata under `reports/baselines/m2_2_causal/manifest.json`.
 *
 * Strictly READ-ONLY against `reports/baselines/m1_3_1/`.
 * Never fabricates git commits, browser results, or metrics.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {
  compileDspGraph,
  compileVisualGraph,
  deserializeAndValidateGraphIR,
  GRAPH_COMPILER_VERSION,
  GRAPH_EXECUTOR_VERSION,
  GRAPH_IR_SCHEMA_VERSION,
  serializeGraphIR,
  validateGraphIR,
  validateGraphIRForExecution,
} from '../src/dsp/compiler';
import {
  compileVisualAndPrepareCausalExecutor,
  createCausalExecutor,
} from '../src/dsp/executor';
import { exportAnalysisWav, runAcousticAnalysis } from '../src/dsp/analysis';
import { PRIMITIVE_SPECS } from '../src/dsp/contract/primitives';
import { DspNodeType, MacroDefLike } from '../src/dsp/contract/types';
import { MemoryProfile } from '../src/dsp/memory/bufferPolicy';
import { normalizeDspGraph } from '../src/dsp/graph/normalizeGraph';
import { NODE_TYPES } from '../src/config/nodeTypes';
import { PRESETS } from '../src/config/presets';
import { verifyGoldenBaseline } from './baseline-verify';
import { runExecutorBenchmarks } from './benchmark-executor';

const REFERENCE_BASELINE_COMMIT = 'd0fd48b99a2217cc250809fec6e155f670ede208';
const REPORTS_DIR = path.resolve(process.cwd(), 'reports');

function writeJson(filePath: string, data: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function sha256Hex(buf: Uint8Array | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function round(v: number | null | undefined, digits = 6): number | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const m = Math.pow(10, digits);
  return Math.round(v * m) / m;
}

function makeVisualNode(id: string, type: string, overrides: Record<string, any> = {}, extra: Record<string, any> = {}) {
  const def = (NODE_TYPES as any)[type];
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(overrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return { id, type, position: { x: 0, y: 0 }, data: { ...def, params, ...extra } };
}

function makeVisualEdge(
  id: string,
  source: string,
  target: string,
  sourceHandle = 'out',
  targetHandle = 'in-1',
  sourceChannel = 'both',
  targetChannel = 'both',
) {
  return {
    id,
    source,
    target,
    sourceHandle,
    targetHandle,
    data: { sourceChannel, targetChannel },
  };
}

function findFirstNonZero(buf: Float32Array, eps = 1e-7): number | null {
  for (let i = 0; i < buf.length; i++) {
    if (Math.abs(buf[i]) > eps) return i;
  }
  return null;
}

function checkGitAvailable(): boolean {
  return fs.existsSync(path.resolve(process.cwd(), '.git'));
}

// ============================================================================
// 1. m2_2_ir_qualification.json
// ============================================================================
function generateIrQualificationReport() {
  const perturbed4 = [
    [0.5 + 1e-7, 0.5, 0.5, 0.5],
    [0.5, -0.5, 0.5, -0.5],
    [0.5, 0.5, -0.5, -0.5],
    [0.5, -0.5, -0.5, 0.5],
  ];
  const nodes = [
    makeVisualNode('in', 'audioIn'),
    makeVisualNode('lfo', 'lfo', { rate: 2, depth: 3 }),
    makeVisualNode('d', 'delay', { delayMs: 10, feedback: 0.3 }),
    makeVisualNode('f4', 'fdn4', { matrix: perturbed4, decay: 0.7 }),
    makeVisualNode('m', 'math', { expression: 'a * 0.5 + sin(b) * 0.25' }),
    makeVisualNode('out', 'audioOut', { limiter: 0 }),
  ];
  const edges = [
    makeVisualEdge('e1', 'in', 'd', 'out', 'in-1'),
    makeVisualEdge('e2', 'lfo', 'd', 'out', 'param-delayMs'),
    makeVisualEdge('e3', 'd', 'f4', 'out', 'in-1'),
    makeVisualEdge('e4', 'f4', 'm', 'out-1', 'in-1'),
    makeVisualEdge('e5', 'm', 'out', 'out', 'in'),
  ];

  const compiled = compileVisualGraph(nodes, edges, {}, { sampleRate: 48000 });
  if (!compiled.ok || !compiled.ir) throw new Error('IR qualification graph failed to compile');
  const ir = compiled.ir;
  const serialized = serializeGraphIR(ir);
  const deser = deserializeAndValidateGraphIR(serialized);

  // Check v1 rejection + tampered hash + bad AST
  const v1 = JSON.parse(serialized);
  v1.irSchemaVersion = 1;
  const v1Res = validateGraphIR(v1);

  const forged = JSON.parse(serialized);
  forged.signatures.integrityHashSha256 = '0'.repeat(64);
  const forgedRes = validateGraphIRForExecution(forged);

  const badAst = JSON.parse(serialized);
  const exprSlot = badAst.parameterSlots.find((p: any) => p.value?.kind === 'expression');
  exprSlot.value.compiledAst = { type: 'call', fn: 'eval', args: [{ type: 'var', name: 'a' }] };
  const badAstRes = validateGraphIRForExecution(badAst);

  // Conservative causality check on allpass g=0 loop
  const loopNodes = [
    makeVisualNode('in', 'audioIn'),
    makeVisualNode('mix', 'mixer', { gain1: 1, gain2: 0.5, gain3: 0, gain4: 0, masterGain: 1 }),
    makeVisualNode('ap', 'allpass', { delayMs: 2.0, gain: 0.0 }),
    makeVisualNode('out', 'audioOut'),
  ];
  const loopEdges = [
    makeVisualEdge('l1', 'in', 'mix', 'out', 'in-1'),
    makeVisualEdge('l2', 'mix', 'ap', 'out', 'in-1'),
    makeVisualEdge('l3', 'ap', 'mix', 'out', 'in-2'),
    makeVisualEdge('l4', 'mix', 'out', 'out', 'in'),
  ];
  const exactLoop = compileVisualGraph(loopNodes, loopEdges, {}, { sampleRate: 48000, conservativeCausality: false });
  const consLoop = compileVisualGraph(loopNodes, loopEdges, {}, { sampleRate: 48000, conservativeCausality: true });

  const f4MatSlot = ir.parameterSlots.find((p) => p.nodeId === 'f4' && p.paramName === 'matrix');
  const readOp = ir.operations.find((o) => o.nodeId === 'd' && o.kind === 'READ_STATE');
  const delaySlot = ir.parameterSlots.find((p) => p.nodeId === 'd' && p.paramName === 'delayMs');

  const report = {
    schemaVersion: 1,
    milestone: 'M2.2',
    reportName: 'm2_2_ir_qualification',
    generatedAt: new Date().toISOString(),
    versions: {
      irSchemaVersion: GRAPH_IR_SCHEMA_VERSION,
      compilerVersion: GRAPH_COMPILER_VERSION,
      executorVersion: GRAPH_EXECUTOR_VERSION,
    },
    overallStatus:
      deser.ok &&
      !v1Res.ok &&
      !forgedRes.ok &&
      !badAstRes.ok &&
      exactLoop.ok &&
      !consLoop.ok
        ? 'PASS'
        : 'FAIL',
    checks: {
      schemaVersionIs2: ir.irSchemaVersion === 2,
      fullMatrixCoefficientsPreserved:
        f4MatSlot?.value.kind === 'matrix' &&
        f4MatSlot.value.coefficients.length === 16 &&
        f4MatSlot.value.coefficients[0] === 0.5 + 1e-7 &&
        f4MatSlot.value.matrixKind === 'generic',
      mathSafeAstCompiledAndPreserved:
        deser.ir?.parameterSlots.some((p) => p.value.kind === 'expression' && Boolean(p.value.compiledAst)) ?? false,
      roundTripIntegrityHashExact:
        deser.ok && deser.ir?.signatures.integrityHashSha256 === ir.signatures.integrityHashSha256,
      perPhaseCvBindingVerified: Boolean(readOp && delaySlot && readOp.parameterSlotIds.includes(delaySlot.id) && delaySlot.cvSignalSlotId),
      legacyV1RejectedWithUnsupportedVersion:
        !v1Res.ok && v1Res.diagnostics.some((d) => d.code === 'UNSUPPORTED_IR_VERSION'),
      forgedIntegrityHashRejected: !forgedRes.ok,
      unsafeAstInjectionRejected: !badAstRes.ok,
      conservativeCausalityExactCompilesWithAssumptions:
        exactLoop.ok && (exactLoop.ir?.causalityAssumptions.length ?? 0) > 0,
      conservativeCausalityModeRejectsAlgebraicCycle:
        !consLoop.ok && consLoop.diagnostics.some((d) => d.code === 'ALGEBRAIC_CYCLE'),
    },
  };
  writeJson(path.join(REPORTS_DIR, 'm2_2_ir_qualification.json'), report);
  return report;
}

// ============================================================================
// 2. m2_2_temporal_validation.json
// ============================================================================
function generateTemporalValidationReport() {
  const sr = 48000;

  function impulseRun(nodes: any[], edges: any[], n = 512, sampleRate = sr) {
    const built = compileVisualAndPrepareCausalExecutor(
      nodes,
      edges,
      {},
      { sampleRate },
      { enableParamSmoothing: false },
    );
    if (!built.ok || !built.executor) throw new Error('Temporal fixture compile/prepare failed');
    const inL = new Float32Array(n);
    const inR = new Float32Array(n);
    inL[0] = 1;
    inR[0] = 1;
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    built.executor.processBlock(inL, inR, outL, outR, n);
    return { outL, outR, ir: built.compileResult.ir! };
  }

  // Fixture A: Direct pass-through -> sample 0
  const fixA = impulseRun(
    [makeVisualNode('in', 'audioIn'), makeVisualNode('out', 'audioOut', { limiter: 0 })],
    [makeVisualEdge('e1', 'in', 'out', 'out', 'in')],
    64,
  );

  // Fixture B: 10-node cascade -> sample 0
  const fixBNodes: any[] = [makeVisualNode('in', 'audioIn')];
  const fixBEdges: any[] = [];
  let prev = 'in';
  for (let i = 0; i < 10; i++) {
    const id = `m${i}`;
    fixBNodes.push(makeVisualNode(id, 'mixer', { gain1: 1, gain2: 0, gain3: 0, gain4: 0, masterGain: 1 }));
    fixBEdges.push(makeVisualEdge(`eb${i}`, prev, id, 'out', 'in-1'));
    prev = id;
  }
  fixBNodes.push(makeVisualNode('out', 'audioOut', { limiter: 0 }));
  fixBEdges.push(makeVisualEdge('eb_end', prev, 'out', 'out', 'in'));
  const fixB = impulseRun(fixBNodes, fixBEdges, 64);

  // Fixture C (M1.3.1-N Fixture 1): Parallel 1-hop vs 3-hop paths align at sample 0
  const fixC = impulseRun(
    [
      makeVisualNode('in', 'audioIn'),
      makeVisualNode('p1', 'mixer', { gain1: 1, gain2: 0, gain3: 0, gain4: 0, masterGain: 1 }),
      makeVisualNode('p2', 'mixer', { gain1: 1, gain2: 0, gain3: 0, gain4: 0, masterGain: 1 }),
      makeVisualNode('sum', 'mixer', { gain1: 0.5, gain2: 0.5, gain3: 0, gain4: 0, masterGain: 1 }),
      makeVisualNode('out', 'audioOut', { limiter: 0 }),
    ],
    [
      makeVisualEdge('c1', 'in', 'sum', 'out', 'in-1'),
      makeVisualEdge('c2', 'in', 'p1', 'out', 'in-1'),
      makeVisualEdge('c3', 'p1', 'p2', 'out', 'in-1'),
      makeVisualEdge('c4', 'p2', 'sum', 'out', 'in-2'),
      makeVisualEdge('c5', 'sum', 'out', 'out', 'in'),
    ],
    64,
  );

  // Fixture D (M1.3.1-N Fixture 2): Delay 2.0ms = 96 samples @ 48 kHz
  const fixD = impulseRun(
    [
      makeVisualNode('in', 'audioIn'),
      makeVisualNode('d', 'delay', { delayMs: 2.0, feedback: 0, damping: 0 }),
      makeVisualNode('out', 'audioOut', { limiter: 0 }),
    ],
    [makeVisualEdge('d1', 'in', 'd', 'out', 'in-1'), makeVisualEdge('d2', 'd', 'out', 'out', 'in')],
    256,
  );

  // Fixture E: Schroeder Allpass (2.0ms = 96 samples, g = 0.5)
  const fixE = impulseRun(
    [
      makeVisualNode('in', 'audioIn'),
      makeVisualNode('ap', 'allpass', { delayMs: 2.0, gain: 0.5 }),
      makeVisualNode('out', 'audioOut', { limiter: 0 }),
    ],
    [makeVisualEdge('ap1', 'in', 'ap', 'out', 'in-1'), makeVisualEdge('ap2', 'ap', 'out', 'out', 'in')],
    300,
  );

  // Fixture G (M1.3.1-N Fixture 3): External causal feedback loop period = exact D (96 samples)
  const fixG = impulseRun(
    [
      makeVisualNode('in', 'audioIn'),
      makeVisualNode('mix', 'mixer', { gain1: 1, gain2: 0.5, gain3: 0, gain4: 0, masterGain: 1 }),
      makeVisualNode('d', 'delay', { delayMs: 2.0, feedback: 0, damping: 0 }),
      makeVisualNode('out', 'audioOut', { limiter: 0 }),
    ],
    [
      makeVisualEdge('g1', 'in', 'mix', 'out', 'in-1'),
      makeVisualEdge('g2', 'mix', 'd', 'out', 'in-1'),
      makeVisualEdge('g3', 'd', 'mix', 'out', 'in-2'),
      makeVisualEdge('g4', 'mix', 'out', 'out', 'in'),
    ],
    400,
  );

  // Block-size invariance on Schroeder preset across [1, 16, 32, 64, 128, 256]
  const schroeder = PRESETS[0];
  const blockSizes = [1, 16, 32, 64, 128, 256];
  const totalLen = 2048;
  const refBuilt = compileVisualAndPrepareCausalExecutor(
    schroeder.nodes as any,
    schroeder.edges as any,
    {},
    { sampleRate: sr },
    { enableParamSmoothing: false },
  );
  const impL = new Float32Array(totalLen);
  const impR = new Float32Array(totalLen);
  impL[0] = 1;
  impR[0] = 0.7;
  const refOutL = new Float32Array(totalLen);
  const refOutR = new Float32Array(totalLen);
  refBuilt.executor!.processBlock(impL, impR, refOutL, refOutR, totalLen);

  let worstBlockDiff = 0;
  for (const bs of blockSizes) {
    const bExec = compileVisualAndPrepareCausalExecutor(
      schroeder.nodes as any,
      schroeder.edges as any,
      {},
      { sampleRate: sr },
      { enableParamSmoothing: false },
    ).executor!;
    const outL = new Float32Array(totalLen);
    const outR = new Float32Array(totalLen);
    for (let pos = 0; pos < totalLen; pos += bs) {
      const len = Math.min(bs, totalLen - pos);
      const sL = new Float32Array(len);
      const sR = new Float32Array(len);
      bExec.processBlock(impL.subarray(pos, pos + len), impR.subarray(pos, pos + len), sL, sR, len);
      outL.set(sL, pos);
      outR.set(sR, pos);
    }
    for (let i = 0; i < totalLen; i++) {
      worstBlockDiff = Math.max(worstBlockDiff, Math.abs(outL[i] - refOutL[i]), Math.abs(outR[i] - refOutR[i]));
    }
  }

  // Sample-rate scaling check (10ms delay -> 441 / 480 / 960 samples)
  const srChecks = [44100, 48000, 96000].map((rate) => {
    const expected = Math.round((10.0 / 1000) * rate);
    const res = impulseRun(
      [
        makeVisualNode('in', 'audioIn'),
        makeVisualNode('d', 'delay', { delayMs: 10.0, feedback: 0 }),
        makeVisualNode('out', 'audioOut', { limiter: 0 }),
      ],
      [makeVisualEdge('s1', 'in', 'd'), makeVisualEdge('s2', 'd', 'out', 'out', 'in')],
      expected + 32,
      rate,
    );
    const actual = findFirstNonZero(res.outL);
    return { sampleRate: rate, delayMs: 10.0, expectedSample: expected, actualSample: actual, exact: actual === expected };
  });

  const report = {
    schemaVersion: 1,
    milestone: 'M2.2',
    reportName: 'm2_2_temporal_validation',
    generatedAt: new Date().toISOString(),
    overallStatus:
      findFirstNonZero(fixA.outL) === 0 &&
      findFirstNonZero(fixB.outL) === 0 &&
      Math.abs(fixC.outL[0] - 1.0) < 1e-6 &&
      findFirstNonZero(fixD.outL) === 96 &&
      Math.abs(fixE.outL[0] + 0.5) < 1e-6 &&
      Math.abs(fixE.outL[96] - 0.75) < 1e-6 &&
      Math.abs(fixG.outL[96] - 0.5) < 1e-6 &&
      Math.abs(fixG.outL[192] - 0.25) < 1e-6 &&
      worstBlockDiff === 0 &&
      srChecks.every((c) => c.exact)
        ? 'PASS'
        : 'FAIL',
    fixtures: {
      fixtureA_directPassthrough: { expectedSample: 0, actualSample: findFirstNonZero(fixA.outL), y0: round(fixA.outL[0]) },
      fixtureB_10NodeCascade: { expectedSample: 0, actualSample: findFirstNonZero(fixB.outL), y0: round(fixB.outL[0]) },
      fixtureC_parallel1HopVs3Hop: {
        expectedY0: 1.0,
        actualY0: round(fixC.outL[0]),
        zeroCombSplit: Math.abs(fixC.outL[0] - 1.0) < 1e-6 && Math.abs(fixC.outL[1]) < 1e-7 && Math.abs(fixC.outL[2]) < 1e-7,
      },
      fixtureD_explicitDelay2msAt48kHz: { expectedSample: 96, actualSample: findFirstNonZero(fixD.outL), y96: round(fixD.outL[96]) },
      fixtureE_schroederAllpass: {
        y0Expected: -0.5,
        y0Actual: round(fixE.outL[0]),
        y96Expected: 0.75,
        y96Actual: round(fixE.outL[96]),
        y192Expected: 0.375,
        y192Actual: round(fixE.outL[192]),
      },
      fixtureG_externalFeedbackPeriod: {
        expectedPeriodSamples: 96,
        y0: round(fixG.outL[0]),
        y96: round(fixG.outL[96]),
        y192: round(fixG.outL[192]),
        y288: round(fixG.outL[288]),
      },
    },
    invariance: {
      blockSizesTested: blockSizes,
      blockSizeMaxAbsDiff: worstBlockDiff,
      blockSizeBitExact: worstBlockDiff === 0,
      sampleRateScaling: srChecks,
    },
  };
  writeJson(path.join(REPORTS_DIR, 'm2_2_temporal_validation.json'), report);
  return report;
}

// ============================================================================
// 3. m2_2_primitive_validation.json
// ============================================================================
function generatePrimitiveValidationReport() {
  const allPrimitives = Object.keys(PRIMITIVE_SPECS) as DspNodeType[];
  const coverage = allPrimitives.map((type) => {
    const spec = PRIMITIVE_SPECS[type];
    const nodes =
      type === 'audioIn'
        ? [makeVisualNode('n', 'audioIn'), makeVisualNode('out', 'audioOut', { limiter: 0 })]
        : type === 'audioOut'
          ? [makeVisualNode('in', 'audioIn'), makeVisualNode('n', 'audioOut', { limiter: 0 })]
          : type === 'audioFile' || type === 'knob' || type === 'lfo'
            ? [makeVisualNode('n', type), makeVisualNode('out', 'audioOut', { limiter: 0 })]
            : type === 'oscilloscope' || type === 'spectrum'
              ? [makeVisualNode('in', 'audioIn'), makeVisualNode('n', type), makeVisualNode('out', 'audioOut', { limiter: 0 })]
              : [makeVisualNode('in', 'audioIn'), makeVisualNode('n', type), makeVisualNode('out', 'audioOut', { limiter: 0 })];

    const edges: any[] = [];
    if (type === 'audioIn') {
      edges.push(makeVisualEdge('e1', 'n', 'out', 'out', 'in'));
    } else if (type === 'audioOut') {
      edges.push(makeVisualEdge('e1', 'in', 'n', 'out', 'in'));
    } else if (type === 'audioFile' || type === 'knob' || type === 'lfo') {
      edges.push(makeVisualEdge('e1', 'n', 'out', 'out', 'in'));
    } else if (type === 'oscilloscope' || type === 'spectrum') {
      edges.push(makeVisualEdge('e1', 'in', 'n', 'out', 'in-1'));
      edges.push(makeVisualEdge('e2', 'in', 'out', 'out', 'in'));
    } else if (type === 'latency') {
      edges.push(makeVisualEdge('e1', 'n', 'out', 'out', 'in'));
      edges.push(makeVisualEdge('e2', 'in', 'n', 'out', 'in-1'));
    } else if (type === 'fdn4' || type === 'fdn8') {
      edges.push(makeVisualEdge('e1', 'in', 'n', 'out', 'in-1'));
      edges.push(makeVisualEdge('e2', 'n', 'out', 'out-1', 'in'));
    } else {
      const inPort = spec.inputs[0]?.id ?? 'in-1';
      const outPort = spec.outputs[0]?.id ?? 'out';
      edges.push(makeVisualEdge('e1', 'in', 'n', 'out', inPort));
      edges.push(makeVisualEdge('e2', 'n', 'out', outPort, 'in'));
    }

    const built = compileVisualAndPrepareCausalExecutor(
      nodes,
      edges,
      {},
      { sampleRate: 48000 },
      { diagnosticMode: true, enableParamSmoothing: false },
    );
    let executedFinite = false;
    let faultCount = 0;
    if (built.ok && built.executor) {
      const inL = new Float32Array(128);
      const inR = new Float32Array(128);
      inL[0] = 1;
      inR[0] = 0.5;
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      built.executor.processBlock(inL, inR, outL, outR, 128);
      executedFinite = outL.every(Number.isFinite) && outR.every(Number.isFinite);
      const diag = built.executor.getDiagnostics();
      // Expected MISSING_AUDIO_ASSET on audioFile without loaded clip is intentional
      faultCount =
        type === 'audioFile'
          ? diag.faults.filter((f) => f.code !== 'MISSING_AUDIO_ASSET').length
          : diag.faultCount;
    }

    return {
      primitive: type,
      category: spec.category,
      compiledOk: built.compileResult.ok,
      preparedOk: built.prepareResult?.ok ?? false,
      executedFinite,
      unexpectedFaultCount: faultCount,
    };
  });

  const allOk = coverage.every((c) => c.compiledOk && c.preparedOk && c.executedFinite && c.unexpectedFaultCount === 0);
  const report = {
    schemaVersion: 1,
    milestone: 'M2.2',
    reportName: 'm2_2_primitive_validation',
    generatedAt: new Date().toISOString(),
    overallStatus: allOk ? 'PASS' : 'FAIL',
    summary: {
      totalPrimitives: coverage.length,
      compiledAndExecutedCount: coverage.filter((c) => c.compiledOk && c.preparedOk && c.executedFinite).length,
      unexpectedFaultTotal: coverage.reduce((s, c) => s + c.unexpectedFaultCount, 0),
    },
    primitives: coverage,
  };
  writeJson(path.join(REPORTS_DIR, 'm2_2_primitive_validation.json'), report);
  return report;
}

// ============================================================================
// 4. m2_2_routing_validation.json
// ============================================================================
function generateRoutingValidationReport() {
  const cases: Array<{
    name: string;
    srcCh: string;
    dstCh: string;
    inL: number;
    inR: number;
    expL: number;
    expR: number;
  }> = [
    { name: 'both_to_both', srcCh: 'both', dstCh: 'both', inL: 0.8, inR: -0.4, expL: 0.8, expR: -0.4 },
    { name: 'l_to_l', srcCh: 'l', dstCh: 'l', inL: 0.8, inR: -0.4, expL: 0.8, expR: 0 },
    { name: 'r_to_r', srcCh: 'r', dstCh: 'r', inL: 0.8, inR: -0.4, expL: 0, expR: -0.4 },
    { name: 'l_to_r', srcCh: 'l', dstCh: 'r', inL: 0.8, inR: -0.4, expL: 0, expR: 0.8 },
    { name: 'r_to_l', srcCh: 'r', dstCh: 'l', inL: 0.8, inR: -0.4, expL: -0.4, expR: 0 },
    { name: 'mono_sum_to_both', srcCh: 'mono_sum', dstCh: 'both', inL: 0.8, inR: -0.4, expL: 0.2, expR: 0.2 },
    { name: 'mono_sum_to_l', srcCh: 'mono_sum', dstCh: 'l', inL: 0.8, inR: -0.4, expL: 0.2, expR: 0 },
    { name: 'mono_sum_to_r', srcCh: 'mono_sum', dstCh: 'r', inL: 0.8, inR: -0.4, expL: 0, expR: 0.2 },
  ];

  const results = cases.map((c) => {
    const built = compileVisualAndPrepareCausalExecutor(
      [makeVisualNode('in', 'audioIn'), makeVisualNode('out', 'audioOut', { limiter: 0 })],
      [makeVisualEdge('e1', 'in', 'out', 'out', 'in', c.srcCh, c.dstCh)],
      {},
      { sampleRate: 48000 },
      { enableParamSmoothing: false },
    );
    const outL = new Float32Array(4);
    const outR = new Float32Array(4);
    built.executor!.processBlock(new Float32Array(4).fill(c.inL), new Float32Array(4).fill(c.inR), outL, outR, 4);
    const pass = Math.abs(outL[0] - c.expL) < 1e-6 && Math.abs(outR[0] - c.expR) < 1e-6;
    return {
      case: c.name,
      routing: `${c.srcCh}->${c.dstCh}`,
      expected: [c.expL, c.expR],
      actual: [round(outL[0]), round(outR[0])],
      passed: pass,
    };
  });

  const report = {
    schemaVersion: 1,
    milestone: 'M2.2',
    reportName: 'm2_2_routing_validation',
    generatedAt: new Date().toISOString(),
    overallStatus: results.every((r) => r.passed) ? 'PASS' : 'FAIL',
    cases: results,
  };
  writeJson(path.join(REPORTS_DIR, 'm2_2_routing_validation.json'), report);
  return report;
}

// ============================================================================
// 5. m2_2_parameter_lifecycle.json
// ============================================================================
function generateParameterLifecycleReport() {
  const sr = 48000;
  // Unknown param + conditional causality
  const exactBuilt = compileVisualAndPrepareCausalExecutor(
    [
      makeVisualNode('in', 'audioIn'),
      makeVisualNode('ap', 'allpass', { delayMs: 2, gain: 0 }),
      makeVisualNode('out', 'audioOut', { limiter: 0 }),
    ],
    [makeVisualEdge('e1', 'in', 'ap'), makeVisualEdge('e2', 'ap', 'out', 'out', 'in')],
    {},
    { sampleRate: sr, conservativeCausality: false },
    { enableParamSmoothing: false },
  );
  const unkRes = exactBuilt.executor!.updateParameter('ap', 'nonexistentParam', 1.0);
  const condRes = exactBuilt.executor!.updateParameter('ap', 'gain', 0.5);

  const consBuilt = compileVisualAndPrepareCausalExecutor(
    [
      makeVisualNode('in', 'audioIn'),
      makeVisualNode('ap', 'allpass', { delayMs: 2, gain: 0 }),
      makeVisualNode('out', 'audioOut', { limiter: 0 }),
    ],
    [makeVisualEdge('e1', 'in', 'ap'), makeVisualEdge('e2', 'ap', 'out', 'out', 'in')],
    {},
    { sampleRate: sr, conservativeCausality: true },
    { enableParamSmoothing: false },
  );
  const consGainRes = consBuilt.executor!.updateParameter('ap', 'gain', 0.5);

  // FDN4 single-step-per-sample smoothing proof
  const id4 = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];
  const fdnBuilt = compileVisualAndPrepareCausalExecutor(
    [
      makeVisualNode('in', 'audioIn'),
      makeVisualNode('f4', 'fdn4', { matrix: id4, decay: 0.2 }),
      makeVisualNode('out', 'audioOut', { limiter: 0 }),
    ],
    [makeVisualEdge('e1', 'in', 'f4', 'out', 'in-1'), makeVisualEdge('e2', 'f4', 'out', 'out-1', 'in')],
    {},
    { sampleRate: sr },
    { enableParamSmoothing: true },
  );
  fdnBuilt.executor!.updateParameter('f4', 'decay', 0.8);
  const outL = new Float32Array(256);
  const outR = new Float32Array(256);
  fdnBuilt.executor!.processBlock(new Float32Array(256).fill(1), new Float32Array(256).fill(1), outL, outR, 256);
  const expectedFirst = 0.2 + (0.8 - 0.2) * (1 - Math.exp(-1 / (0.008 * sr)));
  const smoothingExact = Math.abs(outL[0] - expectedFirst) < 1e-6;

  const report = {
    schemaVersion: 1,
    milestone: 'M2.2',
    reportName: 'm2_2_parameter_lifecycle',
    generatedAt: new Date().toISOString(),
    overallStatus:
      unkRes.action === 'invalid_update' &&
      !unkRes.applied &&
      condRes.action === 'recompile_required_causality_change' &&
      consGainRes.applied &&
      smoothingExact
        ? 'PASS'
        : 'FAIL',
    checks: {
      unknownParamAction: unkRes.action,
      unknownParamApplied: unkRes.applied,
      exactModeAllpassGain0To05Action: condRes.action,
      conservativeModeAllpassGain0To05Applied: consGainRes.applied,
      fdn4MultiRowSingleStepSmoothing: {
        expectedSample0: round(expectedFirst, 8),
        actualSample0: round(outL[0], 8),
        absDiff: round(Math.abs(outL[0] - expectedFirst), 10),
        exact: smoothingExact,
      },
    },
  };
  writeJson(path.join(REPORTS_DIR, 'm2_2_parameter_lifecycle.json'), report);
  return report;
}

// ============================================================================
// 6. m2_2_state_lifecycle.json
// ============================================================================
function generateStateLifecycleReport() {
  const sr = 48000;
  const preset = PRESETS[0];
  const built = compileVisualAndPrepareCausalExecutor(
    preset.nodes as any,
    preset.edges as any,
    {},
    { sampleRate: sr },
    { enableParamSmoothing: false },
  );
  const exec = built.executor!;
  const N = 1024;
  const impL = new Float32Array(N);
  const impR = new Float32Array(N);
  impL[0] = 1;
  impR[0] = 1;

  const firstL = new Float32Array(N);
  const firstR = new Float32Array(N);
  exec.processBlock(impL, impR, firstL, firstR, N);

  // reset() bit-exactness
  exec.reset();
  const secondL = new Float32Array(N);
  const secondR = new Float32Array(N);
  exec.processBlock(impL, impR, secondL, secondR, N);
  let resetMaxDiff = 0;
  for (let i = 0; i < N; i++) {
    resetMaxDiff = Math.max(resetMaxDiff, Math.abs(firstL[i] - secondL[i]), Math.abs(firstR[i] - secondR[i]));
  }

  // panic() immediate silence
  exec.panic();
  const afterPanicL = new Float32Array(256);
  const afterPanicR = new Float32Array(256);
  exec.processBlock(new Float32Array(256), new Float32Array(256), afterPanicL, afterPanicR, 256);
  const panicPeak = Math.max(...afterPanicL.map(Math.abs), ...afterPanicR.map(Math.abs));

  // Macro instance isolation
  const macroDef: MacroDefLike = {
    id: 'del_mac',
    name: 'Delay Macro',
    nodes: [{ id: 'd', type: 'delay', data: { type: 'delay', params: { delayMs: { value: 2.0 }, feedback: { value: 0.5 } } } }],
    edges: [],
    inPorts: [{ id: 'in', internalNodeId: 'd', internalHandle: 'in-1' }],
    outPorts: [{ id: 'out', internalNodeId: 'd', internalHandle: 'out' }],
  };
  const macBuilt = compileVisualAndPrepareCausalExecutor(
    [
      makeVisualNode('in', 'audioIn'),
      { id: 'm1', type: 'macro', position: { x: 0, y: 0 }, data: { type: 'macro', macroId: 'del_mac' } },
      { id: 'm2', type: 'macro', position: { x: 0, y: 0 }, data: { type: 'macro', macroId: 'del_mac' } },
      makeVisualNode('out', 'audioOut', { limiter: 0 }),
    ],
    [
      makeVisualEdge('e1', 'in', 'm1', 'out', 'in', 'l', 'l'),
      makeVisualEdge('e2', 'm1', 'out', 'out', 'in', 'l', 'l'),
      makeVisualEdge('e3', 'm2', 'out', 'out', 'in', 'r', 'r'),
    ],
    { del_mac: macroDef },
    { sampleRate: sr },
    { enableParamSmoothing: false },
  );
  const mOutL = new Float32Array(256);
  const mOutR = new Float32Array(256);
  const mInL = new Float32Array(256);
  mInL[0] = 1;
  macBuilt.executor!.processBlock(mInL, new Float32Array(256), mOutL, mOutR, 256);
  const m1Peak = Math.max(...mOutL.map(Math.abs));
  const m2Leak = Math.max(...mOutR.map(Math.abs));

  const report = {
    schemaVersion: 1,
    milestone: 'M2.2',
    reportName: 'm2_2_state_lifecycle',
    generatedAt: new Date().toISOString(),
    overallStatus: resetMaxDiff === 0 && panicPeak === 0 && m1Peak > 0.5 && m2Leak === 0 ? 'PASS' : 'FAIL',
    checks: {
      resetBitExactMaxDiff: resetMaxDiff,
      panicPostSilencePeak: panicPeak,
      macroInstanceIsolation: { activeInstancePeak: round(m1Peak), silentInstanceLeak: m2Leak, isolated: m2Leak === 0 },
    },
  };
  writeJson(path.join(REPORTS_DIR, 'm2_2_state_lifecycle.json'), report);
  return report;
}

// ============================================================================
// 7. m2_2_stability_report.json
// ============================================================================
function generateStabilityReport() {
  const sr = 48000;
  const durationsSec = [1, 5, 15, 30];
  const presetResults: any[] = [];

  for (const preset of PRESETS) {
    const norm = normalizeDspGraph(preset.nodes as any, preset.edges as any, {}).graph;
    // Force limiter OFF
    const noLim = {
      ...norm,
      nodes: norm.nodes.map((n) =>
        n.type === 'audioOut'
          ? { ...n, parameters: { ...n.parameters, limiter: { kind: 'scalar' as const, value: 0 } } }
          : n,
      ),
    };
    const compiled = compileDspGraph(noLim, { sampleRate: sr, memoryProfile: 'flexible' });
    if (!compiled.ok || !compiled.ir) throw new Error(`Stability compile failed for ${preset.id}`);
    const exec = createCausalExecutor();
    exec.prepare(compiled.ir, { enableParamSmoothing: false, telemetryMode: 'offline' });

    const checkpoints: Record<string, any> = {};
    let totalDone = 0;
    let peak = 0;
    let sumSq = 0;
    let nonFinite = false;
    const bs = 256;
    const inL = new Float32Array(bs);
    const inR = new Float32Array(bs);
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);

    for (const sec of durationsSec) {
      const targetSamples = sec * sr;
      while (totalDone < targetSamples) {
        const len = Math.min(bs, targetSamples - totalDone);
        inL.fill(0);
        inR.fill(0);
        if (totalDone === 0) {
          inL[0] = 1.0;
          inR[0] = 1.0;
        }
        exec.processBlock(inL, inR, outL, outR, len);
        for (let i = 0; i < len; i++) {
          const a = outL[i];
          const b = outR[i];
          if (!Number.isFinite(a) || !Number.isFinite(b)) nonFinite = true;
          const m = Math.max(Math.abs(a), Math.abs(b));
          if (m > peak) peak = m;
          sumSq += 0.5 * (a * a + b * b);
        }
        totalDone += len;
      }
      const diag = exec.getDiagnostics();
      checkpoints[`${sec}s`] = {
        samples: totalDone,
        peak: round(peak, 6),
        rms: round(Math.sqrt(sumSq / totalDone), 6),
        faultCount: diag.faultCount,
        nonFiniteDetected: nonFinite,
        internalBufferEnergy: round(exec.getInternalBufferEnergy().totalBufferEnergy, 8),
      };
    }

    presetResults.push({
      presetId: preset.id,
      presetName: preset.name,
      limiterMode: 'off',
      passed: !nonFinite && peak < 20.0 && checkpoints['30s'].faultCount === 0,
      checkpoints,
    });
  }

  // Deliberate NaN injection fault test
  const nanBuilt = compileVisualAndPrepareCausalExecutor(
    [makeVisualNode('in', 'audioIn'), makeVisualNode('l', 'lpf', { cutoff: 1000 }), makeVisualNode('out', 'audioOut', { limiter: 0 })],
    [makeVisualEdge('n1', 'in', 'l'), makeVisualEdge('n2', 'l', 'out', 'out', 'in')],
    {},
    { sampleRate: sr },
    { enableParamSmoothing: false },
  );
  const nanIn = new Float32Array(32);
  nanIn[0] = Number.NaN;
  const nanOutL = new Float32Array(32);
  const nanOutR = new Float32Array(32);
  nanBuilt.executor!.processBlock(nanIn, new Float32Array(32), nanOutL, nanOutR, 32);
  const nanDiag = nanBuilt.executor!.getDiagnostics();

  const report = {
    schemaVersion: 1,
    milestone: 'M2.2',
    reportName: 'm2_2_stability_report',
    generatedAt: new Date().toISOString(),
    sampleRate: sr,
    overallStatus:
      presetResults.every((p) => p.passed) &&
      nanDiag.faultCount > 0 &&
      nanOutL.every(Number.isFinite)
        ? 'PASS'
        : 'FAIL',
    presets: presetResults,
    faultDetectionCheck: {
      nanInputFaultDetected: nanDiag.faults.some((f) => f.code === 'NON_FINITE_INPUT'),
      nanOutputRecoveredFinite: nanOutL.every(Number.isFinite) && nanOutR.every(Number.isFinite),
      faultCount: nanDiag.faultCount,
    },
  };
  writeJson(path.join(REPORTS_DIR, 'm2_2_stability_report.json'), report);
  return report;
}

// ============================================================================
// 8 & 9. m2_2_preset_causal_qualification.json + m2_2_legacy_vs_causal_comparison.json
//        + provisional causal baseline manifest (reports/baselines/m2_2_causal/manifest.json)
// ============================================================================
function generatePresetQualificationAndComparisonReports() {
  const baselineManifest = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'reports/baselines/m1_3_1/manifest.json'), 'utf8'),
  );
  const proto = baselineManifest.referenceProtocol;

  const causalQualList: any[] = [];
  const comparisonList: any[] = [];
  const provisionalPresets: any[] = [];

  for (const preset of PRESETS) {
    const baseCfg = {
      sampleRate: proto.sampleRate,
      durationSec: proto.durationSec,
      blockSize: proto.blockSize,
      channelMode: proto.channelMode,
      limiterMode: proto.limiterMode,
      memoryProfile: proto.memoryProfile,
      excitation: proto.excitation,
      spectralMode: proto.spectralMode,
      spectrogramChannel: proto.spectrogramChannel,
      runEmpiricalProbes: false,
      computeOctaveBands: true,
      computeEchoDensity: true,
      computeSpectral: true,
    } as const;

    // 1. Run diagnosticMode check on causal executor directly
    const diagBuilt = compileVisualAndPrepareCausalExecutor(
      preset.nodes as any,
      preset.edges as any,
      {},
      { sampleRate: proto.sampleRate, memoryProfile: proto.memoryProfile },
      { diagnosticMode: true, enableParamSmoothing: false },
    );
    const dInL = new Float32Array(256);
    const dInR = new Float32Array(256);
    dInL[0] = 1;
    dInR[0] = 1;
    const dOutL = new Float32Array(256);
    const dOutR = new Float32Array(256);
    diagBuilt.executor!.processBlock(dInL, dInR, dOutL, dOutR, 256);
    const dDiag = diagBuilt.executor!.getDiagnostics();

    // 2. Full offline acoustic analysis: LEGACY vs CAUSAL
    const legRes = runAcousticAnalysis(
      { nodes: preset.nodes as any, edges: preset.edges as any, presetName: preset.name },
      { ...baseCfg, temporalSemantics: 'legacy_jacobi_1sample' },
    );
    const cauRes = runAcousticAnalysis(
      { nodes: preset.nodes as any, edges: preset.edges as any, presetName: preset.name },
      { ...baseCfg, temporalSemantics: 'causal_topological_v1' },
    );

    const cauWav = exportAnalysisWav(cauRes, 'float32', false);
    const cauWavSha256 = sha256Hex(Buffer.from(cauWav.buffer));

    // Waveform comparison metrics
    const n = Math.min(legRes.render.channelL.length, cauRes.render.channelL.length);
    let maxDiff = 0;
    let sumSqDiff = 0;
    let legEnergy = 0;
    let cauEnergy = 0;
    for (let i = 0; i < n; i++) {
      const lL = legRes.render.channelL[i];
      const lR = legRes.render.channelR[i];
      const cL = cauRes.render.channelL[i];
      const cR = cauRes.render.channelR[i];
      const dL = Math.abs(lL - cL);
      const dR = Math.abs(lR - cR);
      if (dL > maxDiff) maxDiff = dL;
      if (dR > maxDiff) maxDiff = dR;
      sumSqDiff += dL * dL + dR * dR;
      legEnergy += lL * lL + lR * lR;
      cauEnergy += cL * cL + cR * cR;
    }
    const rmsDiff = Math.sqrt(sumSqDiff / Math.max(1, 2 * n));
    const legFirstL = findFirstNonZero(legRes.render.channelL);
    const cauFirstL = findFirstNonZero(cauRes.render.channelL);
    const legFirstR = findFirstNonZero(legRes.render.channelR);
    const cauFirstR = findFirstNonZero(cauRes.render.channelR);

    const edtLeg = legRes.decayL.edt.valid ? legRes.decayL.edt.valueSec : null;
    const edtCau = cauRes.decayL.edt.valid ? cauRes.decayL.edt.valueSec : null;
    const t20Leg = legRes.decayL.t20.valid ? legRes.decayL.t20.valueSec : null;
    const t20Cau = cauRes.decayL.t20.valid ? cauRes.decayL.t20.valueSec : null;
    const t30Leg = legRes.decayL.t30.valid ? legRes.decayL.t30.valueSec : null;
    const t30Cau = cauRes.decayL.t30.valid ? cauRes.decayL.t30.valueSec : null;

    const qualEntry = {
      presetId: preset.id,
      presetName: preset.name,
      compiledOk: diagBuilt.compileResult.ok,
      preparedOk: diagBuilt.prepareResult?.ok ?? false,
      diagnosticModeScheduleViolations: dDiag.scheduleDiagnostics?.violations.length ?? 0,
      diagnosticModeFaults: dDiag.faultCount,
      offlineRenderFaults: cauRes.render.faultCount,
      offlineNonFinite: cauRes.render.nonFiniteDetected,
      irSignatures: {
        compilationSignature: cauRes.render.executionMetadata.compilationSignature,
        scheduleSignature: cauRes.render.executionMetadata.scheduleSignature,
        graphSignature: cauRes.provenance.graphSignature,
      },
      causalWavSha256: cauWavSha256,
      metrics: {
        peakL: round(cauRes.render.peakL),
        peakR: round(cauRes.render.peakR),
        firstNonZeroSampleL: cauFirstL,
        firstNonZeroSampleR: cauFirstR,
        edtLSec: round(edtCau, 4),
        t20LSec: round(t20Cau, 4),
        t30LSec: round(t30Cau, 4),
        c50Db: round(cauRes.decayL.clarity.c50Db, 3),
        c80Db: round(cauRes.decayL.clarity.c80Db, 3),
        mixingTimeMs: round(cauRes.echoDensityL?.mixingTimeMs, 2),
        globalCorrelation: round(cauRes.stereo.globalCorrelation, 4),
        stereoWidthIndex: round(cauRes.stereo.stereoWidthIndex, 4),
      },
    };
    causalQualList.push(qualEntry);

    // Scientific classification of Legacy vs Causal difference
    const onsetDeltaL = legFirstL !== null && cauFirstL !== null ? cauFirstL - legFirstL : null;
    const anomaly = cauRes.render.faultCount > 0 || cauRes.render.nonFiniteDetected || cauEnergy === 0;
    comparisonList.push({
      presetId: preset.id,
      presetName: preset.name,
      scientificClassification: anomaly ? 'unexpected_anomaly' : 'expected_causal_temporal_shift',
      rationale: anomaly
        ? 'Causal execution experienced a fault or collapsed to silence.'
        : 'Eliminating implicit 1-sample-per-hop Jacobi latency shifts arrival times, parallel phase alignment, and feedback loop periods as predicted by causal_topological_v1 semantics.',
      onsetSampleL: { legacy: legFirstL, causal: cauFirstL, deltaSamples: onsetDeltaL },
      onsetSampleR: { legacy: legFirstR, causal: cauFirstR, deltaSamples: legFirstR !== null && cauFirstR !== null ? cauFirstR - legFirstR : null },
      waveformDiff: {
        maxAbsDiff: round(maxDiff, 6),
        rmsDiff: round(rmsDiff, 6),
        legacyEnergy: round(legEnergy, 4),
        causalEnergy: round(cauEnergy, 4),
        energyRatioCausalOverLegacy: legEnergy > 0 ? round(cauEnergy / legEnergy, 4) : null,
      },
      acousticDeltas: {
        edtLSec: { legacy: round(edtLeg, 4), causal: round(edtCau, 4), delta: edtLeg !== null && edtCau !== null ? round(edtCau - edtLeg, 4) : null },
        t20LSec: { legacy: round(t20Leg, 4), causal: round(t20Cau, 4), delta: t20Leg !== null && t20Cau !== null ? round(t20Cau - t20Leg, 4) : null },
        t30LSec: { legacy: round(t30Leg, 4), causal: round(t30Cau, 4), delta: t30Leg !== null && t30Cau !== null ? round(t30Cau - t30Leg, 4) : null },
        c50Db: {
          legacy: round(legRes.decayL.clarity.c50Db, 3),
          causal: round(cauRes.decayL.clarity.c50Db, 3),
          delta:
            legRes.decayL.clarity.c50Db !== null && cauRes.decayL.clarity.c50Db !== null
              ? round(cauRes.decayL.clarity.c50Db - legRes.decayL.clarity.c50Db, 3)
              : null,
        },
        c80Db: {
          legacy: round(legRes.decayL.clarity.c80Db, 3),
          causal: round(cauRes.decayL.clarity.c80Db, 3),
          delta:
            legRes.decayL.clarity.c80Db !== null && cauRes.decayL.clarity.c80Db !== null
              ? round(cauRes.decayL.clarity.c80Db - legRes.decayL.clarity.c80Db, 3)
              : null,
        },
        mixingTimeMs: {
          legacy: round(legRes.echoDensityL?.mixingTimeMs, 2),
          causal: round(cauRes.echoDensityL?.mixingTimeMs, 2),
        },
        globalCorrelation: {
          legacy: round(legRes.stereo.globalCorrelation, 4),
          causal: round(cauRes.stereo.globalCorrelation, 4),
        },
        stereoWidthIndex: {
          legacy: round(legRes.stereo.stereoWidthIndex, 4),
          causal: round(cauRes.stereo.stereoWidthIndex, 4),
        },
      },
    });

    provisionalPresets.push({
      presetId: preset.id,
      presetName: preset.name,
      graphSignature: cauRes.provenance.graphSignature,
      compilationSignature: cauRes.render.executionMetadata.compilationSignature,
      scheduleSignature: cauRes.render.executionMetadata.scheduleSignature,
      float32WavSha256: cauWavSha256,
      peakL: round(cauRes.render.peakL),
      peakR: round(cauRes.render.peakR),
      metrics: qualEntry.metrics,
    });
  }

  const presetQualReport = {
    schemaVersion: 1,
    milestone: 'M2.2',
    reportName: 'm2_2_preset_causal_qualification',
    generatedAt: new Date().toISOString(),
    temporalSemantics: 'causal_topological_v1',
    protocol: proto,
    overallStatus: causalQualList.every(
      (p) =>
        p.compiledOk &&
        p.preparedOk &&
        p.diagnosticModeScheduleViolations === 0 &&
        p.diagnosticModeFaults === 0 &&
        p.offlineRenderFaults === 0 &&
        !p.offlineNonFinite,
    )
      ? 'PASS'
      : 'FAIL',
    presets: causalQualList,
  };
  writeJson(path.join(REPORTS_DIR, 'm2_2_preset_causal_qualification.json'), presetQualReport);

  const comparisonReport = {
    schemaVersion: 1,
    milestone: 'M2.2',
    reportName: 'm2_2_legacy_vs_causal_comparison',
    generatedAt: new Date().toISOString(),
    protocol: proto,
    scientificNote:
      'Differences between legacy_jacobi_1sample and causal_topological_v1 are mathematically expected because legacy semantics insert +1 implicit sample delay on every graph edge. These comparisons characterize the physical acoustic consequences prior to M2.3 migration.',
    overallStatus: comparisonList.every((c) => c.scientificClassification !== 'unexpected_anomaly') ? 'PASS' : 'FAIL',
    presets: comparisonList,
  };
  writeJson(path.join(REPORTS_DIR, 'm2_2_legacy_vs_causal_comparison.json'), comparisonReport);

  // Provisional causal baseline manifest (metadata + SHA-256 hashes only, zero binary WAV bloat)
  const provisionalManifest = {
    schemaVersion: 1,
    status: 'PROVISIONAL_M2_2_HEADLESS',
    note: 'Provisional M2.2 causal baseline metadata & SHA-256 fingerprints generated by CandlesCausalExecutor. Binary WAVs are intentionally omitted until M2.3 AudioWorklet/browser qualification promotes a frozen causal baseline. Frozen M1.3.1 legacy baseline under reports/baselines/m1_3_1/ remains untouched.',
    generatedAt: new Date().toISOString(),
    versions: {
      irSchemaVersion: GRAPH_IR_SCHEMA_VERSION,
      compilerVersion: GRAPH_COMPILER_VERSION,
      executorVersion: GRAPH_EXECUTOR_VERSION,
    },
    temporalSemantics: 'causal_topological_v1',
    referenceProtocol: proto,
    presets: provisionalPresets,
  };
  writeJson(path.join(REPORTS_DIR, 'baselines/m2_2_causal/manifest.json'), provisionalManifest);

  return { presetQualReport, comparisonReport };
}

// ============================================================================
// 11. m2_2_memory_report.json
// ============================================================================
function generateMemoryReport() {
  const profiles: MemoryProfile[] = ['compact', 'flexible'];
  const sr = 48000;
  const rows: any[] = [];

  for (const preset of PRESETS) {
    const byProfile: Record<string, any> = {};
    for (const profile of profiles) {
      const built = compileVisualAndPrepareCausalExecutor(
        preset.nodes as any,
        preset.edges as any,
        {},
        { sampleRate: sr, memoryProfile: profile },
        { enableParamSmoothing: false },
      );
      const ir = built.compileResult.ir!;
      const mem = built.executor!.getMemoryStats();
      byProfile[profile] = {
        irTotalLogicalDspBytes: ir.resourcePlan.totalLogicalDspBytes,
        irEstimatedTotalJsWorkingSetBytes: ir.resourcePlan.estimatedTotalJsWorkingSetBytes,
        executorTypedArrays: {
          signalStorageBytes: mem.signalStorageBytes,
          parameterStorageBytes: mem.parameterStorageBytes,
          scalarStateBytes: mem.scalarStateBytes,
          delayBufferBytes: mem.delayBufferBytes,
          totalTypedArrayBytes: mem.totalTypedArrayBytes,
          totalTypedArrayKiB: round(mem.totalTypedArrayBytes / 1024, 2),
        },
        delayBufferCount: ir.bufferSlots.length,
        signalSlotCount: ir.signalSlots.length,
        parameterSlotCount: ir.parameterSlots.length,
        stateSlotCount: ir.stateSlots.length,
      };
    }
    rows.push({ presetId: preset.id, presetName: preset.name, profiles: byProfile });
  }

  const report = {
    schemaVersion: 1,
    milestone: 'M2.2',
    reportName: 'm2_2_memory_report',
    generatedAt: new Date().toISOString(),
    sampleRate: sr,
    accountingCaveat:
      'Byte figures measure exact pre-allocated DSP TypedArray storage (Float32Array/Float64Array/Int32Array/Uint8Array) inside CandlesCausalExecutor. They do NOT include JavaScript object wrapper overhead, V8 hidden classes, compiled bytecode, or AudioWorklet infrastructure, and do NOT claim embedded MCU memory readiness.',
    overallStatus: 'PASS',
    presets: rows,
  };
  writeJson(path.join(REPORTS_DIR, 'm2_2_memory_report.json'), report);
  return report;
}

// ============================================================================
// Main Orchestrator
// ============================================================================
export function generateAllM22Reports() {
  console.log('[report:m2-2] 1/13 Generating IR qualification report...');
  const irQual = generateIrQualificationReport();

  console.log('[report:m2-2] 2/13 Generating temporal validation report...');
  const temporal = generateTemporalValidationReport();

  console.log('[report:m2-2] 3/13 Generating primitive validation report (29 primitives)...');
  const primitives = generatePrimitiveValidationReport();

  console.log('[report:m2-2] 4/13 Generating routing validation report...');
  const routing = generateRoutingValidationReport();

  console.log('[report:m2-2] 5/13 Generating parameter lifecycle report...');
  const params = generateParameterLifecycleReport();

  console.log('[report:m2-2] 6/13 Generating state lifecycle report...');
  const state = generateStateLifecycleReport();

  console.log('[report:m2-2] 7/13 Generating 1s/5s/15s/30s stability report (9 presets, limiter OFF)...');
  const stability = generateStabilityReport();

  console.log('[report:m2-2] 8-9/13 Generating preset causal qualification & legacy-vs-causal comparison...');
  const { presetQualReport, comparisonReport } = generatePresetQualificationAndComparisonReports();

  console.log('[report:m2-2] 10/13 Running head-to-head executor benchmarks...');
  const benchmarks = runExecutorBenchmarks();

  console.log('[report:m2-2] 11/13 Generating typed-array memory layout report...');
  const memory = generateMemoryReport();

  console.log('[report:m2-2] 12/13 Running non-destructive legacy golden baseline verification...');
  const legacyBaselineAbs = path.resolve(process.cwd(), 'reports/baselines/m1_3_1');
  const legacyRegression = verifyGoldenBaseline(legacyBaselineAbs);
  writeJson(path.join(REPORTS_DIR, 'm2_2_legacy_regression_check.json'), {
    ...legacyRegression,
    milestone: 'M2.2',
    reportName: 'm2_2_legacy_regression_check',
  });

  console.log('[report:m2-2] 13/13 Writing consolidated qualification report...');
  const gitAvailable = checkGitAvailable();
  const statuses = {
    irQualification: irQual.overallStatus,
    temporalValidation: temporal.overallStatus,
    primitiveValidation: primitives.overallStatus,
    routingValidation: routing.overallStatus,
    parameterLifecycle: params.overallStatus,
    stateLifecycle: state.overallStatus,
    stability30sLimiterOff: stability.overallStatus,
    presetCausalQualification: presetQualReport.overallStatus,
    legacyVsCausalComparison: comparisonReport.overallStatus,
    memoryReport: memory.overallStatus,
    legacyGoldenBaselineRegression: legacyRegression.overallStatus,
  };
  const allPass = Object.values(statuses).every((s) => s === 'PASS');

  const consolidated = {
    schemaVersion: 1,
    milestone: 'M2.2',
    milestoneTitle: 'Causal Execution Engine & IR Qualification',
    reportName: 'm2_2_consolidated_qualification',
    generatedAt: new Date().toISOString(),
    versions: {
      irSchemaVersion: GRAPH_IR_SCHEMA_VERSION,
      compilerVersion: GRAPH_COMPILER_VERSION,
      executorVersion: GRAPH_EXECUTOR_VERSION,
    },
    provenance: {
      referenceBaselineCommit: REFERENCE_BASELINE_COMMIT,
      gitMetadataAvailable: gitAvailable,
      gitNote: gitAvailable
        ? 'Git metadata detected in workspace.'
        : 'No .git directory is present in this build container; commit hash is cited from the M2.2 baseline specification rather than live git rev-parse.',
    },
    environment: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      cpuModel: os.cpus()[0]?.model ?? 'unknown',
      cpuCount: os.cpus().length,
    },
    releaseScopeBoundary: {
      audioWorkletLiveEngine: 'legacy_jacobi_1sample (UNCHANGED — deferred to M2.3)',
      analysisPanelUiDefault: 'legacy_jacobi_1sample (UNCHANGED — deferred to M2.3)',
      headlessOfflineAnalysisApi: 'supports opt-in temporalSemantics: causal_topological_v1',
      frozenM131BaselineUntouched: legacyRegression.baselineFrozenUntouched,
    },
    overallStatus: allPass ? 'PASS' : 'FAIL',
    subReportStatuses: statuses,
    highlights: {
      primitivesQualified: `${primitives.summary.compiledAndExecutedCount}/${primitives.summary.totalPrimitives}`,
      legacyGoldenBaseline: `${legacyRegression.summary.bitExactCount}/${legacyRegression.summary.totalPresets} bit_exact (worstMaxSampleAbsDiff=${legacyRegression.summary.worstMaxSampleAbsDiff})`,
      causalPresetsQualified: `${presetQualReport.presets.filter((p: any) => p.compiledOk && p.preparedOk && p.offlineRenderFaults === 0).length}/${presetQualReport.presets.length}`,
      causal30sLimiterOffPassed: `${stability.presets.filter((p: any) => p.passed).length}/${stability.presets.length}`,
      benchmarkGeometricMeanSpeedupCausalVsLegacy: benchmarks.summary.geometricMeanSpeedupCausalVsLegacy,
      benchmarkMinCausalRealtimeHeadroomRatio: benchmarks.summary.minCausalRealtimeHeadroomRatio,
    },
    generatedReports: [
      'reports/m2_2_ir_qualification.json',
      'reports/m2_2_temporal_validation.json',
      'reports/m2_2_primitive_validation.json',
      'reports/m2_2_routing_validation.json',
      'reports/m2_2_parameter_lifecycle.json',
      'reports/m2_2_state_lifecycle.json',
      'reports/m2_2_stability_report.json',
      'reports/m2_2_preset_causal_qualification.json',
      'reports/m2_2_legacy_vs_causal_comparison.json',
      'reports/m2_2_executor_benchmarks.json',
      'reports/m2_2_memory_report.json',
      'reports/m2_2_legacy_regression_check.json',
      'reports/m2_2_consolidated_qualification.json',
      'reports/baselines/m2_2_causal/manifest.json',
    ],
  };

  writeJson(path.join(REPORTS_DIR, 'm2_2_consolidated_qualification.json'), consolidated);
  console.log(`[report:m2-2] DONE. Overall status: ${consolidated.overallStatus}`);
  if (!allPass) {
    console.error('[report:m2-2] Failing sub-reports:', JSON.stringify(statuses, null, 2));
    process.exit(1);
  }
  return consolidated;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('generate-m2-2-reports.ts')) {
  generateAllM22Reports();
}

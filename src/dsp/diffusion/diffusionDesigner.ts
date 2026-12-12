/**
 * Diffusion Designer Engine — Candles M3.1 (M3.1.15–M3.1.20)
 *
 * Interactive & programmatic candidate generator, causal evaluator, Equal-Memory
 * comparison lab, bounded cancellable Parameter Sweep engine, Pareto front analyzer,
 * and JSON/CSV exporter.
 *
 * Guarantees:
 *   - NEVER silently mutates the active musical graph (generates isolated candidate visual graphs).
 *   - NEVER silently downsizes an equal-memory candidate that violates a memory budget:
 *     explicitly flags `feasible: false` with an exact `infeasibleReason`.
 *   - Explicitly separates delay buffer bytes from scalar state, signal/param storage,
 *     and 128-sample block scratch overhead (`5120 B`).
 *   - Uses strict `causal_topological_v1` compilation & execution (`CandlesCausalExecutor`).
 */

import { NODE_TYPES } from '../../config/nodeTypes';
import { VisualEdgeLike, VisualNodeLike } from '../contract/types';
import { compileVisualGraph } from '../compiler';
import { prepareCausalPlan } from '../executor/preparation/preparePlan';
import { CandlesCausalExecutor } from '../executor/runtime/causalExecutor';
import { classifyDspSystemStatic } from '../analysis/diagnostics/systemClassifier';
import { normalizeDspGraph } from '../graph/normalizeGraph';
import {
  COEFF_PATTERN_INDEX,
  computeDiffuserBankLayout,
  computeNestedAllpassLayout,
  DIFFUSER_STRATEGY_INDEX,
} from './nodeLayout';
import { CoefficientPattern } from './coefficientPatterns';
import { DelayDistributionStrategy } from './delayDistribution';
import {
  ColorationMetrics,
  computeParetoFront,
  evaluateColorationMetrics,
  evaluateGuardedMixingTime,
  ExtendedSystemClass,
  GuardedMixingTimeResult,
  ParetoCandidateMetrics,
  ParetoFrontResult,
} from './paretoAndColoration';
import { evaluateStereoQualification, StereoQualificationReport } from './stereoDiffusion';

export type DiffusionTopologyFamily =
  | 'cascade'
  | 'nested'
  | 'modulated'
  | 'stereoCascade'
  | 'hybrid';

export interface DiffusionDesignerSpec {
  id?: string;
  label?: string;
  family: DiffusionTopologyFamily;
  sampleRate: number;
  stages: number; // 2..8 (cascade/stereo/modulated/hybrid)
  levels: 2 | 3; // nested/hybrid
  strategy: Exclude<DelayDistributionStrategy, 'custom'>;
  pattern: Exclude<CoefficientPattern, 'custom'>;
  minDelayMs: number;
  maxDelayMs: number;
  baseGain: number; // -0.95..0.95
  outerDelayMs?: number;
  midDelayMs?: number;
  innerDelayMs?: number;
  outerGain?: number;
  midGain?: number;
  innerGain?: number;
  modRateHz?: number;
  modDepthMs?: number;
  stereoSpread?: number; // 0..1
  rotationDeg?: number; // -180..180
  seed?: number;
}

export interface MemoryBreakdown {
  delayBufferBytes: number;
  scalarStateBytes: number;
  signalStorageBytes: number;
  parameterStorageBytes: number;
  totalTypedArrayBytes: number;
  scratchBlock128Bytes: number;
  totalWithScratchBytes: number;
}

export interface DiffusionCandidateEvaluation extends ParetoCandidateMetrics {
  spec: DiffusionDesignerSpec;
  feasible: boolean;
  infeasibleReason: string | null;
  compiledOk: boolean;
  compileError: string | null;
  systemClass: ExtendedSystemClass;
  irDurationSec: number;
  totalDelayMsL: number;
  totalDelayMsR: number;
  mixingTime: GuardedMixingTimeResult;
  mixingTimeR?: GuardedMixingTimeResult;
  coloration: ColorationMetrics;
  colorationR?: ColorationMetrics;
  colorationMid?: ColorationMetrics;
  colorationSide?: ColorationMetrics;
  stereo: StereoQualificationReport;
  stereo2x2Energy?: {
    energyLL: number;
    energyLR: number;
    energyRL: number;
    energyRR: number;
    crosstalkLrDb: number | null;
    crosstalkRlDb: number | null;
  };
  memory: MemoryBreakdown;
  visualGraph: {
    nodes: VisualNodeLike[];
    edges: VisualEdgeLike[];
  };
  /** Pure subgraph nodes/edges (excluding audioIn/audioOut) ready for explicit graph insertion or macro saving */
  insertableSubgraph: {
    nodes: VisualNodeLike[];
    edges: VisualEdgeLike[];
    entryNodeId: string;
    exitNodeId: string;
  };
  /** Rendered impulse response (L/R) for optional audition or snapshot creation */
  renderedIr?: {
    channelL: Float32Array;
    channelR: Float32Array;
    sampleRate: number;
  };
}

export interface EqualMemoryBudgetEntry {
  budgetKiB: number;
  budgetBytes: number;
  topologyId: string;
  topologyLabel: string;
  family: DiffusionTopologyFamily;
  feasible: boolean;
  infeasibleReason: string | null;
  delayBufferBytes: number;
  nonDelayOverheadBytes: number;
  totalWithScratchBytes: number;
  budgetUtilizationPct: number;
  mixingTimeMs: number | null;
  mixingTimeValid: boolean;
  instantNed50ms: number | null;
  instantNed100ms: number | null;
  earlyNed50ms: number | null;
  earlyNed100ms: number | null;
  meanLateNed: number | null;
  periodicityIndex: number | null;
  crestFactorDb: number | null;
  lateIacc: number | null;
  opsPerSample: number;
  systemClass: ExtendedSystemClass;
  spec: DiffusionDesignerSpec;
}

export interface EqualMemoryComparisonReport {
  sampleRate: number;
  budgetsKiB: number[];
  entries: EqualMemoryBudgetEntry[];
  paretoByBudgetKiB: Record<number, string[]>;
}

export interface ParameterSweepConfig {
  family: DiffusionTopologyFamily;
  sampleRate: number;
  strategies: Array<Exclude<DelayDistributionStrategy, 'custom'>>;
  stagesList: number[];
  baseGains: number[];
  minDelayMs: number;
  maxDelayMs: number;
  pattern: Exclude<CoefficientPattern, 'custom'>;
  stereoSpread?: number;
  rotationDeg?: number;
  modRateHz?: number;
  modDepthMs?: number;
  seed?: number;
  /** Hard safety cap on sweep points to prevent browser freezes (default 36, max 48) */
  maxPoints?: number;
  irDurationSec?: number;
}

export interface ParameterSweepResult {
  cancelled: boolean;
  completedCount: number;
  totalPlanned: number;
  candidates: DiffusionCandidateEvaluation[];
  pareto: ParetoFrontResult<DiffusionCandidateEvaluation>;
  elapsedMs: number;
}

export const SCRATCH_BLOCK_128_BYTES = 128 * 10 * 4; // 5120 B fixed scratch estimate for 128-sample block

export const DEFAULT_DESIGNER_SPEC: DiffusionDesignerSpec = {
  family: 'cascade',
  sampleRate: 48000,
  stages: 4,
  levels: 2,
  strategy: 'primeOriented',
  pattern: 'alternating',
  minDelayMs: 3.1,
  maxDelayMs: 17.9,
  baseGain: 0.68,
  outerDelayMs: 16.3,
  midDelayMs: 8.9,
  innerDelayMs: 4.3,
  outerGain: 0.65,
  midGain: 0.62,
  innerGain: 0.68,
  modRateHz: 0.55,
  modDepthMs: 0.65,
  stereoSpread: 0.45,
  rotationDeg: 32,
  seed: 1337,
};

function makeNode(
  id: string,
  type: keyof typeof NODE_TYPES,
  x: number,
  y: number,
  overrides: Record<string, number | string> = {},
  customLabel?: string,
): VisualNodeLike {
  const def = NODE_TYPES[type] as any;
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(overrides)) {
    if (params[k]) {
      params[k].value = v;
    } else {
      params[k] = { value: v };
    }
  }
  return {
    id,
    type,
    position: { x, y },
    data: {
      ...def,
      label: customLabel ?? def.label,
      params,
    },
  };
}

function makeEdge(
  id: string,
  source: string,
  target: string,
  sourceHandle = 'out',
  targetHandle = 'in-1',
): VisualEdgeLike {
  return {
    id,
    source,
    target,
    sourceHandle,
    targetHandle,
  };
}

/**
 * Generates an isolated visual candidate graph + insertable subgraph for any of the 5 families.
 * Does NOT touch the Zustand store or AudioEngine.
 */
export function generateDiffusionCandidateVisualGraph(
  spec: DiffusionDesignerSpec,
  idPrefix = 'diffcand',
): {
  nodes: VisualNodeLike[];
  edges: VisualEdgeLike[];
  insertableSubgraph: {
    nodes: VisualNodeLike[];
    edges: VisualEdgeLike[];
    entryNodeId: string;
    exitNodeId: string;
  };
} {
  const strategyIdx = Math.max(0, DIFFUSER_STRATEGY_INDEX.indexOf(spec.strategy));
  const patternIdx = Math.max(0, COEFF_PATTERN_INDEX.indexOf(spec.pattern));
  const seed = Math.max(1, Math.round(spec.seed ?? 1337));

  const subNodes: VisualNodeLike[] = [];
  const subEdges: VisualEdgeLike[] = [];
  let entryNodeId = '';
  let exitNodeId = '';

  if (spec.family === 'cascade') {
    const bankId = `${idPrefix}_bank`;
    subNodes.push(
      makeNode(
        bankId,
        'diffuserBank',
        260,
        180,
        {
          stages: Math.max(2, Math.min(8, Math.round(spec.stages))),
          strategy: strategyIdx,
          minDelayMs: spec.minDelayMs,
          maxDelayMs: spec.maxDelayMs,
          gain: spec.baseGain,
          pattern: patternIdx,
          seed,
          stereoSpread: spec.stereoSpread ?? 0,
        },
        `Diffuser Bank (${spec.stages}st)`,
      ),
    );
    entryNodeId = bankId;
    exitNodeId = bankId;
  } else if (spec.family === 'nested') {
    const nestedId = `${idPrefix}_nested`;
    subNodes.push(
      makeNode(
        nestedId,
        'nestedAllpass',
        260,
        180,
        {
          levels: spec.levels === 3 ? 3 : 2,
          outerDelayMs: spec.outerDelayMs ?? spec.maxDelayMs,
          outerGain: spec.outerGain ?? spec.baseGain,
          midDelayMs: spec.midDelayMs ?? (spec.minDelayMs + spec.maxDelayMs) * 0.5,
          midGain: spec.midGain ?? spec.baseGain * 0.92,
          innerDelayMs: spec.innerDelayMs ?? spec.minDelayMs,
          innerGain: spec.innerGain ?? Math.min(0.85, Math.abs(spec.baseGain) * 1.03),
        },
        `Nested Allpass (${spec.levels}L)`,
      ),
    );
    entryNodeId = nestedId;
    exitNodeId = nestedId;
  } else if (spec.family === 'modulated') {
    const count = Math.max(2, Math.min(4, Math.round(spec.stages)));
    const rate = spec.modRateHz ?? 0.55;
    const depth = spec.modDepthMs ?? 0.65;
    for (let i = 0; i < count; i++) {
      const t = count === 1 ? 0 : i / (count - 1);
      const delayMs = Number(
        (spec.minDelayMs * Math.pow(spec.maxDelayMs / Math.max(0.5, spec.minDelayMs), t)).toFixed(3),
      );
      const sign = spec.pattern === 'alternating' ? (i % 2 === 0 ? 1 : -1) : spec.pattern === 'allNegative' ? -1 : 1;
      const nid = `${idPrefix}_mod_${i + 1}`;
      subNodes.push(
        makeNode(
          nid,
          'modAllpass',
          220 + i * 190,
          180,
          {
            delayMs,
            gain: Number((sign * Math.abs(spec.baseGain)).toFixed(4)),
            modRateHz: Number((rate * (1 + i * 0.17)).toFixed(3)),
            modDepthMs: depth,
            stereoPhaseDeg: 90,
            interp: 1,
          },
          `Mod AP ${i + 1}`,
        ),
      );
      if (i > 0) {
        subEdges.push(makeEdge(`${idPrefix}_e_${i}`, `${idPrefix}_mod_${i}`, nid));
      }
    }
    entryNodeId = `${idPrefix}_mod_1`;
    exitNodeId = `${idPrefix}_mod_${count}`;
  } else if (spec.family === 'stereoCascade') {
    const halfA = Math.max(2, Math.floor(spec.stages / 2));
    const halfB = Math.max(2, spec.stages - halfA);
    const bank1Id = `${idPrefix}_sbank1`;
    const rot1Id = `${idPrefix}_srot1`;
    const bank2Id = `${idPrefix}_sbank2`;
    const rot2Id = `${idPrefix}_srot2`;
    const spread = Math.max(0.35, spec.stereoSpread ?? 0.65);
    const angle = spec.rotationDeg ?? 35;

    subNodes.push(
      makeNode(
        bank1Id,
        'diffuserBank',
        220,
        180,
        {
          stages: halfA,
          strategy: strategyIdx,
          minDelayMs: spec.minDelayMs,
          maxDelayMs: (spec.minDelayMs + spec.maxDelayMs) * 0.55,
          gain: spec.baseGain,
          pattern: patternIdx,
          seed,
          stereoSpread: spread,
        },
        `Stereo Bank A (${halfA}st)`,
      ),
      makeNode(rot1Id, 'stereoRotate', 430, 180, { angleDeg: angle }, 'Stereo Rotate +'),
      makeNode(
        bank2Id,
        'diffuserBank',
        620,
        180,
        {
          stages: halfB,
          strategy: strategyIdx,
          minDelayMs: (spec.minDelayMs + spec.maxDelayMs) * 0.45,
          maxDelayMs: spec.maxDelayMs,
          gain: spec.baseGain,
          pattern: patternIdx,
          seed: seed + 997,
          stereoSpread: spread,
        },
        `Stereo Bank B (${halfB}st)`,
      ),
      makeNode(rot2Id, 'stereoRotate', 830, 180, { angleDeg: -angle * 0.7 }, 'Stereo Rotate -'),
    );
    subEdges.push(
      makeEdge(`${idPrefix}_se1`, bank1Id, rot1Id, 'out', 'in'),
      makeEdge(`${idPrefix}_se2`, rot1Id, bank2Id, 'out', 'in'),
      makeEdge(`${idPrefix}_se3`, bank2Id, rot2Id, 'out', 'in'),
    );
    entryNodeId = bank1Id;
    exitNodeId = rot2Id;
  } else {
    // hybrid: diffuserBank -> nestedAllpass -> stereoRotate -> modAllpass
    const bankId = `${idPrefix}_hbank`;
    const nestedId = `${idPrefix}_hnested`;
    const rotId = `${idPrefix}_hrot`;
    const modId = `${idPrefix}_hmod`;
    subNodes.push(
      makeNode(
        bankId,
        'diffuserBank',
        220,
        180,
        {
          stages: Math.max(2, Math.min(4, Math.round(spec.stages))),
          strategy: strategyIdx,
          minDelayMs: spec.minDelayMs,
          maxDelayMs: (spec.minDelayMs + spec.maxDelayMs) * 0.65,
          gain: spec.baseGain,
          pattern: patternIdx,
          seed,
          stereoSpread: spec.stereoSpread ?? 0.4,
        },
        'Hybrid Diffuser',
      ),
      makeNode(
        nestedId,
        'nestedAllpass',
        430,
        180,
        {
          levels: spec.levels === 3 ? 3 : 2,
          outerDelayMs: spec.outerDelayMs ?? spec.maxDelayMs,
          outerGain: spec.outerGain ?? spec.baseGain * 0.95,
          midDelayMs: spec.midDelayMs ?? (spec.minDelayMs + spec.maxDelayMs) * 0.5,
          midGain: spec.midGain ?? spec.baseGain * 0.88,
          innerDelayMs: spec.innerDelayMs ?? spec.minDelayMs * 1.15,
          innerGain: spec.innerGain ?? spec.baseGain,
        },
        'Hybrid Nested',
      ),
      makeNode(rotId, 'stereoRotate', 640, 180, { angleDeg: spec.rotationDeg ?? 28 }, 'Hybrid Rotate'),
      makeNode(
        modId,
        'modAllpass',
        830,
        180,
        {
          delayMs: Number((spec.maxDelayMs * 0.72).toFixed(3)),
          gain: Number((spec.baseGain * 0.85).toFixed(4)),
          modRateHz: spec.modRateHz ?? 0.45,
          modDepthMs: spec.modDepthMs ?? 0.5,
          stereoPhaseDeg: 90,
          interpMode: 1,
        },
        'Hybrid Mod AP',
      ),
    );
    subEdges.push(
      makeEdge(`${idPrefix}_he1`, bankId, nestedId, 'out', 'in'),
      makeEdge(`${idPrefix}_he2`, nestedId, rotId, 'out', 'in'),
      makeEdge(`${idPrefix}_he3`, rotId, modId, 'out', 'in-1'),
    );
    entryNodeId = bankId;
    exitNodeId = modId;
  }

  const inNode = makeNode(`${idPrefix}_in`, 'audioIn', 40, 180, { gain: 1 });
  const outX = 260 + subNodes.length * 210;
  const outNode = makeNode(`${idPrefix}_out`, 'audioOut', outX, 180, {
    gain: 1,
    limiter: 0,
  });

  const entryNode = subNodes.find((n) => n.id === entryNodeId);
  const entryHandle = entryNode?.type === 'modAllpass' ? 'in-1' : 'in';

  const nodes: VisualNodeLike[] = [inNode, ...subNodes, outNode];
  const edges: VisualEdgeLike[] = [
    makeEdge(`${idPrefix}_e_in`, inNode.id, entryNodeId, 'out', entryHandle),
    ...subEdges,
    makeEdge(`${idPrefix}_e_out`, exitNodeId, outNode.id, 'out', 'in'),
  ];

  return {
    nodes,
    edges,
    insertableSubgraph: {
      nodes: subNodes,
      edges: subEdges,
      entryNodeId,
      exitNodeId,
    },
  };
}

/**
 * Evaluates a candidate strictly under `causal_topological_v1` using the real compiler & executor.
 */
export function evaluateDiffusionCandidate(
  spec: DiffusionDesignerSpec,
  options: {
    irDurationSec?: number;
    includeRenderedIr?: boolean;
    idPrefix?: string;
  } = {},
): DiffusionCandidateEvaluation {
  const irDurationSec = Math.max(0.25, Math.min(3.0, options.irDurationSec ?? 0.6));
  const id = spec.id ?? `${spec.family}-${spec.strategy}-${spec.stages}st-${spec.baseGain.toFixed(2)}`;
  const label = spec.label ?? `${spec.family} (${spec.strategy}, g=${spec.baseGain.toFixed(2)})`;
  const built = generateDiffusionCandidateVisualGraph(spec, options.idPrefix ?? 'cand');

  const norm = normalizeDspGraph(built.nodes, built.edges, {});
  const sysInfo = classifyDspSystemStatic(norm.graph);
  // M3.2.0-E: Preserve full conservative classification (NEVER collapse UNKNOWN -> LTI!)
  const systemClass: ExtendedSystemClass =
    sysInfo.activeNonLinearNodes.length > 0 && sysInfo.activeTimeVaryingNodes.length > 0
      ? 'LTV+NONLINEAR'
      : sysInfo.classification;

  const compileRes = compileVisualGraph(built.nodes, built.edges, {}, {
    sampleRate: spec.sampleRate,
    memoryProfile: 'flexible',
    temporalSemantics: 'causal_topological_v1',
    presetName: label,
  });

  const emptyMem: MemoryBreakdown = {
    delayBufferBytes: 0,
    scalarStateBytes: 0,
    signalStorageBytes: 0,
    parameterStorageBytes: 0,
    totalTypedArrayBytes: 0,
    scratchBlock128Bytes: SCRATCH_BLOCK_128_BYTES,
    totalWithScratchBytes: SCRATCH_BLOCK_128_BYTES,
  };

  if (!compileRes.ok || !compileRes.ir) {
    const errMsg = compileRes.diagnostics
      .filter((d) => d.severity === 'error')
      .map((d) => `[${d.code}] ${d.message}`)
      .join('; ');
    const emptyIr = new Float32Array(128);
    return {
      id,
      label,
      spec,
      feasible: false,
      infeasibleReason: errMsg || 'COMPILE_FAILED',
      compiledOk: false,
      compileError: errMsg || 'Compile failed',
      systemClass,
      irDurationSec,
      totalDelayMsL: 0,
      totalDelayMsR: 0,
      mixingTimeMs: null,
      earlyNed100ms: null,
      meanLateNed: null,
      delayMemoryBytes: 0,
      totalMemoryBytes: SCRATCH_BLOCK_128_BYTES,
      opsPerSample: 0,
      colorationPeriodicity: null,
      crestFactorDb: null,
      stereoDecorrelation: null,
      mixingTime: evaluateGuardedMixingTime(emptyIr, spec.sampleRate),
      coloration: evaluateColorationMetrics(emptyIr, spec.sampleRate, systemClass),
      stereo: evaluateStereoQualification(emptyIr, emptyIr, emptyIr, emptyIr, spec.sampleRate, 'dualMono', 'mono'),
      memory: emptyMem,
      visualGraph: { nodes: built.nodes, edges: built.edges },
      insertableSubgraph: built.insertableSubgraph,
    };
  }

  const prep = prepareCausalPlan(compileRes.ir, {
    interpolationMode: 'cubic',
    enableParamSmoothing: false,
  });

  if (!prep.ok || !prep.plan) {
    const errMsg = prep.diagnostics.map((d) => d.message).join('; ') || 'PLAN_PREPARE_FAILED';
    const emptyIr = new Float32Array(128);
    return {
      id,
      label,
      spec,
      feasible: false,
      infeasibleReason: errMsg,
      compiledOk: true,
      compileError: errMsg,
      systemClass,
      irDurationSec,
      totalDelayMsL: 0,
      totalDelayMsR: 0,
      mixingTimeMs: null,
      earlyNed100ms: null,
      meanLateNed: null,
      delayMemoryBytes: 0,
      totalMemoryBytes: SCRATCH_BLOCK_128_BYTES,
      opsPerSample: 0,
      colorationPeriodicity: null,
      crestFactorDb: null,
      stereoDecorrelation: null,
      mixingTime: evaluateGuardedMixingTime(emptyIr, spec.sampleRate),
      coloration: evaluateColorationMetrics(emptyIr, spec.sampleRate, systemClass),
      stereo: evaluateStereoQualification(emptyIr, emptyIr, emptyIr, emptyIr, spec.sampleRate, 'dualMono', 'mono'),
      memory: emptyMem,
      visualGraph: { nodes: built.nodes, edges: built.edges },
      insertableSubgraph: built.insertableSubgraph,
    };
  }

  const totalSamples = Math.max(1024, Math.round(spec.sampleRate * irDurationSec));
  const inL = new Float32Array(totalSamples);
  const inR = new Float32Array(totalSamples);
  inL[0] = 1.0;
  inR[0] = 1.0;
  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);

  const exec = new CandlesCausalExecutor();
  exec.prepare(compileRes.ir, {
    interpolationMode: 'cubic',
    enableParamSmoothing: false,
  });
  const blockSize = 128;
  for (let off = 0; off < totalSamples; off += blockSize) {
    const len = Math.min(blockSize, totalSamples - off);
    exec.processBlock(
      inL.subarray(off, off + len),
      inR.subarray(off, off + len),
      outL.subarray(off, off + len),
      outR.subarray(off, off + len),
      len,
    );
  }

  // Energy-preserving Mid/Side decomposition: M = (L+R)/sqrt(2), S = (L-R)/sqrt(2)
  const midOut = new Float32Array(totalSamples);
  const sideOut = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    midOut[i] = (outL[i] + outR[i]) * Math.SQRT1_2;
    sideOut[i] = (outL[i] - outR[i]) * Math.SQRT1_2;
  }

  const mixingTime = evaluateGuardedMixingTime(outL, spec.sampleRate);
  const mixingTimeR = evaluateGuardedMixingTime(outR, spec.sampleRate);
  const coloration = evaluateColorationMetrics(outL, spec.sampleRate, systemClass);
  const colorationR = evaluateColorationMetrics(outR, spec.sampleRate, systemClass);
  const colorationMid = evaluateColorationMetrics(midOut, spec.sampleRate, systemClass);
  const colorationSide = evaluateColorationMetrics(sideOut, spec.sampleRate, systemClass);
  const stereo = evaluateStereoQualification(
    inL,
    inR,
    outL,
    outR,
    spec.sampleRate,
    spec.family === 'stereoCascade' ? 'orthogonalRotation' : 'distinctDelays',
    'mono',
  );

  // M3.2.0-E: 2x2 stereo energy characterization (LL, LR, RL, RR) using isolated L-only & R-only impulses
  const renderSingleChannelImpulse = (channel: 'L' | 'R'): { outL: Float32Array; outR: Float32Array } => {
    const len = Math.min(totalSamples, Math.round(spec.sampleRate * 0.35));
    const iL = new Float32Array(len);
    const iR = new Float32Array(len);
    if (channel === 'L') iL[0] = 1.0;
    else iR[0] = 1.0;
    const oL = new Float32Array(len);
    const oR = new Float32Array(len);
    const ex = new CandlesCausalExecutor();
    ex.prepare(compileRes.ir!, { interpolationMode: 'cubic', enableParamSmoothing: false });
    for (let off = 0; off < len; off += blockSize) {
      const cnt = Math.min(blockSize, len - off);
      ex.processBlock(
        iL.subarray(off, off + cnt),
        iR.subarray(off, off + cnt),
        oL.subarray(off, off + cnt),
        oR.subarray(off, off + cnt),
        cnt,
      );
    }
    return { outL: oL, outR: oR };
  };
  const energyOf = (buf: Float32Array) => {
    let e = 0;
    for (let i = 0; i < buf.length; i++) e += buf[i] * buf[i];
    return e;
  };
  const respLOnly = renderSingleChannelImpulse('L');
  const respROnly = renderSingleChannelImpulse('R');
  const energyLL = energyOf(respLOnly.outL);
  const energyLR = energyOf(respLOnly.outR);
  const energyRL = energyOf(respROnly.outL);
  const energyRR = energyOf(respROnly.outR);
  const stereo2x2Energy = {
    energyLL: Number(energyLL.toFixed(6)),
    energyLR: Number(energyLR.toFixed(6)),
    energyRL: Number(energyRL.toFixed(6)),
    energyRR: Number(energyRR.toFixed(6)),
    crosstalkLrDb: energyLL > 1e-18 ? Number((10 * Math.log10(Math.max(1e-18, energyLR) / energyLL)).toFixed(3)) : null,
    crosstalkRlDb: energyRR > 1e-18 ? Number((10 * Math.log10(Math.max(1e-18, energyRL) / energyRR)).toFixed(3)) : null,
  };

  // Estimate effective total delay ms across sub-nodes
  let totalDelayMsL = 0;
  let totalDelayMsR = 0;
  for (const n of built.insertableSubgraph.nodes) {
    const p = (n.data as any)?.params ?? {};
    if (n.type === 'diffuserBank') {
      const lay = computeDiffuserBankLayout(
        {
          stages: Number(p.stages?.value ?? 4),
          strategy: Number(p.strategy?.value ?? 2),
          minDelayMs: Number(p.minDelayMs?.value ?? 3.2),
          maxDelayMs: Number(p.maxDelayMs?.value ?? 18.5),
          pattern: Number(p.pattern?.value ?? 2),
          seed: Number(p.seed?.value ?? 1337),
          stereoSpread: Number(p.stereoSpread?.value ?? 0),
        },
        spec.sampleRate,
      );
      totalDelayMsL += lay.totalDelayMsL;
      totalDelayMsR += lay.totalDelayMsR;
    } else if (n.type === 'nestedAllpass') {
      const lay = computeNestedAllpassLayout(
        {
          levels: Number(p.levels?.value ?? 2),
          outerDelayMs: Number(p.outerDelayMs?.value ?? 14.3),
          midDelayMs: Number(p.midDelayMs?.value ?? 7.7),
          innerDelayMs: Number(p.innerDelayMs?.value ?? 4.1),
        },
        spec.sampleRate,
      );
      totalDelayMsL += lay.totalDelayMs;
      totalDelayMsR += lay.totalDelayMs;
    } else if (n.type === 'modAllpass') {
      const d = Number(p.delayMs?.value ?? 11.7);
      totalDelayMsL += d;
      totalDelayMsR += d;
    }
  }

  const m = prep.plan;
  const memory: MemoryBreakdown = {
    delayBufferBytes: m.delayBufferBytes,
    scalarStateBytes: m.scalarStateBytes,
    signalStorageBytes: m.signalStorageBytes,
    parameterStorageBytes: m.parameterStorageBytes,
    totalTypedArrayBytes: m.totalTypedArrayBytes,
    scratchBlock128Bytes: SCRATCH_BLOCK_128_BYTES,
    totalWithScratchBytes: m.totalTypedArrayBytes + SCRATCH_BLOCK_128_BYTES,
  };

  // Approximate per-sample arithmetic complexity across compiled operations
  let opsPerSample = 0;
  for (const n of built.insertableSubgraph.nodes) {
    const p = (n.data as any)?.params ?? {};
    if (n.type === 'diffuserBank') {
      opsPerSample += Number(p.stages?.value ?? 4) * 8;
    } else if (n.type === 'nestedAllpass') {
      opsPerSample += Number(p.levels?.value ?? 2) * 10;
    } else if (n.type === 'modAllpass') {
      opsPerSample += 22;
    } else if (n.type === 'stereoRotate') {
      opsPerSample += 6;
    } else {
      opsPerSample += 8;
    }
  }

  const stereoDecorrelation = Number((1 - Math.abs(stereo.zeroLagCorrelation)).toFixed(5));

  return {
    id,
    label,
    spec,
    feasible: true,
    infeasibleReason: null,
    compiledOk: true,
    compileError: null,
    systemClass,
    irDurationSec,
    totalDelayMsL: Number(totalDelayMsL.toFixed(3)),
    totalDelayMsR: Number(totalDelayMsR.toFixed(3)),
    mixingTimeMs: mixingTime.valid ? mixingTime.mixingTimeMs : null,
    earlyNed100ms: mixingTime.meanNed0to100ms,
    meanLateNed: mixingTime.meanLateNed,
    delayMemoryBytes: memory.delayBufferBytes,
    totalMemoryBytes: memory.totalWithScratchBytes,
    opsPerSample,
    colorationPeriodicity: coloration.periodicityIndex,
    crestFactorDb: coloration.crestFactorDb,
    stereoDecorrelation,
    mixingTime,
    mixingTimeR,
    coloration,
    colorationR,
    colorationMid,
    colorationSide,
    stereo,
    stereo2x2Energy,
    memory,
    visualGraph: { nodes: built.nodes, edges: built.edges },
    insertableSubgraph: built.insertableSubgraph,
    renderedIr: options.includeRenderedIr
      ? { channelL: outL, channelR: outR, sampleRate: spec.sampleRate }
      : undefined,
  };
}

/**
 * M3.1.16 — Equal-Memory Comparison Lab across 8, 16, 32, 64, 128 KiB delay budgets.
 *
 * Strictly enforces budget feasibility: if a topology's minimum valid configuration
 * exceeds `budgetKiB * 1024` delay buffer bytes, it is reported as `feasible: false`
 * with an explicit `infeasibleReason` rather than being silently downsized!
 */
export function runEqualMemoryComparison(
  budgetsKiB: number[] = [8, 16, 32, 64, 128],
  sampleRate = 48000,
): EqualMemoryComparisonReport {
  const entries: EqualMemoryBudgetEntry[] = [];
  const paretoByBudgetKiB: Record<number, string[]> = {};

  for (const budgetKiB of budgetsKiB) {
    const budgetBytes = budgetKiB * 1024;
    // Stereo float32 = 8 bytes per sample frame across all stages
    const totalFrameBudget = Math.floor(budgetBytes / 8);
    // Reserve ~16 samples overhead per stage for guard/wrap slots
    const totalMsBudget = (totalFrameBudget / sampleRate) * 1000;

    // Candidate templates dimensioned proportionally to the budget (with strict physical lower floors!)
    const templates: Array<{
      topologyId: string;
      topologyLabel: string;
      spec: DiffusionDesignerSpec;
      minViableDelayMsTotal: number;
    }> = [
      {
        topologyId: 'cascade_4',
        topologyLabel: 'Cascade 4-Stage (Prime)',
        minViableDelayMsTotal: 6.0,
        spec: {
          ...DEFAULT_DESIGNER_SPEC,
          id: `eqmem_${budgetKiB}k_cascade4`,
          label: `Cascade 4st (${budgetKiB} KiB)`,
          family: 'cascade',
          sampleRate,
          stages: 4,
          strategy: 'primeOriented',
          pattern: 'alternating',
          minDelayMs: Math.max(0.8, Number((totalMsBudget * 0.11).toFixed(3))),
          maxDelayMs: Math.max(2.0, Number((totalMsBudget * 0.36).toFixed(3))),
          baseGain: 0.68,
          stereoSpread: 0.35,
          seed: 1337,
        },
      },
      {
        topologyId: 'cascade_6',
        topologyLabel: 'Cascade 6-Stage (Prime)',
        minViableDelayMsTotal: 10.0,
        spec: {
          ...DEFAULT_DESIGNER_SPEC,
          id: `eqmem_${budgetKiB}k_cascade6`,
          label: `Cascade 6st (${budgetKiB} KiB)`,
          family: 'cascade',
          sampleRate,
          stages: 6,
          strategy: 'primeOriented',
          pattern: 'alternating',
          minDelayMs: Math.max(0.8, Number((totalMsBudget * 0.065).toFixed(3))),
          maxDelayMs: Math.max(2.2, Number((totalMsBudget * 0.25).toFixed(3))),
          baseGain: 0.65,
          stereoSpread: 0.35,
          seed: 2027,
        },
      },
      {
        topologyId: 'nested_2',
        topologyLabel: 'Nested 2-Level (Causal)',
        minViableDelayMsTotal: 5.0,
        spec: {
          ...DEFAULT_DESIGNER_SPEC,
          id: `eqmem_${budgetKiB}k_nested2`,
          label: `Nested 2L (${budgetKiB} KiB)`,
          family: 'nested',
          sampleRate,
          levels: 2,
          outerDelayMs: Math.max(2.5, Number((totalMsBudget * 0.64).toFixed(3))),
          innerDelayMs: Math.max(1.2, Number((totalMsBudget * 0.28).toFixed(3))),
          outerGain: 0.66,
          innerGain: 0.68,
        },
      },
      {
        topologyId: 'nested_3',
        topologyLabel: 'Nested 3-Level (Causal)',
        minViableDelayMsTotal: 9.0,
        spec: {
          ...DEFAULT_DESIGNER_SPEC,
          id: `eqmem_${budgetKiB}k_nested3`,
          label: `Nested 3L (${budgetKiB} KiB)`,
          family: 'nested',
          sampleRate,
          levels: 3,
          outerDelayMs: Math.max(3.5, Number((totalMsBudget * 0.48).toFixed(3))),
          midDelayMs: Math.max(2.1, Number((totalMsBudget * 0.28).toFixed(3))),
          innerDelayMs: Math.max(1.1, Number((totalMsBudget * 0.16).toFixed(3))),
          outerGain: 0.64,
          midGain: 0.62,
          innerGain: 0.66,
        },
      },
      {
        topologyId: 'modulated_3',
        topologyLabel: 'Modulated 3-Stage (LTV)',
        minViableDelayMsTotal: 15.0,
        spec: {
          ...DEFAULT_DESIGNER_SPEC,
          id: `eqmem_${budgetKiB}k_mod3`,
          label: `Modulated 3st (${budgetKiB} KiB)`,
          family: 'modulated',
          sampleRate,
          stages: 3,
          minDelayMs: Math.max(2.2, Number((totalMsBudget * 0.16).toFixed(3))),
          maxDelayMs: Math.max(5.5, Number((totalMsBudget * 0.40).toFixed(3))),
          baseGain: 0.66,
          modRateHz: 0.55,
          modDepthMs: 0.6,
          pattern: 'alternating',
        },
      },
      {
        topologyId: 'stereo_cross',
        topologyLabel: 'Stereo Cross-Diffused (4st + Rotate)',
        minViableDelayMsTotal: 12.0,
        spec: {
          ...DEFAULT_DESIGNER_SPEC,
          id: `eqmem_${budgetKiB}k_stereo`,
          label: `Stereo Cross (${budgetKiB} KiB)`,
          family: 'stereoCascade',
          sampleRate,
          stages: 4,
          strategy: 'primeOriented',
          pattern: 'alternating',
          minDelayMs: Math.max(1.2, Number((totalMsBudget * 0.11).toFixed(3))),
          maxDelayMs: Math.max(3.0, Number((totalMsBudget * 0.34).toFixed(3))),
          baseGain: 0.66,
          stereoSpread: 0.65,
          rotationDeg: 35,
          seed: 4099,
        },
      },
    ];

    const feasibleEvals: DiffusionCandidateEvaluation[] = [];

    for (const tpl of templates) {
      const ev = evaluateDiffusionCandidate(tpl.spec, { irDurationSec: 0.5 });
      const exceedsBudget = ev.memory.delayBufferBytes > budgetBytes;
      const feasible = ev.compiledOk && ev.feasible && !exceedsBudget;
      const infeasibleReason = !ev.compiledOk
        ? ev.compileError
        : exceedsBudget
          ? `EXCEEDS_DELAY_BUDGET (${ev.memory.delayBufferBytes} B > ${budgetBytes} B; requires >= ${(ev.memory.delayBufferBytes / 1024).toFixed(2)} KiB delay RAM)`
          : null;

      if (feasible) {
        feasibleEvals.push(ev);
      }

      entries.push({
        budgetKiB,
        budgetBytes,
        topologyId: tpl.topologyId,
        topologyLabel: tpl.topologyLabel,
        family: tpl.spec.family,
        feasible,
        infeasibleReason,
        delayBufferBytes: ev.memory.delayBufferBytes,
        nonDelayOverheadBytes: ev.memory.totalWithScratchBytes - ev.memory.delayBufferBytes,
        totalWithScratchBytes: ev.memory.totalWithScratchBytes,
        budgetUtilizationPct: Number(((ev.memory.delayBufferBytes / budgetBytes) * 100).toFixed(2)),
        mixingTimeMs: ev.mixingTime.valid ? ev.mixingTime.mixingTimeMs : null,
        mixingTimeValid: ev.mixingTime.valid,
        instantNed50ms: ev.mixingTime.instantNed50ms,
        instantNed100ms: ev.mixingTime.instantNed100ms,
        earlyNed50ms: ev.mixingTime.meanNed0to50ms,
        earlyNed100ms: ev.mixingTime.meanNed0to100ms,
        meanLateNed: ev.mixingTime.meanLateNed,
        periodicityIndex: ev.coloration.periodicityIndex,
        crestFactorDb: ev.coloration.crestFactorDb,
        lateIacc: ev.stereo.lateIacc,
        opsPerSample: ev.opsPerSample,
        systemClass: ev.systemClass,
        spec: tpl.spec,
      });
    }

    const pareto = computeParetoFront(feasibleEvals, { includeStereoDecorrelation: true });
    paretoByBudgetKiB[budgetKiB] = pareto.paretoFront.map((p) => p.id);
  }

  return {
    sampleRate,
    budgetsKiB,
    entries,
    paretoByBudgetKiB,
  };
}

/**
 * M3.1.17 — Bounded, asynchronous, cancellable Parameter Sweep with live progress callback.
 */
export async function runBoundedParameterSweep(
  config: ParameterSweepConfig,
  onProgress?: (completed: number, total: number) => void,
  signal?: AbortSignal,
): Promise<ParameterSweepResult> {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const maxPoints = Math.max(1, Math.min(48, Math.round(config.maxPoints ?? 36)));

  const specs: DiffusionDesignerSpec[] = [];
  outer: for (const strategy of config.strategies) {
    for (const stages of config.stagesList) {
      for (const baseGain of config.baseGains) {
        if (specs.length >= maxPoints) break outer;
        specs.push({
          ...DEFAULT_DESIGNER_SPEC,
          id: `sweep_${config.family}_${strategy}_${stages}st_g${Math.round(baseGain * 100)}`,
          label: `${strategy} | ${stages}st | g=${baseGain.toFixed(2)}`,
          family: config.family,
          sampleRate: config.sampleRate,
          strategy,
          stages,
          levels: stages >= 5 ? 3 : 2,
          pattern: config.pattern,
          minDelayMs: config.minDelayMs,
          maxDelayMs: config.maxDelayMs,
          baseGain,
          outerGain: baseGain,
          midGain: Number((baseGain * 0.92).toFixed(3)),
          innerGain: Math.min(0.92, Number((baseGain * 1.04).toFixed(3))),
          stereoSpread: config.stereoSpread ?? 0.45,
          rotationDeg: config.rotationDeg ?? 32,
          modRateHz: config.modRateHz ?? 0.55,
          modDepthMs: config.modDepthMs ?? 0.65,
          seed: config.seed ?? 1337,
        });
      }
    }
  }

  const candidates: DiffusionCandidateEvaluation[] = [];
  let cancelled = false;

  for (let i = 0; i < specs.length; i++) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }
    const ev = evaluateDiffusionCandidate(specs[i], {
      irDurationSec: config.irDurationSec ?? 0.45,
    });
    candidates.push(ev);
    onProgress?.(i + 1, specs.length);
    // Yield to browser event loop every 2 points so Cancel stays immediately responsive
    if (i % 2 === 1) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  const pareto = computeParetoFront(
    candidates.filter((c) => c.feasible && c.compiledOk),
    { includeStereoDecorrelation: config.family === 'stereoCascade' || (config.stereoSpread ?? 0) > 0 },
  );
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  return {
    cancelled,
    completedCount: candidates.length,
    totalPlanned: specs.length,
    candidates,
    pareto,
    elapsedMs: Number((t1 - t0).toFixed(2)),
  };
}

export function exportSweepToJson(result: ParameterSweepResult): string {
  const paretoIds = new Set(result.pareto.paretoFront.map((p) => p.id));
  const payload = {
    schema: 'candles.m3_1.diffusion_sweep.v1',
    cancelled: result.cancelled,
    completedCount: result.completedCount,
    totalPlanned: result.totalPlanned,
    elapsedMs: result.elapsedMs,
    objectives: result.pareto.objectives,
    candidates: result.candidates.map((c) => ({
      id: c.id,
      label: c.label,
      paretoOptimal: paretoIds.has(c.id),
      family: c.spec.family,
      strategy: c.spec.strategy,
      stages: c.spec.stages,
      baseGain: c.spec.baseGain,
      systemClass: c.systemClass,
      mixingTimeValid: c.mixingTime.valid,
      mixingTimeMs: c.mixingTimeMs,
      mixingTimeInvalidReason: c.mixingTime.invalidReason,
      earlyNed50ms: c.mixingTime.earlyNed50ms,
      earlyNed100ms: c.earlyNed100ms,
      meanLateNed: c.meanLateNed,
      periodicityIndex: c.colorationPeriodicity,
      crestFactorDb: c.crestFactorDb,
      lateIacc: c.stereo.lateIacc,
      stereoDecorrelation: c.stereoDecorrelation,
      delayBufferBytes: c.memory.delayBufferBytes,
      totalWithScratchBytes: c.memory.totalWithScratchBytes,
      opsPerSample: c.opsPerSample,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function exportSweepToCsv(result: ParameterSweepResult): string {
  const paretoIds = new Set(result.pareto.paretoFront.map((p) => p.id));
  const header = [
    'id',
    'pareto_optimal',
    'family',
    'strategy',
    'stages',
    'base_gain',
    'system_class',
    'mixing_time_valid',
    'mixing_time_ms',
    'early_ned_50ms',
    'early_ned_100ms',
    'mean_late_ned',
    'periodicity_index',
    'crest_factor_db',
    'late_iacc',
    'delay_buffer_bytes',
    'total_with_scratch_bytes',
    'ops_per_sample',
  ].join(',');

  const rows = result.candidates.map((c) =>
    [
      c.id,
      paretoIds.has(c.id) ? 'true' : 'false',
      c.spec.family,
      c.spec.strategy,
      c.spec.stages,
      c.spec.baseGain.toFixed(4),
      c.systemClass,
      c.mixingTime.valid ? 'true' : 'false',
      c.mixingTimeMs !== null ? c.mixingTimeMs.toFixed(3) : '',
      c.mixingTime.earlyNed50ms !== null ? c.mixingTime.earlyNed50ms.toFixed(5) : '',
      c.earlyNed100ms !== null ? c.earlyNed100ms.toFixed(5) : '',
      c.meanLateNed !== null ? c.meanLateNed.toFixed(5) : '',
      c.colorationPeriodicity !== null ? c.colorationPeriodicity.toFixed(5) : '',
      c.crestFactorDb !== null ? c.crestFactorDb.toFixed(3) : '',
      c.stereo.lateIacc.toFixed(5),
      c.memory.delayBufferBytes,
      c.memory.totalWithScratchBytes,
      c.opsPerSample,
    ].join(','),
  );

  return [header, ...rows].join('\n');
}

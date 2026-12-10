/**
 * All-Pass Diffuser Bank Builder & Per-Stage Diffusion Profiler — Candles M3.1 (M3.1.4 & M3.1.7)
 *
 * Provides:
 *   1. Expanded visual-graph / macro generator using primitive `allpass` nodes (2, 3, 4, 6, 8 stages)
 *      for both macro insertion AND equivalence testing against the specialized `diffuserBank` causal node.
 *   2. Non-destructive per-stage diffusion profiler (`measureDiffusionByStage`) that computes
 *      NED, mixing time (guarded), crest factor, coloration periodicity, and impulse energy after
 *      Stage 1, Stage 2, ..., Stage N without mutating any musical graph.
 */

import { NODE_TYPES } from '../../config/nodeTypes';
import { VisualEdgeLike, VisualNodeLike } from '../contract/types';
import {
  computeCrestFactor,
  computeSignalEnergy,
  simulateCascadeAllpassRef,
} from './allpassMath';
import {
  CoefficientPattern,
  generateCoefficientPattern,
} from './coefficientPatterns';
import {
  DelayDistributionResult,
  DelayDistributionStrategy,
  generateDelayDistribution,
} from './delayDistribution';
import {
  ColorationMetrics,
  evaluateColorationMetrics,
  evaluateGuardedMixingTime,
  GuardedMixingTimeResult,
} from './paretoAndColoration';

export interface DiffuserBankSpec {
  stages: number;
  sampleRate: number;
  strategy: DelayDistributionStrategy;
  minDelayMs: number;
  maxDelayMs: number;
  totalDelayBudgetMs?: number;
  seed?: number;
  customDelaysMs?: number[];
  pattern: CoefficientPattern;
  baseGain: number;
  endGain?: number;
  customGains?: number[];
}

export interface StageProfileEntry {
  stageCount: number;
  stageDelayMs: number;
  stageDelaySamples: number;
  stageGain: number;
  cumulativeDelayMs: number;
  cumulativeDelaySamples: number;
  cumulativeDelayBytesStereoF32: number;
  impulseEnergy: number;
  crestFactorLinear: number;
  crestFactorDb: number;
  mixingTime: GuardedMixingTimeResult;
  coloration: ColorationMetrics;
}

export interface DiffuserBankStageProfile {
  ok: boolean;
  sampleRate: number;
  stages: number;
  distribution: DelayDistributionResult;
  gains: number[];
  stageProfiles: StageProfileEntry[];
  error?: string;
}

function makeVisualNode(
  id: string,
  type: keyof typeof NODE_TYPES,
  x: number,
  y: number,
  paramOverrides: Record<string, number | string> = {},
  label?: string,
): VisualNodeLike {
  const def = NODE_TYPES[type] as any;
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(paramOverrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return {
    id,
    type,
    position: { x, y },
    data: {
      ...def,
      label: label ?? def.label,
      params,
    },
  };
}

/**
 * Builds a complete standalone visual graph containing an expanded N-stage cascade of
 * primitive `allpass` nodes (AudioIn -> AP1 -> AP2 -> ... -> APN -> AudioOut).
 * Used for both macro expansion and mathematical equivalence verification against `diffuserBank`.
 */
export function buildExpandedDiffuserBankGraph(
  spec: DiffuserBankSpec,
  options: { idPrefix?: string; includeIO?: boolean; originX?: number; originY?: number } = {},
): {
  ok: boolean;
  nodes: VisualNodeLike[];
  edges: VisualEdgeLike[];
  distribution: DelayDistributionResult;
  gains: number[];
  error?: string;
} {
  const dist = generateDelayDistribution({
    strategy: spec.strategy,
    stages: spec.stages,
    sampleRate: spec.sampleRate,
    minDelayMs: spec.minDelayMs,
    maxDelayMs: spec.maxDelayMs,
    totalDelayBudgetMs: spec.totalDelayBudgetMs,
    seed: spec.seed,
    customDelaysMs: spec.customDelaysMs,
  });

  if (!dist.ok) {
    return {
      ok: false,
      nodes: [],
      edges: [],
      distribution: dist,
      gains: [],
      error: dist.error,
    };
  }

  const coeff = generateCoefficientPattern({
    pattern: spec.pattern,
    stages: spec.stages,
    baseGain: spec.baseGain,
    endGain: spec.endGain,
    customGains: spec.customGains,
  });

  const prefix = options.idPrefix ?? 'ap';
  const includeIO = options.includeIO !== false;
  const ox = options.originX ?? 80;
  const oy = options.originY ?? 180;
  const nodes: VisualNodeLike[] = [];
  const edges: VisualEdgeLike[] = [];

  if (includeIO) {
    nodes.push(makeVisualNode(`${prefix}_in`, 'audioIn', ox, oy));
  }

  let prevId = includeIO ? `${prefix}_in` : null;
  for (let i = 0; i < spec.stages; i++) {
    const id = `${prefix}_stage_${i + 1}`;
    const col = i % 4;
    const row = Math.floor(i / 4);
    nodes.push(
      makeVisualNode(
        id,
        'allpass',
        ox + 220 + col * 220,
        oy + row * 170,
        {
          delayMs: dist.delaysMs[i],
          gain: coeff.gains[i],
        },
        `All-Pass ${i + 1}`,
      ),
    );
    if (prevId) {
      edges.push({
        id: `${prefix}_e_${i}`,
        source: prevId,
        target: id,
        sourceHandle: 'out',
        targetHandle: 'in-1',
        data: { sourceChannel: 'both', targetChannel: 'both' },
      });
    }
    prevId = id;
  }

  if (includeIO && prevId) {
    const outId = `${prefix}_out`;
    nodes.push(
      makeVisualNode(outId, 'audioOut', ox + 220 + Math.min(spec.stages, 4) * 220, oy, {
        gain: 1.0,
        limiter: 0,
      }),
    );
    edges.push({
      id: `${prefix}_e_out`,
      source: prevId,
      target: outId,
      sourceHandle: 'out',
      targetHandle: 'in-1',
      data: { sourceChannel: 'both', targetChannel: 'both' },
    });
  }

  return {
    ok: true,
    nodes,
    edges,
    distribution: dist,
    gains: coeff.gains,
  };
}

/**
 * M3.1.7 — Non-destructive per-stage diffusion profiler.
 * Measures echo density growth, mixing time, crest factor collapse, and coloration
 * stage-by-stage from Stage 1 up to Stage N.
 */
export function measureDiffusionByStage(
  spec: DiffuserBankSpec,
  options: { durationSec?: number } = {},
): DiffuserBankStageProfile {
  const dist = generateDelayDistribution({
    strategy: spec.strategy,
    stages: spec.stages,
    sampleRate: spec.sampleRate,
    minDelayMs: spec.minDelayMs,
    maxDelayMs: spec.maxDelayMs,
    totalDelayBudgetMs: spec.totalDelayBudgetMs,
    seed: spec.seed,
    customDelaysMs: spec.customDelaysMs,
  });

  if (!dist.ok) {
    return {
      ok: false,
      sampleRate: spec.sampleRate,
      stages: spec.stages,
      distribution: dist,
      gains: [],
      stageProfiles: [],
      error: dist.error,
    };
  }

  const coeff = generateCoefficientPattern({
    pattern: spec.pattern,
    stages: spec.stages,
    baseGain: spec.baseGain,
    endGain: spec.endGain,
    customGains: spec.customGains,
  });

  const durationSec = options.durationSec ?? 1.5;
  const totalSamples = Math.max(4096, Math.round(spec.sampleRate * durationSec));
  const impulse = new Float64Array(totalSamples);
  impulse[0] = 1.0;

  const stageProfiles: StageProfileEntry[] = [];
  let cumulativeSamples = 0;

  for (let k = 1; k <= spec.stages; k++) {
    const delaysSub = dist.effectiveSamples.slice(0, k);
    const gainsSub = coeff.gains.slice(0, k);
    cumulativeSamples += dist.effectiveSamples[k - 1];

    const ir64 = simulateCascadeAllpassRef(impulse, delaysSub, gainsSub);
    const ir32 = Float32Array.from(ir64);
    const energy = computeSignalEnergy(ir64);
    const crestLin = computeCrestFactor(ir64);
    const crestDb = crestLin > 1e-12 ? 20 * Math.log10(crestLin) : 0;
    const mixingTime = evaluateGuardedMixingTime(ir32, spec.sampleRate);
    const coloration = evaluateColorationMetrics(ir32, spec.sampleRate, 'LTI');

    stageProfiles.push({
      stageCount: k,
      stageDelayMs: Number(dist.entries[k - 1].effectiveMs.toFixed(4)),
      stageDelaySamples: dist.effectiveSamples[k - 1],
      stageGain: coeff.gains[k - 1],
      cumulativeDelayMs: Number(((cumulativeSamples / spec.sampleRate) * 1000).toFixed(4)),
      cumulativeDelaySamples: cumulativeSamples,
      cumulativeDelayBytesStereoF32: delaysSub.reduce((s, d) => s + (d + 8) * 4 * 2, 0),
      impulseEnergy: Number(energy.toFixed(6)),
      crestFactorLinear: Number(crestLin.toFixed(4)),
      crestFactorDb: Number(crestDb.toFixed(3)),
      mixingTime,
      coloration,
    });
  }

  return {
    ok: true,
    sampleRate: spec.sampleRate,
    stages: spec.stages,
    distribution: dist,
    gains: coeff.gains,
    stageProfiles,
  };
}

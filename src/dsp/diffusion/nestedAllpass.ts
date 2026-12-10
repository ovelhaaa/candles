/**
 * Strictly Causal Nested All-Pass Network Builder & Validator — Candles M3.1 (M3.1.8 & M3.1.9)
 *
 * Implements Gardner (1992) / Schroeder generalized nested all-pass structures under strict
 * `causal_topological_v1` causality (ZERO implicit algebraic cycles!):
 *
 *   2-Level Nested All-Pass:
 *     A_outer(v)[n] = AllPass_inner( v_outer[n - D_outer] )
 *     v_outer[n]    = x[n] + g_outer * A_outer(v)[n]
 *     y[n]          = A_outer(v)[n] - g_outer * v_outer[n]
 *
 *   3-Level Nested All-Pass:
 *     Outer encloses Middle, which encloses Inner, each with an explicit strictly causal
 *     delay line D_k >= 1 sample BEFORE feedback closing.
 *
 * Because every outer loop feeds through `delay(D_k)` (D_k >= 1) BEFORE entering the inner
 * all-pass and closing feedback, both the specialized `nestedAllpass` node AND its expanded
 * visual primitive graph (`delay` + `allpass` + `math` feedback) are 100% causal with ZERO
 * algebraic cycles!
 */

import { NODE_TYPES } from '../../config/nodeTypes';
import { VisualEdgeLike, VisualNodeLike } from '../contract/types';
import {
  analyzeAnalyticalResponse,
  computeCrestFactor,
  computeSignalEnergy,
  evalNested2AllpassResponse,
  evalNested3AllpassResponse,
  FrequencyResponseSummary,
  simulateNestedAllpassRef,
} from './allpassMath';
import { clampAllpassGain } from './coefficientPatterns';
import {
  ColorationMetrics,
  evaluateColorationMetrics,
  evaluateGuardedMixingTime,
  GuardedMixingTimeResult,
} from './paretoAndColoration';

export interface NestedAllpassSpec {
  levels: 2 | 3;
  sampleRate: number;
  outerDelayMs: number;
  outerGain: number;
  midDelayMs?: number;
  midGain?: number;
  innerDelayMs: number;
  innerGain: number;
}

export interface NestedAllpassQualification {
  levels: 2 | 3;
  sampleRate: number;
  effectiveDelaysSamples: number[];
  effectiveGains: number[];
  totalDelaySamples: number;
  totalDelayBytesStereoF32: number;
  analyticalResponse: FrequencyResponseSummary;
  impulseEnergy: number;
  crestFactorLinear: number;
  crestFactorDb: number;
  mixingTime: GuardedMixingTimeResult;
  coloration: ColorationMetrics;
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
    data: { ...def, label: label ?? def.label, params },
  };
}

/**
 * Resolves and validates integer-sample delays & stability-clamped gains for a 2-level or 3-level
 * causal nested all-pass network.
 */
export function resolveNestedAllpassLevels(spec: NestedAllpassSpec): Array<{
  delaySamples: number;
  delayMs: number;
  gain: number;
}> {
  const sr = Math.max(8000, spec.sampleRate);
  const toLevel = (delayMs: number, gain: number) => {
    const dSamples = Math.max(1, Math.round((Math.max(0.1, delayMs) * sr) / 1000));
    const clamped = clampAllpassGain(gain, true).value;
    return {
      delaySamples: dSamples,
      delayMs: (dSamples / sr) * 1000,
      gain: clamped,
    };
  };

  if (spec.levels === 2) {
    return [
      toLevel(spec.outerDelayMs, spec.outerGain),
      toLevel(spec.innerDelayMs, spec.innerGain),
    ];
  }
  return [
    toLevel(spec.outerDelayMs, spec.outerGain),
    toLevel(spec.midDelayMs ?? (spec.outerDelayMs + spec.innerDelayMs) * 0.5, spec.midGain ?? spec.outerGain * 0.85),
    toLevel(spec.innerDelayMs, spec.innerGain),
  ];
}

/**
 * Builds an explicitly expanded, 100% causal visual primitive graph equivalent to a 2-level
 * Nested All-Pass using only existing Candles primitives (`delay`, `allpass`, `math`):
 *   - `v_node` (`math`): `a + g_out * b`  (a = input x, b = inner_out)
 *   - `d_out`  (`delay`, feedback=0): delays `v_outer` by `D_outer` (breaks the feedback cycle causally!)
 *   - `ap_in`  (`allpass`): processes `v_outer[n - D_outer]` -> `a_out`
 *   - `y_node` (`math`): `a - g_out * b`  (a = a_out, b = v_outer)
 *
 * Notice the causal loop: `v_node -> d_out (D>=1) -> ap_in -> v_node` has strictly positive delay >= D_outer!
 */
export function buildExpandedNested2Graph(
  spec: Omit<NestedAllpassSpec, 'levels'>,
  options: { idPrefix?: string; includeIO?: boolean; originX?: number; originY?: number } = {},
): { nodes: VisualNodeLike[]; edges: VisualEdgeLike[]; resolved: ReturnType<typeof resolveNestedAllpassLevels> } {
  const resolved = resolveNestedAllpassLevels({ ...spec, levels: 2 });
  const [outer, inner] = resolved;
  const p = options.idPrefix ?? 'nested2';
  const ox = options.originX ?? 80;
  const oy = options.originY ?? 180;
  const includeIO = options.includeIO !== false;

  const nodes: VisualNodeLike[] = [];
  const edges: VisualEdgeLike[] = [];

  if (includeIO) {
    nodes.push(makeVisualNode(`${p}_in`, 'audioIn', ox, oy));
  }

  const gStr = outer.gain.toFixed(6);
  const vId = `${p}_v_sum`;
  const dId = `${p}_outer_delay`;
  const apId = `${p}_inner_ap`;
  const yId = `${p}_y_out`;

  nodes.push(
    makeVisualNode(vId, 'math', ox + 200, oy, { expression: `a + (${gStr}) * b` }, 'Nested Outer Sum (v)'),
    makeVisualNode(dId, 'delay', ox + 420, oy + 120, { delayMs: outer.delayMs, feedback: 0 }, 'Outer Delay (D_out)'),
    makeVisualNode(apId, 'allpass', ox + 640, oy + 120, { delayMs: inner.delayMs, gain: inner.gain }, 'Inner All-Pass'),
    makeVisualNode(yId, 'math', ox + 860, oy, { expression: `a - (${gStr}) * b` }, 'Nested Output (y)'),
  );

  if (includeIO) {
    edges.push({
      id: `${p}_e_in`,
      source: `${p}_in`,
      target: vId,
      sourceHandle: 'out',
      targetHandle: 'in-1',
      data: { sourceChannel: 'both', targetChannel: 'both' },
    });
  }

  edges.push(
    {
      id: `${p}_e_v_to_d`,
      source: vId,
      target: dId,
      sourceHandle: 'out',
      targetHandle: 'in-1',
      data: { sourceChannel: 'both', targetChannel: 'both' },
    },
    {
      id: `${p}_e_d_to_ap`,
      source: dId,
      target: apId,
      sourceHandle: 'out',
      targetHandle: 'in-1',
      data: { sourceChannel: 'both', targetChannel: 'both' },
    },
    {
      id: `${p}_e_ap_fb_v`,
      source: apId,
      target: vId,
      sourceHandle: 'out',
      targetHandle: 'in-2',
      data: { sourceChannel: 'both', targetChannel: 'both' },
    },
    {
      id: `${p}_e_ap_to_y`,
      source: apId,
      target: yId,
      sourceHandle: 'out',
      targetHandle: 'in-1',
      data: { sourceChannel: 'both', targetChannel: 'both' },
    },
    {
      id: `${p}_e_v_to_y`,
      source: vId,
      target: yId,
      sourceHandle: 'out',
      targetHandle: 'in-2',
      data: { sourceChannel: 'both', targetChannel: 'both' },
    },
  );

  if (includeIO) {
    nodes.push(makeVisualNode(`${p}_out`, 'audioOut', ox + 1080, oy, { gain: 1.0, limiter: 0 }));
    edges.push({
      id: `${p}_e_out`,
      source: yId,
      target: `${p}_out`,
      sourceHandle: 'out',
      targetHandle: 'in-1',
      data: { sourceChannel: 'both', targetChannel: 'both' },
    });
  }

  return { nodes, edges, resolved };
}

/**
 * Independent analytical + time-domain qualification of a 2-level or 3-level nested all-pass.
 */
export function qualifyNestedAllpass(
  spec: NestedAllpassSpec,
  options: { durationSec?: number; dftBins?: number } = {},
): NestedAllpassQualification {
  const levels = resolveNestedAllpassLevels(spec);
  const durationSec = options.durationSec ?? 1.5;
  const n = Math.max(4096, Math.round(spec.sampleRate * durationSec));
  const impulse = new Float64Array(n);
  impulse[0] = 1.0;

  const ir64 = simulateNestedAllpassRef(impulse, levels);
  const ir32 = Float32Array.from(ir64);

  const analyticalResponse =
    spec.levels === 2
      ? analyzeAnalyticalResponse(
          (w) =>
            evalNested2AllpassResponse(
              w,
              levels[0].delaySamples,
              levels[0].gain,
              levels[1].delaySamples,
              levels[1].gain,
            ),
          options.dftBins ?? 1024,
        )
      : analyzeAnalyticalResponse(
          (w) =>
            evalNested3AllpassResponse(
              w,
              levels[0].delaySamples,
              levels[0].gain,
              levels[1].delaySamples,
              levels[1].gain,
              levels[2].delaySamples,
              levels[2].gain,
            ),
          options.dftBins ?? 1024,
        );

  const impulseEnergy = computeSignalEnergy(ir64);
  const crestLin = computeCrestFactor(ir64);
  const crestDb = crestLin > 1e-12 ? 20 * Math.log10(crestLin) : 0;
  const totalDelaySamples = levels.reduce((s, lv) => s + lv.delaySamples, 0);

  return {
    levels: spec.levels,
    sampleRate: spec.sampleRate,
    effectiveDelaysSamples: levels.map((lv) => lv.delaySamples),
    effectiveGains: levels.map((lv) => lv.gain),
    totalDelaySamples,
    totalDelayBytesStereoF32: levels.reduce((s, lv) => s + (lv.delaySamples + 8) * 4 * 2, 0),
    analyticalResponse,
    impulseEnergy: Number(impulseEnergy.toFixed(6)),
    crestFactorLinear: Number(crestLin.toFixed(4)),
    crestFactorDb: Number(crestDb.toFixed(3)),
    mixingTime: evaluateGuardedMixingTime(ir32, spec.sampleRate),
    coloration: evaluateColorationMetrics(ir32, spec.sampleRate, 'LTI'),
  };
}

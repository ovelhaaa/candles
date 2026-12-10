/**
 * Candles Causal Execution Engine Public API — Milestone M2.2
 *
 * Headless / offline deterministic DSP execution engine driven strictly by
 * validated Graph IR Schema v2 (`causal_topological_v1`).
 *
 * IMPORTANT BOUNDARY:
 * - AudioWorklet live playback and default Analysis Panel UI remain on
 *   `legacy_jacobi_1sample` until Milestone M2.3.
 * - Zero React/DOM/WebAudio dependencies.
 */

import {
  compileDspGraph,
  CompileOptions,
  CompileResult,
  compileVisualGraph,
  GraphIR,
} from '../compiler';
import { DspGraph, MacroDefLike, VisualEdgeLike, VisualNodeLike } from '../contract/types';
import {
  CausalExecutor,
  ExecutorOptions,
  ExecutorPrepareResult,
} from './contract/executorTypes';
import { CandlesCausalExecutor, createCausalExecutor } from './runtime/causalExecutor';

export interface CompileAndPrepareResult {
  ok: boolean;
  compileResult: CompileResult;
  prepareResult: ExecutorPrepareResult | null;
  executor: CausalExecutor | null;
}

export function compileAndPrepareCausalExecutor(
  graph: DspGraph,
  compileOptions: CompileOptions = {},
  executorOptions: ExecutorOptions = {},
): CompileAndPrepareResult {
  const compileResult = compileDspGraph(graph, {
    ...compileOptions,
    temporalSemantics: 'causal_topological_v1',
  });
  if (!compileResult.ok || !compileResult.ir) {
    return { ok: false, compileResult, prepareResult: null, executor: null };
  }
  const executor = createCausalExecutor();
  const prepareResult = executor.prepare(compileResult.ir, executorOptions);
  if (!prepareResult.ok) {
    executor.dispose();
    return { ok: false, compileResult, prepareResult, executor: null };
  }
  return { ok: true, compileResult, prepareResult, executor };
}

export function compileVisualAndPrepareCausalExecutor(
  nodes: VisualNodeLike[],
  edges: VisualEdgeLike[],
  macros: Record<string, MacroDefLike> = {},
  compileOptions: CompileOptions = {},
  executorOptions: ExecutorOptions = {},
): CompileAndPrepareResult {
  const compileResult = compileVisualGraph(nodes, edges, macros, {
    ...compileOptions,
    temporalSemantics: 'causal_topological_v1',
  });
  if (!compileResult.ok || !compileResult.ir) {
    return { ok: false, compileResult, prepareResult: null, executor: null };
  }
  const executor = createCausalExecutor();
  const prepareResult = executor.prepare(compileResult.ir, executorOptions);
  if (!prepareResult.ok) {
    executor.dispose();
    return { ok: false, compileResult, prepareResult, executor: null };
  }
  return { ok: true, compileResult, prepareResult, executor };
}

export function prepareCausalExecutorFromIR(
  ir: GraphIR,
  options: ExecutorOptions = {},
): { ok: boolean; prepareResult: ExecutorPrepareResult; executor: CausalExecutor | null } {
  const executor = createCausalExecutor();
  const prepareResult = executor.prepare(ir, options);
  if (!prepareResult.ok) {
    executor.dispose();
    return { ok: false, prepareResult, executor: null };
  }
  return { ok: true, prepareResult, executor };
}

export * from './contract/executorTypes';
export {
  estimatePlanMemoryPreflight,
  InstructionOpcode,
  prepareCausalPlan,
  resolveMemoryLimits,
} from './preparation/preparePlan';
export { CandlesCausalExecutor, createCausalExecutor };

import { Edge, Node } from '@xyflow/react';
import { MacroDefLike } from '../dsp/contract/types';
import { normalizeDspGraph } from '../dsp/graph/normalizeGraph';
import { analyzeDspCycles } from '../dsp/diagnostics/validateGraph';

/**
 * Analyzes feedback cycles using the unified DSP graph normalizer and
 * causality-aware cycle analyzer.
 *
 * Distinguishes algebraic (zero-delay) loops from causal feedback loops.
 * Respects bypassed delay nodes and direct-feedthrough primitives (e.g. allpass with g != 0).
 */
export function analyzeCycles(
  nodes: Node[],
  edges: Edge[],
  macros: Record<string, MacroDefLike> = {},
): { zeroDelayEdges: string[]; validFeedbackEdges: string[]; causalFeedbackEdges: string[] } {
  const normalized = normalizeDspGraph(nodes as any, edges as any, macros);
  const cycles = analyzeDspCycles(normalized.graph);
  return {
    zeroDelayEdges: cycles.zeroDelayEdges,
    validFeedbackEdges: cycles.causalFeedbackEdges,
    causalFeedbackEdges: cycles.causalFeedbackEdges,
  };
}

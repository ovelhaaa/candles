/**
 * Explicit Temporal Semantics & Versioning Contract — Candles M2.1 (M2.1.5)
 *
 * Strictly separates:
 *   - `legacy_jacobi_1sample`: Current active audio & offline runtime (M1.1–M2.1),
 *     where every graph edge introduces an implicit 1-sample unit delay.
 *   - `causal_topological_v1`: Target M2 Graph Compiler semantics, where instantaneous
 *     paths propagate in topological order within sample `n` and only explicit state
 *     reads break feedback cycles. Compiled and verified in M2.1; execution engine
 *     is deferred to M2.2.
 *
 * ZERO React/UI dependencies.
 */

export type TemporalSemantics = 'legacy_jacobi_1sample' | 'causal_topological_v1';

export const GRAPH_IR_SCHEMA_VERSION = 2 as const;
export const GRAPH_COMPILER_VERSION = 'candles-compiler-m2.2.0' as const;
export const GRAPH_EXECUTOR_VERSION = 'candles-causal-executor-m2.2.0' as const;
export const SUPPORTED_DSP_CONTRACT_SCHEMA_VERSION = 1 as const;

export const GRAPH_IR_EXECUTION_NOTICE = 'causal_execution_headless_qualified_m2_2' as const;
export type GraphIRExecutionNotice = typeof GRAPH_IR_EXECUTION_NOTICE;

export interface TemporalSemanticsDescriptor {
  id: TemporalSemantics;
  label: string;
  executableInCurrentMilestone: boolean;
  compilableInCurrentMilestone: boolean;
  description: string;
}

export const TEMPORAL_SEMANTICS_REGISTRY: Record<TemporalSemantics, TemporalSemanticsDescriptor> = {
  legacy_jacobi_1sample: {
    id: 'legacy_jacobi_1sample',
    label: 'Legacy Jacobi (1-sample per edge)',
    executableInCurrentMilestone: true,
    compilableInCurrentMilestone: false,
    description:
      'Active AudioWorklet & default UI Analysis runtime semantics: every graph edge reads the previous sample output of its source node.',
  },
  causal_topological_v1: {
    id: 'causal_topological_v1',
    label: 'Causal Topological v1 (Headless & Offline Qualified in M2.2)',
    executableInCurrentMilestone: true,
    compilableInCurrentMilestone: true,
    description:
      'M2 causal execution semantics: instantaneous dependencies execute in topological order within sample n; feedback cycles are valid only when broken by explicit state reads (z^-1 or greater). Qualified in headless/offline M2.2 executor; AudioWorklet live playback remains legacy until M2.3.',
  },
};

export function isKnownTemporalSemantics(value: unknown): value is TemporalSemantics {
  return value === 'legacy_jacobi_1sample' || value === 'causal_topological_v1';
}

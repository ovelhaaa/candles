/**
 * Formal Compiler Diagnostic Codes & Factory Helpers — Candles M2.1 (M2.1.21)
 *
 * Pure data constructors (no React/UI dependencies).
 */

import {
  CompilerDiagnostic,
  CompilerDiagnosticCode,
  CompilerDiagnosticSeverity,
} from '../contract/irTypes';

export const COMPILER_DIAGNOSTIC_CATALOG: Record<
  CompilerDiagnosticCode,
  { defaultSeverity: CompilerDiagnosticSeverity; summary: string }
> = {
  ALGEBRAIC_CYCLE: {
    defaultSeverity: 'error',
    summary: 'Zero-delay algebraic feedback loop detected in the instantaneous dependency subgraph.',
  },
  UNSUPPORTED_PRIMITIVE_LOWERING: {
    defaultSeverity: 'error',
    summary: 'Primitive type is not supported by the M2.1 IR lowering pass.',
  },
  UNKNOWN_TEMPORAL_DEPENDENCY: {
    defaultSeverity: 'error',
    summary: 'Primitive or port lacks a formal temporal direct-feedthrough contract.',
  },
  INVALID_PORT_DEPENDENCY: {
    defaultSeverity: 'error',
    summary: 'Edge references an invalid or undeclared port for the target or source primitive.',
  },
  INVALID_STATE_ORDER: {
    defaultSeverity: 'error',
    summary: 'State write was scheduled before a required same-sample state read.',
  },
  UNRESOLVED_SIGNAL_SLOT: {
    defaultSeverity: 'error',
    summary: 'Operation references a signal slot that was not produced or defined prior to use.',
  },
  INVALID_EXECUTION_SCHEDULE: {
    defaultSeverity: 'error',
    summary: 'Independent schedule verifier rejected the generated execution order.',
  },
  MEMORY_BUDGET_EXCEEDED: {
    defaultSeverity: 'error',
    summary: 'Planned DSP memory footprint exceeds the configured operational budget.',
  },
  PARAMETER_REQUIRES_RECOMPILE: {
    defaultSeverity: 'info',
    summary: 'Modifying this parameter can alter direct feedthrough, topology, or buffer requirements and requires recompilation.',
  },
  BYPASS_INVALIDATES_CAUSALITY: {
    defaultSeverity: 'error',
    summary: 'Bypassing a stateful delay node introduced instantaneous direct feedthrough inside a feedback loop.',
  },
  LEGACY_ONLY_GRAPH: {
    defaultSeverity: 'warning',
    summary: 'Graph can execute only under legacy_jacobi_1sample semantics because it contains algebraic cycles under causal_topological_v1.',
  },
  INVALID_IR_SCHEMA: {
    defaultSeverity: 'error',
    summary: 'Serialized Graph IR failed strict schema, reference, or integrity validation.',
  },
  UNSUPPORTED_IR_VERSION: {
    defaultSeverity: 'error',
    summary: 'Graph IR schema version is not supported for execution (requires IR schema v2).',
  },
  INVALID_PARAMETER_VALUE: {
    defaultSeverity: 'error',
    summary: 'Graph IR parameter slot contains an incomplete, malformed, non-finite, or mismatched typed value.',
  },
  INVALID_PORT_BINDING: {
    defaultSeverity: 'error',
    summary: 'Graph IR operation has missing, duplicate, or inconsistent explicit port bindings.',
  },
  UNSAFE_EXPRESSION: {
    defaultSeverity: 'error',
    summary: 'Math expression failed safe AST parsing or contains disallowed tokens/functions.',
  },
  MISSING_AUDIO_ASSET: {
    defaultSeverity: 'warning',
    summary: 'audioFile node requires external PCM audio buffers to be supplied to the executor at runtime.',
  },
};

export function createCompilerDiagnostic(
  code: CompilerDiagnosticCode,
  message: string,
  details: Partial<Omit<CompilerDiagnostic, 'code' | 'message'>> = {},
): CompilerDiagnostic {
  const catalog = COMPILER_DIAGNOSTIC_CATALOG[code];
  return {
    code,
    severity: details.severity ?? catalog.defaultSeverity,
    message,
    nodeIds: details.nodeIds ? [...details.nodeIds] : [],
    edgeIds: details.edgeIds ? [...details.edgeIds] : [],
    portIds: details.portIds ? [...details.portIds] : [],
    operationIds: details.operationIds ? [...details.operationIds] : [],
    ...(details.cyclePath ? { cyclePath: [...details.cyclePath] } : {}),
    ...(details.suggestion ? { suggestion: details.suggestion } : {}),
  };
}

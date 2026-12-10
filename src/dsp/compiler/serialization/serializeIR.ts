/**
 * Canonical Graph IR v2 Serialization, Signatures & Strict Deserialization — Candles M2.2
 *
 * - Zero dynamic code execution (`eval` / `Function` never used).
 * - Protects against prototype pollution (`__proto__`, `constructor`, `prototype`).
 * - Deterministic SHA-256 signatures over canonical sorted JSON (excluding volatile fields).
 * - Strict round-trip deserialization & deep validation via `validateGraphIR()`.
 */

import { DspGraph } from '../../contract/types';
import {
  CompilerDiagnostic,
  GraphIR,
  GraphIRSignatures,
} from '../contract/irTypes';
import { TemporalSemantics } from '../contract/temporalSemantics';
import { createCompilerDiagnostic } from '../diagnostics/compilerDiagnostics';
import { canonicalJsonStringify, sha256Hex } from '../utils/sha256';
import { validateGraphIR } from '../validation/validateGraphIR';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Permutation-invariant SHA-256 signature of normalized DspGraph + temporalSemantics.
 */
export function computeSourceGraphSignature(
  graph: DspGraph,
  temporalSemantics: TemporalSemantics,
): string {
  const canonicalNodes = [...graph.nodes]
    .sort((a, b) => compareStrings(a.id, b.id))
    .map((n) => ({
      id: n.id,
      type: n.type,
      bypassed: Boolean(n.bypassed),
      parameters: n.parameters,
    }));

  const canonicalEdges = [...graph.edges]
    .map((e) => ({
      id: e.id,
      sourceNodeId: e.sourceNodeId,
      sourcePortId: e.sourcePortId,
      targetNodeId: e.targetNodeId,
      targetPortId: e.targetPortId,
      routing: e.routing,
    }))
    .sort((a, b) =>
      compareStrings(
        `${a.targetNodeId}\u0000${a.targetPortId}\u0000${a.sourceNodeId}\u0000${a.sourcePortId}\u0000${a.routing.source}\u0000${a.routing.target}\u0000${a.id}`,
        `${b.targetNodeId}\u0000${b.targetPortId}\u0000${b.sourceNodeId}\u0000${b.sourcePortId}\u0000${b.routing.source}\u0000${b.routing.target}\u0000${b.id}`,
      ),
    );

  return sha256Hex(
    canonicalJsonStringify({
      schemaVersion: graph.schemaVersion,
      temporalSemantics,
      nodes: canonicalNodes,
      edges: canonicalEdges,
    }),
  );
}

/**
 * Computes the integrity hash over all fields of GraphIR except `signatures.integrityHashSha256`.
 */
export function computeGraphIRIntegrityHash(
  ir: Omit<GraphIR, 'signatures'> & { signatures: Omit<GraphIRSignatures, 'integrityHashSha256'> },
): string {
  return sha256Hex(
    canonicalJsonStringify({
      irSchemaVersion: ir.irSchemaVersion,
      compilerVersion: ir.compilerVersion,
      dspContractVersion: ir.dspContractVersion,
      temporalSemantics: ir.temporalSemantics,
      executionNotice: ir.executionNotice,
      conservativeCausality: ir.conservativeCausality,
      sampleRate: ir.sampleRate,
      memoryProfile: ir.memoryProfile,
      sourceSummary: ir.sourceSummary,
      nodeTemporalResolutions: ir.nodeTemporalResolutions,
      causalityAssumptions: ir.causalityAssumptions,
      signalSlots: ir.signalSlots,
      parameterSlots: ir.parameterSlots,
      stateSlots: ir.stateSlots,
      bufferSlots: ir.bufferSlots,
      routingDescriptors: ir.routingDescriptors,
      operations: ir.operations,
      dependencies: ir.dependencies,
      dependencyAnalysis: ir.dependencyAnalysis,
      schedule: ir.schedule,
      resourcePlan: ir.resourcePlan,
      diagnostics: ir.diagnostics,
      signatures: {
        sourceGraphSignature: ir.signatures.sourceGraphSignature,
        compilationSignature: ir.signatures.compilationSignature,
        scheduleSignature: ir.signatures.scheduleSignature,
      },
    }),
  );
}

export function computeGraphIRSignatures(
  graph: DspGraph,
  irCore: Omit<GraphIR, 'signatures'>,
): GraphIRSignatures {
  const sourceGraphSignature = computeSourceGraphSignature(graph, irCore.temporalSemantics);
  const compilationSignature = sha256Hex(
    canonicalJsonStringify({
      irSchemaVersion: irCore.irSchemaVersion,
      compilerVersion: irCore.compilerVersion,
      temporalSemantics: irCore.temporalSemantics,
      conservativeCausality: irCore.conservativeCausality,
      sampleRate: irCore.sampleRate,
      memoryProfile: irCore.memoryProfile,
      causalityAssumptions: irCore.causalityAssumptions,
      signalSlots: irCore.signalSlots,
      parameterSlots: irCore.parameterSlots,
      stateSlots: irCore.stateSlots,
      bufferSlots: irCore.bufferSlots,
      routingDescriptors: irCore.routingDescriptors,
      operations: irCore.operations,
      dependencies: irCore.dependencies,
      schedule: irCore.schedule,
      resourcePlan: irCore.resourcePlan,
    }),
  );
  const scheduleSignature = irCore.schedule ? irCore.schedule.scheduleSignature : null;
  const integrityHashSha256 = computeGraphIRIntegrityHash({
    ...irCore,
    signatures: {
      sourceGraphSignature,
      compilationSignature,
      scheduleSignature,
    },
  });

  return {
    sourceGraphSignature,
    compilationSignature,
    scheduleSignature,
    integrityHashSha256,
  };
}

export function serializeGraphIR(ir: GraphIR, pretty = true): string {
  return canonicalJsonStringify(ir, pretty);
}

export interface DeserializedGraphIRResult {
  ok: boolean;
  ir: GraphIR | null;
  diagnostics: CompilerDiagnostic[];
}

function scanForbiddenKeysRaw(jsonStr: string): string | null {
  const match = jsonStr.match(/"(__proto__|constructor|prototype)"\s*:/);
  return match ? match[1] : null;
}

export function deserializeAndValidateGraphIR(
  jsonString: string,
  options: { requireExecutable?: boolean } = {},
): DeserializedGraphIRResult {
  const diagnostics: CompilerDiagnostic[] = [];

  if (typeof jsonString !== 'string' || jsonString.trim().length === 0) {
    diagnostics.push(
      createCompilerDiagnostic('INVALID_IR_SCHEMA', 'Graph IR payload must be a non-empty JSON string.'),
    );
    return { ok: false, ir: null, diagnostics };
  }

  const forbidden = scanForbiddenKeysRaw(jsonString);
  if (forbidden) {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        `Graph IR JSON contains forbidden prototype-pollution key "${forbidden}".`,
      ),
    );
    return { ok: false, ir: null, diagnostics };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonString, (key, value) => {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(`Forbidden key "${key}"`);
      }
      return value;
    });
  } catch (err) {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        `Malformed Graph IR JSON: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
    return { ok: false, ir: null, diagnostics };
  }

  return validateGraphIR(parsed, {
    requireExecutable: options.requireExecutable ?? false,
    verifyIntegrityHash: true,
  });
}

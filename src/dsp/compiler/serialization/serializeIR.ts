/**
 * Canonical Graph IR Serialization, Signatures & Strict Deserialization — Candles M2.1 (M2.1.24, M2.1.25)
 *
 * - Zero dynamic code execution (`eval` / `Function` never used).
 * - Protects against prototype pollution (`__proto__`, `constructor`, `prototype`).
 * - Deterministic SHA-256 signatures over canonical sorted JSON (excluding volatile fields).
 * - Strict round-trip deserialization & validation: verifies schema version, semantics,
 *   operation kinds, slot/dependency references, integrity hash, and independently re-runs
 *   `verifyExecutionSchedule()` on the deserialized schedule.
 */

import { DspGraph } from '../../contract/types';
import {
  CompilerDiagnostic,
  GraphIR,
  GraphIRSignatures,
  IROperationKind,
} from '../contract/irTypes';
import {
  GRAPH_IR_SCHEMA_VERSION,
  isKnownTemporalSemantics,
  TemporalSemantics,
} from '../contract/temporalSemantics';
import { createCompilerDiagnostic } from '../diagnostics/compilerDiagnostics';
import { computeScheduleSignature, verifyExecutionSchedule } from '../scheduling/topologicalSort';
import { canonicalJsonStringify, sha256Hex } from '../utils/sha256';

const VALID_OP_KINDS = new Set<IROperationKind>([
  'IO_INPUT',
  'IO_OUTPUT',
  'ROUTE_SIGNAL',
  'READ_STATE',
  'COMPUTE',
  'WRITE_STATE',
]);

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
export function computeGraphIRIntegrityHash(ir: Omit<GraphIR, 'signatures'> & { signatures: Omit<GraphIRSignatures, 'integrityHashSha256'> }): string {
  return sha256Hex(
    canonicalJsonStringify({
      irSchemaVersion: ir.irSchemaVersion,
      compilerVersion: ir.compilerVersion,
      dspContractVersion: ir.dspContractVersion,
      temporalSemantics: ir.temporalSemantics,
      executionNotice: ir.executionNotice,
      sampleRate: ir.sampleRate,
      memoryProfile: ir.memoryProfile,
      sourceSummary: ir.sourceSummary,
      nodeTemporalResolutions: ir.nodeTemporalResolutions,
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
      sampleRate: irCore.sampleRate,
      memoryProfile: irCore.memoryProfile,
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
  // Fast safe check for quoted prototype-pollution property names in raw JSON
  const match = jsonStr.match(/"(__proto__|constructor|prototype)"\s*:/);
  return match ? match[1] : null;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

export function deserializeAndValidateGraphIR(jsonString: string): DeserializedGraphIRResult {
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

  if (!isPlainRecord(parsed)) {
    diagnostics.push(
      createCompilerDiagnostic('INVALID_IR_SCHEMA', 'Graph IR root value must be a JSON object.'),
    );
    return { ok: false, ir: null, diagnostics };
  }

  // Schema version & core header checks
  if (parsed.irSchemaVersion !== GRAPH_IR_SCHEMA_VERSION) {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        `Unsupported or missing irSchemaVersion "${String(parsed.irSchemaVersion)}" (expected ${GRAPH_IR_SCHEMA_VERSION}).`,
      ),
    );
  }
  if (!isKnownTemporalSemantics(parsed.temporalSemantics)) {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        `Invalid or unsupported temporalSemantics "${String(parsed.temporalSemantics)}".`,
      ),
    );
  }
  if (parsed.executionNotice !== 'compile_only_causal_execution_deferred_to_m2_2') {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        `Invalid executionNotice "${String(parsed.executionNotice)}".`,
      ),
    );
  }
  if (typeof parsed.sampleRate !== 'number' || !Number.isFinite(parsed.sampleRate) || parsed.sampleRate <= 0) {
    diagnostics.push(
      createCompilerDiagnostic('INVALID_IR_SCHEMA', `Invalid sampleRate "${String(parsed.sampleRate)}".`),
    );
  }
  if (parsed.memoryProfile !== 'flexible' && parsed.memoryProfile !== 'compact') {
    diagnostics.push(
      createCompilerDiagnostic('INVALID_IR_SCHEMA', `Invalid memoryProfile "${String(parsed.memoryProfile)}".`),
    );
  }

  const requiredArrays = [
    'nodeTemporalResolutions',
    'signalSlots',
    'parameterSlots',
    'stateSlots',
    'bufferSlots',
    'routingDescriptors',
    'operations',
    'dependencies',
    'diagnostics',
  ] as const;

  for (const field of requiredArrays) {
    if (!Array.isArray(parsed[field])) {
      diagnostics.push(
        createCompilerDiagnostic('INVALID_IR_SCHEMA', `Graph IR field "${field}" must be an array.`),
      );
    }
  }
  if (!isPlainRecord(parsed.signatures) || !isPlainRecord(parsed.resourcePlan) || !isPlainRecord(parsed.dependencyAnalysis)) {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        'Graph IR must include object fields "signatures", "resourcePlan", and "dependencyAnalysis".',
      ),
    );
  }

  if (diagnostics.length > 0) {
    return { ok: false, ir: null, diagnostics };
  }

  const candidate = parsed as unknown as GraphIR;

  // Validate operations, kinds, and reference integrity
  const opIds = new Set<string>();
  const sigIds = new Set<string>(candidate.signalSlots.map((s) => s.id));
  const paramIds = new Set<string>(candidate.parameterSlots.map((p) => p.id));
  const stateIds = new Set<string>(candidate.stateSlots.map((s) => s.id));
  const bufIds = new Set<string>(candidate.bufferSlots.map((b) => b.id));

  for (const op of candidate.operations) {
    if (!op || typeof op.id !== 'string' || !VALID_OP_KINDS.has(op.kind)) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_IR_SCHEMA',
          `Operation "${String(op?.id)}" has invalid kind "${String(op?.kind)}".`,
        ),
      );
      continue;
    }
    if (opIds.has(op.id)) {
      diagnostics.push(
        createCompilerDiagnostic('INVALID_IR_SCHEMA', `Duplicate operation ID "${op.id}".`),
      );
    }
    opIds.add(op.id);
    for (const sId of op.inputSignalSlotIds) {
      if (!sigIds.has(sId)) {
        diagnostics.push(
          createCompilerDiagnostic(
            'UNRESOLVED_SIGNAL_SLOT',
            `Deserialized operation "${op.id}" references missing input signal slot "${sId}".`,
            { operationIds: [op.id] },
          ),
        );
      }
    }
    for (const sId of op.outputSignalSlotIds) {
      if (!sigIds.has(sId)) {
        diagnostics.push(
          createCompilerDiagnostic(
            'UNRESOLVED_SIGNAL_SLOT',
            `Deserialized operation "${op.id}" references missing output signal slot "${sId}".`,
            { operationIds: [op.id] },
          ),
        );
      }
    }
    for (const pId of op.parameterSlotIds) {
      if (!paramIds.has(pId)) {
        diagnostics.push(
          createCompilerDiagnostic(
            'INVALID_IR_SCHEMA',
            `Deserialized operation "${op.id}" references missing parameter slot "${pId}".`,
            { operationIds: [op.id] },
          ),
        );
      }
    }
    for (const stId of [...op.readStateSlotIds, ...op.writeStateSlotIds]) {
      if (!stateIds.has(stId)) {
        diagnostics.push(
          createCompilerDiagnostic(
            'INVALID_IR_SCHEMA',
            `Deserialized operation "${op.id}" references missing state slot "${stId}".`,
            { operationIds: [op.id] },
          ),
        );
      }
    }
    for (const bId of [...op.readBufferSlotIds, ...op.writeBufferSlotIds]) {
      if (!bufIds.has(bId)) {
        diagnostics.push(
          createCompilerDiagnostic(
            'INVALID_IR_SCHEMA',
            `Deserialized operation "${op.id}" references missing buffer slot "${bId}".`,
            { operationIds: [op.id] },
          ),
        );
      }
    }
  }

  for (const dep of candidate.dependencies) {
    if (!opIds.has(dep.fromOpId) || !opIds.has(dep.toOpId)) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_IR_SCHEMA',
          `Dependency "${dep.id}" references unknown operation (${dep.fromOpId} -> ${dep.toOpId}).`,
        ),
      );
    }
  }

  // Re-verify execution schedule independently if present
  if (candidate.schedule !== null) {
    if (!isPlainRecord(candidate.schedule) || !Array.isArray(candidate.schedule.orderedOperationIds)) {
      diagnostics.push(
        createCompilerDiagnostic('INVALID_EXECUTION_SCHEDULE', 'Deserialized schedule has invalid structure.'),
      );
    } else {
      const verification = verifyExecutionSchedule(
        candidate.operations,
        candidate.dependencies,
        candidate.signalSlots,
        candidate.parameterSlots,
        candidate.stateSlots,
        candidate.bufferSlots,
        candidate.schedule.orderedOperationIds,
      );
      if (!verification.valid) {
        diagnostics.push(
          createCompilerDiagnostic(
            'INVALID_EXECUTION_SCHEDULE',
            `Deserialized execution schedule failed independent verification: ${verification.errors.join(' | ')}`,
          ),
        );
      }
      const recomputedSchedSig = computeScheduleSignature(
        candidate.schedule.orderedOperationIds,
        candidate.dependencies,
      );
      if (recomputedSchedSig !== candidate.schedule.scheduleSignature) {
        diagnostics.push(
          createCompilerDiagnostic(
            'INVALID_IR_SCHEMA',
            `Schedule signature mismatch (expected ${recomputedSchedSig}, found ${candidate.schedule.scheduleSignature}).`,
          ),
        );
      }
    }
  }

  // Re-verify integrityHashSha256
  const expectedIntegrity = computeGraphIRIntegrityHash({
    ...candidate,
    signatures: {
      sourceGraphSignature: candidate.signatures.sourceGraphSignature,
      compilationSignature: candidate.signatures.compilationSignature,
      scheduleSignature: candidate.signatures.scheduleSignature,
    },
  });
  if (expectedIntegrity !== candidate.signatures.integrityHashSha256) {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        `Graph IR integrity hash mismatch: payload appears modified or corrupted (expected ${expectedIntegrity}, found ${candidate.signatures.integrityHashSha256}).`,
      ),
    );
  }

  if (diagnostics.some((d) => d.severity === 'error')) {
    return { ok: false, ir: null, diagnostics };
  }

  return { ok: true, ir: candidate, diagnostics };
}

/**
 * Deep Structural, Semantic & Security Validator for Untrusted Graph IR — Candles M2.2 (M2.2.0-E)
 *
 * Never trusts SHA-256 integrity hashes alone. Independently verifies:
 *  - Schema version === 2 (explicitly rejects v1 and unknown versions for execution)
 *  - Known temporal semantics (`causal_topological_v1` required for causal execution)
 *  - Valid finite positive sampleRate & memoryProfile
 *  - Non-null plain objects inside every array (signalSlots, parameterSlots, stateSlots,
 *    bufferSlots, routingDescriptors, operations, dependencies, diagnostics, causalityAssumptions)
 *  - Strict ID uniqueness across all tables
 *  - Full typed `ParameterSlot.value` (finite scalars, valid matrix dimensions/coefficients,
 *    safe validated math AST with zero `eval`/`new Function`)
 *  - Positive bounded buffer capacities & channel counts
 *  - Explicit `inputBindings` & `outputBindings` consistency with `inputPortIds`/`outputPortIds`
 *    and valid producer operations
 *  - Routing descriptor transfer validity & valid channel routing codes
 *  - Independent `verifyExecutionSchedule()` verification (including per-op CV ordering)
 *  - Schedule signature & canonical integrityHashSha256 verification
 *  - Zero error diagnostics & non-null schedule when `requireExecutable === true`
 *
 * Returns structured diagnostics without throwing uncaught exceptions.
 */

import { PRIMITIVE_SPECS } from '../../contract/primitives';
import { DspNodeType } from '../../contract/types';
import { validateSafeMathAst } from '../../primitives/safeMathExpr';
import {
  CompilerDiagnostic,
  GraphIR,
  IROperationKind,
} from '../contract/irTypes';
import {
  GRAPH_IR_EXECUTION_NOTICE,
  GRAPH_IR_SCHEMA_VERSION,
  isKnownTemporalSemantics,
} from '../contract/temporalSemantics';
import { createCompilerDiagnostic } from '../diagnostics/compilerDiagnostics';
import { computeScheduleSignature, verifyExecutionSchedule } from '../scheduling/topologicalSort';
import { computeGraphIRIntegrityHash } from '../serialization/serializeIR';

const VALID_OP_KINDS = new Set<IROperationKind>([
  'IO_INPUT',
  'IO_OUTPUT',
  'ROUTE_SIGNAL',
  'READ_STATE',
  'COMPUTE',
  'WRITE_STATE',
]);

const VALID_SOURCE_CHANNELS = new Set(['both', 'l', 'r', 'mono_sum']);
const VALID_TARGET_CHANNELS = new Set(['both', 'l', 'r']);
const VALID_MATRIX_KINDS = new Set(['zero', 'identity', 'permutation', 'hadamard4', 'householder8', 'generic']);
const VALID_NODE_TYPES = new Set<string>(Object.keys(PRIMITIVE_SPECS));

const MAX_BUFFER_CAPACITY_SAMPLES = 4_000_000; // hard sanity bound (~41s @ 96kHz)

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

export interface ValidateGraphIROptions {
  /** When true, requires schema v2, causal_topological_v1, non-null schedule, and zero IR errors */
  requireExecutable?: boolean;
  /** When true (default), verifies integrityHashSha256 and scheduleSignature */
  verifyIntegrityHash?: boolean;
}

export interface GraphIRValidationResult {
  ok: boolean;
  ir: GraphIR | null;
  diagnostics: CompilerDiagnostic[];
}

export function validateGraphIR(
  candidate: unknown,
  options: ValidateGraphIROptions = {},
): GraphIRValidationResult {
  const requireExecutable = options.requireExecutable ?? false;
  const verifyIntegrityHash = options.verifyIntegrityHash ?? true;
  const diagnostics: CompilerDiagnostic[] = [];

  if (!isPlainRecord(candidate)) {
    diagnostics.push(
      createCompilerDiagnostic('INVALID_IR_SCHEMA', 'Graph IR root value must be a plain JSON object.'),
    );
    return { ok: false, ir: null, diagnostics };
  }

  // 1. Version & top-level header checks
  const ver = candidate.irSchemaVersion;
  if (ver === 1) {
    diagnostics.push(
      createCompilerDiagnostic(
        'UNSUPPORTED_IR_VERSION',
        `Graph IR schema v1 is not executable in M2.2 (missing full typed parameters and explicit port bindings). Recompile with compiler v2 (expected irSchemaVersion === ${GRAPH_IR_SCHEMA_VERSION}).`,
      ),
    );
  } else if (ver !== GRAPH_IR_SCHEMA_VERSION) {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        `Unsupported or missing irSchemaVersion "${String(ver)}" (expected ${GRAPH_IR_SCHEMA_VERSION}).`,
      ),
    );
  }

  if (!isKnownTemporalSemantics(candidate.temporalSemantics)) {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        `Invalid or unsupported temporalSemantics "${String(candidate.temporalSemantics)}".`,
      ),
    );
  } else if (requireExecutable && candidate.temporalSemantics !== 'causal_topological_v1') {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        `Causal executor requires temporalSemantics === "causal_topological_v1" (found "${candidate.temporalSemantics}").`,
      ),
    );
  }

  if (candidate.executionNotice !== GRAPH_IR_EXECUTION_NOTICE) {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        `Invalid executionNotice "${String(candidate.executionNotice)}" (expected "${GRAPH_IR_EXECUTION_NOTICE}").`,
      ),
    );
  }

  if (typeof candidate.conservativeCausality !== 'boolean') {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        'Graph IR field "conservativeCausality" must be a boolean.',
      ),
    );
  }

  if (
    typeof candidate.sampleRate !== 'number' ||
    !Number.isFinite(candidate.sampleRate) ||
    candidate.sampleRate <= 0 ||
    candidate.sampleRate > 384000
  ) {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        `Invalid sampleRate "${String(candidate.sampleRate)}" (must be finite in (0, 384000]).`,
      ),
    );
  }

  if (candidate.memoryProfile !== 'flexible' && candidate.memoryProfile !== 'compact') {
    diagnostics.push(
      createCompilerDiagnostic('INVALID_IR_SCHEMA', `Invalid memoryProfile "${String(candidate.memoryProfile)}".`),
    );
  }

  const requiredArrays = [
    'nodeTemporalResolutions',
    'causalityAssumptions',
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
    if (!Array.isArray(candidate[field])) {
      diagnostics.push(
        createCompilerDiagnostic('INVALID_IR_SCHEMA', `Graph IR field "${field}" must be an array.`),
      );
    } else {
      const arr = candidate[field] as unknown[];
      for (let i = 0; i < arr.length; i++) {
        if (!isPlainRecord(arr[i])) {
          diagnostics.push(
            createCompilerDiagnostic(
              'INVALID_IR_SCHEMA',
              `Graph IR array "${field}" contains non-object element at index ${i}.`,
            ),
          );
          break;
        }
      }
    }
  }

  if (
    !isPlainRecord(candidate.signatures) ||
    !isPlainRecord(candidate.resourcePlan) ||
    !isPlainRecord(candidate.dependencyAnalysis) ||
    !isPlainRecord(candidate.sourceSummary)
  ) {
    diagnostics.push(
      createCompilerDiagnostic(
        'INVALID_IR_SCHEMA',
        'Graph IR must include object fields "signatures", "resourcePlan", "dependencyAnalysis", and "sourceSummary".',
      ),
    );
  }

  if (diagnostics.length > 0) {
    return { ok: false, ir: null, diagnostics };
  }

  const ir = candidate as unknown as GraphIR;

  // 2. Check existing IR diagnostics if execution is required
  if (requireExecutable) {
    const irErrors = ir.diagnostics.filter((d) => d.severity === 'error');
    if (irErrors.length > 0) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_IR_SCHEMA',
          `Cannot execute Graph IR that contains ${irErrors.length} compiler error diagnostic(s): ${irErrors[0].code}.`,
        ),
      );
    }
    if (ir.schedule === null) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_EXECUTION_SCHEDULE',
          'Cannot execute Graph IR with null execution schedule.',
        ),
      );
    }
  }

  // 3. Validate SignalSlots & unique IDs
  const sigIds = new Set<string>();
  const sigMap = new Map<string, (typeof ir.signalSlots)[number]>();
  for (const s of ir.signalSlots) {
    if (typeof s.id !== 'string' || s.id.length === 0) {
      diagnostics.push(createCompilerDiagnostic('INVALID_IR_SCHEMA', 'SignalSlot missing valid string id.'));
      continue;
    }
    if (sigIds.has(s.id)) {
      diagnostics.push(createCompilerDiagnostic('INVALID_IR_SCHEMA', `Duplicate SignalSlot ID "${s.id}".`));
    }
    sigIds.add(s.id);
    sigMap.set(s.id, s);
    if (s.layout !== 'stereo' && s.layout !== 'mono_control') {
      diagnostics.push(createCompilerDiagnostic('INVALID_IR_SCHEMA', `SignalSlot "${s.id}" has invalid layout "${String(s.layout)}".`));
    }
    if (typeof s.producerOpId !== 'string' || s.producerOpId.length === 0) {
      diagnostics.push(createCompilerDiagnostic('INVALID_IR_SCHEMA', `SignalSlot "${s.id}" missing producerOpId.`));
    }
  }

  // 4. Validate ParameterSlots (full typed values, matrices, safe math ASTs)
  const paramIds = new Set<string>();
  const paramMap = new Map<string, (typeof ir.parameterSlots)[number]>();
  for (const p of ir.parameterSlots) {
    if (typeof p.id !== 'string' || p.id.length === 0) {
      diagnostics.push(createCompilerDiagnostic('INVALID_PARAMETER_VALUE', 'ParameterSlot missing valid string id.'));
      continue;
    }
    if (paramIds.has(p.id)) {
      diagnostics.push(createCompilerDiagnostic('INVALID_PARAMETER_VALUE', `Duplicate ParameterSlot ID "${p.id}".`));
    }
    paramIds.add(p.id);
    paramMap.set(p.id, p);

    if (!VALID_NODE_TYPES.has(p.nodeType)) {
      diagnostics.push(
        createCompilerDiagnostic('INVALID_PARAMETER_VALUE', `ParameterSlot "${p.id}" has unknown nodeType "${String(p.nodeType)}".`),
      );
    }
    if (typeof p.smoothingTimeMs !== 'number' || !Number.isFinite(p.smoothingTimeMs) || p.smoothingTimeMs < 0) {
      diagnostics.push(
        createCompilerDiagnostic('INVALID_PARAMETER_VALUE', `ParameterSlot "${p.id}" has invalid smoothingTimeMs.`),
      );
    }
    if (p.cvSignalSlotId !== null && !sigIds.has(p.cvSignalSlotId)) {
      diagnostics.push(
        createCompilerDiagnostic(
          'UNRESOLVED_SIGNAL_SLOT',
          `ParameterSlot "${p.id}" references missing CV signal slot "${String(p.cvSignalSlotId)}".`,
        ),
      );
    }

    const v = p.value as unknown;
    if (!isPlainRecord(v) || v.kind !== p.valueKind) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_PARAMETER_VALUE',
          `ParameterSlot "${p.id}" is missing full typed value matching valueKind="${String(p.valueKind)}".`,
        ),
      );
      continue;
    }

    if (v.kind === 'scalar') {
      if (typeof v.value !== 'number' || !Number.isFinite(v.value)) {
        diagnostics.push(
          createCompilerDiagnostic('INVALID_PARAMETER_VALUE', `Scalar ParameterSlot "${p.id}" has non-finite value.`),
        );
      }
    } else if (v.kind === 'matrix') {
      const rows = v.rows;
      const cols = v.columns;
      const coeffs = v.coefficients;
      const mKind = v.matrixKind;
      const isStereoFdnMatrix = p.nodeType === 'stereoFdn';
      let stereoFdnDimOk = true;
      if (isStereoFdnMatrix && typeof rows === 'number' && typeof cols === 'number' && !(rows === 0 && cols === 0)) {
        const dimSlot = ir.parameterSlots.find((s) => s.nodeId === p.nodeId && s.paramName === 'dimension');
        const rawDim =
          dimSlot && dimSlot.value.kind === 'scalar' && Number.isFinite(dimSlot.value.value)
            ? Math.round(dimSlot.value.value)
            : 4;
        const expectedN = rawDim <= 2 ? 2 : rawDim >= 8 ? 8 : 4;
        if (p.paramName === 'matrixA' && (rows !== expectedN || cols !== expectedN)) stereoFdnDimOk = false;
        if (p.paramName === 'matrixB' && (rows !== expectedN || cols !== 2)) stereoFdnDimOk = false;
        if (p.paramName === 'matrixC' && (rows !== 2 || cols !== expectedN)) stereoFdnDimOk = false;
        if (p.paramName === 'matrixD' && (rows !== 2 || cols !== 2)) stereoFdnDimOk = false;
      }
      const validDimensions = isStereoFdnMatrix
        ? stereoFdnDimOk &&
          typeof rows === 'number' &&
          typeof cols === 'number' &&
          Number.isInteger(rows) &&
          Number.isInteger(cols) &&
          ((rows === 0 && cols === 0) || (rows >= 1 && rows <= 16 && cols >= 1 && cols <= 16)) &&
          Array.isArray(coeffs) &&
          coeffs.length === rows * cols
        : (rows === 4 || rows === 8) &&
          typeof cols === 'number' &&
          cols === rows &&
          Array.isArray(coeffs) &&
          coeffs.length === rows * rows;

      if (!validDimensions || !Array.isArray(coeffs) || typeof mKind !== 'string' || !VALID_MATRIX_KINDS.has(mKind)) {
        diagnostics.push(
          createCompilerDiagnostic(
            'INVALID_PARAMETER_VALUE',
            `Matrix ParameterSlot "${p.id}" has invalid dimensions, coefficient array, or matrixKind.`,
          ),
        );
      } else {
        for (let idx = 0; idx < coeffs.length; idx++) {
          if (typeof coeffs[idx] !== 'number' || !Number.isFinite(coeffs[idx])) {
            diagnostics.push(
              createCompilerDiagnostic(
                'INVALID_PARAMETER_VALUE',
                `Matrix ParameterSlot "${p.id}" contains non-finite coefficient at index ${idx}.`,
              ),
            );
            break;
          }
        }
      }
    } else if (v.kind === 'number_array') {
      const values = v.values;
      if (!Array.isArray(values)) {
        diagnostics.push(
          createCompilerDiagnostic('INVALID_PARAMETER_VALUE', `Array ParameterSlot "${p.id}" missing values array.`),
        );
      } else {
        const stereoFdnPerLineArrays = new Set([
          'customDelaysMs',
          'perLineDepthMs',
          'perLineRateHz',
          'perLinePhaseNorm',
          'perLineSeeds',
        ]);
        if (p.nodeType === 'stereoFdn' && stereoFdnPerLineArrays.has(p.paramName) && values.length > 0) {
          const dimSlot = ir.parameterSlots.find((s) => s.nodeId === p.nodeId && s.paramName === 'dimension');
          const rawDim =
            dimSlot && dimSlot.value.kind === 'scalar' && Number.isFinite(dimSlot.value.value)
              ? Math.round(dimSlot.value.value)
              : 4;
          const expectedN = rawDim <= 2 ? 2 : rawDim >= 8 ? 8 : 4;
          if (values.length !== expectedN) {
            diagnostics.push(
              createCompilerDiagnostic(
                'INVALID_PARAMETER_VALUE',
                `stereoFdn ${p.paramName} ParameterSlot "${p.id}" length (${values.length}) must equal N=${expectedN}.`,
              ),
            );
          }
        }
        for (let idx = 0; idx < values.length; idx++) {
          const outOfBounds =
            (p.paramName === 'customDelaysMs' && (values[idx] < 0.2 || values[idx] > 2000)) ||
            (p.paramName === 'perLineDepthMs' && (values[idx] < 0 || values[idx] > 8.0)) ||
            (p.paramName === 'perLineRateHz' && (values[idx] < 0.02 || values[idx] > 12.0)) ||
            (p.paramName === 'perLinePhaseNorm' && (values[idx] < 0 || values[idx] > 1.0)) ||
            (p.paramName === 'perLineSeeds' && values[idx] < 1);
          if (typeof values[idx] !== 'number' || !Number.isFinite(values[idx]) || outOfBounds) {
            diagnostics.push(
              createCompilerDiagnostic(
                'INVALID_PARAMETER_VALUE',
                `Array ParameterSlot "${p.id}" contains invalid value at index ${idx}.`,
              ),
            );
            break;
          }
        }
      }
    } else if (v.kind === 'expression') {
      if (typeof v.source !== 'string') {
        diagnostics.push(
          createCompilerDiagnostic('INVALID_PARAMETER_VALUE', `Expression ParameterSlot "${p.id}" missing source string.`),
        );
      } else if (requireExecutable) {
        if (!v.compiledAst || !validateSafeMathAst(v.compiledAst)) {
          diagnostics.push(
            createCompilerDiagnostic(
              'UNSAFE_EXPRESSION',
              `Expression ParameterSlot "${p.id}" lacks a valid safe compiled AST.`,
            ),
          );
        }
      }
    }
  }

  // 5. Validate StateSlots & BufferSlots
  const stateIds = new Set<string>();
  for (const st of ir.stateSlots) {
    if (typeof st.id !== 'string' || st.id.length === 0) {
      diagnostics.push(createCompilerDiagnostic('INVALID_IR_SCHEMA', 'StateSlot missing valid id.'));
      continue;
    }
    if (stateIds.has(st.id)) {
      diagnostics.push(createCompilerDiagnostic('INVALID_IR_SCHEMA', `Duplicate StateSlot ID "${st.id}".`));
    }
    stateIds.add(st.id);
    if (!Array.isArray(st.fields) || st.fields.length === 0) {
      diagnostics.push(
        createCompilerDiagnostic('INVALID_IR_SCHEMA', `StateSlot "${st.id}" must declare explicit StateFieldSpec[] fields.`),
      );
    }
  }

  const bufIds = new Set<string>();
  for (const buf of ir.bufferSlots) {
    if (typeof buf.id !== 'string' || buf.id.length === 0) {
      diagnostics.push(createCompilerDiagnostic('INVALID_IR_SCHEMA', 'BufferSlot missing valid id.'));
      continue;
    }
    if (bufIds.has(buf.id)) {
      diagnostics.push(createCompilerDiagnostic('INVALID_IR_SCHEMA', `Duplicate BufferSlot ID "${buf.id}".`));
    }
    bufIds.add(buf.id);
    if (
      typeof buf.capacitySamples !== 'number' ||
      !Number.isInteger(buf.capacitySamples) ||
      buf.capacitySamples < 2 ||
      buf.capacitySamples > MAX_BUFFER_CAPACITY_SAMPLES
    ) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_IR_SCHEMA',
          `BufferSlot "${buf.id}" has invalid capacitySamples (${String(buf.capacitySamples)}).`,
        ),
      );
    }
    if (buf.channels !== 1 && buf.channels !== 2) {
      diagnostics.push(
        createCompilerDiagnostic('INVALID_IR_SCHEMA', `BufferSlot "${buf.id}" has invalid channels (${String(buf.channels)}).`),
      );
    }
  }

  // 6. Validate RoutingDescriptors
  const routeIds = new Set<string>();
  for (const rd of ir.routingDescriptors) {
    if (typeof rd.id !== 'string' || rd.id.length === 0) {
      diagnostics.push(createCompilerDiagnostic('INVALID_IR_SCHEMA', 'CompiledRoutingDescriptor missing id.'));
      continue;
    }
    if (routeIds.has(rd.id)) {
      diagnostics.push(createCompilerDiagnostic('INVALID_IR_SCHEMA', `Duplicate routing descriptor ID "${rd.id}".`));
    }
    routeIds.add(rd.id);
    if (!sigIds.has(rd.outputSignalSlotId)) {
      diagnostics.push(
        createCompilerDiagnostic(
          'UNRESOLVED_SIGNAL_SLOT',
          `Routing descriptor "${rd.id}" targets missing output signal slot "${rd.outputSignalSlotId}".`,
        ),
      );
    }
    if (!Array.isArray(rd.transfers)) {
      diagnostics.push(createCompilerDiagnostic('INVALID_IR_SCHEMA', `Routing descriptor "${rd.id}" transfers must be an array.`));
      continue;
    }
    for (const tr of rd.transfers) {
      if (!isPlainRecord(tr)) {
        diagnostics.push(createCompilerDiagnostic('INVALID_IR_SCHEMA', `Routing descriptor "${rd.id}" has non-object transfer.`));
        continue;
      }
      if (!sigIds.has(String(tr.sourceSignalSlotId))) {
        diagnostics.push(
          createCompilerDiagnostic(
            'UNRESOLVED_SIGNAL_SLOT',
            `Routing descriptor "${rd.id}" transfer references missing source signal slot "${String(tr.sourceSignalSlotId)}".`,
          ),
        );
      }
      if (!VALID_SOURCE_CHANNELS.has(String(tr.sourceChannel)) || !VALID_TARGET_CHANNELS.has(String(tr.targetChannel))) {
        diagnostics.push(
          createCompilerDiagnostic(
            'INVALID_IR_SCHEMA',
            `Routing descriptor "${rd.id}" transfer has invalid channel mode (${String(tr.sourceChannel)} -> ${String(tr.targetChannel)}).`,
          ),
        );
      }
    }
  }

  // 7. Validate Operations, explicit bindings, and reference integrity
  const opIds = new Set<string>();
  for (const op of ir.operations) {
    if (typeof op.id !== 'string' || op.id.length === 0 || !VALID_OP_KINDS.has(op.kind)) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_IR_SCHEMA',
          `Operation "${String(op.id)}" has invalid kind "${String(op.kind)}".`,
        ),
      );
      continue;
    }
    if (!VALID_NODE_TYPES.has(op.nodeType as DspNodeType)) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_IR_SCHEMA',
          `Operation "${op.id}" has unknown nodeType "${String(op.nodeType)}".`,
        ),
      );
    }
    if (opIds.has(op.id)) {
      diagnostics.push(createCompilerDiagnostic('INVALID_IR_SCHEMA', `Duplicate operation ID "${op.id}".`));
    }
    opIds.add(op.id);

    if (
      !Array.isArray(op.inputBindings) ||
      !Array.isArray(op.outputBindings) ||
      !Array.isArray(op.inputSignalSlotIds) ||
      !Array.isArray(op.outputSignalSlotIds) ||
      !Array.isArray(op.parameterSlotIds) ||
      !Array.isArray(op.readStateSlotIds) ||
      !Array.isArray(op.writeStateSlotIds) ||
      !Array.isArray(op.readBufferSlotIds) ||
      !Array.isArray(op.writeBufferSlotIds)
    ) {
      diagnostics.push(
        createCompilerDiagnostic('INVALID_PORT_BINDING', `Operation "${op.id}" is missing required binding/slot arrays.`),
      );
      continue;
    }

    // Explicit inputBindings consistency
    const seenInputPorts = new Set<string>();
    const boundConnectedSlots: string[] = [];
    for (const b of op.inputBindings) {
      if (!isPlainRecord(b) || typeof b.portId !== 'string' || b.portId.length === 0) {
        diagnostics.push(
          createCompilerDiagnostic('INVALID_PORT_BINDING', `Operation "${op.id}" has malformed inputBinding.`),
        );
        continue;
      }
      if (seenInputPorts.has(b.portId)) {
        diagnostics.push(
          createCompilerDiagnostic('INVALID_PORT_BINDING', `Operation "${op.id}" has duplicate inputBinding for port "${b.portId}".`),
        );
      }
      seenInputPorts.add(b.portId);
      if (b.signalSlotId !== null) {
        if (typeof b.signalSlotId !== 'string' || !sigIds.has(b.signalSlotId)) {
          diagnostics.push(
            createCompilerDiagnostic(
              'UNRESOLVED_SIGNAL_SLOT',
              `Operation "${op.id}" inputBinding "${b.portId}" references missing signal slot "${String(b.signalSlotId)}".`,
              { operationIds: [op.id] },
            ),
          );
        } else {
          boundConnectedSlots.push(b.signalSlotId);
        }
      }
    }

    // Explicit outputBindings consistency
    const seenOutputPorts = new Set<string>();
    for (const ob of op.outputBindings) {
      if (!isPlainRecord(ob) || typeof ob.portId !== 'string' || typeof ob.signalSlotId !== 'string') {
        diagnostics.push(
          createCompilerDiagnostic('INVALID_PORT_BINDING', `Operation "${op.id}" has malformed outputBinding.`),
        );
        continue;
      }
      if (seenOutputPorts.has(ob.portId)) {
        diagnostics.push(
          createCompilerDiagnostic('INVALID_PORT_BINDING', `Operation "${op.id}" has duplicate outputBinding for port "${ob.portId}".`),
        );
      }
      seenOutputPorts.add(ob.portId);
      const slot = sigMap.get(ob.signalSlotId);
      if (!slot) {
        diagnostics.push(
          createCompilerDiagnostic(
            'UNRESOLVED_SIGNAL_SLOT',
            `Operation "${op.id}" outputBinding "${ob.portId}" references missing signal slot "${ob.signalSlotId}".`,
            { operationIds: [op.id] },
          ),
        );
      } else if (slot.producerOpId !== op.id) {
        diagnostics.push(
          createCompilerDiagnostic(
            'INVALID_PORT_BINDING',
            `SignalSlot "${ob.signalSlotId}" declares producer "${slot.producerOpId}", mismatched with outputBinding on "${op.id}".`,
            { operationIds: [op.id] },
          ),
        );
      }
    }

    for (const sId of op.inputSignalSlotIds) {
      if (!sigIds.has(sId)) {
        diagnostics.push(
          createCompilerDiagnostic(
            'UNRESOLVED_SIGNAL_SLOT',
            `Operation "${op.id}" references missing input signal slot "${sId}".`,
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
            `Operation "${op.id}" references missing output signal slot "${sId}".`,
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
            `Operation "${op.id}" references missing parameter slot "${pId}".`,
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
            `Operation "${op.id}" references missing state slot "${stId}".`,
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
            `Operation "${op.id}" references missing buffer slot "${bId}".`,
            { operationIds: [op.id] },
          ),
        );
      }
    }
    if (op.kind === 'ROUTE_SIGNAL') {
      if (!op.routingDescriptorId || !routeIds.has(op.routingDescriptorId)) {
        diagnostics.push(
          createCompilerDiagnostic(
            'INVALID_IR_SCHEMA',
            `ROUTE_SIGNAL operation "${op.id}" references missing routingDescriptorId "${String(op.routingDescriptorId)}".`,
          ),
        );
      }
    }
    // Ensure every non-ROUTE_SIGNAL connected binding slot is reflected in inputSignalSlotIds
    if (op.kind !== 'ROUTE_SIGNAL') {
      for (const sId of boundConnectedSlots) {
        if (!op.inputSignalSlotIds.includes(sId)) {
          diagnostics.push(
            createCompilerDiagnostic(
              'INVALID_PORT_BINDING',
              `Operation "${op.id}" inputBinding slot "${sId}" is missing from inputSignalSlotIds.`,
              { operationIds: [op.id] },
            ),
          );
        }
      }
    }
  }

  // Verify every signalSlot producerOpId exists
  for (const s of ir.signalSlots) {
    if (!opIds.has(s.producerOpId)) {
      diagnostics.push(
        createCompilerDiagnostic(
          'UNRESOLVED_SIGNAL_SLOT',
          `SignalSlot "${s.id}" references missing producer operation "${s.producerOpId}".`,
        ),
      );
    }
  }

  // 8. Validate Dependencies
  for (const dep of ir.dependencies) {
    if (!opIds.has(dep.fromOpId) || !opIds.has(dep.toOpId)) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_IR_SCHEMA',
          `Dependency "${String(dep.id)}" references unknown operation (${String(dep.fromOpId)} -> ${String(dep.toOpId)}).`,
        ),
      );
    }
  }

  // 9. Independent schedule verification
  if (ir.schedule !== null) {
    if (!isPlainRecord(ir.schedule) || !Array.isArray(ir.schedule.orderedOperationIds)) {
      diagnostics.push(
        createCompilerDiagnostic('INVALID_EXECUTION_SCHEDULE', 'Schedule has invalid structure.'),
      );
    } else {
      const verification = verifyExecutionSchedule(
        ir.operations,
        ir.dependencies,
        ir.signalSlots,
        ir.parameterSlots,
        ir.stateSlots,
        ir.bufferSlots,
        ir.schedule.orderedOperationIds,
      );
      if (!verification.valid) {
        diagnostics.push(
          createCompilerDiagnostic(
            'INVALID_EXECUTION_SCHEDULE',
            `Execution schedule failed independent verification: ${verification.errors.join(' | ')}`,
          ),
        );
      }
      if (verifyIntegrityHash) {
        const recomputedSchedSig = computeScheduleSignature(
          ir.schedule.orderedOperationIds,
          ir.dependencies,
        );
        if (recomputedSchedSig !== ir.schedule.scheduleSignature) {
          diagnostics.push(
            createCompilerDiagnostic(
              'INVALID_IR_SCHEMA',
              `Schedule signature mismatch (expected ${recomputedSchedSig}, found ${String(ir.schedule.scheduleSignature)}).`,
            ),
          );
        }
      }
    }
  }

  // 10. Integrity hash verification (never sole gatekeeper; complements semantic checks above)
  if (verifyIntegrityHash) {
    const expectedIntegrity = computeGraphIRIntegrityHash({
      ...ir,
      signatures: {
        sourceGraphSignature: ir.signatures.sourceGraphSignature,
        compilationSignature: ir.signatures.compilationSignature,
        scheduleSignature: ir.signatures.scheduleSignature,
      },
    });
    if (expectedIntegrity !== ir.signatures.integrityHashSha256) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_IR_SCHEMA',
          `Graph IR integrity hash mismatch: payload appears modified or corrupted (expected ${expectedIntegrity}, found ${String(ir.signatures.integrityHashSha256)}).`,
        ),
      );
    }
  }

  if (diagnostics.some((d) => d.severity === 'error')) {
    return { ok: false, ir: null, diagnostics };
  }

  return { ok: true, ir, diagnostics };
}

/**
 * Strict execution-readiness validator called by `CausalExecutor.prepare(ir)`.
 * Requires schema v2, `causal_topological_v1`, non-null verified schedule, zero IR errors,
 * full typed parameters, explicit port bindings, valid buffer sizing, and valid integrity hash.
 */
export function validateGraphIRForExecution(candidate: unknown): GraphIRValidationResult {
  return validateGraphIR(candidate, {
    requireExecutable: true,
    verifyIntegrityHash: true,
  });
}

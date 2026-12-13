/**
 * Normalized DspGraph -> Explicit Graph IR v2 Lowering — Candles M2.2 (M2.1 + M2.2.0-A/B/C/D)
 *
 * Responsibilities:
 * - Canonical lexicographic ordering of nodes and edges (100% permutation-invariant).
 * - Strict contract & port validation (never silently ignores unknown primitives or ports).
 * - Full typed parameter preservation (`scalar`, full row-major IEEE-754 `matrix` + exact
 *   classification, compiled safe `expression` AST with zero `eval`/`new Function`).
 * - Per-operation parameter & CV dependency separation (`READ_STATE` / `COMPUTE` / `WRITE_STATE`).
 * - Explicit `inputBindings` and `outputBindings` preserving port correspondence even for
 *   disconnected ports.
 * - Explicit typed `StateFieldSpec[]` per `StateSlot`.
 * - Explicit `CausalityAssumption[]` collection and optional `conservativeCausality` mode.
 */

import { DspEdge, DspGraph, DspNode, DspNodeType, DspParameterValue } from '../../contract/types';
import { computeNodeBufferRequirements, MemoryProfile } from '../../memory/bufferPolicy';
import { classifyFlatMatrixExact, flattenMatrix2D } from '../../primitives/matrices';
import { getSmoothingTimeMs } from '../../primitives/numericalPolicy';
import { compileSafeMathExpression } from '../../primitives/safeMathExpr';
import {
  BufferSlot,
  CausalityAssumption,
  CompiledEdgeTransfer,
  CompiledRoutingDescriptor,
  CompilerDiagnostic,
  IROperation,
  IRParameterValue,
  NodeTemporalResolution,
  OperationInputBinding,
  OperationOutputBinding,
  OperationTraceability,
  ParameterSlot,
  SignalChannelLayout,
  SignalSlot,
  StateFieldSpec,
  StateSlot,
} from '../contract/irTypes';
import {
  getPrimitiveContract,
  PrimitiveTemporalContract,
  resolveNodeTemporalBehavior,
} from '../contract/primitiveContracts';
import { createCompilerDiagnostic } from '../diagnostics/compilerDiagnostics';

export interface MacroOriginLookupEntry {
  macroId: string;
  macroInstanceNodeId: string;
  internalNodeId: string;
}

export interface LoweringResult {
  ok: boolean;
  sortedNodes: DspNode[];
  sortedEdges: DspEdge[];
  nodeTemporalResolutions: NodeTemporalResolution[];
  causalityAssumptions: CausalityAssumption[];
  signalSlots: SignalSlot[];
  parameterSlots: ParameterSlot[];
  stateSlots: StateSlot[];
  bufferSlots: BufferSlot[];
  routingDescriptors: CompiledRoutingDescriptor[];
  operations: IROperation[];
  diagnostics: CompilerDiagnostic[];
  macroExpandedNodeCount: number;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function edgeSortKey(e: DspEdge): string {
  return `${e.targetNodeId}\u0000${e.targetPortId}\u0000${e.sourceNodeId}\u0000${e.sourcePortId}\u0000${e.routing.source}\u0000${e.routing.target}\u0000${e.id}`;
}

function buildTraceability(
  node: DspNode,
  macroOriginMap?: Record<string, MacroOriginLookupEntry>,
  sourceEdgeIds?: string[],
): OperationTraceability {
  const explicit = macroOriginMap?.[node.id];
  if (explicit) {
    return {
      dspNodeId: node.id,
      dspNodeType: node.type,
      visualNodeId: explicit.macroInstanceNodeId,
      macroOrigin: { ...explicit },
      ...(sourceEdgeIds && sourceEdgeIds.length > 0 ? { sourceEdgeIds: [...sourceEdgeIds] } : {}),
    };
  }
  const sepIdx = node.id.indexOf('__');
  if (sepIdx > 0) {
    const macroInstanceNodeId = node.id.slice(0, sepIdx);
    const internalNodeId = node.id.slice(sepIdx + 2);
    return {
      dspNodeId: node.id,
      dspNodeType: node.type,
      visualNodeId: macroInstanceNodeId,
      macroOrigin: {
        macroId: 'expanded_macro',
        macroInstanceNodeId,
        internalNodeId,
      },
      ...(sourceEdgeIds && sourceEdgeIds.length > 0 ? { sourceEdgeIds: [...sourceEdgeIds] } : {}),
    };
  }
  return {
    dspNodeId: node.id,
    dspNodeType: node.type,
    visualNodeId: node.id,
    ...(sourceEdgeIds && sourceEdgeIds.length > 0 ? { sourceEdgeIds: [...sourceEdgeIds] } : {}),
  };
}

function getStateSpecForNode(nodeType: DspNodeType): {
  stateKind: StateSlot['stateKind'];
  scalarFieldCount: number;
  initialValuePolicy: StateSlot['initialValuePolicy'];
  fields: StateFieldSpec[];
} | null {
  switch (nodeType) {
    case 'delay':
    case 'modDelay':
    case 'allpass':
    case 'multitap':
      return {
        stateKind: 'circular_delay_cursor',
        scalarFieldCount: 3,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'ptr', format: 'int32', length: 1, initialValue: 0 },
          { name: 'tempL', format: 'float64', length: 1, initialValue: 0 },
          { name: 'tempR', format: 'float64', length: 1, initialValue: 0 },
        ],
      };
    case 'comb':
      return {
        stateKind: 'circular_delay_cursor',
        scalarFieldCount: 5,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'ptr', format: 'int32', length: 1, initialValue: 0 },
          { name: 'lastOutL', format: 'float64', length: 1, initialValue: 0 },
          { name: 'lastOutR', format: 'float64', length: 1, initialValue: 0 },
          { name: 'tempL', format: 'float64', length: 1, initialValue: 0 },
          { name: 'tempR', format: 'float64', length: 1, initialValue: 0 },
        ],
      };
    case 'pitchShift':
      return {
        stateKind: 'circular_delay_cursor',
        scalarFieldCount: 6,
        initialValuePolicy: 'pitchshift_phase_0_25',
        fields: [
          { name: 'ptr', format: 'int32', length: 1, initialValue: 0 },
          { name: 'phase', format: 'float64', length: 1, initialValue: 0.25 },
          { name: 'cachedWinSamp', format: 'float64', length: 1, initialValue: 0 },
          { name: 'cachedPhaseInc', format: 'float64', length: 1, initialValue: 0 },
          { name: 'tempL', format: 'float64', length: 1, initialValue: 0 },
          { name: 'tempR', format: 'float64', length: 1, initialValue: 0 },
        ],
      };
    case 'chorus':
      return {
        stateKind: 'circular_delay_cursor',
        scalarFieldCount: 7,
        initialValuePolicy: 'chorus_triphase',
        fields: [
          { name: 'ptr', format: 'int32', length: 1, initialValue: 0 },
          { name: 'phase1', format: 'float64', length: 1, initialValue: 0 },
          { name: 'phase2', format: 'float64', length: 1, initialValue: Math.PI / 2 },
          { name: 'phase3', format: 'float64', length: 1, initialValue: Math.PI },
          { name: 'tempL', format: 'float64', length: 1, initialValue: 0 },
          { name: 'tempR', format: 'float64', length: 1, initialValue: 0 },
          { name: 'reserved', format: 'float64', length: 1, initialValue: 0 },
        ],
      };
    case 'lpf':
      return {
        stateKind: 'filter_memory',
        scalarFieldCount: 4,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'z1L', format: 'float64', length: 1, initialValue: 0 },
          { name: 'z1R', format: 'float64', length: 1, initialValue: 0 },
          { name: 'cachedAlpha', format: 'float64', length: 1, initialValue: 0 },
          { name: 'cachedCutoff', format: 'float64', length: 1, initialValue: 0 },
        ],
      };
    case 'hpf':
    case 'damping':
      return {
        stateKind: 'filter_memory',
        scalarFieldCount: 6,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'z1L', format: 'float64', length: 1, initialValue: 0 },
          { name: 'z1R', format: 'float64', length: 1, initialValue: 0 },
          { name: 'lastXL', format: 'float64', length: 1, initialValue: 0 },
          { name: 'lastXR', format: 'float64', length: 1, initialValue: 0 },
          { name: 'cachedAlpha', format: 'float64', length: 1, initialValue: 0 },
          { name: 'cachedFilterType', format: 'int32', length: 1, initialValue: 0 },
        ],
      };
    case 'biquad':
      return {
        stateKind: 'filter_memory',
        scalarFieldCount: 17,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'x1L', format: 'float64', length: 1, initialValue: 0 },
          { name: 'x2L', format: 'float64', length: 1, initialValue: 0 },
          { name: 'y1L', format: 'float64', length: 1, initialValue: 0 },
          { name: 'y2L', format: 'float64', length: 1, initialValue: 0 },
          { name: 'x1R', format: 'float64', length: 1, initialValue: 0 },
          { name: 'x2R', format: 'float64', length: 1, initialValue: 0 },
          { name: 'y1R', format: 'float64', length: 1, initialValue: 0 },
          { name: 'y2R', format: 'float64', length: 1, initialValue: 0 },
          { name: 'coeffs', format: 'float64', length: 5, initialValue: 0 },
          { name: 'cachedParams', format: 'float64', length: 4, initialValue: 0 },
        ],
      };
    case 'phaser':
      return {
        stateKind: 'phaser_allpass_bank',
        scalarFieldCount: 18,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'phase', format: 'float64', length: 1, initialValue: 0 },
          { name: 'reserved', format: 'float64', length: 1, initialValue: 0 },
          { name: 'zL', format: 'float64', length: 8, initialValue: 0 },
          { name: 'zR', format: 'float64', length: 8, initialValue: 0 },
        ],
      };
    case 'lfo':
    case 'tremolo':
      return {
        stateKind: 'oscillator_phase',
        scalarFieldCount: 2,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'phase', format: 'float64', length: 1, initialValue: 0 },
          { name: 'reserved', format: 'float64', length: 1, initialValue: 0 },
        ],
      };
    case 'clamp':
    case 'envelope':
      return {
        stateKind: 'envelope_follower',
        scalarFieldCount: 2,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'env', format: 'float64', length: 1, initialValue: 0 },
          { name: 'reserved', format: 'float64', length: 1, initialValue: 0 },
        ],
      };
    case 'oscilloscope':
    case 'spectrum':
      return {
        stateKind: 'diagnostic_ring_buffer',
        scalarFieldCount: 1026,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'vizBuffer', format: 'float32_array', length: 1024, initialValue: 0 },
          { name: 'vizPtr', format: 'int32', length: 1, initialValue: 0 },
          { name: 'lastPostTime', format: 'float64', length: 1, initialValue: 0 },
        ],
      };
    case 'diffuserBank':
      return {
        stateKind: 'diffuser_bank_state',
        scalarFieldCount: 50,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'stageMults', format: 'float64', length: 8, initialValue: 1 },
          { name: 'stageMeta', format: 'int32', length: 42, initialValue: 0 },
        ],
      };
    case 'nestedAllpass':
      return {
        stateKind: 'nested_allpass_state',
        scalarFieldCount: 14,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'reserved', format: 'float64', length: 2, initialValue: 0 },
          { name: 'levelMeta', format: 'int32', length: 12, initialValue: 0 },
        ],
      };
    case 'modAllpass':
      return {
        stateKind: 'mod_allpass_state',
        scalarFieldCount: 5,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'lfoPhase', format: 'float64', length: 1, initialValue: 0 },
          { name: 'reserved', format: 'float64', length: 3, initialValue: 0 },
          { name: 'ptr', format: 'int32', length: 1, initialValue: 0 },
        ],
      };
    case 'stereoFdn':
      return {
        stateKind: 'stereo_fdn_state',
        scalarFieldCount: 64,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'lpState', format: 'float64', length: 8, initialValue: 0 },
          { name: 'lpNext', format: 'float64', length: 8, initialValue: 0 },
          { name: 'rVec', format: 'float64', length: 8, initialValue: 0 },
          { name: 'aOut', format: 'float64', length: 8, initialValue: 0 },
          { name: 'lineMeta', format: 'int32', length: 32, initialValue: 0 },
        ],
      };
    case 'latency':
      return {
        stateKind: 'latency_probe_state',
        scalarFieldCount: 4,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'pingTriggered', format: 'int32', length: 1, initialValue: 0 },
          { name: 'pingActive', format: 'int32', length: 1, initialValue: 0 },
          { name: 'pingTimer', format: 'int32', length: 1, initialValue: 0 },
          { name: 'lastMeasuredMs', format: 'float64', length: 1, initialValue: -1 },
        ],
      };
    case 'audioFile':
      return {
        stateKind: 'audio_file_cursor',
        scalarFieldCount: 3,
        initialValuePolicy: 'zeroed_deterministic',
        fields: [
          { name: 'ptr', format: 'int32', length: 1, initialValue: 0 },
          { name: 'playing', format: 'int32', length: 1, initialValue: 0 },
          { name: 'length', format: 'int32', length: 1, initialValue: 0 },
        ],
      };
    default:
      return null;
  }
}

function summarizeParamValue(val: DspParameterValue): number | string {
  if (val.kind === 'scalar') return Number.isFinite(val.value) ? val.value : 0;
  if (val.kind === 'expression') return val.value;
  if (val.kind === 'number_array') {
    return val.value.length === 0 ? 'empty_array' : `array[${val.value.length}]`;
  }
  if (typeof val.rows === 'number' && typeof val.cols === 'number') {
    return `${val.rows}x${val.cols}_matrix`;
  }
  return `${val.size}x${val.size}_matrix`;
}

function buildTypedIRParameterValue(
  node: DspNode,
  paramName: string,
  val: DspParameterValue,
  diagnostics: CompilerDiagnostic[],
): IRParameterValue {
  if (val.kind === 'scalar') {
    if (typeof val.value !== 'number' || !Number.isFinite(val.value)) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_PARAMETER_VALUE',
          `Scalar parameter "${node.id}.${paramName}" has non-finite value "${String(val.value)}".`,
          { nodeIds: [node.id] },
        ),
      );
      return { kind: 'scalar', value: 0 };
    }
    return { kind: 'scalar', value: val.value };
  }

  if (val.kind === 'number_array') {
    const arr = Array.isArray(val.value) ? val.value : [];
    const values: number[] = [];
    const stereoFdnPerLineArrays = new Set([
      'customDelaysMs',
      'perLineDepthMs',
      'perLineRateHz',
      'perLinePhaseNorm',
      'perLineSeeds',
    ]);
    if (node.type === 'stereoFdn' && stereoFdnPerLineArrays.has(paramName) && arr.length > 0) {
      const dimParam = node.parameters.dimension;
      const rawDim = dimParam && dimParam.kind === 'scalar' && Number.isFinite(dimParam.value) ? Math.round(dimParam.value) : 4;
      const expectedN = rawDim <= 2 ? 2 : rawDim >= 8 ? 8 : 4;
      if (arr.length !== expectedN) {
        diagnostics.push(
          createCompilerDiagnostic(
            'INVALID_PARAMETER_VALUE',
            `stereoFdn "${node.id}.${paramName}" length (${arr.length}) does not match dimension N=${expectedN}.`,
            { nodeIds: [node.id] },
          ),
        );
      }
    }
    for (let idx = 0; idx < arr.length; idx++) {
      const v = arr[idx];
      const outOfBounds =
        (paramName === 'customDelaysMs' && (v < 0.2 || v > 2000)) ||
        (paramName === 'perLineDepthMs' && (v < 0 || v > 8.0)) ||
        (paramName === 'perLineRateHz' && (v < 0.02 || v > 12.0)) ||
        (paramName === 'perLinePhaseNorm' && (v < 0 || v > 1.0)) ||
        (paramName === 'perLineSeeds' && v < 1);
      if (typeof v !== 'number' || !Number.isFinite(v) || outOfBounds) {
        diagnostics.push(
          createCompilerDiagnostic(
            'INVALID_PARAMETER_VALUE',
            `Array parameter "${node.id}.${paramName}[${idx}]" has invalid value (${String(v)}).`,
            { nodeIds: [node.id] },
          ),
        );
        values.push(0);
      } else {
        values.push(v);
      }
    }
    return { kind: 'number_array', values };
  }

  if (val.kind === 'matrix') {
    if (node.type === 'stereoFdn') {
      const dimParam = node.parameters.dimension;
      const rawDim = dimParam && dimParam.kind === 'scalar' && Number.isFinite(dimParam.value) ? Math.round(dimParam.value) : 4;
      const expectedN = rawDim <= 2 ? 2 : rawDim >= 8 ? 8 : 4;
      const matFam = node.parameters.matrixFamily?.kind === 'scalar' ? Math.round(node.parameters.matrixFamily.value) : 4;
      const injFam = node.parameters.injectionFamily?.kind === 'scalar' ? Math.round(node.parameters.injectionFamily.value) : 0;
      const extFam = node.parameters.extractionFamily?.kind === 'scalar' ? Math.round(node.parameters.extractionFamily.value) : 1;

      const expectedDims: Record<string, [number, number, boolean]> = {
        matrixA: [expectedN, expectedN, matFam === 9],
        matrixB: [expectedN, 2, injFam === 5],
        matrixC: [2, expectedN, extFam === 6],
        matrixD: [2, 2, false],
      };
      const expected = expectedDims[paramName];

      const rows = val.value.length;
      const cols = rows > 0 && Array.isArray(val.value[0]) ? val.value[0].length : 0;
      if (rows === 0 && cols === 0) {
        if (expected && expected[2]) {
          diagnostics.push(
            createCompilerDiagnostic(
              'INVALID_PARAMETER_VALUE',
              `stereoFdn "${node.id}.${paramName}" requires explicit ${expected[0]}x${expected[1]} matrix when custom family is selected.`,
              { nodeIds: [node.id] },
            ),
          );
        }
        return {
          kind: 'matrix',
          rows: 0,
          columns: 0,
          coefficients: [],
          matrixKind: 'generic',
        };
      }
      if (expected && (rows !== expected[0] || cols !== expected[1])) {
        diagnostics.push(
          createCompilerDiagnostic(
            'INVALID_PARAMETER_VALUE',
            `stereoFdn "${node.id}.${paramName}" dimensions (${rows}x${cols}) do not match expected ${expected[0]}x${expected[1]} for N=${expectedN}.`,
            { nodeIds: [node.id] },
          ),
        );
      }
      const coefficients: number[] = [];
      for (let r = 0; r < rows; r++) {
        if (!Array.isArray(val.value[r]) || val.value[r].length !== cols) {
          diagnostics.push(
            createCompilerDiagnostic(
              'INVALID_PARAMETER_VALUE',
              `Rectangular matrix "${node.id}.${paramName}" has inconsistent row length at row ${r}.`,
              { nodeIds: [node.id] },
            ),
          );
        }
        for (let c = 0; c < cols; c++) {
          const cell = val.value[r]?.[c];
          if (typeof cell !== 'number' || !Number.isFinite(cell)) {
            diagnostics.push(
              createCompilerDiagnostic(
                'INVALID_PARAMETER_VALUE',
                `Rectangular matrix "${node.id}.${paramName}" has non-finite coefficient at (${r},${c}).`,
                { nodeIds: [node.id] },
              ),
            );
            coefficients.push(0);
          } else {
            coefficients.push(cell);
          }
        }
      }
      const classifiedKind =
        rows === cols && (rows === 4 || rows === 8)
          ? classifyFlatMatrixExact(coefficients, rows).kind
          : 'generic';
      return {
        kind: 'matrix',
        rows,
        columns: cols,
        coefficients,
        matrixKind: classifiedKind,
      };
    }

    const size = val.size;
    if (size !== 4 && size !== 8) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_PARAMETER_VALUE',
          `Matrix parameter "${node.id}.${paramName}" has unsupported dimension ${String(size)}.`,
          { nodeIds: [node.id] },
        ),
      );
    }
    const coefficients = flattenMatrix2D(val.value, size);
    const classified = classifyFlatMatrixExact(coefficients, size);
    return {
      kind: 'matrix',
      rows: size,
      columns: size,
      coefficients,
      matrixKind: classified.kind,
    };
  }

  // expression
  const compiled = compileSafeMathExpression(val.value);
  if (!compiled.ok || !compiled.ast) {
    diagnostics.push(
      createCompilerDiagnostic(
        'UNSAFE_EXPRESSION',
        `Math expression on "${node.id}.${paramName}" failed safe AST compilation: ${compiled.error ?? 'unknown error'}.`,
        {
          nodeIds: [node.id],
          suggestion: 'Use only variables a, b, c, d, numeric constants, arithmetic operators, and allowed Math functions.',
        },
      ),
    );
    return {
      kind: 'expression',
      source: compiled.source,
      compiledAst: null,
      parseError: compiled.error ?? 'Parse error',
    };
  }

  return {
    kind: 'expression',
    source: compiled.source,
    compiledAst: compiled.ast,
  };
}

function getSignalLayoutForPort(contract: PrimitiveTemporalContract, portId: string): SignalChannelLayout {
  if (portId.startsWith('param-')) return 'mono_control';
  if (contract.channelCoupling === 'mono_broadcast' || contract.channelCoupling === 'control_scalar') {
    return 'mono_control';
  }
  return 'stereo';
}

export function lowerDspGraphToIR(
  graph: DspGraph,
  sampleRate: number,
  memoryProfile: MemoryProfile,
  macroOriginMap?: Record<string, MacroOriginLookupEntry>,
  options: { conservativeCausality?: boolean } = {},
): LoweringResult {
  const diagnostics: CompilerDiagnostic[] = [];

  // 1. Canonical lexicographic sorting for permutation invariance
  const sortedNodes = [...graph.nodes].sort((a, b) => compareStrings(a.id, b.id));
  const sortedEdges = [...graph.edges].sort((a, b) => compareStrings(edgeSortKey(a), edgeSortKey(b)));

  const nodeMap = new Map<string, DspNode>();
  const contractMap = new Map<string, PrimitiveTemporalContract>();
  let macroExpandedNodeCount = 0;

  for (const node of sortedNodes) {
    nodeMap.set(node.id, node);
    if (macroOriginMap?.[node.id] || node.id.includes('__')) {
      macroExpandedNodeCount++;
    }
    const contract = getPrimitiveContract(node.type);
    if (!contract) {
      diagnostics.push(
        createCompilerDiagnostic(
          'UNKNOWN_TEMPORAL_DEPENDENCY',
          `Primitive type "${String(node.type)}" on node "${node.id}" has no formal temporal contract.`,
          {
            nodeIds: [node.id],
            suggestion: 'Register a formal PrimitiveTemporalContract before compiling.',
          },
        ),
      );
      continue;
    }
    if (!contract.loweringSupported) {
      diagnostics.push(
        createCompilerDiagnostic(
          'UNSUPPORTED_PRIMITIVE_LOWERING',
          `Primitive type "${node.type}" on node "${node.id}" is not supported by IR lowering.`,
          {
            nodeIds: [node.id],
            suggestion: 'Remove unsupported primitive or implement its IR lowering.',
          },
        ),
      );
      continue;
    }
    contractMap.set(node.id, contract);
  }

  // 2. Validate every edge's source/target node and port against formal contracts
  const validEdges: DspEdge[] = [];
  for (const edge of sortedEdges) {
    const srcNode = nodeMap.get(edge.sourceNodeId);
    const dstNode = nodeMap.get(edge.targetNodeId);
    const srcContract = contractMap.get(edge.sourceNodeId);
    const dstContract = contractMap.get(edge.targetNodeId);

    if (!srcNode || !srcContract) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_PORT_DEPENDENCY',
          `Edge "${edge.id}" references missing or unsupported source node "${edge.sourceNodeId}".`,
          { edgeIds: [edge.id], nodeIds: [edge.sourceNodeId] },
        ),
      );
      continue;
    }
    if (!dstNode || !dstContract) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_PORT_DEPENDENCY',
          `Edge "${edge.id}" references missing or unsupported target node "${edge.targetNodeId}".`,
          { edgeIds: [edge.id], nodeIds: [edge.targetNodeId] },
        ),
      );
      continue;
    }

    const validSrcPort = srcContract.signalOutputPorts.includes(edge.sourcePortId);
    if (!validSrcPort) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_PORT_DEPENDENCY',
          `Edge "${edge.id}" references undeclared output port "${edge.sourcePortId}" on "${srcNode.id}" (${srcNode.type}).`,
          {
            edgeIds: [edge.id],
            nodeIds: [srcNode.id],
            portIds: [`${srcNode.id}.${edge.sourcePortId}`],
            suggestion: `Valid output ports for ${srcNode.type}: ${srcContract.signalOutputPorts.join(', ') || 'none'}.`,
          },
        ),
      );
      continue;
    }

    const isParamTarget = edge.targetPortId.startsWith('param-');
    const validDstPort = isParamTarget
      ? dstContract.cvControllableParams.includes(edge.targetPortId.slice('param-'.length))
      : dstContract.signalInputPorts.includes(edge.targetPortId);

    if (!validDstPort) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_PORT_DEPENDENCY',
          `Edge "${edge.id}" references undeclared input port "${edge.targetPortId}" on "${dstNode.id}" (${dstNode.type}).`,
          {
            edgeIds: [edge.id],
            nodeIds: [dstNode.id],
            portIds: [`${dstNode.id}.${edge.targetPortId}`],
          },
        ),
      );
      continue;
    }

    validEdges.push(edge);
  }

  // Abort lowering early if there were fatal contract/port errors
  if (diagnostics.some((d) => d.severity === 'error')) {
    return {
      ok: false,
      sortedNodes,
      sortedEdges: validEdges,
      nodeTemporalResolutions: [],
      causalityAssumptions: [],
      signalSlots: [],
      parameterSlots: [],
      stateSlots: [],
      bufferSlots: [],
      routingDescriptors: [],
      operations: [],
      diagnostics,
      macroExpandedNodeCount,
    };
  }

  // 3. Resolve per-node temporal behavior (port/param/CV/bypass aware)
  const nodeTemporalResolutions: NodeTemporalResolution[] = [];
  const causalityAssumptions: CausalityAssumption[] = [];
  const resolutionMap = new Map<string, NodeTemporalResolution>();
  for (const node of sortedNodes) {
    const res = resolveNodeTemporalBehavior(node, validEdges, sampleRate, {
      conservativeCausality: options.conservativeCausality,
    });
    nodeTemporalResolutions.push(res);
    resolutionMap.set(node.id, res);
    for (const a of res.causalityAssumptions) {
      causalityAssumptions.push(a);
    }
  }

  // Group incoming edges by (targetNodeId, targetPortId) in canonical sorted order
  const incomingByPort = new Map<string, DspEdge[]>();
  for (const edge of validEdges) {
    const key = `${edge.targetNodeId}::${edge.targetPortId}`;
    const list = incomingByPort.get(key);
    if (list) list.push(edge);
    else incomingByPort.set(key, [edge]);
  }

  const signalSlots: SignalSlot[] = [];
  const signalSlotMap = new Map<string, SignalSlot>();
  const parameterSlots: ParameterSlot[] = [];
  const stateSlots: StateSlot[] = [];
  const bufferSlots: BufferSlot[] = [];
  const routingDescriptors: CompiledRoutingDescriptor[] = [];
  const operations: IROperation[] = [];

  const registerSignalSlot = (
    id: string,
    layout: SignalChannelLayout,
    producerOpId: string,
    sourceNodeId: string,
    sourcePortId: string,
  ): SignalSlot => {
    const slot: SignalSlot = {
      id,
      kind: 'signal',
      layout,
      producerOpId,
      sourceNodeId,
      sourcePortId,
      consumerOpIds: [],
      frameBytes: layout === 'stereo' ? 8 : 4,
    };
    signalSlots.push(slot);
    signalSlotMap.set(id, slot);
    return slot;
  };

  // Pre-compute routed signal slot IDs for every connected (targetNodeId, targetPortId)
  const routedSlotIdByPort = new Map<string, string>();
  const sortedPortKeys = Array.from(incomingByPort.keys()).sort(compareStrings);
  for (const key of sortedPortKeys) {
    const [targetNodeId, targetPortId] = key.split('::');
    routedSlotIdByPort.set(key, `sig:route:${targetNodeId}:${targetPortId}`);
  }

  // Map from (sourceNodeId, sourcePortId) -> SignalSlot ID produced by that node's op
  const nodeOutputSlotMap = new Map<string, string>();

  // 4. Lower each node into Slots + IROperations
  for (const node of sortedNodes) {
    const contract = contractMap.get(node.id)!;
    const res = resolutionMap.get(node.id)!;
    const trace = buildTraceability(node, macroOriginMap);

    // 4a. Parameter slots (full typed values + smoothing time constants)
    const nodeParamSlotByName = new Map<string, string>();
    const paramNames = Object.keys(node.parameters).sort(compareStrings);
    for (const paramName of paramNames) {
      const pVal = node.parameters[paramName];
      const spec = contract.parameters.find((p) => p.name === paramName);
      const cvKey = `${node.id}::param-${paramName}`;
      const cvSlotId = routedSlotIdByPort.get(cvKey) ?? null;
      const pSlotId = `param:${node.id}:${paramName}`;
      const typedValue = buildTypedIRParameterValue(node, paramName, pVal, diagnostics);
      parameterSlots.push({
        id: pSlotId,
        kind: 'parameter',
        nodeId: node.id,
        nodeType: node.type,
        paramName,
        valueKind: pVal.kind,
        mutability: spec?.mutability ?? 'runtime_mutable',
        hasCvModulation: cvSlotId !== null,
        cvSignalSlotId: cvSlotId,
        value: typedValue,
        smoothingTimeMs: getSmoothingTimeMs(node.type, paramName),
        valueSummary: summarizeParamValue(pVal),
      });
      nodeParamSlotByName.set(paramName, pSlotId);
    }

    const resolvePhaseParamSlotIds = (phaseParamNames: string[]): string[] => {
      const ids: string[] = [];
      for (const pName of phaseParamNames) {
        const sid = nodeParamSlotByName.get(pName);
        if (sid) ids.push(sid);
      }
      ids.sort(compareStrings);
      return ids;
    };

    // 4b. State slot (if stateful)
    let stateSlot: StateSlot | null = null;
    const stateSpec = getStateSpecForNode(node.type);
    if (stateSpec) {
      stateSlot = {
        id: `state:${node.id}`,
        kind: 'state',
        nodeId: node.id,
        nodeType: node.type,
        stateKind: stateSpec.stateKind,
        scalarFieldCount: stateSpec.scalarFieldCount,
        logicalBytes: stateSpec.scalarFieldCount * 4,
        fields: stateSpec.fields.map((f) => ({ ...f })),
        readerOpIds: [],
        writerOpIds: [],
        initialValuePolicy: stateSpec.initialValuePolicy,
      };
      stateSlots.push(stateSlot);
    }

    // 4c. Circular buffer slot (reuses M1.2 bufferPolicy)
    let bufferSlot: BufferSlot | null = null;
    let bufReq = null;
    try {
      bufReq = computeNodeBufferRequirements(node, sampleRate, validEdges, memoryProfile);
    } catch (err) {
      diagnostics.push(
        createCompilerDiagnostic(
          'INVALID_PARAMETER_VALUE',
          err instanceof Error ? err.message : String(err),
          { nodeIds: [node.id] },
        ),
      );
    }
    if (bufReq) {
      bufferSlot = {
        id: `buf:${node.id}`,
        kind: 'buffer',
        nodeId: node.id,
        nodeType: node.type,
        channels: bufReq.channels,
        sampleFormat: 'float32',
        requestedDelayMs: bufReq.requestedDelayMs,
        modulationMarginMs: bufReq.modulationMarginMs,
        requiredSamples: bufReq.requiredSamples,
        interpolationGuardSamples: bufReq.interpolationGuardSamples,
        capacitySamples: bufReq.capacitySamples,
        allocatedBytes: bufReq.allocatedBytes,
        profile: bufReq.profile,
        reason: bufReq.reason,
        readerOpIds: [],
        writerOpIds: [],
      };
      bufferSlots.push(bufferSlot);
    }

    const buildInputBindingsForPorts = (ports: string[]): OperationInputBinding[] =>
      ports.map((portId) => ({
        portId,
        signalSlotId: routedSlotIdByPort.get(`${node.id}::${portId}`) ?? null,
        isControlPort: portId.startsWith('param-'),
        defaultValue: 0,
      }));

    const connectedSlotsFromBindings = (bindings: OperationInputBinding[]): string[] => {
      const slotIds: string[] = [];
      for (const b of bindings) {
        if (b.signalSlotId !== null) slotIds.push(b.signalSlotId);
      }
      return slotIds;
    };

    // 4d. Lower node operations according to category & state-split contract
    if (node.type === 'audioIn' || node.type === 'audioFile') {
      const opId = `op:${node.id}:io_input`;
      const outSlotId = `sig:${node.id}:out`;
      registerSignalSlot(outSlotId, 'stereo', opId, node.id, 'out');
      nodeOutputSlotMap.set(`${node.id}::out`, outSlotId);
      operations.push({
        id: opId,
        kind: 'IO_INPUT',
        nodeId: node.id,
        nodeType: node.type,
        label: `${node.type} (${node.id})`,
        bypassed: false,
        inputBindings: [],
        outputBindings: [{ portId: 'out', signalSlotId: outSlotId }],
        inputSignalSlotIds: [],
        outputSignalSlotIds: [outSlotId],
        parameterSlotIds: resolvePhaseParamSlotIds(res.computeParams),
        readStateSlotIds: stateSlot ? [stateSlot.id] : [],
        writeStateSlotIds: stateSlot ? [stateSlot.id] : [],
        readBufferSlotIds: [],
        writeBufferSlotIds: [],
        outputPortIds: ['out'],
        inputPortIds: [],
        traceability: trace,
      });
      if (stateSlot) {
        stateSlot.readerOpIds.push(opId);
        stateSlot.writerOpIds.push(opId);
      }
    } else if (node.type === 'audioOut') {
      const opId = `op:${node.id}:io_output`;
      const inBindings = buildInputBindingsForPorts(res.computeInputPorts);
      operations.push({
        id: opId,
        kind: 'IO_OUTPUT',
        nodeId: node.id,
        nodeType: node.type,
        label: `audioOut (${node.id})`,
        bypassed: false,
        inputBindings: inBindings,
        outputBindings: [],
        inputSignalSlotIds: connectedSlotsFromBindings(inBindings),
        outputSignalSlotIds: [],
        parameterSlotIds: resolvePhaseParamSlotIds(res.computeParams),
        readStateSlotIds: [],
        writeStateSlotIds: [],
        readBufferSlotIds: [],
        writeBufferSlotIds: [],
        outputPortIds: [],
        inputPortIds: [...res.computeInputPorts],
        traceability: trace,
      });
    } else if (res.supportsStateSplit) {
      const readOpId = `op:${node.id}:read_state`;
      const writeOpId = `op:${node.id}:write_state`;
      const hasDirectCompute = res.computeInputPorts.length > 0;
      const outLayout = getSignalLayoutForPort(contract, 'out');

      const readInputBindings = buildInputBindingsForPorts(res.readStateInputPorts);
      const readParamSlotIds = resolvePhaseParamSlotIds(res.readStateParams);
      const computeParamSlotIds = resolvePhaseParamSlotIds(res.computeParams);
      const writeParamSlotIds = resolvePhaseParamSlotIds(res.writeStateParams);

      if (hasDirectCompute) {
        const delayedSlotId = `sig:${node.id}:delayed`;
        const outSlotId = `sig:${node.id}:out`;
        const computeOpId = `op:${node.id}:compute`;

        registerSignalSlot(delayedSlotId, outLayout, readOpId, node.id, 'delayed');
        registerSignalSlot(outSlotId, outLayout, computeOpId, node.id, 'out');
        nodeOutputSlotMap.set(`${node.id}::out`, outSlotId);

        const delayedBinding: OperationInputBinding = {
          portId: 'delayed',
          signalSlotId: delayedSlotId,
          isControlPort: false,
          defaultValue: 0,
        };
        const computeInputBindings = [delayedBinding, ...buildInputBindingsForPorts(res.computeInputPorts)];
        const writeInputBindings = [delayedBinding, ...buildInputBindingsForPorts(res.writeStateInputPorts)];

        operations.push({
          id: readOpId,
          kind: 'READ_STATE',
          nodeId: node.id,
          nodeType: node.type,
          label: `${node.type}.read_state (${node.id})`,
          bypassed: false,
          inputBindings: readInputBindings,
          outputBindings: [{ portId: 'delayed', signalSlotId: delayedSlotId }],
          inputSignalSlotIds: connectedSlotsFromBindings(readInputBindings),
          outputSignalSlotIds: [delayedSlotId],
          parameterSlotIds: readParamSlotIds,
          readStateSlotIds: stateSlot ? [stateSlot.id] : [],
          writeStateSlotIds: [],
          readBufferSlotIds: bufferSlot ? [bufferSlot.id] : [],
          writeBufferSlotIds: [],
          outputPortIds: ['delayed'],
          inputPortIds: [...res.readStateInputPorts],
          traceability: trace,
        });

        operations.push({
          id: computeOpId,
          kind: 'COMPUTE',
          nodeId: node.id,
          nodeType: node.type,
          label: `${node.type}.compute (${node.id})`,
          bypassed: false,
          inputBindings: computeInputBindings,
          outputBindings: [{ portId: 'out', signalSlotId: outSlotId }],
          inputSignalSlotIds: connectedSlotsFromBindings(computeInputBindings),
          outputSignalSlotIds: [outSlotId],
          parameterSlotIds: computeParamSlotIds,
          readStateSlotIds: [],
          writeStateSlotIds: [],
          readBufferSlotIds: [],
          writeBufferSlotIds: [],
          outputPortIds: ['out'],
          inputPortIds: ['delayed', ...res.computeInputPorts],
          traceability: trace,
        });

        operations.push({
          id: writeOpId,
          kind: 'WRITE_STATE',
          nodeId: node.id,
          nodeType: node.type,
          label: `${node.type}.write_state (${node.id})`,
          bypassed: false,
          inputBindings: writeInputBindings,
          outputBindings: [],
          inputSignalSlotIds: connectedSlotsFromBindings(writeInputBindings),
          outputSignalSlotIds: [],
          parameterSlotIds: writeParamSlotIds,
          readStateSlotIds: stateSlot ? [stateSlot.id] : [],
          writeStateSlotIds: stateSlot ? [stateSlot.id] : [],
          readBufferSlotIds: [],
          writeBufferSlotIds: bufferSlot ? [bufferSlot.id] : [],
          outputPortIds: [],
          inputPortIds: ['delayed', ...res.writeStateInputPorts],
          traceability: trace,
        });
      } else {
        const outSlotId = `sig:${node.id}:out`;
        registerSignalSlot(outSlotId, outLayout, readOpId, node.id, 'out');
        nodeOutputSlotMap.set(`${node.id}::out`, outSlotId);

        const outTapBinding: OperationInputBinding = {
          portId: 'out',
          signalSlotId: outSlotId,
          isControlPort: false,
          defaultValue: 0,
        };
        const writeInputBindings = [outTapBinding, ...buildInputBindingsForPorts(res.writeStateInputPorts)];

        operations.push({
          id: readOpId,
          kind: 'READ_STATE',
          nodeId: node.id,
          nodeType: node.type,
          label: `${node.type}.read_state (${node.id})`,
          bypassed: false,
          inputBindings: readInputBindings,
          outputBindings: [{ portId: 'out', signalSlotId: outSlotId }],
          inputSignalSlotIds: connectedSlotsFromBindings(readInputBindings),
          outputSignalSlotIds: [outSlotId],
          parameterSlotIds: readParamSlotIds,
          readStateSlotIds: stateSlot ? [stateSlot.id] : [],
          writeStateSlotIds: [],
          readBufferSlotIds: bufferSlot ? [bufferSlot.id] : [],
          writeBufferSlotIds: [],
          outputPortIds: ['out'],
          inputPortIds: [...res.readStateInputPorts],
          traceability: trace,
        });

        operations.push({
          id: writeOpId,
          kind: 'WRITE_STATE',
          nodeId: node.id,
          nodeType: node.type,
          label: `${node.type}.write_state (${node.id})`,
          bypassed: false,
          inputBindings: writeInputBindings,
          outputBindings: [],
          inputSignalSlotIds: connectedSlotsFromBindings(writeInputBindings),
          outputSignalSlotIds: [],
          parameterSlotIds: writeParamSlotIds,
          readStateSlotIds: stateSlot ? [stateSlot.id] : [],
          writeStateSlotIds: stateSlot ? [stateSlot.id] : [],
          readBufferSlotIds: [],
          writeBufferSlotIds: bufferSlot ? [bufferSlot.id] : [],
          outputPortIds: [],
          inputPortIds: ['out', ...res.writeStateInputPorts],
          traceability: trace,
        });
      }

      if (stateSlot) {
        stateSlot.readerOpIds.push(readOpId, writeOpId);
        stateSlot.writerOpIds.push(writeOpId);
      }
      if (bufferSlot) {
        bufferSlot.readerOpIds.push(readOpId);
        bufferSlot.writerOpIds.push(writeOpId);
      }
    } else if (node.type === 'fdn4' || node.type === 'fdn8') {
      const sz = node.type === 'fdn8' ? 8 : 4;
      const hasDecayCv = !res.bypassed && routedSlotIdByPort.has(`${node.id}::param-decay`);
      const computeParamSlotIds = resolvePhaseParamSlotIds(res.computeParams);

      for (let i = 1; i <= sz; i++) {
        const outPort = `out-${i}`;
        const opId = `op:${node.id}:compute:${outPort}`;
        const outSlotId = `sig:${node.id}:${outPort}`;
        registerSignalSlot(outSlotId, 'stereo', opId, node.id, outPort);
        nodeOutputSlotMap.set(`${node.id}::${outPort}`, outSlotId);

        const activeInPorts = res.feedthroughPairs
          .filter((fp) => fp.outputPortId === outPort && !fp.isControlParam && fp.hasDirectFeedthrough)
          .map((fp) => fp.inputPortId);

        if (hasDecayCv) {
          activeInPorts.push('param-decay');
        }

        const inBindings = buildInputBindingsForPorts(activeInPorts);

        operations.push({
          id: opId,
          kind: 'COMPUTE',
          nodeId: node.id,
          nodeType: node.type,
          label: `${node.type}.${outPort}${res.bypassed ? ' [bypass]' : ''} (${node.id})`,
          bypassed: res.bypassed,
          inputBindings: inBindings,
          outputBindings: [{ portId: outPort, signalSlotId: outSlotId }],
          inputSignalSlotIds: connectedSlotsFromBindings(inBindings),
          outputSignalSlotIds: [outSlotId],
          parameterSlotIds: computeParamSlotIds,
          readStateSlotIds: [],
          writeStateSlotIds: [],
          readBufferSlotIds: [],
          writeBufferSlotIds: [],
          outputPortIds: [outPort],
          inputPortIds: activeInPorts,
          traceability: trace,
        });
      }
    } else {
      const opId = `op:${node.id}:compute`;
      const outPorts = res.primaryOutputPorts;
      const outSlotIds: string[] = [];
      const outBindings: OperationOutputBinding[] = [];
      for (const outPort of outPorts) {
        const outSlotId = `sig:${node.id}:${outPort}`;
        registerSignalSlot(outSlotId, getSignalLayoutForPort(contract, outPort), opId, node.id, outPort);
        nodeOutputSlotMap.set(`${node.id}::${outPort}`, outSlotId);
        outSlotIds.push(outSlotId);
        outBindings.push({ portId: outPort, signalSlotId: outSlotId });
      }

      const inBindings = buildInputBindingsForPorts(res.computeInputPorts);

      operations.push({
        id: opId,
        kind: 'COMPUTE',
        nodeId: node.id,
        nodeType: node.type,
        label: `${node.type}${res.bypassed ? ' [bypass]' : ''} (${node.id})`,
        bypassed: res.bypassed,
        inputBindings: inBindings,
        outputBindings: outBindings,
        inputSignalSlotIds: connectedSlotsFromBindings(inBindings),
        outputSignalSlotIds: outSlotIds,
        parameterSlotIds: resolvePhaseParamSlotIds(res.computeParams),
        readStateSlotIds: stateSlot && !res.bypassed ? [stateSlot.id] : [],
        writeStateSlotIds: stateSlot && !res.bypassed ? [stateSlot.id] : [],
        readBufferSlotIds: bufferSlot && !res.bypassed ? [bufferSlot.id] : [],
        writeBufferSlotIds: bufferSlot && !res.bypassed ? [bufferSlot.id] : [],
        outputPortIds: [...outPorts],
        inputPortIds: [...res.computeInputPorts],
        traceability: trace,
      });

      if (stateSlot && !res.bypassed) {
        stateSlot.readerOpIds.push(opId);
        stateSlot.writerOpIds.push(opId);
      }
      if (bufferSlot && !res.bypassed) {
        bufferSlot.readerOpIds.push(opId);
        bufferSlot.writerOpIds.push(opId);
      }
    }
  }

  // 5. Lower explicit ROUTE_SIGNAL operations + CompiledRoutingDescriptors for every connected target port
  for (const key of sortedPortKeys) {
    const [targetNodeId, targetPortId] = key.split('::');
    const targetNode = nodeMap.get(targetNodeId)!;
    const edgesForPort = incomingByPort.get(key)!;
    const isControlPort = targetPortId.startsWith('param-');
    const routeOpId = `op:${targetNodeId}:route:${targetPortId}`;
    const routeDescId = `route:${targetNodeId}:${targetPortId}`;
    const outSlotId = routedSlotIdByPort.get(key)!;

    const transfers: CompiledEdgeTransfer[] = [];
    const inputSlotSet = new Set<string>();
    const inputSlotIds: string[] = [];
    const routeInputBindings: OperationInputBinding[] = [];
    const sourceEdgeIds: string[] = [];

    for (let idx = 0; idx < edgesForPort.length; idx++) {
      const edge = edgesForPort[idx];
      const srcSlotId = nodeOutputSlotMap.get(`${edge.sourceNodeId}::${edge.sourcePortId}`);
      if (!srcSlotId) {
        diagnostics.push(
          createCompilerDiagnostic(
            'UNRESOLVED_SIGNAL_SLOT',
            `Could not resolve produced signal slot for "${edge.sourceNodeId}.${edge.sourcePortId}" on edge "${edge.id}".`,
            { edgeIds: [edge.id], nodeIds: [edge.sourceNodeId] },
          ),
        );
        continue;
      }
      transfers.push({
        edgeId: edge.id,
        sourceNodeId: edge.sourceNodeId,
        sourcePortId: edge.sourcePortId,
        sourceSignalSlotId: srcSlotId,
        sourceChannel: edge.routing.source,
        targetChannel: edge.routing.target,
        accumulationOrder: idx,
      });
      routeInputBindings.push({
        portId: `src-${idx}`,
        signalSlotId: srcSlotId,
        isControlPort,
        defaultValue: 0,
      });
      if (!inputSlotSet.has(srcSlotId)) {
        inputSlotSet.add(srcSlotId);
        inputSlotIds.push(srcSlotId);
      }
      sourceEdgeIds.push(edge.id);
    }

    registerSignalSlot(
      outSlotId,
      isControlPort ? 'mono_control' : 'stereo',
      routeOpId,
      targetNodeId,
      targetPortId,
    );

    routingDescriptors.push({
      id: routeDescId,
      targetNodeId,
      targetPortId,
      isControlPort,
      outputSignalSlotId: outSlotId,
      transfers,
      fanInCount: transfers.length,
    });

    operations.push({
      id: routeOpId,
      kind: 'ROUTE_SIGNAL',
      nodeId: targetNodeId,
      nodeType: targetNode.type,
      label: `route -> ${targetNodeId}.${targetPortId} (${transfers.length}x)`,
      bypassed: false,
      inputBindings: routeInputBindings,
      outputBindings: [{ portId: targetPortId, signalSlotId: outSlotId }],
      inputSignalSlotIds: inputSlotIds,
      outputSignalSlotIds: [outSlotId],
      parameterSlotIds: [],
      readStateSlotIds: [],
      writeStateSlotIds: [],
      readBufferSlotIds: [],
      writeBufferSlotIds: [],
      routingDescriptorId: routeDescId,
      outputPortIds: [targetPortId],
      inputPortIds: routeInputBindings.map((b) => b.portId),
      traceability: buildTraceability(targetNode, macroOriginMap, sourceEdgeIds),
    });
  }

  // 6. Populate consumerOpIds on every SignalSlot and sort operations/slots deterministically
  operations.sort((a, b) => compareStrings(a.id, b.id));
  signalSlots.sort((a, b) => compareStrings(a.id, b.id));
  parameterSlots.sort((a, b) => compareStrings(a.id, b.id));
  stateSlots.sort((a, b) => compareStrings(a.id, b.id));
  bufferSlots.sort((a, b) => compareStrings(a.id, b.id));
  routingDescriptors.sort((a, b) => compareStrings(a.id, b.id));
  causalityAssumptions.sort((a, b) =>
    compareStrings(
      `${a.nodeId}\u0000${a.paramName}\u0000${a.kind}\u0000${String(a.expectedValue)}`,
      `${b.nodeId}\u0000${b.paramName}\u0000${b.kind}\u0000${String(b.expectedValue)}`,
    ),
  );

  for (const op of operations) {
    for (const inSlotId of op.inputSignalSlotIds) {
      const slot = signalSlotMap.get(inSlotId);
      if (!slot) {
        diagnostics.push(
          createCompilerDiagnostic(
            'UNRESOLVED_SIGNAL_SLOT',
            `Operation "${op.id}" references undefined input signal slot "${inSlotId}".`,
            { nodeIds: [op.nodeId], operationIds: [op.id] },
          ),
        );
      } else if (!slot.consumerOpIds.includes(op.id)) {
        slot.consumerOpIds.push(op.id);
      }
    }
  }

  for (const slot of signalSlots) {
    slot.consumerOpIds.sort(compareStrings);
  }
  for (const st of stateSlots) {
    st.readerOpIds.sort(compareStrings);
    st.writerOpIds.sort(compareStrings);
  }
  for (const buf of bufferSlots) {
    buf.readerOpIds.sort(compareStrings);
    buf.writerOpIds.sort(compareStrings);
  }

  return {
    ok: !diagnostics.some((d) => d.severity === 'error'),
    sortedNodes,
    sortedEdges: validEdges,
    nodeTemporalResolutions,
    causalityAssumptions,
    signalSlots,
    parameterSlots,
    stateSlots,
    bufferSlots,
    routingDescriptors,
    operations,
    diagnostics,
    macroExpandedNodeCount,
  };
}

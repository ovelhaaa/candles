/**
 * Normalized DspGraph -> Explicit Graph IR Lowering — Candles M2.1 (M2.1.10, M2.1.14, M2.1.15, M2.1.17)
 *
 * Responsibilities:
 * - Canonical lexicographic ordering of nodes and edges so compilation is 100% invariant
 *   to input array permutations.
 * - Strict contract & port validation (never silently ignores unknown primitives or ports).
 * - Explicit state split (`READ_STATE` / optional `COMPUTE` / `WRITE_STATE`) for stateful
 *   circular-buffer primitives based on resolved per-port/per-param/per-bypass direct feedthrough.
 * - Per-output-port lowering for `fdn4` and `fdn8` so sparse/diagonal matrices preserve exact
 *   port-to-port causality without false cross-port cycles.
 * - Explicit compiled routing (`CompiledRoutingDescriptor` + `ROUTE_SIGNAL` ops) with
 *   deterministic fan-in accumulation order (`0..N-1`) and full L/R/mono_sum/both preservation.
 * - Explicit SignalSlot, ParameterSlot, StateSlot, and BufferSlot allocation reusing M1.2
 *   buffer sizing policy (`computeNodeBufferRequirements`).
 * - Complete macro/visual traceability on every IR operation.
 */

import { DspEdge, DspGraph, DspNode, DspNodeType, DspParameterValue } from '../../contract/types';
import { computeNodeBufferRequirements, MemoryProfile } from '../../memory/bufferPolicy';
import {
  BufferSlot,
  CompiledEdgeTransfer,
  CompiledRoutingDescriptor,
  CompilerDiagnostic,
  IROperation,
  NodeTemporalResolution,
  OperationTraceability,
  ParameterSlot,
  SignalChannelLayout,
  SignalSlot,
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
} | null {
  switch (nodeType) {
    case 'delay':
    case 'modDelay':
    case 'allpass':
    case 'multitap':
      return { stateKind: 'circular_delay_cursor', scalarFieldCount: 3, initialValuePolicy: 'zeroed_deterministic' };
    case 'comb':
      // ptr + lastOutL + lastOutR + smoothed params
      return { stateKind: 'circular_delay_cursor', scalarFieldCount: 5, initialValuePolicy: 'zeroed_deterministic' };
    case 'pitchShift':
      // ptr + dual-window phase + grain state
      return { stateKind: 'circular_delay_cursor', scalarFieldCount: 6, initialValuePolicy: 'pitchshift_phase_0_25' };
    case 'chorus':
      // ptr + 3 LFO phases + stereo offsets
      return { stateKind: 'circular_delay_cursor', scalarFieldCount: 7, initialValuePolicy: 'chorus_triphase' };
    case 'lpf':
      return { stateKind: 'filter_memory', scalarFieldCount: 4, initialValuePolicy: 'zeroed_deterministic' };
    case 'hpf':
    case 'damping':
      return { stateKind: 'filter_memory', scalarFieldCount: 6, initialValuePolicy: 'zeroed_deterministic' };
    case 'biquad':
      // x1L,x2L,y1L,y2L,x1R,x2R,y1R,y2R + cached b0..a2 (5) + last params (4)
      return { stateKind: 'filter_memory', scalarFieldCount: 17, initialValuePolicy: 'zeroed_deterministic' };
    case 'phaser':
      // phase + 2x8 allpass state
      return { stateKind: 'phaser_allpass_bank', scalarFieldCount: 18, initialValuePolicy: 'zeroed_deterministic' };
    case 'lfo':
    case 'tremolo':
      return { stateKind: 'oscillator_phase', scalarFieldCount: 2, initialValuePolicy: 'zeroed_deterministic' };
    case 'clamp':
    case 'envelope':
      return { stateKind: 'envelope_follower', scalarFieldCount: 2, initialValuePolicy: 'zeroed_deterministic' };
    case 'oscilloscope':
    case 'spectrum':
      return { stateKind: 'diagnostic_ring_buffer', scalarFieldCount: 1026, initialValuePolicy: 'zeroed_deterministic' };
    case 'latency':
      return { stateKind: 'latency_probe_state', scalarFieldCount: 4, initialValuePolicy: 'zeroed_deterministic' };
    case 'audioFile':
      return { stateKind: 'audio_file_cursor', scalarFieldCount: 3, initialValuePolicy: 'zeroed_deterministic' };
    default:
      return null;
  }
}

function summarizeParamValue(val: DspParameterValue): number | string {
  if (val.kind === 'scalar') return Number.isFinite(val.value) ? val.value : 0;
  if (val.kind === 'expression') return val.value;
  return `${val.size}x${val.size}_matrix`;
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
            suggestion: 'Remove unsupported primitive or implement its M2.1 lowering.',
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
  const resolutionMap = new Map<string, NodeTemporalResolution>();
  for (const node of sortedNodes) {
    const res = resolveNodeTemporalBehavior(node, validEdges, sampleRate);
    nodeTemporalResolutions.push(res);
    resolutionMap.set(node.id, res);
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

    // 4a. Parameter slots
    const nodeParamSlotIds: string[] = [];
    const paramNames = Object.keys(node.parameters).sort(compareStrings);
    for (const paramName of paramNames) {
      const pVal = node.parameters[paramName];
      const spec = contract.parameters.find((p) => p.name === paramName);
      const cvKey = `${node.id}::param-${paramName}`;
      const cvSlotId = routedSlotIdByPort.get(cvKey) ?? null;
      const pSlotId = `param:${node.id}:${paramName}`;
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
        valueSummary: summarizeParamValue(pVal),
      });
      nodeParamSlotIds.push(pSlotId);
    }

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
        readerOpIds: [],
        writerOpIds: [],
        initialValuePolicy: stateSpec.initialValuePolicy,
      };
      stateSlots.push(stateSlot);
    }

    // 4c. Circular buffer slot (reuses M1.2 bufferPolicy)
    let bufferSlot: BufferSlot | null = null;
    const bufReq = computeNodeBufferRequirements(node, sampleRate, validEdges, memoryProfile);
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

    const resolveInputSlotsForPorts = (ports: string[]): string[] => {
      const slotIds: string[] = [];
      for (const p of ports) {
        const routed = routedSlotIdByPort.get(`${node.id}::${p}`);
        if (routed) slotIds.push(routed);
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
        inputSignalSlotIds: [],
        outputSignalSlotIds: [outSlotId],
        parameterSlotIds: nodeParamSlotIds,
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
      const inSlots = resolveInputSlotsForPorts(res.computeInputPorts);
      operations.push({
        id: opId,
        kind: 'IO_OUTPUT',
        nodeId: node.id,
        nodeType: node.type,
        label: `audioOut (${node.id})`,
        bypassed: false,
        inputSignalSlotIds: inSlots,
        outputSignalSlotIds: [],
        parameterSlotIds: nodeParamSlotIds,
        readStateSlotIds: [],
        writeStateSlotIds: [],
        readBufferSlotIds: [],
        writeBufferSlotIds: [],
        outputPortIds: [],
        inputPortIds: [...res.computeInputPorts],
        traceability: trace,
      });
    } else if (res.supportsStateSplit) {
      // Explicit READ_STATE -> [optional COMPUTE for dry/allpass direct feedthrough] -> WRITE_STATE
      const readOpId = `op:${node.id}:read_state`;
      const writeOpId = `op:${node.id}:write_state`;
      const hasDirectCompute = res.computeInputPorts.length > 0;
      const outLayout = getSignalLayoutForPort(contract, 'out');

      const readInputSlots = resolveInputSlotsForPorts(res.readStateInputPorts);

      if (hasDirectCompute) {
        // E.g. active allpass (g !== 0 or gain CV) or pitchShift (mix < 1 or mix CV):
        // READ_STATE produces internal delayed tap -> COMPUTE combines delayed + x[n] -> out;
        // WRITE_STATE consumes x[n] + delayed tap -> updates circular buffer for n+1.
        const delayedSlotId = `sig:${node.id}:delayed`;
        const outSlotId = `sig:${node.id}:out`;
        const computeOpId = `op:${node.id}:compute`;

        registerSignalSlot(delayedSlotId, outLayout, readOpId, node.id, 'delayed');
        registerSignalSlot(outSlotId, outLayout, computeOpId, node.id, 'out');
        nodeOutputSlotMap.set(`${node.id}::out`, outSlotId);

        const computeInputSlots = [delayedSlotId, ...resolveInputSlotsForPorts(res.computeInputPorts)];
        const writeInputSlots = [delayedSlotId, ...resolveInputSlotsForPorts(res.writeStateInputPorts)];

        operations.push({
          id: readOpId,
          kind: 'READ_STATE',
          nodeId: node.id,
          nodeType: node.type,
          label: `${node.type}.read_state (${node.id})`,
          bypassed: false,
          inputSignalSlotIds: readInputSlots,
          outputSignalSlotIds: [delayedSlotId],
          parameterSlotIds: nodeParamSlotIds,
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
          inputSignalSlotIds: computeInputSlots,
          outputSignalSlotIds: [outSlotId],
          parameterSlotIds: nodeParamSlotIds,
          readStateSlotIds: [],
          writeStateSlotIds: [],
          readBufferSlotIds: [],
          writeBufferSlotIds: [],
          outputPortIds: ['out'],
          inputPortIds: [...res.computeInputPorts],
          traceability: trace,
        });

        operations.push({
          id: writeOpId,
          kind: 'WRITE_STATE',
          nodeId: node.id,
          nodeType: node.type,
          label: `${node.type}.write_state (${node.id})`,
          bypassed: false,
          inputSignalSlotIds: writeInputSlots,
          outputSignalSlotIds: [],
          parameterSlotIds: nodeParamSlotIds,
          readStateSlotIds: stateSlot ? [stateSlot.id] : [],
          writeStateSlotIds: stateSlot ? [stateSlot.id] : [],
          readBufferSlotIds: [],
          writeBufferSlotIds: bufferSlot ? [bufferSlot.id] : [],
          outputPortIds: [],
          inputPortIds: [...res.writeStateInputPorts],
          traceability: trace,
        });
      } else {
        // Pure causal delay split (delay, modDelay, comb, static multitap >=1 samp,
        // pitchShift mix===1, chorus mix===1, allpass gain===0):
        // READ_STATE directly produces `out`; WRITE_STATE consumes `in-1`/`in` (+ read `out` for internal fb/comb)
        const outSlotId = `sig:${node.id}:out`;
        registerSignalSlot(outSlotId, outLayout, readOpId, node.id, 'out');
        nodeOutputSlotMap.set(`${node.id}::out`, outSlotId);

        const writeInputSlots = [outSlotId, ...resolveInputSlotsForPorts(res.writeStateInputPorts)];

        operations.push({
          id: readOpId,
          kind: 'READ_STATE',
          nodeId: node.id,
          nodeType: node.type,
          label: `${node.type}.read_state (${node.id})`,
          bypassed: false,
          inputSignalSlotIds: readInputSlots,
          outputSignalSlotIds: [outSlotId],
          parameterSlotIds: nodeParamSlotIds,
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
          inputSignalSlotIds: writeInputSlots,
          outputSignalSlotIds: [],
          parameterSlotIds: nodeParamSlotIds,
          readStateSlotIds: stateSlot ? [stateSlot.id] : [],
          writeStateSlotIds: stateSlot ? [stateSlot.id] : [],
          readBufferSlotIds: [],
          writeBufferSlotIds: bufferSlot ? [bufferSlot.id] : [],
          outputPortIds: [],
          inputPortIds: [...res.writeStateInputPorts],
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
      // Per-output-port COMPUTE operations for port-exact matrix direct feedthrough
      const sz = node.type === 'fdn8' ? 8 : 4;
      const hasDecayCv = !res.bypassed && routedSlotIdByPort.has(`${node.id}::param-decay`);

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

        const inSlots = resolveInputSlotsForPorts(activeInPorts);

        operations.push({
          id: opId,
          kind: 'COMPUTE',
          nodeId: node.id,
          nodeType: node.type,
          label: `${node.type}.${outPort}${res.bypassed ? ' [bypass]' : ''} (${node.id})`,
          bypassed: res.bypassed,
          inputSignalSlotIds: inSlots,
          outputSignalSlotIds: [outSlotId],
          parameterSlotIds: nodeParamSlotIds,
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
      // Single-op COMPUTE node (filters, mixer, clamp, envelope, spatial, control, diagnostic, or bypassed delay)
      const opId = `op:${node.id}:compute`;
      const outPorts = res.primaryOutputPorts;
      const outSlotIds: string[] = [];
      for (const outPort of outPorts) {
        const outSlotId = `sig:${node.id}:${outPort}`;
        registerSignalSlot(outSlotId, getSignalLayoutForPort(contract, outPort), opId, node.id, outPort);
        nodeOutputSlotMap.set(`${node.id}::${outPort}`, outSlotId);
        outSlotIds.push(outSlotId);
      }

      const inSlots = resolveInputSlotsForPorts(res.computeInputPorts);

      operations.push({
        id: opId,
        kind: 'COMPUTE',
        nodeId: node.id,
        nodeType: node.type,
        label: `${node.type}${res.bypassed ? ' [bypass]' : ''} (${node.id})`,
        bypassed: res.bypassed,
        inputSignalSlotIds: inSlots,
        outputSignalSlotIds: outSlotIds,
        parameterSlotIds: nodeParamSlotIds,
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
      inputSignalSlotIds: inputSlotIds,
      outputSignalSlotIds: [outSlotId],
      parameterSlotIds: [],
      readStateSlotIds: [],
      writeStateSlotIds: [],
      readBufferSlotIds: [],
      writeBufferSlotIds: [],
      routingDescriptorId: routeDescId,
      outputPortIds: [targetPortId],
      inputPortIds: [],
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

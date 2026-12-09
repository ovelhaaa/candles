/**
 * Formal Dependency Graph Builder — Candles M2.1 (M2.1.11)
 *
 * Constructs explicit, typed dependency edges between lowered IR operations:
 *   - `instantaneous_signal` (enforcesWithinSampleOrder=true, isInstantaneousDataflow=true)
 *   - `instantaneous_param`  (enforcesWithinSampleOrder=true, isInstantaneousDataflow=true)
 *   - `state_read_before_write` (enforcesWithinSampleOrder=true, isInstantaneousDataflow=false)
 *   - `previous_state`       (enforcesWithinSampleOrder=false, isInstantaneousDataflow=false)
 *   - `structural`           (enforcesWithinSampleOrder=true, isInstantaneousDataflow=false)
 */

import {
  BufferSlot,
  CompiledRoutingDescriptor,
  IRDependency,
  IROperation,
  SignalSlot,
  StateSlot,
} from '../contract/irTypes';

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function buildDependencyGraph(
  operations: IROperation[],
  signalSlots: SignalSlot[],
  stateSlots: StateSlot[],
  bufferSlots: BufferSlot[],
  routingDescriptors: CompiledRoutingDescriptor[],
): IRDependency[] {
  const opMap = new Map<string, IROperation>();
  for (const op of operations) opMap.set(op.id, op);

  const signalSlotMap = new Map<string, SignalSlot>();
  for (const s of signalSlots) signalSlotMap.set(s.id, s);

  const routingByOpId = new Map<string, CompiledRoutingDescriptor>();
  for (const r of routingDescriptors) {
    routingByOpId.set(`op:${r.targetNodeId}:route:${r.targetPortId}`, r);
  }

  const deps: IRDependency[] = [];
  const seenKeys = new Set<string>();

  const addDep = (dep: Omit<IRDependency, 'id'>) => {
    const dedupKey = `${dep.kind}|${dep.fromOpId}|${dep.toOpId}|${dep.signalSlotId ?? ''}|${dep.stateSlotId ?? ''}|${dep.bufferSlotId ?? ''}|${dep.sourceEdgeId ?? ''}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);
    deps.push({
      id: `dep:${String(deps.length + 1).padStart(5, '0')}`,
      ...dep,
    });
  };

  // 1. Signal & Parameter instantaneous dependencies (producer -> consumer)
  for (const consumerOp of operations) {
    if (consumerOp.kind === 'ROUTE_SIGNAL') {
      const desc = routingByOpId.get(consumerOp.id);
      if (desc) {
        for (const transfer of desc.transfers) {
          const slot = signalSlotMap.get(transfer.sourceSignalSlotId);
          if (!slot) continue;
          addDep({
            fromOpId: slot.producerOpId,
            toOpId: consumerOp.id,
            kind: desc.isControlPort ? 'instantaneous_param' : 'instantaneous_signal',
            enforcesWithinSampleOrder: true,
            isInstantaneousDataflow: true,
            sourceNodeId: transfer.sourceNodeId,
            targetNodeId: desc.targetNodeId,
            sourcePortId: transfer.sourcePortId,
            targetPortId: desc.targetPortId,
            sourceEdgeId: transfer.edgeId,
            signalSlotId: slot.id,
            reason: desc.isControlPort
              ? `CV edge "${transfer.edgeId}" (${transfer.sourceNodeId}.${transfer.sourcePortId} -> ${desc.targetNodeId}.${desc.targetPortId}) feeds parameter routing instantaneously.`
              : `Signal edge "${transfer.edgeId}" (${transfer.sourceNodeId}.${transfer.sourcePortId} -> ${desc.targetNodeId}.${desc.targetPortId}) feeds signal routing instantaneously.`,
          });
        }
      }
      continue;
    }

    for (const inSlotId of consumerOp.inputSignalSlotIds) {
      const slot = signalSlotMap.get(inSlotId);
      if (!slot) continue;
      const producerOp = opMap.get(slot.producerOpId);
      if (!producerOp) continue;

      const isParamRoute = producerOp.kind === 'ROUTE_SIGNAL' && slot.sourcePortId.startsWith('param-');

      addDep({
        fromOpId: slot.producerOpId,
        toOpId: consumerOp.id,
        kind: isParamRoute ? 'instantaneous_param' : 'instantaneous_signal',
        enforcesWithinSampleOrder: true,
        isInstantaneousDataflow: true,
        sourceNodeId: slot.sourceNodeId,
        targetNodeId: consumerOp.nodeId,
        sourcePortId: slot.sourcePortId,
        targetPortId: isParamRoute ? slot.sourcePortId : slot.sourcePortId,
        signalSlotId: slot.id,
        reason: isParamRoute
          ? `Routed CV slot "${slot.id}" feeds "${consumerOp.id}" instantaneously at sample n.`
          : `Signal slot "${slot.id}" produced by "${slot.producerOpId}" is read instantaneously by "${consumerOp.id}".`,
      });
    }
  }

  // 2. State & Buffer read-before-write (within sample n) AND previous_state (across sample n -> n+1)
  const addStateSplitDeps = (
    slotId: string,
    nodeId: string,
    readerOpIds: string[],
    writerOpIds: string[],
    isBuffer: boolean,
  ) => {
    const readOps = readerOpIds
      .map((id) => opMap.get(id))
      .filter((op): op is IROperation => Boolean(op && op.kind === 'READ_STATE'));
    const writeOps = writerOpIds
      .map((id) => opMap.get(id))
      .filter((op): op is IROperation => Boolean(op && op.kind === 'WRITE_STATE'));

    for (const rOp of readOps) {
      for (const wOp of writeOps) {
        addDep({
          fromOpId: rOp.id,
          toOpId: wOp.id,
          kind: 'state_read_before_write',
          enforcesWithinSampleOrder: true,
          isInstantaneousDataflow: false,
          sourceNodeId: nodeId,
          targetNodeId: nodeId,
          ...(isBuffer ? { bufferSlotId: slotId } : { stateSlotId: slotId }),
          reason: `${rOp.id} must read sample n-k history from ${slotId} before ${wOp.id} overwrites it at sample n.`,
        });

        addDep({
          fromOpId: wOp.id,
          toOpId: rOp.id,
          kind: 'previous_state',
          enforcesWithinSampleOrder: false,
          isInstantaneousDataflow: false,
          sourceNodeId: nodeId,
          targetNodeId: nodeId,
          ...(isBuffer ? { bufferSlotId: slotId } : { stateSlotId: slotId }),
          reason: `${wOp.id} commits state/buffer history at sample n consumed by ${rOp.id} at sample n+1 (z^-1 boundary).`,
        });
      }
    }
  };

  for (const st of stateSlots) {
    addStateSplitDeps(st.id, st.nodeId, st.readerOpIds, st.writerOpIds, false);
  }
  for (const buf of bufferSlots) {
    addStateSplitDeps(buf.id, buf.nodeId, buf.readerOpIds, buf.writerOpIds, true);
  }

  // Canonical deterministic sort & re-indexing of dependency IDs
  deps.sort((a, b) => {
    const ka = `${a.fromOpId}\u0000${a.toOpId}\u0000${a.kind}\u0000${a.signalSlotId ?? ''}\u0000${a.stateSlotId ?? ''}\u0000${a.bufferSlotId ?? ''}\u0000${a.sourceEdgeId ?? ''}`;
    const kb = `${b.fromOpId}\u0000${b.toOpId}\u0000${b.kind}\u0000${b.signalSlotId ?? ''}\u0000${b.stateSlotId ?? ''}\u0000${b.bufferSlotId ?? ''}\u0000${b.sourceEdgeId ?? ''}`;
    return compareStrings(ka, kb);
  });

  for (let i = 0; i < deps.length; i++) {
    deps[i].id = `dep:${String(i + 1).padStart(5, '0')}`;
  }

  return deps;
}

/**
 * Deterministic Causal Topological Scheduler & Independent Schedule Verifier — Candles M2.1 (M2.1.16)
 *
 * - Scheduling: Deterministic Kahn's algorithm with min-heap lexicographic tie-breaking
 *   over `enforcesWithinSampleOrder === true` dependencies (O((V + E) log V)).
 * - Independent Verification: `verifyExecutionSchedule()` checks all 6 formal invariants
 *   completely independently of Kahn's algorithm (reusable both after compilation and during
 *   strict Graph IR deserialization).
 */

import {
  BufferSlot,
  ExecutionSchedule,
  IRDependency,
  IROperation,
  ParameterSlot,
  ScheduleVerificationReport,
  SignalSlot,
  StateSlot,
} from '../contract/irTypes';
import { canonicalJsonStringify, sha256Hex } from '../utils/sha256';

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deterministic binary min-heap for strings */
class StringMinHeap {
  private items: string[] = [];

  get size(): number {
    return this.items.length;
  }

  push(value: string): void {
    this.items.push(value);
    let idx = this.items.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.items[idx] < this.items[parent]) {
        const tmp = this.items[parent];
        this.items[parent] = this.items[idx];
        this.items[idx] = tmp;
        idx = parent;
      } else {
        break;
      }
    }
  }

  pop(): string | undefined {
    if (this.items.length === 0) return undefined;
    const min = this.items[0];
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      let idx = 0;
      const len = this.items.length;
      while (true) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && this.items[left] < this.items[smallest]) smallest = left;
        if (right < len && this.items[right] < this.items[smallest]) smallest = right;
        if (smallest !== idx) {
          const tmp = this.items[idx];
          this.items[idx] = this.items[smallest];
          this.items[smallest] = tmp;
          idx = smallest;
        } else {
          break;
        }
      }
    }
    return min;
  }
}

export function computeScheduleSignature(
  orderedOperationIds: string[],
  dependencies: IRDependency[],
): string {
  const withinSampleEdges = dependencies
    .filter((d) => d.enforcesWithinSampleOrder)
    .map((d) => [d.fromOpId, d.toOpId, d.kind])
    .sort((a, b) =>
      compareStrings(a[0], b[0]) || compareStrings(a[1], b[1]) || compareStrings(a[2], b[2]),
    );

  return sha256Hex(
    canonicalJsonStringify({
      algorithm: 'kahn_deterministic_lexicographic',
      orderedOperationIds,
      withinSampleEdges,
    }),
  );
}

/**
 * Independent Schedule Verifier — verifies every causal, slot-liveness, and state-ordering
 * invariant directly against the IR without trusting the scheduler.
 */
export function verifyExecutionSchedule(
  operations: IROperation[],
  dependencies: IRDependency[],
  signalSlots: SignalSlot[],
  parameterSlots: ParameterSlot[],
  stateSlots: StateSlot[],
  bufferSlots: BufferSlot[],
  orderedOperationIds: string[],
): ScheduleVerificationReport {
  const errors: string[] = [];

  const opMap = new Map<string, IROperation>();
  for (const op of operations) opMap.set(op.id, op);

  const signalSlotMap = new Map<string, SignalSlot>();
  for (const s of signalSlots) signalSlotMap.set(s.id, s);

  const paramSlotMap = new Map<string, ParameterSlot>();
  for (const p of parameterSlots) paramSlotMap.set(p.id, p);

  const stateSlotMap = new Map<string, StateSlot>();
  for (const st of stateSlots) stateSlotMap.set(st.id, st);

  const bufferSlotMap = new Map<string, BufferSlot>();
  for (const buf of bufferSlots) bufferSlotMap.set(buf.id, buf);

  // Invariant 1: Every IR operation appears exactly once
  let allOperationsPresentOnce = true;
  const posMap = new Map<string, number>();
  for (let i = 0; i < orderedOperationIds.length; i++) {
    const id = orderedOperationIds[i];
    if (!opMap.has(id)) {
      allOperationsPresentOnce = false;
      errors.push(`Schedule contains unknown operation "${id}" at step ${i}.`);
    } else if (posMap.has(id)) {
      allOperationsPresentOnce = false;
      errors.push(`Schedule contains duplicate operation "${id}" at steps ${posMap.get(id)} and ${i}.`);
    } else {
      posMap.set(id, i);
    }
  }
  for (const op of operations) {
    if (!posMap.has(op.id)) {
      allOperationsPresentOnce = false;
      errors.push(`Operation "${op.id}" is missing from the execution schedule.`);
    }
  }

  // Invariants 2 & 3: All instantaneous deps & state_read_before_write deps satisfied
  let allInstantaneousDepsSatisfied = true;
  let allStateReadBeforeWriteSatisfied = true;

  for (const dep of dependencies) {
    if (!dep.enforcesWithinSampleOrder) continue;
    const fromPos = posMap.get(dep.fromOpId);
    const toPos = posMap.get(dep.toOpId);
    if (fromPos === undefined || toPos === undefined || fromPos >= toPos) {
      if (dep.kind === 'state_read_before_write') {
        allStateReadBeforeWriteSatisfied = false;
        errors.push(
          `INVALID_STATE_ORDER: Dependency "${dep.id}" (${dep.fromOpId} -> ${dep.toOpId}) violated (pos ${fromPos} vs ${toPos}).`,
        );
      } else {
        allInstantaneousDepsSatisfied = false;
        errors.push(
          `Dependency "${dep.id}" (${dep.kind}: ${dep.fromOpId} -> ${dep.toOpId}) violated (pos ${fromPos} vs ${toPos}).`,
        );
      }
    }
  }

  // Also explicitly verify every READ_STATE precedes WRITE_STATE on the same StateSlot or BufferSlot
  const checkReadBeforeWriteSlot = (slotId: string, readers: string[], writers: string[]) => {
    for (const rId of readers) {
      const rOp = opMap.get(rId);
      if (!rOp || rOp.kind !== 'READ_STATE') continue;
      for (const wId of writers) {
        const wOp = opMap.get(wId);
        if (!wOp || wOp.kind !== 'WRITE_STATE') continue;
        const rPos = posMap.get(rId);
        const wPos = posMap.get(wId);
        if (rPos === undefined || wPos === undefined || rPos >= wPos) {
          allStateReadBeforeWriteSatisfied = false;
          errors.push(
            `INVALID_STATE_ORDER: Slot "${slotId}" READ_STATE "${rId}" (step ${rPos}) must precede WRITE_STATE "${wId}" (step ${wPos}).`,
          );
        }
      }
    }
  };
  for (const st of stateSlots) checkReadBeforeWriteSlot(st.id, st.readerOpIds, st.writerOpIds);
  for (const buf of bufferSlots) checkReadBeforeWriteSlot(buf.id, buf.readerOpIds, buf.writerOpIds);

  // Invariant 4: All signal slots defined strictly before use
  let allSignalSlotsDefinedBeforeUse = true;
  for (const op of operations) {
    const opPos = posMap.get(op.id);
    for (const inSlotId of op.inputSignalSlotIds) {
      const slot = signalSlotMap.get(inSlotId);
      if (!slot) {
        allSignalSlotsDefinedBeforeUse = false;
        errors.push(`UNRESOLVED_SIGNAL_SLOT: Operation "${op.id}" reads unknown signal slot "${inSlotId}".`);
        continue;
      }
      const prodPos = posMap.get(slot.producerOpId);
      if (prodPos === undefined || opPos === undefined || prodPos >= opPos) {
        allSignalSlotsDefinedBeforeUse = false;
        errors.push(
          `Signal slot "${inSlotId}" used by "${op.id}" (step ${opPos}) before producer "${slot.producerOpId}" (step ${prodPos}).`,
        );
      }
    }
  }

  // Invariant 5: All parameter slots resolved AND any CV signal consumed by an op is produced strictly before op
  let allParameterSlotsResolved = true;
  for (const op of operations) {
    const opPos = posMap.get(op.id);
    for (const pId of op.parameterSlotIds) {
      const pSlot = paramSlotMap.get(pId);
      if (!pSlot) {
        allParameterSlotsResolved = false;
        errors.push(`Operation "${op.id}" references unknown parameter slot "${pId}".`);
      } else if (pSlot.cvSignalSlotId) {
        const cvSig = signalSlotMap.get(pSlot.cvSignalSlotId);
        if (!cvSig) {
          allParameterSlotsResolved = false;
          errors.push(`Parameter slot "${pId}" references unknown CV signal slot "${pSlot.cvSignalSlotId}".`);
        } else {
          const cvProdPos = posMap.get(cvSig.producerOpId);
          if (cvProdPos === undefined || opPos === undefined || cvProdPos >= opPos) {
            allParameterSlotsResolved = false;
            errors.push(
              `CV signal slot "${pSlot.cvSignalSlotId}" for parameter "${pId}" used by "${op.id}" (step ${opPos}) before producer "${cvSig.producerOpId}" (step ${cvProdPos}).`,
            );
          }
        }
      }
    }
  }

  // Invariant 6: All state & buffer slots resolved
  let allStateAndBufferSlotsResolved = true;
  for (const op of operations) {
    for (const stId of [...op.readStateSlotIds, ...op.writeStateSlotIds]) {
      if (!stateSlotMap.has(stId)) {
        allStateAndBufferSlotsResolved = false;
        errors.push(`Operation "${op.id}" references unknown state slot "${stId}".`);
      }
    }
    for (const bufId of [...op.readBufferSlotIds, ...op.writeBufferSlotIds]) {
      if (!bufferSlotMap.has(bufId)) {
        allStateAndBufferSlotsResolved = false;
        errors.push(`Operation "${op.id}" references unknown buffer slot "${bufId}".`);
      }
    }
  }

  const valid =
    errors.length === 0 &&
    allOperationsPresentOnce &&
    allInstantaneousDepsSatisfied &&
    allStateReadBeforeWriteSatisfied &&
    allSignalSlotsDefinedBeforeUse &&
    allParameterSlotsResolved &&
    allStateAndBufferSlotsResolved;

  return {
    valid,
    checkedOperationCount: operations.length,
    checkedDependencyCount: dependencies.length,
    allOperationsPresentOnce,
    allInstantaneousDepsSatisfied,
    allStateReadBeforeWriteSatisfied,
    allSignalSlotsDefinedBeforeUse,
    allParameterSlotsResolved,
    allStateAndBufferSlotsResolved,
    errors,
  };
}

/**
 * Generates a deterministic topological ExecutionSchedule using Kahn's algorithm with
 * lexicographic tie-breaking, then verifies it independently.
 * Returns null if the within-sample ordering graph contains a cycle.
 */
export function buildDeterministicSchedule(
  operations: IROperation[],
  dependencies: IRDependency[],
  signalSlots: SignalSlot[],
  parameterSlots: ParameterSlot[],
  stateSlots: StateSlot[],
  bufferSlots: BufferSlot[],
): ExecutionSchedule | null {
  const opIds = operations.map((o) => o.id).sort(compareStrings);
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const id of opIds) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }

  // Deduplicate within-sample directed pairs (from -> to) for clean in-degree tracking
  const seenEdge = new Set<string>();
  for (const dep of dependencies) {
    if (!dep.enforcesWithinSampleOrder) continue;
    if (!inDegree.has(dep.fromOpId) || !inDegree.has(dep.toOpId)) continue;
    if (dep.fromOpId === dep.toOpId) return null; // Immediate self-loop
    const key = `${dep.fromOpId}\u0000${dep.toOpId}`;
    if (seenEdge.has(key)) continue;
    seenEdge.add(key);
    adj.get(dep.fromOpId)!.push(dep.toOpId);
    inDegree.set(dep.toOpId, inDegree.get(dep.toOpId)! + 1);
  }

  for (const [, list] of adj) list.sort(compareStrings);

  const ready = new StringMinHeap();
  const depthMap = new Map<string, number>();

  for (const id of opIds) {
    if (inDegree.get(id) === 0) {
      ready.push(id);
      depthMap.set(id, 0);
    }
  }

  const orderedOperationIds: string[] = [];
  let maxDepth = 0;

  while (ready.size > 0) {
    const u = ready.pop()!;
    orderedOperationIds.push(u);
    const uDepth = depthMap.get(u) ?? 0;
    if (uDepth > maxDepth) maxDepth = uDepth;

    for (const v of adj.get(u)!) {
      const nextDepth = uDepth + 1;
      const prevDepth = depthMap.get(v) ?? 0;
      if (nextDepth > prevDepth) depthMap.set(v, nextDepth);

      const deg = inDegree.get(v)! - 1;
      inDegree.set(v, deg);
      if (deg === 0) {
        ready.push(v);
      }
    }
  }

  if (orderedOperationIds.length !== opIds.length) {
    return null;
  }

  const operationDepths: Record<string, number> = {};
  for (const id of orderedOperationIds) {
    operationDepths[id] = depthMap.get(id) ?? 0;
  }

  const scheduleSignature = computeScheduleSignature(orderedOperationIds, dependencies);
  const verification = verifyExecutionSchedule(
    operations,
    dependencies,
    signalSlots,
    parameterSlots,
    stateSlots,
    bufferSlots,
    orderedOperationIds,
  );

  return {
    algorithm: 'kahn_deterministic_lexicographic',
    orderedOperationIds,
    operationDepths,
    criticalPathLength: orderedOperationIds.length > 0 ? maxDepth + 1 : 0,
    scheduleSignature,
    verification,
  };
}

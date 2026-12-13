/**
 * Preliminary Resource Planner, Slot Lifetimes & Op-Count Inventory — Candles M2.1 (M2.1.18 – M2.1.20)
 *
 * STRICT SCIENTIFIC HONESTY:
 * - Reuses M1.2 `BufferSlot` sizing (Flexible vs Compact profiles).
 * - Explicitly separates:
 *     1. Logical DSP memory (`signalSlots + stateSlots + delayBuffers`)
 *     2. Estimated JavaScript runtime object/array overhead
 *     3. Conceptual compiled backend footprint (flat arrays + aliased registers — NOT measured MCU SRAM)
 * - Performs non-mutating interval-graph lifetime analysis & greedy register aliasing estimate.
 * - Produces a static per-sample operation-count inventory (NEVER fake MCPS, CPU %, or MCU feasibility).
 */

import { DspNode } from '../../contract/types';
import { MemoryProfile } from '../../memory/bufferPolicy';
import {
  BufferSlot,
  CompilerDiagnostic,
  ComputationalCostEstimate,
  ExecutionSchedule,
  IROperation,
  ParameterSlot,
  ResourcePlan,
  SignalSlot,
  SlotLifetime,
  StateSlot,
} from '../contract/irTypes';
import { createCompilerDiagnostic } from '../diagnostics/compilerDiagnostics';

export const DEFAULT_COMPILER_MEMORY_BUDGET_BYTES = 64 * 1024 * 1024; // 64 MiB logical DSP ceiling

interface NodeOpProfile {
  addSub: number;
  mul: number;
  bufRead: number;
  bufWrite: number;
  interp: number;
  matrixMul: number;
  transcendental: number;
  dynamicCoeff: number;
  dataDependent?: boolean;
}

function estimateNodePerSampleOps(node: DspNode, paramSlots: ParameterSlot[]): NodeOpProfile {
  if (node.bypassed && node.type !== 'audioIn' && node.type !== 'audioOut' && node.type !== 'audioFile') {
    if (node.type === 'mixer') {
      return { addSub: 6, mul: 0, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 0, transcendental: 0, dynamicCoeff: 0 };
    }
    return { addSub: 0, mul: 0, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 0, transcendental: 0, dynamicCoeff: 0 };
  }

  const hasCv = (p: string) =>
    paramSlots.some((ps) => ps.nodeId === node.id && ps.paramName === p && ps.hasCvModulation);

  switch (node.type) {
    case 'audioIn':
    case 'audioFile':
      return { addSub: 0, mul: 0, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 0, transcendental: 0, dynamicCoeff: 0 };
    case 'audioOut':
      return { addSub: 0, mul: 2, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 0, transcendental: 0, dynamicCoeff: 0 };
    case 'delay':
    case 'modDelay':
      return { addSub: 4, mul: 4, bufRead: 2, bufWrite: 2, interp: 2, matrixMul: 0, transcendental: 0, dynamicCoeff: 0 };
    case 'allpass':
      return { addSub: 6, mul: 6, bufRead: 2, bufWrite: 2, interp: 2, matrixMul: 0, transcendental: 0, dynamicCoeff: 0 };
    case 'comb':
      return { addSub: 8, mul: 8, bufRead: 2, bufWrite: 2, interp: 2, matrixMul: 0, transcendental: 0, dynamicCoeff: 0 };
    case 'multitap':
      return { addSub: 8, mul: 8, bufRead: 8, bufWrite: 2, interp: 8, matrixMul: 0, transcendental: 0, dynamicCoeff: 0 };
    case 'pitchShift':
      return {
        addSub: 14,
        mul: 16,
        bufRead: 4,
        bufWrite: 2,
        interp: 4,
        matrixMul: 0,
        transcendental: 2,
        dynamicCoeff: hasCv('semitones') ? 1 : 0,
        dataDependent: true,
      };
    case 'chorus':
      return { addSub: 18, mul: 18, bufRead: 6, bufWrite: 2, interp: 6, matrixMul: 0, transcendental: 6, dynamicCoeff: 0 };
    case 'lpf':
      return {
        addSub: 4,
        mul: 2,
        bufRead: 0,
        bufWrite: 0,
        interp: 0,
        matrixMul: 0,
        transcendental: hasCv('cutoff') ? 1 : 0,
        dynamicCoeff: hasCv('cutoff') ? 1 : 0,
      };
    case 'hpf':
    case 'damping':
      return {
        addSub: 6,
        mul: 2,
        bufRead: 0,
        bufWrite: 0,
        interp: 0,
        matrixMul: 0,
        transcendental: hasCv('cutoff') ? 1 : 0,
        dynamicCoeff: hasCv('cutoff') ? 1 : 0,
      };
    case 'biquad': {
      const dyn = hasCv('freq') || hasCv('q') || hasCv('gain');
      return {
        addSub: 8,
        mul: 10,
        bufRead: 0,
        bufWrite: 0,
        interp: 0,
        matrixMul: 0,
        transcendental: dyn ? 3 : 0,
        dynamicCoeff: dyn ? 1 : 0,
        dataDependent: dyn,
      };
    }
    case 'phaser':
      return { addSub: 24, mul: 24, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 0, transcendental: 2, dynamicCoeff: 1 };
    case 'tremolo':
      return { addSub: 4, mul: 4, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 0, transcendental: 2, dynamicCoeff: 0 };
    case 'fdn4':
      return { addSub: 24, mul: 8, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 32, transcendental: 0, dynamicCoeff: 0 };
    case 'fdn8':
      return { addSub: 112, mul: 16, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 128, transcendental: 0, dynamicCoeff: 0 };
    case 'stereoFdn': {
      const dimEntry = node.parameters.dimension;
      const n = dimEntry && dimEntry.kind === 'scalar' ? (dimEntry.value >= 8 ? 8 : dimEntry.value <= 2 ? 2 : 4) : 4;
      const famEntry = node.parameters.matrixFamily;
      const fam = famEntry && famEntry.kind === 'scalar' ? Math.round(famEntry.value) : 4;
      const absModeEntry = node.parameters.absorptionMode;
      const absMode = absModeEntry && absModeEntry.kind === 'scalar' ? Math.round(absModeEntry.value) : 0;
      const absTopoEntry = node.parameters.absorptionTopology;
      const absTopo = absTopoEntry && absTopoEntry.kind === 'scalar' ? Math.round(absTopoEntry.value) : 0;
      const matrixOps =
        fam <= 3 ? n : fam === 4 ? n * Math.log2(n) : fam === 5 ? 3 * n : fam === 6 || fam === 7 ? 4 * n : n * n;
      // Extra ops per line for M3.3 internal loop absorption H_i(z) (0 transcendentals in steady audio loop)
      let absAdd = 0;
      let absMul = 0;
      if (absMode === 1) {
        absMul = n;
      } else if (absMode === 2) {
        absMul = absTopo === 1 ? 5 * n : 3 * n;
        absAdd = absTopo === 1 ? 4 * n : 2 * n;
      } else if (absMode === 3) {
        absMul = absTopo === 1 ? 10 * n : 6 * n;
        absAdd = absTopo === 1 ? 8 * n : 4 * n;
      }
      // Extra ops per line for M3.4 internal delay modulation (ZERO transcendentals in steady loop!)
      const modEn = node.parameters.modulationEnabled?.kind === 'scalar' ? node.parameters.modulationEnabled.value >= 0.5 : false;
      const modMode = node.parameters.modulationMode?.kind === 'scalar' ? Math.round(node.parameters.modulationMode.value) : 0;
      const modDepth = node.parameters.modDepthMs?.kind === 'scalar' ? node.parameters.modDepthMs.value : 0;
      const modInterp = node.parameters.modInterpolation?.kind === 'scalar' ? Math.round(node.parameters.modInterpolation.value) : 2;
      const modMask = node.parameters.modLineMask?.kind === 'scalar' ? Math.round(node.parameters.modLineMask.value) : 0;
      let activeModN = 0;
      if (modEn && modMode > 0 && modDepth > 0) {
        if (modMask <= 0) {
          activeModN = n;
        } else {
          for (let i = 0; i < n; i++) if ((modMask >> i) & 1) activeModN++;
        }
      }
      const modAdd = activeModN * (modMode === 3 ? 4 : 4);
      const modMul = activeModN * (modMode === 3 ? 5 : 3);
      const interpAdd = activeModN * (modInterp === 2 ? 9 : modInterp === 1 || modInterp === 3 ? 2 : 0);
      const interpMul = activeModN * (modInterp === 2 ? 7 : modInterp === 1 || modInterp === 3 ? 1 : 0);
      return {
        addSub: 4 * n + 4 + absAdd + modAdd + interpAdd,
        mul: 4 * n + 6 + absMul + modMul + interpMul,
        bufRead: n, // N mono reads (NOT 2*N!)
        bufWrite: n, // N mono writes (NOT 2*N!)
        interp: activeModN,
        matrixMul: Math.round(matrixOps + 4 * n), // A + B (Nx2) + C (2xN)
        transcendental: 0,
        dynamicCoeff: 0,
      };
    }
    case 'mixer':
      return { addSub: 6, mul: 10, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 0, transcendental: 0, dynamicCoeff: 0 };
    case 'clamp': {
      const modeEntry = node.parameters.mode;
      const modeVal = modeEntry && modeEntry.kind === 'scalar' ? modeEntry.value : 1;
      return {
        addSub: 4,
        mul: 6,
        bufRead: 0,
        bufWrite: 0,
        interp: 0,
        matrixMul: 0,
        transcendental: modeVal === 1 ? 2 : 0,
        dynamicCoeff: 0,
        dataDependent: modeVal === 2,
      };
    }
    case 'envelope':
      return {
        addSub: 3,
        mul: 3,
        bufRead: 0,
        bufWrite: 0,
        interp: 0,
        matrixMul: 0,
        transcendental: 0,
        dynamicCoeff: 0,
        dataDependent: true,
      };
    case 'stereoWidth':
      return { addSub: 4, mul: 4, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 0, transcendental: 0, dynamicCoeff: 0 };
    case 'panner':
      return { addSub: 2, mul: 4, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 0, transcendental: 2, dynamicCoeff: 0 };
    case 'lfo':
      return { addSub: 1, mul: 2, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 0, transcendental: 1, dynamicCoeff: 0 };
    case 'knob':
      return { addSub: 2, mul: 1, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 0, transcendental: 0, dynamicCoeff: 0 };
    case 'math':
      return {
        addSub: 2,
        mul: 2,
        bufRead: 0,
        bufWrite: 0,
        interp: 0,
        matrixMul: 0,
        transcendental: 0,
        dynamicCoeff: 0,
        dataDependent: true,
      };
    case 'oscilloscope':
    case 'spectrum':
      return { addSub: 1, mul: 0, bufRead: 0, bufWrite: 1, interp: 0, matrixMul: 0, transcendental: 0, dynamicCoeff: 0 };
    case 'latency':
      return { addSub: 1, mul: 0, bufRead: 0, bufWrite: 0, interp: 0, matrixMul: 0, transcendental: 0, dynamicCoeff: 0, dataDependent: true };
    case 'diffuserBank': {
      const stEntry = node.parameters.stages;
      const stages = Math.max(2, Math.min(8, Math.round(stEntry && stEntry.kind === 'scalar' ? stEntry.value : 4)));
      return {
        addSub: stages * 4,
        mul: stages * 4,
        bufRead: stages * 2,
        bufWrite: stages * 2,
        interp: 0,
        matrixMul: 0,
        transcendental: 0,
        dynamicCoeff: 0,
      };
    }
    case 'nestedAllpass': {
      const lvlEntry = node.parameters.levels;
      const levels = lvlEntry && lvlEntry.kind === 'scalar' && lvlEntry.value >= 3 ? 3 : 2;
      return {
        addSub: levels * 4,
        mul: levels * 4,
        bufRead: levels * 2,
        bufWrite: levels * 2,
        interp: 0,
        matrixMul: 0,
        transcendental: 0,
        dynamicCoeff: 0,
      };
    }
    case 'modAllpass':
      return {
        addSub: 10,
        mul: 10,
        bufRead: 2,
        bufWrite: 2,
        interp: 2,
        matrixMul: 0,
        transcendental: 2,
        dynamicCoeff: 0,
      };
    case 'stereoRotate':
      return {
        addSub: 2,
        mul: 4,
        bufRead: 0,
        bufWrite: 0,
        interp: 0,
        matrixMul: 4,
        transcendental: hasCv('angleDeg') ? 2 : 0,
        dynamicCoeff: hasCv('angleDeg') ? 1 : 0,
      };
  }
}

function computeSlotLifetimesAndAliasing(
  signalSlots: SignalSlot[],
  operations: IROperation[],
  schedule: ExecutionSchedule | null,
): {
  slotLifetimes: SlotLifetime[];
  aliasedSlotCount: number;
  aliasedBytes: number;
} {
  const stepMap = new Map<string, number>();
  const order = schedule ? schedule.orderedOperationIds : operations.map((o) => o.id);
  for (let i = 0; i < order.length; i++) {
    stepMap.set(order[i], i);
  }

  const rawLifetimes = signalSlots.map((slot) => {
    const birthStep = stepMap.get(slot.producerOpId) ?? 0;
    let lastUseStep = birthStep;
    for (const cId of slot.consumerOpIds) {
      const cStep = stepMap.get(cId);
      if (cStep !== undefined && cStep > lastUseStep) {
        lastUseStep = cStep;
      }
    }
    return {
      slotId: slot.id,
      layout: slot.layout,
      frameBytes: slot.frameBytes,
      birthStep,
      lastUseStep,
      spanSteps: Math.max(0, lastUseStep - birthStep),
      conceptualAliasGroup: 0,
    };
  });

  // Non-mutating greedy interval coloring (separate pools by layout so stereo & mono slots never alias)
  const assignPool = (items: SlotLifetime[], startGroupId: number): { nextGroupId: number; poolBytes: number } => {
    const sorted = [...items].sort((a, b) => a.birthStep - b.birthStep || a.lastUseStep - b.lastUseStep || (a.slotId < b.slotId ? -1 : 1));
    // Track end step of each active register group
    const groupEndStep: number[] = [];
    let frameBytes = 0;
    for (const item of sorted) {
      frameBytes = item.frameBytes;
      let assigned = -1;
      for (let g = 0; g < groupEndStep.length; g++) {
        // Strict disjointness: a slot born at step B can reuse a register whose lastUse <= B
        if (groupEndStep[g] <= item.birthStep) {
          assigned = g;
          groupEndStep[g] = item.lastUseStep;
          break;
        }
      }
      if (assigned === -1) {
        assigned = groupEndStep.length;
        groupEndStep.push(item.lastUseStep);
      }
      item.conceptualAliasGroup = startGroupId + assigned;
    }
    return {
      nextGroupId: startGroupId + groupEndStep.length,
      poolBytes: groupEndStep.length * frameBytes,
    };
  };

  const stereoItems = rawLifetimes.filter((l) => l.layout === 'stereo');
  const monoItems = rawLifetimes.filter((l) => l.layout === 'mono_control');

  const stereoRes = assignPool(stereoItems, 0);
  const monoRes = assignPool(monoItems, stereoRes.nextGroupId);

  rawLifetimes.sort((a, b) => a.birthStep - b.birthStep || (a.slotId < b.slotId ? -1 : 1));

  return {
    slotLifetimes: rawLifetimes,
    aliasedSlotCount: monoRes.nextGroupId,
    aliasedBytes: stereoRes.poolBytes + monoRes.poolBytes,
  };
}

export interface ResourcePlanningOutput {
  plan: ResourcePlan;
  diagnostics: CompilerDiagnostic[];
}

export function buildResourcePlan(
  nodes: DspNode[],
  operations: IROperation[],
  signalSlots: SignalSlot[],
  parameterSlots: ParameterSlot[],
  stateSlots: StateSlot[],
  bufferSlots: BufferSlot[],
  schedule: ExecutionSchedule | null,
  sampleRate: number,
  memoryProfile: MemoryProfile,
  budgetBytes: number = DEFAULT_COMPILER_MEMORY_BUDGET_BYTES,
): ResourcePlanningOutput {
  const diagnostics: CompilerDiagnostic[] = [];

  const logicalSignalSlotBytes = signalSlots.reduce((sum, s) => sum + s.frameBytes, 0);
  const logicalStateBytes = stateSlots.reduce((sum, st) => sum + st.logicalBytes, 0);
  const dspDelayBufferBytes = bufferSlots.reduce((sum, b) => sum + b.allocatedBytes, 0);
  const totalLogicalDspBytes = logicalSignalSlotBytes + logicalStateBytes + dspDelayBufferBytes;

  // Conservative JS runtime metadata/wrapper overhead estimate (V8 object headers, typed array views, descriptors)
  const estimatedJsRuntimeOverheadBytes =
    nodes.length * 512 +
    operations.length * 128 +
    (signalSlots.length + parameterSlots.length + stateSlots.length + bufferSlots.length) * 96;
  const estimatedTotalJsWorkingSetBytes = totalLogicalDspBytes + estimatedJsRuntimeOverheadBytes;

  const { slotLifetimes, aliasedSlotCount, aliasedBytes } = computeSlotLifetimesAndAliasing(
    signalSlots,
    operations,
    schedule,
  );
  const conceptualSignalSlotSavingsBytes = Math.max(0, logicalSignalSlotBytes - aliasedBytes);
  const conceptualCompiledBackendBytes = aliasedBytes + logicalStateBytes + dspDelayBufferBytes;

  // Static per-sample operation-count inventory
  let addSubOpsPerSample = 0;
  let mulOpsPerSample = 0;
  let bufferReadsPerSample = 0;
  let bufferWritesPerSample = 0;
  let interpolationsPerSample = 0;
  let matrixMulOpsPerSample = 0;
  let transcendentalOpsPerSample = 0;
  let dynamicCoeffUpdatesPerSample = 0;
  const dataDependentNodeIds: string[] = [];

  for (const node of nodes) {
    const profile = estimateNodePerSampleOps(node, parameterSlots);
    addSubOpsPerSample += profile.addSub;
    mulOpsPerSample += profile.mul;
    bufferReadsPerSample += profile.bufRead;
    bufferWritesPerSample += profile.bufWrite;
    interpolationsPerSample += profile.interp;
    matrixMulOpsPerSample += profile.matrixMul;
    transcendentalOpsPerSample += profile.transcendental;
    dynamicCoeffUpdatesPerSample += profile.dynamicCoeff;
    if (profile.dataDependent) dataDependentNodeIds.push(node.id);
  }

  // Add routing fan-in accumulation additions (each extra fan-in edge adds 2 stereo or 1 mono add)
  for (const op of operations) {
    if (op.kind === 'ROUTE_SIGNAL' && op.inputSignalSlotIds.length > 1) {
      addSubOpsPerSample += (op.inputSignalSlotIds.length - 1) * 2;
    }
  }

  const computationalCost: ComputationalCostEstimate = {
    addSubOpsPerSample,
    mulOpsPerSample,
    bufferReadsPerSample,
    bufferWritesPerSample,
    interpolationsPerSample,
    matrixMulOpsPerSample,
    transcendentalOpsPerSample,
    dynamicCoeffUpdatesPerSample,
    hasDataDependentOperations: dataDependentNodeIds.length > 0,
    dataDependentNodeIds: dataDependentNodeIds.sort(),
    disclaimer:
      'Static per-sample operation-count inventory derived from primitive mathematical models. Not a measured CPU %, MCPS, or MCU real-time deadline guarantee.',
  };

  const exceedsBudget = totalLogicalDspBytes > budgetBytes;
  if (exceedsBudget) {
    diagnostics.push(
      createCompilerDiagnostic(
        'MEMORY_BUDGET_EXCEEDED',
        `Planned logical DSP memory (${totalLogicalDspBytes.toLocaleString('en-US')} bytes) exceeds configured budget (${budgetBytes.toLocaleString('en-US')} bytes) under profile "${memoryProfile}" at ${sampleRate} Hz.`,
        {
          nodeIds: bufferSlots.map((b) => b.nodeId),
          suggestion:
            memoryProfile === 'flexible'
              ? 'Switch memory profile to "compact", reduce delay times, or increase the operational memory budget.'
              : 'Reduce delay line durations/count or increase the operational memory budget.',
        },
      ),
    );
  }

  const plan: ResourcePlan = {
    sampleRate,
    memoryProfile,
    budgetBytes,
    exceedsBudget,
    logicalSignalSlotBytes,
    logicalStateBytes,
    dspDelayBufferBytes,
    totalLogicalDspBytes,
    estimatedJsRuntimeOverheadBytes,
    estimatedTotalJsWorkingSetBytes,
    conceptualCompiledBackendBytes,
    signalSlotCount: signalSlots.length,
    conceptualAliasedSignalSlotCount: aliasedSlotCount,
    conceptualSignalSlotSavingsBytes,
    parameterSlotCount: parameterSlots.length,
    stateSlotCount: stateSlots.length,
    bufferSlotCount: bufferSlots.length,
    slotLifetimes,
    computationalCost,
    disclaimer:
      'Separates logical DSP memory (signal slots, scalar states, delay buffers), estimated JS runtime wrapper overhead, and conceptual flat-array backend footprint (non-mutating register aliasing estimate). Does not represent measured V8 heap or compiled C++/MCU binary SRAM.',
  };

  return { plan, diagnostics };
}

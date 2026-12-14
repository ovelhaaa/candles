/**
 * Deterministic Causal Execution Engine — Candles M2.2 (`causal_topological_v1`)
 *
 * Strictly executes validated Graph IR Schema v2 plans in deterministic topological order:
 *  - Zero implicit Jacobi 1-sample hop delays between nodes.
 *  - Preserves intrinsic primitive delays via explicit `READ_STATE` / `COMPUTE` / `WRITE_STATE`.
 *  - Pre-allocated flat `Float64Array` signal/parameter/scalar state + `Float32Array` delay buffers.
 *  - Zero explicit heap allocations inside `processBlock` hot loop.
 *  - Single-update parameter smoothing per node per sample (immune to split-op / FDN double-stepping).
 *  - Full audio-rate CV evaluated at exact scheduled phase.
 *  - Safe parameter lifecycle (`hot_update_only`, `buffer_resize_required`,
 *    `recompile_required_causality_change`, `recompile_required_structural`, `invalid_update`).
 *  - Optional `diagnosticMode` runtime schedule & invariant verification.
 *  - Explicit bounded numerical safety & fault logging (never silently masks instability).
 */

import {
  CausalityAssumption,
  classifyParameterUpdateImpact,
  GraphIR,
  GRAPH_EXECUTOR_VERSION,
  ParameterUpdateAction,
} from '../../compiler';
import { DspNodeType } from '../../contract/types';
import { PARAMETER_POLICIES } from '../../params/parameterPolicy';
import { computeBiquadCoeffsInto, computeOnePoleHpfAlpha, computeOnePoleLpfAlpha } from '../../primitives/filters';
import { readDelayCubicSafeRaw, readDelayLinearRaw } from '../../primitives/interpolation';
import {
  clampVal,
  DSP_POLICY,
  DSP_PRECISION_POLICY,
} from '../../primitives/numericalPolicy';
import { evaluateSafeMathAst } from '../../primitives/safeMathExpr';
import {
  CausalExecutor,
  EXECUTOR_STATE_LAYOUT_VERSION,
  ExecutorDetailedFdnEnergyBreakdown,
  ExecutorDetailedInternalEnergyReport,
  ExecutorDiagnostics,
  ExecutorInternalEnergyReport,
  ExecutorMemoryStats,
  ExecutorNodeEnergyEntry,
  ExecutorNodeTelemetrySnapshot,
  ExecutorOptions,
  ExecutorPerOutputTelemetry,
  ExecutorPrepareResult,
  ExecutorTraceDiffuserSnapshot,
  ExecutorTraceDiffuserStageSnapshot,
  ExecutorTraceFdnLineSnapshot,
  ExecutorTraceFdnSnapshot,
  ExecutorTraceSampleSnapshot,
  NodeStateTransferDecision,
  NodeStateTransferDecisionKind,
  ParameterUpdateOptions,
  ParameterUpdatePolicyAction,
  ParameterUpdateResult,
  RuntimeBufferLimitEvent,
  RuntimeFaultEntry,
  StateTransferReport,
} from '../contract/executorTypes';
import { dissipationRateToRt60, rt60ToDissipationRate } from '../../absorption';
import {
  readDelayAllpassFirstOrderRawOffset,
  readDelayCubicCatmullRomRawOffset,
  readDelayIntegerRawOffset,
  readDelayLinearRawOffset,
} from '../../primitives/fractionalDelay';
import { stepLutSineOscillator } from '../../modulation/oscillators';
import { stepSmoothRandomLine } from '../../modulation/smoothRandom';
import { generateModulationRates } from '../../modulation/phaseDistribution';
import { validateStereoFdnRuntimeParamUpdate } from '../../modulation/modulationPolicy';
import {
  CompiledInstruction,
  initNodeStateValues,
  InstructionOpcode,
  NodeDelayBufferRuntime,
  NodeRuntimeDescriptor,
  prepareCausalPlan,
  PreparedExecutionPlan,
  recomputeNodeCachedCoeffs,
  recomputeStereoFdnAbsorptionCoeffs,
  resetStereoFdnModulationState,
} from '../preparation/preparePlan';

const TWO_PI = 6.283185307179586;
const QUARTER_PI = 0.7853981633974483;
const SQRT2 = 1.4142135623730951;
const OVERFLOW_LIMIT = DSP_POLICY.overflowLimit;

interface AudioFileAsset {
  L: Float32Array;
  R: Float32Array | null;
  ptr: number;
  playing: boolean;
}

function resizeCircularBufferPreserveHistory(
  buf: NodeDelayBufferRuntime,
  newCapacity: number,
): void {
  const oldLen = buf.capacitySamples;
  const oldL = buf.bufferL;
  const oldR = buf.bufferR;
  const oldPtr = buf.ptr;
  const nextL = new Float32Array(newCapacity);
  const nextR = new Float32Array(newCapacity);

  const copyCount = Math.min(oldLen, newCapacity);
  for (let age = 1; age <= copyCount; age++) {
    let srcIdx = oldPtr - age;
    if (srcIdx < 0) srcIdx += oldLen;
    const dstIdx = newCapacity - age;
    nextL[dstIdx] = oldL[srcIdx];
    nextR[dstIdx] = oldR[srcIdx];
  }
  buf.bufferL = nextL;
  buf.bufferR = nextR;
  buf.ptr = 0;
  buf.capacitySamples = newCapacity;
}

export class CandlesCausalExecutor implements CausalExecutor {
  private plan: PreparedExecutionPlan | null = null;
  private audioFiles = new Map<string, AudioFileAsset>();
  private missingAssetReported: Uint8Array = new Uint8Array(0);

  // Runtime counters & diagnostics
  private samplesProcessed = 0;
  private blocksProcessed = 0;
  private resetCount = 0;
  private panicCount = 0;
  private paramUpdateCount = 0;
  private bufferResizeCount = 0;

  private lastOutL = 0;
  private lastOutR = 0;

  // Bounded fault & buffer limit tracking
  private faults: RuntimeFaultEntry[] = [];
  private faultCount = 0;
  private overflowCount = 0;
  private nonFiniteCount = 0;
  private recoveryCount = 0;
  private bufferLimitMap = new Map<string, RuntimeBufferLimitEvent>();

  // Diagnostic mode scratch buffers (pre-allocated in prepare(), zero allocations in hot loop)
  private slotWrittenFlags: Uint8Array = new Uint8Array(0);
  private nodeSmoothFlags: Uint8Array = new Uint8Array(0);
  private diagSamplesVerified = 0;
  private diagReadBeforeWriteViolations = 0;
  private diagDoubleWriteViolations = 0;
  private diagDoubleSmoothViolations = 0;
  private diagBufferBoundsViolations = 0;
  private diagViolations: string[] = [];

  // Active smooth node fast counter (0 => skip smoothing pass completely)
  private activeSmoothNodeCount = 0;

  // M3.5.2 Opt-in Reference Trace Mode (ZERO hot-path overhead or allocation when disabled)
  private traceEnabled = false;
  private traceSchedule: Int32Array = new Int32Array(0);
  private traceCursor = 0;
  private traceGlobalSampleIndex = 0;
  private traceSnapshots: ExecutorTraceSampleSnapshot[] = [];

  enableReferenceTrace(checkpointSamples: number[]): void {
    const uniqueSorted = Array.from(
      new Set(
        checkpointSamples
          .filter((s) => Number.isFinite(s) && s >= 0)
          .map((s) => Math.floor(s)),
      ),
    ).sort((a, b) => a - b);
    this.traceSchedule = Int32Array.from(uniqueSorted);
    this.traceCursor = 0;
    this.traceGlobalSampleIndex = 0;
    this.traceSnapshots = [];
    this.traceEnabled = uniqueSorted.length > 0;
  }

  disableReferenceTrace(): void {
    this.traceEnabled = false;
  }

  clearReferenceTrace(): void {
    this.traceCursor = 0;
    this.traceGlobalSampleIndex = 0;
    this.traceSnapshots = [];
  }

  getReferenceTraceSnapshots(): ExecutorTraceSampleSnapshot[] {
    return this.traceSnapshots;
  }

  prepare(ir: GraphIR, options: ExecutorOptions = {}): ExecutorPrepareResult {
    // Transactional: prepare candidate plan completely BEFORE touching `this.plan`
    const res = prepareCausalPlan(ir, options);
    if (!res.ok || !res.plan) {
      return {
        ok: false,
        diagnostics: res.diagnostics,
        planSummary: null,
        preflight: res.preflight,
      };
    }

    this.plan = res.plan;
    this.missingAssetReported = new Uint8Array(res.plan.nodes.length);
    this.slotWrittenFlags = new Uint8Array(res.plan.signalSlotCount);
    this.nodeSmoothFlags = new Uint8Array(res.plan.nodes.length);
    this.activeSmoothNodeCount = 0;

    this.samplesProcessed = 0;
    this.blocksProcessed = 0;
    this.resetCount = 0;
    this.panicCount = 0;
    this.paramUpdateCount = 0;
    this.bufferResizeCount = 0;
    this.lastOutL = 0;
    this.lastOutR = 0;

    this.faults = [];
    this.faultCount = 0;
    this.overflowCount = 0;
    this.nonFiniteCount = 0;
    this.recoveryCount = 0;
    this.bufferLimitMap.clear();

    this.diagSamplesVerified = 0;
    this.diagReadBeforeWriteViolations = 0;
    this.diagDoubleWriteViolations = 0;
    this.diagDoubleSmoothViolations = 0;
    this.diagBufferBoundsViolations = 0;
    this.diagViolations = [];

    // Drop orphan audio files no longer in graph
    for (const fid of Array.from(this.audioFiles.keys())) {
      if (!res.plan.nodeIndexById.has(fid)) {
        this.audioFiles.delete(fid);
      }
    }

    return {
      ok: true,
      diagnostics: [],
      planSummary: res.plan.summary,
      preflight: res.preflight,
    };
  }

  getPreparedIR(): GraphIR | null {
    return this.plan ? this.plan.ir : null;
  }

  dispose(): void {
    this.plan = null;
    this.audioFiles.clear();
    this.faults = [];
    this.bufferLimitMap.clear();
    this.diagViolations = [];
    this.slotWrittenFlags = new Uint8Array(0);
    this.nodeSmoothFlags = new Uint8Array(0);
    this.missingAssetReported = new Uint8Array(0);
    this.activeSmoothNodeCount = 0;
  }

  reset(): void {
    const plan = this.plan;
    if (!plan) return;
    this.resetCount++;
    plan.signalStorage.fill(0);

    for (let i = 0; i < plan.states.length; i++) {
      initNodeStateValues(plan.states[i]);
    }
    for (let i = 0; i < plan.buffers.length; i++) {
      plan.buffers[i].bufferL.fill(0);
      plan.buffers[i].bufferR.fill(0);
      plan.buffers[i].ptr = 0;
    }
    for (let i = 0; i < plan.nodes.length; i++) {
      const n = plan.nodes[i];
      for (let p = 0; p < n.paramCurr.length; p++) {
        n.paramCurr[p] = n.paramTargets[p];
        n.paramSmoothActive[p] = 0;
      }
      n.hasActiveSmoothing = 0;
      n.telPeak = 0;
      n.telSumSq = 0;
      n.telSumSqL = 0;
      n.telSumSqR = 0;
      n.telSampleCount = 0;
      n.telWindowAccum = 0;
      n.telWindowSamples = 0;
      n.telLastWindowEnergy = 0;
      n.telPrevWindowEnergy = 0;
      n.telExcessiveAmplitudeCount = 0;
      n.telNonFiniteCount = 0;
      n.telRecoveryCount = 0;
      if (n.outTelPeak) n.outTelPeak.fill(0);
      if (n.outTelSumSqL) n.outTelSumSqL.fill(0);
      if (n.outTelSumSqR) n.outTelSumSqR.fill(0);
      if (n.stereoFdn) {
        n.stereoFdn.linePtrs.fill(0);
        n.stereoFdn.linePeak.fill(0);
        n.stereoFdn.lineSumSq.fill(0);
        n.stereoFdn.lineReadSumSq.fill(0);
        n.stereoFdn.lineFaults.fill(0);
        n.stereoFdn.lineStoredEnergy.fill(0);
        n.stereoFdn.rawDelayed.fill(0);
        n.stereoFdn.energyResyncCountdown = 0;
        n.stereoFdn.resyncLineIdx = 0;
        n.stereoFdn.resyncSamplePos = 0;
        n.stereoFdn.resyncLineAccum = 0;
        n.stereoFdn.s1_z1.fill(0);
        n.stereoFdn.s1_z2.fill(0);
        n.stereoFdn.s2_z1.fill(0);
        n.stereoFdn.s2_z2.fill(0);
        resetStereoFdnModulationState(n.stereoFdn, plan.sampleRate);
      }
      recomputeNodeCachedCoeffs(n, n.stateIdx >= 0 ? plan.states[n.stateIdx] : null, plan.sampleRate);
    }
    for (const af of this.audioFiles.values()) {
      af.ptr = 0;
    }

    this.activeSmoothNodeCount = 0;
    this.lastOutL = 0;
    this.lastOutR = 0;
    this.samplesProcessed = 0;
    this.blocksProcessed = 0;
    this.faults = [];
    this.faultCount = 0;
    this.overflowCount = 0;
    this.nonFiniteCount = 0;
    this.recoveryCount = 0;
    this.bufferLimitMap.clear();
    this.missingAssetReported.fill(0);
    this.diagSamplesVerified = 0;
    this.diagReadBeforeWriteViolations = 0;
    this.diagDoubleWriteViolations = 0;
    this.diagDoubleSmoothViolations = 0;
    this.diagBufferBoundsViolations = 0;
    this.diagViolations = [];
  }

  panic(): void {
    const plan = this.plan;
    if (!plan) return;
    this.panicCount++;
    plan.signalStorage.fill(0);
    for (let i = 0; i < plan.buffers.length; i++) {
      plan.buffers[i].bufferL.fill(0);
      plan.buffers[i].bufferR.fill(0);
      plan.buffers[i].ptr = 0;
    }
    for (let i = 0; i < plan.states.length; i++) {
      initNodeStateValues(plan.states[i]);
    }
    for (let i = 0; i < plan.nodes.length; i++) {
      const n = plan.nodes[i];
      if (n.stereoFdn) {
        n.stereoFdn.linePtrs.fill(0);
        n.stereoFdn.lineStoredEnergy.fill(0);
        n.stereoFdn.rawDelayed.fill(0);
        n.stereoFdn.energyResyncCountdown = 0;
        n.stereoFdn.resyncLineIdx = 0;
        n.stereoFdn.resyncSamplePos = 0;
        n.stereoFdn.resyncLineAccum = 0;
        n.stereoFdn.s1_z1.fill(0);
        n.stereoFdn.s1_z2.fill(0);
        n.stereoFdn.s2_z1.fill(0);
        n.stereoFdn.s2_z2.fill(0);
        resetStereoFdnModulationState(n.stereoFdn, plan.sampleRate);
      }
      recomputeNodeCachedCoeffs(n, n.stateIdx >= 0 ? plan.states[n.stateIdx] : null, plan.sampleRate);
    }
    this.lastOutL = 0;
    this.lastOutR = 0;
  }

  setAudioFile(
    nodeId: string,
    bufferL: Float32Array,
    bufferR: Float32Array | null = null,
    playing = true,
  ): void {
    this.audioFiles.set(nodeId, {
      L: bufferL,
      R: bufferR,
      ptr: 0,
      playing: Boolean(playing),
    });
    if (this.plan) {
      const idx = this.plan.nodeIndexById.get(nodeId);
      if (idx !== undefined) {
        this.missingAssetReported[idx] = 0;
      }
    }
  }

  removeAudioFile(nodeId: string): void {
    this.audioFiles.delete(nodeId);
    if (this.plan) {
      const idx = this.plan.nodeIndexById.get(nodeId);
      if (idx !== undefined) {
        this.missingAssetReported[idx] = 0;
      }
    }
  }

  playAudioFile(nodeId: string, playing: boolean, resetPtr = false): void {
    const af = this.audioFiles.get(nodeId);
    if (!af) return;
    af.playing = Boolean(playing);
    if (playing && resetPtr) {
      af.ptr = 0;
    }
  }

  triggerLatencyPing(nodeId: string): void {
    const plan = this.plan;
    if (!plan) return;
    const nIdx = plan.nodeIndexById.get(nodeId);
    if (nIdx === undefined) return;
    const node = plan.nodes[nIdx];
    if (node.nodeType !== 'latency' || node.stateIdx < 0) return;
    const st = plan.states[node.stateIdx];
    st.i32[0] = 1; // pingTriggered
    st.i32[1] = 1; // pingActive
    st.i32[2] = 0; // pingTimer
    st.f64[0] = -1; // lastMeasuredMs
  }

  getLatencyResult(nodeId: string): number | null {
    const plan = this.plan;
    if (!plan) return null;
    const nIdx = plan.nodeIndexById.get(nodeId);
    if (nIdx === undefined) return null;
    const node = plan.nodes[nIdx];
    if (node.nodeType !== 'latency' || node.stateIdx < 0) return null;
    const ms = plan.states[node.stateIdx].f64[0];
    return ms >= 0 ? ms : null;
  }

  private mapPolicyAction(action: ParameterUpdateAction): ParameterUpdatePolicyAction {
    switch (action) {
      case 'hot_update_only':
        return 'HOT_UPDATE';
      case 'buffer_resize_required':
        return 'BUFFER_RESIZE_REQUIRED';
      case 'recompile_required_causality_change':
      case 'recompile_required_structural':
        return 'RECOMPILE_REQUIRED';
      default:
        return 'REJECTED';
    }
  }

  private validateScalarParameterBounds(
    nodeType: DspNodeType,
    paramName: string,
    rawValue: number,
    sampleRate: number,
  ): { effectiveValue: number; clamped: boolean; clampedReason?: string } {
    const rule = PARAMETER_POLICIES[nodeType]?.[paramName];
    if (rule) {
      const lo = typeof rule.safeMin === 'function' ? rule.safeMin(sampleRate) : rule.safeMin;
      const hi = typeof rule.safeMax === 'function' ? rule.safeMax(sampleRate) : rule.safeMax;
      if (rawValue < lo) {
        return {
          effectiveValue: lo,
          clamped: true,
          clampedReason: `Clamped "${nodeType}.${paramName}" from ${rawValue} to safeMin ${lo}.`,
        };
      }
      if (rawValue > hi) {
        return {
          effectiveValue: hi,
          clamped: true,
          clampedReason: `Clamped "${nodeType}.${paramName}" from ${rawValue} to safeMax ${hi}.`,
        };
      }
      return { effectiveValue: rawValue, clamped: false };
    }

    // Explicit bounds for primitives outside PARAMETER_POLICIES
    let lo = -Infinity;
    let hi = Infinity;
    if (nodeType === 'multitap' && (paramName === 't1' || paramName === 't2' || paramName === 't3' || paramName === 't4')) {
      lo = 0;
      hi = 2000;
    } else if (nodeType === 'multitap' && (paramName === 'g1' || paramName === 'g2' || paramName === 'g3' || paramName === 'g4')) {
      lo = -4;
      hi = 4;
    } else if (nodeType === 'stereoWidth' && paramName === 'width') {
      lo = 0;
      hi = 4;
    } else if (nodeType === 'panner' && paramName === 'pan') {
      lo = -1;
      hi = 1;
    } else if (nodeType === 'tremolo' && paramName === 'stereoPhase') {
      lo = -360;
      hi = 360;
    } else if (nodeType === 'audioOut' && paramName === 'limiter') {
      lo = 0;
      hi = 1;
    }

    if (rawValue < lo) {
      return {
        effectiveValue: lo,
        clamped: true,
        clampedReason: `Clamped "${nodeType}.${paramName}" from ${rawValue} to lower bound ${lo}.`,
      };
    }
    if (rawValue > hi) {
      return {
        effectiveValue: hi,
        clamped: true,
        clampedReason: `Clamped "${nodeType}.${paramName}" from ${rawValue} to upper bound ${hi}.`,
      };
    }
    return { effectiveValue: rawValue, clamped: false };
  }

  private violatesCausalityAssumption(
    assumptions: CausalityAssumption[],
    paramName: string,
    candidateValue: number,
  ): CausalityAssumption | null {
    for (let i = 0; i < assumptions.length; i++) {
      const a = assumptions[i];
      if (a.paramName !== paramName) continue;
      if (a.kind === 'zero_gain' && Math.abs(candidateValue) > 1e-12) {
        return a;
      }
      if (a.kind === 'full_wet_mix' && Math.abs(candidateValue - 1.0) > 1e-12) {
        return a;
      }
      if (a.kind === 'nonzero_tap_delay' && candidateValue <= 0) {
        return a;
      }
    }
    return null;
  }

  updateParameter(
    nodeId: string,
    paramName: string,
    nextValue: number | string | number[][],
    options: ParameterUpdateOptions = {},
  ): ParameterUpdateResult {
    const plan = this.plan;
    if (!plan) {
      return {
        ok: false,
        action: 'invalid_update',
        policyAction: 'REJECTED',
        applied: false,
        smoothingActive: false,
        bufferResized: false,
        nominalValue: nextValue,
        effectiveValue: null,
        clamped: false,
        reason: 'Executor is not prepared with a valid Graph IR.',
      };
    }

    const nIdx = plan.nodeIndexById.get(nodeId);
    if (nIdx === undefined) {
      return {
        ok: false,
        action: 'invalid_update',
        policyAction: 'REJECTED',
        applied: false,
        smoothingActive: false,
        bufferResized: false,
        nominalValue: nextValue,
        effectiveValue: null,
        clamped: false,
        reason: `Unknown nodeId "${nodeId}".`,
      };
    }

    const node = plan.nodes[nIdx];

    if (paramName === 'bypassed') {
      const impact = classifyParameterUpdateImpact(node.nodeType, 'bypassed', node.bypassed, nextValue, {
        conservativeCausality: plan.ir.conservativeCausality,
        nodeAssumptions: node.assumptions,
      });
      return {
        ok: false,
        action: impact.action,
        policyAction: this.mapPolicyAction(impact.action),
        applied: false,
        smoothingActive: false,
        bufferResized: false,
        nominalValue: nextValue,
        effectiveValue: null,
        clamped: false,
        reason: impact.reason,
      };
    }

    const pLocalIdx = node.paramIndexByName[paramName];
    if (pLocalIdx === undefined) {
      const impact = classifyParameterUpdateImpact(node.nodeType, paramName, undefined, nextValue);
      return {
        ok: false,
        action: impact.action,
        policyAction: this.mapPolicyAction(impact.action),
        applied: false,
        smoothingActive: false,
        bufferResized: false,
        nominalValue: nextValue,
        effectiveValue: null,
        clamped: false,
        reason: impact.reason,
      };
    }

    const paramMeta = node.params[pLocalIdx];
    const prevTarget = paramMeta.valueKind === 'scalar' ? node.paramTargets[pLocalIdx] : undefined;
    const currentSmoothed = paramMeta.valueKind === 'scalar' ? node.paramCurr[pLocalIdx] : undefined;
    const bufRuntime = node.bufferIdx >= 0 ? plan.buffers[node.bufferIdx] : null;

    if (paramMeta.valueKind === 'scalar') {
      if (typeof nextValue !== 'number' || !Number.isFinite(nextValue)) {
        return {
          ok: false,
          action: 'invalid_update',
          policyAction: 'REJECTED',
          applied: false,
          smoothingActive: false,
          bufferResized: false,
          nominalValue: nextValue,
          effectiveValue: currentSmoothed ?? null,
          clamped: false,
          reason: `Scalar parameter "${nodeId}.${paramName}" requires a finite numeric value.`,
        };
      }
    }

    // M2.3.0-C: Validate against PARAMETER_POLICIES / sampleRate safety limits BEFORE classification or resize
    let effectiveNumeric = paramMeta.valueKind === 'scalar' ? (nextValue as number) : 0;
    let clamped = false;
    let clampedReason: string | undefined;

    if (paramMeta.valueKind === 'scalar') {
      const bounds = this.validateScalarParameterBounds(
        node.nodeType,
        paramName,
        nextValue as number,
        plan.sampleRate,
      );
      effectiveNumeric = bounds.effectiveValue;
      clamped = bounds.clamped;
      clampedReason = bounds.clampedReason;
    }

    const valueForImpact = paramMeta.valueKind === 'scalar' ? effectiveNumeric : nextValue;
    const impact = classifyParameterUpdateImpact(node.nodeType, paramName, prevTarget, valueForImpact, {
      conservativeCausality: plan.ir.conservativeCausality,
      currentSmoothedValue: currentSmoothed,
      nodeAssumptions: node.assumptions,
      allocatedCapacitySamples: bufRuntime ? bufRuntime.capacitySamples : undefined,
      sampleRate: plan.sampleRate,
    });

    if (
      impact.action === 'recompile_required_causality_change' ||
      impact.action === 'recompile_required_structural' ||
      impact.action === 'invalid_update'
    ) {
      return {
        ok: false,
        action: impact.action,
        policyAction: this.mapPolicyAction(impact.action),
        applied: false,
        smoothingActive: false,
        bufferResized: false,
        nominalValue: nextValue,
        effectiveValue: currentSmoothed ?? null,
        clamped,
        clampedReason,
        reason: impact.reason,
      };
    }

    // Also double-check validated effectiveNumeric against compiled causality assumptions
    const assumptionBreach = this.violatesCausalityAssumption(node.assumptions, paramName, effectiveNumeric);
    if (assumptionBreach) {
      return {
        ok: false,
        action: 'recompile_required_causality_change',
        policyAction: 'RECOMPILE_REQUIRED',
        applied: false,
        smoothingActive: false,
        bufferResized: false,
        nominalValue: nextValue,
        effectiveValue: currentSmoothed ?? null,
        clamped,
        clampedReason,
        reason: `Update to "${nodeId}.${paramName}=${effectiveNumeric}" violates compiled causality assumption (${assumptionBreach.kind}: ${assumptionBreach.note}); recompilation required.`,
      };
    }

    // M3.4.0-B & M3.3.0-F: O(1) Audio-Thread Safe Runtime Safety Guard for stereoFdn
    // Guards Freeze eligibility, expansive-matrix RT60/ratio increases, and modulation headroom
    // STRICTLY BEFORE mutating any parameter target or buffer state!
    if (
      node.nodeType === 'stereoFdn' &&
      node.stereoFdn &&
      (paramName === 'freeze' ||
        paramName === 'rt60Sec' ||
        paramName === 'hfDecayRatio' ||
        paramName === 'lfDecayRatio' ||
        paramName === 'modDepthMs' ||
        paramName === 'modRateHz')
    ) {
      const sfdn = node.stereoFdn;
      const curRt60 = node.pRt60Sec >= 0 ? node.paramTargets[node.pRt60Sec] : 2.0;
      const curHf = node.pHfDecayRatio >= 0 ? node.paramTargets[node.pHfDecayRatio] : 0.55;
      const curLf = node.pLfDecayRatio >= 0 ? node.paramTargets[node.pLfDecayRatio] : 1.1;
      const guard = validateStereoFdnRuntimeParamUpdate({
        paramName,
        requestedValue: effectiveNumeric,
        sigmaMaxAUpperBound: sfdn.sigmaMaxAUpperBound,
        spectralRadiusA: sfdn.spectralRadiusA,
        freezeEligibility: sfdn.freezeEligibility,
        freezeModPolicy: sfdn.modFreezePolicy,
        isModulationActive: sfdn.modEnabled === 1 && sfdn.modIsStaticFastPath === 0,
        minLineDelaySamples: sfdn.minLineDelaySamples,
        sampleRate: plan.sampleRate,
        currentRt60Sec: curRt60,
        currentHfDecayRatio: curHf,
        currentLfDecayRatio: curLf,
        absorptionModeIndex: sfdn.absorptionModeIndex,
        allocatedHeadroomSamples: sfdn.minAllocatedHeadroomSamples,
        minCausalMarginSamples: sfdn.minCausalMarginSamples,
      });
      if (!guard.allowed) {
        const needsResize = paramName === 'modDepthMs' && guard.reason.includes('headroom');
        return {
          ok: false,
          action: needsResize ? 'buffer_resize_required' : 'invalid_update',
          policyAction: needsResize ? 'BUFFER_RESIZE_REQUIRED' : 'REJECTED',
          applied: false,
          smoothingActive: false,
          bufferResized: false,
          nominalValue: nextValue,
          effectiveValue: currentSmoothed ?? 0,
          clamped,
          clampedReason,
          reason: guard.reason,
        };
      }
    }

    // Safe scalar hot-update with preflight-checked, real-time-safe buffer resize handling
    let bufferResized = false;

    if (bufRuntime && node.nodeType !== 'stereoFdn') {
      const isDelaySizingParam =
        paramName === 'delayMs' ||
        paramName === 'modDepthMs' ||
        paramName === 'windowMs' ||
        paramName === 't1' ||
        paramName === 't2' ||
        paramName === 't3' ||
        paramName === 't4';

      if (isDelaySizingParam) {
        const marginMs = bufRuntime.modulationMarginMs > 0 ? bufRuntime.modulationMarginMs : 0;
        let requestedTotalMs = effectiveNumeric + marginMs;
        if (node.nodeType === 'modAllpass') {
          const baseMs =
            paramName === 'delayMs'
              ? effectiveNumeric
              : node.pDelayMs >= 0
                ? node.paramTargets[node.pDelayMs]
                : 11.7;
          const depthMs =
            paramName === 'modDepthMs'
              ? effectiveNumeric
              : node.pModDepthMs >= 0
                ? node.paramTargets[node.pModDepthMs]
                : 0.65;
          requestedTotalMs = baseMs + depthMs + marginMs;
        }
        const neededSamples =
          Math.ceil(requestedTotalMs * 0.001 * plan.sampleRate) +
          DSP_POLICY.interpolatorGuardSamples +
          16;

        if (neededSamples > bufRuntime.capacitySamples) {
          // Enforce single-buffer capacity limit, aggregate buffer sample limit, and memory budget BEFORE any resize
          const maxSingle = plan.memoryLimits.maxBufferCapacitySamples;
          if (neededSamples > maxSingle) {
            return {
              ok: false,
              action: 'invalid_update',
              policyAction: 'REJECTED',
              applied: false,
              smoothingActive: false,
              bufferResized: false,
              nominalValue: nextValue,
              effectiveValue: currentSmoothed ?? null,
              clamped,
              clampedReason,
              reason: `Requested delay buffer capacity (${neededSamples} samples) for "${nodeId}.${paramName}" exceeds maxBufferCapacitySamples (${maxSingle}).`,
            };
          }

          const targetCap = Math.min(
            maxSingle,
            Math.max(neededSamples, Math.ceil(bufRuntime.capacitySamples * 1.25)),
          );
          const deltaSamples = targetCap - bufRuntime.capacitySamples;
          const currentAggSamples = plan.buffers.reduce((acc, b) => acc + b.capacitySamples, 0);
          if (currentAggSamples + deltaSamples > plan.memoryLimits.maxAggregateBufferSamples) {
            return {
              ok: false,
              action: 'invalid_update',
              policyAction: 'REJECTED',
              applied: false,
              smoothingActive: false,
              bufferResized: false,
              nominalValue: nextValue,
              effectiveValue: currentSmoothed ?? null,
              clamped,
              clampedReason,
              reason: `Resizing "${nodeId}" buffer would exceed maxAggregateBufferSamples (${plan.memoryLimits.maxAggregateBufferSamples}).`,
            };
          }

          const deltaBytes = deltaSamples * 8; // stereo Float32
          const budgetLimit =
            typeof options.memoryBudgetBytes === 'number' &&
            Number.isFinite(options.memoryBudgetBytes) &&
            options.memoryBudgetBytes > 0
              ? options.memoryBudgetBytes
              : plan.memoryBudgetBytes;
          // Peak during resize temporarily holds old + new buffer simultaneously
          const peakResizeBytes = plan.totalTypedArrayBytes + targetCap * 8;
          if (budgetLimit !== null && (plan.totalTypedArrayBytes + deltaBytes > budgetLimit || peakResizeBytes > budgetLimit)) {
            return {
              ok: false,
              action: 'invalid_update',
              policyAction: 'REJECTED',
              applied: false,
              smoothingActive: false,
              bufferResized: false,
              nominalValue: nextValue,
              effectiveValue: currentSmoothed ?? null,
              clamped,
              clampedReason,
              reason: `Resizing "${nodeId}" buffer (peak ${peakResizeBytes} B) would exceed memory budget (${budgetLimit} B).`,
            };
          }

          // M2.3.0-C: In real-time AudioWorklet mode (`allowSynchronousResize === false`), NEVER allocate in hot path!
          if (options.allowSynchronousResize === false) {
            return {
              ok: false,
              action: 'buffer_resize_required',
              policyAction: 'BUFFER_RESIZE_REQUIRED',
              applied: false,
              smoothingActive: false,
              bufferResized: false,
              nominalValue: nextValue,
              effectiveValue: currentSmoothed ?? null,
              clamped,
              clampedReason,
              reason: `Parameter "${nodeId}.${paramName}=${effectiveNumeric}" requires circular buffer expansion (${bufRuntime.capacitySamples} -> ${targetCap} samples); synchronous resize disabled in real-time audio loop.`,
            };
          }

          const oldBytes = bufRuntime.bufferL.byteLength + bufRuntime.bufferR.byteLength;
          resizeCircularBufferPreserveHistory(bufRuntime, targetCap);
          const newBytes = bufRuntime.bufferL.byteLength + bufRuntime.bufferR.byteLength;
          plan.delayBufferBytes += newBytes - oldBytes;
          plan.totalTypedArrayBytes += newBytes - oldBytes;
          this.bufferResizeCount++;
          bufferResized = true;
        }
      }
    }

    this.paramUpdateCount++;
    node.paramTargets[pLocalIdx] = effectiveNumeric;

    let smoothingActive = false;
    if (plan.enableParamSmoothing && paramMeta.smoothingMs > 0) {
      const diff = Math.abs(effectiveNumeric - node.paramCurr[pLocalIdx]);
      if (diff > DSP_POLICY.smoothingConvergenceEps) {
        node.paramSmoothActive[pLocalIdx] = 1;
        if (node.hasActiveSmoothing === 0) {
          node.hasActiveSmoothing = 1;
          this.activeSmoothNodeCount++;
        }
        smoothingActive = true;
      } else {
        node.paramCurr[pLocalIdx] = effectiveNumeric;
        node.paramSmoothActive[pLocalIdx] = 0;
      }
    } else {
      node.paramCurr[pLocalIdx] = effectiveNumeric;
      node.paramSmoothActive[pLocalIdx] = 0;
    }

    // M3.3.29: Coherent dissipation-rate smoothing for stereoFdn per-line absorption hot-updates
    if (
      node.nodeType === 'stereoFdn' &&
      node.stereoFdn &&
      node.stereoFdn.absorptionModeIndex >= 1 &&
      (paramName === 'rt60Sec' ||
        paramName === 'hfDecayRatio' ||
        paramName === 'lfDecayRatio' ||
        paramName === 'lfCrossoverHz' ||
        paramName === 'hfCrossoverHz')
    ) {
      const sfdn = node.stereoFdn;
      if (paramName === 'rt60Sec') sfdn.targetGammaMid = rt60ToDissipationRate(effectiveNumeric);
      else if (paramName === 'hfDecayRatio') sfdn.targetHfRatio = effectiveNumeric;
      else if (paramName === 'lfDecayRatio') sfdn.targetLfRatio = effectiveNumeric;
      else if (paramName === 'lfCrossoverHz') sfdn.targetLfHz = effectiveNumeric;
      else if (paramName === 'hfCrossoverHz') sfdn.targetHfHz = effectiveNumeric;

      if (plan.enableParamSmoothing) {
        sfdn.absSmoothingActive = 1;
        sfdn.absUpdateCountdown = 1;
      } else {
        sfdn.smoothGammaMid = sfdn.targetGammaMid;
        sfdn.smoothHfRatio = sfdn.targetHfRatio;
        sfdn.smoothLfRatio = sfdn.targetLfRatio;
        sfdn.smoothLfHz = sfdn.targetLfHz;
        sfdn.smoothHfHz = sfdn.targetHfHz;
        sfdn.absSmoothingActive = 0;
        recomputeStereoFdnAbsorptionCoeffs(
          sfdn,
          plan.sampleRate,
          dissipationRateToRt60(sfdn.smoothGammaMid),
          sfdn.smoothHfRatio,
          sfdn.smoothLfRatio,
          sfdn.smoothLfHz,
          sfdn.smoothHfHz,
        );
      }
    } else if (
      node.nodeType === 'stereoFdn' &&
      node.stereoFdn &&
      node.stereoFdn.modEnabled === 1 &&
      (paramName === 'modDepthMs' || paramName === 'modRateHz' || paramName === 'modRateSpread')
    ) {
      const sfdn = node.stereoFdn;
      const dim = sfdn.dimension;
      if (paramName === 'modDepthMs') {
        sfdn.modBaseDepthMs = effectiveNumeric;
        const depthBaseSamp = effectiveNumeric * plan.srMs;
        let anyNonZero = false;
        for (let i = 0; i < dim; i++) {
          const ratio = sfdn.modLineDepthRatios[i];
          const maxLineExcursion = Math.max(
            0,
            Math.min(
              sfdn.lineDelays[i] - sfdn.modLineMinCausal[i],
              sfdn.modLineMaxDelay[i] - sfdn.lineDelays[i],
            ),
          );
          const targ = sfdn.modLineActive[i] === 1
            ? Math.min(maxLineExcursion, Math.max(0, depthBaseSamp * ratio))
            : 0;
          sfdn.modDepthTargetSamples[i] = targ;
          if (!plan.enableParamSmoothing) {
            sfdn.modDepthCurrSamples[i] = targ;
          }
          if (targ > 0 || sfdn.modDepthCurrSamples[i] > 0) anyNonZero = true;
        }
        sfdn.modIsStaticFastPath = anyNonZero ? 0 : 1;
      } else if (paramName === 'modRateHz' || paramName === 'modRateSpread') {
        if (paramName === 'modRateHz') sfdn.modBaseRateHz = effectiveNumeric;
        else sfdn.modRateSpread = effectiveNumeric;
        if (paramName === 'modRateSpread') {
          const rates = generateModulationRates(
            dim,
            sfdn.modBaseRateHz,
            sfdn.modRateSpread,
            sfdn.modModeName,
          );
          for (let i = 0; i < dim; i++) {
            sfdn.modLineRateMultipliers[i] = rates[i] / Math.max(0.02, sfdn.modBaseRateHz);
          }
        }
        // Update phase/step increments continuously WITHOUT resetting phase!
        const invSrLocal = plan.invSr;
        for (let i = 0; i < dim; i++) {
          const lineRate = sfdn.modBaseRateHz * sfdn.modLineRateMultipliers[i];
          sfdn.modPhaseInc[i] = lineRate * invSrLocal;
          sfdn.modStepInc[i] = lineRate * invSrLocal;
        }
      }
    } else if (!smoothingActive) {
      // Immediately refresh cached filter/pitchShift coeffs when unsmoothed or filterType changed
      recomputeNodeCachedCoeffs(node, node.stateIdx >= 0 ? plan.states[node.stateIdx] : null, plan.sampleRate);
    }

    return {
      ok: true,
      action: bufferResized ? 'buffer_resize_required' : impact.action,
      policyAction: bufferResized ? 'BUFFER_RESIZE_REQUIRED' : 'HOT_UPDATE',
      applied: true,
      smoothingActive,
      bufferResized,
      nominalValue: nextValue,
      effectiveValue: effectiveNumeric,
      clamped,
      clampedReason,
      reason: clampedReason ? `${impact.reason} (${clampedReason})` : impact.reason,
    };
  }

  /**
   * M2.3.0-A: Causality-safe, policy-enforced state transfer from a previous executor plan
   * to this newly prepared candidate plan. Never mutates `previous`.
   */
  transferCompatibleStateFrom(previous: CausalExecutor): StateTransferReport {
    const transferredNodeIds: string[] = [];
    const resizedBufferNodeIds: string[] = [];
    const resetNodeIds: string[] = [];
    const skippedIncompatible: Array<{ nodeId: string; reason: string }> = [];
    const decisions: NodeStateTransferDecision[] = [];

    const curPlan = this.plan;
    const prevPlan = previous instanceof CandlesCausalExecutor ? previous.plan : null;

    if (!curPlan || !prevPlan) {
      return {
        compatible: false,
        globalResetReason: !curPlan
          ? 'Target executor has no prepared plan.'
          : 'Previous executor has no prepared plan.',
        transferredNodeIds,
        resizedBufferNodeIds,
        resetNodeIds,
        skippedIncompatible,
        decisions,
      };
    }

    // 1. Global compatibility checks (sampleRate, semantics, layout version, precision policy)
    let globalResetReason: string | undefined;
    if (prevPlan.sampleRate !== curPlan.sampleRate) {
      globalResetReason = `Sample rate changed (${prevPlan.sampleRate} Hz -> ${curPlan.sampleRate} Hz); full state reset required.`;
    } else if (prevPlan.ir.temporalSemantics !== curPlan.ir.temporalSemantics) {
      globalResetReason = `Temporal semantics changed (${prevPlan.ir.temporalSemantics} -> ${curPlan.ir.temporalSemantics}); full state reset required.`;
    } else if (prevPlan.stateLayoutVersion !== curPlan.stateLayoutVersion) {
      globalResetReason = `State layout version changed (v${prevPlan.stateLayoutVersion} -> v${curPlan.stateLayoutVersion}); full state reset required.`;
    }

    if (globalResetReason) {
      for (let i = 0; i < curPlan.nodes.length; i++) {
        const curNode = curPlan.nodes[i];
        resetNodeIds.push(curNode.nodeId);
        decisions.push({
          nodeId: curNode.nodeId,
          nodeType: curNode.nodeType,
          decision: 'reset_required',
          transferredParams: [],
          resetParams: curNode.params.filter((p) => p.valueKind === 'scalar').map((p) => p.name),
          bufferAction: curNode.bufferIdx >= 0 ? 'reset' : 'none',
          stateAction: curNode.stateIdx >= 0 ? 'reset' : 'none',
          reasons: [globalResetReason],
        });
      }
      return {
        compatible: false,
        globalResetReason,
        transferredNodeIds,
        resizedBufferNodeIds,
        resetNodeIds,
        skippedIncompatible,
        decisions,
      };
    }

    const interpolationChanged = prevPlan.interpolationMode !== curPlan.interpolationMode;

    // 2. Per-node compatibility & causality-safe state transfer
    for (let i = 0; i < curPlan.nodes.length; i++) {
      const curNode = curPlan.nodes[i];
      const prevIdx = prevPlan.nodeIndexById.get(curNode.nodeId);
      if (prevIdx === undefined) {
        resetNodeIds.push(curNode.nodeId);
        decisions.push({
          nodeId: curNode.nodeId,
          nodeType: curNode.nodeType,
          decision: 'reset_required',
          transferredParams: [],
          resetParams: curNode.params.filter((p) => p.valueKind === 'scalar').map((p) => p.name),
          bufferAction: curNode.bufferIdx >= 0 ? 'reset' : 'none',
          stateAction: curNode.stateIdx >= 0 ? 'reset' : 'none',
          reasons: ['New node not present in previous plan; initialized cleanly.'],
        });
        continue;
      }

      const prevNode = prevPlan.nodes[prevIdx];
      if (prevNode.nodeType !== curNode.nodeType) {
        const reason = `Node type changed (${prevNode.nodeType} -> ${curNode.nodeType}).`;
        skippedIncompatible.push({ nodeId: curNode.nodeId, reason });
        resetNodeIds.push(curNode.nodeId);
        decisions.push({
          nodeId: curNode.nodeId,
          nodeType: curNode.nodeType,
          decision: 'incompatible',
          transferredParams: [],
          resetParams: curNode.params.filter((p) => p.valueKind === 'scalar').map((p) => p.name),
          bufferAction: curNode.bufferIdx >= 0 ? 'reset' : 'none',
          stateAction: curNode.stateIdx >= 0 ? 'reset' : 'none',
          reasons: [reason],
        });
        continue;
      }

      // Bypass state transition alters active signal path & causality -> reset cleanly
      if (prevNode.bypassed !== curNode.bypassed) {
        const reason = `Bypass state changed (${prevNode.bypassed} -> ${curNode.bypassed}); node state reset to avoid stale transients or causality drift.`;
        resetNodeIds.push(curNode.nodeId);
        decisions.push({
          nodeId: curNode.nodeId,
          nodeType: curNode.nodeType,
          decision: 'reset_required',
          transferredParams: [],
          resetParams: curNode.params.filter((p) => p.valueKind === 'scalar').map((p) => p.name),
          bufferAction: curNode.bufferIdx >= 0 ? 'reset' : 'none',
          stateAction: curNode.stateIdx >= 0 ? 'reset' : 'none',
          reasons: [reason],
        });
        continue;
      }

      const nodeReasons: string[] = [];
      let stateAction: 'none' | 'copied' | 'reset' = 'none';
      let bufferAction: 'none' | 'copied' | 'resized' | 'reset' = 'none';
      const transferredParams: string[] = [];
      const resetParams: string[] = [];

      // Check structural filterType change (biquad / damping) which invalidates filter delay registers
      let filterTypeChanged = false;
      if (curNode.pFilterType >= 0 && prevNode.pFilterType >= 0) {
        const curFt = Math.round(curNode.paramTargets[curNode.pFilterType]);
        const prevFt = Math.round(prevNode.paramTargets[prevNode.pFilterType]);
        if (curFt !== prevFt) {
          filterTypeChanged = true;
          nodeReasons.push(`Filter topology changed (${prevFt} -> ${curFt}); scalar filter memory reset.`);
        }
      }

      // Transfer scalar states if lengths match and filter topology didn't change
      if (curNode.stateIdx >= 0 && prevNode.stateIdx >= 0) {
        const curSt = curPlan.states[curNode.stateIdx];
        const prevSt = prevPlan.states[prevNode.stateIdx];
        if (
          !filterTypeChanged &&
          curSt.f64.length === prevSt.f64.length &&
          curSt.i32.length === prevSt.i32.length &&
          curSt.initialValuePolicy === prevSt.initialValuePolicy
        ) {
          curSt.f64.set(prevSt.f64);
          curSt.i32.set(prevSt.i32);
          if (curSt.vizBuffer && prevSt.vizBuffer && curSt.vizBuffer.length === prevSt.vizBuffer.length) {
            curSt.vizBuffer.set(prevSt.vizBuffer);
          }
          stateAction = 'copied';
        } else {
          stateAction = 'reset';
          if (!filterTypeChanged) {
            nodeReasons.push('Scalar state layout or initialization policy mismatch; scalar state reset.');
          }
        }
      } else if (curNode.stateIdx >= 0) {
        stateAction = 'reset';
      }

      // Transfer circular delay buffers (reset if interpolation mode changed; preserve history on resize)
      if (curNode.bufferIdx >= 0 && prevNode.bufferIdx >= 0) {
        if (interpolationChanged) {
          bufferAction = 'reset';
          nodeReasons.push(
            `Delay interpolation mode changed (${prevPlan.interpolationMode} -> ${curPlan.interpolationMode}); delay buffer reset.`,
          );
        } else {
          const curBuf = curPlan.buffers[curNode.bufferIdx];
          const prevBuf = prevPlan.buffers[prevNode.bufferIdx];
          if (curNode.nodeType === 'stereoFdn' && curNode.stereoFdn && prevNode.stereoFdn) {
            const sameDim = curNode.stereoFdn.dimension === prevNode.stereoFdn.dimension;
            let sameCaps = sameDim && curBuf.capacitySamples === prevBuf.capacitySamples;
            if (sameCaps) {
              for (let k = 0; k < curNode.stereoFdn.dimension; k++) {
                if (curNode.stereoFdn.lineCaps[k] !== prevNode.stereoFdn.lineCaps[k]) {
                  sameCaps = false;
                  break;
                }
              }
            }
            if (sameCaps) {
              curBuf.bufferL.set(prevBuf.bufferL);
              curNode.stereoFdn.linePtrs.set(prevNode.stereoFdn.linePtrs);
              // Recompute exact stored active-window energy once on transfer for O(1) Energy Flow
              for (let k = 0; k < curNode.stereoFdn.dimension; k++) {
                const off = curNode.stereoFdn.lineOffsets[k];
                const cap = curNode.stereoFdn.lineCaps[k];
                const del = curNode.stereoFdn.lineDelays[k];
                const ptr = curNode.stereoFdn.linePtrs[k];
                let e = 0;
                for (let d = 1; d <= del; d++) {
                  let idx = ptr - d;
                  if (idx < 0) idx += cap;
                  const v = curBuf.bufferL[off + idx];
                  e += v * v;
                }
                curNode.stereoFdn.lineStoredEnergy[k] = e;
              }
              curNode.stereoFdn.energyResyncCountdown = 4096;
              if (
                curNode.stereoFdn.absorptionModeIndex === prevNode.stereoFdn.absorptionModeIndex &&
                curNode.stereoFdn.sectionCount === prevNode.stereoFdn.sectionCount
              ) {
                curNode.stereoFdn.s1_z1.set(prevNode.stereoFdn.s1_z1);
                curNode.stereoFdn.s1_z2.set(prevNode.stereoFdn.s1_z2);
                curNode.stereoFdn.s2_z1.set(prevNode.stereoFdn.s2_z1);
                curNode.stereoFdn.s2_z2.set(prevNode.stereoFdn.s2_z2);
              } else {
                curNode.stereoFdn.s1_z1.fill(0);
                curNode.stereoFdn.s1_z2.fill(0);
                curNode.stereoFdn.s2_z1.fill(0);
                curNode.stereoFdn.s2_z2.fill(0);
              }
              bufferAction = 'copied';
            } else {
              curBuf.bufferL.fill(0);
              curNode.stereoFdn.linePtrs.fill(0);
              curNode.stereoFdn.lineStoredEnergy.fill(0);
              curNode.stereoFdn.rawDelayed.fill(0);
              curNode.stereoFdn.s1_z1.fill(0);
              curNode.stereoFdn.s1_z2.fill(0);
              curNode.stereoFdn.s2_z1.fill(0);
              curNode.stereoFdn.s2_z2.fill(0);
              bufferAction = 'reset';
              nodeReasons.push('Stereo FDN mono delay layout changed; delay buffers reset.');
            }
          } else if (curBuf.channels !== prevBuf.channels) {
            curBuf.bufferL.fill(0);
            curBuf.bufferR.fill(0);
            curBuf.ptr = 0;
            bufferAction = 'reset';
            nodeReasons.push('Delay buffer channel layout changed; delay buffer reset.');
          } else if (curBuf.capacitySamples === prevBuf.capacitySamples) {
            curBuf.bufferL.set(prevBuf.bufferL);
            if (curBuf.channels === 2) curBuf.bufferR.set(prevBuf.bufferR);
            curBuf.ptr = prevBuf.ptr;
            bufferAction = 'copied';
          } else {
            const oldLen = prevBuf.capacitySamples;
            const newLen = curBuf.capacitySamples;
            const copyCount = Math.min(oldLen, newLen);
            curBuf.bufferL.fill(0);
            if (curBuf.channels === 2) curBuf.bufferR.fill(0);
            for (let age = 1; age <= copyCount; age++) {
              let srcIdx = prevBuf.ptr - age;
              if (srcIdx < 0) srcIdx += oldLen;
              const dstIdx = newLen - age;
              curBuf.bufferL[dstIdx] = prevBuf.bufferL[srcIdx];
              if (curBuf.channels === 2) curBuf.bufferR[dstIdx] = prevBuf.bufferR[srcIdx];
            }
            curBuf.ptr = 0;
            bufferAction = 'resized';
            resizedBufferNodeIds.push(curNode.nodeId);
            nodeReasons.push(`Delay buffer resized (${oldLen} -> ${newLen} samples) preserving recent history.`);
          }
        }
      } else if (curNode.bufferIdx >= 0) {
        bufferAction = 'reset';
      }

      // Causality-safe parameter smoothing trajectory transfer (M2.3.0-A core fix!):
      // NEVER restore a previous smoothed `paramCurr` value if it violates ANY compiled
      // causality assumption of the new plan (e.g., allpass gain 0.7 -> 0, pitchShift mix 0.5 -> 1,
      // mixer gain 1 -> 0, multitap delay 0 -> >0) or if CV modulation wiring changed!
      let anySmooth = false;
      for (let p = 0; p < curNode.params.length; p++) {
        const pm = curNode.params[p];
        if (pm.valueKind !== 'scalar') continue;
        const prevP = prevNode.paramIndexByName[pm.name];
        if (prevP === undefined) {
          resetParams.push(pm.name);
          continue;
        }
        const prevMeta = prevNode.params[prevP];
        const prevVal = prevNode.paramCurr[prevP];
        const curTarget = curNode.paramTargets[p];

        // Check 1: Does restoring prevVal violate any causality assumption of curNode?
        const assumptionBreach = this.violatesCausalityAssumption(curNode.assumptions, pm.name, prevVal);
        if (assumptionBreach) {
          curNode.paramCurr[p] = curTarget;
          curNode.paramSmoothActive[p] = 0;
          resetParams.push(pm.name);
          nodeReasons.push(
            `Snapped "${pm.name}" directly to target (${curTarget}) instead of transferring previous value (${prevVal}) to preserve causality assumption (${assumptionBreach.kind}).`,
          );
          continue;
        }

        // Check 2: Did supportsStateSplit change while param is conditional?
        if (prevNode.supportsStateSplit !== curNode.supportsStateSplit) {
          const splitImpact = classifyParameterUpdateImpact(curNode.nodeType, pm.name, curTarget, prevVal, {
            conservativeCausality: curPlan.ir.conservativeCausality,
            nodeAssumptions: curNode.assumptions,
          });
          if (
            splitImpact.action === 'recompile_required_causality_change' ||
            splitImpact.action === 'recompile_required_structural'
          ) {
            curNode.paramCurr[p] = curTarget;
            curNode.paramSmoothActive[p] = 0;
            resetParams.push(pm.name);
            nodeReasons.push(
              `Snapped "${pm.name}" to target (${curTarget}) because state-split schedule mode changed (${prevNode.supportsStateSplit} -> ${curNode.supportsStateSplit}).`,
            );
            continue;
          }
        }

        // Check 3: Did CV modulation wiring change on this parameter (or node in-2 CV modulation port)?
        const prevHasIn2Cv = prevPlan.ir.routingDescriptors.some(
          (r) => r.targetNodeId === prevNode.nodeId && r.targetPortId === 'in-2',
        );
        const curHasIn2Cv = curPlan.ir.routingDescriptors.some(
          (r) => r.targetNodeId === curNode.nodeId && r.targetPortId === 'in-2',
        );
        const prevHasCv = prevMeta.cvSlot >= 0 || prevHasIn2Cv;
        const curHasCv = pm.cvSlot >= 0 || curHasIn2Cv;
        if (prevHasCv !== curHasCv) {
          curNode.paramCurr[p] = curTarget;
          curNode.paramSmoothActive[p] = 0;
          resetParams.push(pm.name);
          nodeReasons.push(`Snapped "${pm.name}" to target because CV connection changed.`);
          continue;
        }

        // Check 4: Bound-check prevVal against current parameter policy
        const boundedPrev = this.validateScalarParameterBounds(
          curNode.nodeType,
          pm.name,
          prevVal,
          curPlan.sampleRate,
        ).effectiveValue;

        if (curPlan.enableParamSmoothing && pm.smoothingMs > 0) {
          curNode.paramCurr[p] = boundedPrev;
          const diff = Math.abs(curTarget - boundedPrev);
          if (diff > DSP_POLICY.smoothingConvergenceEps) {
            curNode.paramSmoothActive[p] = 1;
            anySmooth = true;
          } else {
            curNode.paramCurr[p] = curTarget;
            curNode.paramSmoothActive[p] = 0;
          }
          transferredParams.push(pm.name);
        } else {
          curNode.paramCurr[p] = curTarget;
          curNode.paramSmoothActive[p] = 0;
          transferredParams.push(pm.name);
        }
      }

      if (anySmooth && curNode.hasActiveSmoothing === 0) {
        curNode.hasActiveSmoothing = 1;
        this.activeSmoothNodeCount++;
      }

      recomputeNodeCachedCoeffs(
        curNode,
        curNode.stateIdx >= 0 ? curPlan.states[curNode.stateIdx] : null,
        curPlan.sampleRate,
      );

      let decision: NodeStateTransferDecisionKind = 'full_transfer';
      if (stateAction === 'reset' && bufferAction === 'reset') {
        decision = 'reset_required';
      } else if (resetParams.length > 0 && (bufferAction === 'copied' || bufferAction === 'resized') && stateAction !== 'copied') {
        decision = 'history_only';
      } else if (resetParams.length > 0 || stateAction === 'reset' || bufferAction === 'reset' || bufferAction === 'resized') {
        decision = 'partial_transfer';
      }

      if (decision === 'reset_required') {
        resetNodeIds.push(curNode.nodeId);
      } else {
        transferredNodeIds.push(curNode.nodeId);
      }

      decisions.push({
        nodeId: curNode.nodeId,
        nodeType: curNode.nodeType,
        decision,
        transferredParams,
        resetParams,
        bufferAction,
        stateAction,
        reasons: nodeReasons,
      });
    }

    // Carry over external audio files (including playback cursor & playing state) for retained audioFile nodes
    if (previous instanceof CandlesCausalExecutor) {
      for (const [fid, asset] of previous.audioFiles.entries()) {
        if (curPlan.nodeIndexById.has(fid) && !this.audioFiles.has(fid)) {
          this.audioFiles.set(fid, { ...asset });
        }
      }
    }

    return {
      compatible: true,
      transferredNodeIds,
      resizedBufferNodeIds,
      resetNodeIds,
      skippedIncompatible,
      decisions,
    };
  }

  private recordFault(code: string, message: string, nodeId: string | null): void {
    this.faultCount++;
    if (this.faults.length < DSP_POLICY.maxFaultLogEntries) {
      this.faults.push({
        code,
        message,
        nodeId,
        sampleIndex: this.samplesProcessed,
      });
    }
  }

  private recordBufferLimitHit(
    nodeId: string,
    nodeType: DspNodeType,
    paramName: string,
    requestedSamples: number,
    capacitySamples: number,
  ): void {
    const key = `${nodeId}::${paramName}`;
    const existing = this.bufferLimitMap.get(key);
    if (existing) {
      existing.count++;
      if (requestedSamples > existing.requestedSamples) {
        existing.requestedSamples = requestedSamples;
      }
      return;
    }
    if (this.bufferLimitMap.size < DSP_POLICY.maxBufferLimitEvents) {
      this.bufferLimitMap.set(key, {
        nodeId,
        nodeType,
        paramName,
        requestedSamples,
        capacitySamples,
        count: 1,
      });
    }
  }

  private recoverNodeState(plan: PreparedExecutionPlan, node: NodeRuntimeDescriptor): void {
    this.recoveryCount++;
    node.telRecoveryCount++;
    if (node.bufferIdx >= 0) {
      const b = plan.buffers[node.bufferIdx];
      b.bufferL.fill(0);
      b.bufferR.fill(0);
    }
    if (node.stateIdx >= 0) {
      const st = plan.states[node.stateIdx];
      initNodeStateValues(st);
      recomputeNodeCachedCoeffs(node, st, plan.sampleRate);
    }
    if (node.stereoFdn) {
      node.stereoFdn.linePtrs.fill(0);
      node.stereoFdn.lineStoredEnergy.fill(0);
      node.stereoFdn.rawDelayed.fill(0);
      node.stereoFdn.energyResyncCountdown = 0;
      node.stereoFdn.resyncLineIdx = 0;
      node.stereoFdn.resyncSamplePos = 0;
      node.stereoFdn.resyncLineAccum = 0;
      node.stereoFdn.s1_z1.fill(0);
      node.stereoFdn.s1_z2.fill(0);
      node.stereoFdn.s2_z1.fill(0);
      node.stereoFdn.s2_z2.fill(0);
      resetStereoFdnModulationState(node.stereoFdn, plan.sampleRate);
    }
  }

  private stepSingleSample(inSampleL: number, inSampleR: number): void {
    const plan = this.plan!;
    this.samplesProcessed++;

    const sr = plan.sampleRate;
    const invSr = plan.invSr;
    const srMs = plan.srMs;
    const nyquistSafe = plan.nyquistSafe;
    const useLinear = plan.interpolationMode === 'linear';
    const diagMode = plan.diagnosticMode;
    const telemetryEnabled = plan.telemetryMode !== 'normal';
    const teleWinSize = plan.telemetryWindowSamples;

    const sig = plan.signalStorage;
    const nodes = plan.nodes;
    const states = plan.states;
    const buffers = plan.buffers;
    const instructions = plan.instructions;
    const instCount = instructions.length;

    let safeInL = inSampleL;
    let safeInR = inSampleR;
    if (!Number.isFinite(safeInL) || !Number.isFinite(safeInR)) {
      this.nonFiniteCount++;
      this.recordFault(
        'NON_FINITE_INPUT',
        `Non-finite input sample detected (L=${inSampleL}, R=${inSampleR}); sanitized to 0.`,
        null,
      );
      if (!Number.isFinite(safeInL)) safeInL = 0;
      if (!Number.isFinite(safeInR)) safeInR = 0;
    }

    if (diagMode) {
      this.slotWrittenFlags.fill(0);
      this.nodeSmoothFlags.fill(0);
      this.diagSamplesVerified++;
    }

    const traceSampleIdx = this.traceGlobalSampleIndex;
    const captureTrace =
      this.traceEnabled &&
      this.traceCursor < this.traceSchedule.length &&
      traceSampleIdx === this.traceSchedule[this.traceCursor];
    this.traceGlobalSampleIndex = traceSampleIdx + 1;

    let currentTrace: ExecutorTraceSampleSnapshot | null = null;
    let traceFdnByNodeIdx: Map<number, ExecutorTraceFdnSnapshot> | null = null;
    if (captureTrace) {
      this.traceCursor++;
      traceFdnByNodeIdx = new Map();
      currentTrace = {
        sampleIndex: traceSampleIdx,
        samplesProcessedSinceReset: this.samplesProcessed - 1,
        resetCount: this.resetCount,
        sampleIndexConvention: 'ZERO_BASED_GLOBAL_SAMPLE',
        beforeAfterSemantics:
          'BEFORE_CAPTURED_PRIOR_TO_INSTRUCTION_LOOP_AFTER_CAPTURED_POST_WRITE_STATE',
        inputL: safeInL,
        inputR: safeInR,
        outputL: 0,
        outputR: 0,
        activeSmoothNodeCountBefore: this.activeSmoothNodeCount,
        activeSmoothNodeCountAfter: 0,
        diffusers: [],
        fdns: [],
        diagnostics: {
          nonFiniteCount: this.nonFiniteCount,
          overflowCount: this.overflowCount,
          faultCount: this.faultCount,
          recoveryCount: this.recoveryCount,
        },
      };
    }

    // 1. Single-update smoothing step ONCE per active node per sample
    //    Guarantees split ops (READ_STATE / COMPUTE / WRITE_STATE) and FDN rows
    //    observe the EXACT SAME effective parameter value on sample n!
    if (this.activeSmoothNodeCount > 0) {
      let remainingActive = 0;
      for (let ni = 0; ni < nodes.length; ni++) {
        const node = nodes[ni];
        if (node.hasActiveSmoothing === 0) continue;
        if (diagMode) {
          this.nodeSmoothFlags[ni]++;
          if (this.nodeSmoothFlags[ni] > 1) {
            this.diagDoubleSmoothViolations++;
            if (this.diagViolations.length < 64) {
              this.diagViolations.push(`Double smoothing step on node "${node.nodeId}" at sample ${this.samplesProcessed}`);
            }
          }
        }
        const curr = node.paramCurr;
        const tgt = node.paramTargets;
        const coeffs = node.paramSmoothCoeffs;
        const active = node.paramSmoothActive;
        let stillActive = 0;
        for (let p = 0; p < active.length; p++) {
          if (active[p] === 0) continue;
          const diff = tgt[p] - curr[p];
          if (diff > 1e-7 || diff < -1e-7) {
            curr[p] += coeffs[p] * diff;
            stillActive = 1;
          } else {
            curr[p] = tgt[p];
            active[p] = 0;
          }
        }
        node.hasActiveSmoothing = stillActive;
        if (stillActive) remainingActive++;
        const nt = node.nodeType;
        if (nt === 'lpf' || nt === 'hpf' || nt === 'damping' || nt === 'biquad' || nt === 'pitchShift') {
          recomputeNodeCachedCoeffs(node, node.stateIdx >= 0 ? states[node.stateIdx] : null, sr);
        }
      }
      this.activeSmoothNodeCount = remainingActive;
    }

    let finalOutL = 0;
    let finalOutR = 0;
    let hasAudioOut = false;

    // 2. Execute scheduled instructions strictly in topological order
    for (let ip = 0; ip < instCount; ip++) {
      const inst: CompiledInstruction = instructions[ip];

      // Optional runtime schedule verification (diagnosticMode)
      if (diagMode) {
        const rSlots = inst.readSignalSlots;
        for (let r = 0; r < rSlots.length; r++) {
          const sIdx = rSlots[r];
          if (this.slotWrittenFlags[sIdx] === 0) {
            this.diagReadBeforeWriteViolations++;
            if (this.diagViolations.length < 64) {
              this.diagViolations.push(
                `Read-before-write on slot "${plan.signalSlotIds[sIdx]}" by "${inst.opId}" at sample ${this.samplesProcessed}`,
              );
            }
          }
        }
        if (inst.outSlot >= 0 && this.slotWrittenFlags[inst.outSlot] !== 0) {
          this.diagDoubleWriteViolations++;
          if (this.diagViolations.length < 64) {
            this.diagViolations.push(
              `Double-write on slot "${plan.signalSlotIds[inst.outSlot]}" by "${inst.opId}" at sample ${this.samplesProcessed}`,
            );
          }
        }
      }

      const opcode = inst.opcode;

      // ---- ROUTE_SIGNAL ----
      if (opcode === InstructionOpcode.ROUTE_SIGNAL) {
        const rp = inst.routePlan!;
        const outOff = rp.outSlot << 1;
        let accL = 0;
        let accR = 0;
        const count = rp.count;
        const srcSlots = rp.srcSlots;
        const scCodes = rp.srcChannelCodes;
        const dcCodes = rp.dstChannelCodes;

        for (let t = 0; t < count; t++) {
          const sOff = srcSlots[t] << 1;
          const srcL = sig[sOff];
          const srcR = sig[sOff + 1];
          const sc = scCodes[t];
          let vL: number;
          let vR: number;
          if (sc === 0) {
            vL = srcL;
            vR = srcR;
          } else if (sc === 1) {
            vL = srcL;
            vR = srcL;
          } else if (sc === 2) {
            vL = srcR;
            vR = srcR;
          } else {
            const m = (srcL + srcR) * 0.5;
            vL = m;
            vR = m;
          }
          const dc = dcCodes[t];
          if (dc === 0) {
            accL += vL;
            accR += vR;
          } else if (dc === 1) {
            accL += vL;
          } else {
            accR += vR;
          }
        }

        sig[outOff] = accL;
        sig[outOff + 1] = accR;
        if (diagMode) this.slotWrittenFlags[rp.outSlot] = 1;
        continue;
      }

      const node = nodes[inst.nodeIdx];
      const t = inst.nodeType;
      const pc = node.paramCurr;

      // ---- IO_INPUT ----
      if (opcode === InstructionOpcode.IO_INPUT) {
        let yL = 0;
        let yR = 0;
        if (t === 'audioFile') {
          const af = this.audioFiles.get(node.nodeId);
          if (af && af.playing && af.L && af.L.length > 0) {
            yL = af.L[af.ptr];
            yR = af.R ? af.R[af.ptr] : yL;
            af.ptr++;
            if (af.ptr >= af.L.length) af.ptr = 0;
          } else if (!af && this.missingAssetReported[node.nodeIdx] === 0) {
            this.missingAssetReported[node.nodeIdx] = 1;
            this.recordFault(
              'MISSING_AUDIO_ASSET',
              `audioFile node "${node.nodeId}" has no external PCM asset loaded; outputting silence.`,
              node.nodeId,
            );
          }
        } else {
          // audioIn (also allows optional file injection on audioIn node matching legacy kernel)
          const af = this.audioFiles.get(node.nodeId);
          if (af && af.playing && af.L && af.L.length > 0) {
            yL = af.L[af.ptr];
            yR = af.R ? af.R[af.ptr] : yL;
            af.ptr++;
            if (af.ptr >= af.L.length) af.ptr = 0;
          } else {
            yL = safeInL;
            yR = safeInR;
          }
        }
        const outOff = inst.outSlot << 1;
        sig[outOff] = yL;
        sig[outOff + 1] = yR;
        if (diagMode) this.slotWrittenFlags[inst.outSlot] = 1;
        continue;
      }

      // ---- IO_OUTPUT ----
      if (opcode === InstructionOpcode.IO_OUTPUT) {
        const inOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = inOff >= 0 ? sig[inOff] : 0;
        const xR = inOff >= 0 ? sig[inOff + 1] : 0;
        let gain = node.pGain >= 0 ? pc[node.pGain] : 1.0;
        if (node.cvGain >= 0) gain += sig[node.cvGain << 1];
        gain = clampVal(gain, DSP_POLICY.audioOutGain[0], DSP_POLICY.audioOutGain[1]);
        const limiter = node.pLimiter >= 0 ? pc[node.pLimiter] : 1;

        let yL = xL * gain;
        let yR = xR * gain;
        if (limiter === 1) {
          yL = Math.tanh(yL);
          yR = Math.tanh(yR);
        }

        if (
          !Number.isFinite(yL) ||
          !Number.isFinite(yR) ||
          Math.abs(yL) > OVERFLOW_LIMIT ||
          Math.abs(yR) > OVERFLOW_LIMIT
        ) {
          const isNonFinite = !Number.isFinite(yL) || !Number.isFinite(yR);
          if (isNonFinite) this.nonFiniteCount++;
          else this.overflowCount++;
          node.telNonFiniteCount++;
          this.recordFault(
            isNonFinite ? 'NON_FINITE_FINAL_OUTPUT' : 'NUMERICAL_OVERFLOW',
            'audioOut exceeded numerical safety bounds; clamped to 0.',
            node.nodeId,
          );
          yL = 0;
          yR = 0;
        }

        if (!hasAudioOut) {
          finalOutL = yL;
          finalOutR = yR;
          hasAudioOut = true;
        }
        if (telemetryEnabled) {
          const mag = Math.max(Math.abs(yL), Math.abs(yR));
          const eL = yL * yL;
          const eR = yR * yR;
          const eSq = 0.5 * (eL + eR);
          if (mag > node.telPeak) node.telPeak = mag;
          if (mag > 10.0) node.telExcessiveAmplitudeCount++;
          node.telSumSq += eSq;
          node.telSumSqL += eL;
          node.telSumSqR += eR;
          node.telSampleCount++;
          node.telWindowAccum += eSq;
          node.telWindowSamples++;
          if (node.telWindowSamples >= teleWinSize) {
            node.telPrevWindowEnergy = node.telLastWindowEnergy;
            node.telLastWindowEnergy = node.telWindowAccum;
            node.telWindowAccum = 0;
            node.telWindowSamples = 0;
          }
        }
        continue;
      }

      // ---- READ_STATE (Stateful delay primitives reading from z^-1 or older history) ----
      if (opcode === InstructionOpcode.READ_STATE) {
        const buf = buffers[node.bufferIdx];
        const bufL = buf.bufferL;
        const bufR = buf.bufferR;
        const len = buf.capacitySamples;
        const ptr = buf.ptr;
        const maxD = len - 1;

        if (diagMode && (ptr < 0 || ptr >= len)) {
          this.diagBufferBoundsViolations++;
        }

        let yL = 0;
        let yR = 0;

        if (t === 'delay' || t === 'modDelay' || t === 'comb' || t === 'allpass') {
          const modOff = inst.inModSlot >= 0 ? inst.inModSlot << 1 : -1;
          const modL = modOff >= 0 ? sig[modOff] : 0;
          const modR = modOff >= 0 ? sig[modOff + 1] : 0;
          const defMs = t === 'allpass' ? 5 : t === 'comb' ? 30 : t === 'modDelay' ? 20 : 50;
          let baseDelayMs = node.pDelayMs >= 0 ? pc[node.pDelayMs] : defMs;
          if (node.cvDelayMs >= 0) baseDelayMs += sig[node.cvDelayMs << 1];
          const baseSamp = baseDelayMs * srMs;
          let dL = baseSamp + modL * srMs;
          let dR = baseSamp + modR * srMs;
          if (!Number.isFinite(dL) || dL < 1) dL = 1;
          else if (dL > maxD) {
            this.recordBufferLimitHit(node.nodeId, t, 'delayMs', dL, len);
            dL = maxD;
          }
          if (!Number.isFinite(dR) || dR < 1) dR = 1;
          else if (dR > maxD) {
            this.recordBufferLimitHit(node.nodeId, t, 'delayMs', dR, len);
            dR = maxD;
          }

          if (useLinear) {
            yL = readDelayLinearRaw(bufL, len, ptr, dL);
            yR = readDelayLinearRaw(bufR, len, ptr, dR);
          } else {
            yL = readDelayCubicSafeRaw(bufL, len, ptr, dL, false);
            yR = readDelayCubicSafeRaw(bufR, len, ptr, dR, false);
          }
        } else if (t === 'multitap') {
          const t1 = (node.pT1 >= 0 ? pc[node.pT1] : 10) + (node.cvT1 >= 0 ? sig[node.cvT1 << 1] : 0);
          const g1 = (node.pG1 >= 0 ? pc[node.pG1] : 0.5) + (node.cvG1 >= 0 ? sig[node.cvG1 << 1] : 0);
          const t2 = (node.pT2 >= 0 ? pc[node.pT2] : 25) + (node.cvT2 >= 0 ? sig[node.cvT2 << 1] : 0);
          const g2 = (node.pG2 >= 0 ? pc[node.pG2] : 0.3) + (node.cvG2 >= 0 ? sig[node.cvG2 << 1] : 0);
          const t3 = (node.pT3 >= 0 ? pc[node.pT3] : 45) + (node.cvT3 >= 0 ? sig[node.cvT3 << 1] : 0);
          const g3 = (node.pG3 >= 0 ? pc[node.pG3] : 0.15) + (node.cvG3 >= 0 ? sig[node.cvG3 << 1] : 0);
          const t4 = (node.pT4 >= 0 ? pc[node.pT4] : 70) + (node.cvT4 >= 0 ? sig[node.cvT4 << 1] : 0);
          const g4 = (node.pG4 >= 0 ? pc[node.pG4] : 0.05) + (node.cvG4 >= 0 ? sig[node.cvG4 << 1] : 0);

          let accL = 0;
          let accR = 0;
          if (g1 !== 0) {
            const rawD = t1 * srMs;
            if (rawD > maxD) this.recordBufferLimitHit(node.nodeId, t, 't1', rawD, len);
            const d = clampVal(rawD, 1, maxD);
            accL += readDelayLinearRaw(bufL, len, ptr, d) * g1;
            accR += readDelayLinearRaw(bufR, len, ptr, d) * g1;
          }
          if (g2 !== 0) {
            const rawD = t2 * srMs;
            if (rawD > maxD) this.recordBufferLimitHit(node.nodeId, t, 't2', rawD, len);
            const d = clampVal(rawD, 1, maxD);
            accL += readDelayLinearRaw(bufL, len, ptr, d) * g2;
            accR += readDelayLinearRaw(bufR, len, ptr, d) * g2;
          }
          if (g3 !== 0) {
            const rawD = t3 * srMs;
            if (rawD > maxD) this.recordBufferLimitHit(node.nodeId, t, 't3', rawD, len);
            const d = clampVal(rawD, 1, maxD);
            accL += readDelayLinearRaw(bufL, len, ptr, d) * g3;
            accR += readDelayLinearRaw(bufR, len, ptr, d) * g3;
          }
          if (g4 !== 0) {
            const rawD = t4 * srMs;
            if (rawD > maxD) this.recordBufferLimitHit(node.nodeId, t, 't4', rawD, len);
            const d = clampVal(rawD, 1, maxD);
            accL += readDelayLinearRaw(bufL, len, ptr, d) * g4;
            accR += readDelayLinearRaw(bufR, len, ptr, d) * g4;
          }
          yL = accL;
          yR = accR;
        } else if (t === 'pitchShift') {
          const st = states[node.stateIdx];
          const f = st.f64;
          let winSamp = f[1];
          let phaseInc = f[2];
          if (node.cvSemitones >= 0 || node.cvWindowMs >= 0) {
            const semi = clampVal(
              (node.pSemitones >= 0 ? pc[node.pSemitones] : 12) +
                (node.cvSemitones >= 0 ? sig[node.cvSemitones << 1] : 0),
              DSP_POLICY.pitchSemitones[0],
              DSP_POLICY.pitchSemitones[1],
            );
            const winMs = clampVal(
              (node.pWindowMs >= 0 ? pc[node.pWindowMs] : 50) +
                (node.cvWindowMs >= 0 ? sig[node.cvWindowMs << 1] : 0),
              DSP_POLICY.pitchWindowMs[0],
              DSP_POLICY.pitchWindowMs[1],
            );
            const ratio = Math.pow(2, semi / 12.0);
            winSamp = Math.max(4, winMs * srMs);
            phaseInc = (1.0 - ratio) / winSamp;
          }
          // Phase advances ONCE per sample (in READ_STATE only)
          f[0] += phaseInc;
          f[0] -= Math.floor(f[0]);
          const phase1 = f[0];
          let phase2 = phase1 + 0.5;
          if (phase2 >= 1.0) phase2 -= 1.0;

          let d1 = 1.0 + phase1 * winSamp;
          let d2 = 1.0 + phase2 * winSamp;
          if (d1 > maxD) {
            this.recordBufferLimitHit(node.nodeId, t, 'windowMs', d1, len);
            d1 = maxD;
          }
          if (d2 > maxD) {
            this.recordBufferLimitHit(node.nodeId, t, 'windowMs', d2, len);
            d2 = maxD;
          }

          const s1L = readDelayLinearRaw(bufL, len, ptr, d1);
          const s2L = readDelayLinearRaw(bufL, len, ptr, d2);
          const s1R = readDelayLinearRaw(bufR, len, ptr, d1);
          const s2R = readDelayLinearRaw(bufR, len, ptr, d2);

          const fade1 = 1.0 - Math.abs(phase1 * 2.0 - 1.0);
          const fade2 = 1.0 - Math.abs(phase2 * 2.0 - 1.0);
          yL = s1L * fade1 + s2L * fade2;
          yR = s1R * fade1 + s2R * fade2;
        } else if (t === 'chorus') {
          // Pure-wet split chorus (mix === 1.0, strictly delayed >= 0.5ms)
          const st = states[node.stateIdx];
          const f = st.f64;
          let rate = (node.pRate >= 0 ? pc[node.pRate] : 1.5) + (node.cvRate >= 0 ? sig[node.cvRate << 1] : 0);
          rate = clampVal(rate, DSP_POLICY.chorusRate[0], DSP_POLICY.chorusRate[1]);
          let depthMs = (node.pDepth >= 0 ? pc[node.pDepth] : 3.0) + (node.cvDepth >= 0 ? sig[node.cvDepth << 1] : 0);
          depthMs = clampVal(depthMs, DSP_POLICY.chorusDepthMs[0], DSP_POLICY.chorusDepthMs[1]);

          f[0] += rate * invSr;
          f[0] -= Math.floor(f[0]);
          f[1] += rate * 1.1 * invSr;
          f[1] -= Math.floor(f[1]);
          f[2] += rate * 0.9 * invSr;
          f[2] -= Math.floor(f[2]);

          const lfo1 = Math.sin(f[0] * TWO_PI);
          const lfo2 = Math.sin(f[1] * TWO_PI);
          const lfo3 = Math.sin(f[2] * TWO_PI);

          const baseDelaySamples = 20.0 * srMs;
          const depthSamples = depthMs * srMs;
          const dL1 = baseDelaySamples + lfo1 * depthSamples;
          const dR1 = baseDelaySamples + lfo2 * depthSamples;
          const dL2 = baseDelaySamples + lfo3 * depthSamples;
          const dR2 = baseDelaySamples + lfo1 * depthSamples;
          if (dL1 > maxD || dR1 > maxD || dL2 > maxD || dR2 > maxD) {
            this.recordBufferLimitHit(node.nodeId, t, 'depth', Math.max(dL1, dR1, dL2, dR2), len);
          }

          if (useLinear) {
            yL =
              (readDelayLinearRaw(bufL, len, ptr, clampVal(dL1, 1, maxD)) +
                readDelayLinearRaw(bufL, len, ptr, clampVal(dL2, 1, maxD))) *
              0.5;
            yR =
              (readDelayLinearRaw(bufR, len, ptr, clampVal(dR1, 1, maxD)) +
                readDelayLinearRaw(bufR, len, ptr, clampVal(dR2, 1, maxD))) *
              0.5;
          } else {
            yL =
              (readDelayCubicSafeRaw(bufL, len, ptr, dL1, false) +
                readDelayCubicSafeRaw(bufL, len, ptr, dL2, false)) *
              0.5;
            yR =
              (readDelayCubicSafeRaw(bufR, len, ptr, dR1, false) +
                readDelayCubicSafeRaw(bufR, len, ptr, dR2, false)) *
              0.5;
          }
        } else if (t === 'stereoFdn' && node.stereoFdn) {
          const sfdn = node.stereoFdn;
          const dim = sfdn.dimension;
          const st = states[node.stateIdx];
          const f = st.f64;
          const freezeRequested =
            node.pFreeze >= 0 &&
            pc[node.pFreeze] >= 0.5 &&
            sfdn.freezeEligibility === 'FREEZE_SUPPORTED' &&
            (sfdn.modIsStaticFastPath === 1 || sfdn.modFreezePolicy === 'STATIC_SAFE_FREEZE');
          let wetMix = node.pWetMix >= 0 ? pc[node.pWetMix] : 1.0;
          if (node.cvWetMix >= 0) wetMix += sig[node.cvWetMix << 1];
          wetMix = clampVal(wetMix, DSP_POLICY.stereoFdnMix[0], DSP_POLICY.stereoFdnMix[1]);

          const offsets = sfdn.lineOffsets;
          const caps = sfdn.lineCaps;
          const delays = sfdn.lineDelays;
          const ptrs = sfdn.linePtrs;
          const matC = sfdn.matC;
          const rawDelayed = sfdn.rawDelayed;
          const lineReadSumSq = sfdn.lineReadSumSq;

          let wetL = 0;
          let wetR = 0;

          const modModeNames = ['static', 'sine_indep', 'sine_quadrature', 'smooth_random'] as const;
          const modInterpNames = ['integer', 'linear', 'cubic', 'allpass1'] as const;

          let traceFdn: ExecutorTraceFdnSnapshot | null = null;
          if (captureTrace && currentTrace && traceFdnByNodeIdx) {
            let totalEBefore = 0;
            let filterEBefore = 0;
            const traceLines: ExecutorTraceFdnLineSnapshot[] = [];
            for (let i = 0; i < dim; i++) {
              const eLine = sfdn.lineStoredEnergy[i];
              totalEBefore += eLine;
              const s1z1 = sfdn.s1_z1[i];
              const s1z2 = sfdn.s1_z2[i];
              const s2z1 = sfdn.s2_z1[i];
              const s2z2 = sfdn.s2_z2[i];
              filterEBefore += s1z1 * s1z1 + s1z2 * s1z2 + s2z1 * s2z1 + s2z2 * s2z2;
              traceLines.push({
                lineIndex: i,
                nominalDelaySamples: delays[i],
                capacitySamples: caps[i],
                instantDelaySamples: delays[i],
                intDelayD0: delays[i],
                fracMu: 0,
                modActive: sfdn.modLineActive[i] === 1,
                modMode: modModeNames[sfdn.modModeIndex] ?? 'static',
                modInterpolation: modInterpNames[sfdn.modInterpIndex] ?? 'cubic',
                modDepthTargetSamples: sfdn.modDepthTargetSamples[i],
                modDepthCurrSamplesBefore: sfdn.modDepthCurrSamples[i],
                modDepthCurrSamplesAfter: sfdn.modDepthCurrSamples[i],
                modPhaseBefore: sfdn.modPhase[i],
                modPhaseAfter: sfdn.modPhase[i],
                modPhaseInc: sfdn.modPhaseInc[i],
                modOscOutput: 0,
                modPrngStateBefore: sfdn.modPrngState[i],
                modPrngStateAfter: sfdn.modPrngState[i],
                writePtrBefore: ptrs[i],
                writePtrAfter: ptrs[i],
                readSample: 0,
                absorbedSample: 0,
                s1Z1Before: s1z1,
                s1Z2Before: s1z2,
                s2Z1Before: s2z1,
                s2Z2Before: s2z2,
                s1Z1After: s1z1,
                s1Z2After: s1z2,
                s2Z1After: s2z1,
                s2Z2After: s2z2,
                matrixOutSample: 0,
                injectionSample: 0,
                writtenSampleFloat64: 0,
                writtenSampleFloat32: 0,
                storedEnergyBefore: eLine,
                storedEnergyAfter: eLine,
              });
            }
            traceFdn = {
              nodeId: node.nodeId,
              dimension: dim,
              extractionTapPosition: sfdn.extractionTapPosition,
              freezeRequested,
              modFreezeRampingToStatic: false,
              effectiveFreeze: false,
              modIsStaticFastPathBefore: sfdn.modIsStaticFastPath === 1,
              modIsStaticFastPathAfter: sfdn.modIsStaticFastPath === 1,
              absSmoothingActiveBefore: sfdn.absSmoothingActive === 1,
              absSmoothingActiveAfter: sfdn.absSmoothingActive === 1,
              smoothRt60SecAfter: dissipationRateToRt60(sfdn.smoothGammaMid),
              smoothHfRatioAfter: sfdn.smoothHfRatio,
              smoothLfRatioAfter: sfdn.smoothLfRatio,
              wetMix,
              dryMix: node.pDryMix >= 0 ? pc[node.pDryMix] : 0,
              preMixWetL: 0,
              preMixWetR: 0,
              inputL: 0,
              inputR: 0,
              outputL: 0,
              outputR: 0,
              totalStoredEnergyBefore: totalEBefore,
              totalStoredEnergyAfter: totalEBefore,
              filterStateEnergyBefore: filterEBefore,
              filterStateEnergyAfter: filterEBefore,
              lines: traceLines,
            };
            traceFdnByNodeIdx.set(node.nodeIdx, traceFdn);
            currentTrace.fdns.push(traceFdn);
          }

          if (sfdn.modIsStaticFastPath === 1) {
            // M3.2 / M3.3 100% BIT-EXACT STATIC INTEGER FAST PATH (ZERO modulation overhead!)
            sfdn.modFreezeRampingToStatic = 0;
            const freeze = freezeRequested;
            if (traceFdn) {
              traceFdn.effectiveFreeze = freeze;
              traceFdn.modFreezeRampingToStatic = false;
            }
            if (sfdn.absorptionModeIndex === 0) {
              let fbGain = node.pFeedbackGain >= 0 ? pc[node.pFeedbackGain] : 0.84;
              if (node.cvFeedbackGain >= 0) fbGain += sig[node.cvFeedbackGain << 1];
              fbGain = clampVal(fbGain, DSP_POLICY.stereoFdnFeedbackGain[0], DSP_POLICY.stereoFdnFeedbackGain[1]);
              let damp = node.pDamping >= 0 ? pc[node.pDamping] : 0.18;
              if (node.cvDamping >= 0) damp += sig[node.cvDamping << 1];
              damp = clampVal(damp, DSP_POLICY.stereoFdnDamping[0], DSP_POLICY.stereoFdnDamping[1]);

              const effGain = freeze ? 1.0 : fbGain;
              const effDamp = freeze ? 0.0 : damp;
              const oneMinusDamp = 1.0 - effDamp;

              for (let i = 0; i < dim; i++) {
                const cap = caps[i];
                let rIdx = ptrs[i] - delays[i];
                if (rIdx < 0) rIdx += cap;
                const u = bufL[offsets[i] + rIdx];
                rawDelayed[i] = u;
                lineReadSumSq[i] += u * u;
                const lp = oneMinusDamp * u + effDamp * f[i];
                const r = effGain * lp;
                f[8 + i] = lp;
                f[16 + i] = r;
                wetL += matC[i] * r;
                wetR += matC[dim + i] * r;
                if (traceFdn) {
                  traceFdn.lines[i].readSample = u;
                  traceFdn.lines[i].instantDelaySamples = delays[i];
                  traceFdn.lines[i].intDelayD0 = delays[i];
                  traceFdn.lines[i].fracMu = 0;
                }
              }
            } else {
              if (sfdn.absSmoothingActive === 1) {
                const alpha = sfdn.absSmoothCoeff;
                sfdn.smoothGammaMid += alpha * (sfdn.targetGammaMid - sfdn.smoothGammaMid);
                sfdn.smoothHfRatio += alpha * (sfdn.targetHfRatio - sfdn.smoothHfRatio);
                sfdn.smoothLfRatio += alpha * (sfdn.targetLfRatio - sfdn.smoothLfRatio);
                sfdn.smoothLfHz += alpha * (sfdn.targetLfHz - sfdn.smoothLfHz);
                sfdn.smoothHfHz += alpha * (sfdn.targetHfHz - sfdn.smoothHfHz);

                const converged =
                  Math.abs(sfdn.targetGammaMid - sfdn.smoothGammaMid) < 1e-6 &&
                  Math.abs(sfdn.targetHfRatio - sfdn.smoothHfRatio) < 1e-6 &&
                  Math.abs(sfdn.targetLfRatio - sfdn.smoothLfRatio) < 1e-6 &&
                  Math.abs(sfdn.targetLfHz - sfdn.smoothLfHz) < 1e-3 &&
                  Math.abs(sfdn.targetHfHz - sfdn.smoothHfHz) < 1e-3;

                sfdn.absUpdateCountdown--;
                if (converged || sfdn.absUpdateCountdown <= 0) {
                  if (converged) {
                    sfdn.smoothGammaMid = sfdn.targetGammaMid;
                    sfdn.smoothHfRatio = sfdn.targetHfRatio;
                    sfdn.smoothLfRatio = sfdn.targetLfRatio;
                    sfdn.smoothLfHz = sfdn.targetLfHz;
                    sfdn.smoothHfHz = sfdn.targetHfHz;
                    sfdn.absSmoothingActive = 0;
                  }
                  sfdn.absUpdateCountdown = sfdn.absUpdateStride;
                  recomputeStereoFdnAbsorptionCoeffs(
                    sfdn,
                    sr,
                    dissipationRateToRt60(sfdn.smoothGammaMid),
                    sfdn.smoothHfRatio,
                    sfdn.smoothLfRatio,
                    sfdn.smoothLfHz,
                    sfdn.smoothHfHz,
                  );
                }
              }

              for (let i = 0; i < dim; i++) {
                const cap = caps[i];
                let rIdx = ptrs[i] - delays[i];
                if (rIdx < 0) rIdx += cap;
                const u = bufL[offsets[i] + rIdx];
                rawDelayed[i] = u;
                lineReadSumSq[i] += u * u;
                wetL += matC[i] * u;
                wetR += matC[dim + i] * u;
                if (traceFdn) {
                  traceFdn.lines[i].readSample = u;
                  traceFdn.lines[i].instantDelaySamples = delays[i];
                  traceFdn.lines[i].intDelayD0 = delays[i];
                  traceFdn.lines[i].fracMu = 0;
                }
              }
            }
          } else {
            // M3.4 MODULATED CAUSAL FRACTIONAL DELAY PATH
            // Single modulator advance + single fractional read per line per sample (ZERO heap allocations!)
            const modDepthCurr = sfdn.modDepthCurrSamples;
            const modDepthTarg = sfdn.modDepthTargetSamples;
            const depthAlpha = sfdn.modDepthSmoothCoeff;
            const modActive = sfdn.modLineActive;
            const modModeIdx = sfdn.modModeIndex;
            const modInterpIdx = sfdn.modInterpIndex;
            const modCurveIdx = sfdn.modSmoothCurveIndex;
            const modInst = sfdn.modInstDelaySamples;
            const modMinD = sfdn.modLineMinCausal;
            const modMaxD = sfdn.modLineMaxDelay;

            let maxCurrDepth = 0;
            let maxTargetDepth = 0;
            for (let i = 0; i < dim; i++) {
              const targetD = freezeRequested ? 0 : modDepthTarg[i];
              if (targetD > maxTargetDepth) maxTargetDepth = targetD;
              let currD = modDepthCurr[i];
              if (currD !== targetD) {
                currD += depthAlpha * (targetD - currD);
                if (Math.abs(targetD - currD) < 1e-5) currD = targetD;
                modDepthCurr[i] = currD;
              }
              if (currD > maxCurrDepth) maxCurrDepth = currD;
            }

            // STATIC_SAFE_FREEZE (M3.4.33): engage lossless Freeze ONLY once modulation has smoothly ramped to 0!
            const effectiveFreeze = freezeRequested && maxCurrDepth < 1e-4;
            sfdn.modFreezeRampingToStatic = freezeRequested && !effectiveFreeze ? 1 : 0;
            if (effectiveFreeze) {
              for (let i = 0; i < dim; i++) modDepthCurr[i] = 0;
              maxCurrDepth = 0;
            } else if (!freezeRequested && maxTargetDepth === 0 && maxCurrDepth === 0) {
              // Smooth transition back to 0 complete -> restore static fast path!
              sfdn.modIsStaticFastPath = 1;
            }

            if (traceFdn) {
              traceFdn.effectiveFreeze = effectiveFreeze;
              traceFdn.modFreezeRampingToStatic = sfdn.modFreezeRampingToStatic === 1;
            }

            if (sfdn.absorptionModeIndex >= 1 && sfdn.absSmoothingActive === 1) {
              const alpha = sfdn.absSmoothCoeff;
              sfdn.smoothGammaMid += alpha * (sfdn.targetGammaMid - sfdn.smoothGammaMid);
              sfdn.smoothHfRatio += alpha * (sfdn.targetHfRatio - sfdn.smoothHfRatio);
              sfdn.smoothLfRatio += alpha * (sfdn.targetLfRatio - sfdn.smoothLfRatio);
              sfdn.smoothLfHz += alpha * (sfdn.targetLfHz - sfdn.smoothLfHz);
              sfdn.smoothHfHz += alpha * (sfdn.targetHfHz - sfdn.smoothHfHz);
              const converged =
                Math.abs(sfdn.targetGammaMid - sfdn.smoothGammaMid) < 1e-6 &&
                Math.abs(sfdn.targetHfRatio - sfdn.smoothHfRatio) < 1e-6 &&
                Math.abs(sfdn.targetLfRatio - sfdn.smoothLfRatio) < 1e-6 &&
                Math.abs(sfdn.targetLfHz - sfdn.smoothLfHz) < 1e-3 &&
                Math.abs(sfdn.targetHfHz - sfdn.smoothHfHz) < 1e-3;
              sfdn.absUpdateCountdown--;
              if (converged || sfdn.absUpdateCountdown <= 0) {
                if (converged) {
                  sfdn.smoothGammaMid = sfdn.targetGammaMid;
                  sfdn.smoothHfRatio = sfdn.targetHfRatio;
                  sfdn.smoothLfRatio = sfdn.targetLfRatio;
                  sfdn.smoothLfHz = sfdn.targetLfHz;
                  sfdn.smoothHfHz = sfdn.targetHfHz;
                  sfdn.absSmoothingActive = 0;
                }
                sfdn.absUpdateCountdown = sfdn.absUpdateStride;
                recomputeStereoFdnAbsorptionCoeffs(
                  sfdn,
                  sr,
                  dissipationRateToRt60(sfdn.smoothGammaMid),
                  sfdn.smoothHfRatio,
                  sfdn.smoothLfRatio,
                  sfdn.smoothLfHz,
                  sfdn.smoothHfHz,
                );
              }
            }

            // Read each line ONCE (advancing modulator & stateful interpolator at most once per sample!)
            let effGainLegacy = 0.84;
            let effDampLegacy = 0.18;
            let oneMinusDampLegacy = 0.82;
            if (sfdn.absorptionModeIndex === 0) {
              let fbGain = node.pFeedbackGain >= 0 ? pc[node.pFeedbackGain] : 0.84;
              if (node.cvFeedbackGain >= 0) fbGain += sig[node.cvFeedbackGain << 1];
              fbGain = clampVal(fbGain, DSP_POLICY.stereoFdnFeedbackGain[0], DSP_POLICY.stereoFdnFeedbackGain[1]);
              let damp = node.pDamping >= 0 ? pc[node.pDamping] : 0.18;
              if (node.cvDamping >= 0) damp += sig[node.cvDamping << 1];
              damp = clampVal(damp, DSP_POLICY.stereoFdnDamping[0], DSP_POLICY.stereoFdnDamping[1]);
              effGainLegacy = effectiveFreeze ? 1.0 : fbGain;
              effDampLegacy = effectiveFreeze ? 0.0 : damp;
              oneMinusDampLegacy = 1.0 - effDampLegacy;
            }

            for (let i = 0; i < dim; i++) {
              const off = offsets[i];
              const cap = caps[i];
              const m0 = delays[i];
              const p = ptrs[i];
              const currD = modDepthCurr[i];
              let u: number;
              let qVal = 0;
              if (modActive[i] === 1 && currD > 0) {
                const q =
                  modModeIdx === 3
                    ? stepSmoothRandomLine(
                        sfdn.modPrngState,
                        sfdn.modStartVal,
                        sfdn.modTargetVal,
                        sfdn.modStepPos,
                        sfdn.modStepInc,
                        i,
                        modCurveIdx,
                      )
                    : stepLutSineOscillator(sfdn.modPhase, sfdn.modPhaseInc, i);
                qVal = q;
                let dInst = m0 + q * currD;
                if (dInst < modMinD[i]) dInst = modMinD[i];
                else if (dInst > modMaxD[i]) dInst = modMaxD[i];
                modInst[i] = dInst;

                if (modInterpIdx === 2) {
                  u = readDelayCubicCatmullRomRawOffset(bufL, off, cap, p, dInst);
                } else if (modInterpIdx === 1) {
                  u = readDelayLinearRawOffset(bufL, off, cap, p, dInst);
                } else if (modInterpIdx === 3) {
                  u = readDelayAllpassFirstOrderRawOffset(
                    bufL,
                    off,
                    cap,
                    p,
                    dInst,
                    sfdn.modAllpassXPrev,
                    sfdn.modAllpassYPrev,
                    i,
                  );
                } else {
                  u = readDelayIntegerRawOffset(bufL, off, cap, p, dInst);
                }
              } else {
                // Static line (either masked off, depth=0, or STATIC_SAFE_FREEZE reached)
                let rIdx = p - m0;
                if (rIdx < 0) rIdx += cap;
                u = bufL[off + rIdx];
                modInst[i] = m0;
              }

              rawDelayed[i] = u;
              lineReadSumSq[i] += u * u;
              if (traceFdn) {
                const tl = traceFdn.lines[i];
                const dNow = modInst[i];
                const d0 = Math.floor(dNow);
                tl.modDepthCurrSamplesAfter = currD;
                tl.modPhaseAfter = sfdn.modPhase[i];
                tl.modPrngStateAfter = sfdn.modPrngState[i];
                tl.modOscOutput = qVal;
                tl.instantDelaySamples = dNow;
                tl.intDelayD0 = d0;
                tl.fracMu = dNow - d0;
                tl.readSample = u;
              }
              if (sfdn.absorptionModeIndex === 0) {
                const lp = oneMinusDampLegacy * u + effDampLegacy * f[i];
                const r = effGainLegacy * lp;
                f[8 + i] = lp;
                f[16 + i] = r;
                wetL += matC[i] * r;
                wetR += matC[dim + i] * r;
              } else {
                wetL += matC[i] * u;
                wetR += matC[dim + i] * u;
              }
            }
          }
          yL = wetMix * wetL;
          yR = wetMix * wetR;
          if (traceFdn) {
            traceFdn.preMixWetL = wetL;
            traceFdn.preMixWetR = wetR;
            traceFdn.outputL = yL;
            traceFdn.outputR = yR;
            traceFdn.modIsStaticFastPathAfter = sfdn.modIsStaticFastPath === 1;
            traceFdn.absSmoothingActiveAfter = sfdn.absSmoothingActive === 1;
            traceFdn.smoothRt60SecAfter = dissipationRateToRt60(sfdn.smoothGammaMid);
            traceFdn.smoothHfRatioAfter = sfdn.smoothHfRatio;
            traceFdn.smoothLfRatioAfter = sfdn.smoothLfRatio;
          }
        }

        // Guard READ_STATE output
        if (
          !Number.isFinite(yL) ||
          !Number.isFinite(yR) ||
          Math.abs(yL) > OVERFLOW_LIMIT ||
          Math.abs(yR) > OVERFLOW_LIMIT
        ) {
          const isNonFinite = !Number.isFinite(yL) || !Number.isFinite(yR);
          if (isNonFinite) this.nonFiniteCount++;
          else this.overflowCount++;
          node.telNonFiniteCount++;
          this.recordFault(
            isNonFinite ? 'NON_FINITE_OUTPUT' : 'NUMERICAL_OVERFLOW',
            `Node "${node.nodeId}" (${t}) exceeded numerical safety bounds in READ_STATE; state recovered to 0.`,
            node.nodeId,
          );
          this.recoverNodeState(plan, node);
          yL = 0;
          yR = 0;
        }

        const outOff = inst.outSlot << 1;
        sig[outOff] = yL;
        sig[outOff + 1] = yR;
        if (diagMode) this.slotWrittenFlags[inst.outSlot] = 1;

        if (telemetryEnabled && inst.isTelemetryOutput) {
          const mag = Math.max(Math.abs(yL), Math.abs(yR));
          const eL = yL * yL;
          const eR = yR * yR;
          const eSq = 0.5 * (eL + eR);
          if (mag > node.telPeak) node.telPeak = mag;
          if (mag > 10.0) node.telExcessiveAmplitudeCount++;
          node.telSumSq += eSq;
          node.telSumSqL += eL;
          node.telSumSqR += eR;
          node.telWindowAccum += eSq;
          if (inst.isTelemetryAnchor) {
            node.telSampleCount++;
            node.telWindowSamples++;
            if (node.telWindowSamples >= teleWinSize) {
              node.telPrevWindowEnergy = node.telLastWindowEnergy;
              node.telLastWindowEnergy = node.telWindowAccum;
              node.telWindowAccum = 0;
              node.telWindowSamples = 0;
            }
          }
        }
        continue;
      }

      // ---- WRITE_STATE (Updates delay buffer / state for sample n+1) ----
      if (opcode === InstructionOpcode.WRITE_STATE) {
        const buf = buffers[node.bufferIdx];
        const bufL = buf.bufferL;
        const bufR = buf.bufferR;
        const len = buf.capacitySamples;
        const ptr = buf.ptr;

        const inOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = inOff >= 0 ? sig[inOff] : 0;
        const xR = inOff >= 0 ? sig[inOff + 1] : 0;
        const dOff = inst.delayedSlot >= 0 ? inst.delayedSlot << 1 : -1;
        const dL = dOff >= 0 ? sig[dOff] : 0;
        const dR = dOff >= 0 ? sig[dOff + 1] : 0;

        let wL = xL;
        let wR = xR;

        if (t === 'delay' || t === 'modDelay') {
          let fb = node.pFeedback >= 0 ? pc[node.pFeedback] : 0;
          if (node.cvFeedback >= 0) fb += sig[node.cvFeedback << 1];
          fb = clampVal(fb, DSP_POLICY.delayFeedback[0], DSP_POLICY.delayFeedback[1]);
          wL = xL + dL * fb;
          wR = xR + dR * fb;
        } else if (t === 'comb') {
          const st = states[node.stateIdx];
          const f = st.f64;
          let damp = node.pDamping >= 0 ? pc[node.pDamping] : 0.2;
          if (node.cvDamping >= 0) damp += sig[node.cvDamping << 1];
          damp = clampVal(damp, DSP_POLICY.combDamping[0], DSP_POLICY.combDamping[1]);
          let fb = node.pFeedback >= 0 ? pc[node.pFeedback] : 0.8;
          if (node.cvFeedback >= 0) fb += sig[node.cvFeedback << 1];
          fb = clampVal(fb, DSP_POLICY.combFeedback[0], DSP_POLICY.combFeedback[1]);

          const oneMinusDamp = 1.0 - damp;
          f[0] = dL * oneMinusDamp + f[0] * damp;
          f[1] = dR * oneMinusDamp + f[1] * damp;
          wL = xL + f[0] * fb;
          wR = xR + f[1] * fb;
        } else if (t === 'allpass') {
          let g = node.pGain >= 0 ? pc[node.pGain] : 0.7;
          if (node.cvGain >= 0) g += sig[node.cvGain << 1];
          g = clampVal(g, DSP_POLICY.allpassGain[0], DSP_POLICY.allpassGain[1]);
          wL = xL + g * dL;
          wR = xR + g * dR;
        } else if (t === 'stereoFdn' && node.stereoFdn) {
          const sfdn = node.stereoFdn;
          const dim = sfdn.dimension;
          const st = states[node.stateIdx];
          const f = st.f64;
          const freeze =
            node.pFreeze >= 0 &&
            pc[node.pFreeze] >= 0.5 &&
            sfdn.freezeEligibility === 'FREEZE_SUPPORTED' &&
            (sfdn.modIsStaticFastPath === 1 || sfdn.modFreezePolicy === 'STATIC_SAFE_FREEZE') &&
            sfdn.modFreezeRampingToStatic === 0;

          const rawDelayed = sfdn.rawDelayed;
          if (sfdn.absorptionModeIndex === 0) {
            // M3.2 LEGACY_SCALAR_DAMPING: commit one-pole damping state from READ_STATE
            for (let i = 0; i < dim; i++) {
              f[i] = f[8 + i];
            }
          } else if (freeze) {
            // Lossless Freeze bypasses per-line absorption H_i(z) (strictly guarded by freezeEligibility & STATIC_SAFE_FREEZE)
            for (let i = 0; i < dim; i++) {
              f[16 + i] = rawDelayed[i];
            }
          } else if (sfdn.sectionCount === 0) {
            // BROADBAND_RT60: exact per-line scalar gain g_i = 10^(-3*D_i/T60)
            const absG = sfdn.absG;
            for (let i = 0; i < dim; i++) {
              f[16 + i] = rawDelayed[i] * absG[i];
            }
          } else if (sfdn.sectionCount === 1) {
            // DUAL_BAND_RT60: per-line DF2T SOS section (ZERO transcendentals!)
            const b0 = sfdn.s1_b0;
            const b1 = sfdn.s1_b1;
            const b2 = sfdn.s1_b2;
            const a1 = sfdn.s1_a1;
            const a2 = sfdn.s1_a2;
            const z1 = sfdn.s1_z1;
            const z2 = sfdn.s1_z2;
            for (let i = 0; i < dim; i++) {
              const x = rawDelayed[i];
              const y1 = b0[i] * x + z1[i];
              z1[i] = b1[i] * x - a1[i] * y1 + z2[i];
              z2[i] = b2[i] * x - a2[i] * y1;
              f[16 + i] = y1;
            }
          } else {
            // THREE_BAND_RT60: per-line 2-section cascaded DF2T SOS (ZERO transcendentals!)
            const b0_1 = sfdn.s1_b0;
            const b1_1 = sfdn.s1_b1;
            const b2_1 = sfdn.s1_b2;
            const a1_1 = sfdn.s1_a1;
            const a2_1 = sfdn.s1_a2;
            const z1_1 = sfdn.s1_z1;
            const z2_1 = sfdn.s1_z2;
            const b0_2 = sfdn.s2_b0;
            const b1_2 = sfdn.s2_b1;
            const b2_2 = sfdn.s2_b2;
            const a1_2 = sfdn.s2_a1;
            const a2_2 = sfdn.s2_a2;
            const z1_2 = sfdn.s2_z1;
            const z2_2 = sfdn.s2_z2;
            for (let i = 0; i < dim; i++) {
              const x = rawDelayed[i];
              const y1 = b0_1[i] * x + z1_1[i];
              z1_1[i] = b1_1[i] * x - a1_1[i] * y1 + z2_1[i];
              z2_1[i] = b2_1[i] * x - a2_1[i] * y1;
              const y2 = b0_2[i] * y1 + z1_2[i];
              z1_2[i] = b1_2[i] * y1 - a1_2[i] * y2 + z2_2[i];
              z2_2[i] = b2_2[i] * y1 - a2_2[i] * y2;
              f[16 + i] = y2;
            }
          }

          // Zero-alloc matrix multiply A * r/f -> aOutView
          sfdn.applicator.apply(sfdn.rView, sfdn.aOutView);

          const matB = sfdn.matB;
          const offsets = sfdn.lineOffsets;
          const caps = sfdn.lineCaps;
          const delays = sfdn.lineDelays;
          const ptrs = sfdn.linePtrs;
          const linePeak = sfdn.linePeak;
          const lineSumSq = sfdn.lineSumSq;
          const lineFaults = sfdn.lineFaults;
          const lineStoredEnergy = sfdn.lineStoredEnergy;
          const isStaticFast = sfdn.modIsStaticFastPath === 1;
          const activeResyncLine = sfdn.resyncLineIdx;

          const traceFdnW = captureTrace && traceFdnByNodeIdx ? traceFdnByNodeIdx.get(node.nodeIdx) ?? null : null;
          if (traceFdnW) {
            traceFdnW.inputL = xL;
            traceFdnW.inputR = xR;
          }

          let anyFault = false;
          let faultIsNonFinite = false;
          for (let i = 0; i < dim; i++) {
            const inj = freeze ? 0.0 : matB[i * 2] * xL + matB[i * 2 + 1] * xR;
            let s = inj + f[24 + i];
            if (!Number.isFinite(s) || Math.abs(s) > OVERFLOW_LIMIT) {
              anyFault = true;
              if (!Number.isFinite(s)) faultIsNonFinite = true;
              lineFaults[i]++;
              s = 0;
            }
            const off = offsets[i];
            const cap = caps[i];
            const del = delays[i];
            const p = ptrs[i];
            // Exact departing nominal-window sample (before overwriting ptr!)
            let depNom: number;
            if (isStaticFast) {
              depNom = rawDelayed[i];
            } else {
              let depIdx = p - del;
              if (depIdx < 0) depIdx += cap;
              depNom = bufL[off + depIdx];
            }

            const s32 = Math.fround(s);
            bufL[off + p] = s32;
            const nextP = p + 1;
            ptrs[i] = nextP >= cap ? 0 : nextP;

            // M3.3.0-G & M3.4.0-E: Exact O(1) incremental nominal-window stored energy update
            const deltaE = s32 * s32 - depNom * depNom;
            const nextE = lineStoredEnergy[i] + deltaE;
            lineStoredEnergy[i] = nextE > 0 ? nextE : 0;

            // Keep in-flight distributed resync accumulator exact across ticks!
            if (i === activeResyncLine && sfdn.resyncSamplePos > 0) {
              sfdn.resyncLineAccum += deltaE;
            }

            const mag = Math.abs(s);
            if (mag > linePeak[i]) linePeak[i] = mag;
            lineSumSq[i] += s * s;

            if (traceFdnW) {
              const tl = traceFdnW.lines[i];
              tl.absorbedSample = f[16 + i];
              tl.s1Z1After = sfdn.s1_z1[i];
              tl.s1Z2After = sfdn.s1_z2[i];
              tl.s2Z1After = sfdn.s2_z1[i];
              tl.s2Z2After = sfdn.s2_z2[i];
              tl.matrixOutSample = f[24 + i];
              tl.injectionSample = inj;
              tl.writtenSampleFloat64 = s;
              tl.writtenSampleFloat32 = s32;
              tl.writePtrAfter = ptrs[i];
            }
          }

          // M3.4.0-E: Bounded O(1)-per-sample distributed Energy Flow resync (ZERO 4096-sample spikes!)
          // Scans at most 16 samples per audio sample from oldest -> newest so scan stays strictly ahead of ptr.
          {
            const li = sfdn.resyncLineIdx;
            const off = offsets[li];
            const cap = caps[li];
            const del = delays[li];
            if (sfdn.resyncSamplePos === 0) {
              sfdn.energyResyncCountdown = ptrs[li]; // store anchorPtr cleanly without adding extra allocations
              sfdn.resyncLineAccum = 0;
            }
            const anchorPtr = sfdn.energyResyncCountdown;
            const startPos = sfdn.resyncSamplePos;
            const endPos = startPos + 16 < del ? startPos + 16 : del;
            let acc = sfdn.resyncLineAccum;
            for (let pos = startPos; pos < endPos; pos++) {
              let idx = anchorPtr - del + pos;
              if (idx < 0) idx += cap;
              else if (idx >= cap) idx -= cap;
              const v = bufL[off + idx];
              acc += v * v;
            }
            if (endPos >= del) {
              lineStoredEnergy[li] = acc > 0 ? acc : 0;
              sfdn.resyncLineAccum = 0;
              sfdn.resyncSamplePos = 0;
              sfdn.resyncLineIdx = li + 1 >= dim ? 0 : li + 1;
            } else {
              sfdn.resyncLineAccum = acc;
              sfdn.resyncSamplePos = endPos;
            }
          }

          if (traceFdnW) {
            let totalEAfter = 0;
            let filterEAfter = 0;
            for (let i = 0; i < dim; i++) {
              const eAfter = lineStoredEnergy[i];
              traceFdnW.lines[i].storedEnergyAfter = eAfter;
              totalEAfter += eAfter;
              const s1z1 = sfdn.s1_z1[i];
              const s1z2 = sfdn.s1_z2[i];
              const s2z1 = sfdn.s2_z1[i];
              const s2z2 = sfdn.s2_z2[i];
              filterEAfter += s1z1 * s1z1 + s1z2 * s1z2 + s2z1 * s2z1 + s2z2 * s2z2;
            }
            traceFdnW.totalStoredEnergyAfter = totalEAfter;
            traceFdnW.filterStateEnergyAfter = filterEAfter;
          }

          if (anyFault) {
            if (faultIsNonFinite) this.nonFiniteCount++;
            else this.overflowCount++;
            node.telNonFiniteCount++;
            this.recordFault(
              faultIsNonFinite ? 'NON_FINITE_STATE_WRITE' : 'NUMERICAL_OVERFLOW',
              `Node "${node.nodeId}" (stereoFdn) exceeded numerical safety bounds in WRITE_STATE; state recovered to 0.`,
              node.nodeId,
            );
            this.recoverNodeState(plan, node);
          }
          continue;
        }
        // multitap, pitchShift, chorus write raw xL, xR

        if (
          !Number.isFinite(wL) ||
          !Number.isFinite(wR) ||
          Math.abs(wL) > OVERFLOW_LIMIT ||
          Math.abs(wR) > OVERFLOW_LIMIT
        ) {
          const isNonFinite = !Number.isFinite(wL) || !Number.isFinite(wR);
          if (isNonFinite) this.nonFiniteCount++;
          else this.overflowCount++;
          node.telNonFiniteCount++;
          this.recordFault(
            isNonFinite ? 'NON_FINITE_STATE_WRITE' : 'NUMERICAL_OVERFLOW',
            `Node "${node.nodeId}" (${t}) exceeded numerical safety bounds in WRITE_STATE; state recovered to 0.`,
            node.nodeId,
          );
          this.recoverNodeState(plan, node);
          wL = 0;
          wR = 0;
        }

        bufL[ptr] = wL;
        if (buf.channels === 2) bufR[ptr] = wR;
        buf.ptr = ptr + 1 >= len ? 0 : ptr + 1;
        continue;
      }

      // ---- COMPUTE ----
      let yL = 0;
      let yR = 0;

      // Explicit category-aware bypass handling
      if (inst.bypassed) {
        if (t === 'fdn4' || t === 'fdn8') {
          const rowSlot = inst.multiInSlots[inst.fdnRow];
          if (rowSlot >= 0) {
            const off = rowSlot << 1;
            yL = sig[off];
            yR = sig[off + 1];
          }
        } else if (t === 'mixer') {
          const mSlots = inst.multiInSlots;
          for (let k = 0; k < 4; k++) {
            const sIdx = mSlots[k];
            if (sIdx >= 0) {
              const off = sIdx << 1;
              yL += sig[off];
              yR += sig[off + 1];
            }
          }
        } else if (t === 'lfo' || t === 'knob' || t === 'math' || t === 'envelope') {
          yL = 0;
          yR = 0;
        } else if (inst.inPrimarySlot >= 0) {
          const off = inst.inPrimarySlot << 1;
          yL = sig[off];
          yR = sig[off + 1];
        }
      } else if (t === 'allpass') {
        // Split COMPUTE phase of active allpass: v = x + g*d; y = -g*v + d
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        const dOff = inst.delayedSlot << 1;
        const dL = sig[dOff];
        const dR = sig[dOff + 1];
        let g = node.pGain >= 0 ? pc[node.pGain] : 0.7;
        if (node.cvGain >= 0) g += sig[node.cvGain << 1];
        g = clampVal(g, DSP_POLICY.allpassGain[0], DSP_POLICY.allpassGain[1]);
        const vL = xL + g * dL;
        const vR = xR + g * dR;
        yL = -g * vL + dL;
        yR = -g * vR + dR;
      } else if (t === 'pitchShift') {
        // Split COMPUTE phase of pitchShift with dry path: y = x*(1-mix) + wet*mix
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        const wOff = inst.delayedSlot << 1;
        const wetL = sig[wOff];
        const wetR = sig[wOff + 1];
        let mix = node.pMix >= 0 ? pc[node.pMix] : 1.0;
        if (node.cvMix >= 0) mix += sig[node.cvMix << 1];
        mix = clampVal(mix, DSP_POLICY.pitchMix[0], DSP_POLICY.pitchMix[1]);
        yL = xL * (1.0 - mix) + wetL * mix;
        yR = xR * (1.0 - mix) + wetR * mix;
      } else if (t === 'multitap') {
        // Unsplit COMPUTE multitap (zero-sample tap / tap-time CV / conservative)
        const buf = buffers[node.bufferIdx];
        const bufL = buf.bufferL;
        const bufR = buf.bufferR;
        const len = buf.capacitySamples;
        const maxD = len - 1;
        const ptr = buf.ptr;
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        bufL[ptr] = xL;
        bufR[ptr] = xR;

        const t1 = (node.pT1 >= 0 ? pc[node.pT1] : 10) + (node.cvT1 >= 0 ? sig[node.cvT1 << 1] : 0);
        const g1 = (node.pG1 >= 0 ? pc[node.pG1] : 0.5) + (node.cvG1 >= 0 ? sig[node.cvG1 << 1] : 0);
        const t2 = (node.pT2 >= 0 ? pc[node.pT2] : 25) + (node.cvT2 >= 0 ? sig[node.cvT2 << 1] : 0);
        const g2 = (node.pG2 >= 0 ? pc[node.pG2] : 0.3) + (node.cvG2 >= 0 ? sig[node.cvG2 << 1] : 0);
        const t3 = (node.pT3 >= 0 ? pc[node.pT3] : 45) + (node.cvT3 >= 0 ? sig[node.cvT3 << 1] : 0);
        const g3 = (node.pG3 >= 0 ? pc[node.pG3] : 0.15) + (node.cvG3 >= 0 ? sig[node.cvG3 << 1] : 0);
        const t4 = (node.pT4 >= 0 ? pc[node.pT4] : 70) + (node.cvT4 >= 0 ? sig[node.cvT4 << 1] : 0);
        const g4 = (node.pG4 >= 0 ? pc[node.pG4] : 0.05) + (node.cvG4 >= 0 ? sig[node.cvG4 << 1] : 0);

        let accL = 0;
        let accR = 0;
        if (g1 !== 0) {
          const rawD = t1 * srMs;
          if (rawD > maxD) this.recordBufferLimitHit(node.nodeId, t, 't1', rawD, len);
          const d = clampVal(rawD, 0, maxD);
          accL += readDelayLinearRaw(bufL, len, ptr, d) * g1;
          accR += readDelayLinearRaw(bufR, len, ptr, d) * g1;
        }
        if (g2 !== 0) {
          const rawD = t2 * srMs;
          if (rawD > maxD) this.recordBufferLimitHit(node.nodeId, t, 't2', rawD, len);
          const d = clampVal(rawD, 0, maxD);
          accL += readDelayLinearRaw(bufL, len, ptr, d) * g2;
          accR += readDelayLinearRaw(bufR, len, ptr, d) * g2;
        }
        if (g3 !== 0) {
          const rawD = t3 * srMs;
          if (rawD > maxD) this.recordBufferLimitHit(node.nodeId, t, 't3', rawD, len);
          const d = clampVal(rawD, 0, maxD);
          accL += readDelayLinearRaw(bufL, len, ptr, d) * g3;
          accR += readDelayLinearRaw(bufR, len, ptr, d) * g3;
        }
        if (g4 !== 0) {
          const rawD = t4 * srMs;
          if (rawD > maxD) this.recordBufferLimitHit(node.nodeId, t, 't4', rawD, len);
          const d = clampVal(rawD, 0, maxD);
          accL += readDelayLinearRaw(bufL, len, ptr, d) * g4;
          accR += readDelayLinearRaw(bufR, len, ptr, d) * g4;
        }
        yL = accL;
        yR = accR;
        buf.ptr = ptr + 1 >= len ? 0 : ptr + 1;
      } else if (t === 'chorus') {
        // Unsplit COMPUTE chorus (mix < 1 or mix CV or conservative)
        const buf = buffers[node.bufferIdx];
        const st = states[node.stateIdx];
        const f = st.f64;
        const bufL = buf.bufferL;
        const bufR = buf.bufferR;
        const len = buf.capacitySamples;
        const maxD = len - 1;
        const ptr = buf.ptr;
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;

        let rate = (node.pRate >= 0 ? pc[node.pRate] : 1.5) + (node.cvRate >= 0 ? sig[node.cvRate << 1] : 0);
        rate = clampVal(rate, DSP_POLICY.chorusRate[0], DSP_POLICY.chorusRate[1]);
        let depthMs = (node.pDepth >= 0 ? pc[node.pDepth] : 3.0) + (node.cvDepth >= 0 ? sig[node.cvDepth << 1] : 0);
        depthMs = clampVal(depthMs, DSP_POLICY.chorusDepthMs[0], DSP_POLICY.chorusDepthMs[1]);
        let mix = (node.pMix >= 0 ? pc[node.pMix] : 0.5) + (node.cvMix >= 0 ? sig[node.cvMix << 1] : 0);
        mix = clampVal(mix, 0, 1);

        f[0] += rate * invSr;
        f[0] -= Math.floor(f[0]);
        f[1] += rate * 1.1 * invSr;
        f[1] -= Math.floor(f[1]);
        f[2] += rate * 0.9 * invSr;
        f[2] -= Math.floor(f[2]);

        const lfo1 = Math.sin(f[0] * TWO_PI);
        const lfo2 = Math.sin(f[1] * TWO_PI);
        const lfo3 = Math.sin(f[2] * TWO_PI);

        bufL[ptr] = xL;
        bufR[ptr] = xR;

        const baseDelaySamples = 20.0 * srMs;
        const depthSamples = depthMs * srMs;
        const dL1 = baseDelaySamples + lfo1 * depthSamples;
        const dR1 = baseDelaySamples + lfo2 * depthSamples;
        const dL2 = baseDelaySamples + lfo3 * depthSamples;
        const dR2 = baseDelaySamples + lfo1 * depthSamples;
        if (dL1 > maxD || dR1 > maxD || dL2 > maxD || dR2 > maxD) {
          this.recordBufferLimitHit(node.nodeId, t, 'depth', Math.max(dL1, dR1, dL2, dR2), len);
        }

        let wetL: number;
        let wetR: number;
        if (useLinear) {
          wetL =
            (readDelayLinearRaw(bufL, len, ptr, clampVal(dL1, 1, maxD)) +
              readDelayLinearRaw(bufL, len, ptr, clampVal(dL2, 1, maxD))) *
            0.5;
          wetR =
            (readDelayLinearRaw(bufR, len, ptr, clampVal(dR1, 1, maxD)) +
              readDelayLinearRaw(bufR, len, ptr, clampVal(dR2, 1, maxD))) *
            0.5;
        } else {
          wetL =
            (readDelayCubicSafeRaw(bufL, len, ptr, dL1, true) +
              readDelayCubicSafeRaw(bufL, len, ptr, dL2, true)) *
            0.5;
          wetR =
            (readDelayCubicSafeRaw(bufR, len, ptr, dR1, true) +
              readDelayCubicSafeRaw(bufR, len, ptr, dR2, true)) *
            0.5;
        }
        yL = xL * (1.0 - mix) + wetL * mix;
        yR = xR * (1.0 - mix) + wetR * mix;
        buf.ptr = ptr + 1 >= len ? 0 : ptr + 1;
      } else if (t === 'fdn4') {
        const row = inst.fdnRow;
        let decay = node.pDecay >= 0 ? pc[node.pDecay] : 0.8;
        if (node.cvDecay >= 0) decay += sig[node.cvDecay << 1];
        decay = clampVal(decay, DSP_POLICY.fdnDecay[0], DSP_POLICY.fdnDecay[1]);

        const mat = node.matrix;
        const mSlots = inst.multiInSlots;
        const mk = mat ? mat.kind : 'identity';

        if (mk === 'zero') {
          yL = 0;
          yR = 0;
        } else if (mk === 'identity') {
          const sIdx = mSlots[row];
          if (sIdx >= 0) {
            const off = sIdx << 1;
            yL = sig[off] * decay;
            yR = sig[off + 1] * decay;
          }
        } else if (mk === 'permutation') {
          const col = mat!.perm![row];
          const sIdx = mSlots[col];
          if (sIdx >= 0) {
            const off = sIdx << 1;
            yL = sig[off] * decay;
            yR = sig[off + 1] * decay;
          }
        } else if (mk === 'hadamard4') {
          const s0 = mSlots[0], s1 = mSlots[1], s2 = mSlots[2], s3 = mSlots[3];
          const x0L = s0 >= 0 ? sig[s0 << 1] : 0;
          const x1L = s1 >= 0 ? sig[s1 << 1] : 0;
          const x2L = s2 >= 0 ? sig[s2 << 1] : 0;
          const x3L = s3 >= 0 ? sig[s3 << 1] : 0;
          const x0R = s0 >= 0 ? sig[(s0 << 1) + 1] : 0;
          const x1R = s1 >= 0 ? sig[(s1 << 1) + 1] : 0;
          const x2R = s2 >= 0 ? sig[(s2 << 1) + 1] : 0;
          const x3R = s3 >= 0 ? sig[(s3 << 1) + 1] : 0;
          const scale = 0.5 * decay;
          if (row === 0) {
            yL = (x0L + x1L + (x2L + x3L)) * scale;
            yR = (x0R + x1R + (x2R + x3R)) * scale;
          } else if (row === 1) {
            yL = (x0L - x1L + (x2L - x3L)) * scale;
            yR = (x0R - x1R + (x2R - x3R)) * scale;
          } else if (row === 2) {
            yL = (x0L + x1L - (x2L + x3L)) * scale;
            yR = (x0R + x1R - (x2R + x3R)) * scale;
          } else {
            yL = (x0L - x1L - (x2L - x3L)) * scale;
            yR = (x0R - x1R - (x2R - x3R)) * scale;
          }
        } else {
          const flat = mat!.flat;
          const rowOff = row * 4;
          let sumL = 0;
          let sumR = 0;
          for (let k = 0; k < 4; k++) {
            const c = flat[rowOff + k];
            if (c !== 0) {
              const sIdx = mSlots[k];
              if (sIdx >= 0) {
                const off = sIdx << 1;
                sumL += c * sig[off];
                sumR += c * sig[off + 1];
              }
            }
          }
          yL = sumL * decay;
          yR = sumR * decay;
        }
      } else if (t === 'fdn8') {
        const row = inst.fdnRow;
        let decay = node.pDecay >= 0 ? pc[node.pDecay] : 0.8;
        if (node.cvDecay >= 0) decay += sig[node.cvDecay << 1];
        decay = clampVal(decay, DSP_POLICY.fdnDecay[0], DSP_POLICY.fdnDecay[1]);

        const mat = node.matrix;
        const mSlots = inst.multiInSlots;
        const mk = mat ? mat.kind : 'identity';

        if (mk === 'zero') {
          yL = 0;
          yR = 0;
        } else if (mk === 'identity') {
          const sIdx = mSlots[row];
          if (sIdx >= 0) {
            const off = sIdx << 1;
            yL = sig[off] * decay;
            yR = sig[off + 1] * decay;
          }
        } else if (mk === 'permutation') {
          const col = mat!.perm![row];
          const sIdx = mSlots[col];
          if (sIdx >= 0) {
            const off = sIdx << 1;
            yL = sig[off] * decay;
            yR = sig[off + 1] * decay;
          }
        } else if (mk === 'householder8') {
          let sumL = 0;
          let sumR = 0;
          for (let k = 0; k < 8; k++) {
            const sIdx = mSlots[k];
            if (sIdx >= 0) {
              const off = sIdx << 1;
              sumL += sig[off];
              sumR += sig[off + 1];
            }
          }
          const selfSlot = mSlots[row];
          const vL = selfSlot >= 0 ? sig[selfSlot << 1] : 0;
          const vR = selfSlot >= 0 ? sig[(selfSlot << 1) + 1] : 0;
          yL = (vL - 0.25 * sumL) * decay;
          yR = (vR - 0.25 * sumR) * decay;
        } else {
          const flat = mat!.flat;
          const rowOff = row * 8;
          let sumL = 0;
          let sumR = 0;
          for (let k = 0; k < 8; k++) {
            const c = flat[rowOff + k];
            if (c !== 0) {
              const sIdx = mSlots[k];
              if (sIdx >= 0) {
                const off = sIdx << 1;
                sumL += c * sig[off];
                sumR += c * sig[off + 1];
              }
            }
          }
          yL = sumL * decay;
          yR = sumR * decay;
        }
      } else if (t === 'lpf') {
        const st = states[node.stateIdx];
        const f = st.f64;
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        let alpha = f[2];
        if (node.isFilterDynamic) {
          const modIn = inst.inModSlot >= 0 ? sig[inst.inModSlot << 1] : 0;
          const cutoff =
            (node.pCutoff >= 0 ? pc[node.pCutoff] : 5000) +
            (node.cvCutoff >= 0 ? sig[node.cvCutoff << 1] : 0) +
            modIn * 1000;
          alpha = computeOnePoleLpfAlpha(cutoff, sr);
        }
        yL = f[0] + alpha * (xL - f[0]);
        yR = f[1] + alpha * (xR - f[1]);
        f[0] = yL;
        f[1] = yR;
      } else if (t === 'hpf') {
        const st = states[node.stateIdx];
        const f = st.f64;
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        let alpha = f[4];
        if (node.isFilterDynamic) {
          const modIn = inst.inModSlot >= 0 ? sig[inst.inModSlot << 1] : 0;
          const cutoff =
            (node.pCutoff >= 0 ? pc[node.pCutoff] : 100) +
            (node.cvCutoff >= 0 ? sig[node.cvCutoff << 1] : 0) +
            modIn * 1000;
          alpha = computeOnePoleHpfAlpha(cutoff, sr);
        }
        yL = alpha * (f[0] + xL - f[2]);
        yR = alpha * (f[1] + xR - f[3]);
        f[0] = yL;
        f[1] = yR;
        f[2] = xL;
        f[3] = xR;
      } else if (t === 'damping') {
        const st = states[node.stateIdx];
        const f = st.f64;
        const ftype = st.i32[0];
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        let alpha = f[4];
        if (node.isFilterDynamic) {
          const modIn = inst.inModSlot >= 0 ? sig[inst.inModSlot << 1] : 0;
          const cutoff =
            (node.pCutoff >= 0 ? pc[node.pCutoff] : 5000) +
            (node.cvCutoff >= 0 ? sig[node.cvCutoff << 1] : 0) +
            modIn * 1000;
          alpha = ftype === 0 ? computeOnePoleLpfAlpha(cutoff, sr) : computeOnePoleHpfAlpha(cutoff, sr);
        }
        if (ftype === 0) {
          yL = f[0] + alpha * (xL - f[0]);
          yR = f[1] + alpha * (xR - f[1]);
          f[0] = yL;
          f[1] = yR;
        } else {
          yL = alpha * (f[0] + xL - f[2]);
          yR = alpha * (f[1] + xR - f[3]);
          f[0] = yL;
          f[1] = yR;
          f[2] = xL;
          f[3] = xR;
        }
      } else if (t === 'biquad') {
        const st = states[node.stateIdx];
        const f = st.f64;
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        if (node.isFilterDynamic) {
          const modIn = inst.inModSlot >= 0 ? sig[inst.inModSlot << 1] : 0;
          const ftype = Math.round(node.pFilterType >= 0 ? pc[node.pFilterType] : 0);
          const freq =
            (node.pFreq >= 0 ? pc[node.pFreq] : 1000) +
            (node.cvFreq >= 0 ? sig[node.cvFreq << 1] : 0) +
            modIn * 1000;
          const q = (node.pQ >= 0 ? pc[node.pQ] : 0.707) + (node.cvQ >= 0 ? sig[node.cvQ << 1] : 0);
          const gain = (node.pGain >= 0 ? pc[node.pGain] : 0) + (node.cvGain >= 0 ? sig[node.cvGain << 1] : 0);
          computeBiquadCoeffsInto(f, 8, ftype, freq, q, gain, sr);
        }
        const b0 = f[8], b1 = f[9], b2 = f[10], a1 = f[11], a2 = f[12];
        yL = b0 * xL + b1 * f[0] + b2 * f[1] - a1 * f[2] - a2 * f[3];
        f[1] = f[0]; f[0] = xL; f[3] = f[2]; f[2] = yL;
        yR = b0 * xR + b1 * f[4] + b2 * f[5] - a1 * f[6] - a2 * f[7];
        f[5] = f[4]; f[4] = xR; f[7] = f[6]; f[6] = yR;
      } else if (t === 'mixer') {
        let mG = node.pMasterGain >= 0 ? pc[node.pMasterGain] : 1.0;
        if (node.cvMasterGain >= 0) mG += sig[node.cvMasterGain << 1];
        mG = clampVal(mG, DSP_POLICY.mixerGain[0], DSP_POLICY.mixerGain[1]);

        const mSlots = inst.multiInSlots;
        let sumL = 0;
        let sumR = 0;

        if (mSlots[0] >= 0) {
          let g1 = node.pGain1 >= 0 ? pc[node.pGain1] : 1.0;
          if (node.cvGain1 >= 0) g1 += sig[node.cvGain1 << 1];
          g1 = clampVal(g1, DSP_POLICY.mixerGain[0], DSP_POLICY.mixerGain[1]);
          const off = mSlots[0] << 1;
          sumL += sig[off] * g1;
          sumR += sig[off + 1] * g1;
        }
        if (mSlots[1] >= 0) {
          let g2 = node.pGain2 >= 0 ? pc[node.pGain2] : 1.0;
          if (node.cvGain2 >= 0) g2 += sig[node.cvGain2 << 1];
          g2 = clampVal(g2, DSP_POLICY.mixerGain[0], DSP_POLICY.mixerGain[1]);
          const off = mSlots[1] << 1;
          sumL += sig[off] * g2;
          sumR += sig[off + 1] * g2;
        }
        if (mSlots[2] >= 0) {
          let g3 = node.pGain3 >= 0 ? pc[node.pGain3] : 1.0;
          if (node.cvGain3 >= 0) g3 += sig[node.cvGain3 << 1];
          g3 = clampVal(g3, DSP_POLICY.mixerGain[0], DSP_POLICY.mixerGain[1]);
          const off = mSlots[2] << 1;
          sumL += sig[off] * g3;
          sumR += sig[off + 1] * g3;
        }
        if (mSlots[3] >= 0) {
          let g4 = node.pGain4 >= 0 ? pc[node.pGain4] : 1.0;
          if (node.cvGain4 >= 0) g4 += sig[node.cvGain4 << 1];
          g4 = clampVal(g4, DSP_POLICY.mixerGain[0], DSP_POLICY.mixerGain[1]);
          const off = mSlots[3] << 1;
          sumL += sig[off] * g4;
          sumR += sig[off + 1] * g4;
        }

        yL = sumL * mG;
        yR = sumR * mG;
      } else if (t === 'clamp') {
        const st = states[node.stateIdx];
        const f = st.f64;
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        const modIn = inst.inModSlot >= 0 ? sig[inst.inModSlot << 1] : 0;
        const mode = Math.round(node.pMode >= 0 ? pc[node.pMode] : 1);
        let drive =
          (node.pDrive >= 0 ? pc[node.pDrive] : 1.0) +
          (node.cvDrive >= 0 ? sig[node.cvDrive << 1] : 0) +
          modIn * 5;
        drive = clampVal(drive, DSP_POLICY.clampDrive[0], DSP_POLICY.clampDrive[1]);
        let threshold =
          (node.pThreshold >= 0 ? pc[node.pThreshold] : 1.0) +
          (node.cvThreshold >= 0 ? sig[node.cvThreshold << 1] : 0);
        threshold = clampVal(threshold, DSP_POLICY.clampThreshold[0], DSP_POLICY.clampThreshold[1]);

        const drivenL = xL * drive;
        const drivenR = xR * drive;
        if (mode === 0) {
          yL = drivenL < -threshold ? -threshold : drivenL > threshold ? threshold : drivenL;
          yR = drivenR < -threshold ? -threshold : drivenR > threshold ? threshold : drivenR;
        } else if (mode === 1) {
          const invT = 1.0 / threshold;
          yL = Math.tanh(drivenL * invT) * threshold;
          yR = Math.tanh(drivenR * invT) * threshold;
        } else if (mode === 2) {
          const absSig = Math.max(Math.abs(drivenL), Math.abs(drivenR));
          const coeff = absSig > f[0] ? f[1] : f[2];
          f[0] += coeff * (absSig - f[0]);
          let gain = 1.0;
          if (f[0] > threshold) {
            const dbEnv = 20.0 * Math.log10(f[0]);
            const dbThresh = 20.0 * Math.log10(threshold);
            const targetDb = dbThresh + (dbEnv - dbThresh) * 0.25;
            gain = Math.pow(10.0, (targetDb - dbEnv) * 0.05);
          }
          yL = drivenL * gain;
          yR = drivenR * gain;
        } else {
          yL = drivenL;
          yR = drivenR;
        }
      } else if (t === 'envelope') {
        const st = states[node.stateIdx];
        const f = st.f64;
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        let att = f[1];
        let rel = f[2];
        if (node.cvAttack >= 0 || node.cvRelease >= 0) {
          const attMs = clampVal(
            (node.pAttack >= 0 ? pc[node.pAttack] : 10) + (node.cvAttack >= 0 ? sig[node.cvAttack << 1] : 0),
            0.1,
            5000,
          );
          const relMs = clampVal(
            (node.pRelease >= 0 ? pc[node.pRelease] : 100) + (node.cvRelease >= 0 ? sig[node.cvRelease << 1] : 0),
            0.1,
            10000,
          );
          att = Math.exp(-1.0 / (attMs * srMs));
          rel = Math.exp(-1.0 / (relMs * srMs));
        }
        const envIn = Math.abs((xL + xR) * 0.5);
        f[0] = envIn > f[0] ? att * f[0] + (1.0 - att) * envIn : rel * f[0] + (1.0 - rel) * envIn;
        yL = f[0];
        yR = f[0];
      } else if (t === 'stereoWidth') {
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        let width = node.pWidth >= 0 ? pc[node.pWidth] : 1.0;
        if (node.cvWidth >= 0) width += sig[node.cvWidth << 1];
        width = clampVal(width, 0, 4);
        const mid = (xL + xR) * 0.5;
        const side = (xL - xR) * 0.5 * width;
        yL = mid + side;
        yR = mid - side;
      } else if (t === 'panner') {
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        const modIn = inst.inModSlot >= 0 ? sig[inst.inModSlot << 1] : 0;
        let pan =
          (node.pPan >= 0 ? pc[node.pPan] : 0) +
          (node.cvPan >= 0 ? sig[node.cvPan << 1] : 0) +
          modIn;
        pan = clampVal(pan, -1, 1);
        const angle = (pan + 1.0) * QUARTER_PI;
        const inputMono = (xL + xR) * 0.5 * SQRT2;
        yL = inputMono * Math.cos(angle);
        yR = inputMono * Math.sin(angle);
      } else if (t === 'lfo') {
        const st = states[node.stateIdx];
        const f = st.f64;
        let rate = (node.pRate >= 0 ? pc[node.pRate] : 1.0) + (node.cvRate >= 0 ? sig[node.cvRate << 1] : 0);
        rate = clampVal(rate, 0, sr * 0.25);
        let depth = (node.pDepth >= 0 ? pc[node.pDepth] : 1.0) + (node.cvDepth >= 0 ? sig[node.cvDepth << 1] : 0);
        depth = clampVal(depth, -200, 200);
        f[0] += rate * invSr;
        f[0] -= Math.floor(f[0]);
        yL = Math.sin(f[0] * TWO_PI) * depth;
        yR = yL;
      } else if (t === 'tremolo') {
        const st = states[node.stateIdx];
        const f = st.f64;
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        let rate = (node.pRate >= 0 ? pc[node.pRate] : 4.0) + (node.cvRate >= 0 ? sig[node.cvRate << 1] : 0);
        rate = clampVal(rate, 0, 100);
        let depth = (node.pDepth >= 0 ? pc[node.pDepth] : 0.8) + (node.cvDepth >= 0 ? sig[node.cvDepth << 1] : 0);
        depth = clampVal(depth, 0, 1);
        const phaseOffset =
          (node.pStereoPhase >= 0 ? pc[node.pStereoPhase] : 0) +
          (node.cvStereoPhase >= 0 ? sig[node.cvStereoPhase << 1] : 0);
        f[0] += rate * invSr;
        f[0] -= Math.floor(f[0]);
        const lfoL = (Math.sin(f[0] * TWO_PI) + 1.0) * 0.5;
        let phaseR = f[0] + phaseOffset / 360.0;
        phaseR -= Math.floor(phaseR);
        const lfoR = (Math.sin(phaseR * TWO_PI) + 1.0) * 0.5;
        yL = xL * (1.0 - depth * (1.0 - lfoL));
        yR = xR * (1.0 - depth * (1.0 - lfoR));
      } else if (t === 'phaser') {
        const st = states[node.stateIdx];
        const f = st.f64;
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        let rate = (node.pRate >= 0 ? pc[node.pRate] : 0.5) + (node.cvRate >= 0 ? sig[node.cvRate << 1] : 0);
        rate = clampVal(rate, 0, 40);
        let depth = (node.pDepth >= 0 ? pc[node.pDepth] : 0.8) + (node.cvDepth >= 0 ? sig[node.cvDepth << 1] : 0);
        depth = clampVal(depth, 0, 1);
        let fb = (node.pFeedback >= 0 ? pc[node.pFeedback] : 0.4) + (node.cvFeedback >= 0 ? sig[node.cvFeedback << 1] : 0);
        fb = clampVal(fb, DSP_POLICY.phaserFeedback[0], DSP_POLICY.phaserFeedback[1]);
        let mix = (node.pMix >= 0 ? pc[node.pMix] : 0.5) + (node.cvMix >= 0 ? sig[node.cvMix << 1] : 0);
        mix = clampVal(mix, 0, 1);

        f[0] += rate * invSr;
        f[0] -= Math.floor(f[0]);
        const lfo = (Math.sin(f[0] * TWO_PI) + 1.0) * 0.5;

        const currentFreq = clampVal(400.0 * Math.pow(10.0, lfo * depth), 20, nyquistSafe);
        const tanHalf = Math.tan(Math.PI * currentFreq * invSr);
        const a1 = (tanHalf - 1.0) / (tanHalf + 1.0);

        // zL lives at f[2..9] (feedback at f[9]), zR at f[10..17] (feedback at f[17])
        let valL = xL + f[9] * fb;
        for (let stIdx = 0; stIdx < 4; stIdx++) {
          const z = f[2 + stIdx];
          const v = valL - a1 * z;
          const o = a1 * v + z;
          f[2 + stIdx] = v;
          valL = o;
        }
        f[9] = valL;

        let valR = xR + f[17] * fb;
        for (let stIdx = 0; stIdx < 4; stIdx++) {
          const z = f[10 + stIdx];
          const v = valR - a1 * z;
          const o = a1 * v + z;
          f[10 + stIdx] = v;
          valR = o;
        }
        f[17] = valR;

        yL = xL * (1.0 - mix) + valL * mix;
        yR = xR * (1.0 - mix) + valR * mix;
      } else if (t === 'knob') {
        const val = (node.pValue >= 0 ? pc[node.pValue] : 0.5) + (node.cvValue >= 0 ? sig[node.cvValue << 1] : 0);
        const min = (node.pMinVal >= 0 ? pc[node.pMinVal] : 0) + (node.cvMinVal >= 0 ? sig[node.cvMinVal << 1] : 0);
        const max = (node.pMaxVal >= 0 ? pc[node.pMaxVal] : 1) + (node.cvMaxVal >= 0 ? sig[node.cvMaxVal << 1] : 0);
        yL = min + val * (max - min);
        yR = yL;
      } else if (t === 'math') {
        const mSlots = inst.multiInSlots;
        const a = mSlots[0] >= 0 ? sig[mSlots[0] << 1] : 0;
        const b = mSlots[1] >= 0 ? sig[mSlots[1] << 1] : 0;
        const c = mSlots[2] >= 0 ? sig[mSlots[2] << 1] : 0;
        const d = mSlots[3] >= 0 ? sig[mSlots[3] << 1] : 0;
        yL = node.mathAst ? evaluateSafeMathAst(node.mathAst, a, b, c, d) : 0;
        yR = yL;
      } else if (t === 'oscilloscope' || t === 'spectrum') {
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        yL = xOff >= 0 ? sig[xOff] : 0;
        yR = xOff >= 0 ? sig[xOff + 1] : 0;
        const st = states[node.stateIdx];
        const vb = st.vizBuffer!;
        const vPtr = st.i32[0];
        vb[vPtr] = (yL + yR) * 0.5;
        st.i32[0] = vPtr + 1 >= vb.length ? 0 : vPtr + 1;
      } else if (t === 'latency') {
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        yL = xL;
        yR = xR;
        const st = states[node.stateIdx];
        if (st.i32[0] !== 0) {
          yL = 1.0;
          yR = 1.0;
          st.i32[0] = 0;
        } else if (st.i32[1] !== 0) {
          st.i32[2]++;
          if (st.i32[2] > 0 && Math.max(Math.abs(xL), Math.abs(xR)) > 0.01) {
            st.f64[0] = st.i32[2] * invSr * 1000;
            st.i32[1] = 0;
          } else if (st.i32[2] > sr * 5) {
            st.f64[0] = -1;
            st.i32[1] = 0;
          }
        }
      } else if (t === 'diffuserBank') {
        const buf = buffers[node.bufferIdx];
        const st = states[node.stateIdx];
        const bufL = buf.bufferL;
        const bufR = buf.bufferR;
        const i32 = st.i32;
        const f = st.f64;
        const stages = i32[40];
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        let sL = xOff >= 0 ? sig[xOff] : 0;
        let sR = xOff >= 0 ? sig[xOff + 1] : 0;
        let baseG = node.pGain >= 0 ? pc[node.pGain] : 0.65;
        if (node.cvGain >= 0) baseG += sig[node.cvGain << 1];
        baseG = clampVal(baseG, DSP_POLICY.diffusionGain[0], DSP_POLICY.diffusionGain[1]);

        const inDiffL = sL;
        const inDiffR = sR;
        const traceStages: ExecutorTraceDiffuserStageSnapshot[] | null = captureTrace ? [] : null;

        for (let k = 0; k < stages; k++) {
          const off = i32[k];
          const lenL = i32[8 + k];
          const lenR = i32[16 + k];
          const pL = i32[24 + k];
          const pR = i32[32 + k];
          const gk = clampVal(baseG * f[k], DSP_POLICY.diffusionGain[0], DSP_POLICY.diffusionGain[1]);

          const dL = bufL[off + pL];
          const vL = sL + gk * dL;
          sL = dL - gk * vL;
          bufL[off + pL] = vL;
          const nextPL = pL + 1 >= lenL ? 0 : pL + 1;
          i32[24 + k] = nextPL;

          const dR = bufR[off + pR];
          const vR = sR + gk * dR;
          sR = dR - gk * vR;
          bufR[off + pR] = vR;
          const nextPR = pR + 1 >= lenR ? 0 : pR + 1;
          i32[32 + k] = nextPR;

          if (traceStages) {
            traceStages.push({
              stageIndex: k,
              gain: gk,
              delayLenL: lenL,
              delayLenR: lenR,
              ptrLBefore: pL,
              ptrRBefore: pR,
              ptrLAfter: nextPL,
              ptrRAfter: nextPR,
              delayedL: dL,
              delayedR: dR,
              writtenL: Math.fround(vL),
              writtenR: Math.fround(vR),
              outL: sL,
              outR: sR,
            });
          }
        }
        yL = sL;
        yR = sR;
        if (currentTrace && traceStages) {
          const snap: ExecutorTraceDiffuserSnapshot = {
            nodeId: node.nodeId,
            inputL: inDiffL,
            inputR: inDiffR,
            baseGain: baseG,
            stages: traceStages,
            outputL: yL,
            outputR: yR,
          };
          currentTrace.diffusers.push(snap);
        }
      } else if (t === 'nestedAllpass') {
        const buf = buffers[node.bufferIdx];
        const st = states[node.stateIdx];
        const bufL = buf.bufferL;
        const bufR = buf.bufferR;
        const i32 = st.i32;
        const levels = i32[0];
        const offOut = i32[1];
        const lenOut = i32[2];
        const ptrOut = i32[3];
        const offMid = i32[4];
        const lenMid = i32[5];
        const ptrMid = i32[6];
        const offIn = i32[7];
        const lenIn = i32[8];
        const ptrIn = i32[9];

        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;

        let gOut = node.pOuterGain >= 0 ? pc[node.pOuterGain] : 0.62;
        if (node.cvOuterGain >= 0) gOut += sig[node.cvOuterGain << 1];
        gOut = clampVal(gOut, DSP_POLICY.diffusionGain[0], DSP_POLICY.diffusionGain[1]);

        let gIn = node.pInnerGain >= 0 ? pc[node.pInnerGain] : 0.68;
        if (node.cvInnerGain >= 0) gIn += sig[node.cvInnerGain << 1];
        gIn = clampVal(gIn, DSP_POLICY.diffusionGain[0], DSP_POLICY.diffusionGain[1]);

        const uOutL = bufL[offOut + ptrOut];
        const uOutR = bufR[offOut + ptrOut];

        let aOutL: number;
        let aOutR: number;

        if (levels === 3 && lenMid > 0) {
          let gMid = node.pMidGain >= 0 ? pc[node.pMidGain] : 0.55;
          if (node.cvMidGain >= 0) gMid += sig[node.cvMidGain << 1];
          gMid = clampVal(gMid, DSP_POLICY.diffusionGain[0], DSP_POLICY.diffusionGain[1]);

          const uMidL = bufL[offMid + ptrMid];
          const uMidR = bufR[offMid + ptrMid];

          const dInL = bufL[offIn + ptrIn];
          const vInL = uMidL + gIn * dInL;
          const aInL = dInL - gIn * vInL;
          bufL[offIn + ptrIn] = vInL;

          const dInR = bufR[offIn + ptrIn];
          const vInR = uMidR + gIn * dInR;
          const aInR = dInR - gIn * vInR;
          bufR[offIn + ptrIn] = vInR;

          const vMidL = uOutL + gMid * aInL;
          aOutL = aInL - gMid * vMidL;
          bufL[offMid + ptrMid] = vMidL;

          const vMidR = uOutR + gMid * aInR;
          aOutR = aInR - gMid * vMidR;
          bufR[offMid + ptrMid] = vMidR;

          i32[6] = ptrMid + 1 >= lenMid ? 0 : ptrMid + 1;
        } else {
          const dInL = bufL[offIn + ptrIn];
          const vInL = uOutL + gIn * dInL;
          aOutL = dInL - gIn * vInL;
          bufL[offIn + ptrIn] = vInL;

          const dInR = bufR[offIn + ptrIn];
          const vInR = uOutR + gIn * dInR;
          aOutR = dInR - gIn * vInR;
          bufR[offIn + ptrIn] = vInR;
        }

        const vOutL = xL + gOut * aOutL;
        yL = aOutL - gOut * vOutL;
        bufL[offOut + ptrOut] = vOutL;

        const vOutR = xR + gOut * aOutR;
        yR = aOutR - gOut * vOutR;
        bufR[offOut + ptrOut] = vOutR;

        i32[3] = ptrOut + 1 >= lenOut ? 0 : ptrOut + 1;
        i32[9] = ptrIn + 1 >= lenIn ? 0 : ptrIn + 1;
      } else if (t === 'modAllpass') {
        const buf = buffers[node.bufferIdx];
        const st = states[node.stateIdx];
        const bufL = buf.bufferL;
        const bufR = buf.bufferR;
        const len = buf.capacitySamples;
        const maxD = len - 1;
        const ptr = buf.ptr;
        const f = st.f64;

        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        const modOff = inst.inModSlot >= 0 ? inst.inModSlot << 1 : -1;
        const modInL = modOff >= 0 ? sig[modOff] : 0;
        const modInR = modOff >= 0 ? sig[modOff + 1] : 0;

        let baseMs = node.pDelayMs >= 0 ? pc[node.pDelayMs] : 11.7;
        if (node.cvDelayMs >= 0) baseMs += sig[node.cvDelayMs << 1];
        let g = node.pGain >= 0 ? pc[node.pGain] : 0.65;
        if (node.cvGain >= 0) g += sig[node.cvGain << 1];
        g = clampVal(g, DSP_POLICY.diffusionGain[0], DSP_POLICY.diffusionGain[1]);

        let rate = node.pModRateHz >= 0 ? pc[node.pModRateHz] : 0.55;
        if (node.cvModRateHz >= 0) rate += sig[node.cvModRateHz << 1];
        rate = clampVal(rate, DSP_POLICY.modAllpassRateHz[0], DSP_POLICY.modAllpassRateHz[1]);

        let depthMs = node.pModDepthMs >= 0 ? pc[node.pModDepthMs] : 0.65;
        if (node.cvModDepthMs >= 0) depthMs += sig[node.cvModDepthMs << 1];
        depthMs = clampVal(depthMs, DSP_POLICY.modAllpassDepthMs[0], DSP_POLICY.modAllpassDepthMs[1]);

        const phaseDeg = node.pStereoPhaseDeg >= 0 ? pc[node.pStereoPhaseDeg] : 90;
        const interp = Math.round(node.pInterpMode >= 0 ? pc[node.pInterpMode] : 1);

        const lfoL = Math.sin(f[0] * TWO_PI);
        const phaseR = f[0] + phaseDeg / 360.0;
        const lfoR = Math.sin((phaseR - Math.floor(phaseR)) * TWO_PI);

        f[0] += rate * invSr;
        f[0] -= Math.floor(f[0]);

        let dL = (baseMs + lfoL * depthMs + modInL) * srMs;
        let dR = (baseMs + lfoR * depthMs + modInR) * srMs;
        if (!Number.isFinite(dL) || dL < 1) dL = 1;
        else if (dL > maxD) {
          this.recordBufferLimitHit(node.nodeId, t, 'delayMs', dL, len);
          dL = maxD;
        }
        if (!Number.isFinite(dR) || dR < 1) dR = 1;
        else if (dR > maxD) {
          this.recordBufferLimitHit(node.nodeId, t, 'delayMs', dR, len);
          dR = maxD;
        }

        const tapL =
          interp === 0 || useLinear
            ? readDelayLinearRaw(bufL, len, ptr, dL)
            : readDelayCubicSafeRaw(bufL, len, ptr, dL, false);
        const tapR =
          interp === 0 || useLinear
            ? readDelayLinearRaw(bufR, len, ptr, dR)
            : readDelayCubicSafeRaw(bufR, len, ptr, dR, false);

        const vL = xL + g * tapL;
        yL = tapL - g * vL;
        bufL[ptr] = vL;

        const vR = xR + g * tapR;
        yR = tapR - g * vR;
        bufR[ptr] = vR;

        buf.ptr = ptr + 1 >= len ? 0 : ptr + 1;
      } else if (t === 'stereoRotate') {
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        let angleDeg = node.pAngleDeg >= 0 ? pc[node.pAngleDeg] : 35;
        if (node.cvAngleDeg >= 0) angleDeg += sig[node.cvAngleDeg << 1];
        const theta = angleDeg * 0.017453292519943295;
        const c = Math.cos(theta);
        const s = Math.sin(theta);
        yL = c * xL - s * xR;
        yR = s * xL + c * xR;
      } else if (t === 'stereoFdn' && node.stereoFdn) {
        // Split COMPUTE phase of stereoFdn when direct feedthrough (dryMix / custom D) is active
        const xOff = inst.inPrimarySlot >= 0 ? inst.inPrimarySlot << 1 : -1;
        const xL = xOff >= 0 ? sig[xOff] : 0;
        const xR = xOff >= 0 ? sig[xOff + 1] : 0;
        const wOff = inst.delayedSlot >= 0 ? inst.delayedSlot << 1 : -1;
        const wetL = wOff >= 0 ? sig[wOff] : 0;
        const wetR = wOff >= 0 ? sig[wOff + 1] : 0;
        if (node.stereoFdn.hasCustomD) {
          const matD = node.stereoFdn.matD;
          yL = wetL + matD[0] * xL + matD[1] * xR;
          yR = wetR + matD[2] * xL + matD[3] * xR;
        } else {
          let dryMix = node.pDryMix >= 0 ? pc[node.pDryMix] : 0;
          if (node.cvDryMix >= 0) dryMix += sig[node.cvDryMix << 1];
          dryMix = clampVal(dryMix, DSP_POLICY.stereoFdnMix[0], DSP_POLICY.stereoFdnMix[1]);
          yL = wetL + dryMix * xL;
          yR = wetR + dryMix * xR;
          if (captureTrace && traceFdnByNodeIdx) {
            const tf = traceFdnByNodeIdx.get(node.nodeIdx);
            if (tf) {
              tf.dryMix = dryMix;
              tf.outputL = yL;
              tf.outputR = yR;
            }
          }
        }
        if (captureTrace && traceFdnByNodeIdx && node.stereoFdn.hasCustomD) {
          const tf = traceFdnByNodeIdx.get(node.nodeIdx);
          if (tf) {
            tf.outputL = yL;
            tf.outputR = yR;
          }
        }
      }

      // Numerical safety guard per COMPUTE output
      if (
        !Number.isFinite(yL) ||
        !Number.isFinite(yR) ||
        Math.abs(yL) > OVERFLOW_LIMIT ||
        Math.abs(yR) > OVERFLOW_LIMIT
      ) {
        const isNonFinite = !Number.isFinite(yL) || !Number.isFinite(yR);
        if (isNonFinite) this.nonFiniteCount++;
        else this.overflowCount++;
        node.telNonFiniteCount++;
        this.recordFault(
          isNonFinite ? 'NON_FINITE_OUTPUT' : 'NUMERICAL_OVERFLOW',
          `Node "${node.nodeId}" (${t}) exceeded numerical safety bounds; internal state recovered to 0.`,
          node.nodeId,
        );
        this.recoverNodeState(plan, node);
        yL = 0;
        yR = 0;
      }

      if (inst.outSlot >= 0) {
        const outOff = inst.outSlot << 1;
        sig[outOff] = yL;
        sig[outOff + 1] = yR;
        if (diagMode) this.slotWrittenFlags[inst.outSlot] = 1;
      }

      if (telemetryEnabled && inst.isTelemetryOutput) {
        const mag = Math.max(Math.abs(yL), Math.abs(yR));
        const eL = yL * yL;
        const eR = yR * yR;
        const eSq = 0.5 * (eL + eR);
        if (mag > node.telPeak) node.telPeak = mag;
        if (mag > 10.0) node.telExcessiveAmplitudeCount++;
        node.telSumSq += eSq;
        node.telSumSqL += eL;
        node.telSumSqR += eR;
        node.telWindowAccum += eSq;

        // M2.3.0-D: Record complete per-output telemetry for multi-output FDN4 / FDN8 nodes
        const row = inst.fdnRow;
        if (row >= 0 && node.outTelPeak && node.outTelSumSqL && node.outTelSumSqR) {
          if (mag > node.outTelPeak[row]) node.outTelPeak[row] = mag;
          node.outTelSumSqL[row] += eL;
          node.outTelSumSqR[row] += eR;
        }

        // Advance sample & window counters ONCE per sample (at anchor instruction only)
        if (inst.isTelemetryAnchor) {
          node.telSampleCount++;
          node.telWindowSamples++;
          if (node.telWindowSamples >= teleWinSize) {
            node.telPrevWindowEnergy = node.telLastWindowEnergy;
            node.telLastWindowEnergy = node.telWindowAccum;
            node.telWindowAccum = 0;
            node.telWindowSamples = 0;
          }
        }
      }
    }

    this.lastOutL = finalOutL;
    this.lastOutR = finalOutR;
    if (currentTrace) {
      currentTrace.outputL = finalOutL;
      currentTrace.outputR = finalOutR;
      currentTrace.activeSmoothNodeCountAfter = this.activeSmoothNodeCount;
      currentTrace.diagnostics = {
        nonFiniteCount: this.nonFiniteCount,
        overflowCount: this.overflowCount,
        faultCount: this.faultCount,
        recoveryCount: this.recoveryCount,
      };
      this.traceSnapshots.push(currentTrace);
    }
  }

  processSample(inL: number, inR: number): readonly [number, number] {
    if (!this.plan) return [0, 0];
    this.stepSingleSample(inL, inR);
    return [this.lastOutL, this.lastOutR];
  }

  processBlock(
    inL: Float32Array | Float64Array | null,
    inR: Float32Array | Float64Array | null,
    outL: Float32Array | Float64Array | null,
    outR: Float32Array | Float64Array | null,
    numSamples: number,
  ): void {
    if (!this.plan || numSamples <= 0) return;
    this.blocksProcessed++;
    for (let i = 0; i < numSamples; i++) {
      const sL = inL ? inL[i] : 0;
      const sR = inR ? inR[i] : sL;
      this.stepSingleSample(sL, sR);
      if (outL) outL[i] = this.lastOutL;
      if (outR) outR[i] = this.lastOutR;
    }
  }

  getInternalBufferEnergy(): ExecutorInternalEnergyReport {
    const plan = this.plan;
    if (!plan) {
      return { totalBufferEnergy: 0, maxNodeEnergy: 0, rms: 0, perNode: [] };
    }
    let totalBufferEnergy = 0;
    let maxNodeEnergy = 0;
    let totalSamples = 0;
    const perNode: ExecutorNodeEnergyEntry[] = [];

    const fdnNodeByBufIdx = new Map<number, (typeof plan.nodes)[number]>();
    for (let i = 0; i < plan.nodes.length; i++) {
      const n = plan.nodes[i];
      if (n.stereoFdn && n.bufferIdx >= 0) {
        fdnNodeByBufIdx.set(n.bufferIdx, n);
      }
    }

    for (let i = 0; i < plan.buffers.length; i++) {
      const b = plan.buffers[i];
      const len = b.capacitySamples;
      const bL = b.bufferL;
      const bR = b.bufferR;
      let energyL = 0;
      let energyR = 0;
      let countedSamples = len;
      const fdnNode = fdnNodeByBufIdx.get(i);
      if (fdnNode?.stereoFdn) {
        // M3.3.0-G: O(N) read of exact incrementally maintained active-window stored energy
        const sfdn = fdnNode.stereoFdn;
        countedSamples = 0;
        for (let k = 0; k < sfdn.dimension; k++) {
          countedSamples += sfdn.lineDelays[k];
          energyL += sfdn.lineStoredEnergy[k];
        }
      } else if (b.channels === 1) {
        for (let j = 0; j < len; j++) {
          const l = bL[j];
          energyL += l * l;
        }
      } else {
        for (let j = 0; j < len; j++) {
          const l = bL[j];
          const r = bR[j];
          energyL += l * l;
          energyR += r * r;
        }
      }
      const chCount = b.channels === 1 ? 1 : 2;
      const energy = energyL + energyR;
      totalBufferEnergy += energy;
      totalSamples += countedSamples * chCount;
      if (energy > maxNodeEnergy) maxNodeEnergy = energy;
      perNode.push({
        nodeId: b.nodeId,
        nodeType: b.nodeType,
        energy,
        energyL,
        energyR,
        rms: countedSamples > 0 ? Math.sqrt(energy / (countedSamples * chCount)) : 0,
        capacitySamples: len,
      });
    }

    return {
      totalBufferEnergy,
      maxNodeEnergy,
      rms: totalSamples > 0 ? Math.sqrt(totalBufferEnergy / totalSamples) : 0,
      perNode,
    };
  }

  getDetailedInternalEnergy(): ExecutorDetailedInternalEnergyReport {
    const base = this.getInternalBufferEnergy();
    const plan = this.plan;
    if (!plan) {
      return {
        totalBufferEnergy: 0,
        totalFdnNominalWindowEnergy: 0,
        totalFdnFullCapacityEnergy: 0,
        totalFilterStateEnergy: 0,
        totalTankEnergy: 0,
        fdnEnergyWindowDefinition: 'NOMINAL_DELAY_WINDOW_M_I',
        perNode: [],
        fdnBreakdown: [],
      };
    }

    let totalFdnNominalWindowEnergy = 0;
    let totalFdnFullCapacityEnergy = 0;
    let totalFilterStateEnergy = 0;
    const fdnBreakdown: ExecutorDetailedFdnEnergyBreakdown[] = [];

    for (let i = 0; i < plan.nodes.length; i++) {
      const n = plan.nodes[i];
      if (!n.stereoFdn || n.bufferIdx < 0) continue;
      const sfdn = n.stereoFdn;
      const buf = plan.buffers[n.bufferIdx];
      const bufL = buf.bufferL;
      const dim = sfdn.dimension;
      const perLineNominalEnergy: number[] = [];
      const perLineFullCapacityEnergy: number[] = [];
      const perLineFilterStateEnergy: number[] = [];
      let nomSum = 0;
      let fullSum = 0;
      let filtSum = 0;

      for (let k = 0; k < dim; k++) {
        const off = sfdn.lineOffsets[k];
        const cap = sfdn.lineCaps[k];
        const del = sfdn.lineDelays[k];
        const ptr = sfdn.linePtrs[k];

        // Exact direct scan of nominal delay window [ptr - del, ptr) for qualification accuracy
        let eNom = 0;
        for (let age = 1; age <= del; age++) {
          let idx = ptr - age;
          if (idx < 0) idx += cap;
          const v = bufL[off + idx];
          eNom += v * v;
        }
        let eFull = 0;
        for (let pos = 0; pos < cap; pos++) {
          const v = bufL[off + pos];
          eFull += v * v;
        }
        const s1z1 = sfdn.s1_z1[k];
        const s1z2 = sfdn.s1_z2[k];
        const s2z1 = sfdn.s2_z1[k];
        const s2z2 = sfdn.s2_z2[k];
        const eFilt = s1z1 * s1z1 + s1z2 * s1z2 + s2z1 * s2z1 + s2z2 * s2z2;

        perLineNominalEnergy.push(eNom);
        perLineFullCapacityEnergy.push(eFull);
        perLineFilterStateEnergy.push(eFilt);
        nomSum += eNom;
        fullSum += eFull;
        filtSum += eFilt;
      }

      totalFdnNominalWindowEnergy += nomSum;
      totalFdnFullCapacityEnergy += fullSum;
      totalFilterStateEnergy += filtSum;
      fdnBreakdown.push({
        nodeId: n.nodeId,
        dimension: dim,
        nominalWindowEnergy: nomSum,
        fullCapacityEnergy: fullSum,
        filterStateEnergy: filtSum,
        perLineNominalEnergy,
        perLineFullCapacityEnergy,
        perLineFilterStateEnergy,
      });
    }

    return {
      totalBufferEnergy: base.totalBufferEnergy,
      totalFdnNominalWindowEnergy,
      totalFdnFullCapacityEnergy,
      totalFilterStateEnergy,
      totalTankEnergy: totalFdnNominalWindowEnergy + totalFilterStateEnergy,
      fdnEnergyWindowDefinition: 'NOMINAL_DELAY_WINDOW_M_I',
      perNode: base.perNode,
      fdnBreakdown,
    };
  }

  getMemoryStats(): ExecutorMemoryStats {
    const plan = this.plan;
    if (!plan) {
      return {
        profile: 'flexible',
        precisionPolicy: DSP_PRECISION_POLICY,
        nodeCount: 0,
        instructionCount: 0,
        signalStorageBytes: 0,
        parameterStorageBytes: 0,
        scalarStateBytes: 0,
        delayBufferBytes: 0,
        diagnosticBufferBytes: 0,
        audioFileBytes: 0,
        totalTypedArrayBytes: 0,
        bufferResizes: 0,
        allocationsDuringProcess: 0,
        perNode: [],
      };
    }

    let audioFileBytes = 0;
    for (const af of this.audioFiles.values()) {
      if (af.L) audioFileBytes += af.L.byteLength;
      if (af.R && af.R !== af.L) audioFileBytes += af.R.byteLength;
    }

    const perNode = plan.buffers.map((b) => ({
      nodeId: b.nodeId,
      nodeType: b.nodeType,
      capacitySamples: b.capacitySamples,
      allocatedBytes: b.bufferL.byteLength + b.bufferR.byteLength,
    }));

    return {
      profile: plan.memoryProfile,
      precisionPolicy: DSP_PRECISION_POLICY,
      nodeCount: plan.nodes.length,
      instructionCount: plan.instructions.length,
      signalStorageBytes: plan.signalStorageBytes,
      parameterStorageBytes: plan.parameterStorageBytes,
      scalarStateBytes: plan.scalarStateBytes,
      delayBufferBytes: plan.delayBufferBytes,
      diagnosticBufferBytes: plan.diagnosticBufferBytes,
      audioFileBytes,
      totalTypedArrayBytes: plan.totalTypedArrayBytes + audioFileBytes,
      bufferResizes: this.bufferResizeCount,
      allocationsDuringProcess: 0,
      perNode,
    };
  }

  getDiagnostics(): ExecutorDiagnostics {
    const plan = this.plan;
    const missingAudioAssetNodeIds: string[] = [];
    const nodeTelemetry: ExecutorNodeTelemetrySnapshot[] = [];

    if (plan) {
      for (let i = 0; i < plan.nodes.length; i++) {
        const n = plan.nodes[i];
        if (n.nodeType === 'audioFile' && !this.audioFiles.has(n.nodeId)) {
          missingAudioAssetNodeIds.push(n.nodeId);
        }
        const denomSamples = n.telSampleCount * Math.max(1, n.outCount);
        let perOutput: ExecutorPerOutputTelemetry[] | undefined;
        if (n.outCount > 1 && n.outTelPeak && n.outTelSumSqL && n.outTelSumSqR) {
          perOutput = [];
          for (let r = 0; r < n.outCount; r++) {
            const eL = n.outTelSumSqL[r];
            const eR = n.outTelSumSqR[r];
            const energy = 0.5 * (eL + eR);
            perOutput.push({
              outputPort: `out-${r + 1}`,
              peak: n.outTelPeak[r],
              energy,
              energyL: eL,
              energyR: eR,
              rms: n.telSampleCount > 0 ? Math.sqrt(energy / n.telSampleCount) : 0,
            });
          }
        }
        const energyGrowthDetected =
          n.telPrevWindowEnergy > 1e-12 &&
          n.telLastWindowEnergy > n.telPrevWindowEnergy * 1.05;

        let stereoFdnLines: ExecutorNodeTelemetrySnapshot['stereoFdnLines'];
        let stereoFdnMemory: ExecutorNodeTelemetrySnapshot['stereoFdnMemory'];
        if (n.stereoFdn && n.bufferIdx >= 0) {
          // M3.3.0-G: O(N) incremental Energy Flow readout (no O(sum m_i) buffer scan!)
          const sfdn = n.stereoFdn;
          const dim = sfdn.dimension;
          stereoFdnLines = [];
          for (let k = 0; k < dim; k++) {
            const cap = sfdn.lineCaps[k];
            const acc = sfdn.lineSumSq[k];
            const readAcc = sfdn.lineReadSumSq[k];
            const hasMod = sfdn.modEnabled === 1 && sfdn.modInstDelaySamples.length > k;
            stereoFdnLines.push({
              lineIndex: k,
              delaySamples: sfdn.lineDelays[k],
              delayMs: sfdn.delaysMs[k],
              capacitySamples: cap,
              monoBufferBytes: cap * 4,
              peak: sfdn.linePeak[k],
              rms: this.samplesProcessed > 0 ? Math.sqrt(acc / this.samplesProcessed) : 0,
              accumulatedEnergy: acc,
              storedBufferEnergy: sfdn.lineStoredEnergy[k],
              faultCount: sfdn.lineFaults[k],
              readSignalRms: this.samplesProcessed > 0 ? Math.sqrt(readAcc / this.samplesProcessed) : 0,
              instantaneousDelaySamples: hasMod ? sfdn.modInstDelaySamples[k] : sfdn.lineDelays[k],
              modDepthSamples: hasMod ? sfdn.modDepthCurrSamples[k] : 0,
              modActive: hasMod ? sfdn.modLineActive[k] === 1 && sfdn.modDepthCurrSamples[k] > 0 : false,
            });
          }
          stereoFdnMemory = {
            dimension: dim,
            monoDelayBytes: sfdn.monoDelayBytes,
            stereoEquivalentDelayBytes: sfdn.stereoEquivalentDelayBytes,
            savingsBytes: sfdn.savingsBytes,
            fastPath: sfdn.fastPathName,
            absorptionMode: sfdn.absorptionModeName,
            absorptionTopology: sfdn.absorptionTopologyName,
            freezeEligibility: sfdn.freezeEligibility,
            stabilityClass: sfdn.stabilityClass,
            extractionTapPosition: sfdn.extractionTapPosition,
            sigmaMaxAUpperBound: sfdn.sigmaMaxAUpperBound,
            modulationEnabled: sfdn.modEnabled === 1,
            modulationMode: sfdn.modModeName,
            modulationInterpolation: sfdn.modInterpName,
            modulationFreezePolicy: sfdn.modFreezePolicy,
            energyWindowTimeVarying: sfdn.modIsStaticFastPath === 0,
          };
        }

        nodeTelemetry.push({
          nodeId: n.nodeId,
          nodeType: n.nodeType,
          peak: n.telPeak,
          rms: denomSamples > 0 ? Math.sqrt(n.telSumSq / denomSamples) : 0,
          sampleCount: n.telSampleCount,
          outputCount: n.outCount,
          channelEnergyL: n.telSumSqL,
          channelEnergyR: n.telSumSqR,
          lastWindowEnergy: n.telLastWindowEnergy,
          prevWindowEnergy: n.telPrevWindowEnergy,
          energyGrowthDetected,
          excessiveAmplitudeCount: n.telExcessiveAmplitudeCount,
          nonFiniteCount: n.telNonFiniteCount,
          recoveryCount: n.telRecoveryCount,
          ...(perOutput ? { perOutput } : {}),
          ...(stereoFdnLines ? { stereoFdnLines, stereoFdnMemory } : {}),
        });
      }
    }

    return {
      executorVersion: GRAPH_EXECUTOR_VERSION,
      stateLayoutVersion: plan ? plan.stateLayoutVersion : EXECUTOR_STATE_LAYOUT_VERSION,
      compilerVersion: plan ? plan.ir.compilerVersion : null,
      irSchemaVersion: plan ? plan.ir.irSchemaVersion : null,
      temporalSemantics: plan ? plan.ir.temporalSemantics : 'causal_topological_v1',
      precisionPolicy: DSP_PRECISION_POLICY,
      interpolationMode: plan ? plan.interpolationMode : 'cubic',
      enableParamSmoothing: plan ? plan.enableParamSmoothing : true,
      telemetryMode: plan ? plan.telemetryMode : 'normal',
      sourceGraphSignature: plan ? plan.ir.signatures.sourceGraphSignature : null,
      compilationSignature: plan ? plan.ir.signatures.compilationSignature : null,
      scheduleSignature: plan ? plan.ir.signatures.scheduleSignature : null,
      integrityHashSha256: plan ? plan.ir.signatures.integrityHashSha256 : null,
      sampleRate: plan ? plan.sampleRate : 0,
      samplesProcessed: this.samplesProcessed,
      blocksProcessed: this.blocksProcessed,
      resetCount: this.resetCount,
      panicCount: this.panicCount,
      paramUpdateCount: this.paramUpdateCount,
      bufferResizeCount: this.bufferResizeCount,
      faults: [...this.faults],
      faultCount: this.faultCount,
      overflowCount: this.overflowCount,
      nonFiniteCount: this.nonFiniteCount,
      recoveryCount: this.recoveryCount,
      bufferLimitEvents: Array.from(this.bufferLimitMap.values()),
      missingAudioAssetNodeIds,
      scheduleDiagnostics: {
        enabled: plan ? plan.diagnosticMode : false,
        samplesVerified: this.diagSamplesVerified,
        slotReadBeforeWriteViolations: this.diagReadBeforeWriteViolations,
        slotDoubleWriteViolations: this.diagDoubleWriteViolations,
        doubleSmoothingViolations: this.diagDoubleSmoothViolations,
        bufferBoundsViolations: this.diagBufferBoundsViolations,
        violations: [...this.diagViolations],
      },
      nodeTelemetry,
    };
  }
}

export function createCausalExecutor(): CausalExecutor {
  return new CandlesCausalExecutor();
}

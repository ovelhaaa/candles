/**
 * Formal Primitive Temporal Contracts — Candles M2.1 (M2.1.1, M2.1.6 – M2.1.10)
 *
 * Audits and codifies EVERY ONE of the 29 actual DSP primitives in `src/dsp/contract/types.ts`
 * directly against the implemented sample-by-sample mathematics in `src/dsp/runtime/reverbKernel.js`.
 *
 * STRICT PRINCIPLES:
 * - NO simplistic `breaksFeedbackCycle: boolean` flag anywhere.
 * - Direct feedthrough is resolved PER INPUT PORT (including CV `param-*` ports),
 *   PER OUTPUT PORT, PER PARAMETER VALUE (e.g. allpass `gain`, pitchShift/chorus `mix`,
 *   multitap `t1..t4`/`g1..g4`, mixer `gain1..4`/`masterGain`, fdn4/fdn8 `matrix`/`decay`,
 *   math `expression`), AND PER BYPASS STATE.
 * - State reads (`READ_STATE`) are separated from state writes (`WRITE_STATE`) ONLY
 *   where the mathematical equation genuinely reads from `z^-1` or older history before
 *   depending on `x[n]`.
 * - CV dependencies on delay time / modulation ports (`in-2`, `param-delayMs`, `param-t1..t4`)
 *   are modeled as INSTANTANEOUS inputs to `READ_STATE`, so CV feedback loops into delay time
 *   are accurately caught as algebraic cycles!
 *
 * ZERO React/UI dependencies.
 */

import {
  DspEdge,
  DspNode,
  DspNodeType,
  DspParameterValue,
} from '../../contract/types';
import { PRIMITIVE_SPECS } from '../../contract/primitives';
import {
  CausalityAssumption,
  ChannelCouplingMode,
  DirectFeedthroughStatus,
  NodeCategory,
  NodeTemporalResolution,
  ParameterMutabilitySpec,
  ParameterUpdateAction,
  ResolvedFeedthroughPair,
} from './irTypes';

export interface PrimitiveTemporalContract {
  nodeType: DspNodeType;
  category: NodeCategory;
  loweringSupported: boolean;
  signalInputPorts: string[];
  signalOutputPorts: string[];
  cvControllableParams: string[];
  primaryFeedthroughClass: DirectFeedthroughStatus;
  bypassBehavior: 'passthrough_in_to_out' | 'passthrough_multiport_diagonal' | 'sum_all_inputs' | 'zero_output' | 'ignored_io';
  channelCoupling: ChannelCouplingMode;
  isStateful: boolean;
  supportsStateSplit: boolean;
  usesCircularBuffer: boolean;
  parameters: ParameterMutabilitySpec[];
  mathematicalJustification: string;
}

function getScalar(params: Record<string, DspParameterValue>, name: string, fallback: number): number {
  const entry = params[name];
  if (entry && entry.kind === 'scalar' && Number.isFinite(entry.value)) {
    return entry.value;
  }
  return fallback;
}

function getString(params: Record<string, DspParameterValue>, name: string, fallback: string): string {
  const entry = params[name];
  if (entry && entry.kind === 'expression' && typeof entry.value === 'string') {
    return entry.value;
  }
  return fallback;
}

function getMatrix(params: Record<string, DspParameterValue>, size: number): number[][] | null {
  const entry = params.matrix;
  if (!entry || entry.kind !== 'matrix' || !Array.isArray(entry.value) || entry.value.length !== size) {
    return null;
  }
  for (let r = 0; r < size; r++) {
    if (!Array.isArray(entry.value[r]) || entry.value[r].length !== size) return null;
  }
  return entry.value;
}

function connectedCvParamsForNode(nodeId: string, edges: DspEdge[]): Set<string> {
  const set = new Set<string>();
  for (const e of edges) {
    if (e.targetNodeId === nodeId && e.targetPortId.startsWith('param-')) {
      set.add(e.targetPortId.slice('param-'.length));
    }
  }
  return set;
}

function extractMathVariables(expr: string): { valid: boolean; vars: Set<string> } {
  const vars = new Set<string>();
  const trimmed = expr.trim();
  if (!trimmed) return { valid: false, vars };
  const fnNames = new Set([
    'sin', 'cos', 'tan', 'abs', 'min', 'max', 'pow', 'sqrt', 'exp', 'log',
    'tanh', 'floor', 'ceil', 'round', 'clamp', 'sign', 'pi', 'e',
  ]);
  const tokens = trimmed.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
  for (const tok of tokens) {
    const lower = tok.toLowerCase();
    if (lower === 'a' || lower === 'b' || lower === 'c' || lower === 'd') {
      vars.add(lower);
    } else if (!fnNames.has(lower)) {
      return { valid: false, vars: new Set(['a', 'b', 'c', 'd']) };
    }
  }
  return { valid: true, vars };
}

function pSpec(
  name: string,
  mutability: 'structural' | 'runtime_mutable' | 'conditional',
  canAffectDirectFeedthrough: boolean,
  canAffectBufferCapacity: boolean,
  canAffectRoutingOrTopology: boolean,
  conditionNote?: string,
): ParameterMutabilitySpec {
  return {
    name,
    mutability,
    canAffectDirectFeedthrough,
    canAffectBufferCapacity,
    canAffectRoutingOrTopology,
    ...(conditionNote ? { conditionNote } : {}),
  };
}

export const PRIMITIVE_TEMPORAL_CONTRACTS: Record<DspNodeType, PrimitiveTemporalContract> = {
  audioIn: {
    nodeType: 'audioIn',
    category: 'io_source',
    loweringSupported: true,
    signalInputPorts: [],
    signalOutputPorts: ['out'],
    cvControllableParams: [],
    primaryFeedthroughClass: 'never',
    bypassBehavior: 'ignored_io',
    channelCoupling: 'independent_lr',
    isStateful: false,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [],
    mathematicalJustification: 'Host input source y[n] = host_in[n]. No incoming graph edges.',
  },
  audioOut: {
    nodeType: 'audioOut',
    category: 'io_sink',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: [],
    cvControllableParams: ['gain'],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'ignored_io',
    channelCoupling: 'independent_lr',
    isStateful: false,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'gain', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'limiter', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: 'Host output sink host_out[n] = limit(in[n] * gain). Consumes in and param-gain instantaneously.',
  },
  audioFile: {
    nodeType: 'audioFile',
    category: 'io_source',
    loweringSupported: true,
    signalInputPorts: [],
    signalOutputPorts: ['out'],
    cvControllableParams: [],
    primaryFeedthroughClass: 'never',
    bypassBehavior: 'ignored_io',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'fileName', mutability: 'structural', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: true, conditionNote: 'External audio file reference.' },
    ],
    mathematicalJustification: 'Autonomous looping audio buffer source y[n] = file[ptr++]. Requires external binary payload.',
  },
  delay: {
    nodeType: 'delay',
    category: 'delay_stateful',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['delayMs', 'feedback'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: true,
    usesCircularBuffer: true,
    parameters: [
      { name: 'delayMs', mutability: 'conditional', canAffectDirectFeedthrough: false, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Always clamped >= 1 sample; increasing beyond allocated capacity requires buffer resize outside processBlock.' },
      { name: 'feedback', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: 'Active: y[n] = read(buf, ptr, max(1, d(n))) before buf[ptr] = x[n] + fb*y[n]. No direct feedthrough in-1->out when active; in-2 and param-delayMs feed READ_STATE instantaneously; bypassed creates direct feedthrough in-1->out.',
  },
  modDelay: {
    nodeType: 'modDelay',
    category: 'delay_stateful',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['delayMs', 'feedback'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: true,
    usesCircularBuffer: true,
    parameters: [
      { name: 'delayMs', mutability: 'conditional', canAffectDirectFeedthrough: false, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Clamped >= 1 sample; capacity expansion requires resize/recompile.' },
      { name: 'feedback', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: 'Identical read-before-write circular buffer semantics to delay with modulation input in-2. in-1->out has no direct feedthrough when active; in-2 and param-delayMs instantaneously affect y[n].',
  },
  allpass: {
    nodeType: 'allpass',
    category: 'delay_stateful',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['delayMs', 'gain'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: true,
    usesCircularBuffer: true,
    parameters: [
      { name: 'delayMs', mutability: 'conditional', canAffectDirectFeedthrough: false, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Clamped >= 1 sample; capacity expansion requires resize.' },
      { name: 'gain', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false, conditionNote: 'Zero-crossing g === 0 vs g !== 0 changes direct feedthrough in-1 -> out!' },
    ],
    mathematicalJustification: 'Canonical Schroeder allpass: v[n]=x[n]+g*d[n], y[n]=-g*v[n]+d[n] = -g*x[n]+(1-g^2)*d[n]. Direct feedthrough in-1->out exists whenever bypassed, g !== 0, or param-gain has CV. Only when active, g === 0, and no gain CV does it degenerate to a pure delay line.',
  },
  comb: {
    nodeType: 'comb',
    category: 'delay_stateful',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['delayMs', 'feedback', 'damping'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: true,
    usesCircularBuffer: true,
    parameters: [
      { name: 'delayMs', mutability: 'conditional', canAffectDirectFeedthrough: false, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Clamped >= 1 sample; capacity expansion requires resize.' },
      { name: 'feedback', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'damping', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: 'Active: y[n] = read(buf, ptr, max(1, d(n))); lastOut = (1-damp)*y[n] + damp*lastOut; buf[ptr] = x[n] + fb*lastOut. No direct feedthrough in-1->out when active; in-2 and param-delayMs instantaneously feed READ_STATE; damping/feedback only affect WRITE_STATE.',
  },
  multitap: {
    nodeType: 'multitap',
    category: 'delay_stateful',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['t1', 'g1', 't2', 'g2', 't3', 'g3', 't4', 'g4'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: true,
    usesCircularBuffer: true,
    parameters: [
      { name: 't1', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Write-before-read kernel allows d < 1 sample to blend x[n] into out.' },
      { name: 'g1', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Zero vs non-zero tap gain activates/deactivates tap t1.' },
      { name: 't2', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Write-before-read kernel allows d < 1 sample to blend x[n] into out.' },
      { name: 'g2', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Zero vs non-zero tap gain activates/deactivates tap t2.' },
      { name: 't3', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Write-before-read kernel allows d < 1 sample to blend x[n] into out.' },
      { name: 'g3', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Zero vs non-zero tap gain activates/deactivates tap t3.' },
      { name: 't4', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Write-before-read kernel allows d < 1 sample to blend x[n] into out.' },
      { name: 'g4', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Zero vs non-zero tap gain activates/deactivates tap t4.' },
    ],
    mathematicalJustification: 'Kernel writes buf[ptr]=x[n] then reads up to 4 taps with clamp(t_k*srMs, 0, maxD). Direct feedthrough in->out exists if bypassed OR any active tap (g_k != 0 or CV on g_k) has t_k*srMs < 1.0 or CV on t_k. Otherwise strictly delayed >= 1 sample.',
  },
  pitchShift: {
    nodeType: 'pitchShift',
    category: 'delay_stateful',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['semitones', 'windowMs', 'mix'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: true,
    usesCircularBuffer: true,
    parameters: [
      { name: 'semitones', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'windowMs', mutability: 'conditional', canAffectDirectFeedthrough: false, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Increasing windowMs beyond allocated buffer requires resize.' },
      { name: 'mix', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false, conditionNote: 'mix < 1.0 introduces instantaneous dry feedthrough x[n]*(1-mix); mix === 1.0 (no CV) is strictly >= 1 sample delayed.' },
    ],
    mathematicalJustification: 'Reads dual granular taps at d1,d2 >= 1.0 sample BEFORE buf[ptr]=x[n], then blends y[n] = (1-mix)*x[n] + mix*wet[n]. No direct feedthrough in->out iff active, mix >= 1.0, and no param-mix CV.',
  },
  chorus: {
    nodeType: 'chorus',
    category: 'modulation_stateful',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['rate', 'depth', 'mix'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: true,
    usesCircularBuffer: true,
    parameters: [
      { name: 'rate', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'depth', mutability: 'conditional', canAffectDirectFeedthrough: false, canAffectBufferCapacity: true, canAffectRoutingOrTopology: false, conditionNote: 'Clamped <= 19.5ms around 20ms base delay (>= 0.5ms delay); increasing depth may resize buffer.' },
      { name: 'mix', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false, conditionNote: 'mix < 1.0 introduces instantaneous dry feedthrough x[n]*(1-mix); mix === 1.0 (no CV) reads strictly >= 0.5ms history.' },
    ],
    mathematicalJustification: 'Modulates around 20ms base delay with depth <= 19.5ms (>= 0.5ms >= 4 samples at sr>=8kHz), then blends y[n]=(1-mix)*x[n]+mix*wet[n]. Direct feedthrough in->out exists whenever bypassed, mix < 1.0, or param-mix CV is connected.',
  },
  lpf: {
    nodeType: 'lpf',
    category: 'filter_stateful',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['cutoff'],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'cutoff', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: '1-pole LPF: y[n] = z1 + alpha*(x[n] - z1) with alpha > 0 (cutoff >= 10Hz). Instantaneous direct feedthrough on in-1, in-2, param-cutoff.',
  },
  hpf: {
    nodeType: 'hpf',
    category: 'filter_stateful',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['cutoff'],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'cutoff', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: '1-pole HPF: y[n] = alpha*(z1 + x[n] - x[n-1]) with alpha > 0. Instantaneous direct feedthrough on in-1, in-2, param-cutoff.',
  },
  damping: {
    nodeType: 'damping',
    category: 'filter_stateful',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['cutoff'],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'cutoff', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'filterType', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: '1-pole LP/HP loop absorber: both modes have non-zero instantaneous x[n] coefficient alpha > 0. Cannot break algebraic cycles.',
  },
  biquad: {
    nodeType: 'biquad',
    category: 'filter_stateful',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['freq', 'q', 'gain'],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'filterType', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'freq', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'q', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'gain', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: 'Direct Form I biquad: y[n] = b0*x[n] + b1*x[n-1] + b2*x[n-2] - a1*y[n-1] - a2*y[n-2]. b0 != 0 across all 7 RBJ filter types -> always direct feedthrough.',
  },
  phaser: {
    nodeType: 'phaser',
    category: 'modulation_stateful',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['rate', 'depth', 'feedback', 'mix'],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'rate', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'depth', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'feedback', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'mix', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: '4 cascaded 1st-order allpass stages (o = a1*(val - a1*z) + z) + dry/wet mix. Both wet (a1^4 * x[n]) and dry ((1-mix)*x[n]) carry instantaneous x[n] feedthrough.',
  },
  tremolo: {
    nodeType: 'tremolo',
    category: 'modulation_stateful',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['rate', 'depth', 'stereoPhase'],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'rate', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'depth', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'stereoPhase', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: 'Time-varying amplitude multiplier y[n] = x[n] * (1 - depth*(1 - lfo[n])). Always instantaneous direct feedthrough.',
  },
  fdn4: {
    nodeType: 'fdn4',
    category: 'matrix_memoryless',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2', 'in-3', 'in-4'],
    signalOutputPorts: ['out-1', 'out-2', 'out-3', 'out-4'],
    cvControllableParams: ['decay'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'passthrough_multiport_diagonal',
    channelCoupling: 'independent_lr',
    isStateful: false,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'decay', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false, conditionNote: 'decay === 0 (without CV) zeroes matrix outputs; non-zero decay couples active matrix entries.' },
      { name: 'matrix', mutability: 'structural', canAffectDirectFeedthrough: true, canAffectBufferCapacity: false, canAffectRoutingOrTopology: true, conditionNote: 'Sparsity pattern M[i][j] != 0 directly determines per-port feedthrough in-j -> out-i.' },
    ],
    mathematicalJustification: 'Memoryless 4x4 linear matrix y_i[n] = decay * sum_j M[i][j] * x_j[n]. Direct feedthrough in-j -> out-i iff (bypassed && i===j) OR (active && M[i][j] !== 0 && (decay !== 0 || cvDecay)).',
  },
  fdn8: {
    nodeType: 'fdn8',
    category: 'matrix_memoryless',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2', 'in-3', 'in-4', 'in-5', 'in-6', 'in-7', 'in-8'],
    signalOutputPorts: ['out-1', 'out-2', 'out-3', 'out-4', 'out-5', 'out-6', 'out-7', 'out-8'],
    cvControllableParams: ['decay'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'passthrough_multiport_diagonal',
    channelCoupling: 'independent_lr',
    isStateful: false,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'decay', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false, conditionNote: 'decay === 0 (without CV) zeroes matrix outputs; non-zero decay couples active matrix entries.' },
      { name: 'matrix', mutability: 'structural', canAffectDirectFeedthrough: true, canAffectBufferCapacity: false, canAffectRoutingOrTopology: true, conditionNote: 'Sparsity pattern M[i][j] != 0 directly determines per-port feedthrough in-j -> out-i.' },
    ],
    mathematicalJustification: 'Memoryless 8x8 linear matrix y_i[n] = decay * sum_j M[i][j] * x_j[n]. Direct feedthrough in-j -> out-i iff (bypassed && i===j) OR (active && M[i][j] !== 0 && (decay !== 0 || cvDecay)).',
  },
  mixer: {
    nodeType: 'mixer',
    category: 'mixing_memoryless',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2', 'in-3', 'in-4'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['gain1', 'gain2', 'gain3', 'gain4', 'masterGain'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'sum_all_inputs',
    channelCoupling: 'independent_lr',
    isStateful: false,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'gain1', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false, conditionNote: 'gain1 === 0 (without CV) disconnects in-1 feedthrough.' },
      { name: 'gain2', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false, conditionNote: 'gain2 === 0 (without CV) disconnects in-2 feedthrough.' },
      { name: 'gain3', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false, conditionNote: 'gain3 === 0 (without CV) disconnects in-3 feedthrough.' },
      { name: 'gain4', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false, conditionNote: 'gain4 === 0 (without CV) disconnects in-4 feedthrough.' },
      { name: 'masterGain', mutability: 'conditional', canAffectDirectFeedthrough: true, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false, conditionNote: 'masterGain === 0 (without CV) zeroes all outputs.' },
    ],
    mathematicalJustification: 'Memoryless weighted sum y[n] = masterGain * sum(gain_k * in_k[n]). Direct feedthrough in-k->out iff bypassed OR ((gain_k !== 0 || cvGain_k) && (masterGain !== 0 || cvMasterGain)).',
  },
  clamp: {
    nodeType: 'clamp',
    category: 'nonlinear_stateful',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['threshold', 'drive'],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'coupled_stereo',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'mode', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'threshold', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'drive', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: 'Hard clip (mode 0), tanh saturator (mode 1), or stereo-linked 4:1 feed-forward compressor (mode 2). All modes compute y[n] directly from driven x[n] (mode 2 also updates stereo-linked env from max(|xL|,|xR|) before scaling).',
  },
  envelope: {
    nodeType: 'envelope',
    category: 'nonlinear_stateful',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['attack', 'release'],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'zero_output',
    channelCoupling: 'mono_broadcast',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'attack', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'release', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: 'Active: env[n] = coeff*env[n-1] + (1-coeff)*|0.5*(xL+xR)|, y[n]=env[n] with 1-coeff > 0 -> instantaneous direct feedthrough in->out. Bypassed -> outputs 0 (no feedthrough).',
  },
  stereoWidth: {
    nodeType: 'stereoWidth',
    category: 'mixing_memoryless',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['width'],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'coupled_stereo',
    isStateful: false,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'width', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: 'Mid/Side memoryless transform yL = M + width*S, yR = M - width*S. Always couples L and R instantaneously.',
  },
  panner: {
    nodeType: 'panner',
    category: 'mixing_memoryless',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['pan'],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'coupled_stereo',
    isStateful: false,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'pan', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: 'Constant-power panner sums (xL+xR)*0.5*sqrt(2) and projects via cos/sin(angle(pan+in2)). Always instantaneous direct feedthrough on in-1, in-2, param-pan.',
  },
  lfo: {
    nodeType: 'lfo',
    category: 'control_source',
    loweringSupported: true,
    signalInputPorts: [],
    signalOutputPorts: ['out'],
    cvControllableParams: ['rate', 'depth'],
    primaryFeedthroughClass: 'never',
    bypassBehavior: 'zero_output',
    channelCoupling: 'mono_broadcast',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'rate', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'depth', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: 'Autonomous oscillator: phase += (rate+cvRate)/sr; y[n] = sin(2*pi*phase)*(depth+cvDepth). No audio input; param-rate and param-depth instantaneously affect y[n] when active.',
  },
  knob: {
    nodeType: 'knob',
    category: 'control_source',
    loweringSupported: true,
    signalInputPorts: [],
    signalOutputPorts: ['out'],
    cvControllableParams: ['value', 'minVal', 'maxVal'],
    primaryFeedthroughClass: 'never',
    bypassBehavior: 'zero_output',
    channelCoupling: 'mono_broadcast',
    isStateful: false,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'value', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'minVal', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
      { name: 'maxVal', mutability: 'runtime_mutable', canAffectDirectFeedthrough: false, canAffectBufferCapacity: false, canAffectRoutingOrTopology: false },
    ],
    mathematicalJustification: 'Memoryless CV source y[n] = min + val*(max - min). param-value/minVal/maxVal instantaneously affect y[n] when active; bypassed outputs 0.',
  },
  math: {
    nodeType: 'math',
    category: 'control_math',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2', 'in-3', 'in-4'],
    signalOutputPorts: ['out'],
    cvControllableParams: [],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'zero_output',
    channelCoupling: 'mono_broadcast',
    isStateful: false,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      { name: 'expression', mutability: 'structural', canAffectDirectFeedthrough: true, canAffectBufferCapacity: false, canAffectRoutingOrTopology: true, conditionNote: 'AST variable references (a,b,c,d) determine which input ports have direct feedthrough.' },
    ],
    mathematicalJustification: 'Evaluates safe math AST over (a=in-1.L, b=in-2.L, c=in-3.L, d=in-4.L). Active: direct feedthrough on port k iff its variable is referenced in the expression (conservative all-4 if unparseable). Bypassed: outputs 0.',
  },
  oscilloscope: {
    nodeType: 'oscilloscope',
    category: 'diagnostic_probe',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: [],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [],
    mathematicalJustification: 'Diagnostic pass-through probe y[n] = x[n] with ring-buffer side effect. Always instantaneous direct feedthrough.',
  },
  spectrum: {
    nodeType: 'spectrum',
    category: 'diagnostic_probe',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: [],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [],
    mathematicalJustification: 'Diagnostic pass-through probe y[n] = x[n] with ring-buffer side effect. Always instantaneous direct feedthrough.',
  },
  latency: {
    nodeType: 'latency',
    category: 'diagnostic_probe',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: [],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [],
    mathematicalJustification: 'Diagnostic ping/return probe y[n] = x[n] (except single-sample ping override). Always instantaneous direct feedthrough.',
  },
  diffuserBank: {
    nodeType: 'diffuserBank',
    category: 'delay_stateful',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['gain'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: true,
    parameters: [
      pSpec('stages', 'structural', false, true, true, 'Stage count determines internal delay layout'),
      pSpec('strategy', 'structural', false, true, true, 'Distribution strategy determines stage lengths'),
      pSpec('minDelayMs', 'structural', false, true, false, 'Minimum delay determines stage buffer lengths'),
      pSpec('maxDelayMs', 'structural', false, true, false, 'Maximum delay determines stage buffer lengths'),
      pSpec('gain', 'conditional', true, false, false, 'gain === 0 has zero feedthrough; gain !== 0 preserves direct feedthrough (-1)^K * prod(g_k) * x[n]'),
      pSpec('pattern', 'structural', false, false, false, 'Coefficient sign/taper pattern'),
      pSpec('seed', 'structural', false, true, false, 'PRNG seed for delay distribution'),
      pSpec('stereoSpread', 'structural', false, true, false, 'L/R decorrelated delay spread'),
    ],
    mathematicalJustification: 'Causal K-stage Schroeder all-pass bank (2..8 stages). Preserves instantaneous direct feedthrough (-1)^K * prod(g_k) * x[n] whenever gain != 0; never breaks algebraic cycles when active with non-zero gain.',
  },
  nestedAllpass: {
    nodeType: 'nestedAllpass',
    category: 'delay_stateful',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['outerGain', 'midGain', 'innerGain'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: true,
    parameters: [
      pSpec('levels', 'structural', false, true, true, 'Nesting depth (2 or 3) determines buffer allocation'),
      pSpec('outerDelayMs', 'structural', false, true, false, 'Outer loop delay (>=1 sample guarantees internal causality)'),
      pSpec('outerGain', 'conditional', true, false, false, 'outerGain !== 0 preserves direct feedthrough -g_out * x[n]'),
      pSpec('midDelayMs', 'structural', false, true, false, 'Middle level delay (3-level mode)'),
      pSpec('midGain', 'runtime_mutable', false, false, false, 'Middle nested all-pass gain'),
      pSpec('innerDelayMs', 'structural', false, true, false, 'Inner nested delay'),
      pSpec('innerGain', 'runtime_mutable', false, false, false, 'Inner nested all-pass gain'),
    ],
    mathematicalJustification: 'Strictly causal Gardner-form 2/3-level nested all-pass: u_out[n] = v_out[n - D_out] -> A_inner -> y[n] = -g_out*x[n] + (1-g_out^2)*a_out[n]. Internally causal (D_out >= 1), preserves external direct feedthrough whenever outerGain != 0.',
  },
  modAllpass: {
    nodeType: 'modAllpass',
    category: 'modulation_stateful',
    loweringSupported: true,
    signalInputPorts: ['in-1', 'in-2'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['delayMs', 'gain', 'modRateHz', 'modDepthMs'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'independent_lr',
    isStateful: true,
    supportsStateSplit: false,
    usesCircularBuffer: true,
    parameters: [
      pSpec('delayMs', 'conditional', false, true, false, 'Base delay affects circular buffer headroom'),
      pSpec('gain', 'conditional', true, false, false, 'gain !== 0 preserves direct feedthrough -g * x[n]'),
      pSpec('modRateHz', 'runtime_mutable', false, false, false, 'Internal stereo LFO rate'),
      pSpec('modDepthMs', 'conditional', false, true, false, 'Modulation excursion affects required buffer headroom'),
      pSpec('stereoPhaseDeg', 'runtime_mutable', false, false, false, 'R-channel LFO phase offset in degrees'),
      pSpec('interpMode', 'runtime_mutable', false, false, false, '0=linear, 1=cubic fractional delay interpolation'),
    ],
    mathematicalJustification: 'Time-varying (LTV) modulated Schroeder all-pass with internal stereo-offset LFO and optional external in-2 modulation. Preserves instantaneous direct feedthrough -g*x[n] whenever gain != 0.',
  },
  stereoRotate: {
    nodeType: 'stereoRotate',
    category: 'matrix_memoryless',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['angleDeg'],
    primaryFeedthroughClass: 'always',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'coupled_stereo',
    isStateful: false,
    supportsStateSplit: false,
    usesCircularBuffer: false,
    parameters: [
      pSpec('angleDeg', 'runtime_mutable', false, false, false, 'Orthogonal 2x2 Givens rotation angle in degrees'),
    ],
    mathematicalJustification: 'Memoryless lossless 2x2 orthogonal rotation: yL = cos(theta)*xL - sin(theta)*xR, yR = sin(theta)*xL + cos(theta)*xR. Always coupled_stereo direct feedthrough.',
  },
  stereoFdn: {
    nodeType: 'stereoFdn',
    category: 'delay_stateful',
    loweringSupported: true,
    signalInputPorts: ['in'],
    signalOutputPorts: ['out'],
    cvControllableParams: ['feedbackGain', 'damping', 'dryMix', 'wetMix'],
    primaryFeedthroughClass: 'conditional',
    bypassBehavior: 'passthrough_in_to_out',
    channelCoupling: 'coupled_stereo',
    isStateful: true,
    supportsStateSplit: true,
    usesCircularBuffer: true,
    parameters: [
      pSpec('dimension', 'structural', false, true, true, 'FDN order N in {2,4,8} determines mono delay count and matrix sizes'),
      pSpec('matrixFamily', 'structural', false, false, true, 'Feedback matrix family selects fast path and coefficients'),
      pSpec('sparseMode', 'structural', false, false, true, 'Sparse orthogonal sub-structure'),
      pSpec('injectionFamily', 'structural', false, false, true, 'Rectangular B (N x 2) injection family'),
      pSpec('extractionFamily', 'structural', false, false, true, 'Rectangular C (2 x N) extraction family'),
      pSpec('coupling', 'structural', false, false, true, 'Coupling policy between B and C'),
      pSpec('delayStrategy', 'structural', false, true, true, 'Mono delay length distribution strategy'),
      pSpec('minDelayMs', 'structural', false, true, false, 'Minimum mono delay length affects buffer allocation'),
      pSpec('maxDelayMs', 'structural', false, true, false, 'Maximum mono delay length affects buffer allocation'),
      pSpec('feedbackGain', 'runtime_mutable', false, false, false, 'Uniform loop feedback scalar gain g_i'),
      pSpec('damping', 'runtime_mutable', false, false, false, 'Uniform 1-pole loop damping coefficient d_i'),
      pSpec('dryMix', 'conditional', true, false, false, 'dryMix === 0 (and zero D) yields strictly delayed output (zero feedthrough); dryMix !== 0 introduces direct D*x[n] feedthrough'),
      pSpec('wetMix', 'runtime_mutable', false, false, false, 'Wet extraction output gain'),
      pSpec('freeze', 'runtime_mutable', false, false, false, 'Lossless freeze toggle (g=1, d=0, input injection muted)'),
      pSpec('seed', 'structural', false, true, false, 'Deterministic seed for delay distribution and matrices'),
      pSpec('matrixA', 'structural', false, false, true, 'Custom feedback matrix A (N x N), preserved verbatim'),
      pSpec('matrixB', 'structural', false, false, true, 'Custom injection matrix B (N x 2), preserved verbatim'),
      pSpec('matrixC', 'structural', false, false, true, 'Custom extraction matrix C (2 x N), preserved verbatim'),
      pSpec('matrixD', 'structural', true, false, true, 'Custom direct matrix D (2 x 2), preserved verbatim'),
      pSpec('customDelaysMs', 'structural', false, true, true, 'Explicit per-line delay lengths in ms (strict length N); requires recompile'),
      pSpec('sizeScale', 'structural', false, true, true, 'Uniform delay-length scale factor; requires recompile'),
      pSpec('absorptionMode', 'structural', false, false, true, 'Internal loop absorption mode (0=legacy, 1=broadband, 2=dualBand, 3=threeBand); requires recompile'),
      pSpec('absorptionTopology', 'structural', false, false, true, 'Per-line absorption filter topology (0=firstOrderShelf, 1=biquadShelf, 2=onePole); requires recompile'),
      pSpec('rt60Sec', 'runtime_mutable', false, false, false, 'Target broadband / mid-band RT60 in seconds (hot-update with dissipation-rate smoothing)'),
      pSpec('hfDecayRatio', 'runtime_mutable', false, false, false, 'HF decay ratio T60_HF / T60_MID (hot-update)'),
      pSpec('lfDecayRatio', 'runtime_mutable', false, false, false, 'LF decay ratio T60_LF / T60_MID (hot-update)'),
      pSpec('lfCrossoverHz', 'runtime_mutable', false, false, false, 'LF crossover frequency in Hz (hot-update)'),
      pSpec('hfCrossoverHz', 'runtime_mutable', false, false, false, 'HF crossover frequency in Hz (hot-update)'),
      pSpec('modulationEnabled', 'structural', false, true, true, 'Enable internal per-line delay modulation (0=Off bit-exact static, 1=On); requires recompile'),
      pSpec('modulationMode', 'structural', false, true, true, 'Modulation generator mode (0=none, 1=sine, 2=multiRateSine, 3=smoothRandom); requires recompile'),
      pSpec('modDepthMs', 'runtime_mutable', false, true, false, 'Peak per-line delay modulation depth in ms (hot-update within pre-allocated headroom)'),
      pSpec('modRateHz', 'runtime_mutable', false, false, false, 'Base modulation rate in Hz (hot-update preserving phase)'),
      pSpec('modRateSpread', 'runtime_mutable', false, false, false, 'Incommensurate rate spread ratio across lines (hot-update)'),
      pSpec('modPhaseMode', 'structural', false, false, true, 'Multi-line phase distribution mode; requires reset/recompile'),
      pSpec('modSeed', 'structural', false, false, true, 'Deterministic PRNG / phase seed; requires reset/recompile'),
      pSpec('modInterpolation', 'structural', false, true, true, 'Fractional delay interpolator (0=integer, 1=linear, 2=cubic, 3=allpassExperimental); requires recompile'),
      pSpec('modulationSafetyPolicy', 'structural', false, true, true, 'Modulation headroom and safety policy; requires recompile'),
      pSpec('modLineMask', 'structural', false, true, true, 'Bitmask for selective per-line modulation (0=all lines); requires recompile'),
      pSpec('modSmoothCurve', 'structural', false, false, true, 'Smooth random transition easing curve; requires recompile'),
      pSpec('perLineDepthMs', 'structural', false, true, true, 'Optional explicit per-line depth overrides in ms (length N); requires recompile'),
      pSpec('perLineRateHz', 'structural', false, false, true, 'Optional explicit per-line rate overrides in Hz (length N); requires recompile'),
      pSpec('perLinePhaseNorm', 'structural', false, false, true, 'Optional explicit per-line initial phase overrides in [0,1) (length N); requires recompile'),
      pSpec('perLineSeeds', 'structural', false, false, true, 'Optional explicit per-line PRNG seed overrides (length N); requires recompile'),
    ],
    mathematicalJustification: 'Causal True Stereo FDN with N mono internal delay lines (N in {2,4,8}, m_i >= 8 >= 1), rectangular injection B (N x 2), extraction C (2 x N), feedback A (N x N), optional per-line causal absorption filter H_i(z) inside feedback loop, and optional direct matrix D (2 x 2). When dryMix === 0 and D === 0 (and no dryMix CV), supports strictly causal READ_STATE / WRITE_STATE split with zero direct feedthrough.',
  },
};

export function getPrimitiveContract(nodeType: string): PrimitiveTemporalContract | null {
  if (Object.prototype.hasOwnProperty.call(PRIMITIVE_TEMPORAL_CONTRACTS, nodeType)) {
    return PRIMITIVE_TEMPORAL_CONTRACTS[nodeType as DspNodeType];
  }
  return null;
}

export function getAllPrimitiveContracts(): PrimitiveTemporalContract[] {
  return (Object.keys(PRIMITIVE_SPECS) as DspNodeType[]).map((t) => PRIMITIVE_TEMPORAL_CONTRACTS[t]);
}

export interface ResolveTemporalOptions {
  /**
   * Strategy A (M2.2.0-D): Conservatively keep direct feedthrough for runtime-mutable/smoothed
   * conditional parameters so hot parameter updates and smoothing tails cannot violate the schedule.
   */
  conservativeCausality?: boolean;
}

export function resolveNodeTemporalBehavior(
  node: DspNode,
  edges: DspEdge[],
  sampleRate: number,
  options: ResolveTemporalOptions = {},
): NodeTemporalResolution {
  const contract = getPrimitiveContract(node.type);
  if (!contract) {
    throw new Error(`UNKNOWN_TEMPORAL_DEPENDENCY: No primitive contract for node type "${String(node.type)}".`);
  }

  const conservative = Boolean(options.conservativeCausality);
  const bypassed =
    Boolean(node.bypassed) &&
    node.type !== 'audioIn' &&
    node.type !== 'audioOut' &&
    node.type !== 'audioFile';
  const cvSet = connectedCvParamsForNode(node.id, edges);
  const feedthroughPairs: ResolvedFeedthroughPair[] = [];
  const causalityAssumptions: CausalityAssumption[] = [];
  const notes: string[] = [];

  let supportsStateSplit = false;
  let minIntrinsicDelaySamples = 0;
  let bypassIntroducedDirectFeedthrough = false;
  let readStateInputPorts: string[] = [];
  let computeInputPorts: string[] = [];
  let writeStateInputPorts: string[] = [];
  let readStateParams: string[] = [];
  let computeParams: string[] = [];
  let writeStateParams: string[] = [];
  const primaryOutputPorts = [...contract.signalOutputPorts];
  const allContractParamNames = contract.parameters.map((p) => p.name);

  const srMs = sampleRate * 0.001;

  const addCvPairs = (paramNames: string[], hasFt: boolean, reason: string, isConditional = false) => {
    for (const pName of paramNames) {
      for (const outPort of contract.signalOutputPorts) {
        feedthroughPairs.push({
          inputPortId: `param-${pName}`,
          outputPortId: outPort,
          isControlParam: true,
          hasDirectFeedthrough: hasFt,
          channelCoupling: 'control_scalar',
          reason,
          isConditional,
        });
      }
      if (contract.signalOutputPorts.length === 0) {
        feedthroughPairs.push({
          inputPortId: `param-${pName}`,
          outputPortId: '__sink__',
          isControlParam: true,
          hasDirectFeedthrough: hasFt,
          channelCoupling: 'control_scalar',
          reason,
          isConditional,
        });
      }
    }
  };

  if (bypassed) {
    if (contract.bypassBehavior === 'passthrough_in_to_out') {
      const primaryIn = contract.signalInputPorts[0];
      if (primaryIn) {
        feedthroughPairs.push({
          inputPortId: primaryIn,
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: true,
          channelCoupling: 'independent_lr',
          reason: `Bypassed ${node.type} passes ${primaryIn} directly to out with 0-sample delay.`,
          isConditional: true,
        });
      }
      for (let i = 1; i < contract.signalInputPorts.length; i++) {
        feedthroughPairs.push({
          inputPortId: contract.signalInputPorts[i],
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: false,
          channelCoupling: 'independent_lr',
          reason: `Bypassed ${node.type} ignores auxiliary input ${contract.signalInputPorts[i]}.`,
          isConditional: true,
        });
      }
      addCvPairs(contract.cvControllableParams, false, `Bypassed ${node.type} ignores CV parameter ports.`, true);
      computeInputPorts = primaryIn ? [primaryIn] : [];

      if (
        node.type === 'delay' ||
        node.type === 'modDelay' ||
        node.type === 'comb' ||
        node.type === 'allpass' ||
        node.type === 'multitap' ||
        node.type === 'pitchShift' ||
        node.type === 'chorus'
      ) {
        bypassIntroducedDirectFeedthrough = true;
        notes.push(`Node ${node.id} (${node.type}) is bypassed: direct feedthrough is active (0-sample delay) and CANNOT break feedback loops.`);
      }
    } else if (contract.bypassBehavior === 'passthrough_multiport_diagonal') {
      const sz = node.type === 'fdn8' ? 8 : 4;
      for (let i = 1; i <= sz; i++) {
        for (let j = 1; j <= sz; j++) {
          feedthroughPairs.push({
            inputPortId: `in-${j}`,
            outputPortId: `out-${i}`,
            isControlParam: false,
            hasDirectFeedthrough: i === j,
            channelCoupling: 'independent_lr',
            reason: i === j ? `Bypassed ${node.type} passes in-${j} directly to out-${i}.` : `Bypassed ${node.type} decouples off-diagonal in-${j} -> out-${i}.`,
            isConditional: true,
          });
        }
      }
      addCvPairs(contract.cvControllableParams, false, `Bypassed ${node.type} ignores param-decay.`, true);
      computeInputPorts = [...contract.signalInputPorts];
    } else if (contract.bypassBehavior === 'sum_all_inputs') {
      for (const inP of contract.signalInputPorts) {
        feedthroughPairs.push({
          inputPortId: inP,
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: true,
          channelCoupling: 'independent_lr',
          reason: `Bypassed mixer sums ${inP} directly to out at unity gain.`,
          isConditional: true,
        });
      }
      addCvPairs(contract.cvControllableParams, false, 'Bypassed mixer ignores gain CV ports.', true);
      computeInputPorts = [...contract.signalInputPorts];
    } else if (contract.bypassBehavior === 'zero_output') {
      for (const inP of contract.signalInputPorts) {
        feedthroughPairs.push({
          inputPortId: inP,
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: false,
          channelCoupling: 'mono_broadcast',
          reason: `Bypassed ${node.type} outputs 0 (no direct feedthrough).`,
          isConditional: true,
        });
      }
      addCvPairs(contract.cvControllableParams, false, `Bypassed ${node.type} outputs 0.`, true);
      computeInputPorts = [];
    }

    return {
      nodeId: node.id,
      nodeType: node.type,
      bypassed: true,
      isStateful: contract.isStateful,
      supportsStateSplit: false,
      minIntrinsicDelaySamples: 0,
      feedthroughPairs,
      bypassIntroducedDirectFeedthrough,
      readStateInputPorts: [],
      computeInputPorts,
      writeStateInputPorts: [],
      readStateParams: [],
      computeParams: [],
      writeStateParams: [],
      primaryOutputPorts,
      causalityAssumptions,
      notes,
    };
  }

  switch (node.type) {
    case 'audioIn':
    case 'audioFile': {
      computeParams = [...allContractParamNames];
      break;
    }
    case 'audioOut': {
      feedthroughPairs.push({
        inputPortId: 'in',
        outputPortId: '__sink__',
        isControlParam: false,
        hasDirectFeedthrough: true,
        channelCoupling: 'independent_lr',
        reason: 'AudioOut consumes input signal instantaneously.',
        isConditional: false,
      });
      addCvPairs(['gain'], true, 'AudioOut gain CV scales host output instantaneously.');
      computeInputPorts = ['in', ...(cvSet.has('gain') ? ['param-gain'] : [])];
      computeParams = [...allContractParamNames];
      break;
    }
    case 'delay':
    case 'modDelay': {
      supportsStateSplit = true;
      minIntrinsicDelaySamples = 1;
      causalityAssumptions.push({
        nodeId: node.id,
        nodeType: node.type,
        paramName: 'bypassed',
        kind: 'active_not_bypassed',
        expectedValue: false,
        note: `${node.type} relies on active state split (>= 1 sample delay). Bypassing introduces direct feedthrough.`,
      });
      feedthroughPairs.push(
        {
          inputPortId: 'in-1',
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: false,
          channelCoupling: 'independent_lr',
          reason: `Active ${node.type} reads circular buffer at delay >= 1 sample before writing in-1.`,
          isConditional: true,
        },
        {
          inputPortId: 'in-2',
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: true,
          channelCoupling: 'independent_lr',
          reason: `${node.type} modulation port in-2 instantaneously shifts the read tap position before out is produced.`,
          isConditional: false,
        },
      );
      addCvPairs(['delayMs'], true, `${node.type} param-delayMs instantaneously shifts the read tap before out is produced.`);
      addCvPairs(['feedback'], false, `${node.type} param-feedback is used only in WRITE_STATE for future samples.`);
      readStateInputPorts = ['in-2', ...(cvSet.has('delayMs') ? ['param-delayMs'] : [])];
      writeStateInputPorts = ['in-1', ...(cvSet.has('feedback') ? ['param-feedback'] : [])];
      readStateParams = ['delayMs'];
      computeParams = [];
      writeStateParams = ['feedback'];
      break;
    }
    case 'comb': {
      supportsStateSplit = true;
      minIntrinsicDelaySamples = 1;
      causalityAssumptions.push({
        nodeId: node.id,
        nodeType: node.type,
        paramName: 'bypassed',
        kind: 'active_not_bypassed',
        expectedValue: false,
        note: 'Comb relies on active state split (>= 1 sample delay). Bypassing introduces direct feedthrough.',
      });
      feedthroughPairs.push(
        {
          inputPortId: 'in-1',
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: false,
          channelCoupling: 'independent_lr',
          reason: 'Active comb outputs delayed buffer sample (>= 1 sample) before updating damping filter and writing in-1.',
          isConditional: true,
        },
        {
          inputPortId: 'in-2',
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: true,
          channelCoupling: 'independent_lr',
          reason: 'Comb modulation port in-2 instantaneously shifts the read tap position before out is produced.',
          isConditional: false,
        },
      );
      addCvPairs(['delayMs'], true, 'Comb param-delayMs instantaneously shifts the read tap before out is produced.');
      addCvPairs(['feedback', 'damping'], false, 'Comb feedback and damping apply only to WRITE_STATE (damping state + buffer write).');
      readStateInputPorts = ['in-2', ...(cvSet.has('delayMs') ? ['param-delayMs'] : [])];
      writeStateInputPorts = [
        'in-1',
        ...(cvSet.has('feedback') ? ['param-feedback'] : []),
        ...(cvSet.has('damping') ? ['param-damping'] : []),
      ];
      readStateParams = ['delayMs'];
      computeParams = [];
      writeStateParams = ['feedback', 'damping'];
      break;
    }
    case 'allpass': {
      const gainVal = getScalar(node.parameters, 'gain', 0.7);
      const hasGainCv = cvSet.has('gain');
      const hasPrimaryFt = conservative || hasGainCv || gainVal !== 0;
      supportsStateSplit = true;
      minIntrinsicDelaySamples = hasPrimaryFt ? 0 : 1;
      if (!hasPrimaryFt) {
        causalityAssumptions.push(
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'gain',
            kind: 'zero_gain',
            expectedValue: 0,
            note: 'Schedule assumes allpass.gain === 0 (and converged smoothed gain === 0); changing gain to non-zero requires recompilation.',
          },
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'bypassed',
            kind: 'active_not_bypassed',
            expectedValue: false,
            note: 'Active non-bypassed allpass with gain===0 acts as pure delay.',
          },
        );
      }
      feedthroughPairs.push(
        {
          inputPortId: 'in-1',
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: hasPrimaryFt,
          channelCoupling: 'independent_lr',
          reason: hasPrimaryFt
            ? `Canonical Schroeder allpass preserves direct feedthrough y[n] = -g*x[n] + (1-g^2)*d[n] (gain=${gainVal}, gainCV=${hasGainCv}, conservative=${conservative}).`
            : 'Schroeder allpass with static gain === 0 and no gain CV degenerates to a pure delay line (no direct feedthrough).',
          isConditional: true,
        },
        {
          inputPortId: 'in-2',
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: true,
          channelCoupling: 'independent_lr',
          reason: 'Allpass modulation port in-2 instantaneously shifts the read tap position.',
          isConditional: false,
        },
      );
      addCvPairs(['delayMs'], true, 'Allpass param-delayMs instantaneously shifts the read tap position.');
      addCvPairs(['gain'], true, 'Allpass param-gain instantaneously enters y[n] = -g*v[n] + d[n].');
      readStateInputPorts = ['in-2', ...(cvSet.has('delayMs') ? ['param-delayMs'] : [])];
      readStateParams = ['delayMs'];
      if (hasPrimaryFt) {
        computeInputPorts = ['in-1', ...(hasGainCv ? ['param-gain'] : [])];
        writeStateInputPorts = ['in-1', ...(hasGainCv ? ['param-gain'] : [])];
        computeParams = ['gain'];
        writeStateParams = ['gain'];
      } else {
        computeInputPorts = [];
        writeStateInputPorts = ['in-1'];
        computeParams = [];
        writeStateParams = ['gain'];
      }
      break;
    }
    case 'diffuserBank': {
      const gainVal = getScalar(node.parameters, 'gain', 0.65);
      const hasGainCv = cvSet.has('gain');
      const hasPrimaryFt = conservative || hasGainCv || gainVal !== 0;
      supportsStateSplit = false;
      minIntrinsicDelaySamples = hasPrimaryFt ? 0 : 2;
      if (!hasPrimaryFt) {
        causalityAssumptions.push(
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'gain',
            kind: 'zero_gain',
            expectedValue: 0,
            note: 'Schedule assumes diffuserBank.gain === 0; changing gain to non-zero introduces direct feedthrough and requires recompilation.',
          },
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'bypassed',
            kind: 'active_not_bypassed',
            expectedValue: false,
            note: 'Active diffuserBank with gain === 0 acts as pure multi-stage delay.',
          },
        );
      }
      feedthroughPairs.push({
        inputPortId: 'in',
        outputPortId: 'out',
        isControlParam: false,
        hasDirectFeedthrough: hasPrimaryFt,
        channelCoupling: 'independent_lr',
        reason: hasPrimaryFt
          ? `Causal diffuserBank preserves direct feedthrough (-1)^K * prod(g_k) * x[n] (gain=${gainVal}, gainCV=${hasGainCv}, conservative=${conservative}).`
          : 'diffuserBank with static gain === 0 and no gain CV degenerates to a pure cascade delay.',
        isConditional: true,
      });
      addCvPairs(['gain'], true, 'diffuserBank param-gain enters stage output instantaneously.');
      computeInputPorts = ['in', ...(hasGainCv ? ['param-gain'] : [])];
      computeParams = ['stages', 'strategy', 'minDelayMs', 'maxDelayMs', 'gain', 'pattern', 'seed', 'stereoSpread'];
      break;
    }
    case 'nestedAllpass': {
      const outerGainVal = getScalar(node.parameters, 'outerGain', 0.62);
      const hasOuterCv = cvSet.has('outerGain');
      const hasPrimaryFt = conservative || hasOuterCv || outerGainVal !== 0;
      supportsStateSplit = false;
      minIntrinsicDelaySamples = hasPrimaryFt ? 0 : 1;
      if (!hasPrimaryFt) {
        causalityAssumptions.push(
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'outerGain',
            kind: 'zero_gain',
            expectedValue: 0,
            note: 'Schedule assumes nestedAllpass.outerGain === 0; setting outerGain !== 0 introduces direct feedthrough.',
          },
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'bypassed',
            kind: 'active_not_bypassed',
            expectedValue: false,
            note: 'Active nestedAllpass with outerGain === 0 has >= 1 sample outer delay.',
          },
        );
      }
      feedthroughPairs.push({
        inputPortId: 'in',
        outputPortId: 'out',
        isControlParam: false,
        hasDirectFeedthrough: hasPrimaryFt,
        channelCoupling: 'independent_lr',
        reason: hasPrimaryFt
          ? `Causal nestedAllpass preserves external direct feedthrough -g_out * x[n] (outerGain=${outerGainVal}, cv=${hasOuterCv}, conservative=${conservative}).`
          : 'nestedAllpass with outerGain === 0 and no outerGain CV has >=1 sample outer delay.',
        isConditional: true,
      });
      addCvPairs(['outerGain', 'midGain', 'innerGain'], true, 'nestedAllpass gain CV enters stage equations instantaneously.');
      computeInputPorts = [
        'in',
        ...(cvSet.has('outerGain') ? ['param-outerGain'] : []),
        ...(cvSet.has('midGain') ? ['param-midGain'] : []),
        ...(cvSet.has('innerGain') ? ['param-innerGain'] : []),
      ];
      computeParams = ['levels', 'outerDelayMs', 'outerGain', 'midDelayMs', 'midGain', 'innerDelayMs', 'innerGain'];
      break;
    }
    case 'modAllpass': {
      const gainVal = getScalar(node.parameters, 'gain', 0.65);
      const hasGainCv = cvSet.has('gain');
      const hasPrimaryFt = conservative || hasGainCv || gainVal !== 0;
      supportsStateSplit = false;
      minIntrinsicDelaySamples = hasPrimaryFt ? 0 : 1;
      if (!hasPrimaryFt) {
        causalityAssumptions.push(
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'gain',
            kind: 'zero_gain',
            expectedValue: 0,
            note: 'Schedule assumes modAllpass.gain === 0; setting gain !== 0 introduces direct feedthrough.',
          },
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'bypassed',
            kind: 'active_not_bypassed',
            expectedValue: false,
            note: 'Active modAllpass with gain === 0 acts as pure modulated delay.',
          },
        );
      }
      feedthroughPairs.push(
        {
          inputPortId: 'in-1',
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: hasPrimaryFt,
          channelCoupling: 'independent_lr',
          reason: hasPrimaryFt
            ? `Causal modAllpass preserves direct feedthrough -g * x[n] (gain=${gainVal}, gainCV=${hasGainCv}, conservative=${conservative}).`
            : 'modAllpass with static gain === 0 degenerates to a pure modulated delay.',
          isConditional: true,
        },
        {
          inputPortId: 'in-2',
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: true,
          channelCoupling: 'independent_lr',
          reason: 'modAllpass external modulation port in-2 instantaneously shifts read tap delay.',
          isConditional: false,
        },
      );
      addCvPairs(['delayMs', 'modDepthMs'], true, 'modAllpass delay/depth CV shifts read tap instantaneously.');
      addCvPairs(['gain'], true, 'modAllpass gain CV enters output instantaneously.');
      addCvPairs(['modRateHz'], true, 'modAllpass rate CV shifts LFO phase increment.');
      computeInputPorts = [
        'in-1',
        'in-2',
        ...(cvSet.has('delayMs') ? ['param-delayMs'] : []),
        ...(cvSet.has('gain') ? ['param-gain'] : []),
        ...(cvSet.has('modRateHz') ? ['param-modRateHz'] : []),
        ...(cvSet.has('modDepthMs') ? ['param-modDepthMs'] : []),
      ];
      computeParams = ['delayMs', 'gain', 'modRateHz', 'modDepthMs', 'stereoPhaseDeg', 'interpMode'];
      break;
    }
    case 'stereoRotate': {
      supportsStateSplit = false;
      minIntrinsicDelaySamples = 0;
      feedthroughPairs.push({
        inputPortId: 'in',
        outputPortId: 'out',
        isControlParam: false,
        hasDirectFeedthrough: true,
        channelCoupling: 'coupled_stereo',
        reason: 'Memoryless orthogonal 2x2 stereo rotation always has coupled L/R direct feedthrough.',
        isConditional: false,
      });
      addCvPairs(['angleDeg'], true, 'stereoRotate angleDeg CV instantaneously updates rotation angle.');
      computeInputPorts = ['in', ...(cvSet.has('angleDeg') ? ['param-angleDeg'] : [])];
      computeParams = ['angleDeg'];
      break;
    }
    case 'stereoFdn': {
      const dryMixVal = getScalar(node.parameters, 'dryMix', 0);
      const hasDryCv = cvSet.has('dryMix');
      const md = node.parameters.matrixD;
      const hasNonZeroCustomD = Boolean(
        md &&
          md.kind === 'matrix' &&
          md.value.length > 0 &&
          md.value.some((row) => row.some((v) => Number.isFinite(v) && Math.abs(v) > 0)),
      );
      const hasPrimaryFt = conservative || hasDryCv || dryMixVal !== 0 || hasNonZeroCustomD;
      supportsStateSplit = true;
      minIntrinsicDelaySamples = hasPrimaryFt ? 0 : 8;
      if (!hasPrimaryFt) {
        causalityAssumptions.push(
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'dryMix',
            kind: 'zero_gain',
            expectedValue: 0,
            note: 'Schedule assumes stereoFdn.dryMix === 0 and D === 0 (strictly delayed READ_STATE); setting dryMix !== 0 introduces direct feedthrough and requires recompilation.',
          },
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'bypassed',
            kind: 'active_not_bypassed',
            expectedValue: false,
            note: 'Active stereoFdn with dryMix === 0 breaks external algebraic loops via internal mono delays m_i >= 8.',
          },
        );
      }
      feedthroughPairs.push({
        inputPortId: 'in',
        outputPortId: 'out',
        isControlParam: false,
        hasDirectFeedthrough: hasPrimaryFt,
        channelCoupling: 'coupled_stereo',
        reason: hasPrimaryFt
          ? `stereoFdn has direct feedthrough D*x[n] (dryMix=${dryMixVal}, customD=${hasNonZeroCustomD}, dryCV=${hasDryCv}, conservative=${conservative}).`
          : 'stereoFdn with dryMix === 0 and zero D reads strictly from past mono delay buffers (m_i >= 8) with zero direct feedthrough.',
        isConditional: true,
      });
      addCvPairs(['feedbackGain', 'damping', 'wetMix'], true, 'stereoFdn read-stage gain/damping/wetMix CV enters output extraction instantaneously.');
      addCvPairs(['dryMix'], true, 'stereoFdn dryMix CV enters direct feedthrough instantaneously.');
      readStateInputPorts = [
        ...(cvSet.has('feedbackGain') ? ['param-feedbackGain'] : []),
        ...(cvSet.has('damping') ? ['param-damping'] : []),
        ...(cvSet.has('wetMix') ? ['param-wetMix'] : []),
      ];
      readStateParams = ['feedbackGain', 'damping', 'wetMix', 'freeze'];
      if (hasPrimaryFt) {
        computeInputPorts = ['in', ...(hasDryCv ? ['param-dryMix'] : [])];
        computeParams = ['dryMix', 'matrixD'];
      } else {
        computeInputPorts = [];
        computeParams = [];
      }
      writeStateInputPorts = ['in'];
      writeStateParams = [
        'dimension',
        'matrixFamily',
        'sparseMode',
        'injectionFamily',
        'extractionFamily',
        'coupling',
        'delayStrategy',
        'minDelayMs',
        'maxDelayMs',
        'freeze',
        'seed',
        'matrixA',
        'matrixB',
        'matrixC',
      ];
      break;
    }
    case 'multitap': {
      const taps: [string, string, number, number][] = [
        ['t1', 'g1', 10, 0.5],
        ['t2', 'g2', 25, 0.3],
        ['t3', 'g3', 45, 0.15],
        ['t4', 'g4', 70, 0.05],
      ];
      let hasZeroSampleTapRisk = conservative;
      let minActiveTapSamples = Infinity;
      for (const [tKey, gKey, defT, defG] of taps) {
        const g = getScalar(node.parameters, gKey, defG);
        const tMs = getScalar(node.parameters, tKey, defT);
        const gActive = g !== 0 || cvSet.has(gKey);
        if (gActive) {
          const dSamples = tMs * srMs;
          if (cvSet.has(tKey) || dSamples < 1.0) {
            hasZeroSampleTapRisk = true;
            minActiveTapSamples = 0;
          } else {
            minActiveTapSamples = Math.min(minActiveTapSamples, Math.floor(dSamples));
          }
        }
      }
      supportsStateSplit = !hasZeroSampleTapRisk;
      minIntrinsicDelaySamples = hasZeroSampleTapRisk
        ? 0
        : Number.isFinite(minActiveTapSamples)
          ? Math.max(1, minActiveTapSamples)
          : 1;
      if (supportsStateSplit) {
        causalityAssumptions.push(
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 't1..t4,g1..g4',
            kind: 'nonzero_tap_delay',
            expectedValue: '>=1 sample',
            note: 'All active multitap taps are assumed >= 1 sample; reducing an active tap below 1 sample requires recompilation.',
          },
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'bypassed',
            kind: 'active_not_bypassed',
            expectedValue: false,
            note: 'Multitap state split requires active non-bypassed execution.',
          },
        );
      }
      feedthroughPairs.push({
        inputPortId: 'in',
        outputPortId: 'out',
        isControlParam: false,
        hasDirectFeedthrough: hasZeroSampleTapRisk,
        channelCoupling: 'independent_lr',
        reason: hasZeroSampleTapRisk
          ? 'Multitap writes buf[ptr]=x[n] before reading taps; conservative mode or an active tap < 1 sample / tap-time CV preserves direct feedthrough.'
          : `All active multitap taps have static delay >= 1 sample (min=${minIntrinsicDelaySamples} samples) with no tap-time CV.`,
        isConditional: true,
      });
      addCvPairs(
        contract.cvControllableParams,
        true,
        'Multitap tap-time and tap-gain CV ports instantaneously affect output accumulation.',
      );
      if (supportsStateSplit) {
        readStateInputPorts = contract.cvControllableParams.filter((p) => cvSet.has(p)).map((p) => `param-${p}`);
        writeStateInputPorts = ['in'];
        readStateParams = [...allContractParamNames];
        computeParams = [];
        writeStateParams = [];
      } else {
        computeInputPorts = ['in', ...contract.cvControllableParams.filter((p) => cvSet.has(p)).map((p) => `param-${p}`)];
        readStateParams = [];
        computeParams = [...allContractParamNames];
        writeStateParams = [];
      }
      break;
    }
    case 'pitchShift': {
      const mix = getScalar(node.parameters, 'mix', 1.0);
      const hasMixCv = cvSet.has('mix');
      const hasDryPath = conservative || hasMixCv || mix < 1.0;
      supportsStateSplit = true;
      minIntrinsicDelaySamples = hasDryPath ? 0 : 1;
      if (!hasDryPath) {
        causalityAssumptions.push(
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'mix',
            kind: 'full_wet_mix',
            expectedValue: 1.0,
            note: 'Schedule assumes pitchShift.mix === 1.0 (converged); reducing mix < 1.0 introduces dry direct feedthrough and requires recompilation.',
          },
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'bypassed',
            kind: 'active_not_bypassed',
            expectedValue: false,
            note: 'PitchShift pure-wet split requires active non-bypassed execution.',
          },
        );
      }
      feedthroughPairs.push({
        inputPortId: 'in',
        outputPortId: 'out',
        isControlParam: false,
        hasDirectFeedthrough: hasDryPath,
        channelCoupling: 'independent_lr',
        reason: hasDryPath
          ? `PitchShift dry blend (1 - mix)*x[n] preserves instantaneous direct feedthrough (mix=${mix}, mixCV=${hasMixCv}, conservative=${conservative}).`
          : 'PitchShift at static mix === 1.0 (no mix CV) reads dual granular taps at >= 1 sample before writing input.',
        isConditional: true,
      });
      addCvPairs(['semitones', 'windowMs'], true, 'PitchShift semitones/windowMs CV shifts granular read taps instantaneously.');
      addCvPairs(['mix'], true, 'PitchShift mix CV instantaneously blends dry/wet output.');
      readStateInputPorts = ['semitones', 'windowMs'].filter((p) => cvSet.has(p)).map((p) => `param-${p}`);
      readStateParams = ['semitones', 'windowMs'];
      if (hasDryPath) {
        computeInputPorts = ['in', ...(hasMixCv ? ['param-mix'] : [])];
        computeParams = ['mix'];
      } else {
        computeInputPorts = [];
        computeParams = [];
      }
      writeStateInputPorts = ['in'];
      writeStateParams = [];
      break;
    }
    case 'chorus': {
      const mix = getScalar(node.parameters, 'mix', 0.5);
      const hasMixCv = cvSet.has('mix');
      const minChorusDelaySamples = 0.5 * srMs;
      const wetStrictlyDelayed = minChorusDelaySamples >= 2.0;
      const hasDirectFt = conservative || hasMixCv || mix < 1.0 || !wetStrictlyDelayed;
      supportsStateSplit = !hasDirectFt;
      minIntrinsicDelaySamples = hasDirectFt ? 0 : Math.floor(minChorusDelaySamples);
      if (supportsStateSplit) {
        causalityAssumptions.push(
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'mix',
            kind: 'full_wet_mix',
            expectedValue: 1.0,
            note: 'Schedule assumes chorus.mix === 1.0 (converged); reducing mix < 1.0 introduces dry direct feedthrough and requires recompilation.',
          },
          {
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'bypassed',
            kind: 'active_not_bypassed',
            expectedValue: false,
            note: 'Chorus pure-wet split requires active non-bypassed execution.',
          },
        );
      }
      feedthroughPairs.push({
        inputPortId: 'in',
        outputPortId: 'out',
        isControlParam: false,
        hasDirectFeedthrough: hasDirectFt,
        channelCoupling: 'independent_lr',
        reason: hasDirectFt
          ? `Chorus dry blend (1 - mix)*x[n] preserves instantaneous direct feedthrough (mix=${mix}, mixCV=${hasMixCv}, conservative=${conservative}).`
          : `Chorus at static mix === 1.0 (no mix CV) reads strictly delayed taps (>= ${minChorusDelaySamples} samples).`,
        isConditional: true,
      });
      addCvPairs(['rate', 'depth', 'mix'], true, 'Chorus rate/depth/mix CV instantaneously affect read taps or wet/dry blend.');
      if (supportsStateSplit) {
        readStateInputPorts = ['rate', 'depth', 'mix'].filter((p) => cvSet.has(p)).map((p) => `param-${p}`);
        writeStateInputPorts = ['in'];
        readStateParams = ['rate', 'depth', 'mix'];
        computeParams = [];
        writeStateParams = [];
      } else {
        computeInputPorts = ['in', ...['rate', 'depth', 'mix'].filter((p) => cvSet.has(p)).map((p) => `param-${p}`)];
        readStateParams = [];
        computeParams = ['rate', 'depth', 'mix'];
        writeStateParams = [];
      }
      break;
    }
    case 'fdn4':
    case 'fdn8': {
      const sz = node.type === 'fdn8' ? 8 : 4;
      const decay = getScalar(node.parameters, 'decay', 0.8);
      const hasDecayCv = cvSet.has('decay');
      const decayNonZero = conservative || hasDecayCv || decay !== 0;
      const mat = getMatrix(node.parameters, sz);

      if (!decayNonZero) {
        causalityAssumptions.push({
          nodeId: node.id,
          nodeType: node.type,
          paramName: 'decay',
          kind: 'zero_gain',
          expectedValue: 0,
          note: `Schedule assumes ${node.type}.decay === 0 (converged); changing decay to non-zero requires recompilation.`,
        });
      }

      for (let i = 0; i < sz; i++) {
        for (let j = 0; j < sz; j++) {
          const coeff = mat ? mat[i][j] : i === j ? 1 : 0;
          const coupled = decayNonZero && coeff !== 0;
          if (!coupled && decayNonZero && coeff === 0) {
            causalityAssumptions.push({
              nodeId: node.id,
              nodeType: node.type,
              paramName: 'matrix',
              kind: 'sparse_matrix_entry',
              expectedValue: `M[${i}][${j}]=0`,
              note: `Schedule relies on zero matrix entry M[${i}][${j}] === 0 decoupling in-${j + 1} -> out-${i + 1}.`,
            });
          }
          feedthroughPairs.push({
            inputPortId: `in-${j + 1}`,
            outputPortId: `out-${i + 1}`,
            isControlParam: false,
            hasDirectFeedthrough: coupled,
            channelCoupling: 'independent_lr',
            reason: coupled
              ? `${node.type} matrix entry M[${i}][${j}]=${coeff} with decay=${decay} (cv=${hasDecayCv}, conservative=${conservative}) instantaneously couples in-${j + 1} -> out-${i + 1}.`
              : `${node.type} entry M[${i}][${j}]=${coeff} / decay=${decay} produces no direct feedthrough in-${j + 1} -> out-${i + 1}.`,
            isConditional: true,
          });
        }
      }
      addCvPairs(['decay'], true, `${node.type} param-decay instantaneously scales all matrix outputs.`);
      computeInputPorts = [
        ...contract.signalInputPorts.filter((p) =>
          feedthroughPairs.some((fp) => fp.inputPortId === p && fp.hasDirectFeedthrough),
        ),
        ...(hasDecayCv ? ['param-decay'] : []),
      ];
      computeParams = [...allContractParamNames];
      break;
    }
    case 'mixer': {
      const masterGain = getScalar(node.parameters, 'masterGain', 1.0);
      const hasMasterCv = cvSet.has('masterGain');
      const masterActive = conservative || hasMasterCv || masterGain !== 0;
      if (!masterActive) {
        causalityAssumptions.push({
          nodeId: node.id,
          nodeType: node.type,
          paramName: 'masterGain',
          kind: 'zero_gain',
          expectedValue: 0,
          note: 'Schedule assumes mixer.masterGain === 0 (converged); raising masterGain requires recompilation.',
        });
      }
      const activeInputs: string[] = [];
      for (let k = 1; k <= 4; k++) {
        const gKey = `gain${k}`;
        const gVal = getScalar(node.parameters, gKey, 1.0);
        const hasG = masterActive && (conservative || cvSet.has(gKey) || gVal !== 0);
        const inPort = `in-${k}`;
        if (hasG) {
          activeInputs.push(inPort);
        } else if (masterActive) {
          causalityAssumptions.push({
            nodeId: node.id,
            nodeType: node.type,
            paramName: gKey,
            kind: 'zero_gain',
            expectedValue: 0,
            note: `Schedule assumes mixer.${gKey} === 0 (converged); raising ${gKey} requires recompilation.`,
          });
        }
        feedthroughPairs.push({
          inputPortId: inPort,
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: hasG,
          channelCoupling: 'independent_lr',
          reason: hasG
            ? `Mixer channel ${k} (gain=${gVal}, masterGain=${masterGain}, conservative=${conservative}) instantaneously sums ${inPort} into out.`
            : `Mixer channel ${k} is muted (gain=${gVal}, masterGain=${masterGain}, no CV) -> no direct feedthrough.`,
          isConditional: true,
        });
      }
      addCvPairs(contract.cvControllableParams, true, 'Mixer gain/masterGain CV instantaneously scales summed output.');
      computeInputPorts = [
        ...activeInputs,
        ...contract.cvControllableParams.filter((p) => cvSet.has(p)).map((p) => `param-${p}`),
      ];
      computeParams = [...allContractParamNames];
      break;
    }
    case 'math': {
      const expr = getString(node.parameters, 'expression', 'a + b');
      const { valid, vars } = extractMathVariables(expr);
      const varMap: [string, string][] = [
        ['in-1', 'a'],
        ['in-2', 'b'],
        ['in-3', 'c'],
        ['in-4', 'd'],
      ];
      const activeInputs: string[] = [];
      for (const [portId, vName] of varMap) {
        const used = !valid || vars.has(vName);
        if (used) {
          activeInputs.push(portId);
        } else {
          causalityAssumptions.push({
            nodeId: node.id,
            nodeType: node.type,
            paramName: 'expression',
            kind: 'unused_math_var',
            expectedValue: `${vName}:unused`,
            note: `Schedule relies on math expression not referencing variable '${vName}' (${portId}).`,
          });
        }
        feedthroughPairs.push({
          inputPortId: portId,
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: used,
          channelCoupling: 'mono_broadcast',
          reason: !valid
            ? `Math expression "${expr}" could not be statically analyzed for variables; conservatively treating ${portId} as direct feedthrough.`
            : used
              ? `Math expression "${expr}" references variable '${vName}' (${portId}) instantaneously.`
              : `Math expression "${expr}" does not reference variable '${vName}' (${portId}).`,
          isConditional: true,
        });
      }
      computeInputPorts = activeInputs;
      computeParams = [...allContractParamNames];
      break;
    }
    case 'lfo':
    case 'knob': {
      addCvPairs(contract.cvControllableParams, true, `${node.type} CV parameter instantaneously affects output at sample n.`);
      computeInputPorts = contract.cvControllableParams.filter((p) => cvSet.has(p)).map((p) => `param-${p}`);
      computeParams = [...allContractParamNames];
      break;
    }
    default: {
      for (const inP of contract.signalInputPorts) {
        feedthroughPairs.push({
          inputPortId: inP,
          outputPortId: 'out',
          isControlParam: false,
          hasDirectFeedthrough: true,
          channelCoupling: contract.channelCoupling,
          reason: `${node.type} computes y[n] instantaneously from ${inP}.`,
          isConditional: false,
        });
      }
      addCvPairs(contract.cvControllableParams, true, `${node.type} CV parameter instantaneously affects y[n].`);
      computeInputPorts = [
        ...contract.signalInputPorts,
        ...contract.cvControllableParams.filter((p) => cvSet.has(p)).map((p) => `param-${p}`),
      ];
      computeParams = [...allContractParamNames];
      break;
    }
  }

  return {
    nodeId: node.id,
    nodeType: node.type,
    bypassed: false,
    isStateful: contract.isStateful,
    supportsStateSplit,
    minIntrinsicDelaySamples,
    feedthroughPairs,
    bypassIntroducedDirectFeedthrough,
    readStateInputPorts,
    computeInputPorts,
    writeStateInputPorts,
    readStateParams,
    computeParams,
    writeStateParams,
    primaryOutputPorts,
    causalityAssumptions,
    notes,
  };
}

export interface ParameterUpdateContext {
  /** If true, the compiled schedule already preserves conservative direct feedthrough for smoothed/conditional params */
  conservativeCausality?: boolean;
  /** Current active smoothed value (if smoothing is active on this parameter) */
  currentSmoothedValue?: number;
  /** Recorded causality assumptions for this node from the compiled IR */
  nodeAssumptions?: CausalityAssumption[];
  /** Current allocated circular buffer capacity in samples (if any) */
  allocatedCapacitySamples?: number;
  /** Sample rate for capacity checks */
  sampleRate?: number;
}

export function classifyParameterUpdateImpact(
  nodeType: DspNodeType,
  paramName: string,
  prevValue: unknown,
  nextValue: unknown,
  context: ParameterUpdateContext = {},
): { action: ParameterUpdateAction; reason: string } {
  if (paramName === 'bypassed') {
    const contract = getPrimitiveContract(nodeType);
    if (contract && contract.supportsStateSplit) {
      return {
        action: 'recompile_required_causality_change',
        reason: `Toggling bypass on stateful delay node "${nodeType}" alters direct feedthrough and requires recompilation.`,
      };
    }
    return {
      action: 'recompile_required_structural',
      reason: `Toggling bypass on "${nodeType}" changes active dataflow and requires recompilation.`,
    };
  }

  const contract = getPrimitiveContract(nodeType);
  if (!contract) {
    return { action: 'invalid_update', reason: `Unknown node type "${nodeType}".` };
  }

  const spec = contract.parameters.find((p) => p.name === paramName);
  if (!spec) {
    return {
      action: 'invalid_update',
      reason: `Unknown/unregistered parameter "${paramName}" for primitive "${nodeType}" — conservatively rejected.`,
    };
  }

  if (spec.mutability === 'structural') {
    return {
      action: 'recompile_required_structural',
      reason: `Parameter "${nodeType}.${paramName}" is structural (${spec.conditionNote ?? 'affects topology/feedthrough'}).`,
    };
  }

  if (spec.mutability === 'runtime_mutable') {
    return {
      action: 'hot_update_only',
      reason: `Parameter "${nodeType}.${paramName}" is runtime-mutable without altering direct feedthrough or buffer capacity.`,
    };
  }

  const prevNum = typeof prevValue === 'number' ? prevValue : Number.NaN;
  const nextNum = typeof nextValue === 'number' ? nextValue : Number.NaN;
  const effPrev =
    typeof context.currentSmoothedValue === 'number' && Number.isFinite(context.currentSmoothedValue)
      ? context.currentSmoothedValue
      : prevNum;

  if (spec.canAffectDirectFeedthrough && !context.conservativeCausality) {
    if (
      ((nodeType === 'allpass' || nodeType === 'diffuserBank' || nodeType === 'modAllpass') && paramName === 'gain') ||
      (nodeType === 'nestedAllpass' && paramName === 'outerGain') ||
      (nodeType === 'stereoFdn' && paramName === 'dryMix')
    ) {
      const assumedZero = context.nodeAssumptions?.some((a) => a.paramName === paramName && a.kind === 'zero_gain');
      if (assumedZero && nextNum !== 0) {
        return {
          action: 'recompile_required_causality_change',
          reason: `${nodeType} schedule assumed ${paramName}===0; setting non-zero gain introduces direct feedthrough and requires recompilation.`,
        };
      }
      if ((prevNum === 0) !== (nextNum === 0) || (effPrev === 0) !== (nextNum === 0)) {
        return {
          action: 'recompile_required_causality_change',
          reason: `${nodeType}.${paramName} crossed 0 <-> non-zero boundary (including smoothing state), changing direct feedthrough.`,
        };
      }
    }
    if ((nodeType === 'pitchShift' || nodeType === 'chorus') && paramName === 'mix') {
      const assumedFullWet = context.nodeAssumptions?.some((a) => a.paramName === 'mix' && a.kind === 'full_wet_mix');
      if (assumedFullWet && nextNum < 1) {
        return {
          action: 'recompile_required_causality_change',
          reason: `${nodeType} schedule assumed mix===1.0; setting mix < 1.0 introduces dry direct feedthrough and requires recompilation.`,
        };
      }
      if ((prevNum >= 1) !== (nextNum >= 1) || (effPrev >= 1) !== (nextNum >= 1)) {
        return {
          action: 'recompile_required_causality_change',
          reason: `${nodeType} mix crossed 1.0 <-> <1.0 boundary (including smoothing state), changing dry direct feedthrough.`,
        };
      }
    }
    if (nodeType === 'mixer' || nodeType === 'fdn4' || nodeType === 'fdn8') {
      const assumedZero = context.nodeAssumptions?.some((a) => a.paramName === paramName && a.kind === 'zero_gain');
      if (assumedZero && nextNum !== 0) {
        return {
          action: 'recompile_required_causality_change',
          reason: `${nodeType}.${paramName} schedule assumed 0; setting non-zero value activates direct feedthrough and requires recompilation.`,
        };
      }
      if ((prevNum === 0) !== (nextNum === 0) || (effPrev === 0) !== (nextNum === 0)) {
        return {
          action: 'recompile_required_causality_change',
          reason: `${nodeType}.${paramName} crossed 0 <-> non-zero boundary (including smoothing state), changing direct feedthrough.`,
        };
      }
    }
    if (nodeType === 'multitap') {
      return {
        action: 'recompile_required_causality_change',
        reason: `Multitap.${paramName} can alter active tap set, <1-sample direct feedthrough, or buffer sizing.`,
      };
    }
  }

  if (spec.canAffectBufferCapacity && Number.isFinite(nextNum)) {
    if (
      typeof context.allocatedCapacitySamples === 'number' &&
      typeof context.sampleRate === 'number' &&
      context.sampleRate > 0
    ) {
      const neededSamples = Math.ceil(nextNum * 0.001 * context.sampleRate) + 8;
      if (neededSamples >= context.allocatedCapacitySamples) {
        return {
          action: 'buffer_resize_required',
          reason: `${nodeType}.${paramName}=${nextNum}ms requires ${neededSamples} samples exceeding allocated capacity ${context.allocatedCapacitySamples}.`,
        };
      }
    } else if (Number.isFinite(prevNum) && nextNum > prevNum) {
      return {
        action: 'buffer_resize_required',
        reason: `Increasing ${nodeType}.${paramName} (${prevNum} -> ${nextNum}) may exceed allocated circular buffer capacity and requires buffer resize outside processBlock.`,
      };
    }
  }

  return {
    action: 'hot_update_only',
    reason: `Conditional parameter ${nodeType}.${paramName} stayed within the same causality & capacity regime.`,
  };
}

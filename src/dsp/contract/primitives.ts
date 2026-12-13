/**
 * Authoritative DSP Primitive Specification Registry — M1.1
 *
 * Single source of truth for primitive ports, parameter defaults/types,
 * causality properties, modulation support, state requirements, and bypass policies.
 */

import {
  DspNodeType,
  DspParameterValue,
  DspPort,
  NodeCategory,
} from './types';

export type BypassPolicy =
  | 'none' // audioIn, audioOut, audioFile cannot be bypassed
  | 'passthrough' // single audio path in -> out
  | 'passthrough-multi' // N-to-N matrix 1:1 passthrough (out-i = in-i)
  | 'sum-passthrough' // multi-input mixer sums connected inputs at unity gain
  | 'silence'; // generators/control/math emit 0.0 when bypassed

export type BypassStatePolicy =
  | 'none' // stateless or non-bypassable
  | 'freeze'; // internal state preserved without advancing while bypassed

export interface ScalarParamSpec {
  kind: 'scalar';
  defaultValue: number;
  min?: number;
  max?: number;
  unit?: string;
  cvModulatable: boolean;
  /** True if changing this parameter requires state/buffer re-initialization */
  structural?: boolean;
}

export interface MatrixParamSpec {
  kind: 'matrix';
  size: number;
  defaultValue: number[][];
  cvModulatable: false;
  structural?: boolean;
  allowRectangular?: boolean;
  allowEmpty?: boolean;
}

export interface NumberArrayParamSpec {
  kind: 'number_array';
  defaultValue: number[];
  min?: number;
  max?: number;
  unit?: string;
  cvModulatable: false;
  structural?: boolean;
  allowEmpty?: boolean;
}

export interface ExpressionParamSpec {
  kind: 'expression';
  defaultValue: string;
  cvModulatable: false;
  structural?: boolean;
}

export type ParamSpec = ScalarParamSpec | MatrixParamSpec | NumberArrayParamSpec | ExpressionParamSpec;

export interface PrimitiveSpec {
  type: DspNodeType;
  label: string;
  category: NodeCategory;
  inputs: DspPort[];
  outputs: DspPort[];
  params: Record<string, ParamSpec>;
  /** Legacy parameter names mapped to canonical parameter names during normalization */
  legacyParamAliases?: Record<string, string>;
  /** Legacy parameter names that are known obsolete and ignored with INFO diagnostic */
  ignoredLegacyParams?: string[];
  /** True if current sample output depends instantaneously on current sample input */
  hasDirectFeedthrough: boolean | ((params: Record<string, DspParameterValue>) => boolean);
  /** True if primitive introduces >= 1 sample of intrinsic causal delay on its main audio path */
  hasCausalDelay: boolean | ((params: Record<string, DspParameterValue>) => boolean);
  /** Supports audio/control modulation via dedicated mod port or param-* CV ports */
  supportsModulation: boolean;
  bypassPolicy: BypassPolicy;
  bypassStatePolicy: BypassStatePolicy;
  /** Buffer length in seconds per channel (stereo = 2 buffers), 0 if no delay buffer */
  bufferSecondsPerChannel: number;
  /** Summary of internal state fields for documentation & lifecycle verification */
  internalStateFields: string[];
  /** C++ exporter coverage status as audited in M1.1 */
  cppExportStatus: 'partial' | 'unsupported' | 'divergent';
}

function audioInPort(id: string, index: number, label: string): DspPort {
  return { id, index, direction: 'in', kind: 'audio', channels: 'stereo', label };
}

function modInPort(id: string, index: number, label: string): DspPort {
  return { id, index, direction: 'in', kind: 'control', channels: 'stereo', label };
}

function audioOutPort(id: string, index: number, label: string): DspPort {
  return { id, index, direction: 'out', kind: 'audio', channels: 'stereo', label };
}

function controlOutPort(id: string, index: number, label: string): DspPort {
  return { id, index, direction: 'out', kind: 'control', channels: 'mono', label };
}

function matrixInPorts(size: number): DspPort[] {
  return Array.from({ length: size }, (_, i) => ({
    id: `in-${i + 1}`,
    index: i,
    direction: 'in',
    kind: 'matrix',
    channels: 'stereo',
    label: `IN${i + 1}`,
  }));
}

function matrixOutPorts(size: number): DspPort[] {
  return Array.from({ length: size }, (_, i) => ({
    id: `out-${i + 1}`,
    index: i,
    direction: 'out',
    kind: 'matrix',
    channels: 'stereo',
    label: `OUT${i + 1}`,
  }));
}

function makeCvParamPorts(params: Record<string, ParamSpec>, startIndex: number): DspPort[] {
  const ports: DspPort[] = [];
  let idx = startIndex;
  for (const [name, spec] of Object.entries(params)) {
    if (spec.cvModulatable) {
      ports.push({
        id: `param-${name}`,
        index: idx++,
        direction: 'in',
        kind: 'param',
        channels: 'mono',
        label: `CV:${name}`,
        paramName: name,
      });
    }
  }
  return ports;
}

function getScalarParam(params: Record<string, DspParameterValue>, name: string, fallback: number): number {
  const p = params[name];
  if (p && p.kind === 'scalar' && Number.isFinite(p.value)) {
    return p.value;
  }
  return fallback;
}

export const HADAMARD_4X4: number[][] = [
  [0.5, 0.5, 0.5, 0.5],
  [0.5, -0.5, 0.5, -0.5],
  [0.5, 0.5, -0.5, -0.5],
  [0.5, -0.5, -0.5, 0.5],
];

export const HOUSEHOLDER_8X8: number[][] = [
  [0.75, -0.25, -0.25, -0.25, -0.25, -0.25, -0.25, -0.25],
  [-0.25, 0.75, -0.25, -0.25, -0.25, -0.25, -0.25, -0.25],
  [-0.25, -0.25, 0.75, -0.25, -0.25, -0.25, -0.25, -0.25],
  [-0.25, -0.25, -0.25, 0.75, -0.25, -0.25, -0.25, -0.25],
  [-0.25, -0.25, -0.25, -0.25, 0.75, -0.25, -0.25, -0.25],
  [-0.25, -0.25, -0.25, -0.25, -0.25, 0.75, -0.25, -0.25],
  [-0.25, -0.25, -0.25, -0.25, -0.25, -0.25, 0.75, -0.25],
  [-0.25, -0.25, -0.25, -0.25, -0.25, -0.25, -0.25, 0.75],
];

function buildSpec(
  base: Omit<PrimitiveSpec, 'inputs'> & { baseInputs: DspPort[] },
): PrimitiveSpec {
  const cvPorts = makeCvParamPorts(base.params, base.baseInputs.length);
  const { baseInputs, ...rest } = base;
  return {
    ...rest,
    inputs: [...baseInputs, ...cvPorts],
  };
}

export const PRIMITIVE_SPECS: Record<DspNodeType, PrimitiveSpec> = {
  audioIn: buildSpec({
    type: 'audioIn',
    label: 'Audio In',
    category: 'io',
    baseInputs: [],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {},
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: false,
    bypassPolicy: 'none',
    bypassStatePolicy: 'none',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR'],
    cppExportStatus: 'partial',
  }),

  audioOut: buildSpec({
    type: 'audioOut',
    label: 'Audio Out',
    category: 'io',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [],
    params: {
      gain: { kind: 'scalar', defaultValue: 1.0, min: 0.0, max: 2.0, unit: 'linear', cvModulatable: true },
      limiter: { kind: 'scalar', defaultValue: 1, min: 0, max: 1, unit: 'enum(0|1)', cvModulatable: false },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'none',
    bypassStatePolicy: 'none',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR'],
    cppExportStatus: 'partial',
  }),

  audioFile: buildSpec({
    type: 'audioFile',
    label: 'Audio File Loop',
    category: 'source',
    baseInputs: [],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {},
    hasDirectFeedthrough: false,
    hasCausalDelay: false,
    supportsModulation: false,
    bypassPolicy: 'none',
    bypassStatePolicy: 'none',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'audioFile(L,R,ptr,playing)'],
    cppExportStatus: 'unsupported',
  }),

  knob: buildSpec({
    type: 'knob',
    label: 'Macro Knob',
    category: 'control',
    baseInputs: [],
    outputs: [controlOutPort('out', 0, 'OUT')],
    params: {
      value: { kind: 'scalar', defaultValue: 0.5, min: 0, max: 1, unit: 'normalized', cvModulatable: true },
      minVal: { kind: 'scalar', defaultValue: 0, min: -1000, max: 1000, unit: 'scalar', cvModulatable: true },
      maxVal: { kind: 'scalar', defaultValue: 1, min: -1000, max: 1000, unit: 'scalar', cvModulatable: true },
    },
    hasDirectFeedthrough: false,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'silence',
    bypassStatePolicy: 'none',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR'],
    cppExportStatus: 'unsupported',
  }),

  math: buildSpec({
    type: 'math',
    label: 'Math Expression',
    category: 'control',
    baseInputs: [
      { id: 'in-1', index: 0, direction: 'in', kind: 'control', channels: 'mono', label: 'A (in-1)' },
      { id: 'in-2', index: 1, direction: 'in', kind: 'control', channels: 'mono', label: 'B (in-2)' },
      { id: 'in-3', index: 2, direction: 'in', kind: 'control', channels: 'mono', label: 'C (in-3)' },
      { id: 'in-4', index: 3, direction: 'in', kind: 'control', channels: 'mono', label: 'D (in-4)' },
    ],
    outputs: [controlOutPort('out', 0, 'OUT')],
    params: {
      expression: { kind: 'expression', defaultValue: 'a + b', cvModulatable: false },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'silence',
    bypassStatePolicy: 'none',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'compiledExpr'],
    cppExportStatus: 'unsupported',
  }),

  lfo: buildSpec({
    type: 'lfo',
    label: 'LFO',
    category: 'source',
    baseInputs: [],
    outputs: [controlOutPort('out', 0, 'OUT')],
    params: {
      rate: { kind: 'scalar', defaultValue: 1.0, min: 0.0, max: 20, unit: 'Hz', cvModulatable: true },
      depth: { kind: 'scalar', defaultValue: 1.0, min: 0, max: 100, unit: 'scalar', cvModulatable: true },
    },
    hasDirectFeedthrough: false,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'silence',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'phase'],
    cppExportStatus: 'partial',
  }),

  delay: buildSpec({
    type: 'delay',
    label: 'Delay Line',
    category: 'delay',
    baseInputs: [audioInPort('in-1', 0, 'IN'), modInPort('in-2', 1, 'MOD')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      delayMs: { kind: 'scalar', defaultValue: 50, min: 0.1, max: 2000, unit: 'ms', cvModulatable: true },
      feedback: { kind: 'scalar', defaultValue: 0.0, min: -0.99, max: 0.99, unit: 'linear', cvModulatable: true },
    },
    hasDirectFeedthrough: false,
    hasCausalDelay: true,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 2,
    internalStateFields: ['outL', 'outR', 'bufferL', 'bufferR', 'ptr'],
    cppExportStatus: 'divergent',
  }),

  modDelay: buildSpec({
    type: 'modDelay',
    label: 'Modulated Delay',
    category: 'delay',
    baseInputs: [audioInPort('in-1', 0, 'IN'), modInPort('in-2', 1, 'MOD')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      delayMs: { kind: 'scalar', defaultValue: 20, min: 0.1, max: 2000, unit: 'ms', cvModulatable: true },
      feedback: { kind: 'scalar', defaultValue: 0.5, min: -0.99, max: 0.99, unit: 'linear', cvModulatable: true },
    },
    legacyParamAliases: {
      baseDelay: 'delayMs',
    },
    ignoredLegacyParams: ['modDepth', 'modRate'],
    hasDirectFeedthrough: false,
    hasCausalDelay: true,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 2,
    internalStateFields: ['outL', 'outR', 'bufferL', 'bufferR', 'ptr'],
    cppExportStatus: 'divergent',
  }),

  allpass: buildSpec({
    type: 'allpass',
    label: 'Schroeder All-pass',
    category: 'delay',
    baseInputs: [audioInPort('in-1', 0, 'IN'), modInPort('in-2', 1, 'MOD')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      delayMs: { kind: 'scalar', defaultValue: 5, min: 0.1, max: 100, unit: 'ms', cvModulatable: true },
      gain: { kind: 'scalar', defaultValue: 0.7, min: -0.99, max: 0.99, unit: 'linear', cvModulatable: true },
    },
    // y[n] = -g * x[n] + delayed[n]: has instantaneous feedthrough whenever g !== 0!
    hasDirectFeedthrough: (params) => getScalarParam(params, 'gain', 0.7) !== 0,
    hasCausalDelay: (params) => getScalarParam(params, 'gain', 0.7) === 0,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 2,
    internalStateFields: ['outL', 'outR', 'bufferL', 'bufferR', 'ptr'],
    cppExportStatus: 'divergent',
  }),

  comb: buildSpec({
    type: 'comb',
    label: 'Feedback Comb',
    category: 'delay',
    baseInputs: [audioInPort('in-1', 0, 'IN'), modInPort('in-2', 1, 'MOD')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      delayMs: { kind: 'scalar', defaultValue: 30, min: 0.1, max: 200, unit: 'ms', cvModulatable: true },
      feedback: { kind: 'scalar', defaultValue: 0.8, min: -0.99, max: 0.99, unit: 'linear', cvModulatable: true },
      damping: { kind: 'scalar', defaultValue: 0.2, min: 0, max: 1, unit: 'normalized', cvModulatable: true },
    },
    hasDirectFeedthrough: false,
    hasCausalDelay: true,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 2,
    internalStateFields: ['outL', 'outR', 'bufferL', 'bufferR', 'ptr', 'lastOutL', 'lastOutR'],
    cppExportStatus: 'divergent',
  }),

  multitap: buildSpec({
    type: 'multitap',
    label: 'Multi-Tap Delay',
    category: 'delay',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      t1: { kind: 'scalar', defaultValue: 10, min: 0.1, max: 500, unit: 'ms', cvModulatable: true },
      g1: { kind: 'scalar', defaultValue: 0.5, min: -1, max: 1, unit: 'linear', cvModulatable: true },
      t2: { kind: 'scalar', defaultValue: 25, min: 0.1, max: 500, unit: 'ms', cvModulatable: true },
      g2: { kind: 'scalar', defaultValue: 0.3, min: -1, max: 1, unit: 'linear', cvModulatable: true },
      t3: { kind: 'scalar', defaultValue: 45, min: 0.1, max: 500, unit: 'ms', cvModulatable: true },
      g3: { kind: 'scalar', defaultValue: 0.15, min: -1, max: 1, unit: 'linear', cvModulatable: true },
      t4: { kind: 'scalar', defaultValue: 70, min: 0.1, max: 500, unit: 'ms', cvModulatable: true },
      g4: { kind: 'scalar', defaultValue: 0.05, min: -1, max: 1, unit: 'linear', cvModulatable: true },
    },
    hasDirectFeedthrough: (params) => {
      // If any enabled tap has 0ms delay, multitap reads current sample written at ptr
      const taps: [string, string][] = [['t1', 'g1'], ['t2', 'g2'], ['t3', 'g3'], ['t4', 'g4']];
      return taps.some(([t, g]) => getScalarParam(params, t, 10) <= 0 && getScalarParam(params, g, 0) !== 0);
    },
    hasCausalDelay: (params) => {
      const taps: [string, string][] = [['t1', 'g1'], ['t2', 'g2'], ['t3', 'g3'], ['t4', 'g4']];
      return taps.every(([t, g]) => getScalarParam(params, g, 0) === 0 || getScalarParam(params, t, 10) > 0);
    },
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 2,
    internalStateFields: ['outL', 'outR', 'bufferL', 'bufferR', 'ptr'],
    cppExportStatus: 'unsupported',
  }),

  pitchShift: buildSpec({
    type: 'pitchShift',
    label: 'Pitch Shifter',
    category: 'modulation',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      semitones: { kind: 'scalar', defaultValue: 12, min: -24, max: 24, unit: 'semitones', cvModulatable: true },
      windowMs: { kind: 'scalar', defaultValue: 50, min: 10, max: 200, unit: 'ms', cvModulatable: true },
      mix: { kind: 'scalar', defaultValue: 1.0, min: 0, max: 1, unit: 'normalized', cvModulatable: true },
    },
    // M1.2: reads at delay >= 1 sample before writing current sample; direct feedthrough only when mix < 1
    hasDirectFeedthrough: (params) => getScalarParam(params, 'mix', 1.0) < 1.0,
    hasCausalDelay: (params) => getScalarParam(params, 'mix', 1.0) >= 1.0,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 2,
    internalStateFields: ['outL', 'outR', 'bufferL', 'bufferR', 'ptr', 'phase'],
    cppExportStatus: 'partial',
  }),

  lpf: buildSpec({
    type: 'lpf',
    label: 'Low-Pass Filter',
    category: 'filter',
    baseInputs: [audioInPort('in-1', 0, 'IN'), modInPort('in-2', 1, 'MOD')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      cutoff: { kind: 'scalar', defaultValue: 5000, min: 20, max: 20000, unit: 'Hz', cvModulatable: true },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'z1L', 'z1R'],
    cppExportStatus: 'divergent',
  }),

  hpf: buildSpec({
    type: 'hpf',
    label: 'High-Pass Filter',
    category: 'filter',
    baseInputs: [audioInPort('in-1', 0, 'IN'), modInPort('in-2', 1, 'MOD')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      cutoff: { kind: 'scalar', defaultValue: 100, min: 20, max: 20000, unit: 'Hz', cvModulatable: true },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'z1L', 'z1R', 'lastXL', 'lastXR'],
    cppExportStatus: 'divergent',
  }),

  damping: buildSpec({
    type: 'damping',
    label: 'Loop Damping Filter',
    category: 'filter',
    baseInputs: [audioInPort('in-1', 0, 'IN'), modInPort('in-2', 1, 'MOD')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      cutoff: { kind: 'scalar', defaultValue: 5000, min: 20, max: 20000, unit: 'Hz', cvModulatable: true },
      filterType: { kind: 'scalar', defaultValue: 0, min: 0, max: 1, unit: 'enum(0=LP|1=HP)', cvModulatable: false },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'z1L', 'z1R', 'lastXL', 'lastXR'],
    cppExportStatus: 'unsupported',
  }),

  biquad: buildSpec({
    type: 'biquad',
    label: 'Parametric EQ',
    category: 'filter',
    baseInputs: [audioInPort('in-1', 0, 'IN'), modInPort('in-2', 1, 'MOD')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      filterType: { kind: 'scalar', defaultValue: 0, min: 0, max: 6, unit: 'enum(0..6)', cvModulatable: false },
      freq: { kind: 'scalar', defaultValue: 1000, min: 20, max: 20000, unit: 'Hz', cvModulatable: true },
      q: { kind: 'scalar', defaultValue: 0.707, min: 0.1, max: 10, unit: 'Q', cvModulatable: true },
      gain: { kind: 'scalar', defaultValue: 0, min: -24, max: 24, unit: 'dB', cvModulatable: true },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'x1L', 'x2L', 'y1L', 'y2L', 'x1R', 'x2R', 'y1R', 'y2R'],
    cppExportStatus: 'divergent',
  }),

  fdn4: buildSpec({
    type: 'fdn4',
    label: '4x4 Matrix Mixer',
    category: 'matrix',
    baseInputs: matrixInPorts(4),
    outputs: matrixOutPorts(4),
    params: {
      decay: { kind: 'scalar', defaultValue: 0.8, min: 0.0, max: 1.0, unit: 'linear', cvModulatable: true },
      matrix: { kind: 'matrix', size: 4, defaultValue: HADAMARD_4X4, cvModulatable: false },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'passthrough-multi',
    bypassStatePolicy: 'none',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'outs[4]'],
    cppExportStatus: 'divergent',
  }),

  fdn8: buildSpec({
    type: 'fdn8',
    label: '8x8 Matrix Mixer',
    category: 'matrix',
    baseInputs: matrixInPorts(8),
    outputs: matrixOutPorts(8),
    params: {
      decay: { kind: 'scalar', defaultValue: 0.8, min: 0.0, max: 1.0, unit: 'linear', cvModulatable: true },
      matrix: { kind: 'matrix', size: 8, defaultValue: HOUSEHOLDER_8X8, cvModulatable: false },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'passthrough-multi',
    bypassStatePolicy: 'none',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'outs[8]'],
    cppExportStatus: 'unsupported',
  }),

  mixer: buildSpec({
    type: 'mixer',
    label: '4-Channel Mixer',
    category: 'mixer',
    baseInputs: [
      audioInPort('in-1', 0, 'IN1'),
      audioInPort('in-2', 1, 'IN2'),
      audioInPort('in-3', 2, 'IN3'),
      audioInPort('in-4', 3, 'IN4'),
    ],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      gain1: { kind: 'scalar', defaultValue: 1.0, min: 0, max: 2, unit: 'linear', cvModulatable: true },
      gain2: { kind: 'scalar', defaultValue: 1.0, min: 0, max: 2, unit: 'linear', cvModulatable: true },
      gain3: { kind: 'scalar', defaultValue: 1.0, min: 0, max: 2, unit: 'linear', cvModulatable: true },
      gain4: { kind: 'scalar', defaultValue: 1.0, min: 0, max: 2, unit: 'linear', cvModulatable: true },
      masterGain: { kind: 'scalar', defaultValue: 1.0, min: 0, max: 2, unit: 'linear', cvModulatable: true },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'sum-passthrough',
    bypassStatePolicy: 'none',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR'],
    cppExportStatus: 'partial',
  }),

  clamp: buildSpec({
    type: 'clamp',
    label: 'Clamper / Saturator',
    category: 'dynamics',
    baseInputs: [audioInPort('in-1', 0, 'IN'), modInPort('in-2', 1, 'MOD')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      mode: { kind: 'scalar', defaultValue: 1, min: 0, max: 2, unit: 'enum(0=Hard|1=Soft|2=Comp)', cvModulatable: false },
      threshold: { kind: 'scalar', defaultValue: 1.0, min: 0.01, max: 2.0, unit: 'linear', cvModulatable: true },
      drive: { kind: 'scalar', defaultValue: 1.0, min: 0.0, max: 10.0, unit: 'linear', cvModulatable: true },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'env'],
    cppExportStatus: 'divergent',
  }),

  envelope: buildSpec({
    type: 'envelope',
    label: 'Envelope Follower',
    category: 'control',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [controlOutPort('out', 0, 'OUT')],
    params: {
      attack: { kind: 'scalar', defaultValue: 10, min: 1, max: 500, unit: 'ms', cvModulatable: true },
      release: { kind: 'scalar', defaultValue: 100, min: 1, max: 2000, unit: 'ms', cvModulatable: true },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'silence',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'env'],
    cppExportStatus: 'unsupported',
  }),

  stereoWidth: buildSpec({
    type: 'stereoWidth',
    label: 'Stereo Spreader',
    category: 'spatial',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      width: { kind: 'scalar', defaultValue: 1.0, min: 0, max: 3, unit: 'linear', cvModulatable: true },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'none',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR'],
    cppExportStatus: 'unsupported',
  }),

  panner: buildSpec({
    type: 'panner',
    label: 'Auto-Panner',
    category: 'spatial',
    baseInputs: [audioInPort('in-1', 0, 'IN'), modInPort('in-2', 1, 'MOD')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      pan: { kind: 'scalar', defaultValue: 0, min: -1, max: 1, unit: 'normalized', cvModulatable: true },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'none',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR'],
    cppExportStatus: 'unsupported',
  }),

  chorus: buildSpec({
    type: 'chorus',
    label: 'Chorus',
    category: 'modulation',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      rate: { kind: 'scalar', defaultValue: 1.5, min: 0.1, max: 10, unit: 'Hz', cvModulatable: true },
      depth: { kind: 'scalar', defaultValue: 3.0, min: 0, max: 20, unit: 'ms', cvModulatable: true },
      mix: { kind: 'scalar', defaultValue: 0.5, min: 0, max: 1, unit: 'normalized', cvModulatable: true },
    },
    hasDirectFeedthrough: (params) => getScalarParam(params, 'mix', 0.5) < 1.0,
    hasCausalDelay: (params) => getScalarParam(params, 'mix', 0.5) >= 1.0,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 1,
    internalStateFields: ['outL', 'outR', 'bufferL', 'bufferR', 'ptr', 'phase1', 'phase2', 'phase3'],
    cppExportStatus: 'unsupported',
  }),

  tremolo: buildSpec({
    type: 'tremolo',
    label: 'Tremolo',
    category: 'modulation',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      rate: { kind: 'scalar', defaultValue: 4.0, min: 0.1, max: 20, unit: 'Hz', cvModulatable: true },
      depth: { kind: 'scalar', defaultValue: 0.8, min: 0, max: 1, unit: 'normalized', cvModulatable: true },
      stereoPhase: { kind: 'scalar', defaultValue: 0, min: 0, max: 180, unit: 'degrees', cvModulatable: true },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'phase'],
    cppExportStatus: 'unsupported',
  }),

  phaser: buildSpec({
    type: 'phaser',
    label: 'Phaser',
    category: 'modulation',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      rate: { kind: 'scalar', defaultValue: 0.5, min: 0.01, max: 10, unit: 'Hz', cvModulatable: true },
      depth: { kind: 'scalar', defaultValue: 0.8, min: 0, max: 1, unit: 'normalized', cvModulatable: true },
      feedback: { kind: 'scalar', defaultValue: 0.4, min: -0.9, max: 0.9, unit: 'linear', cvModulatable: true },
      mix: { kind: 'scalar', defaultValue: 0.5, min: 0, max: 1, unit: 'normalized', cvModulatable: true },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'phase', 'z1L[8]', 'z1R[8]'],
    cppExportStatus: 'unsupported',
  }),

  oscilloscope: buildSpec({
    type: 'oscilloscope',
    label: 'Oscilloscope',
    category: 'analyzer',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {},
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: false,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'vizBuffer[1024]', 'vizPtr', 'lastPostTime'],
    cppExportStatus: 'unsupported',
  }),

  spectrum: buildSpec({
    type: 'spectrum',
    label: 'Spectrum Analyzer',
    category: 'analyzer',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {},
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: false,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'vizBuffer[1024]', 'vizPtr', 'lastPostTime'],
    cppExportStatus: 'unsupported',
  }),

  latency: buildSpec({
    type: 'latency',
    label: 'Latency Analyzer',
    category: 'analyzer',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {},
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: false,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR', 'pingTriggered', 'pingActive', 'pingTimer'],
    cppExportStatus: 'partial',
  }),

  diffuserBank: buildSpec({
    type: 'diffuserBank',
    label: 'Diffuser Bank (Causal)',
    category: 'delay',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      stages: { kind: 'scalar', defaultValue: 4, min: 2, max: 8, cvModulatable: false, structural: true },
      strategy: { kind: 'scalar', defaultValue: 2, min: 0, max: 4, cvModulatable: false, structural: true },
      minDelayMs: { kind: 'scalar', defaultValue: 3.2, min: 0.5, max: 50, unit: 'ms', cvModulatable: false, structural: true },
      maxDelayMs: { kind: 'scalar', defaultValue: 18.5, min: 1.0, max: 100, unit: 'ms', cvModulatable: false, structural: true },
      gain: { kind: 'scalar', defaultValue: 0.65, min: -0.95, max: 0.95, cvModulatable: true },
      pattern: { kind: 'scalar', defaultValue: 2, min: 0, max: 4, cvModulatable: false, structural: true },
      seed: { kind: 'scalar', defaultValue: 1337, min: 1, max: 99999, cvModulatable: false, structural: true },
      stereoSpread: { kind: 'scalar', defaultValue: 0, min: 0, max: 1, cvModulatable: false, structural: true },
    },
    hasDirectFeedthrough: (params) => {
      const g = params.gain;
      return !(g && g.kind === 'scalar' && g.value === 0);
    },
    hasCausalDelay: true,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0.8,
    internalStateFields: ['bufferL[]', 'bufferR[]', 'stageOffset[8]', 'stageLenL[8]', 'stageLenR[8]', 'stagePtrL[8]', 'stagePtrR[8]', 'stageMult[8]'],
    cppExportStatus: 'unsupported',
  }),

  nestedAllpass: buildSpec({
    type: 'nestedAllpass',
    label: 'Nested All-Pass (Causal)',
    category: 'delay',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      levels: { kind: 'scalar', defaultValue: 2, min: 2, max: 3, cvModulatable: false, structural: true },
      outerDelayMs: { kind: 'scalar', defaultValue: 14.3, min: 0.5, max: 100, unit: 'ms', cvModulatable: false, structural: true },
      outerGain: { kind: 'scalar', defaultValue: 0.62, min: -0.95, max: 0.95, cvModulatable: true },
      midDelayMs: { kind: 'scalar', defaultValue: 7.7, min: 0.5, max: 80, unit: 'ms', cvModulatable: false, structural: true },
      midGain: { kind: 'scalar', defaultValue: 0.55, min: -0.95, max: 0.95, cvModulatable: true },
      innerDelayMs: { kind: 'scalar', defaultValue: 4.1, min: 0.5, max: 60, unit: 'ms', cvModulatable: false, structural: true },
      innerGain: { kind: 'scalar', defaultValue: 0.68, min: -0.95, max: 0.95, cvModulatable: true },
    },
    hasDirectFeedthrough: (params) => {
      const g = params.outerGain;
      return !(g && g.kind === 'scalar' && g.value === 0);
    },
    hasCausalDelay: true,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0.25,
    internalStateFields: ['bufferL[]', 'bufferR[]', 'levels', 'ptrOut', 'ptrMid', 'ptrIn'],
    cppExportStatus: 'unsupported',
  }),

  modAllpass: buildSpec({
    type: 'modAllpass',
    label: 'Modulated All-Pass (Causal)',
    category: 'modulation',
    baseInputs: [audioInPort('in-1', 0, 'IN'), modInPort('in-2', 1, 'MOD')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      delayMs: { kind: 'scalar', defaultValue: 11.7, min: 1.0, max: 100, unit: 'ms', cvModulatable: true },
      gain: { kind: 'scalar', defaultValue: 0.65, min: -0.95, max: 0.95, cvModulatable: true },
      modRateHz: { kind: 'scalar', defaultValue: 0.55, min: 0, max: 10, unit: 'Hz', cvModulatable: true },
      modDepthMs: { kind: 'scalar', defaultValue: 0.65, min: 0, max: 8, unit: 'ms', cvModulatable: true },
      stereoPhaseDeg: { kind: 'scalar', defaultValue: 90, min: 0, max: 360, unit: 'deg', cvModulatable: false },
      interpMode: { kind: 'scalar', defaultValue: 1, min: 0, max: 1, cvModulatable: false },
    },
    hasDirectFeedthrough: (params) => {
      const g = params.gain;
      return !(g && g.kind === 'scalar' && g.value === 0);
    },
    hasCausalDelay: true,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0.12,
    internalStateFields: ['bufferL[]', 'bufferR[]', 'ptr', 'lfoPhase'],
    cppExportStatus: 'unsupported',
  }),

  stereoRotate: buildSpec({
    type: 'stereoRotate',
    label: 'Stereo Rotate (Causal)',
    category: 'spatial',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      angleDeg: { kind: 'scalar', defaultValue: 35, min: -180, max: 180, unit: 'deg', cvModulatable: true },
    },
    hasDirectFeedthrough: true,
    hasCausalDelay: false,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'none',
    bufferSecondsPerChannel: 0,
    internalStateFields: ['outL', 'outR'],
    cppExportStatus: 'unsupported',
  }),

  stereoFdn: buildSpec({
    type: 'stereoFdn',
    label: 'True Stereo FDN (Causal)',
    category: 'matrix',
    baseInputs: [audioInPort('in', 0, 'IN')],
    outputs: [audioOutPort('out', 0, 'OUT')],
    params: {
      dimension: { kind: 'scalar', defaultValue: 4, min: 2, max: 8, cvModulatable: false, structural: true },
      matrixFamily: { kind: 'scalar', defaultValue: 4, min: 0, max: 9, cvModulatable: false, structural: true },
      sparseMode: { kind: 'scalar', defaultValue: 0, min: 0, max: 3, cvModulatable: false, structural: true },
      injectionFamily: { kind: 'scalar', defaultValue: 0, min: 0, max: 5, cvModulatable: false, structural: true },
      extractionFamily: { kind: 'scalar', defaultValue: 1, min: 0, max: 6, cvModulatable: false, structural: true },
      coupling: { kind: 'scalar', defaultValue: 0, min: 0, max: 4, cvModulatable: false, structural: true },
      delayStrategy: { kind: 'scalar', defaultValue: 2, min: 0, max: 4, cvModulatable: false, structural: true },
      minDelayMs: { kind: 'scalar', defaultValue: 11.3, min: 1.0, max: 200, unit: 'ms', cvModulatable: false, structural: true },
      maxDelayMs: { kind: 'scalar', defaultValue: 37.9, min: 2.0, max: 400, unit: 'ms', cvModulatable: false, structural: true },
      feedbackGain: { kind: 'scalar', defaultValue: 0.84, min: -1.05, max: 1.05, unit: 'linear', cvModulatable: true },
      damping: { kind: 'scalar', defaultValue: 0.18, min: 0, max: 0.98, unit: 'coeff', cvModulatable: true },
      dryMix: { kind: 'scalar', defaultValue: 0, min: 0, max: 2, unit: 'linear', cvModulatable: true },
      wetMix: { kind: 'scalar', defaultValue: 1, min: 0, max: 2, unit: 'linear', cvModulatable: true },
      freeze: { kind: 'scalar', defaultValue: 0, min: 0, max: 1, unit: 'flag', cvModulatable: false },
      seed: { kind: 'scalar', defaultValue: 1337, min: 1, max: 99999, cvModulatable: false, structural: true },
      matrixA: { kind: 'matrix', size: 0, defaultValue: [], cvModulatable: false, structural: true, allowRectangular: true, allowEmpty: true },
      matrixB: { kind: 'matrix', size: 0, defaultValue: [], cvModulatable: false, structural: true, allowRectangular: true, allowEmpty: true },
      matrixC: { kind: 'matrix', size: 0, defaultValue: [], cvModulatable: false, structural: true, allowRectangular: true, allowEmpty: true },
      matrixD: { kind: 'matrix', size: 0, defaultValue: [], cvModulatable: false, structural: true, allowRectangular: true, allowEmpty: true },
      customDelaysMs: { kind: 'number_array', defaultValue: [], min: 0.2, max: 2000, unit: 'ms', cvModulatable: false, structural: true, allowEmpty: true },
      sizeScale: { kind: 'scalar', defaultValue: 1.0, min: 0.25, max: 4.0, unit: 'x', cvModulatable: false, structural: true },
      absorptionMode: { kind: 'scalar', defaultValue: 0, min: 0, max: 3, cvModulatable: false, structural: true },
      absorptionTopology: { kind: 'scalar', defaultValue: 0, min: 0, max: 2, cvModulatable: false, structural: true },
      rt60Sec: { kind: 'scalar', defaultValue: 2.0, min: 0.05, max: 60.0, unit: 's', cvModulatable: false },
      hfDecayRatio: { kind: 'scalar', defaultValue: 0.5, min: 0.05, max: 2.0, unit: 'ratio', cvModulatable: false },
      lfDecayRatio: { kind: 'scalar', defaultValue: 1.0, min: 0.1, max: 2.5, unit: 'ratio', cvModulatable: false },
      lfCrossoverHz: { kind: 'scalar', defaultValue: 250, min: 40, max: 2000, unit: 'Hz', cvModulatable: false },
      hfCrossoverHz: { kind: 'scalar', defaultValue: 3500, min: 500, max: 16000, unit: 'Hz', cvModulatable: false },
      modulationEnabled: { kind: 'scalar', defaultValue: 0, min: 0, max: 1, unit: 'flag', cvModulatable: false, structural: true },
      modulationMode: { kind: 'scalar', defaultValue: 0, min: 0, max: 3, cvModulatable: false, structural: true },
      modDepthMs: { kind: 'scalar', defaultValue: 0, min: 0, max: 8.0, unit: 'ms', cvModulatable: false },
      modRateHz: { kind: 'scalar', defaultValue: 0.45, min: 0.02, max: 12.0, unit: 'Hz', cvModulatable: false },
      modRateSpread: { kind: 'scalar', defaultValue: 0.25, min: 0, max: 0.85, unit: 'ratio', cvModulatable: false },
      modPhaseMode: { kind: 'scalar', defaultValue: 1, min: 0, max: 5, cvModulatable: false, structural: true },
      modSeed: { kind: 'scalar', defaultValue: 1337, min: 1, max: 999999, cvModulatable: false, structural: true },
      modInterpolation: { kind: 'scalar', defaultValue: 2, min: 0, max: 3, cvModulatable: false, structural: true },
      modulationSafetyPolicy: { kind: 'scalar', defaultValue: 1, min: 0, max: 2, cvModulatable: false, structural: true },
      modLineMask: { kind: 'scalar', defaultValue: 0, min: 0, max: 255, cvModulatable: false, structural: true },
      modSmoothCurve: { kind: 'scalar', defaultValue: 0, min: 0, max: 3, cvModulatable: false, structural: true },
      perLineDepthMs: { kind: 'number_array', defaultValue: [], min: 0, max: 8.0, unit: 'ms', cvModulatable: false, structural: true, allowEmpty: true },
      perLineRateHz: { kind: 'number_array', defaultValue: [], min: 0.02, max: 12.0, unit: 'Hz', cvModulatable: false, structural: true, allowEmpty: true },
      perLinePhaseNorm: { kind: 'number_array', defaultValue: [], min: 0, max: 1.0, unit: 'cycles', cvModulatable: false, structural: true, allowEmpty: true },
      perLineSeeds: { kind: 'number_array', defaultValue: [], min: 1, max: 4294967295, cvModulatable: false, structural: true, allowEmpty: true },
    },
    hasDirectFeedthrough: (params) => {
      const dm = params.dryMix;
      const hasDry = Boolean(dm && dm.kind === 'scalar' && dm.value !== 0);
      const md = params.matrixD;
      const hasCustomD = Boolean(
        md &&
          md.kind === 'matrix' &&
          md.value.length > 0 &&
          md.value.some((row) => row.some((v) => Number.isFinite(v) && Math.abs(v) > 0)),
      );
      return hasDry || hasCustomD;
    },
    hasCausalDelay: true,
    supportsModulation: true,
    bypassPolicy: 'passthrough',
    bypassStatePolicy: 'freeze',
    bufferSecondsPerChannel: 0.25,
    internalStateFields: [
      'monoDelayPool[]',
      'lineOffsets[8]',
      'lineCaps[8]',
      'lineDelays[8]',
      'linePtrs[8]',
      'lpState[8]',
      'rVec[8]',
      'aOut[8]',
    ],
    cppExportStatus: 'unsupported',
  }),
};

export function isDspNodeType(value: unknown): value is DspNodeType {
  return typeof value === 'string' && value in PRIMITIVE_SPECS;
}

export function nodeHasDirectFeedthrough(
  type: DspNodeType,
  params: Record<string, DspParameterValue>,
  bypassed: boolean,
): boolean {
  const spec = PRIMITIVE_SPECS[type];
  if (bypassed) {
    // Bypassed pass-through nodes connect input straight to output with zero delay!
    return (
      spec.bypassPolicy === 'passthrough' ||
      spec.bypassPolicy === 'passthrough-multi' ||
      spec.bypassPolicy === 'sum-passthrough'
    );
  }
  return typeof spec.hasDirectFeedthrough === 'function'
    ? spec.hasDirectFeedthrough(params)
    : spec.hasDirectFeedthrough;
}

export function nodeBreaksAlgebraicCycle(
  type: DspNodeType,
  params: Record<string, DspParameterValue>,
  bypassed: boolean,
): boolean {
  if (bypassed) return false;
  const spec = PRIMITIVE_SPECS[type];
  const causal =
    typeof spec.hasCausalDelay === 'function' ? spec.hasCausalDelay(params) : spec.hasCausalDelay;
  const feedthrough =
    typeof spec.hasDirectFeedthrough === 'function'
      ? spec.hasDirectFeedthrough(params)
      : spec.hasDirectFeedthrough;
  return causal && !feedthrough;
}

/**
 * Candles DSP Graph Contract — M1.1
 *
 * Framework-independent, serializable, strictly typed data contract
 * between the visual editor (or headless fixtures) and the DSP runtime.
 * Contains zero React Flow or UI-only dependencies.
 */

export const DSP_GRAPH_SCHEMA_VERSION = 1 as const;

export type DspNodeType =
  | 'audioIn'
  | 'audioOut'
  | 'audioFile'
  | 'delay'
  | 'modDelay'
  | 'allpass'
  | 'comb'
  | 'lpf'
  | 'hpf'
  | 'damping'
  | 'biquad'
  | 'multitap'
  | 'pitchShift'
  | 'fdn4'
  | 'fdn8'
  | 'mixer'
  | 'clamp'
  | 'lfo'
  | 'knob'
  | 'math'
  | 'envelope'
  | 'stereoWidth'
  | 'panner'
  | 'chorus'
  | 'tremolo'
  | 'phaser'
  | 'oscilloscope'
  | 'spectrum'
  | 'latency'
  | 'diffuserBank'
  | 'nestedAllpass'
  | 'modAllpass'
  | 'stereoRotate'
  | 'stereoFdn';

export type NodeCategory =
  | 'io'
  | 'source'
  | 'delay'
  | 'filter'
  | 'matrix'
  | 'mixer'
  | 'dynamics'
  | 'modulation'
  | 'spatial'
  | 'control'
  | 'analyzer';

export type SourceChannelMode = 'both' | 'l' | 'r' | 'mono_sum';
export type TargetChannelMode = 'both' | 'l' | 'r';

export interface ChannelRouting {
  source: SourceChannelMode;
  target: TargetChannelMode;
}

export type PortDirection = 'in' | 'out';
export type PortKind = 'audio' | 'control' | 'param' | 'matrix';
export type PortChannelLayout = 'mono' | 'stereo';

export interface DspPort {
  id: string;
  index: number;
  direction: PortDirection;
  kind: PortKind;
  channels: PortChannelLayout;
  label: string;
  /** Present when kind === 'param' */
  paramName?: string;
}

export type DspParameterValue =
  | { kind: 'scalar'; value: number }
  | { kind: 'matrix'; size: number; rows?: number; cols?: number; value: number[][] }
  | { kind: 'number_array'; value: number[] }
  | { kind: 'expression'; value: string };

export interface DspNode {
  id: string;
  type: DspNodeType;
  inputs: DspPort[];
  outputs: DspPort[];
  parameters: Record<string, DspParameterValue>;
  bypassed: boolean;
}

export interface DspEdge {
  id: string;
  sourceNodeId: string;
  sourcePortId: string;
  targetNodeId: string;
  targetPortId: string;
  routing: ChannelRouting;
}

export interface DspGraph {
  schemaVersion: typeof DSP_GRAPH_SCHEMA_VERSION;
  nodes: DspNode[];
  edges: DspEdge[];
}

export type DiagnosticSeverity = 'ERROR' | 'WARNING' | 'INFO';

export interface DspDiagnostic {
  code: string;
  severity: DiagnosticSeverity;
  message: string;
  nodeId?: string;
  edgeId?: string;
  portId?: string;
  paramName?: string;
}

export type GraphChangeKind = 'visual' | 'parametric' | 'structural';

export interface NormalizedGraphResult {
  graph: DspGraph;
  diagnostics: DspDiagnostic[];
  hasErrors: boolean;
  valid: boolean;
  structuralSignature: string;
  parameterSignature: string;
}

/**
 * Plain structural inputs accepted by normalizeDspGraph.
 * Intentionally decoupled from @xyflow/react types.
 */
export interface VisualParamEntry {
  value: unknown;
  type?: string;
  size?: number;
  min?: number;
  max?: number;
  step?: number;
  label?: string;
  exposed?: boolean;
}

export interface VisualNodeLike {
  id: string;
  type?: string;
  data?: {
    type?: string;
    label?: string;
    bypassed?: boolean;
    macroId?: string;
    inputs?: number;
    outputs?: number;
    params?: Record<string, VisualParamEntry | Record<string, VisualParamEntry>>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface VisualEdgeLike {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  data?: {
    sourceChannel?: string;
    targetChannel?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface MacroPortLike {
  id: string;
  internalNodeId: string;
  internalHandle: string;
}

export interface MacroDefLike {
  id: string;
  name: string;
  nodes: VisualNodeLike[];
  edges: VisualEdgeLike[];
  inPorts: MacroPortLike[];
  outPorts: MacroPortLike[];
}

export interface RuntimeFault {
  code: string;
  nodeId?: string;
  message: string;
  sampleIndex: number;
}

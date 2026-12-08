import { DspGraph, DspNode, RuntimeFault } from '../contract/types';
import { CompileMathExprResult, MathExprNode } from '../math/safeExpression';

export interface KernelMessage {
  type: 'VIZ_DATA' | 'PEAK_DATA' | 'LATENCY_RESULT' | 'RUNTIME_FAULT';
  id?: string;
  buffer?: Float32Array;
  peakL?: number;
  peakR?: number;
  latencyMs?: number;
  code?: string;
  message?: string;
  nodeId?: string;
  sampleIndex?: number;
}

export interface KernelLifecycleStats {
  created: number;
  reused: number;
  reinitialized: number;
  destroyed: number;
  audioFilesCleaned: number;
  paramUpdates: number;
  graphRebuilds: number;
}

export interface KernelMemoryStats {
  nodeCount: number;
  edgeCount: number;
  activeStates: number;
  bufferBytes: number;
  audioFileBytes: number;
  totalBytes: number;
}

export interface KernelNodeState {
  nodeId: string;
  nodeType: string;
  sampleRate: number;
  bufferCapacity: number;
  outputCount: number;
  outL: number;
  outR: number;
  outs?: { L: number; R: number }[];
  bufferL?: Float32Array;
  bufferR?: Float32Array;
  ptr?: number;
  phase?: number;
  [key: string]: unknown;
}

export interface ReverbDspKernelOptions {
  sampleRate?: number;
  onMessage?: (msg: KernelMessage) => void;
  getCurrentTime?: () => number;
}

export interface ReverbDspKernelInstance {
  sampleRate: number;
  state: Record<string, KernelNodeState>;
  audioFiles: Record<string, { L: Float32Array; R: Float32Array; ptr: number; playing: boolean }>;
  faults: RuntimeFault[];
  lifecycleStats: KernelLifecycleStats;
  generation: number;
  sampleCounter: number;
  setGraph(graph: DspGraph, sampleRate?: number, options?: { resetState?: boolean }): void;
  updateParameters(nodes: Pick<DspNode, 'id' | 'parameters'>[]): void;
  resetAllStates(): void;
  setAudioFile(id: string, bufferL: Float32Array, bufferR: Float32Array, playing: boolean): void;
  playAudioFile(id: string, playing: boolean, resetPtr?: boolean): void;
  triggerLatencyPing(id: string): void;
  readCubic(buffer: Float32Array, readPtr: number): number;
  getMemoryStats(): KernelMemoryStats;
  processBlock(
    inL: Float32Array | null,
    inR: Float32Array | null,
    outL: Float32Array | null,
    outR: Float32Array | null,
    numSamples: number,
  ): void;
}

export interface DspKernelModule {
  compileSafeMathExpression(rawSource: string): CompileMathExprResult;
  evaluateSafeMathAst(node: MathExprNode, a: number, b: number, c: number, d: number): number;
  ReverbDspKernel: new (options?: ReverbDspKernelOptions) => ReverbDspKernelInstance;
}

export declare function createDspKernelModule(): DspKernelModule;

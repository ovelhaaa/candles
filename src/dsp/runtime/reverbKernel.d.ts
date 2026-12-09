import { DspGraph, DspNode, RuntimeFault } from '../contract/types';
import { CompileMathExprResult, MathExprNode } from '../math/safeExpression';
import { MemoryProfile } from '../memory/bufferPolicy';
import { TelemetryMode } from '../diagnostics/energyMonitor';
import { InterpolationMode } from '../interpolation/interpolators';

export interface KernelBufferLimitEvent {
  nodeId: string;
  nodeType: string;
  param: string;
  hitCount: number;
  maxRequestedSamples: number;
  maxRequestedMs: number;
  effectiveMaxSamples: number;
  effectiveMaxMs: number;
  capacitySamples: number;
  lastSampleIndex: number;
}

export interface KernelMessage {
  type: 'VIZ_DATA' | 'PEAK_DATA' | 'LATENCY_RESULT' | 'RUNTIME_FAULT' | 'BUFFER_LIMIT_HIT';
  id?: string;
  buffer?: Float32Array;
  peakL?: number;
  peakR?: number;
  latencyMs?: number;
  code?: string;
  message?: string;
  nodeId?: string;
  sampleIndex?: number;
  events?: KernelBufferLimitEvent[];
}

export interface KernelLifecycleStats {
  created: number;
  reused: number;
  reinitialized: number;
  destroyed: number;
  audioFilesCleaned: number;
  paramUpdates: number;
  graphRebuilds: number;
  bufferResizes: number;
  reallocationsDuringProcess: number;
}

export interface KernelNodeMemoryBreakdown {
  nodeId: string;
  nodeType: string;
  capacitySamples: number;
  allocatedBytes: number;
  requestedDelayMs: number;
  modulationMarginMs: number;
}

export interface KernelMemoryStats {
  profile: MemoryProfile;
  nodeCount: number;
  edgeCount: number;
  activeStates: number;
  bufferBytes: number;
  audioFileBytes: number;
  totalBytes: number;
  bufferResizes: number;
  reallocationsDuringProcess: number;
  perNode: KernelNodeMemoryBreakdown[];
}

export interface KernelNodeTelemetry {
  nodeId: string;
  nodeType: string;
  peak: number;
  rms: number;
  lastWindowEnergy: number;
  prevWindowEnergy: number;
  windowGrowthRatio: number;
  windowEnergies: number[];
  excessiveAmplitudeCount: number;
  nonFiniteCount: number;
  recoveryCount: number;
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
  memoryProfile?: MemoryProfile;
  telemetryMode?: TelemetryMode;
  enableParamSmoothing?: boolean;
  interpolationMode?: InterpolationMode;
}

export interface ReverbDspKernelInstance {
  sampleRate: number;
  memoryProfile: MemoryProfile;
  telemetryMode: TelemetryMode;
  enableParamSmoothing: boolean;
  interpolationMode: InterpolationMode;
  state: Record<string, KernelNodeState>;
  audioFiles: Record<string, { L: Float32Array; R: Float32Array; ptr: number; playing: boolean }>;
  faults: RuntimeFault[];
  totalFaultCount: number;
  totalBufferLimitHits: number;
  lifecycleStats: KernelLifecycleStats;
  generation: number;
  sampleCounter: number;
  setGraph(graph: DspGraph, sampleRate?: number, options?: { resetState?: boolean }): void;
  updateParameters(nodes: Pick<DspNode, 'id' | 'parameters'>[]): void;
  resetAllStates(): void;
  setMemoryProfile(profile: MemoryProfile): void;
  setTelemetryMode(mode: TelemetryMode): void;
  resetTelemetry(): void;
  getTelemetrySnapshot(): Record<string, KernelNodeTelemetry>;
  getBufferLimitDiagnostics(): KernelBufferLimitEvent[];
  resetBufferLimitDiagnostics(): void;
  getInternalBufferEnergy(): { totalEnergy: number; peakAbs: number; bufferNodesChecked: number };
  setAudioFile(id: string, bufferL: Float32Array, bufferR: Float32Array, playing: boolean): void;
  playAudioFile(id: string, playing: boolean, resetPtr?: boolean): void;
  triggerLatencyPing(id: string): void;
  readLinear(buffer: Float32Array, writePtr: number, delaySamples: number, writeBeforeRead?: boolean): number;
  readCubicSafe(buffer: Float32Array, writePtr: number, delaySamples: number, writeBeforeRead?: boolean): number;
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

export interface RuntimePolicyConstants {
  interpolatorGuardSamples: number;
  overflowLimit: number;
  nyquistRatio: number;
  maxCutoffHz: number;
  minCutoffHz: number;
  delayFeedback: [number, number];
  combFeedback: [number, number];
  combDamping: [number, number];
  allpassGain: [number, number];
  biquadQ: [number, number];
  biquadGainDb: [number, number];
  fdnDecay: [number, number];
  pitchSemitones: [number, number];
  pitchWindowMs: [number, number];
  pitchMix: [number, number];
  clampDrive: [number, number];
  clampThreshold: [number, number];
  chorusRate: [number, number];
  chorusDepthMs: [number, number];
  phaserFeedback: [number, number];
  mixerGain: [number, number];
  audioOutGain: [number, number];
}

export interface DspKernelModule {
  compileSafeMathExpression(rawSource: string): CompileMathExprResult;
  evaluateSafeMathAst(node: MathExprNode, a: number, b: number, c: number, d: number): number;
  ReverbDspKernel: new (options?: ReverbDspKernelOptions) => ReverbDspKernelInstance;
  RUNTIME_POLICY_CONSTANTS: RuntimePolicyConstants;
  computeBufferRequirement: (
    nodeType: string,
    params: Record<string, number>,
    sampleRate: number,
    isModulated: boolean,
    profile: MemoryProfile,
  ) => {
    requestedDelayMs: number;
    modulationMarginMs: number;
    requiredSamples: number;
    interpolationGuardSamples: number;
    capacitySamples: number;
    allocatedBytes: number;
    profile: MemoryProfile;
  } | null;
  classifyMatrixFastPath: (
    mat: number[][],
    size: number,
  ) => { kind: string; perm: Int32Array | null; flat: Float64Array | null };
  readDelayLinearRaw: (buffer: Float32Array, len: number, writePtr: number, delaySamples: number) => number;
  readDelayCubicSafeRaw: (
    buffer: Float32Array,
    len: number,
    writePtr: number,
    delaySamples: number,
    writeBeforeRead: boolean,
  ) => number;
}

export declare function createDspKernelModule(): DspKernelModule;

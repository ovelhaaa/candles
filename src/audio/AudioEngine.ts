import { workletCode } from './workletCode';
import {
  DspDiagnostic,
  GraphChangeKind,
  MacroDefLike,
  NormalizedGraphResult,
  RuntimeFault,
  VisualEdgeLike,
  VisualNodeLike,
} from '../dsp/contract/types';
import { classifyGraphChange, normalizeDspGraph } from '../dsp/graph/normalizeGraph';
import {
  createDspKernelModule,
  KernelBufferLimitEvent,
  KernelNodeTelemetry,
} from '../dsp/runtime/reverbKernel.js';
import { runAcousticAnalysis } from '../dsp/analysis';

const sharedKernelModule = createDspKernelModule();

export interface GraphSyncResult {
  applied: boolean;
  changeKind: GraphChangeKind;
  normalized: NormalizedGraphResult;
}

export interface IrAnalysisOptions {
  sampleRate?: number;
  disableLimiter?: boolean;
  blockSize?: number;
}

export interface IrAnalysisResult {
  buffer: AudioBuffer | null;
  channelL: Float32Array;
  channelR: Float32Array;
  sampleRate: number;
  rt60: number;
  rt60L: number;
  rt60R: number;
  edc: Float32Array;
  edcR: Float32Array;
  peakL: number;
  peakR: number;
  diagnostics: DspDiagnostic[];
  telemetry: Record<string, KernelNodeTelemetry>;
  faultCount: number;
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  workletNode: AudioWorkletNode | null = null;
  isPlaying = false;

  osc: OscillatorNode | null = null;
  gain: GainNode | null = null;

  vizListeners: Record<string, ((buffer: Float32Array) => void)[]> = {};
  peakListeners: ((peakL: number, peakR: number) => void)[] = [];
  latencyListeners: Record<string, ((latencyMs: number) => void)[]> = {};
  faultListeners: ((fault: RuntimeFault) => void)[] = [];
  bufferLimitListeners: ((events: KernelBufferLimitEvent[]) => void)[] = [];
  lastBufferLimitEvents: KernelBufferLimitEvent[] = [];

  mediaRecorder: MediaRecorder | null = null;
  recordedChunks: Blob[] = [];
  isRecording = false;
  mediaDest: MediaStreamAudioDestinationNode | null = null;

  lastNormalized: NormalizedGraphResult | null = null;
  lastValidNormalized: NormalizedGraphResult | null = null;
  lastDiagnostics: DspDiagnostic[] = [];
  pendingStateReset = false;

  syncStats = {
    visualSkipped: 0,
    parametricUpdates: 0,
    structuralUpdates: 0,
    rejectedInvalid: 0,
  };

  async init() {
    if (this.ctx) return;
    this.ctx = new AudioContext();

    const blob = new Blob([workletCode], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);

    try {
      await this.ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }

    this.workletNode = new AudioWorkletNode(this.ctx, 'reverb-dsp-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });

    this.workletNode.port.onmessage = (e) => {
      if (e.data.type === 'VIZ_DATA') {
        const cbs = this.vizListeners[e.data.id];
        if (cbs) {
          cbs.forEach((cb) => cb(e.data.buffer));
        }
      } else if (e.data.type === 'PEAK_DATA') {
        this.peakListeners.forEach((cb) => cb(e.data.peakL, e.data.peakR));
      } else if (e.data.type === 'LATENCY_RESULT') {
        const cbs = this.latencyListeners[e.data.id];
        if (cbs) cbs.forEach((cb) => cb(e.data.latencyMs));
      } else if (e.data.type === 'RUNTIME_FAULT') {
        const fault: RuntimeFault = {
          code: e.data.code,
          nodeId: e.data.nodeId,
          message: e.data.message,
          sampleIndex: e.data.sampleIndex,
        };
        this.faultListeners.forEach((cb) => cb(fault));
      } else if (e.data.type === 'BUFFER_LIMIT_HIT') {
        const events: KernelBufferLimitEvent[] = Array.isArray(e.data.events) ? e.data.events : [];
        this.lastBufferLimitEvents = events;
        this.bufferLimitListeners.forEach((cb) => cb(events));
      }
    };

    this.workletNode.connect(this.ctx.destination);

    // Flush the latest valid normalized graph into the newly initialized worklet
    if (this.lastValidNormalized) {
      this.workletNode.port.postMessage({
        type: 'SET_GRAPH',
        graph: this.lastValidNormalized.graph,
        sampleRate: this.ctx.sampleRate,
        resetState: true,
      });
      this.pendingStateReset = false;
    }
  }

  requestStateResetOnNextSync() {
    this.pendingStateReset = true;
  }

  addVizListener(id: string, cb: (buffer: Float32Array) => void) {
    if (!this.vizListeners[id]) this.vizListeners[id] = [];
    this.vizListeners[id].push(cb);
  }

  removeVizListener(id: string, cb: (buffer: Float32Array) => void) {
    if (this.vizListeners[id]) {
      this.vizListeners[id] = this.vizListeners[id].filter((fn) => fn !== cb);
    }
  }

  addLatencyListener(id: string, cb: (ms: number) => void) {
    if (!this.latencyListeners[id]) this.latencyListeners[id] = [];
    this.latencyListeners[id].push(cb);
  }

  removeLatencyListener(id: string, cb: (ms: number) => void) {
    if (this.latencyListeners[id]) {
      this.latencyListeners[id] = this.latencyListeners[id].filter((fn) => fn !== cb);
    }
  }

  addFaultListener(cb: (fault: RuntimeFault) => void) {
    this.faultListeners.push(cb);
  }

  removeFaultListener(cb: (fault: RuntimeFault) => void) {
    this.faultListeners = this.faultListeners.filter((fn) => fn !== cb);
  }

  addBufferLimitListener(cb: (events: KernelBufferLimitEvent[]) => void) {
    this.bufferLimitListeners.push(cb);
  }

  removeBufferLimitListener(cb: (events: KernelBufferLimitEvent[]) => void) {
    this.bufferLimitListeners = this.bufferLimitListeners.filter((fn) => fn !== cb);
  }

  triggerLatencyPing(id: string) {
    if (this.workletNode) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      this.workletNode.port.postMessage({ type: 'TRIGGER_LATENCY_PING', id });
    }
  }

  addPeakListener(cb: (peakL: number, peakR: number) => void) {
    this.peakListeners.push(cb);
  }

  removePeakListener(cb: (peakL: number, peakR: number) => void) {
    this.peakListeners = this.peakListeners.filter((fn) => fn !== cb);
  }

  async loadAudioFileForNode(id: string, file: File): Promise<AudioBuffer> {
    if (!this.ctx || !this.workletNode) await this.init();

    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await this.ctx!.decodeAudioData(arrayBuffer);

    if (audioBuffer.sampleRate !== this.ctx!.sampleRate) {
      throw new Error(
        `Sample rate mismatch! File is ${audioBuffer.sampleRate}Hz but graph is running at ${this.ctx!.sampleRate}Hz. Please resample your audio.`,
      );
    }

    const bufferL = audioBuffer.getChannelData(0);
    const bufferR = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : bufferL;

    this.workletNode?.port.postMessage({
      type: 'SET_AUDIO_FILE',
      id,
      bufferL,
      bufferR,
      playing: false,
    });

    return audioBuffer;
  }

  async loadAudioUrlForNode(id: string, url: string): Promise<AudioBuffer> {
    if (!this.ctx || !this.workletNode) await this.init();

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to fetch audio: ${response.status} ${response.statusText}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    const audioBuffer = await this.ctx!.decodeAudioData(arrayBuffer);

    if (audioBuffer.sampleRate !== this.ctx!.sampleRate) {
      console.warn(`Sample rate mismatch: ${audioBuffer.sampleRate} vs ${this.ctx!.sampleRate}`);
    }

    const bufferL = audioBuffer.getChannelData(0);
    const bufferR = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : bufferL;

    this.workletNode?.port.postMessage({
      type: 'SET_AUDIO_FILE',
      id,
      bufferL,
      bufferR,
      playing: false,
    });

    return audioBuffer;
  }

  setAudioFilePlaying(id: string, playing: boolean, resetPtr = false) {
    if (!this.workletNode) return;
    if (playing && this.ctx?.state === 'suspended') {
      this.ctx.resume();
    }
    this.workletNode.port.postMessage({
      type: 'PLAY_AUDIO_FILE',
      id,
      playing,
      resetPtr,
    });
  }

  playTestImpulse() {
    if (!this.ctx || !this.workletNode) return;
    if (this.ctx.state === 'suspended') this.ctx.resume();

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.type = 'square';
    osc.frequency.setValueAtTime(400, this.ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(40, this.ctx.currentTime + 0.1);

    gain.gain.setValueAtTime(1, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.1);

    osc.connect(gain);
    gain.connect(this.workletNode);

    osc.start();
    osc.stop(this.ctx.currentTime + 0.1);
  }

  /**
   * Unified normalization & differential sync to the AudioWorklet:
   * - Visual-only edits (move, select, zoom, auto-arrange) do NOT message the worklet.
   * - Parametric edits send lightweight UPDATE_PARAMS (preserving reverb tails/states).
   * - Structural edits send normalized SET_GRAPH (reconciling state lifecycle).
   * - Invalid graphs (ERROR diagnostics) preserve the last valid runtime configuration.
   */
  syncVisualGraph(
    nodes: VisualNodeLike[],
    edges: VisualEdgeLike[],
    macros: Record<string, MacroDefLike> = {},
    options: { force?: boolean; resetState?: boolean } = {},
  ): GraphSyncResult {
    const normalized = normalizeDspGraph(nodes, edges, macros);
    this.lastNormalized = normalized;
    this.lastDiagnostics = normalized.diagnostics;

    if (normalized.hasErrors) {
      this.syncStats.rejectedInvalid++;
      return {
        applied: false,
        changeKind: 'structural',
        normalized,
      };
    }

    const shouldReset = Boolean(options.resetState || this.pendingStateReset);
    const changeKind: GraphChangeKind =
      options.force || shouldReset
        ? 'structural'
        : classifyGraphChange(this.lastValidNormalized, normalized);

    this.lastValidNormalized = normalized;

    if (changeKind === 'visual') {
      this.syncStats.visualSkipped++;
      return { applied: false, changeKind, normalized };
    }

    if (!this.workletNode || !this.ctx) {
      return { applied: false, changeKind, normalized };
    }

    if (changeKind === 'parametric') {
      this.syncStats.parametricUpdates++;
      this.workletNode.port.postMessage({
        type: 'UPDATE_PARAMS',
        nodes: normalized.graph.nodes.map((n) => ({
          id: n.id,
          parameters: n.parameters,
        })),
      });
      return { applied: true, changeKind, normalized };
    }

    this.syncStats.structuralUpdates++;
    this.pendingStateReset = false;
    this.workletNode.port.postMessage({
      type: 'SET_GRAPH',
      graph: normalized.graph,
      sampleRate: this.ctx.sampleRate,
      resetState: shouldReset,
    });
    return { applied: true, changeKind, normalized };
  }

  updateGraph(
    nodes: VisualNodeLike[],
    edges: VisualEdgeLike[],
    macros: Record<string, MacroDefLike> = {},
    options: { force?: boolean; resetState?: boolean } = {},
  ): GraphSyncResult {
    return this.syncVisualGraph(nodes, edges, macros, options);
  }

  panic() {
    if (this.workletNode) {
      this.workletNode.port.postMessage({ type: 'PANIC' });
    }
  }

  async resumeContext() {
    if (this.ctx && this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
  }

  async suspendContext() {
    if (this.ctx && this.ctx.state === 'running') {
      await this.ctx.suspend();
    }
  }

  startRecording() {
    if (!this.ctx || !this.workletNode) return;
    if (this.isRecording) return;

    if (!this.mediaDest) {
      this.mediaDest = this.ctx.createMediaStreamDestination();
      this.workletNode.connect(this.mediaDest);
    }

    this.recordedChunks = [];
    this.mediaRecorder = new MediaRecorder(this.mediaDest.stream, { mimeType: 'audio/webm' });

    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.recordedChunks.push(e.data);
    };

    this.mediaRecorder.onstop = async () => {
      const blob = new Blob(this.recordedChunks, { type: 'audio/webm' });
      const arrayBuffer = await blob.arrayBuffer();
      let audioBuffer: AudioBuffer;
      try {
        audioBuffer = await this.ctx!.decodeAudioData(arrayBuffer);
      } catch (e) {
        console.error('Failed to decode recorded audio', e);
        return;
      }

      const wavData = this.audioBufferToWav(audioBuffer);
      const wavBlob = new Blob([new DataView(wavData)], { type: 'audio/wav' });
      const url = URL.createObjectURL(wavBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'candles_export.wav';
      a.click();
      URL.revokeObjectURL(url);
    };

    this.mediaRecorder.start();
    this.isRecording = true;
  }

  stopRecording() {
    if (!this.isRecording || !this.mediaRecorder) return;
    this.mediaRecorder.stop();
    this.isRecording = false;
  }

  /**
   * Deterministic offline impulse response rendering delegated to src/dsp/analysis
   * (uses the exact shared ReverbDspKernel with full-resolution Float64 Schroeder decay).
   */
  async analyzeIR(
    nodes: VisualNodeLike[],
    edges: VisualEdgeLike[],
    durationSec: number = 3.0,
    macros: Record<string, MacroDefLike> = {},
    options: IrAnalysisOptions = {},
  ): Promise<IrAnalysisResult> {
    const sampleRate = options.sampleRate ?? (this.ctx ? this.ctx.sampleRate : 48000);
    const blockSize = options.blockSize ?? 128;

    const full = runAcousticAnalysis(
      { nodes, edges, macros },
      {
        sampleRate,
        durationSec,
        blockSize,
        channelMode: 'dual-mono',
        limiterMode: options.disableLimiter ? 'off' : 'preset',
        memoryProfile: 'flexible',
        excitation: { kind: 'unitImpulse', amplitude: 1.0 },
        computeOctaveBands: false,
        computeEchoDensity: false,
        computeSpectral: false,
      },
    );

    const { channelL, channelR, totalSamples } = full.render;
    let audioBuffer: AudioBuffer | null = null;
    if (this.ctx) {
      audioBuffer = this.ctx.createBuffer(2, totalSamples, sampleRate);
      audioBuffer.copyToChannel(channelL, 0);
      audioBuffer.copyToChannel(channelR, 1);
    } else if (typeof OfflineAudioContext !== 'undefined') {
      const tmpCtx = new OfflineAudioContext(2, totalSamples, sampleRate);
      audioBuffer = tmpCtx.createBuffer(2, totalSamples, sampleRate);
      audioBuffer.copyToChannel(channelL, 0);
      audioBuffer.copyToChannel(channelR, 1);
    }

    const rt60L = full.decayL.t20.valid && full.decayL.t20.valueSec !== null
      ? full.decayL.t20.valueSec
      : full.decayL.edt.valid && full.decayL.edt.valueSec !== null
        ? full.decayL.edt.valueSec
        : 0;
    const rt60R = full.decayR.t20.valid && full.decayR.t20.valueSec !== null
      ? full.decayR.t20.valueSec
      : full.decayR.edt.valid && full.decayR.edt.valueSec !== null
        ? full.decayR.edt.valueSec
        : 0;

    return {
      buffer: audioBuffer,
      channelL,
      channelR,
      sampleRate,
      rt60: rt60L,
      rt60L,
      rt60R,
      edc: full.decayL.edcCurveDb,
      edcR: full.decayR.edcCurveDb,
      peakL: full.render.peakL,
      peakR: full.render.peakR,
      diagnostics: full.render.diagnostics,
      telemetry: full.render.telemetry,
      faultCount: full.render.faultCount,
    };
  }

  audioBufferToWav(buffer: AudioBuffer) {
    const numChannels = buffer.numberOfChannels;
    const sampleRate = buffer.sampleRate;
    const format = 1; // PCM
    const bitDepth = 16;

    const result = new ArrayBuffer(44 + buffer.length * numChannels * 2);
    const view = new DataView(result);

    const writeString = (dv: DataView, offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        dv.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeString(view, 0, 'RIFF');
    view.setUint32(4, 36 + buffer.length * numChannels * 2, true);
    writeString(view, 8, 'WAVE');
    writeString(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, format, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * 2, true);
    view.setUint16(32, numChannels * 2, true);
    view.setUint16(34, bitDepth, true);
    writeString(view, 36, 'data');
    view.setUint32(40, buffer.length * numChannels * 2, true);

    let offset = 44;
    for (let i = 0; i < buffer.length; i++) {
      for (let channel = 0; channel < numChannels; channel++) {
        let sample = buffer.getChannelData(channel)[i];
        sample = Math.max(-1, Math.min(1, sample));
        sample = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        view.setInt16(offset, sample, true);
        offset += 2;
      }
    }
    return result;
  }
}

export const audioEngine = new AudioEngine();

/**
 * Centralized AnalysisConfig Validator & Memory Budget Estimator — Candles M1.3.1 (M1.3.1-G)
 *
 * Single normative validator shared across:
 *   - Project JSON import (`projectFormat.ts`)
 *   - Snapshot loading & re-execution (`snapshots.ts`)
 *   - UI configuration changes (`AnalysisPanel.tsx` / `store.ts`)
 *   - Web Worker client & worker entrypoint (`analysisClient.ts`, `analysisWorker.ts`)
 *   - Headless API & offline renderer (`index.ts`, `offlineRenderer.ts`)
 *
 * Security & operational goals:
 *   - Rejects invalid types, NaN/Infinity, out-of-range durations/sampleRates/FFT sizes,
 *     invalid excitation kinds, prototype-pollution keys, and excessive combined memory budgets.
 *   - Estimates conservative combined RAM (rendered PCM passes + stereo transfer matrix +
 *     Float64 Schroeder EDC + Float64 global FFT + STFT spectrogram) BEFORE allocation.
 */

import { TemporalSemantics } from '../../compiler/contract/temporalSemantics';
import { DspGraph } from '../../contract/types';
import { computeGraphMemorySummary, MemoryProfile } from '../../memory/bufferPolicy';
import {
  AdaptiveCaptureConfig,
  AnalysisChannelMode,
  AnalysisConfig,
  DEFAULT_ANALYSIS_CONFIG,
  ExcitationConfig,
  ExcitationKind,
  LimiterAnalysisMode,
  SpectralMode,
  SpectralRegionConfig,
  SpectrogramChannelMode,
} from '../types';

export const ANALYSIS_CONFIG_LIMITS = {
  minSampleRate: 8000,
  maxSampleRate: 192000,
  minDurationSec: 0.01,
  maxDurationSec: 60,
  minBlockSize: 16,
  maxBlockSize: 8192,
  minAmplitude: 1e-6,
  maxAmplitude: 100,
  minFftSize: 256,
  maxGlobalFftSize: 1_048_576, // 2^20 (~21.8s @ 48kHz full IR without truncation)
  maxStftFftSize: 16384,
  minEchoWindowMs: 1,
  maxEchoWindowMs: 500,
  minMixingThreshold: 0.1,
  maxMixingThreshold: 2.0,
  minMixingPersistenceMs: 0,
  maxMixingPersistenceMs: 2000,
  maxAdaptiveDurationSec: 60,
  minResidualThresholdDb: -140,
  maxResidualThresholdDb: -1,
  minAdaptiveWindowSec: 0.05,
  maxAdaptiveWindowSec: 10,
  maxMultitoneFrequencies: 64,
  /** Conservative browser/worker operational working-set policy cap in bytes (512 MB); NOT an MCU/hardware proof */
  maxEstimatedMemoryBytes: 512 * 1024 * 1024,
} as const;

const ALLOWED_EXCITATION_KINDS = new Set<ExcitationKind>([
  'unitImpulse',
  'scaledImpulse',
  'sine',
  'toneBurst',
  'whiteNoise',
  'noiseBurstSilence',
  'pinkNoise',
  'logSineSweep',
  'multitone',
]);

const ALLOWED_CHANNEL_MODES = new Set<AnalysisChannelMode>([
  'left',
  'right',
  'dual-mono',
  'stereo-matrix',
]);

const ALLOWED_LIMITER_MODES = new Set<LimiterAnalysisMode>(['off', 'on', 'preset']);

const ALLOWED_MEMORY_PROFILES = new Set(['flexible', 'compact']);

const ALLOWED_SPECTRAL_MODES = new Set<SpectralMode>(['full', 'region', 'preview']);

const ALLOWED_SPECTROGRAM_CHANNELS = new Set<SpectrogramChannelMode>([
  'combinedEnergy',
  'left',
  'right',
  'mid',
  'side',
]);

const ALLOWED_TEMPORAL_SEMANTICS = new Set<TemporalSemantics>([
  'legacy_jacobi_1sample',
  'causal_topological_v1',
]);

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface AnalysisMemoryEstimate {
  effectiveDurationSec: number;
  totalSamples: number;
  /** Operational breakdown: DSP graph memory (reusing canonical M1.2 bufferPolicy) */
  graphIncluded: boolean;
  graphNodeCount: number;
  graphBufferCount: number;
  memoryProfile: MemoryProfile;
  dspBufferBytes: number;
  dspStateBytes: number;
  dspTotalBytes: number;
  /** Operational breakdown: Analysis PCM / Schroeder / FFT / STFT memory */
  renderBufferBytes: number;
  schroederWorkBytes: number;
  fftWorkBytes: number;
  stftWorkBytes: number;
  analysisWorkBytes: number;
  /** Separated persistent result vs transient scratch vs worker structured-clone overhead */
  resultBufferBytes: number;
  temporaryWorkBytes: number;
  threadTransferOverheadBytes: number;
  /** Combined conservative peak working-set estimate (dspTotalBytes + analysisWorkBytes + threadTransferOverheadBytes) */
  peakWorkingSetBytes: number;
  /** Backward-compatible alias equal to peakWorkingSetBytes */
  totalEstimatedBytes: number;
  /** Optional runtime measured heap bytes when available in current JS environment */
  measuredHeapBytes: number | null;
  exceedsBudget: boolean;
  budgetBytes: number;
  methodologyNote: string;
}

export interface AnalysisConfigValidationResult {
  ok: boolean;
  config?: AnalysisConfig;
  errors: string[];
  warnings: string[];
  memoryEstimate?: AnalysisMemoryEstimate;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

function hasReservedKey(obj: Record<string, unknown>): boolean {
  for (const key of Object.keys(obj)) {
    if (RESERVED_KEYS.has(key)) return true;
  }
  return false;
}

function nextPow2Capped(n: number, cap: number): number {
  let p = 512;
  while (p < n && p < cap) p <<= 1;
  return Math.min(cap, p);
}

function readMeasuredHeapBytes(): number | null {
  try {
    if (typeof process !== 'undefined' && typeof process.memoryUsage === 'function') {
      return process.memoryUsage().heapUsed;
    }
    const perfAny = typeof performance !== 'undefined' ? (performance as unknown as { memory?: { usedJSHeapSize?: number } }) : null;
    if (perfAny?.memory && typeof perfAny.memory.usedJSHeapSize === 'number') {
      return perfAny.memory.usedJSHeapSize;
    }
  } catch {
    // Ignore restricted environments
  }
  return null;
}

/**
 * Estimates non-delay scalar DSP state memory (filter delays, smoothers, FDN matrices,
 * telemetry accumulators, and node stereo output buffers) per node.
 * Distinct from circular delay buffers computed by `computeGraphMemorySummary()`.
 */
function estimateDspScalarStateBytes(graph: DspGraph): number {
  let bytes = 0;
  for (const node of graph.nodes) {
    // Base node record + output stereo double-buffer + telemetry + parameter smoothers (~512 B conservative JS runtime estimate)
    bytes += 512;
    if (node.type === 'biquad' || node.type === 'lpf' || node.type === 'hpf' || node.type === 'damping') {
      bytes += 128;
    } else if (node.type === 'phaser') {
      bytes += 256; // 4 stereo allpass stages
    } else if (node.type === 'fdn4') {
      bytes += 256;
    } else if (node.type === 'fdn8') {
      bytes += 512;
    } else if (node.type === 'oscilloscope' || node.type === 'spectrum') {
      bytes += 2048 * 4; // Analysis ring buffers when present
    }
  }
  // Edge routing descriptors (~96 B each)
  bytes += graph.edges.length * 96;
  return bytes;
}

export function estimateAnalysisMemoryBudget(
  config: AnalysisConfig,
  graph?: DspGraph,
): AnalysisMemoryEstimate {
  const effectiveDurationSec = config.adaptiveCapture?.enabled
    ? Math.max(config.durationSec, config.adaptiveCapture.maxDurationSec)
    : config.durationSec;
  const totalSamples = Math.max(256, Math.round(effectiveDurationSec * config.sampleRate));
  const memoryProfile: MemoryProfile = config.memoryProfile ?? 'flexible';

  // 1. DSP graph memory (reusing single canonical M1.2 bufferPolicy)
  let dspBufferBytes = 0;
  let dspStateBytes = 0;
  let graphBufferCount = 0;
  let graphNodeCount = 0;
  const graphIncluded = Boolean(graph);
  if (graph) {
    const summary = computeGraphMemorySummary(graph, config.sampleRate, memoryProfile);
    dspBufferBytes = summary.totalBytes;
    dspStateBytes = estimateDspScalarStateBytes(graph);
    graphBufferCount = summary.bufferCount;
    graphNodeCount = graph.nodes.length;
  }
  const dspTotalBytes = dspBufferBytes + dspStateBytes;

  // 2. Render PCM buffers:
  // Standard mode: input L/R + output L/R (4 Float32Arrays).
  // stereo-matrix keeps hLL/hLR/hRL/hRR + simultaneous channelL/channelR + mono exc/zeros (8 Float32Arrays).
  const pcmChannels = config.channelMode === 'stereo-matrix' ? 8 : 4;
  const renderBufferBytes = totalSamples * pcmChannels * 4;
  const resultPcmChannels = config.channelMode === 'stereo-matrix' ? 6 : 2;
  const resultBufferBytes = totalSamples * resultPcmChannels * 4;

  // 3. Schroeder reverse integration uses two Float64Arrays (revEnergy + edcDb) sequentially per channel
  const schroederWorkBytes = totalSamples * 2 * 8;

  // 4. Global FFT uses Float64 re + im + mag; STFT uses frame FFT + spectrogram grid
  let fftWorkBytes = 0;
  let stftWorkBytes = 0;
  if (config.computeSpectral !== false) {
    const mode = config.spectralMode ?? 'full';
    const maxFft = config.maxGlobalFftSize ?? (mode === 'preview' ? 65536 : ANALYSIS_CONFIG_LIMITS.maxGlobalFftSize);
    let regionSamples = totalSamples;
    if (mode === 'region' && config.spectralRegion) {
      regionSamples = Math.max(
        16,
        Math.round((config.spectralRegion.endSec - config.spectralRegion.startSec) * config.sampleRate),
      );
    } else if (mode === 'preview') {
      regionSamples = Math.min(totalSamples, maxFft);
    }
    const fftSize = nextPow2Capped(regionSamples, maxFft);
    // re (8B) + im (8B) + mag (4B) + frequencies/dB outputs (~12B)
    fftWorkBytes = fftSize * 32;
    const stftN = config.stftFftSize ?? 2048;
    stftWorkBytes = stftN * 32 + 180 * 128 * 4;
  }

  const analysisWorkBytes = renderBufferBytes + schroederWorkBytes + fftWorkBytes + stftWorkBytes;
  const temporaryWorkBytes =
    Math.max(0, renderBufferBytes - resultBufferBytes) + schroederWorkBytes + fftWorkBytes + stftWorkBytes;
  // Conservative estimate for Web Worker structured-clone / transferable handoff overhead (~10% of result buffers + 64 KB metadata)
  const threadTransferOverheadBytes = Math.round(resultBufferBytes * 0.1) + 65536;

  const peakWorkingSetBytes = dspTotalBytes + analysisWorkBytes + threadTransferOverheadBytes;
  const totalEstimatedBytes = peakWorkingSetBytes;
  const budgetBytes = ANALYSIS_CONFIG_LIMITS.maxEstimatedMemoryBytes;

  return {
    effectiveDurationSec,
    totalSamples,
    graphIncluded,
    graphNodeCount,
    graphBufferCount,
    memoryProfile,
    dspBufferBytes,
    dspStateBytes,
    dspTotalBytes,
    renderBufferBytes,
    schroederWorkBytes,
    fftWorkBytes,
    stftWorkBytes,
    analysisWorkBytes,
    resultBufferBytes,
    temporaryWorkBytes,
    threadTransferOverheadBytes,
    peakWorkingSetBytes,
    totalEstimatedBytes,
    measuredHeapBytes: readMeasuredHeapBytes(),
    exceedsBudget: peakWorkingSetBytes > budgetBytes,
    budgetBytes,
    methodologyNote:
      'Conservative operational browser/worker memory policy combining M1.2 DSP bufferPolicy typed-array allocations, estimated JS node/state overhead, analysis PCM/Schroeder/FFT/STFT buffers, and worker transfer headroom. Not a hardware/MCU memory proof.',
  };
}

/**
 * Strictly validates a partial or complete untrusted AnalysisConfig object.
 * Missing optional fields are filled from DEFAULT_ANALYSIS_CONFIG; invalid explicit
 * fields are NEVER silently coerced — they produce explicit validation errors.
 */
export function validateAnalysisConfig(
  raw: unknown,
  options: { allowPartial?: boolean; graph?: DspGraph } = { allowPartial: true },
): AnalysisConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (raw === undefined && options.allowPartial !== false) {
    const cfg: AnalysisConfig = JSON.parse(JSON.stringify(DEFAULT_ANALYSIS_CONFIG));
    const mem = estimateAnalysisMemoryBudget(cfg, options.graph);
    if (mem.exceedsBudget) {
      return {
        ok: false,
        errors: [
          `Estimated peak working-set memory (${(mem.peakWorkingSetBytes / (1024 * 1024)).toFixed(1)} MB; DSP=${(mem.dspTotalBytes / (1024 * 1024)).toFixed(1)} MB, Analysis=${(mem.analysisWorkBytes / (1024 * 1024)).toFixed(1)} MB) exceeds operational budget (${(mem.budgetBytes / (1024 * 1024)).toFixed(0)} MB).`,
        ],
        warnings: [],
        memoryEstimate: mem,
      };
    }
    return { ok: true, config: cfg, errors: [], warnings: [], memoryEstimate: mem };
  }

  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['analysisConfig must be a plain object.'], warnings: [] };
  }

  if (hasReservedKey(raw)) {
    errors.push('analysisConfig contains disallowed reserved key (__proto__/constructor/prototype).');
  }

  const L = ANALYSIS_CONFIG_LIMITS;

  // sampleRate
  const ALLOWED_SAMPLE_RATES = new Set([8000, 11025, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000]);
  let sampleRate = DEFAULT_ANALYSIS_CONFIG.sampleRate;
  if ('sampleRate' in raw && raw.sampleRate !== undefined) {
    if (typeof raw.sampleRate !== 'number' || !Number.isFinite(raw.sampleRate)) {
      errors.push(`Invalid sampleRate: expected finite number, got ${String(raw.sampleRate)}.`);
    } else if (!ALLOWED_SAMPLE_RATES.has(raw.sampleRate)) {
      errors.push(
        `Unsupported sampleRate ${raw.sampleRate} Hz; allowed standard rates are ${Array.from(ALLOWED_SAMPLE_RATES).join(', ')} Hz.`,
      );
    } else {
      sampleRate = raw.sampleRate;
    }
  } else if (options.allowPartial === false) {
    errors.push('sampleRate is required.');
  }

  // durationSec
  let durationSec = DEFAULT_ANALYSIS_CONFIG.durationSec;
  if ('durationSec' in raw && raw.durationSec !== undefined) {
    if (typeof raw.durationSec !== 'number' || !Number.isFinite(raw.durationSec)) {
      errors.push(`Invalid durationSec: expected finite number, got ${String(raw.durationSec)}.`);
    } else if (raw.durationSec < L.minDurationSec || raw.durationSec > L.maxDurationSec) {
      errors.push(`durationSec ${raw.durationSec}s out of allowed range [${L.minDurationSec}, ${L.maxDurationSec}].`);
    } else {
      durationSec = raw.durationSec;
    }
  } else if (options.allowPartial === false) {
    errors.push('durationSec is required.');
  }

  // blockSize
  let blockSize = DEFAULT_ANALYSIS_CONFIG.blockSize!;
  if ('blockSize' in raw && raw.blockSize !== undefined) {
    if (
      typeof raw.blockSize !== 'number' ||
      !isPowerOfTwo(raw.blockSize) ||
      raw.blockSize < L.minBlockSize ||
      raw.blockSize > L.maxBlockSize
    ) {
      errors.push(
        `blockSize must be a power of 2 in [${L.minBlockSize}, ${L.maxBlockSize}], got ${String(raw.blockSize)}.`,
      );
    } else {
      blockSize = raw.blockSize;
    }
  }

  // channelMode
  let channelMode: AnalysisChannelMode = DEFAULT_ANALYSIS_CONFIG.channelMode;
  if ('channelMode' in raw && raw.channelMode !== undefined) {
    if (typeof raw.channelMode !== 'string' || !ALLOWED_CHANNEL_MODES.has(raw.channelMode as AnalysisChannelMode)) {
      errors.push(`Invalid channelMode '${String(raw.channelMode)}'.`);
    } else {
      channelMode = raw.channelMode as AnalysisChannelMode;
    }
  }

  // limiterMode
  let limiterMode: LimiterAnalysisMode = DEFAULT_ANALYSIS_CONFIG.limiterMode;
  if ('limiterMode' in raw && raw.limiterMode !== undefined) {
    if (typeof raw.limiterMode !== 'string' || !ALLOWED_LIMITER_MODES.has(raw.limiterMode as LimiterAnalysisMode)) {
      errors.push(`Invalid limiterMode '${String(raw.limiterMode)}'.`);
    } else {
      limiterMode = raw.limiterMode as LimiterAnalysisMode;
    }
  }

  // memoryProfile
  let memoryProfile: AnalysisConfig['memoryProfile'] = DEFAULT_ANALYSIS_CONFIG.memoryProfile;
  if ('memoryProfile' in raw && raw.memoryProfile !== undefined) {
    if (typeof raw.memoryProfile !== 'string' || !ALLOWED_MEMORY_PROFILES.has(raw.memoryProfile)) {
      errors.push(`Invalid memoryProfile '${String(raw.memoryProfile)}'.`);
    } else {
      memoryProfile = raw.memoryProfile as AnalysisConfig['memoryProfile'];
    }
  }

  // excitation
  const excitation: ExcitationConfig = { ...DEFAULT_ANALYSIS_CONFIG.excitation };
  if ('excitation' in raw && raw.excitation !== undefined) {
    if (!isPlainObject(raw.excitation)) {
      errors.push('excitation must be a plain object.');
    } else {
      const ex = raw.excitation;
      if (hasReservedKey(ex)) {
        errors.push('excitation contains disallowed reserved key.');
      }
      if ('kind' in ex && ex.kind !== undefined) {
        if (typeof ex.kind !== 'string' || !ALLOWED_EXCITATION_KINDS.has(ex.kind as ExcitationKind)) {
          errors.push(`Invalid excitation.kind '${String(ex.kind)}'.`);
        } else {
          excitation.kind = ex.kind as ExcitationKind;
        }
      }
      if ('amplitude' in ex && ex.amplitude !== undefined) {
        if (typeof ex.amplitude !== 'number' || !Number.isFinite(ex.amplitude)) {
          errors.push(`Invalid excitation.amplitude: ${String(ex.amplitude)}.`);
        } else if (ex.amplitude < L.minAmplitude || ex.amplitude > L.maxAmplitude) {
          errors.push(
            `excitation.amplitude ${ex.amplitude} out of allowed range [${L.minAmplitude}, ${L.maxAmplitude}].`,
          );
        } else {
          excitation.amplitude = ex.amplitude;
        }
      }
      if ('frequencyHz' in ex && ex.frequencyHz !== undefined) {
        if (typeof ex.frequencyHz !== 'number' || !Number.isFinite(ex.frequencyHz) || ex.frequencyHz <= 0 || ex.frequencyHz >= sampleRate * 0.5) {
          errors.push(`excitation.frequencyHz (${String(ex.frequencyHz)}) must be in (0, ${sampleRate * 0.5}).`);
        } else {
          excitation.frequencyHz = ex.frequencyHz;
        }
      }
      if ('startFreqHz' in ex && ex.startFreqHz !== undefined) {
        if (typeof ex.startFreqHz !== 'number' || !Number.isFinite(ex.startFreqHz) || ex.startFreqHz <= 0 || ex.startFreqHz >= sampleRate * 0.5) {
          errors.push(`excitation.startFreqHz (${String(ex.startFreqHz)}) must be in (0, Nyquist).`);
        } else {
          excitation.startFreqHz = ex.startFreqHz;
        }
      }
      if ('endFreqHz' in ex && ex.endFreqHz !== undefined) {
        if (typeof ex.endFreqHz !== 'number' || !Number.isFinite(ex.endFreqHz) || ex.endFreqHz <= 0 || ex.endFreqHz >= sampleRate * 0.5) {
          errors.push(`excitation.endFreqHz (${String(ex.endFreqHz)}) must be in (0, Nyquist).`);
        } else {
          excitation.endFreqHz = ex.endFreqHz;
        }
      }
      if (
        excitation.startFreqHz !== undefined &&
        excitation.endFreqHz !== undefined &&
        excitation.endFreqHz <= excitation.startFreqHz
      ) {
        errors.push(`excitation.endFreqHz (${excitation.endFreqHz}) must exceed startFreqHz (${excitation.startFreqHz}).`);
      }
      if ('frequenciesHz' in ex && ex.frequenciesHz !== undefined) {
        if (!Array.isArray(ex.frequenciesHz) || ex.frequenciesHz.length === 0 || ex.frequenciesHz.length > L.maxMultitoneFrequencies) {
          errors.push(`excitation.frequenciesHz must be a non-empty array with at most ${L.maxMultitoneFrequencies} entries.`);
        } else {
          const validFreqs: number[] = [];
          for (const f of ex.frequenciesHz) {
            if (typeof f !== 'number' || !Number.isFinite(f) || f <= 0 || f >= sampleRate * 0.5) {
              errors.push(`Invalid frequency ${String(f)} in excitation.frequenciesHz (must be in (0, Nyquist)).`);
              break;
            }
            validFreqs.push(f);
          }
          excitation.frequenciesHz = validFreqs;
        }
      }
      if ('activeDurationSec' in ex && ex.activeDurationSec !== undefined) {
        if (
          typeof ex.activeDurationSec !== 'number' ||
          !Number.isFinite(ex.activeDurationSec) ||
          ex.activeDurationSec <= 0 ||
          ex.activeDurationSec > L.maxDurationSec
        ) {
          errors.push(`excitation.activeDurationSec (${String(ex.activeDurationSec)}) must be in (0, ${L.maxDurationSec}].`);
        } else {
          excitation.activeDurationSec = ex.activeDurationSec;
        }
      }
      if ('fadeInMs' in ex && ex.fadeInMs !== undefined) {
        if (typeof ex.fadeInMs !== 'number' || !Number.isFinite(ex.fadeInMs) || ex.fadeInMs < 0 || ex.fadeInMs > 10000) {
          errors.push(`excitation.fadeInMs (${String(ex.fadeInMs)}) must be in [0, 10000].`);
        } else {
          excitation.fadeInMs = ex.fadeInMs;
        }
      }
      if ('fadeOutMs' in ex && ex.fadeOutMs !== undefined) {
        if (typeof ex.fadeOutMs !== 'number' || !Number.isFinite(ex.fadeOutMs) || ex.fadeOutMs < 0 || ex.fadeOutMs > 10000) {
          errors.push(`excitation.fadeOutMs (${String(ex.fadeOutMs)}) must be in [0, 10000].`);
        } else {
          excitation.fadeOutMs = ex.fadeOutMs;
        }
      }
      if ('seed' in ex && ex.seed !== undefined) {
        if (typeof ex.seed !== 'number' || !Number.isInteger(ex.seed) || ex.seed < 0 || ex.seed > 0xffffffff) {
          errors.push(`excitation.seed (${String(ex.seed)}) must be an integer in [0, 4294967295].`);
        } else {
          excitation.seed = ex.seed;
        }
      }
    }
  }

  // adaptiveCapture
  let adaptiveCapture: AdaptiveCaptureConfig = { ...DEFAULT_ANALYSIS_CONFIG.adaptiveCapture! };
  if ('adaptiveCapture' in raw && raw.adaptiveCapture !== undefined) {
    if (!isPlainObject(raw.adaptiveCapture)) {
      errors.push('adaptiveCapture must be a plain object.');
    } else {
      const ac = raw.adaptiveCapture;
      if (hasReservedKey(ac)) {
        errors.push('adaptiveCapture contains disallowed reserved key.');
      }
      if ('enabled' in ac && ac.enabled !== undefined) {
        if (typeof ac.enabled !== 'boolean') {
          errors.push('adaptiveCapture.enabled must be boolean.');
        } else {
          adaptiveCapture.enabled = ac.enabled;
        }
      }
      if ('initialDurationSec' in ac && ac.initialDurationSec !== undefined) {
        if (
          typeof ac.initialDurationSec !== 'number' ||
          !Number.isFinite(ac.initialDurationSec) ||
          ac.initialDurationSec < L.minDurationSec ||
          ac.initialDurationSec > L.maxAdaptiveDurationSec
        ) {
          errors.push(
            `adaptiveCapture.initialDurationSec (${String(ac.initialDurationSec)}) must be in [${L.minDurationSec}, ${L.maxAdaptiveDurationSec}].`,
          );
        } else {
          adaptiveCapture.initialDurationSec = ac.initialDurationSec;
        }
      }
      if ('maxDurationSec' in ac && ac.maxDurationSec !== undefined) {
        if (
          typeof ac.maxDurationSec !== 'number' ||
          !Number.isFinite(ac.maxDurationSec) ||
          ac.maxDurationSec < L.minDurationSec ||
          ac.maxDurationSec > L.maxAdaptiveDurationSec
        ) {
          errors.push(
            `adaptiveCapture.maxDurationSec (${String(ac.maxDurationSec)}) must be in [${L.minDurationSec}, ${L.maxAdaptiveDurationSec}].`,
          );
        } else {
          adaptiveCapture.maxDurationSec = ac.maxDurationSec;
        }
      }
      if (adaptiveCapture.maxDurationSec < adaptiveCapture.initialDurationSec) {
        errors.push(
          `adaptiveCapture.maxDurationSec (${adaptiveCapture.maxDurationSec}) must be >= initialDurationSec (${adaptiveCapture.initialDurationSec}).`,
        );
      }
      if ('minObservationSec' in ac && ac.minObservationSec !== undefined) {
        if (
          typeof ac.minObservationSec !== 'number' ||
          !Number.isFinite(ac.minObservationSec) ||
          ac.minObservationSec < 0 ||
          ac.minObservationSec > L.maxAdaptiveDurationSec
        ) {
          errors.push(`adaptiveCapture.minObservationSec (${String(ac.minObservationSec)}) out of valid range.`);
        } else {
          adaptiveCapture.minObservationSec = ac.minObservationSec;
        }
      }
      if ('residualEnergyDbThreshold' in ac && ac.residualEnergyDbThreshold !== undefined) {
        if (
          typeof ac.residualEnergyDbThreshold !== 'number' ||
          !Number.isFinite(ac.residualEnergyDbThreshold) ||
          ac.residualEnergyDbThreshold < L.minResidualThresholdDb ||
          ac.residualEnergyDbThreshold > L.maxResidualThresholdDb
        ) {
          errors.push(
            `adaptiveCapture.residualEnergyDbThreshold (${String(ac.residualEnergyDbThreshold)}) must be in [${L.minResidualThresholdDb}, ${L.maxResidualThresholdDb}] dB.`,
          );
        } else {
          adaptiveCapture.residualEnergyDbThreshold = ac.residualEnergyDbThreshold;
        }
      }
      if ('windowSec' in ac && ac.windowSec !== undefined) {
        if (
          typeof ac.windowSec !== 'number' ||
          !Number.isFinite(ac.windowSec) ||
          ac.windowSec < L.minAdaptiveWindowSec ||
          ac.windowSec > L.maxAdaptiveWindowSec
        ) {
          errors.push(
            `adaptiveCapture.windowSec (${String(ac.windowSec)}) must be in [${L.minAdaptiveWindowSec}, ${L.maxAdaptiveWindowSec}].`,
          );
        } else {
          adaptiveCapture.windowSec = ac.windowSec;
        }
      }
    }
  }

  // Booleans
  const checkBool = (key: keyof AnalysisConfig, defVal: boolean): boolean => {
    if (!(key in raw) || raw[key] === undefined) return defVal;
    if (typeof raw[key] !== 'boolean') {
      errors.push(`${String(key)} must be a boolean.`);
      return defVal;
    }
    return raw[key] as boolean;
  };

  const runEmpiricalProbes = checkBool('runEmpiricalProbes', false);
  const computeOctaveBands = checkBool('computeOctaveBands', true);
  const computeEchoDensity = checkBool('computeEchoDensity', true);
  const computeSpectral = checkBool('computeSpectral', true);

  // Spectral mode & region
  let spectralMode: SpectralMode = DEFAULT_ANALYSIS_CONFIG.spectralMode ?? 'full';
  if ('spectralMode' in raw && raw.spectralMode !== undefined) {
    if (typeof raw.spectralMode !== 'string' || !ALLOWED_SPECTRAL_MODES.has(raw.spectralMode as SpectralMode)) {
      errors.push(`Invalid spectralMode '${String(raw.spectralMode)}'.`);
    } else {
      spectralMode = raw.spectralMode as SpectralMode;
    }
  }

  let spectralRegion: SpectralRegionConfig | undefined;
  if ('spectralRegion' in raw && raw.spectralRegion !== undefined) {
    if (!isPlainObject(raw.spectralRegion)) {
      errors.push('spectralRegion must be a plain object with startSec and endSec.');
    } else {
      const sr = raw.spectralRegion;
      if (
        typeof sr.startSec !== 'number' ||
        !Number.isFinite(sr.startSec) ||
        typeof sr.endSec !== 'number' ||
        !Number.isFinite(sr.endSec) ||
        sr.startSec < 0 ||
        sr.endSec <= sr.startSec ||
        sr.endSec > L.maxDurationSec
      ) {
        errors.push(`Invalid spectralRegion [${String(sr.startSec)}, ${String(sr.endSec)}].`);
      } else {
        spectralRegion = { startSec: sr.startSec, endSec: sr.endSec };
      }
    }
  }
  if (spectralMode === 'region' && !spectralRegion) {
    errors.push(`spectralMode='region' requires a valid spectralRegion { startSec, endSec }.`);
  }

  let maxGlobalFftSize: number | undefined;
  if ('maxGlobalFftSize' in raw && raw.maxGlobalFftSize !== undefined) {
    if (
      typeof raw.maxGlobalFftSize !== 'number' ||
      !isPowerOfTwo(raw.maxGlobalFftSize) ||
      raw.maxGlobalFftSize < L.minFftSize ||
      raw.maxGlobalFftSize > L.maxGlobalFftSize
    ) {
      errors.push(
        `maxGlobalFftSize (${String(raw.maxGlobalFftSize)}) must be a power of 2 in [${L.minFftSize}, ${L.maxGlobalFftSize}].`,
      );
    } else {
      maxGlobalFftSize = raw.maxGlobalFftSize;
    }
  }

  let spectrogramChannel: SpectrogramChannelMode = DEFAULT_ANALYSIS_CONFIG.spectrogramChannel ?? 'combinedEnergy';
  if ('spectrogramChannel' in raw && raw.spectrogramChannel !== undefined) {
    if (
      typeof raw.spectrogramChannel !== 'string' ||
      !ALLOWED_SPECTROGRAM_CHANNELS.has(raw.spectrogramChannel as SpectrogramChannelMode)
    ) {
      errors.push(`Invalid spectrogramChannel '${String(raw.spectrogramChannel)}'.`);
    } else {
      spectrogramChannel = raw.spectrogramChannel as SpectrogramChannelMode;
    }
  }

  // Echo density & mixing params
  let echoDensityWindowMs = DEFAULT_ANALYSIS_CONFIG.echoDensityWindowMs!;
  if ('echoDensityWindowMs' in raw && raw.echoDensityWindowMs !== undefined) {
    if (
      typeof raw.echoDensityWindowMs !== 'number' ||
      !Number.isFinite(raw.echoDensityWindowMs) ||
      raw.echoDensityWindowMs < L.minEchoWindowMs ||
      raw.echoDensityWindowMs > L.maxEchoWindowMs
    ) {
      errors.push(`echoDensityWindowMs (${String(raw.echoDensityWindowMs)}) must be in [${L.minEchoWindowMs}, ${L.maxEchoWindowMs}].`);
    } else {
      echoDensityWindowMs = raw.echoDensityWindowMs;
    }
  }

  let mixingThreshold = DEFAULT_ANALYSIS_CONFIG.mixingThreshold!;
  if ('mixingThreshold' in raw && raw.mixingThreshold !== undefined) {
    if (
      typeof raw.mixingThreshold !== 'number' ||
      !Number.isFinite(raw.mixingThreshold) ||
      raw.mixingThreshold < L.minMixingThreshold ||
      raw.mixingThreshold > L.maxMixingThreshold
    ) {
      errors.push(`mixingThreshold (${String(raw.mixingThreshold)}) must be in [${L.minMixingThreshold}, ${L.maxMixingThreshold}].`);
    } else {
      mixingThreshold = raw.mixingThreshold;
    }
  }

  let mixingPersistenceMs = DEFAULT_ANALYSIS_CONFIG.mixingPersistenceMs!;
  if ('mixingPersistenceMs' in raw && raw.mixingPersistenceMs !== undefined) {
    if (
      typeof raw.mixingPersistenceMs !== 'number' ||
      !Number.isFinite(raw.mixingPersistenceMs) ||
      raw.mixingPersistenceMs < L.minMixingPersistenceMs ||
      raw.mixingPersistenceMs > L.maxMixingPersistenceMs
    ) {
      errors.push(`mixingPersistenceMs (${String(raw.mixingPersistenceMs)}) must be in [${L.minMixingPersistenceMs}, ${L.maxMixingPersistenceMs}].`);
    } else {
      mixingPersistenceMs = raw.mixingPersistenceMs;
    }
  }

  // STFT sizes
  let stftFftSize = DEFAULT_ANALYSIS_CONFIG.stftFftSize!;
  if ('stftFftSize' in raw && raw.stftFftSize !== undefined) {
    if (
      typeof raw.stftFftSize !== 'number' ||
      !isPowerOfTwo(raw.stftFftSize) ||
      raw.stftFftSize < L.minFftSize ||
      raw.stftFftSize > L.maxStftFftSize
    ) {
      errors.push(`stftFftSize (${String(raw.stftFftSize)}) must be a power of 2 in [${L.minFftSize}, ${L.maxStftFftSize}].`);
    } else {
      stftFftSize = raw.stftFftSize;
    }
  }

  let stftHopSize = DEFAULT_ANALYSIS_CONFIG.stftHopSize!;
  if ('stftHopSize' in raw && raw.stftHopSize !== undefined) {
    if (
      typeof raw.stftHopSize !== 'number' ||
      !Number.isInteger(raw.stftHopSize) ||
      raw.stftHopSize < 16 ||
      raw.stftHopSize > stftFftSize
    ) {
      errors.push(`stftHopSize (${String(raw.stftHopSize)}) must be an integer in [16, stftFftSize=${stftFftSize}].`);
    } else {
      stftHopSize = raw.stftHopSize;
    }
  }

  // temporalSemantics & conservativeCausality (M2.2)
  let temporalSemantics: TemporalSemantics = DEFAULT_ANALYSIS_CONFIG.temporalSemantics ?? 'legacy_jacobi_1sample';
  if ('temporalSemantics' in raw && raw.temporalSemantics !== undefined) {
    if (
      typeof raw.temporalSemantics !== 'string' ||
      !ALLOWED_TEMPORAL_SEMANTICS.has(raw.temporalSemantics as TemporalSemantics)
    ) {
      errors.push(`Invalid temporalSemantics '${String(raw.temporalSemantics)}'.`);
    } else {
      temporalSemantics = raw.temporalSemantics as TemporalSemantics;
    }
  }
  const conservativeCausality = checkBool('conservativeCausality', false);

  const config: AnalysisConfig = {
    sampleRate,
    durationSec,
    blockSize,
    channelMode,
    limiterMode,
    memoryProfile,
    excitation,
    adaptiveCapture,
    runEmpiricalProbes,
    computeOctaveBands,
    computeEchoDensity,
    computeSpectral,
    spectralMode,
    spectralRegion,
    maxGlobalFftSize,
    spectrogramChannel,
    echoDensityWindowMs,
    mixingThreshold,
    mixingPersistenceMs,
    stftFftSize,
    stftHopSize,
    temporalSemantics,
    conservativeCausality,
  };

  const memoryEstimate = estimateAnalysisMemoryBudget(config, options.graph);
  if (memoryEstimate.exceedsBudget) {
    const dspPart = memoryEstimate.graphIncluded
      ? ` (DSP=${(memoryEstimate.dspTotalBytes / (1024 * 1024)).toFixed(1)} MB, Analysis=${(memoryEstimate.analysisWorkBytes / (1024 * 1024)).toFixed(1)} MB, Transfer=${(memoryEstimate.threadTransferOverheadBytes / (1024 * 1024)).toFixed(1)} MB)`
      : '';
    errors.push(
      `Estimated working-set memory (${(memoryEstimate.peakWorkingSetBytes / (1024 * 1024)).toFixed(1)} MB${dspPart}) exceeds operational budget (${(memoryEstimate.budgetBytes / (1024 * 1024)).toFixed(0)} MB) for sampleRate=${sampleRate} Hz, duration=${memoryEstimate.effectiveDurationSec}s, mode=${channelMode}, profile=${memoryEstimate.memoryProfile}. Reduce duration, sample rate, delay count/lengths, switch to compact profile, or use preview/region spectral mode.`,
    );
  } else if (memoryEstimate.peakWorkingSetBytes > memoryEstimate.budgetBytes * 0.65) {
    warnings.push(
      `High estimated analysis memory usage (${(memoryEstimate.peakWorkingSetBytes / (1024 * 1024)).toFixed(1)} MB; DSP=${(memoryEstimate.dspTotalBytes / (1024 * 1024)).toFixed(1)} MB).`,
    );
  }

  if (errors.length > 0) {
    return { ok: false, errors, warnings, memoryEstimate };
  }

  return { ok: true, config, errors: [], warnings, memoryEstimate };
}

export function assertValidAnalysisConfig(
  raw: unknown,
  options: { graph?: DspGraph } = {},
): AnalysisConfig {
  const res = validateAnalysisConfig(raw, { allowPartial: true, graph: options.graph });
  if (!res.ok || !res.config) {
    throw new Error(`Invalid AnalysisConfig: ${res.errors.join(' ')}`);
  }
  return res.config;
}

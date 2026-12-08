/**
 * Acoustic Data & Impulse Response Exporters — Candles M1.3
 *
 * Supports:
 *   - JSON export (full structured metadata, provenance, metrics, curves)
 *   - CSV export (EDC, octave bands, echo density NED, stereo correlation, magnitude spectrum)
 *   - WAV export:
 *       - IEEE Float32 (formatCode = 3, 32-bit float) — DEFAULT, lossless headroom (> 1.0 preserved)
 *       - PCM16 (formatCode = 1, 16-bit signed integer) — optional, NEVER silently normalizes;
 *         emits explicit clipping warning if peak > 1.0.
 *       - Supports 2-channel stereo (L, R) or 4-channel stereo transfer matrix (hLL, hLR, hRL, hRR).
 */

import { AnalysisResult } from '../types';
import { createAnalysisSnapshot } from '../comparison/snapshots';

export type CsvExportDataset = 'edc' | 'octaveBands' | 'echoDensity' | 'stereoCorrelation' | 'spectrum';
export type WavExportFormat = 'float32' | 'pcm16';

export interface WavExportOutput {
  buffer: ArrayBuffer;
  format: WavExportFormat;
  numChannels: number;
  sampleRate: number;
  numSamples: number;
  peakAmplitude: number;
  clippedSamples: number;
  warnings: string[];
}

export function exportAnalysisJson(result: AnalysisResult): string {
  const snapshot = createAnalysisSnapshot(result);
  const payload = {
    schemaVersion: 1,
    exportType: 'candles_acoustic_analysis',
    provenance: result.provenance,
    system: result.system,
    summary: snapshot.summary,
    decayL: {
      status: result.decayL.status,
      totalEnergy: result.decayL.totalEnergy,
      peakAmplitude: result.decayL.peakAmplitude,
      dynamicRangeDb: result.decayL.dynamicRangeDb,
      edt: result.decayL.edt,
      t20: result.decayL.t20,
      t30: result.decayL.t30,
      truncation: result.decayL.truncation,
      clarity: result.decayL.clarity,
      warnings: result.decayL.warnings,
    },
    decayR: {
      status: result.decayR.status,
      totalEnergy: result.decayR.totalEnergy,
      peakAmplitude: result.decayR.peakAmplitude,
      dynamicRangeDb: result.decayR.dynamicRangeDb,
      edt: result.decayR.edt,
      t20: result.decayR.t20,
      t30: result.decayR.t30,
      truncation: result.decayR.truncation,
      clarity: result.decayR.clarity,
      warnings: result.decayR.warnings,
    },
    octaveBandsL: result.octaveBandsL,
    stereo: {
      disclaimer: result.stereo.disclaimer,
      globalCorrelation: result.stereo.globalCorrelation,
      earlyCorrelation: result.stereo.earlyCorrelation,
      lateCorrelation: result.stereo.lateCorrelation,
      maxAbsCrossCorrelation: result.stereo.maxAbsCrossCorrelation,
      maxCrossCorrelationLagMs: result.stereo.maxCrossCorrelationLagMs,
      midEnergy: result.stereo.midEnergy,
      sideEnergy: result.stereo.sideEnergy,
      sideToMidRatioDb: result.stereo.sideToMidRatioDb,
      stereoWidthIndex: result.stereo.stereoWidthIndex,
      channelEnergyL: result.stereo.channelEnergyL,
      channelEnergyR: result.stereo.channelEnergyR,
      lrEnergyBalanceDb: result.stereo.lrEnergyBalanceDb,
      transferMatrixMetrics: result.stereo.transferMatrixMetrics,
      warnings: result.stereo.warnings,
    },
    echoDensityL: result.echoDensityL
      ? {
          windowMs: result.echoDensityL.windowMs,
          mixingThreshold: result.echoDensityL.mixingThreshold,
          mixingPersistenceMs: result.echoDensityL.mixingPersistenceMs,
          peakNed: result.echoDensityL.peakNed,
          meanLateNed: result.echoDensityL.meanLateNed,
          mixingTimeMs: result.echoDensityL.mixingTimeMs,
          mixingConfidence: result.echoDensityL.mixingConfidence,
          mixingDefinition: result.echoDensityL.mixingDefinition,
          warnings: result.echoDensityL.warnings,
        }
      : undefined,
    spectral: result.spectral
      ? {
          spectrumKind: result.spectral.spectrumKind,
          spectrumLabel: result.spectral.spectrumLabel,
          fftSize: result.spectral.fftSize,
          sampleRate: result.spectral.sampleRate,
          warnings: result.spectral.warnings,
        }
      : undefined,
    curves: snapshot.curves,
    diagnostics: result.render.diagnostics,
    bufferLimitEvents: result.render.bufferLimitEvents,
    warnings: result.warnings,
  };
  return JSON.stringify(payload, null, 2);
}

export function exportAnalysisCsv(result: AnalysisResult, dataset: CsvExportDataset): string {
  const lines: string[] = [];

  if (dataset === 'edc') {
    lines.push('time_sec,edc_L_db,edc_R_db');
    const times = result.decayL.edcTimesSec;
    const l = result.decayL.edcCurveDb;
    const r = result.decayR.edcCurveDb;
    const n = Math.min(times.length, l.length, r.length);
    for (let i = 0; i < n; i++) {
      lines.push(`${times[i].toFixed(6)},${l[i].toFixed(4)},${r[i].toFixed(4)}`);
    }
  } else if (dataset === 'octaveBands') {
    lines.push('center_hz,low_hz,high_hz,rel_level_db,edt_sec,t20_sec,t30_sec,t20_r2,ringing_guard_ms,valid');
    for (const b of result.octaveBandsL?.bands ?? []) {
      lines.push(
        [
          b.centerFreqHz,
          b.lowFreqHz,
          b.highFreqHz,
          b.relativeLevelDb.toFixed(3),
          b.edt.valid && b.edt.valueSec !== null ? b.edt.valueSec.toFixed(5) : '',
          b.t20.valid && b.t20.valueSec !== null ? b.t20.valueSec.toFixed(5) : '',
          b.t30.valid && b.t30.valueSec !== null ? b.t30.valueSec.toFixed(5) : '',
          b.t20.rSquared !== null ? b.t20.rSquared.toFixed(5) : '',
          b.filterRingingGuardMs,
          b.valid ? 'true' : 'false',
        ].join(','),
      );
    }
  } else if (dataset === 'echoDensity') {
    lines.push('time_sec,ned_L,ned_R');
    const t = result.echoDensityL?.timesSec ?? new Float32Array(0);
    const nedL = result.echoDensityL?.ned ?? new Float32Array(0);
    const nedR = result.echoDensityR?.ned ?? new Float32Array(0);
    for (let i = 0; i < t.length; i++) {
      lines.push(`${t[i].toFixed(6)},${(nedL[i] ?? 0).toFixed(5)},${(nedR[i] ?? 0).toFixed(5)}`);
    }
  } else if (dataset === 'stereoCorrelation') {
    lines.push('time_sec,correlation_lr');
    const t = result.stereo.windowTimesSec;
    const c = result.stereo.windowedCorrelation;
    for (let i = 0; i < t.length; i++) {
      lines.push(`${t[i].toFixed(6)},${c[i].toFixed(5)}`);
    }
  } else if (dataset === 'spectrum') {
    lines.push('freq_hz,mag_L_db,mag_R_db');
    const f = result.spectral?.plotFreqHz ?? new Float32Array(0);
    const l = result.spectral?.plotMagDbL ?? new Float32Array(0);
    const r = result.spectral?.plotMagDbR ?? new Float32Array(0);
    for (let i = 0; i < f.length; i++) {
      lines.push(`${f[i].toFixed(3)},${l[i].toFixed(4)},${r[i].toFixed(4)}`);
    }
  }

  return lines.join('\n') + '\n';
}

function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * Encodes multi-channel Float32 audio into a standard RIFF WAVE ArrayBuffer.
 *   - 'float32' (default): IEEE 754 float (formatCode = 3, 32-bit). Preserves full dynamic range
 *     including samples > 1.0 without clipping or normalization.
 *   - 'pcm16': 16-bit signed integer PCM (formatCode = 1). Clamps to [-1, +1] ONLY if needed and
 *     explicitly counts & warns about clipped samples — NEVER silently normalizes gain.
 */
export function encodeWavBuffer(
  channels: Float32Array[],
  sampleRate: number,
  format: WavExportFormat = 'float32',
  contextWarnings: string[] = [],
): WavExportOutput {
  if (channels.length === 0) {
    throw new Error('Cannot encode WAV with 0 channels.');
  }
  const numChannels = channels.length;
  const numSamples = channels[0].length;
  const bytesPerSample = format === 'float32' ? 4 : 2;
  const bitDepth = bytesPerSample * 8;
  const formatCode = format === 'float32' ? 3 : 1; // 3 = IEEE_FLOAT, 1 = PCM
  const dataByteLength = numSamples * numChannels * bytesPerSample;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;

  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, formatCode, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataByteLength, true);

  let peakAmplitude = 0;
  let clippedSamples = 0;
  let offset = 44;

  if (format === 'float32') {
    for (let i = 0; i < numSamples; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const raw = channels[ch][i];
        const v = Number.isFinite(raw) ? raw : 0;
        const a = Math.abs(v);
        if (a > peakAmplitude) peakAmplitude = a;
        view.setFloat32(offset, v, true);
        offset += 4;
      }
    }
  } else {
    for (let i = 0; i < numSamples; i++) {
      for (let ch = 0; ch < numChannels; ch++) {
        const raw = channels[ch][i];
        const v = Number.isFinite(raw) ? raw : 0;
        const a = Math.abs(v);
        if (a > peakAmplitude) peakAmplitude = a;
        if (a > 1.0) clippedSamples++;
        const clamped = v < -1 ? -1 : v > 1 ? 1 : v;
        const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
        view.setInt16(offset, int16, true);
        offset += 2;
      }
    }
  }

  const warnings = [...contextWarnings];
  if (format === 'pcm16' && clippedSamples > 0) {
    warnings.push(
      `PCM16 export clamped ${clippedSamples} sample(s) exceeding 0 dBFS (peak = ${peakAmplitude.toFixed(3)}). Use Float32 WAV to preserve headroom without clipping.`,
    );
  } else if (format === 'float32' && peakAmplitude > 1.0) {
    warnings.push(
      `Float32 WAV preserves unclipped peak amplitude ${peakAmplitude.toFixed(3)} (> 0 dBFS) without normalization.`,
    );
  }

  return {
    buffer,
    format,
    numChannels,
    sampleRate,
    numSamples,
    peakAmplitude,
    clippedSamples,
    warnings,
  };
}

export function exportAnalysisWav(
  result: AnalysisResult,
  format: WavExportFormat = 'float32',
  includeTransferMatrix = false,
): WavExportOutput {
  const ctxWarnings: string[] = [];
  if (result.system.classification === 'LTV' || result.system.classification === 'NONLINEAR') {
    ctxWarnings.push(
      `System is ${result.system.classification}: exported WAV is an excitation-specific response, not a universal LTI convolution IR.`,
    );
  }
  if (includeTransferMatrix && result.render.transferMatrix) {
    const tm = result.render.transferMatrix;
    ctxWarnings.push('4-channel WAV channel order: [Ch1=hLL, Ch2=hLR, Ch3=hRL, Ch4=hRR] (output_input convention).');
    return encodeWavBuffer([tm.hLL, tm.hLR, tm.hRL, tm.hRR], result.render.sampleRate, format, ctxWarnings);
  }
  return encodeWavBuffer([result.render.channelL, result.render.channelR], result.render.sampleRate, format, ctxWarnings);
}

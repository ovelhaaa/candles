/**
 * Binary PCM Codec, Independent PCM Comparator & Numerical Precision Contract — Candles M3.5.2
 *
 * Pure TypeScript, zero React/DOM/Node-fs dependencies.
 * Provides:
 *  - Explicit IEEE-754 Float32 Little-Endian planar binary PCM encode/decode
 *    (`[L_0, L_1, ..., L_{N-1}, R_0, R_1, ..., R_{N-1}]`)
 *  - Optional IEEE-754 Float32 stereo WAV encoder for human audition
 *  - Independent stereo PCM comparator (L, R, stereo combined) with explicit
 *    near-zero/silence policy and ZERO automatic time-alignment
 *  - Acoustic metric parity comparator for long-term C++/WASM/hardware qualification
 *  - Pre-declared numerical equivalence contract (`ReferencePrecision` vs `EmbeddedFloat32`)
 */

import { analyzeSchroederDecay } from '../analysis/decay/schroeder';
import { analyzeEchoDensity } from '../analysis/density/echoDensity';
import { analyzeStereoResponse } from '../analysis/stereo/stereoAnalysis';
import { sha256Bytes } from './sha256';

export interface BinaryPcmLayoutSpec {
  format: 'IEEE_754_FLOAT32_LE_PLANAR';
  channelOrder: ['L', 'R'];
  channels: 2;
  bytesPerSample: 4;
  endianness: 'little';
  layoutDescription: string;
}

export const BINARY_PCM_LAYOUT_SPEC: BinaryPcmLayoutSpec = {
  format: 'IEEE_754_FLOAT32_LE_PLANAR',
  channelOrder: ['L', 'R'],
  channels: 2,
  bytesPerSample: 4,
  endianness: 'little',
  layoutDescription:
    'Planar IEEE-754 float32 little-endian: first N*4 bytes are Left channel [L_0..L_{N-1}], followed immediately by N*4 bytes of Right channel [R_0..R_{N-1}]. Total byteLength === N * 2 * 4.',
};

/**
 * Encodes stereo audio buffers into explicit planar IEEE-754 Float32 Little-Endian bytes.
 * Never depends on host endianness.
 */
export function encodePlanarFloat32LE(
  L: Float32Array | Float64Array,
  R: Float32Array | Float64Array,
): Uint8Array {
  if (L.length !== R.length) {
    throw new Error(`Channel length mismatch: L=${L.length}, R=${R.length}`);
  }
  const n = L.length;
  const bytes = new Uint8Array(n * 8);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < n; i++) {
    view.setFloat32(i * 4, Math.fround(L[i]), true);
  }
  const rBase = n * 4;
  for (let i = 0; i < n; i++) {
    view.setFloat32(rBase + i * 4, Math.fround(R[i]), true);
  }
  return bytes;
}

/**
 * Decodes explicit planar IEEE-754 Float32 Little-Endian bytes into stereo Float32Arrays.
 */
export function decodePlanarFloat32LE(
  bytes: Uint8Array,
  expectedSamples?: number,
): { L: Float32Array; R: Float32Array; sampleCount: number } {
  if (bytes.byteLength % 8 !== 0) {
    throw new Error(
      `Invalid planar float32 stereo byte length ${bytes.byteLength} (must be multiple of 8 bytes).`,
    );
  }
  const sampleCount = bytes.byteLength / 8;
  if (expectedSamples !== undefined && sampleCount !== expectedSamples) {
    throw new Error(
      `Decoded sample count ${sampleCount} does not match expected ${expectedSamples}.`,
    );
  }
  const L = new Float32Array(sampleCount);
  const R = new Float32Array(sampleCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < sampleCount; i++) {
    L[i] = view.getFloat32(i * 4, true);
  }
  const rBase = sampleCount * 4;
  for (let i = 0; i < sampleCount; i++) {
    R[i] = view.getFloat32(rBase + i * 4, true);
  }
  return { L, R, sampleCount };
}

/**
 * Computes integral SHA-256 digest of planar Float32 LE stereo PCM.
 */
export function computePlanarFloat32Sha256(
  L: Float32Array | Float64Array,
  R: Float32Array | Float64Array,
): { sha256: string; byteLength: number; bytes: Uint8Array } {
  const bytes = encodePlanarFloat32LE(L, R);
  return {
    sha256: sha256Bytes(bytes),
    byteLength: bytes.byteLength,
    bytes,
  };
}

/**
 * Encodes stereo IEEE-754 Float32 WAV (format tag 3 = WAVE_FORMAT_IEEE_FLOAT) for human audition.
 */
export function encodeStereoFloat32Wav(
  L: Float32Array | Float64Array,
  R: Float32Array | Float64Array,
  sampleRate: number,
): Uint8Array {
  const n = Math.min(L.length, R.length);
  const dataBytes = n * 2 * 4;
  const totalBytes = 44 + dataBytes;
  const out = new Uint8Array(totalBytes);
  const v = new DataView(out.buffer);
  const writeAscii = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
  };
  writeAscii(0, 'RIFF');
  v.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  v.setUint32(16, 16, true); // PCM/IEEE fmt chunk size
  v.setUint16(20, 3, true); // WAVE_FORMAT_IEEE_FLOAT
  v.setUint16(22, 2, true); // channels
  v.setUint32(24, Math.round(sampleRate), true);
  v.setUint32(28, Math.round(sampleRate) * 8, true); // byteRate
  v.setUint16(32, 8, true); // blockAlign
  v.setUint16(34, 32, true); // bitsPerSample
  writeAscii(36, 'data');
  v.setUint32(40, dataBytes, true);
  let pos = 44;
  for (let i = 0; i < n; i++) {
    v.setFloat32(pos, Math.fround(L[i]), true);
    pos += 4;
    v.setFloat32(pos, Math.fround(R[i]), true);
    pos += 4;
  }
  return out;
}

export interface ChannelPcmComparison {
  sampleCount: number;
  allFiniteRef: boolean;
  allFiniteTest: boolean;
  isNearZeroReference: boolean;
  maxAbsError: number;
  maxAbsErrorSampleIndex: number;
  meanAbsError: number;
  rmsError: number;
  refRms: number;
  testRms: number;
  relativeRmsError: number | null;
  snrDb: number | null;
  correlation: number | null;
  energyRef: number;
  energyTest: number;
  energyDeviationDb: number | null;
  peakRef: number;
  peakTest: number;
  peakAbsDeviation: number;
  onsetRef: number | null;
  onsetTest: number | null;
  onsetParityExact: boolean;
  firstDivergenceSample: number | null;
  divergenceToleranceUsed: number;
}

export interface StereoPcmComparisonReport {
  sampleCount: number;
  lengthMismatch: boolean;
  autoAlignmentApplied: false;
  silencePolicy: {
    energyFloor: number;
    silenceRmsThreshold: number;
    onsetThreshold: number;
    behavior: string;
  };
  left: ChannelPcmComparison;
  right: ChannelPcmComparison;
  stereo: ChannelPcmComparison;
  exactBitParityFloat32: boolean;
  temporalDivergenceProfile: Array<{
    windowIndex: number;
    startSample: number;
    endSample: number;
    maxAbsError: number;
    rmsError: number;
  }>;
}

export interface PcmCompareOptions {
  divergenceThreshold?: number;
  onsetThreshold?: number;
  silenceRmsThreshold?: number;
  energyFloor?: number;
  temporalWindowSamples?: number;
}

function compareSingleChannel(
  ref: Float32Array | Float64Array,
  test: Float32Array | Float64Array,
  opts: Required<PcmCompareOptions>,
): ChannelPcmComparison {
  const n = Math.min(ref.length, test.length);
  let allFiniteRef = true;
  let allFiniteTest = true;
  let maxAbsError = 0;
  let maxAbsErrorSampleIndex = -1;
  let sumAbsError = 0;
  let sumSqError = 0;
  let energyRef = 0;
  let energyTest = 0;
  let sumRef = 0;
  let sumTest = 0;
  let peakRef = 0;
  let peakTest = 0;
  let onsetRef: number | null = null;
  let onsetTest: number | null = null;
  let firstDivergenceSample: number | null = null;

  for (let i = 0; i < n; i++) {
    const a = ref[i];
    const b = test[i];
    if (!Number.isFinite(a)) allFiniteRef = false;
    if (!Number.isFinite(b)) allFiniteTest = false;
    const safeA = Number.isFinite(a) ? a : 0;
    const safeB = Number.isFinite(b) ? b : 0;
    const diff = Math.abs(safeA - safeB);
    if (diff > maxAbsError) {
      maxAbsError = diff;
      maxAbsErrorSampleIndex = i;
    }
    if (firstDivergenceSample === null && diff > opts.divergenceThreshold) {
      firstDivergenceSample = i;
    }
    sumAbsError += diff;
    sumSqError += diff * diff;
    energyRef += safeA * safeA;
    energyTest += safeB * safeB;
    sumRef += safeA;
    sumTest += safeB;
    const absA = Math.abs(safeA);
    const absB = Math.abs(safeB);
    if (absA > peakRef) peakRef = absA;
    if (absB > peakTest) peakTest = absB;
    if (onsetRef === null && absA > opts.onsetThreshold) onsetRef = i;
    if (onsetTest === null && absB > opts.onsetThreshold) onsetTest = i;
  }

  const refRms = n > 0 ? Math.sqrt(energyRef / n) : 0;
  const testRms = n > 0 ? Math.sqrt(energyTest / n) : 0;
  const rmsError = n > 0 ? Math.sqrt(sumSqError / n) : 0;
  const meanAbsError = n > 0 ? sumAbsError / n : 0;
  const isNearZeroReference = refRms < opts.silenceRmsThreshold;

  let relativeRmsError: number | null = null;
  let snrDb: number | null = null;
  let correlation: number | null = null;
  let energyDeviationDb: number | null = null;

  if (!isNearZeroReference && energyRef > opts.energyFloor) {
    relativeRmsError = rmsError / refRms;
    snrDb =
      sumSqError <= opts.energyFloor
        ? 300.0
        : 10 * Math.log10(energyRef / sumSqError);
    energyDeviationDb =
      energyTest > opts.energyFloor
        ? 10 * Math.log10(energyTest / energyRef)
        : -300.0;

    // Pearson correlation (zero-mean) with fallback to uncentered cosine if constant signal
    const meanA = sumRef / n;
    const meanB = sumTest / n;
    let num = 0;
    let denA = 0;
    let denB = 0;
    for (let i = 0; i < n; i++) {
      const da = (Number.isFinite(ref[i]) ? ref[i] : 0) - meanA;
      const db = (Number.isFinite(test[i]) ? test[i] : 0) - meanB;
      num += da * db;
      denA += da * da;
      denB += db * db;
    }
    if (denA > opts.energyFloor && denB > opts.energyFloor) {
      correlation = num / Math.sqrt(denA * denB);
    } else if (energyRef > opts.energyFloor && energyTest > opts.energyFloor) {
      let dot = 0;
      for (let i = 0; i < n; i++) {
        dot += (Number.isFinite(ref[i]) ? ref[i] : 0) * (Number.isFinite(test[i]) ? test[i] : 0);
      }
      correlation = dot / Math.sqrt(energyRef * energyTest);
    }
  }

  return {
    sampleCount: n,
    allFiniteRef,
    allFiniteTest,
    isNearZeroReference,
    maxAbsError,
    maxAbsErrorSampleIndex,
    meanAbsError,
    rmsError,
    refRms,
    testRms,
    relativeRmsError,
    snrDb,
    correlation,
    energyRef,
    energyTest,
    energyDeviationDb,
    peakRef,
    peakTest,
    peakAbsDeviation: Math.abs(peakRef - peakTest),
    onsetRef,
    onsetTest,
    onsetParityExact: onsetRef === onsetTest,
    firstDivergenceSample,
    divergenceToleranceUsed: opts.divergenceThreshold,
  };
}

/**
 * Independent stereo PCM comparator.
 * NEVER shifts, time-aligns, or masks phase/onset discrepancies.
 */
export function compareStereoPcm(
  refL: Float32Array | Float64Array,
  refR: Float32Array | Float64Array,
  testL: Float32Array | Float64Array,
  testR: Float32Array | Float64Array,
  options: PcmCompareOptions = {},
): StereoPcmComparisonReport {
  const opts: Required<PcmCompareOptions> = {
    divergenceThreshold: options.divergenceThreshold ?? 1e-6,
    onsetThreshold: options.onsetThreshold ?? 1e-6,
    silenceRmsThreshold: options.silenceRmsThreshold ?? 1e-10,
    energyFloor: options.energyFloor ?? 1e-24,
    temporalWindowSamples: options.temporalWindowSamples ?? 2048,
  };

  const lengthMismatch =
    refL.length !== refR.length ||
    testL.length !== testR.length ||
    refL.length !== testL.length;

  const n = Math.min(refL.length, refR.length, testL.length, testR.length);
  const left = compareSingleChannel(refL.subarray(0, n), testL.subarray(0, n), opts);
  const right = compareSingleChannel(refR.subarray(0, n), testR.subarray(0, n), opts);

  // Interleaved combined stereo vector for unified stereo metrics
  const refStereo = new Float64Array(n * 2);
  const testStereo = new Float64Array(n * 2);
  let exactBitParityFloat32 = !lengthMismatch;
  for (let i = 0; i < n; i++) {
    refStereo[i * 2] = refL[i];
    refStereo[i * 2 + 1] = refR[i];
    testStereo[i * 2] = testL[i];
    testStereo[i * 2 + 1] = testR[i];
    if (
      exactBitParityFloat32 &&
      (Math.fround(refL[i]) !== Math.fround(testL[i]) ||
        Math.fround(refR[i]) !== Math.fround(testR[i]))
    ) {
      exactBitParityFloat32 = false;
    }
  }
  const stereo = compareSingleChannel(refStereo, testStereo, opts);

  const temporalDivergenceProfile: StereoPcmComparisonReport['temporalDivergenceProfile'] = [];
  const win = Math.max(64, opts.temporalWindowSamples);
  for (let start = 0, wIdx = 0; start < n; start += win, wIdx++) {
    const end = Math.min(n, start + win);
    let wMax = 0;
    let wSumSq = 0;
    for (let i = start; i < end; i++) {
      const dL = Math.abs(refL[i] - testL[i]);
      const dR = Math.abs(refR[i] - testR[i]);
      if (dL > wMax) wMax = dL;
      if (dR > wMax) wMax = dR;
      wSumSq += dL * dL + dR * dR;
    }
    temporalDivergenceProfile.push({
      windowIndex: wIdx,
      startSample: start,
      endSample: end,
      maxAbsError: wMax,
      rmsError: Math.sqrt(wSumSq / Math.max(1, (end - start) * 2)),
    });
  }

  return {
    sampleCount: n,
    lengthMismatch,
    autoAlignmentApplied: false,
    silencePolicy: {
      energyFloor: opts.energyFloor,
      silenceRmsThreshold: opts.silenceRmsThreshold,
      onsetThreshold: opts.onsetThreshold,
      behavior:
        'When refRms < silenceRmsThreshold, relativeRmsError/snrDb/correlation/energyDeviationDb return null; evaluation MUST use absolute thresholds (maxAbsError & rmsError) without dividing by zero.',
    },
    left,
    right,
    stereo,
    exactBitParityFloat32,
    temporalDivergenceProfile,
  };
}

export interface AcousticParityReport {
  sampleRate: number;
  refMetrics: {
    edtSec: number | null;
    t20Sec: number | null;
    t30Sec: number | null;
    mixingTimeMs: number | null;
    lateNedMean: number | null;
    lateIacc: number | null;
    stereoEnergyL: number;
    stereoEnergyR: number;
  };
  testMetrics: {
    edtSec: number | null;
    t20Sec: number | null;
    t30Sec: number | null;
    mixingTimeMs: number | null;
    lateNedMean: number | null;
    lateIacc: number | null;
    stereoEnergyL: number;
    stereoEnergyR: number;
  };
  deltas: {
    edtDeltaSec: number | null;
    t20DeltaSec: number | null;
    t30DeltaSec: number | null;
    t30RelErrorPct: number | null;
    mixingTimeDeltaMs: number | null;
    lateNedDelta: number | null;
    lateIaccDelta: number | null;
    energyDeviationLDb: number | null;
    energyDeviationRDb: number | null;
  };
}

export function compareAcousticMetrics(
  refL: Float32Array | Float64Array,
  refR: Float32Array | Float64Array,
  testL: Float32Array | Float64Array,
  testR: Float32Array | Float64Array,
  sampleRate: number,
): AcousticParityReport {
  const rL32 = refL instanceof Float32Array ? refL : Float32Array.from(refL);
  const rR32 = refR instanceof Float32Array ? refR : Float32Array.from(refR);
  const tL32 = testL instanceof Float32Array ? testL : Float32Array.from(testL);
  const tR32 = testR instanceof Float32Array ? testR : Float32Array.from(testR);
  const rDecay = analyzeSchroederDecay(rL32, sampleRate);
  const rNed = analyzeEchoDensity(rL32, sampleRate);
  const rStereo = analyzeStereoResponse(rL32, rR32, sampleRate);

  const tDecay = analyzeSchroederDecay(tL32, sampleRate);
  const tNed = analyzeEchoDensity(tL32, sampleRate);
  const tStereo = analyzeStereoResponse(tL32, tR32, sampleRate);

  const energy = (arr: Float32Array) => {
    let s = 0;
    for (let i = 0; i < arr.length; i++) s += arr[i] * arr[i];
    return s;
  };
  const rEL = energy(rL32);
  const rER = energy(rR32);
  const tEL = energy(tL32);
  const tER = energy(tR32);

  const sub = (a: number | null, b: number | null) =>
    a !== null && b !== null ? Math.abs(a - b) : null;
  const dbDiff = (eRef: number, eTest: number) =>
    eRef > 1e-24 && eTest > 1e-24 ? 10 * Math.log10(eTest / eRef) : null;

  const rEdt = rDecay.edt.valid ? rDecay.edt.valueSec : null;
  const rT20 = rDecay.t20.valid ? rDecay.t20.valueSec : null;
  const rT30 = rDecay.t30.valid ? rDecay.t30.valueSec : null;
  const rMix = rNed.mixingTimeMs;
  const rLateNed = rNed.meanLateNed;
  const rLateIacc = rStereo.lateCorrelation;

  const tEdt = tDecay.edt.valid ? tDecay.edt.valueSec : null;
  const tT20 = tDecay.t20.valid ? tDecay.t20.valueSec : null;
  const tT30 = tDecay.t30.valid ? tDecay.t30.valueSec : null;
  const tMix = tNed.mixingTimeMs;
  const tLateNed = tNed.meanLateNed;
  const tLateIacc = tStereo.lateCorrelation;

  return {
    sampleRate,
    refMetrics: {
      edtSec: rEdt,
      t20Sec: rT20,
      t30Sec: rT30,
      mixingTimeMs: rMix,
      lateNedMean: rLateNed,
      lateIacc: rLateIacc,
      stereoEnergyL: rEL,
      stereoEnergyR: rER,
    },
    testMetrics: {
      edtSec: tEdt,
      t20Sec: tT20,
      t30Sec: tT30,
      mixingTimeMs: tMix,
      lateNedMean: tLateNed,
      lateIacc: tLateIacc,
      stereoEnergyL: tEL,
      stereoEnergyR: tER,
    },
    deltas: {
      edtDeltaSec: sub(rEdt, tEdt),
      t20DeltaSec: sub(rT20, tT20),
      t30DeltaSec: sub(rT30, tT30),
      t30RelErrorPct:
        rT30 !== null && tT30 !== null && rT30 > 1e-6
          ? (Math.abs(rT30 - tT30) / rT30) * 100
          : null,
      mixingTimeDeltaMs: sub(rMix, tMix),
      lateNedDelta: sub(rLateNed, tLateNed),
      lateIaccDelta: sub(rLateIacc, tLateIacc),
      energyDeviationLDb: dbDiff(rEL, tEL),
      energyDeviationRDb: dbDiff(rER, tER),
    },
  };
}

export interface NumericalPrecisionContractV1_1 {
  schemaVersion: 'candles-precision-contract-v1.1.0';
  algorithmId: string;
  algorithmVersion: string;
  binaryPcmLayout: BinaryPcmLayoutSpec;
  comparisonRules: {
    noAutoTimeAlignment: true;
    channelsEvaluated: ['L', 'R', 'stereo'];
    onsetToleranceSamples: 0;
    silenceRmsThreshold: number;
    energyFloor: number;
    nearZeroPolicy: string;
    longTailPolicy: string;
    modulationDriftPolicy: string;
    freezePolicy: string;
    automationTransitionPolicy: string;
  };
  profiles: {
    ReferencePrecision: {
      description: string;
      delayBufferStorage: 'float32';
      filterStatesAndCoeffs: 'float64';
      oscillatorPhaseAndLut: 'float64';
      matrixAndAccumulators: 'float64';
      tolerances: {
        silenceMaxAbsError: number;
        staticShortFixturesMaxAbsError: number;
        staticShortFixturesMinSnrDb: number;
        modulatedFixturesMaxAbsError: number;
        modulatedFixturesRmsError: number;
        modulatedFixturesMinSnrDb: number;
        automationAndFreezeMaxAbsError: number;
        automationAndFreezeMinSnrDb: number;
        longStressMaxAbsError: number;
        longStressMinSnrDb: number;
        traceStateMaxAbsError: number;
        acousticT30RelErrorPctMax: number;
        acousticMixingTimeDeltaMsMax: number;
        acousticLateIaccDeltaMax: number;
      };
    };
    EmbeddedFloat32: {
      description: string;
      delayBufferStorage: 'float32';
      filterStatesAndCoeffs: 'float32';
      oscillatorPhaseAndLut: 'float32_or_uint32_phase_with_float32_lut';
      matrixAndAccumulators: 'float32';
      tolerances: {
        silenceMaxAbsError: number;
        staticShortFixturesMaxAbsError: number;
        staticShortFixturesMinSnrDb: number;
        modulatedFixturesMaxAbsError: number;
        modulatedFixturesRmsError: number;
        modulatedFixturesMinSnrDb: number;
        automationAndFreezeMaxAbsError: number;
        automationAndFreezeMinSnrDb: number;
        longStressMaxAbsError: number;
        longStressMinSnrDb: number;
        traceStateMaxAbsError: number;
        acousticT30RelErrorPctMax: number;
        acousticMixingTimeDeltaMsMax: number;
        acousticLateIaccDeltaMax: number;
      };
    };
  };
}

export const SIGNATURE_PRECISION_CONTRACT_V1_1: NumericalPrecisionContractV1_1 = {
  schemaVersion: 'candles-precision-contract-v1.1.0',
  algorithmId: 'sig-v1-selective',
  algorithmVersion: '1.0.0',
  binaryPcmLayout: BINARY_PCM_LAYOUT_SPEC,
  comparisonRules: {
    noAutoTimeAlignment: true,
    channelsEvaluated: ['L', 'R', 'stereo'],
    onsetToleranceSamples: 0,
    silenceRmsThreshold: 1e-10,
    energyFloor: 1e-24,
    nearZeroPolicy:
      'For silent or near-zero fixtures (refRms < 1e-10), SNR/relative-RMS/correlation are explicitly null and MUST NOT be coerced to pass; pass/fail uses absolute maxAbsError and rmsError thresholds.',
    longTailPolicy:
      'For decaying impulse tails (> 1 s), both global SNR/maxAbsError AND acoustic parity (T30, mixing time, late IACC, band decay) must pass; late tail truncation below -120 dBFS does not override early/mid parity.',
    modulationDriftPolicy:
      'Modulated fixtures (F04..F14) test exact LUT sine + Catmull-Rom phase alignment. ReferencePrecision requires float64 phase accumulation matching JS; EmbeddedFloat32 permits bounded phase-rounding drift quantified by RMS/SNR and acoustic parity.',
    freezePolicy:
      'Freeze transitions (F13) enforce STATIC_SAFE_FREEZE (modulation smoothly ramps to 0 before lossless bypass engages); comparator validates both ramp phase and frozen sustain energy conservation without divergence.',
    automationTransitionPolicy:
      'Automation fixtures (F10, F11) apply events strictly at block boundaries prior to processBlock; comparator checks both transient window and post-convergence steady state with zero click spikes.',
  },
  profiles: {
    ReferencePrecision: {
      description:
        'Desktop / C++17 / WASM reference port matching Candles JS CausalExecutor precision: float32 circular delay RAM + float64 DF2T SOS states, absorption coefficients, LUT oscillator phase, and feedback matrix arithmetic.',
      delayBufferStorage: 'float32',
      filterStatesAndCoeffs: 'float64',
      oscillatorPhaseAndLut: 'float64',
      matrixAndAccumulators: 'float64',
      tolerances: {
        silenceMaxAbsError: 1e-12,
        staticShortFixturesMaxAbsError: 1e-6,
        staticShortFixturesMinSnrDb: 120.0,
        modulatedFixturesMaxAbsError: 2e-6,
        modulatedFixturesRmsError: 5e-7,
        modulatedFixturesMinSnrDb: 115.0,
        automationAndFreezeMaxAbsError: 5e-6,
        automationAndFreezeMinSnrDb: 110.0,
        longStressMaxAbsError: 1e-5,
        longStressMinSnrDb: 105.0,
        traceStateMaxAbsError: 1e-6,
        acousticT30RelErrorPctMax: 0.25,
        acousticMixingTimeDeltaMsMax: 1.0,
        acousticLateIaccDeltaMax: 0.005,
      },
    },
    EmbeddedFloat32: {
      description:
        'MCU / STM32H743 single-precision FPU profile: float32 delay RAM, float32 DF2T SOS states/coeffs, float32 or Q32 phase accumulator + float32 LUT, and float32 Hadamard matrix arithmetic. Requires acoustic + bounded waveform parity rather than bit-exact float64 parity.',
      delayBufferStorage: 'float32',
      filterStatesAndCoeffs: 'float32',
      oscillatorPhaseAndLut: 'float32_or_uint32_phase_with_float32_lut',
      matrixAndAccumulators: 'float32',
      tolerances: {
        silenceMaxAbsError: 1e-7,
        staticShortFixturesMaxAbsError: 5e-4,
        staticShortFixturesMinSnrDb: 72.0,
        modulatedFixturesMaxAbsError: 2e-3,
        modulatedFixturesRmsError: 5e-4,
        modulatedFixturesMinSnrDb: 65.0,
        automationAndFreezeMaxAbsError: 3e-3,
        automationAndFreezeMinSnrDb: 62.0,
        longStressMaxAbsError: 5e-3,
        longStressMinSnrDb: 60.0,
        traceStateMaxAbsError: 1e-3,
        acousticT30RelErrorPctMax: 2.0,
        acousticMixingTimeDeltaMsMax: 3.0,
        acousticLateIaccDeltaMax: 0.03,
      },
    },
  },
};

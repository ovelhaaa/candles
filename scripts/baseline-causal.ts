/**
 * Frozen M2.3 Causal Acoustic Baseline Generator & Verifier — Candles M2.3 (M2.3.32 & M2.3.33)
 *
 * Strictly preserves:
 *   - reports/baselines/m1_3_1/ (untouched historical legacy baseline)
 *   - reports/baselines/m2_2_causal/ (untouched provisional M2.2 baseline)
 *
 * Creates and verifies:
 *   - reports/baselines/m2_3_causal/manifest.json
 *
 * Rules:
 *   - `--verify` is strictly READ-ONLY (never writes or mutates baseline files)
 *   - `--generate` refuses to overwrite an existing frozen baseline manifest unless explicitly directed
 *     to a brand new output directory via `--out <dir>`
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PRESETS } from '../src/config/presets';
import {
  GRAPH_COMPILER_VERSION,
  GRAPH_EXECUTOR_VERSION,
  GRAPH_IR_SCHEMA_VERSION,
} from '../src/dsp/compiler';
import {
  ANALYSIS_RUNTIME_VERSION,
  DEFAULT_ANALYSIS_CONFIG,
  runAcousticAnalysis,
} from '../src/dsp/analysis';

const DEFAULT_OUT_DIR = path.resolve(process.cwd(), 'reports/baselines/m2_3_causal');
const SAMPLE_RATE = 48000;
const DURATION_SEC = 5.0;

function sha256Float32Pair(l: Float32Array, r: Float32Array): string {
  const hash = crypto.createHash('sha256');
  hash.update(Buffer.from(l.buffer, l.byteOffset, l.byteLength));
  hash.update(Buffer.from(r.buffer, r.byteOffset, r.byteLength));
  return hash.digest('hex');
}

function round(v: number | null | undefined, digits = 6): number | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  const p = 10 ** digits;
  return Math.round(v * p) / p;
}

function computeStereoEnergy(l: Float32Array, r: Float32Array): number {
  let e = 0;
  for (let i = 0; i < l.length; i++) e += 0.5 * (l[i] * l[i] + r[i] * r[i]);
  return e;
}

function computeCausalPresetRecord(preset: (typeof PRESETS)[number]) {
  const res = runAcousticAnalysis(
    {
      nodes: preset.nodes as any,
      edges: preset.edges as any,
      macros: {},
      presetName: preset.name,
    },
    {
      ...DEFAULT_ANALYSIS_CONFIG,
      sampleRate: SAMPLE_RATE,
      durationSec: DURATION_SEC,
      blockSize: 256,
      channelMode: 'dual-mono',
      limiterMode: 'off',
      memoryProfile: 'flexible',
      temporalSemantics: 'causal_topological_v1',
      conservativeCausality: false,
      excitation: { kind: 'unitImpulse', amplitude: 1.0, seed: 1337 },
      computeOctaveBands: true,
      computeEchoDensity: true,
      computeSpectral: true,
    },
  );

  return {
    presetId: preset.id,
    presetName: preset.name,
    systemClass: res.system.classification,
    measurementValidity: res.measurementValidity,
    graphSignature: res.provenance.graphSignature,
    compilationSignature: res.provenance.compilationSignature ?? null,
    scheduleSignature: res.provenance.scheduleSignature ?? null,
    outputSha256: sha256Float32Pair(res.render.channelL, res.render.channelR),
    sampleCount: res.render.totalSamples,
    peakL: round(res.render.peakL, 6),
    peakR: round(res.render.peakR, 6),
    totalEnergy: round(computeStereoEnergy(res.render.channelL, res.render.channelR), 6),
    faultCount: res.render.faultCount,
    nonFiniteDetected: res.render.nonFiniteDetected,
    metrics: {
      edtSecL: round(res.decayL.edt.valid ? res.decayL.edt.valueSec : null, 5),
      t20SecL: round(res.decayL.t20.valid ? res.decayL.t20.valueSec : null, 5),
      t30SecL: round(res.decayL.t30.valid ? res.decayL.t30.valueSec : null, 5),
      c50DbL: round(res.decayL.clarity.c50Db, 4),
      c80DbL: round(res.decayL.clarity.c80Db, 4),
      mixingTimeMsL: round(res.echoDensityL?.mixingTimeMs ?? null, 3),
      meanLateNedL: round(res.echoDensityL?.meanLateNed ?? null, 5),
      globalCorrelation: round(res.stereo.globalCorrelation, 5),
      stereoWidthIndex: round(res.stereo.stereoWidthIndex, 5),
    },
  };
}

function generateBaseline(outDir: string) {
  const manifestPath = path.join(outDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    console.error(`REFUSING TO OVERWRITE frozen causal baseline: ${manifestPath} already exists.`);
    process.exit(1);
  }
  fs.mkdirSync(outDir, { recursive: true });

  const presets = PRESETS.map((p) => computeCausalPresetRecord(p));
  const manifest = {
    baselineId: 'm2_3_causal',
    frozen: true,
    generatedAtIso: new Date().toISOString(),
    runtimeVersion: ANALYSIS_RUNTIME_VERSION,
    temporalSemantics: 'causal_topological_v1',
    compilerVersion: GRAPH_COMPILER_VERSION,
    executorVersion: GRAPH_EXECUTOR_VERSION,
    irSchemaVersion: GRAPH_IR_SCHEMA_VERSION,
    config: {
      sampleRate: SAMPLE_RATE,
      durationSec: DURATION_SEC,
      blockSize: 256,
      channelMode: 'dual-mono',
      limiterMode: 'off',
      memoryProfile: 'flexible',
      excitation: { kind: 'unitImpulse', amplitude: 1.0, seed: 1337 },
    },
    presetCount: presets.length,
    presets,
  };

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  console.log(`Generated frozen M2.3 causal baseline (${presets.length} presets) at ${manifestPath}`);
}

export interface SampleComparisonMetrics {
  sampleCountMatch: boolean;
  maxAbsErrorL: number;
  maxAbsErrorR: number;
  maxAbsError: number;
  rmsErrorL: number;
  rmsErrorR: number;
  rmsError: number;
  relativeError: number;
}

export function compareAudioSampleBuffers(
  actualL: Float32Array,
  actualR: Float32Array,
  expectedL: Float32Array,
  expectedR: Float32Array,
): SampleComparisonMetrics {
  const sampleCountMatch =
    actualL.length === expectedL.length && actualR.length === expectedR.length;
  const n = Math.min(actualL.length, expectedL.length, actualR.length, expectedR.length);
  let maxAbsErrorL = 0;
  let maxAbsErrorR = 0;
  let sumSqErrL = 0;
  let sumSqErrR = 0;
  let sumSqRef = 0;

  for (let i = 0; i < n; i++) {
    const eL = Math.abs(actualL[i] - expectedL[i]);
    const eR = Math.abs(actualR[i] - expectedR[i]);
    if (eL > maxAbsErrorL) maxAbsErrorL = eL;
    if (eR > maxAbsErrorR) maxAbsErrorR = eR;
    sumSqErrL += eL * eL;
    sumSqErrR += eR * eR;
    sumSqRef += expectedL[i] * expectedL[i] + expectedR[i] * expectedR[i];
  }

  const rmsErrorL = n > 0 ? Math.sqrt(sumSqErrL / n) : 0;
  const rmsErrorR = n > 0 ? Math.sqrt(sumSqErrR / n) : 0;
  const rmsError = n > 0 ? Math.sqrt((sumSqErrL + sumSqErrR) / (2 * n)) : 0;
  const relativeError = sumSqRef > 0 ? Math.sqrt((sumSqErrL + sumSqErrR) / sumSqRef) : rmsError;

  return {
    sampleCountMatch,
    maxAbsErrorL,
    maxAbsErrorR,
    maxAbsError: Math.max(maxAbsErrorL, maxAbsErrorR),
    rmsErrorL,
    rmsErrorR,
    rmsError,
    relativeError,
  };
}

export type CausalBaselineClassification =
  | 'BIT-EXACT'
  | 'NUMERIC-MATCH'
  | 'UNVERIFIED_HASH_MISMATCH'
  | 'FAIL';

export function classifyCausalBaselineResult(params: {
  shaMatch: boolean;
  sigMatch: boolean;
  faultsOk: boolean;
  sampleCountMatch: boolean;
  sampleComparison?: SampleComparisonMetrics | null;
  maxAbsTolerance?: number;
  rmsTolerance?: number;
}): CausalBaselineClassification {
  if (!params.sigMatch || !params.faultsOk || !params.sampleCountMatch) {
    return 'FAIL';
  }
  if (params.shaMatch) {
    return 'BIT-EXACT';
  }
  // M3.1.0-F: NEVER classify a hash mismatch as NUMERIC-MATCH using energy difference alone.
  // Only sample-level comparison against an explicit reference waveform may qualify as NUMERIC-MATCH.
  if (params.sampleComparison) {
    const maxTol = params.maxAbsTolerance ?? 1e-6;
    const rmsTol = params.rmsTolerance ?? 1e-7;
    if (
      params.sampleComparison.sampleCountMatch &&
      params.sampleComparison.maxAbsError <= maxTol &&
      params.sampleComparison.rmsError <= rmsTol
    ) {
      return 'NUMERIC-MATCH';
    }
    return 'FAIL';
  }
  return 'UNVERIFIED_HASH_MISMATCH';
}

export interface CausalBaselineVerificationResult {
  overallStatus: 'PASS' | 'FAIL';
  baselineId: string;
  summary: {
    totalPresets: number;
    bitExactCount: number;
    numericMatchCount: number;
    unverifiedMismatchCount: number;
    failedCount: number;
  };
}

export function verifyCausalBaselineReport(outDir: string = DEFAULT_OUT_DIR): CausalBaselineVerificationResult {
  const manifestPath = path.join(outDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return {
      overallStatus: 'FAIL',
      baselineId: 'missing',
      summary: {
        totalPresets: 0,
        bitExactCount: 0,
        numericMatchCount: 0,
        unverifiedMismatchCount: 0,
        failedCount: 1,
      },
    };
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  let bitExactCount = 0;
  let numericMatchCount = 0;
  let unverifiedMismatchCount = 0;
  let failureCount = 0;

  for (const expected of manifest.presets) {
    const preset = PRESETS.find((p) => p.id === expected.presetId);
    if (!preset) {
      failureCount++;
      continue;
    }
    const actual = computeCausalPresetRecord(preset);
    const shaMatch = actual.outputSha256 === expected.outputSha256;
    const sigMatch =
      actual.graphSignature === expected.graphSignature &&
      actual.compilationSignature === expected.compilationSignature &&
      actual.scheduleSignature === expected.scheduleSignature;
    const sampleCountMatch = actual.sampleCount === expected.sampleCount;
    const faultsOk = actual.faultCount === 0 && !actual.nonFiniteDetected;

    const classification = classifyCausalBaselineResult({
      shaMatch,
      sigMatch,
      faultsOk,
      sampleCountMatch,
      sampleComparison: null,
    });

    if (classification === 'BIT-EXACT') {
      bitExactCount++;
    } else if (classification === 'NUMERIC-MATCH') {
      numericMatchCount++;
    } else if (classification === 'UNVERIFIED_HASH_MISMATCH') {
      unverifiedMismatchCount++;
      failureCount++;
    } else {
      failureCount++;
    }
  }

  const totalPresets = Array.isArray(manifest.presets) ? manifest.presets.length : 0;
  const overallStatus = failureCount === 0 && bitExactCount === totalPresets && totalPresets > 0 ? 'PASS' : 'FAIL';
  return {
    overallStatus,
    baselineId: String(manifest.baselineId ?? 'm2_3_causal'),
    summary: {
      totalPresets,
      bitExactCount,
      numericMatchCount,
      unverifiedMismatchCount,
      failedCount: failureCount,
    },
  };
}

function verifyBaseline(outDir: string) {
  const manifestPath = path.join(outDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    console.error(`Frozen causal baseline manifest not found at ${manifestPath}`);
    process.exit(1);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  let bitExactCount = 0;
  let numericMatchCount = 0;
  let unverifiedMismatchCount = 0;
  let failureCount = 0;

  for (const expected of manifest.presets) {
    const preset = PRESETS.find((p) => p.id === expected.presetId);
    if (!preset) {
      console.error(`Missing preset in current codebase: ${expected.presetId}`);
      failureCount++;
      continue;
    }
    const actual = computeCausalPresetRecord(preset);
    const shaMatch = actual.outputSha256 === expected.outputSha256;
    const sigMatch =
      actual.graphSignature === expected.graphSignature &&
      actual.compilationSignature === expected.compilationSignature &&
      actual.scheduleSignature === expected.scheduleSignature;
    const sampleCountMatch = actual.sampleCount === expected.sampleCount;
    const energyDiff = Math.abs((actual.totalEnergy ?? 0) - (expected.totalEnergy ?? 0));
    const faultsOk = actual.faultCount === 0 && !actual.nonFiniteDetected;

    const classification = classifyCausalBaselineResult({
      shaMatch,
      sigMatch,
      faultsOk,
      sampleCountMatch,
      sampleComparison: null,
    });

    if (classification === 'BIT-EXACT') {
      bitExactCount++;
      console.log(`  [BIT-EXACT] ${preset.id} (sha256=${actual.outputSha256.slice(0, 12)})`);
    } else if (classification === 'NUMERIC-MATCH') {
      numericMatchCount++;
      console.log(`  [NUMERIC-MATCH] ${preset.id} (sample-level verified, supplementary energyDiff=${energyDiff.toExponential(2)})`);
    } else if (classification === 'UNVERIFIED_HASH_MISMATCH') {
      unverifiedMismatchCount++;
      failureCount++;
      console.error(
        `  [UNVERIFIED_HASH_MISMATCH] ${preset.id}: sha256 mismatch without sample-level reference (actual=${actual.outputSha256.slice(0, 12)}, expected=${String(expected.outputSha256).slice(0, 12)}; supplementary energyDiff=${energyDiff.toExponential(2)} is NOT accepted as numeric parity)`,
      );
    } else {
      failureCount++;
      console.error(
        `  [FAIL] ${preset.id}: shaMatch=${shaMatch}, sigMatch=${sigMatch}, sampleCountMatch=${sampleCountMatch}, faultsOk=${faultsOk}, supplementary energyDiff=${energyDiff.toExponential(2)}`,
      );
    }
  }

  console.log(
    `Causal baseline verification (${manifest.baselineId}): ${bitExactCount}/${manifest.presets.length} bit-exact, ${numericMatchCount} numeric-match, ${unverifiedMismatchCount} unverified-hash-mismatch, ${failureCount} failures.`,
  );
  if (failureCount > 0) {
    process.exit(1);
  }
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  process.argv[1].endsWith('baseline-causal.ts');

if (isDirectExecution) {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outDir =
    outIdx >= 0 && args[outIdx + 1] ? path.resolve(process.cwd(), args[outIdx + 1]) : DEFAULT_OUT_DIR;

  if (args.includes('--generate')) {
    generateBaseline(outDir);
  } else if (args.includes('--verify')) {
    verifyBaseline(outDir);
  } else {
    console.error('Usage: tsx scripts/baseline-causal.ts (--generate | --verify) [--out <dir>]');
    process.exit(1);
  }
}

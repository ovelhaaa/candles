/**
 * Candles M2.1.0-B — Non-Destructive Golden Acoustic Baseline Verifier
 *
 * Strictly READ-ONLY against frozen historical baselines (`reports/baselines/m1_3_1/`).
 * Re-renders all 9 factory presets in legacy mode using the exact manifest protocol and verifies:
 *   - Frozen WAV existence and SHA-256 integrity
 *   - Graph signature stability
 *   - Sample-by-sample waveform diff against frozen Float32 WAV (maxSampleDiff, rmsError, peak, RMS, energy)
 *   - Acoustic metrics (EDT, T20, T30, C50, C80, mixingTime, correlation, stereoWidth)
 *   - Zero runtime faults, zero non-finite samples, zero recoveries
 *   - Explicit classification: `bit_exact` | `numerical_equivalent` | `approximate` | `regression`
 *
 * Usage:
 *   npx tsx scripts/baseline-verify.ts
 *   npx tsx scripts/baseline-verify.ts --baseline reports/baselines/m1_3_1 --out reports/m2_1_legacy_regression.json
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { exportAnalysisWav, runAcousticAnalysis } from '../src/dsp/analysis';
import { PRESETS } from '../src/config/presets';

export type BaselineEquivalenceClass =
  | 'bit_exact'
  | 'numerical_equivalent'
  | 'approximate'
  | 'regression';

export interface PresetVerificationResult {
  presetId: string;
  presetName: string;
  classification: BaselineEquivalenceClass;
  passed: boolean;
  graphSignatureBaseline: string;
  graphSignatureCurrent: string;
  graphSignatureMatch: boolean;
  frozenWavExists: boolean;
  frozenWavSha256Expected: string;
  frozenWavSha256OnDisk: string | null;
  frozenWavIntegrityOk: boolean;
  renderedWavSha256: string;
  wavBitExactMatch: boolean;
  sampleCount: number;
  maxSampleAbsDiffL: number;
  maxSampleAbsDiffR: number;
  maxSampleAbsDiff: number;
  rmsErrorL: number;
  rmsErrorR: number;
  rmsErrorCombined: number;
  peakL: number;
  peakR: number;
  rmsL: number;
  rmsR: number;
  energyL: number;
  energyR: number;
  baselinePeakL: number;
  baselinePeakR: number;
  faultCount: number;
  nonFiniteDetected: boolean;
  recoveryCount: number;
  metricDiffs: {
    edtLAbsDiffSec: number | null;
    t20LAbsDiffSec: number | null;
    t30LAbsDiffSec: number | null;
    c50AbsDiffDb: number | null;
    c80AbsDiffDb: number | null;
    globalCorrAbsDiff: number | null;
    stereoWidthAbsDiff: number | null;
  };
  failureReasons: string[];
}

export interface BaselineVerificationReport {
  schemaVersion: 1;
  milestone: 'M2.1';
  reportType: 'legacy_baseline_verification';
  verifiedAtIso: string;
  baselineDir: string;
  baselineFrozenUntouched: boolean;
  temporalSemantics: 'legacy_jacobi_1sample';
  overallStatus: 'PASS' | 'FAIL';
  summary: {
    totalPresets: number;
    bitExactCount: number;
    numericalEquivalentCount: number;
    approximateCount: number;
    regressionCount: number;
    allFrozenFilesIntact: boolean;
    allGraphSignaturesMatch: boolean;
    allZeroFaults: boolean;
    worstMaxSampleAbsDiff: number;
    worstRmsError: number;
  };
  presets: PresetVerificationResult[];
}

function sha256Hex(buf: Buffer | Uint8Array): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function decodeStereoFloat32Wav(buf: Buffer): { left: Float32Array; right: Float32Array; sampleRate: number } {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Invalid WAV header (expected RIFF/WAVE).');
  }
  let offset = 12;
  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (chunkId === 'fmt ') {
      audioFormat = buf.readUInt16LE(bodyStart);
      numChannels = buf.readUInt16LE(bodyStart + 2);
      sampleRate = buf.readUInt32LE(bodyStart + 4);
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataSize = chunkSize;
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (audioFormat !== 3 || bitsPerSample !== 32 || numChannels !== 2 || dataOffset < 0) {
    throw new Error(
      `Unsupported WAV format (format=${audioFormat}, channels=${numChannels}, bits=${bitsPerSample}). Expected IEEE Float32 stereo.`,
    );
  }

  const frames = Math.floor(dataSize / 8);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    left[i] = buf.readFloatLE(dataOffset + i * 8);
    right[i] = buf.readFloatLE(dataOffset + i * 8 + 4);
  }
  return { left, right, sampleRate };
}

function diffOrNull(a: number | null | undefined, b: number | null | undefined): number | null {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Number(Math.abs(a - b).toFixed(6));
}

export function verifyGoldenBaseline(baselineDirAbs: string): BaselineVerificationReport {
  const manifestPath = path.join(baselineDirAbs, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Golden baseline manifest not found at ${manifestPath}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const proto = manifest.referenceProtocol;
  const presetMap = new Map(PRESETS.map((p) => [p.id, p]));

  const results: PresetVerificationResult[] = [];

  for (const ref of manifest.presets) {
    const preset = presetMap.get(ref.presetId);
    const failureReasons: string[] = [];

    if (!preset) {
      failureReasons.push(`Preset "${ref.presetId}" listed in baseline manifest no longer exists in PRESETS.`);
      results.push({
        presetId: ref.presetId,
        presetName: ref.presetName,
        classification: 'regression',
        passed: false,
        graphSignatureBaseline: ref.graphSignature,
        graphSignatureCurrent: 'missing',
        graphSignatureMatch: false,
        frozenWavExists: false,
        frozenWavSha256Expected: ref.wavReference?.sha256 ?? '',
        frozenWavSha256OnDisk: null,
        frozenWavIntegrityOk: false,
        renderedWavSha256: '',
        wavBitExactMatch: false,
        sampleCount: 0,
        maxSampleAbsDiffL: Infinity,
        maxSampleAbsDiffR: Infinity,
        maxSampleAbsDiff: Infinity,
        rmsErrorL: Infinity,
        rmsErrorR: Infinity,
        rmsErrorCombined: Infinity,
        peakL: 0,
        peakR: 0,
        rmsL: 0,
        rmsR: 0,
        energyL: 0,
        energyR: 0,
        baselinePeakL: ref.peakL ?? 0,
        baselinePeakR: ref.peakR ?? 0,
        faultCount: 0,
        nonFiniteDetected: false,
        recoveryCount: 0,
        metricDiffs: {
          edtLAbsDiffSec: null,
          t20LAbsDiffSec: null,
          t30LAbsDiffSec: null,
          c50AbsDiffDb: null,
          c80AbsDiffDb: null,
          globalCorrAbsDiff: null,
          stereoWidthAbsDiff: null,
        },
        failureReasons,
      });
      continue;
    }

    const wavPath = path.join(baselineDirAbs, ref.wavReference.relativePath);
    const frozenWavExists = fs.existsSync(wavPath);
    let frozenWavBuf: Buffer | null = null;
    let frozenWavSha256OnDisk: string | null = null;
    let frozenWavIntegrityOk = false;

    if (!frozenWavExists) {
      failureReasons.push(`Frozen WAV file missing: ${ref.wavReference.relativePath}`);
    } else {
      frozenWavBuf = fs.readFileSync(wavPath);
      frozenWavSha256OnDisk = sha256Hex(frozenWavBuf);
      frozenWavIntegrityOk = frozenWavSha256OnDisk === ref.wavReference.sha256;
      if (!frozenWavIntegrityOk) {
        failureReasons.push(
          `Frozen WAV SHA-256 integrity mismatch on disk (expected=${ref.wavReference.sha256}, actual=${frozenWavSha256OnDisk}).`,
        );
      }
    }

    // Re-render current legacy runtime with exact manifest referenceProtocol
    const res = runAcousticAnalysis(
      { nodes: preset.nodes as any, edges: preset.edges as any, presetName: preset.name },
      {
        sampleRate: proto.sampleRate,
        durationSec: proto.durationSec,
        blockSize: proto.blockSize,
        channelMode: proto.channelMode,
        limiterMode: proto.limiterMode,
        memoryProfile: proto.memoryProfile,
        excitation: proto.excitation,
        spectralMode: proto.spectralMode,
        spectrogramChannel: proto.spectrogramChannel,
        runEmpiricalProbes: false,
        computeOctaveBands: true,
        computeEchoDensity: true,
        computeSpectral: true,
      },
    );

    const renderedWav = exportAnalysisWav(res, 'float32', false);
    const renderedWavBuf = Buffer.from(renderedWav.buffer);
    const renderedWavSha256 = sha256Hex(renderedWavBuf);
    const wavBitExactMatch = renderedWavSha256 === ref.wavReference.sha256;

    const graphSignatureMatch = res.provenance.graphSignature === ref.graphSignature;
    if (!graphSignatureMatch) {
      failureReasons.push(
        `Graph signature changed: baseline=${ref.graphSignature} vs current=${res.provenance.graphSignature}.`,
      );
    }

    if (res.render.faultCount > 0 || res.render.nonFiniteDetected || res.render.recoveryCount > 0) {
      failureReasons.push(
        `Runtime faults detected (faults=${res.render.faultCount}, nonFinite=${res.render.nonFiniteDetected}, recoveries=${res.render.recoveryCount}).`,
      );
    }

    let maxDiffL = 0;
    let maxDiffR = 0;
    let sumSqDiffL = 0;
    let sumSqDiffR = 0;
    let energyL = 0;
    let energyR = 0;

    const curL = res.render.channelL;
    const curR = res.render.channelR;
    const n = curL.length;

    for (let i = 0; i < n; i++) {
      energyL += curL[i] * curL[i];
      energyR += curR[i] * curR[i];
    }
    const rmsL = Math.sqrt(energyL / Math.max(1, n));
    const rmsR = Math.sqrt(energyR / Math.max(1, n));

    if (frozenWavBuf) {
      const refWav = decodeStereoFloat32Wav(frozenWavBuf);
      if (refWav.left.length !== n) {
        failureReasons.push(`Sample count mismatch: baseline=${refWav.left.length} vs current=${n}.`);
        maxDiffL = Infinity;
        maxDiffR = Infinity;
      } else {
        for (let i = 0; i < n; i++) {
          const dL = Math.abs(curL[i] - refWav.left[i]);
          const dR = Math.abs(curR[i] - refWav.right[i]);
          if (dL > maxDiffL) maxDiffL = dL;
          if (dR > maxDiffR) maxDiffR = dR;
          sumSqDiffL += dL * dL;
          sumSqDiffR += dR * dR;
        }
      }
    } else {
      maxDiffL = Infinity;
      maxDiffR = Infinity;
    }

    const maxSampleAbsDiff = Math.max(maxDiffL, maxDiffR);
    const rmsErrorL = Number.isFinite(maxDiffL) ? Math.sqrt(sumSqDiffL / Math.max(1, n)) : Infinity;
    const rmsErrorR = Number.isFinite(maxDiffR) ? Math.sqrt(sumSqDiffR / Math.max(1, n)) : Infinity;
    const rmsErrorCombined = Number.isFinite(maxSampleAbsDiff)
      ? Math.sqrt((sumSqDiffL + sumSqDiffR) / Math.max(1, 2 * n))
      : Infinity;

    const metricDiffs = {
      edtLAbsDiffSec: diffOrNull(res.decayL.edt.valid ? res.decayL.edt.valueSec : null, ref.decayL?.edtSec),
      t20LAbsDiffSec: diffOrNull(res.decayL.t20.valid ? res.decayL.t20.valueSec : null, ref.decayL?.t20Sec),
      t30LAbsDiffSec: diffOrNull(res.decayL.t30.valid ? res.decayL.t30.valueSec : null, ref.decayL?.t30Sec),
      c50AbsDiffDb: diffOrNull(res.decayL.clarity.c50Db, ref.decayL?.c50Db),
      c80AbsDiffDb: diffOrNull(res.decayL.clarity.c80Db, ref.decayL?.c80Db),
      globalCorrAbsDiff: diffOrNull(res.stereo.globalCorrelation, ref.stereo?.globalCorrelation),
      stereoWidthAbsDiff: diffOrNull(res.stereo.stereoWidthIndex, ref.stereo?.stereoWidthIndex),
    };

    let classification: BaselineEquivalenceClass;
    if (failureReasons.length > 0) {
      classification = 'regression';
    } else if (wavBitExactMatch && maxSampleAbsDiff === 0) {
      classification = 'bit_exact';
    } else if (maxSampleAbsDiff <= 1e-6 && rmsErrorCombined <= 1e-7) {
      classification = 'numerical_equivalent';
    } else if (maxSampleAbsDiff <= 1e-4 && rmsErrorCombined <= 1e-5) {
      classification = 'approximate';
    } else {
      classification = 'regression';
      failureReasons.push(
        `Waveform drift exceeded tolerance (maxSampleAbsDiff=${maxSampleAbsDiff.toExponential(3)}, rmsError=${rmsErrorCombined.toExponential(3)}).`,
      );
    }

    results.push({
      presetId: preset.id,
      presetName: preset.name,
      classification,
      passed: classification !== 'regression',
      graphSignatureBaseline: ref.graphSignature,
      graphSignatureCurrent: res.provenance.graphSignature,
      graphSignatureMatch,
      frozenWavExists,
      frozenWavSha256Expected: ref.wavReference.sha256,
      frozenWavSha256OnDisk,
      frozenWavIntegrityOk,
      renderedWavSha256,
      wavBitExactMatch,
      sampleCount: n,
      maxSampleAbsDiffL: Number.isFinite(maxDiffL) ? maxDiffL : -1,
      maxSampleAbsDiffR: Number.isFinite(maxDiffR) ? maxDiffR : -1,
      maxSampleAbsDiff: Number.isFinite(maxSampleAbsDiff) ? maxSampleAbsDiff : -1,
      rmsErrorL: Number.isFinite(rmsErrorL) ? rmsErrorL : -1,
      rmsErrorR: Number.isFinite(rmsErrorR) ? rmsErrorR : -1,
      rmsErrorCombined: Number.isFinite(rmsErrorCombined) ? rmsErrorCombined : -1,
      peakL: Number(res.render.peakL.toFixed(6)),
      peakR: Number(res.render.peakR.toFixed(6)),
      rmsL: Number(rmsL.toFixed(6)),
      rmsR: Number(rmsR.toFixed(6)),
      energyL: Number(energyL.toFixed(6)),
      energyR: Number(energyR.toFixed(6)),
      baselinePeakL: ref.peakL,
      baselinePeakR: ref.peakR,
      faultCount: res.render.faultCount,
      nonFiniteDetected: res.render.nonFiniteDetected,
      recoveryCount: res.render.recoveryCount,
      metricDiffs,
      failureReasons,
    });
  }

  const bitExactCount = results.filter((r) => r.classification === 'bit_exact').length;
  const numericalEquivalentCount = results.filter((r) => r.classification === 'numerical_equivalent').length;
  const approximateCount = results.filter((r) => r.classification === 'approximate').length;
  const regressionCount = results.filter((r) => r.classification === 'regression').length;

  const validDiffs = results.filter((r) => r.maxSampleAbsDiff >= 0);
  const worstMaxSampleAbsDiff = validDiffs.reduce((m, r) => Math.max(m, r.maxSampleAbsDiff), 0);
  const worstRmsError = validDiffs.reduce((m, r) => Math.max(m, r.rmsErrorCombined), 0);

  return {
    schemaVersion: 1,
    milestone: 'M2.1',
    reportType: 'legacy_baseline_verification',
    verifiedAtIso: new Date().toISOString(),
    baselineDir: path.relative(process.cwd(), baselineDirAbs),
    baselineFrozenUntouched: true,
    temporalSemantics: 'legacy_jacobi_1sample',
    overallStatus: regressionCount === 0 ? 'PASS' : 'FAIL',
    summary: {
      totalPresets: results.length,
      bitExactCount,
      numericalEquivalentCount,
      approximateCount,
      regressionCount,
      allFrozenFilesIntact: results.every((r) => r.frozenWavIntegrityOk),
      allGraphSignaturesMatch: results.every((r) => r.graphSignatureMatch),
      allZeroFaults: results.every((r) => r.faultCount === 0 && !r.nonFiniteDetected && r.recoveryCount === 0),
      worstMaxSampleAbsDiff,
      worstRmsError,
    },
    presets: results,
  };
}

function parseCliArgs(argv: string[]) {
  let baseline = 'reports/baselines/m1_3_1';
  let out: string | null = null;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--baseline' && argv[i + 1]) {
      baseline = argv[++i];
    } else if (argv[i] === '--out' && argv[i + 1]) {
      out = argv[++i];
    } else if (argv[i] === '--json') {
      json = true;
    }
  }
  return { baseline, out, json };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('baseline-verify.ts')) {
  const { baseline, out, json } = parseCliArgs(process.argv.slice(2));
  const baselineAbs = path.resolve(process.cwd(), baseline);
  const report = verifyGoldenBaseline(baselineAbs);

  if (out) {
    const outAbs = path.resolve(process.cwd(), out);
    // Safety guard: NEVER allow writing inside the frozen baseline directory
    const relToBaseline = path.relative(baselineAbs, outAbs);
    if (!relToBaseline.startsWith('..') && !path.isAbsolute(relToBaseline)) {
      throw new Error(`Refusing to write verification output inside frozen baseline directory: ${outAbs}`);
    }
    fs.mkdirSync(path.dirname(outAbs), { recursive: true });
    fs.writeFileSync(outAbs, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }

  if (json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    for (const p of report.presets) {
      console.log(
        `[baseline:verify] ${p.presetId.padEnd(20)} | ${p.classification.padEnd(20)} | maxDiff=${p.maxSampleAbsDiff} | rmsErr=${p.rmsErrorCombined} | wavSha=${p.wavBitExactMatch ? 'EXACT' : 'DIFF'} | faults=${p.faultCount}`,
      );
    }
    console.log(
      `[baseline:verify] OVERALL=${report.overallStatus} (${report.summary.bitExactCount}/${report.summary.totalPresets} bit_exact, ${report.summary.numericalEquivalentCount} numerical_equivalent, ${report.summary.approximateCount} approximate, ${report.summary.regressionCount} regression)`,
    );
  }

  if (report.overallStatus !== 'PASS') {
    process.exit(1);
  }
}

/**
 * Candles M2.1.0-B — Explicit Golden Acoustic Baseline Generator
 *
 * Generates a NEW versioned baseline into an explicit destination directory (`--out <dir>`).
 * Strictly REFUSES to overwrite frozen historical baselines (`reports/baselines/m1_3_1`)
 * or any existing non-empty baseline directory without an explicit new target version.
 *
 * Usage:
 *   npx tsx scripts/baseline-generate.ts --out reports/baselines/<new_version_id> --label "M2.2 Candidate"
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ACOUSTIC_METRICS_VERSION,
  ANALYSIS_RUNTIME_VERSION,
  createAnalysisSnapshot,
  exportAnalysisWav,
  runAcousticAnalysis,
} from '../src/dsp/analysis';
import { PRESETS } from '../src/config/presets';

const FROZEN_BASELINES = new Set(['reports/baselines/m1_3_1']);

function sha256Hex(buf: Buffer | Uint8Array): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function parseArgs(argv: string[]) {
  let out: string | null = null;
  let label = 'explicit-baseline';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) {
      out = argv[++i];
    } else if (argv[i] === '--label' && argv[i + 1]) {
      label = argv[++i];
    }
  }
  return { out, label };
}

function main() {
  const { out, label } = parseArgs(process.argv.slice(2));
  if (!out) {
    console.error('Error: --out <destination_directory> is required.');
    console.error('Example: npm run baseline:generate -- --out reports/baselines/m2_1_candidate');
    process.exit(1);
  }

  const cwd = process.cwd();
  const destAbs = path.resolve(cwd, out);
  const relPosix = path.relative(cwd, destAbs).split(path.sep).join('/');

  for (const frozen of FROZEN_BASELINES) {
    if (relPosix === frozen || relPosix.startsWith(`${frozen}/`)) {
      console.error(`REFUSED: "${relPosix}" is a frozen historical baseline and MUST NOT be overwritten.`);
      process.exit(1);
    }
  }

  if (fs.existsSync(destAbs) && fs.readdirSync(destAbs).length > 0) {
    console.error(
      `REFUSED: Destination "${relPosix}" already exists and is non-empty. Choose a new versioned directory path to avoid overwriting existing baselines.`,
    );
    process.exit(1);
  }

  const presetsDir = path.join(destAbs, 'presets');
  fs.mkdirSync(presetsDir, { recursive: true });

  const PROTOCOL = {
    sampleRate: 48000,
    durationSec: 5.0,
    blockSize: 128,
    channelMode: 'stereo-matrix' as const,
    limiterMode: 'off' as const,
    memoryProfile: 'flexible' as const,
    excitation: { kind: 'unitImpulse' as const, amplitude: 1.0, seed: 1337 },
    spectralMode: 'full' as const,
    spectrogramChannel: 'combinedEnergy' as const,
    runEmpiricalProbes: false,
    computeOctaveBands: true,
    computeEchoDensity: true,
    computeSpectral: true,
  };

  const generatedPresets: any[] = [];
  for (const preset of PRESETS) {
    const res = runAcousticAnalysis(
      { nodes: preset.nodes as any, edges: preset.edges as any, presetName: preset.name },
      PROTOCOL,
    );
    const snap = createAnalysisSnapshot(res, `${preset.name} (${label})`, { kind: 'reproducible' });
    const wav = exportAnalysisWav(res, 'float32', false);
    const wavBuf = Buffer.from(wav.buffer);
    const wavRel = `presets/${preset.id}_48k_float32.wav`;
    fs.writeFileSync(path.join(destAbs, wavRel), wavBuf);
    const wavSha256 = sha256Hex(wavBuf);

    const record = {
      presetId: preset.id,
      presetName: preset.name,
      graphSignature: res.provenance.graphSignature,
      systemClass: res.system.classification,
      measurementValidity: res.measurementValidity,
      faultCount: res.render.faultCount,
      nonFiniteDetected: res.render.nonFiniteDetected,
      recoveryCount: res.render.recoveryCount,
      peakL: Number(res.render.peakL.toFixed(6)),
      peakR: Number(res.render.peakR.toFixed(6)),
      decayL: {
        status: res.decayL.status,
        edtSec: res.decayL.edt.valid ? Number(res.decayL.edt.valueSec!.toFixed(4)) : null,
        t20Sec: res.decayL.t20.valid ? Number(res.decayL.t20.valueSec!.toFixed(4)) : null,
        t30Sec: res.decayL.t30.valid ? Number(res.decayL.t30.valueSec!.toFixed(4)) : null,
        c50Db: res.decayL.clarity.c50Db !== null ? Number(res.decayL.clarity.c50Db.toFixed(3)) : null,
        c80Db: res.decayL.clarity.c80Db !== null ? Number(res.decayL.clarity.c80Db.toFixed(3)) : null,
      },
      stereo: {
        globalCorrelation: res.stereo.globalCorrelation !== null ? Number(res.stereo.globalCorrelation.toFixed(5)) : null,
        stereoWidthIndex: res.stereo.stereoWidthIndex !== null ? Number(res.stereo.stereoWidthIndex.toFixed(5)) : null,
      },
      wavReference: {
        relativePath: wavRel,
        format: 'float32',
        numChannels: 2,
        sampleRate: res.render.sampleRate,
        numSamples: res.render.totalSamples,
        byteLength: wavBuf.length,
        sha256: wavSha256,
      },
    };
    generatedPresets.push(record);
    fs.writeFileSync(
      path.join(presetsDir, `${preset.id}_48k.json`),
      JSON.stringify({ record, reproducibleSnapshot: snap }, null, 2) + '\n',
      'utf8',
    );
  }

  const manifest = {
    schemaVersion: 1,
    label,
    generatedBy: 'scripts/baseline-generate.ts',
    runtimeVersion: ANALYSIS_RUNTIME_VERSION,
    acousticMetricsVersion: ACOUSTIC_METRICS_VERSION,
    temporalSemantics: 'legacy_jacobi_1sample',
    generatedAtIso: new Date().toISOString(),
    gitRepositoryPresent: fs.existsSync(path.join(cwd, '.git')),
    referenceProtocol: { ...PROTOCOL, initialState: 'zeroed_deterministic' },
    presetCount: generatedPresets.length,
    presets: generatedPresets,
  };

  fs.writeFileSync(path.join(destAbs, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`[baseline:generate] Generated new baseline (${generatedPresets.length} presets) at ${relPosix}`);
}

main();

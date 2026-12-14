/**
 * Reference DSP Package v1.1 Generator CLI (Process 1) — Candles M3.5.2
 *
 * Exports `reference/signature/v1.1/` WITHOUT modifying `reference/signature/v1/`:
 *  - Integral binary IEEE-754 Float32 LE planar PCM for all 14 fixtures (`F01..F14`)
 *  - Full SHA-256 manifest covering every JSON, binary PCM, and trace file
 *  - Real `CausalExecutor` Reference Trace snapshots on F04, F10, F11, F12, F13
 *  - Explicit `precision-contract.json`, `fixture-index.json`, `qualification/stability-evidence.json`
 *  - Auto-synced `docs/COMPACT_SIGNATURE_DSP_SPEC.md`
 *
 * Supports `--extended` to export 10-second `F14_long_stress` (default 2-second repo compact mode).
 * Supports `--emit-wav` to additionally emit optional Float32 stereo WAV audition files.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { getSignatureSeriesCandidateById } from '../src/config/signatureSeriesPresets';
import { GRAPH_EXECUTOR_VERSION } from '../src/dsp/compiler';
import { decodePlanarFloat32LE, encodeStereoFloat32Wav } from '../src/dsp/reference/pcmComparator';
import { buildReferencePackageV1_1 } from '../src/dsp/reference/referencePackageV1_1';
import {
  renderCompactSignatureDspSpecMarkdown,
  StabilityQualificationEvidence,
} from '../src/dsp/reference/signatureReference';

function getProvenance() {
  try {
    const sha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const branch = execSync('git rev-parse --abbrev-ref HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return { gitMetadataAvailable: true, commitSha: sha, branch };
  } catch {
    return { gitMetadataAvailable: false, commitSha: 'unavailable_no_git_in_sandbox', branch: null };
  }
}

function loadVerifiedStressEvidence(sampleRate: number): StabilityQualificationEvidence | null {
  const reportRel = 'reports/m3_5_2_internal_energy_stability.json';
  const reportAbs = path.resolve(process.cwd(), reportRel);
  if (!fs.existsSync(reportAbs)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(reportAbs, 'utf8'));
    if (
      parsed?.status === 'PASS' &&
      parsed?.effectiveConfigDigest &&
      parsed?.executorVersion === GRAPH_EXECUTOR_VERSION &&
      parsed?.sampleRate === sampleRate
    ) {
      return {
        effectiveConfigDigest: String(parsed.effectiveConfigDigest),
        executorVersion: String(parsed.executorVersion),
        sampleRate: Number(parsed.sampleRate),
        passed: true,
        reportPath: reportRel,
      };
    }
  } catch {
    return null;
  }
  return null;
}

const args = new Set(process.argv.slice(2));
const includeExtendedLongStress = args.has('--extended');
const emitWav = args.has('--emit-wav');

const candidate = getSignatureSeriesCandidateById('sig-v1-selective');
if (!candidate) {
  throw new Error('Primary reference candidate "sig-v1-selective" not found.');
}

const sampleRate = 48000;
const blockSize = 128;
const provenance = getProvenance();
const stressEvidence = loadVerifiedStressEvidence(sampleRate);

const bundle = buildReferencePackageV1_1(candidate, provenance, {
  sampleRate,
  blockSize,
  includeExtendedLongStress,
  stressEvidence,
});

const OUT_DIR = path.resolve(process.cwd(), 'reference/signature/v1.1');
fs.mkdirSync(OUT_DIR, { recursive: true });

for (const [relPath, bytes] of bundle.fileMap.entries()) {
  const fullPath = path.join(OUT_DIR, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, bytes);
}

if (emitWav) {
  const wavDir = path.join(OUT_DIR, 'audition_wav');
  fs.mkdirSync(wavDir, { recursive: true });
  for (const fx of bundle.fixturesMeta) {
    const outBytes = bundle.fileMap.get(fx.outputPcmFile);
    if (!outBytes) continue;
    const dec = decodePlanarFloat32LE(outBytes, fx.totalSamples);
    const wav = encodeStereoFloat32Wav(dec.L, dec.R, fx.sampleRate);
    fs.writeFileSync(path.join(wavDir, `${fx.id}.out.f32.wav`), wav);
  }
}

const readmeMd = `# Candles Signature Reference DSP Package (\`v1.1\`)

- **Package ID:** \`${bundle.manifest.packageId}\`
- **Algorithm:** \`${bundle.manifest.algorithmId}\` (algorithmVersion \`${bundle.manifest.algorithmVersion}\`, packageFormatVersion \`${bundle.manifest.packageFormatVersion}\`)
- **Effective Config Digest:** \`${bundle.manifest.effectiveConfigDigest}\`
- **Extraction Tap:** \`${bundle.baseV1Package.effectiveConfig.fdn.extractionTapPosition}\`
- **Total Delay RAM:** \`${bundle.baseV1Package.resourceInventory.delayRamBytes} B\` (\`${bundle.baseV1Package.resourceInventory.delayRamKiB} KiB\`)
- **Total Tracked Files (SHA-256 Verified):** \`${Object.keys(bundle.manifest.files).length}\`
- **Listening Status:** \`${bundle.manifest.listeningStatus}\`
- **C++ Prototype Status:** \`${bundle.manifest.cppPrototypeStatus}\`

## Layout
- \`manifest.json\` — Schema v1.1.0, provenance, versions, and full SHA-256 + byteLength table for EVERY JSON, binary PCM, and trace file.
- \`graph.json\` & \`graph-ir.json\` — Self-contained visual graph and compiled Graph IR v2 (independent of TypeScript presets).
- \`effective-config.json\` — Exact compiled delays, capacities, gains, SOS coefficients, Catmull-Rom & LUT oscillator specs, smoothing policy (12 ms / stride 32 absorption, 10 ms mod depth), and execution order.
- \`matrices.json\` — Exact row-major \`A\`, \`B\`, \`C\`, \`D\`, provable \`sigma_max(A)\` upper bound, and Hadamard fast-path spec.
- \`delay-layout.json\`, \`absorption.json\`, \`modulation.json\`, \`parameter-contract.json\`, \`precision-contract.json\`, \`resource-inventory.json\`.
- \`fixture-index.json\` & \`fixtures/F01..F14.{meta.json,in.f32le.bin,out.f32le.bin}\` — All 14 fixtures stored as integral planar IEEE-754 Float32 LE binary PCM (\`[L_0..L_{N-1}, R_0..R_{N-1}]\`) with full SHA-256 hashes and explicit Event Timelines.
- \`traces/F04,F10,F11,F12,F13.trace.json\` — Real \`CausalExecutor\` Reference Trace snapshots (BEFORE and AFTER per-sample states of \`in_diff\`, \`stereoFdn\`, modulation, DF2T shelves, and \`out_diff\`).
- \`qualification/stability-evidence.json\` — Evidence-bound LTV stability classification and Float32 core parity summary.

Legacy \`reference/signature/v1/\` is preserved untouched. Validate independently via \`npm run reference:verify\`.
`;
fs.writeFileSync(path.join(OUT_DIR, 'README.md'), readmeMd, 'utf8');

// Sync authoritative spec doc directly from compiled v1.1 package
const DOCS_DIR = path.resolve(process.cwd(), 'docs');
fs.mkdirSync(DOCS_DIR, { recursive: true });
const specMd = renderCompactSignatureDspSpecMarkdown(bundle.baseV1Package);
fs.writeFileSync(path.join(DOCS_DIR, 'COMPACT_SIGNATURE_DSP_SPEC.md'), specMd, 'utf8');

console.log(
  `[M3.5.2] Exported reference/signature/v1.1/ (${Object.keys(bundle.manifest.files).length} SHA-256 tracked files, ${bundle.fixturesMeta.length} binary PCM fixtures, ${Object.keys(bundle.traces).length} real executor traces, digest=${bundle.manifest.effectiveConfigDigest})`,
);

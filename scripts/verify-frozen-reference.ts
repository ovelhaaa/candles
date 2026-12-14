/**
 * CPP.1.0 — Read-Only Frozen Reference Verification & Fresh Temp Export Comparison
 *
 * Guarantees that `reference/signature/v1.1/` is NEVER silently overwritten before verification:
 *   A. Frozen Reference Verification (Read-Only):
 *      - Reads published files from `reference/signature/v1.1/` on disk without modifying them.
 *      - Verifies all 59 SHA-256 digests, config identity, 14 PCM fixtures, 5 real traces,
 *        and 12 corruption detection cases.
 *   B. Fresh Export Verification (Temporary Directory):
 *      - Exports a fresh v1.1 package in an OS temp directory (`os.tmpdir()`).
 *      - Compares EVERY deterministic DSP file (all 28 binary PCM files, 5 traces,
 *        effective-config, matrices, delay-layout, absorption, modulation, graph,
 *        graph-ir, precision-contract, parameter-contract, fixture-index, resource-inventory)
 *        byte-for-byte / SHA-256 against the frozen package.
 *   C. DSP Code Fingerprint & Workflow Provenance:
 *      - Computes a SHA-256 fingerprint across all authoritative DSP source files so
 *        stability and qualification evidence is bound to the exact DSP code tested.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { sha256Bytes } from '../src/dsp/reference/sha256';
import {
  loadAndValidateReferencePackageV1_1,
  runPackageCorruptionSuite,
} from '../src/dsp/reference/packageLoader';
import { buildReferencePackageV1_1 } from '../src/dsp/reference/referencePackageV1_1';
import { getSignatureSeriesCandidateById } from '../src/config/signatureSeriesPresets';
import { GRAPH_EXECUTOR_VERSION } from '../src/dsp/compiler';
import type { StabilityQualificationEvidence } from '../src/dsp/reference/signatureReference';

const DSP_FINGERPRINT_FILES = [
  'src/dsp/executor/runtime/causalExecutor.ts',
  'src/dsp/executor/preparation/preparePlan.ts',
  'src/dsp/primitives/fractionalDelay.ts',
  'src/dsp/primitives/numericalPolicy.ts',
  'src/dsp/modulation/oscillators.ts',
  'src/dsp/absorption/broadband.ts',
  'src/dsp/absorption/shelving.ts',
  'src/dsp/absorption/threeBand.ts',
  'src/dsp/fdn/matrix/feedbackMatrices.ts',
  'src/dsp/fdn/topology/stereoFdnLayout.ts',
  'src/dsp/diffusion/nodeLayout.ts',
  'src/dsp/reference/signatureReference.ts',
  'src/dsp/reference/referencePackageV1_1.ts',
] as const;

function getProvenance() {
  let gitMetadataAvailable = false;
  let commitSha = 'unavailable_no_git_in_sandbox';
  let branch: string | null = null;
  try {
    commitSha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    branch = execSync('git rev-parse --abbrev-ref HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    gitMetadataAvailable = true;
  } catch {
    // Sandbox without .git
  }
  return {
    gitMetadataAvailable,
    commitSha,
    branch,
    workflowRunId: process.env.GITHUB_RUN_ID ?? null,
    workflowName: process.env.GITHUB_WORKFLOW ?? null,
    ci: Boolean(process.env.CI),
  };
}

function readDirRecursive(rootDir: string): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        const rel = path.relative(rootDir, abs).split(path.sep).join('/');
        files.set(rel, new Uint8Array(fs.readFileSync(abs)));
      }
    }
  };
  walk(rootDir);
  return files;
}

function computeDspSourceFingerprint(): {
  combinedSha256: string;
  files: Record<string, { sha256: string; byteLength: number }>;
} {
  const fileDigests: Record<string, { sha256: string; byteLength: number }> = {};
  const concatLines: string[] = [];
  for (const rel of DSP_FINGERPRINT_FILES) {
    const abs = path.resolve(process.cwd(), rel);
    const bytes = new Uint8Array(fs.readFileSync(abs));
    const digest = sha256Bytes(bytes);
    fileDigests[rel] = { sha256: digest, byteLength: bytes.byteLength };
    concatLines.push(`${rel}:${digest}:${bytes.byteLength}`);
  }
  const combinedBytes = new TextEncoder().encode(concatLines.join('\n'));
  return {
    combinedSha256: sha256Bytes(combinedBytes),
    files: fileDigests,
  };
}

function loadStressEvidenceFromFrozen(frozenFiles: Map<string, Uint8Array>): StabilityQualificationEvidence | null {
  const raw = frozenFiles.get('qualification/stability-evidence.json');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(raw));
    const binding = parsed?.stabilityEvidenceBinding;
    if (binding?.evidenceBound === true && binding?.providedReportPath && parsed?.effectiveConfigDigest) {
      return {
        effectiveConfigDigest: String(parsed.effectiveConfigDigest),
        executorVersion: String(parsed.executorVersion ?? GRAPH_EXECUTOR_VERSION),
        sampleRate: Number(parsed.sampleRate ?? 48000),
        passed: true,
        reportPath: String(binding.providedReportPath),
      };
    }
  } catch {
    return null;
  }
  return null;
}

const frozenDir = path.resolve(process.cwd(), 'reference/signature/v1.1');
if (!fs.existsSync(frozenDir)) {
  console.error(`[CPP.1.0] Frozen reference directory missing: ${frozenDir}`);
  process.exit(1);
}

const provenance = getProvenance();
const dspFingerprint = computeDspSourceFingerprint();

// Snapshot pre-check hashes of frozen directory to guarantee ZERO mutation
const frozenFilesBefore = readDirRecursive(frozenDir);
const frozenPreHashes: Record<string, string> = {};
for (const [k, v] of Array.from(frozenFilesBefore.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
  frozenPreHashes[k] = sha256Bytes(v);
}

// ============================================================================
// STEP A: Frozen Reference Verification (Strict Read-Only)
// ============================================================================
const frozenValidation = loadAndValidateReferencePackageV1_1(frozenFilesBefore);
const corruptionSuite = runPackageCorruptionSuite(frozenFilesBefore);
const frozenReadOnlyPassed = frozenValidation.passed && corruptionSuite.allDetected;

// ============================================================================
// STEP B: Fresh Export Verification in Temporary Directory
// ============================================================================
const candidate = getSignatureSeriesCandidateById('sig-v1-selective');
if (!candidate) {
  throw new Error('Primary reference candidate sig-v1-selective not found.');
}

const frozenStressEvidence = loadStressEvidenceFromFrozen(frozenFilesBefore);
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'candles-cpp1-ref-check-'));
let freshExportMatchesFrozen = true;
const freshDiffFiles: Array<{ file: string; frozenSha256: string | null; freshSha256: string | null; reason: string }> = [];
let deterministicFilesCompared = 0;

try {
  const freshBundle = buildReferencePackageV1_1(
    candidate,
    {
      gitMetadataAvailable: provenance.gitMetadataAvailable,
      commitSha: provenance.commitSha,
      branch: provenance.branch,
    },
    {
      sampleRate: 48000,
      blockSize: 128,
      includeExtendedLongStress: false,
      stressEvidence: frozenStressEvidence,
    },
  );

  for (const [relPath, bytes] of freshBundle.fileMap.entries()) {
    const abs = path.join(tmpRoot, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, bytes);
  }

  // Compare every tracked deterministic file (excluding manifest.json which carries generatedAtIso & provenance)
  const freshFiles = readDirRecursive(tmpRoot);
  const allDeterministicKeys = new Set<string>();
  for (const k of frozenFilesBefore.keys()) {
    if (k !== 'manifest.json' && k !== 'README.md') allDeterministicKeys.add(k);
  }
  for (const k of freshFiles.keys()) {
    if (k !== 'manifest.json' && k !== 'README.md') allDeterministicKeys.add(k);
  }

  for (const rel of Array.from(allDeterministicKeys).sort()) {
    deterministicFilesCompared++;
    const a = frozenFilesBefore.get(rel);
    const b = freshFiles.get(rel);
    if (!a || !b) {
      freshExportMatchesFrozen = false;
      freshDiffFiles.push({
        file: rel,
        frozenSha256: a ? sha256Bytes(a) : null,
        freshSha256: b ? sha256Bytes(b) : null,
        reason: !a ? 'Missing in frozen reference' : 'Missing in fresh export',
      });
      continue;
    }
    const ha = sha256Bytes(a);
    const hb = sha256Bytes(b);
    if (ha !== hb) {
      freshExportMatchesFrozen = false;
      freshDiffFiles.push({
        file: rel,
        frozenSha256: ha,
        freshSha256: hb,
        reason: 'SHA-256 content mismatch between frozen reference and fresh export',
      });
    }
  }

  // Verify manifest deterministic fields (everything except generatedAtIso and provenance)
  const frozenManifest = JSON.parse(new TextDecoder().decode(frozenFilesBefore.get('manifest.json')!));
  const freshManifest = JSON.parse(new TextDecoder().decode(freshFiles.get('manifest.json')!));
  const manifestFieldChecks = [
    ['schemaVersion', frozenManifest.schemaVersion === freshManifest.schemaVersion],
    ['packageFormatVersion', frozenManifest.packageFormatVersion === freshManifest.packageFormatVersion],
    ['algorithmId', frozenManifest.algorithmId === freshManifest.algorithmId],
    ['algorithmVersion', frozenManifest.algorithmVersion === freshManifest.algorithmVersion],
    ['effectiveConfigDigest', frozenManifest.effectiveConfigDigest === freshManifest.effectiveConfigDigest],
    ['compilerVersion', frozenManifest.compilerVersion === freshManifest.compilerVersion],
    ['executorVersion', frozenManifest.executorVersion === freshManifest.executorVersion],
    ['irSchemaVersion', frozenManifest.irSchemaVersion === freshManifest.irSchemaVersion],
    ['filesCount', Object.keys(frozenManifest.files).length === Object.keys(freshManifest.files).length],
  ] as const;
  for (const [field, ok] of manifestFieldChecks) {
    if (!ok) {
      freshExportMatchesFrozen = false;
      freshDiffFiles.push({
        file: `manifest.json#${field}`,
        frozenSha256: String(frozenManifest[field]),
        freshSha256: String(freshManifest[field]),
        reason: `Manifest deterministic field "${field}" diverged`,
      });
    }
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

// Confirm frozen directory files are 100% untouched after verification
const frozenFilesAfter = readDirRecursive(frozenDir);
let frozenUnmodified = frozenFilesBefore.size === frozenFilesAfter.size;
if (frozenUnmodified) {
  for (const [k, preHash] of Object.entries(frozenPreHashes)) {
    const postBytes = frozenFilesAfter.get(k);
    if (!postBytes || sha256Bytes(postBytes) !== preHash) {
      frozenUnmodified = false;
      break;
    }
  }
}

const overallPassed = frozenReadOnlyPassed && freshExportMatchesFrozen && frozenUnmodified;

const report = {
  milestone: 'CPP.1',
  report: 'reference_integrity',
  provenance: {
    ...provenance,
    timestampIso: new Date().toISOString(),
  },
  frozenReference: {
    directory: 'reference/signature/v1.1',
    algorithmId: frozenValidation.algorithmId,
    algorithmVersion: frozenValidation.algorithmVersion,
    packageFormatVersion: frozenValidation.packageFormatVersion,
    effectiveConfigDigest: frozenValidation.effectiveConfigDigest,
    filesVerifiedCount: frozenValidation.filesVerifiedCount,
    checks: frozenValidation.checks,
    fixturesPassed: frozenValidation.fixtureOutcomes.filter((f) => f.passed).length,
    fixturesTotal: frozenValidation.fixtureOutcomes.length,
    corruptionDetected: corruptionSuite.detectedCount,
    corruptionTotal: corruptionSuite.totalCases,
    unmodifiedOnDisk: frozenUnmodified,
    errors: frozenValidation.errors,
    status: frozenReadOnlyPassed && frozenUnmodified ? 'PASS' : 'FAIL',
  },
  freshTempExportComparison: {
    tempExportMode: 'ISOLATED_OS_TMPDIR_NEVER_OVERWRITES_FROZEN',
    deterministicFilesCompared,
    exactMatchCount: deterministicFilesCompared - freshDiffFiles.length,
    mismatchCount: freshDiffFiles.length,
    mismatches: freshDiffFiles,
    status: freshExportMatchesFrozen ? 'PASS' : 'FAIL',
  },
  dspSourceFingerprint: {
    algorithm: 'SHA-256',
    fileCount: DSP_FINGERPRINT_FILES.length,
    combinedSha256: dspFingerprint.combinedSha256,
    files: dspFingerprint.files,
  },
  status: overallPassed ? 'PASS' : 'FAIL',
};

const reportsDir = path.resolve(process.cwd(), 'reports');
fs.mkdirSync(reportsDir, { recursive: true });
fs.writeFileSync(
  path.join(reportsDir, 'cpp_1_reference_integrity.json'),
  `${JSON.stringify(report, null, 2)}\n`,
  'utf8',
);

console.log(
  `[CPP.1.0] Reference integrity: status=${report.status} | frozen=${report.frozenReference.status} (${report.frozenReference.filesVerifiedCount} files, ${report.frozenReference.fixturesPassed}/${report.frozenReference.fixturesTotal} fixtures, ${report.frozenReference.corruptionDetected}/${report.frozenReference.corruptionTotal} corruptions, untouched=${frozenUnmodified}) | freshTempDiff=${report.freshTempExportComparison.status} (${report.freshTempExportComparison.exactMatchCount}/${deterministicFilesCompared} exact) | dspCodeSha256=${dspFingerprint.combinedSha256.slice(0, 16)}...`,
);

if (!overallPassed) {
  if (freshDiffFiles.length > 0) {
    console.error('[CPP.1.0] Fresh export mismatches:', freshDiffFiles);
  }
  if (frozenValidation.errors.length > 0) {
    console.error('[CPP.1.0] Frozen validation errors:', frozenValidation.errors);
  }
  process.exit(1);
}

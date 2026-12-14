/**
 * Independent Reference DSP Package v1.1 Verifier CLI (Process 2) — Candles M3.5.2
 *
 * Runs in a COMPLETELY SEPARATE OS process after export.
 * ZERO imports from `src/config/signatureSeriesPresets.ts` or any candidate builder!
 * Reads `reference/signature/v1.1/` from disk, validates SHA-256 of EVERY file,
 * checks cross-file consistency, recompiles Graph IR from `graph.json`, reproduces
 * all 14 binary PCM fixtures bit-exact, verifies all real executor traces sample-for-sample,
 * executes all 12 individual corruption tests, and writes `reports/m3_5_2_package_integrity.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import {
  loadAndValidateReferencePackageV1_1,
  runPackageCorruptionSuite,
} from '../src/dsp/reference/packageLoader';

function getProvenance() {
  try {
    const sha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const branch = execSync('git rev-parse --abbrev-ref HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return { gitMetadataAvailable: true, commitSha: sha, branch };
  } catch {
    return { gitMetadataAvailable: false, commitSha: 'unavailable_no_git_in_sandbox', branch: null };
  }
}

function readPackageDirRecursive(rootDir: string): Map<string, Uint8Array> {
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

const pkgDir = path.resolve(process.cwd(), process.argv[2] ?? 'reference/signature/v1.1');
if (!fs.existsSync(pkgDir)) {
  console.error(`[M3.5.2] Reference package directory not found: ${pkgDir}`);
  process.exit(1);
}

const files = readPackageDirRecursive(pkgDir);
const validation = loadAndValidateReferencePackageV1_1(files);
const corruptionSuite = runPackageCorruptionSuite(files);
const provenance = getProvenance();

const overallPassed = validation.passed && corruptionSuite.allDetected;

const report = {
  milestone: 'M3.5.2',
  report: 'package_integrity',
  provenance: {
    ...provenance,
    timestampIso: new Date().toISOString(),
    verificationMode: 'TWO_PROCESS_INDEPENDENT_DISK_LOAD',
    packageDirectory: path.relative(process.cwd(), pkgDir).split(path.sep).join('/'),
    importsSignaturePresets: false,
  },
  packageId: validation.packageId,
  algorithmId: validation.algorithmId,
  algorithmVersion: validation.algorithmVersion,
  packageFormatVersion: validation.packageFormatVersion,
  effectiveConfigDigest: validation.effectiveConfigDigest,
  filesVerifiedCount: validation.filesVerifiedCount,
  checks: validation.checks,
  fixtureOutcomes: validation.fixtureOutcomes,
  validationErrors: validation.errors,
  corruptionSuite,
  status: overallPassed ? 'PASS' : 'FAIL',
};

const reportsDir = path.resolve(process.cwd(), 'reports');
fs.mkdirSync(reportsDir, { recursive: true });
fs.writeFileSync(
  path.join(reportsDir, 'm3_5_2_package_integrity.json'),
  `${JSON.stringify(report, null, 2)}\n`,
  'utf8',
);

console.log(
  `[M3.5.2] Independent verification of ${report.provenance.packageDirectory}: status=${report.status}, filesVerified=${validation.filesVerifiedCount}, fixturesPassed=${validation.fixtureOutcomes.filter((f) => f.passed).length}/${validation.fixtureOutcomes.length}, corruptionDetected=${corruptionSuite.detectedCount}/${corruptionSuite.totalCases}`,
);

if (!overallPassed) {
  if (validation.errors.length > 0) {
    console.error('[M3.5.2] Validation errors:', validation.errors);
  }
  const missed = corruptionSuite.results.filter((r) => !r.detected);
  if (missed.length > 0) {
    console.error('[M3.5.2] Missed corruption cases:', missed);
  }
  process.exit(1);
}

/**
 * Candles CI — Pure ESM Report Consolidation Script (M3.2.0-A)
 *
 * Fixes the CommonJS `require("node:fs")` failure inside `"type": "module"` projects
 * observed in CI job `consolidate-reports` (run 48654527990).
 *
 * Consolidates M2.3, M3.1, and M3.2 verification + real browser qualification artifacts
 * with strictly honest gating:
 *   - NEVER reuses stale browser artifacts if `browser-verify` failed, was skipped, or cancelled.
 *   - Exits non-zero if any active milestone consolidated status !== "PASS".
 */

import fs from 'node:fs';
import path from 'node:path';

function readIf(p) {
  try {
    return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
  } catch {
    return null;
  }
}

function findArtifact(baseDir, filename) {
  return (
    readIf(path.resolve(baseDir, 'reports', filename)) ||
    readIf(path.resolve(baseDir, filename))
  );
}

function resolveBrowserGate(browserRes, artifact, passPredicate) {
  if (browserRes === 'skipped') return 'NOT_RUN';
  if (browserRes === 'cancelled') return 'BLOCKED';
  if (browserRes !== 'success' || !artifact) return 'FAIL';
  return passPredicate(artifact) ? 'PASS' : 'FAIL';
}

function computeOverall(gates) {
  const vals = Object.values(gates);
  if (vals.length === 0) return 'INDETERMINATE';
  if (vals.includes('FAIL')) return 'FAIL';
  if (vals.includes('BLOCKED')) return 'BLOCKED';
  if (vals.includes('INDETERMINATE')) return 'INDETERMINATE';
  if (vals.includes('NOT_RUN')) return 'NOT_RUN';
  return 'PASS';
}

function main() {
  const mergedDir = process.env.REPORTS_MERGED_DIR || 'reports-merged';
  const browserDir = process.env.REPORTS_BROWSER_DIR || 'reports-browser';
  const outDir = process.env.REPORTS_FINAL_DIR || 'reports-final';

  const verifyRes = process.env.VERIFY_RESULT || 'unknown';
  const browserRes = process.env.BROWSER_RESULT || 'unknown';
  const commitSha = process.env.GITHUB_SHA_VAL || null;
  const runId = process.env.GITHUB_RUN_ID_VAL || null;

  const verifyGate =
    verifyRes === 'success'
      ? 'PASS'
      : verifyRes === 'skipped'
        ? 'NOT_RUN'
        : verifyRes === 'cancelled'
          ? 'BLOCKED'
          : 'FAIL';

  // --- M2.3 Consolidation ---
  const m23Base = findArtifact(mergedDir, 'm2_3_validation_report.json') || {
    schemaVersion: 1,
    milestone: 'M2.3',
    reportType: 'consolidated_validation',
    gates: {},
  };
  const m23Parity = findArtifact(browserDir, 'm2_3_browser_parity.json');
  const m23Bench = findArtifact(browserDir, 'm2_3_browser_benchmarks.json');

  const m23Gates = {
    ...(m23Base.gates || {}),
    verifyJob: verifyGate,
    realBrowserQualification: resolveBrowserGate(
      browserRes,
      m23Parity,
      (a) => a.ok === true || a.overallStatus === 'PASS',
    ),
    realBrowserBenchmarks: resolveBrowserGate(
      browserRes,
      m23Bench,
      (a) => a.status === 'PASS',
    ),
  };
  const m23Consolidated = {
    ...m23Base,
    overallStatus: computeOverall(m23Gates),
    gates: m23Gates,
    ciConsolidation: {
      consolidatedAt: new Date().toISOString(),
      commitSha,
      runId,
      verifyJobResult: verifyRes,
      browserVerifyJobResult: browserRes,
      browserParityAttached: Boolean(m23Parity),
      browserBenchmarksAttached: Boolean(m23Bench),
    },
  };

  // --- M3.1 Consolidation ---
  const m31Base = findArtifact(mergedDir, 'm3_1_validation_report.json') || {
    schemaVersion: 2,
    milestone: 'M3.1',
    reportType: 'consolidated_validation',
    gates: {},
  };
  const m31Browser = findArtifact(browserDir, 'm3_1_browser_qualification.json');
  const m31Gates = {
    ...(m31Base.gates || {}),
    verifyJob: verifyGate,
    realBrowserQualification: resolveBrowserGate(
      browserRes,
      m31Browser,
      (a) => a.ok === true || a.overallStatus === 'PASS',
    ),
  };
  const m31Consolidated = {
    ...m31Base,
    overallStatus: computeOverall(m31Gates),
    gates: m31Gates,
    ciConsolidation: {
      consolidatedAt: new Date().toISOString(),
      commitSha,
      runId,
      verifyJobResult: verifyRes,
      browserVerifyJobResult: browserRes,
      browserQualificationAttached: Boolean(m31Browser),
    },
  };

  // --- M3.2 Consolidation ---
  const m32Base = findArtifact(mergedDir, 'm3_2_validation_report.json') || {
    schemaVersion: 1,
    milestone: 'M3.2',
    reportType: 'consolidated_validation',
    gates: {},
  };
  const m32Browser = findArtifact(browserDir, 'm3_2_browser_qualification.json');
  const m32Gates = {
    ...(m32Base.gates || {}),
    verifyJob: verifyGate,
    realBrowserQualification: resolveBrowserGate(
      browserRes,
      m32Browser,
      (a) => a.ok === true || a.overallStatus === 'PASS',
    ),
  };
  const m32Consolidated = {
    ...m32Base,
    overallStatus: computeOverall(m32Gates),
    gates: m32Gates,
    ciConsolidation: {
      consolidatedAt: new Date().toISOString(),
      commitSha,
      runId,
      verifyJobResult: verifyRes,
      browserVerifyJobResult: browserRes,
      browserQualificationAttached: Boolean(m32Browser),
    },
  };

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.resolve(outDir, 'm2_3_validation_report.json'),
    JSON.stringify(m23Consolidated, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.resolve(outDir, 'm3_1_validation_report.json'),
    JSON.stringify(m31Consolidated, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.resolve(outDir, 'm3_2_validation_report.json'),
    JSON.stringify(m32Consolidated, null, 2) + '\n',
    'utf8',
  );

  const summary = {
    consolidatedAt: new Date().toISOString(),
    commitSha,
    runId,
    verifyJobResult: verifyRes,
    browserVerifyJobResult: browserRes,
    milestones: {
      M2_3: m23Consolidated.overallStatus,
      M3_1: m31Consolidated.overallStatus,
      M3_2: m32Consolidated.overallStatus,
    },
  };
  console.log(JSON.stringify(summary, null, 2));

  if (
    m23Consolidated.overallStatus !== 'PASS' ||
    m31Consolidated.overallStatus !== 'PASS' ||
    m32Consolidated.overallStatus !== 'PASS'
  ) {
    process.exitCode = 1;
  }
}

main();

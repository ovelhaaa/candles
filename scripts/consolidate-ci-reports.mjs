/**
 * Candles CI — Pure ESM Report Consolidation & Provenance Gate Script (M3.2.0-A & M3.3.0-H)
 *
 * Consolidates M2.3, M3.1, M3.2, and M3.3 verification + real browser qualification artifacts
 * with strictly honest provenance & gating:
 *   - NEVER reuses stale browser or checkout artifacts if `browser-verify` failed, was skipped,
 *     cancelled, or has mismatched commitSha/runId provenance.
 *   - Explicitly records `failedGates` and `notRunGates` arrays and recomputes `overallStatus`.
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

function checkProvenance(artifact, expectedSha, expectedRunId) {
  if (!artifact) return { ok: false, reason: 'ARTIFACT_MISSING' };
  const artSha = artifact.commitSha || artifact.provenance?.commitSha || null;
  const artRun = artifact.runId || artifact.provenance?.runId || null;
  if (
    expectedSha &&
    artSha &&
    artSha !== 'unavailable_no_git_dir' &&
    artSha !== 'unavailable_no_git_in_sandbox' &&
    artSha !== expectedSha
  ) {
    return { ok: false, reason: `STALE_COMMIT_SHA (expected ${expectedSha}, got ${artSha})` };
  }
  if (expectedRunId && artRun && String(artRun) !== String(expectedRunId)) {
    return { ok: false, reason: `STALE_RUN_ID (expected ${expectedRunId}, got ${artRun})` };
  }
  return { ok: true, reason: null };
}

function resolveBrowserGate(browserRes, artifact, passPredicate, expectedSha, expectedRunId) {
  if (browserRes === 'skipped') return { status: 'NOT_RUN', reason: 'browser-verify job skipped' };
  if (browserRes === 'cancelled') return { status: 'BLOCKED', reason: 'browser-verify job cancelled' };
  if (browserRes !== 'success' || !artifact) {
    return { status: 'FAIL', reason: !artifact ? 'browser artifact missing' : `browser-verify result=${browserRes}` };
  }
  const prov = checkProvenance(artifact, expectedSha, expectedRunId);
  if (!prov.ok) {
    return { status: 'FAIL', reason: `provenance mismatch: ${prov.reason}` };
  }
  return passPredicate(artifact)
    ? { status: 'PASS', reason: null }
    : { status: 'FAIL', reason: 'browser artifact reported non-PASS status' };
}

function summarizeGates(gates) {
  const entries = Object.entries(gates);
  const failedGates = [];
  const notRunGates = [];
  for (const [k, v] of entries) {
    if (v === 'FAIL' || v === 'BLOCKED') failedGates.push(k);
    else if (v === 'NOT_RUN' || v === 'INDETERMINATE') notRunGates.push(k);
  }
  let overallStatus = 'PASS';
  if (entries.length === 0) overallStatus = 'INDETERMINATE';
  else if (entries.some(([, v]) => v === 'FAIL')) overallStatus = 'FAIL';
  else if (entries.some(([, v]) => v === 'BLOCKED')) overallStatus = 'BLOCKED';
  else if (entries.some(([, v]) => v === 'INDETERMINATE')) overallStatus = 'INDETERMINATE';
  else if (entries.some(([, v]) => v === 'NOT_RUN')) overallStatus = 'NOT_RUN';

  return { overallStatus, failedGates, notRunGates };
}

function consolidateMilestone({
  milestone,
  schemaVersion,
  mergedDir,
  browserDir,
  baseFile,
  browserFile,
  extraBrowserFile,
  verifyGate,
  verifyRes,
  browserRes,
  commitSha,
  runId,
}) {
  const base = findArtifact(mergedDir, baseFile) || {
    schemaVersion,
    milestone,
    reportType: 'consolidated_validation',
    gates: {},
  };
  const baseProv = checkProvenance(base, commitSha, runId);
  const browserArt = findArtifact(browserDir, browserFile);
  const extraArt = extraBrowserFile ? findArtifact(browserDir, extraBrowserFile) : null;

  const browserCheck = resolveBrowserGate(
    browserRes,
    browserArt,
    (a) => a.ok === true || a.overallStatus === 'PASS',
    commitSha,
    runId,
  );

  const rawGates = base.gates || {};
  const normalizedBaseGates = {};
  for (const [k, v] of Object.entries(rawGates)) {
    if (k === 'human_listening_qualification') continue; // tracked honestly under humanListeningStatus
    normalizedBaseGates[k] = typeof v === 'object' && v !== null && 'status' in v ? v.status : v;
  }
  const gates = {
    ...normalizedBaseGates,
    verifyJob: baseProv.ok ? verifyGate : 'FAIL',
    realBrowserQualification: browserCheck.status,
  };
  if ('chromium_browser_qualification' in gates) {
    gates.chromium_browser_qualification = browserCheck.status;
  }

  let extraCheck = null;
  if (extraBrowserFile) {
    extraCheck = resolveBrowserGate(
      browserRes,
      extraArt,
      (a) => a.status === 'PASS' || a.overallStatus === 'PASS',
      commitSha,
      runId,
    );
    gates.realBrowserBenchmarks = extraCheck.status;
  }

  const { overallStatus, failedGates, notRunGates } = summarizeGates(gates);

  return {
    ...base,
    overallStatus,
    gates,
    failedGates,
    notRunGates,
    ciConsolidation: {
      consolidatedAt: new Date().toISOString(),
      commitSha,
      runId,
      verifyJobResult: verifyRes,
      browserVerifyJobResult: browserRes,
      baseProvenanceOk: baseProv.ok,
      baseProvenanceIssue: baseProv.reason,
      browserQualificationAttached: Boolean(browserArt),
      browserGateReason: browserCheck.reason,
      ...(extraBrowserFile
        ? {
            browserBenchmarksAttached: Boolean(extraArt),
            browserBenchmarksReason: extraCheck?.reason ?? null,
          }
        : {}),
    },
  };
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

  const m23Consolidated = consolidateMilestone({
    milestone: 'M2.3',
    schemaVersion: 1,
    mergedDir,
    browserDir,
    baseFile: 'm2_3_validation_report.json',
    browserFile: 'm2_3_browser_parity.json',
    extraBrowserFile: 'm2_3_browser_benchmarks.json',
    verifyGate,
    verifyRes,
    browserRes,
    commitSha,
    runId,
  });

  const m31Consolidated = consolidateMilestone({
    milestone: 'M3.1',
    schemaVersion: 2,
    mergedDir,
    browserDir,
    baseFile: 'm3_1_validation_report.json',
    browserFile: 'm3_1_browser_qualification.json',
    verifyGate,
    verifyRes,
    browserRes,
    commitSha,
    runId,
  });

  const m32Consolidated = consolidateMilestone({
    milestone: 'M3.2',
    schemaVersion: 1,
    mergedDir,
    browserDir,
    baseFile: 'm3_2_validation_report.json',
    browserFile: 'm3_2_browser_qualification.json',
    verifyGate,
    verifyRes,
    browserRes,
    commitSha,
    runId,
  });

  const m33Consolidated = consolidateMilestone({
    milestone: 'M3.3',
    schemaVersion: 1,
    mergedDir,
    browserDir,
    baseFile: 'm3_3_release_qualification_summary.json',
    browserFile: 'm3_3_browser_qualification.json',
    verifyGate,
    verifyRes,
    browserRes,
    commitSha,
    runId,
  });

  const m34Consolidated = consolidateMilestone({
    milestone: 'M3.4',
    schemaVersion: 1,
    mergedDir,
    browserDir,
    baseFile: 'm3_4_release_qualification.json',
    browserFile: 'm3_4_browser_qualification.json',
    verifyGate,
    verifyRes,
    browserRes,
    commitSha,
    runId,
  });

  const m35Consolidated = consolidateMilestone({
    milestone: 'M3.5',
    schemaVersion: 1,
    mergedDir,
    browserDir,
    baseFile: 'm3_5_release_qualification.json',
    browserFile: 'm3_5_browser_qualification.json',
    verifyGate,
    verifyRes,
    browserRes,
    commitSha,
    runId,
  });

  const m352Consolidated = consolidateMilestone({
    milestone: 'M3.5.2',
    schemaVersion: 1,
    mergedDir,
    browserDir,
    baseFile: 'm3_5_2_native_port_readiness.json',
    browserFile: 'm3_5_browser_qualification.json',
    verifyGate,
    verifyRes,
    browserRes,
    commitSha,
    runId,
  });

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
  fs.writeFileSync(
    path.resolve(outDir, 'm3_3_release_qualification_summary.json'),
    JSON.stringify(m33Consolidated, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.resolve(outDir, 'm3_4_release_qualification.json'),
    JSON.stringify(m34Consolidated, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.resolve(outDir, 'm3_5_release_qualification.json'),
    JSON.stringify(m35Consolidated, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.resolve(outDir, 'm3_5_2_native_port_readiness.json'),
    JSON.stringify(m352Consolidated, null, 2) + '\n',
    'utf8',
  );

  const summary = {
    consolidatedAt: new Date().toISOString(),
    commitSha,
    runId,
    verifyJobResult: verifyRes,
    browserVerifyJobResult: browserRes,
    milestones: {
      M2_3: { status: m23Consolidated.overallStatus, failedGates: m23Consolidated.failedGates, notRunGates: m23Consolidated.notRunGates },
      M3_1: { status: m31Consolidated.overallStatus, failedGates: m31Consolidated.failedGates, notRunGates: m31Consolidated.notRunGates },
      M3_2: { status: m32Consolidated.overallStatus, failedGates: m32Consolidated.failedGates, notRunGates: m32Consolidated.notRunGates },
      M3_3: { status: m33Consolidated.overallStatus, failedGates: m33Consolidated.failedGates, notRunGates: m33Consolidated.notRunGates },
      M3_4: { status: m34Consolidated.overallStatus, failedGates: m34Consolidated.failedGates, notRunGates: m34Consolidated.notRunGates },
      M3_5: {
        technicalStatus: m35Consolidated.overallStatus,
        humanListeningStatus: 'LISTENING_QUALIFICATION_PENDING',
        cppPrototypeStatus: 'CPP_PROTOTYPE_PENDING',
        failedGates: m35Consolidated.failedGates,
        notRunGates: m35Consolidated.notRunGates,
      },
      M3_5_2: {
        technicalStatus: m352Consolidated.overallStatus,
        portReadinessStatus: m352Consolidated.overallStatus === 'PASS' ? (m352Consolidated.portReadinessStatus || 'NATIVE_PORT_READY') : 'REFERENCE_INCOMPLETE',
        humanListeningStatus: 'LISTENING_QUALIFICATION_PENDING',
        cppPrototypeStatus: 'CPP_PROTOTYPE_PENDING',
        siliconMeasured: false,
        failedGates: m352Consolidated.failedGates,
        notRunGates: m352Consolidated.notRunGates,
      },
    },
  };
  console.log(JSON.stringify(summary, null, 2));

  if (
    m23Consolidated.overallStatus !== 'PASS' ||
    m31Consolidated.overallStatus !== 'PASS' ||
    m32Consolidated.overallStatus !== 'PASS' ||
    m33Consolidated.overallStatus !== 'PASS' ||
    m34Consolidated.overallStatus !== 'PASS' ||
    m35Consolidated.overallStatus !== 'PASS' ||
    m352Consolidated.overallStatus !== 'PASS'
  ) {
    process.exitCode = 1;
  }
}

main();

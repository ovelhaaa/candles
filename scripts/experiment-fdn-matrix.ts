/**
 * M3.2 Controlled Matrix Validation, Energy Conservation & Family Comparison Experiments
 *
 * Outputs:
 *   - reports/m3_2_matrix_validation.json
 *   - reports/m3_2_energy_validation.json
 *   - reports/m3_2_matrix_comparison.json
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  analyzeSquareMatrix,
  buildFeedbackMatrix,
  createFeedbackMatrixApplicator,
  normalizeMatrixBySingularValue,
  projectMatrixToOrthogonal,
} from '../src/dsp/fdn/matrix/feedbackMatrices';
import { FdnDimension, FeedbackMatrixFamily, RectangularMatrixData } from '../src/dsp/fdn/matrix/types';
import { compileVisualGraph } from '../src/dsp/compiler';
import { createCausalExecutor } from '../src/dsp/executor';
import { evaluateFdnCandidate, generateFdnCandidateVisualGraph } from '../src/dsp/fdn/designer/fdnDesigner';

const REPORTS_DIR = path.resolve('reports');
fs.mkdirSync(REPORTS_DIR, { recursive: true });

function applyDense(A: RectangularMatrixData, x: Float64Array): Float64Array {
  const n = A.rows;
  const out = new Float64Array(n);
  for (let r = 0; r < n; r++) {
    let s = 0;
    for (let c = 0; c < n; c++) s += A.values[r * n + c] * x[c];
    out[r] = s;
  }
  return out;
}

// 1. Matrix Library Validation (10 families x N in {2,4,8})
const orthogonalFamilies: FeedbackMatrixFamily[] = [
  'hadamard',
  'householder',
  'givens',
  'sparseOrthogonal',
  'randomOrthogonal',
  'signedPermutation',
  'cyclicPermutation',
  'reversePermutation',
  'identity',
];

const matrixEntries: any[] = [];
let allOrthogonalPassed = true;
let maxFastPathParityError = 0;

for (const dim of [2, 4, 8] as FdnDimension[]) {
  for (const family of orthogonalFamilies) {
    const spec = { dimension: dim, family, seed: 1337 };
    const A = buildFeedbackMatrix(spec);
    const diag = analyzeSquareMatrix(A);
    const app = createFeedbackMatrixApplicator(spec);

    const x = new Float64Array(dim);
    for (let i = 0; i < dim; i++) x[i] = Math.cos(i * 1.13 + 0.3);
    const yFast = new Float64Array(dim);
    app.apply(x, yFast);
    const yDense = applyDense(A, x);
    let parityErr = 0;
    for (let i = 0; i < dim; i++) parityErr = Math.max(parityErr, Math.abs(yFast[i] - yDense[i]));
    if (parityErr > maxFastPathParityError) maxFastPathParityError = parityErr;

    const pass = diag.orthogonalityErrorFrob < 1e-10 && parityErr < 1e-12;
    if (!pass) allOrthogonalPassed = false;

    matrixEntries.push({
      dimension: dim,
      family,
      fastPath: app.fastPathKind,
      orthogonalityErrorFrob: diag.orthogonalityErrorFrob,
      largestSingularValueEstimate: diag.largestSingularValueEstimate,
      spectralRadiusEstimate: diag.spectralRadiusEstimate,
      numericalRank: diag.numericalRank,
      connectedComponents: diag.connectedComponents,
      isIrreducibleMixing: diag.isIrreducibleMixing,
      fastPathParityError: parityErr,
      warnings: diag.warnings,
      pass,
    });
  }
}

// Explicit custom verbatim + normalize + project check
const rawCustom: RectangularMatrixData = {
  rows: 4,
  cols: 4,
  values: [
    1.18, 0.28, -0.22, 0.14,
    -0.31, 1.07, 0.26, -0.19,
    0.19, -0.34, 0.96, 0.37,
    -0.12, 0.21, -0.29, 1.04,
  ],
};
const builtCustom = buildFeedbackMatrix({ dimension: 4, family: 'custom', seed: 1, customValues: rawCustom.values });
const customVerbatimOk = JSON.stringify(builtCustom.values) === JSON.stringify(rawCustom.values);
const customDiag = analyzeSquareMatrix(builtCustom);
const customNorm = normalizeMatrixBySingularValue(builtCustom);
const customNormDiag = analyzeSquareMatrix(customNorm);
const customProj = projectMatrixToOrthogonal(builtCustom);
const customProjDiag = analyzeSquareMatrix(customProj.matrix);

const matrixValidationReport = {
  schemaVersion: 1,
  milestone: 'M3.2',
  reportType: 'matrix_validation',
  generatedAt: new Date().toISOString(),
  dimensionsTested: [2, 4, 8],
  familiesTestedCount: 10,
  allOrthogonalPassed,
  maxFastPathParityError,
  customPolicyVerification: {
    preservedVerbatim: customVerbatimOk,
    rawMaxSingularValue: customDiag.largestSingularValueEstimate,
    normalizedMaxSingularValue: customNormDiag.largestSingularValueEstimate,
    projectedOrthogonalityError: customProjDiag.orthogonalityErrorFrob,
    projectionMethod: customProj.method,
    pass:
      customVerbatimOk &&
      customDiag.largestSingularValueEstimate > 1.05 &&
      Math.abs(customNormDiag.largestSingularValueEstimate - 1) < 1e-3 &&
      customProjDiag.orthogonalityErrorFrob < 1e-10,
  },
  entries: matrixEntries,
  status:
    allOrthogonalPassed &&
    customVerbatimOk &&
    customProjDiag.orthogonalityErrorFrob < 1e-10
      ? 'PASS'
      : 'FAIL',
};

fs.writeFileSync(
  path.join(REPORTS_DIR, 'm3_2_matrix_validation.json'),
  JSON.stringify(matrixValidationReport, null, 2) + '\n',
);

// 2. Energy Conservation & Passive Decay Validation
const losslessResults: any[] = [];
let allLosslessPassed = true;

for (const dim of [2, 4, 8] as FdnDimension[]) {
  const { nodes, edges } = generateFdnCandidateVisualGraph(
    {
      id: `lossless_fdn${dim}`,
      label: `Lossless Hadamard FDN-${dim}`,
      sampleRate: 48000,
      memoryProfile: 'compact',
      dimension: dim,
      matrixFamily: 'hadamard',
      injectionFamily: 'dualColumnOrthogonal',
      extractionFamily: 'orthogonal',
      coupling: 'independent',
      delayStrategy: 'primeOriented',
      minDelayMs: 5.0,
      maxDelayMs: 15.0,
      feedbackGain: 1.0,
      damping: 0.0,
      seed: 1337,
    },
    { includeLimiter: false },
  );
  const compiled = compileVisualGraph(nodes, edges, {}, {
    sampleRate: 48000,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const exec = createCausalExecutor();
  exec.prepare(compiled.ir!, { enableParamSmoothing: false });
  exec.processSample(1.0, 0.0);
  const zero = new Float32Array(4000);
  const checkpoints: number[] = [];
  for (let b = 0; b < 4; b++) {
    exec.processBlock(zero, zero, null, null, zero.length);
    checkpoints.push(Number(exec.getInternalBufferEnergy().totalBufferEnergy.toFixed(7)));
  }
  const diag = exec.getDiagnostics();
  exec.dispose();

  const maxDrift = Math.max(...checkpoints.map((e) => Math.abs(e - 1.0)));
  const pass = maxDrift < 1e-4 && diag.faultCount === 0;
  if (!pass) allLosslessPassed = false;
  losslessResults.push({
    dimension: dim,
    samplesEvaluated: 16001,
    expectedInjectedEnergy: 1.0,
    energyCheckpoints: checkpoints,
    maxAbsoluteDrift: Number(maxDrift.toExponential(4)),
    faultCount: diag.faultCount,
    pass,
  });
}

const energyValidationReport = {
  schemaVersion: 1,
  milestone: 'M3.2',
  reportType: 'energy_validation',
  generatedAt: new Date().toISOString(),
  losslessOrthogonalChecks: losslessResults,
  nonOrthogonalAmplificationControl: {
    rawMaxSingularValue: customDiag.largestSingularValueEstimate,
    warningsEmitted: customDiag.warnings,
    pass: customDiag.largestSingularValueEstimate > 1.0 && customDiag.warnings.length > 0,
  },
  status: allLosslessPassed && customDiag.warnings.length > 0 ? 'PASS' : 'FAIL',
};

fs.writeFileSync(
  path.join(REPORTS_DIR, 'm3_2_energy_validation.json'),
  JSON.stringify(energyValidationReport, null, 2) + '\n',
);

// 3. Controlled Matrix Family Comparison (same delays, same B/C, same g & damping)
const compareFamilies: FeedbackMatrixFamily[] = [
  'hadamard',
  'householder',
  'givens',
  'sparseOrthogonal',
  'randomOrthogonal',
  'signedPermutation',
  'cyclicPermutation',
  'reversePermutation',
  'identity',
];

const comparisonRows: any[] = [];
for (const dim of [4, 8] as FdnDimension[]) {
  for (const family of compareFamilies) {
    const ev = evaluateFdnCandidate(
      {
        id: `cmp_fdn${dim}_${family}`,
        label: `FDN-${dim} ${family}`,
        sampleRate: 48000,
        memoryProfile: 'compact',
        dimension: dim,
        matrixFamily: family,
        sparseMode: 'butterfly',
        injectionFamily: 'dualColumnOrthogonal',
        extractionFamily: 'orthogonal',
        coupling: 'independent',
        delayStrategy: 'primeOriented',
        minDelayMs: 11.3,
        maxDelayMs: 39.7,
        feedbackGain: 0.84,
        damping: 0.16,
        seed: 1337,
      },
      { irDurationSec: 1.0, includeIndependentNoiseCheck: true },
    );
    const lateWin = ev.stereoLab?.windows.find((w) => w.label === 'adaptive_late');
    comparisonRows.push({
      dimension: dim,
      family,
      fastPath: ev.fastPath,
      monoDelayBytes: ev.monoFdnDelayBytes,
      opsPerSample: ev.opsPerSample,
      orthogonalityError: ev.matrixADiagnostics.orthogonalityErrorFrob,
      connectedComponents: ev.matrixADiagnostics.connectedComponents,
      t30Sec: ev.decay.t30Sec,
      mixingTimeMs: ev.mixingTimeMs,
      earlyNed100ms: ev.earlyNed100ms,
      meanLateNed: ev.meanLateNed,
      iaccFull: ev.stereoLab?.iaccFull ?? null,
      iaccLate: lateWin?.iacc ?? null,
      zeroLagCorrFull: ev.stereoLab?.zeroLagCorrelationFull ?? null,
      independentStereoCorrelation: ev.stereoLab?.independentStereoCorrelation ?? null,
      rank1Collapsed: ev.stereoLab?.frequency2x2.isGloballyRank1Collapsed ?? false,
      monoDropDb: ev.stereoLab?.monoCompatibility.monoSumDropDb ?? null,
      periodicityIndex: ev.colorationPeriodicity,
      faultCount: ev.faultCount,
    });
  }
}

const matrixComparisonReport = {
  schemaVersion: 1,
  milestone: 'M3.2',
  reportType: 'matrix_comparison',
  generatedAt: new Date().toISOString(),
  controlledParameters: {
    sampleRate: 48000,
    delayStrategy: 'primeOriented',
    minDelayMs: 11.3,
    maxDelayMs: 39.7,
    feedbackGain: 0.84,
    damping: 0.16,
    injectionFamily: 'dualColumnOrthogonal',
    extractionFamily: 'orthogonal',
    coupling: 'independent',
  },
  rows: comparisonRows,
  status: comparisonRows.every((r) => r.faultCount === 0) ? 'PASS' : 'FAIL',
};

fs.writeFileSync(
  path.join(REPORTS_DIR, 'm3_2_matrix_comparison.json'),
  JSON.stringify(matrixComparisonReport, null, 2) + '\n',
);

console.log(
  `M3.2 Matrix Experiments complete: validation=${matrixValidationReport.status}, energy=${energyValidationReport.status}, comparison=${matrixComparisonReport.status} (${comparisonRows.length} rows)`,
);

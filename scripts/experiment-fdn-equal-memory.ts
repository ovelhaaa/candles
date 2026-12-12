/**
 * M3.2 Equal-Memory Experiments (16-256 KiB), Compact Candidates (<=32 / <=64 KiB) & Pareto Front
 *
 * Outputs:
 *   - reports/m3_2_equal_memory_experiments.json
 *   - reports/m3_2_compact_candidates.json
 *   - reports/m3_2_pareto_candidates.json
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  runFdnEqualMemoryComparison,
  runFdnParameterSweep,
} from '../src/dsp/fdn/designer/fdnDesigner';

const REPORTS_DIR = path.resolve('reports');
fs.mkdirSync(REPORTS_DIR, { recursive: true });

const sampleRate = 48000;
const budgetsKiB = [16, 32, 64, 128, 256];

// 1. Equal-Memory FDN Comparison (16..256 KiB)
const eqReport = runFdnEqualMemoryComparison(budgetsKiB, sampleRate, { irDurationSec: 1.0 });

const compactEntries = eqReport.entries.map((e) => ({
  budgetKiB: e.budgetKiB,
  budgetBytes: e.budgetBytes,
  topologyId: e.topologyId,
  topologyLabel: e.topologyLabel,
  architectureKind: e.architectureKind,
  feasible: e.feasible,
  infeasibleReason: e.infeasibleReason,
  actualDelayMemoryBytes: e.actualDelayMemoryBytes,
  totalTypedArrayBytes: e.totalTypedArrayBytes,
  budgetUtilizationRatio: e.budgetUtilizationRatio,
  monoSavingsBytes: e.monoSavingsBytes,
  isParetoOptimal: (eqReport.paretoByBudgetKiB[e.budgetKiB] ?? []).includes(e.topologyId),
  summary: e.summary,
}));

const equalMemoryJson = {
  schemaVersion: 1,
  milestone: 'M3.2',
  reportType: 'equal_memory_experiments',
  generatedAt: new Date().toISOString(),
  sampleRate,
  budgetsKiB,
  totalExperiments: compactEntries.length,
  feasibleCount: compactEntries.filter((e) => e.feasible).length,
  infeasibleCount: compactEntries.filter((e) => !e.feasible).length,
  paretoByBudgetKiB: eqReport.paretoByBudgetKiB,
  notes: eqReport.notes,
  entries: compactEntries,
  status: compactEntries.filter((e) => e.feasible).length >= 20 ? 'PASS' : 'FAIL',
};

fs.writeFileSync(
  path.join(REPORTS_DIR, 'm3_2_equal_memory_experiments.json'),
  JSON.stringify(equalMemoryJson, null, 2) + '\n',
);

// 2. Compact Target Candidates (Target A <= 32 KiB, Target B <= 64 KiB)
const targetACandidates = compactEntries
  .filter((e) => e.budgetKiB === 32 && e.feasible && e.actualDelayMemoryBytes <= 32 * 1024)
  .sort((a, b) => (a.summary.mixingTimeMs ?? 9999) - (b.summary.mixingTimeMs ?? 9999));

const targetBCandidates = compactEntries
  .filter((e) => e.budgetKiB === 64 && e.feasible && e.actualDelayMemoryBytes <= 64 * 1024)
  .sort((a, b) => (a.summary.mixingTimeMs ?? 9999) - (b.summary.mixingTimeMs ?? 9999));

const compactCandidatesJson = {
  schemaVersion: 1,
  milestone: 'M3.2',
  reportType: 'compact_candidates',
  generatedAt: new Date().toISOString(),
  sampleRate,
  targetA_32KiB: {
    budgetBytes: 32 * 1024,
    feasibleCount: targetACandidates.length,
    recommendedCandidate: targetACandidates[0] ?? null,
    candidates: targetACandidates,
  },
  targetB_64KiB: {
    budgetBytes: 64 * 1024,
    feasibleCount: targetBCandidates.length,
    recommendedCandidate: targetBCandidates[0] ?? null,
    candidates: targetBCandidates,
  },
  status: targetACandidates.length >= 3 && targetBCandidates.length >= 3 ? 'PASS' : 'FAIL',
};

fs.writeFileSync(
  path.join(REPORTS_DIR, 'm3_2_compact_candidates.json'),
  JSON.stringify(compactCandidatesJson, null, 2) + '\n',
);

// 3. Multi-Objective Pareto Sweep
const sweep = runFdnParameterSweep({
  sampleRate,
  memoryProfile: 'compact',
  dimensions: [4, 8],
  matrixFamilies: ['hadamard', 'householder', 'givens', 'sparseOrthogonal', 'randomOrthogonal'],
  injectionFamilies: ['dualColumnOrthogonal', 'hadamardColumns'],
  extractionFamilies: ['orthogonal', 'alternatingSigns'],
  couplings: ['independent'],
  delayStrategy: 'primeOriented',
  minDelayMs: 11.3,
  maxDelayMs: 39.7,
  feedbackGain: 0.84,
  damping: 0.16,
  seed: 1337,
  irDurationSec: 0.9,
  maxPoints: 20,
});

const paretoJson = {
  schemaVersion: 1,
  milestone: 'M3.2',
  reportType: 'pareto_candidates',
  generatedAt: new Date().toISOString(),
  sampleRate,
  totalEvaluated: sweep.completedCount,
  elapsedMs: sweep.elapsedMs,
  missingMetricPolicy: sweep.pareto.missingMetricPolicy,
  objectives: sweep.pareto.objectives,
  paretoFrontCount: sweep.pareto.paretoFront.length,
  dominatedCount: sweep.pareto.dominated.length,
  invalidMetricCount: sweep.pareto.invalidMetricCandidates.length,
  paretoFront: sweep.pareto.paretoFront.map((c) => ({
    id: c.id,
    label: c.label,
    dimension: c.spec.dimension,
    matrixFamily: c.spec.matrixFamily,
    injectionFamily: c.spec.injectionFamily,
    extractionFamily: c.spec.extractionFamily,
    monoFdnDelayBytes: c.monoFdnDelayBytes,
    monoSavingsBytes: c.monoSavingsBytes,
    opsPerSample: c.opsPerSample,
    t30Sec: c.decay.t30Sec,
    mixingTimeMs: c.mixingTimeMs,
    earlyNed100ms: c.earlyNed100ms,
    meanLateNed: c.meanLateNed,
    iaccFull: c.stereoLab?.iaccFull ?? null,
    stereoDecorrelation: c.stereoDecorrelation,
    rank1Collapsed: c.stereoLab?.frequency2x2.isGloballyRank1Collapsed ?? false,
    colorationPeriodicity: c.colorationPeriodicity,
  })),
  status: sweep.pareto.paretoFront.length >= 1 ? 'PASS' : 'FAIL',
};

fs.writeFileSync(
  path.join(REPORTS_DIR, 'm3_2_pareto_candidates.json'),
  JSON.stringify(paretoJson, null, 2) + '\n',
);

console.log(
  `M3.2 Equal-Memory & Pareto complete: eq=${equalMemoryJson.status} (${equalMemoryJson.feasibleCount}/${equalMemoryJson.totalExperiments} feasible), compact=${compactCandidatesJson.status}, pareto=${paretoJson.status} (${paretoJson.paretoFrontCount} Pareto-optimal)`,
);

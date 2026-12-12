/**
 * M3.2 Controlled True Stereo 2x2 Transfer, Injection/Extraction & Diffusion Integration Experiments
 *
 * Outputs:
 *   - reports/m3_2_stereo_transfer.json
 *   - reports/m3_2_injection_extraction.json
 *   - reports/m3_2_diffusion_integration.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { compileVisualGraph } from '../src/dsp/compiler';
import { createCausalExecutor } from '../src/dsp/executor';
import { fftRadix2InPlace } from '../src/dsp/analysis/spectral/fft';
import { evaluateLtiTransferMatrix } from '../src/dsp/fdn/analysis/transferMatrix';
import { resolveStereoFdnLayout } from '../src/dsp/fdn/topology/stereoFdnLayout';
import { evaluateFdnCandidate, generateFdnCandidateVisualGraph } from '../src/dsp/fdn/designer/fdnDesigner';
import {
  ExtractionFamily,
  InjectionExtractionCoupling,
  InjectionFamily,
  RectangularMatrixData,
} from '../src/dsp/fdn/matrix/types';

const REPORTS_DIR = path.resolve('reports');
fs.mkdirSync(REPORTS_DIR, { recursive: true });

// 1. Closed-Form 2x2 LTI Transfer Matrix Verification vs Causal FFT + Rank-1 Control
const sampleRate = 16000;
const transferSpec = {
  id: 'lti_transfer_verify',
  label: 'LTI Transfer FDN-4',
  sampleRate,
  memoryProfile: 'compact' as const,
  dimension: 4 as const,
  matrixFamily: 'hadamard' as const,
  injectionFamily: 'dualColumnOrthogonal' as const,
  extractionFamily: 'orthogonal' as const,
  coupling: 'independent' as const,
  delayStrategy: 'primeOriented' as const,
  minDelayMs: 4.0,
  maxDelayMs: 11.0,
  feedbackGain: 0.65,
  damping: 0.15,
  dryMix: 0.15,
  wetMix: 1.0,
  seed: 1337,
};
const layout = resolveStereoFdnLayout(transferSpec, sampleRate, 'compact');
const vg = generateFdnCandidateVisualGraph(transferSpec, { includeLimiter: false });
const compiled = compileVisualGraph(vg.nodes, vg.edges, {}, {
  sampleRate,
  memoryProfile: 'compact',
  temporalSemantics: 'causal_topological_v1',
});
const exec = createCausalExecutor();
exec.prepare(compiled.ir!, { enableParamSmoothing: false });

const fftSize = 8192;
const imp = new Float32Array(fftSize);
const zero = new Float32Array(fftSize);
imp[0] = 1.0;
const hLL = new Float32Array(fftSize);
const hLR = new Float32Array(fftSize);
const hRL = new Float32Array(fftSize);
const hRR = new Float32Array(fftSize);

exec.reset();
exec.processBlock(imp, zero, hLL, hLR, fftSize);
exec.reset();
exec.processBlock(zero, imp, hRL, hRR, fftSize);
exec.dispose();

const toFft = (x: Float32Array) => {
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) re[i] = x[i];
  fftRadix2InPlace(re, im, false);
  return { re, im };
};
const FLL = toFft(hLL);
const FLR = toFft(hLR);
const FRL = toFft(hRL);
const FRR = toFft(hRR);

const probeBins = [48, 128, 317, 733, 1451, 2503, 3517];
const probeFreqs = probeBins.map((k) => (k * sampleRate) / fftSize);
const analyticList = evaluateLtiTransferMatrix(
  {
    dimension: layout.dimension,
    sampleRate,
    delaysSamples: layout.delaysSamples,
    gains: new Array(layout.dimension).fill(layout.feedbackGain),
    damping: new Array(layout.dimension).fill(layout.damping),
    matrixA: layout.matrixA,
    matrixB: layout.matrixB,
    matrixC: {
      rows: layout.matrixC.rows,
      cols: layout.matrixC.cols,
      values: layout.matrixC.values.map((v) => v * layout.wetMix),
    },
    matrixD: layout.matrixD,
  },
  probeFreqs,
);

let maxTransferError = 0;
const binChecks = probeBins.map((k, idx) => {
  const analytic = analyticList[idx];
  const err00 = Math.hypot(FLL.re[k] - analytic.tLL.re, FLL.im[k] - analytic.tLL.im);
  const err01 = Math.hypot(FRL.re[k] - analytic.tLR.re, FRL.im[k] - analytic.tLR.im);
  const err10 = Math.hypot(FLR.re[k] - analytic.tRL.re, FLR.im[k] - analytic.tRL.im);
  const err11 = Math.hypot(FRR.re[k] - analytic.tRR.re, FRR.im[k] - analytic.tRR.im);
  const maxErr = Math.max(err00, err01, err10, err11);
  if (maxErr > maxTransferError) maxTransferError = maxErr;
  return {
    bin: k,
    freqHz: Number(analytic.freqHz.toFixed(2)),
    maxAbsComplexError: Number(maxErr.toExponential(4)),
    sigma1: Number(analytic.sigma1.toFixed(5)),
    sigma2: Number(analytic.sigma2.toFixed(5)),
  };
});

// Rank-1 bottleneck control check
const rank1B: RectangularMatrixData = {
  rows: 4,
  cols: 2,
  values: [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
};
const rank1Eval = evaluateFdnCandidate(
  {
    id: 'rank1_control',
    label: 'Rank-1 Collinear B Control',
    sampleRate: 48000,
    memoryProfile: 'compact',
    dimension: 4,
    matrixFamily: 'hadamard',
    injectionFamily: 'custom',
    extractionFamily: 'orthogonal',
    coupling: 'independent',
    delayStrategy: 'primeOriented',
    minDelayMs: 11.3,
    maxDelayMs: 37.9,
    feedbackGain: 0.84,
    damping: 0.16,
    seed: 1337,
    customMatrixB: rank1B,
  },
  { irDurationSec: 0.8 },
);
const fullRankEval = evaluateFdnCandidate(
  {
    id: 'full_rank_control',
    label: 'Full-Rank True Stereo Control',
    sampleRate: 48000,
    memoryProfile: 'compact',
    dimension: 4,
    matrixFamily: 'hadamard',
    injectionFamily: 'dualColumnOrthogonal',
    extractionFamily: 'orthogonal',
    coupling: 'independent',
    delayStrategy: 'primeOriented',
    minDelayMs: 11.3,
    maxDelayMs: 37.9,
    feedbackGain: 0.84,
    damping: 0.16,
    seed: 1337,
  },
  { irDurationSec: 0.8 },
);

const stereoTransferReport = {
  schemaVersion: 1,
  milestone: 'M3.2',
  reportType: 'stereo_transfer',
  generatedAt: new Date().toISOString(),
  analyticVsCausalFft: {
    sampleRate,
    fftSize,
    maxAbsComplexError: Number(maxTransferError.toExponential(4)),
    binChecks,
    pass: maxTransferError < 1e-4,
  },
  rank1CollapseControl: {
    rank1Detected: rank1Eval.stereoLab?.frequency2x2.isGloballyRank1Collapsed ?? false,
    rank1CollapsedFraction: rank1Eval.stereoLab?.frequency2x2.rank1CollapsedFraction ?? 0,
    rank1MeanSigmaRatio: rank1Eval.stereoLab?.frequency2x2.meanSingularRatioSigma2OverSigma1 ?? 0,
    fullRankDetectedAsFullRank: !(fullRankEval.stereoLab?.frequency2x2.isGloballyRank1Collapsed ?? true),
    fullRankMeanSigmaRatio: fullRankEval.stereoLab?.frequency2x2.meanSingularRatioSigma2OverSigma1 ?? 0,
    pass:
      (rank1Eval.stereoLab?.frequency2x2.isGloballyRank1Collapsed ?? false) &&
      !(fullRankEval.stereoLab?.frequency2x2.isGloballyRank1Collapsed ?? true),
  },
  status:
    maxTransferError < 1e-4 &&
    (rank1Eval.stereoLab?.frequency2x2.isGloballyRank1Collapsed ?? false) &&
    !(fullRankEval.stereoLab?.frequency2x2.isGloballyRank1Collapsed ?? true)
      ? 'PASS'
      : 'FAIL',
};

fs.writeFileSync(
  path.join(REPORTS_DIR, 'm3_2_stereo_transfer.json'),
  JSON.stringify(stereoTransferReport, null, 2) + '\n',
);

// 2. Injection / Extraction & Coupling Matrix Experiment
const bcConfigs: Array<{
  id: string;
  injectionFamily: InjectionFamily;
  extractionFamily: ExtractionFamily;
  coupling: InjectionExtractionCoupling;
}> = [
  { id: 'orth_orth_indep', injectionFamily: 'dualColumnOrthogonal', extractionFamily: 'orthogonal', coupling: 'independent' },
  { id: 'orth_transp', injectionFamily: 'dualColumnOrthogonal', extractionFamily: 'orthogonal', coupling: 'transpose' },
  { id: 'orth_shared', injectionFamily: 'dualColumnOrthogonal', extractionFamily: 'hadamardRows', coupling: 'sharedBasis' },
  { id: 'pair_alt_indep', injectionFamily: 'pairwise', extractionFamily: 'alternatingSigns', coupling: 'independent' },
  { id: 'pair_orth_asym', injectionFamily: 'pairwise', extractionFamily: 'asymmetric', coupling: 'asymmetric' },
  { id: 'had_had_indep', injectionFamily: 'hadamardColumns', extractionFamily: 'hadamardRows', coupling: 'independent' },
  { id: 'signed_pair_indep', injectionFamily: 'signedDistribution', extractionFamily: 'pairwise', coupling: 'independent' },
  { id: 'rand_rand_seeded', injectionFamily: 'randomOrthogonal', extractionFamily: 'randomOrthogonal', coupling: 'seeded' },
];

const bcRows = bcConfigs.map((cfg) => {
  const ev = evaluateFdnCandidate(
    {
      id: `bc_${cfg.id}`,
      label: `${cfg.injectionFamily} / ${cfg.extractionFamily} (${cfg.coupling})`,
      sampleRate: 48000,
      memoryProfile: 'compact',
      dimension: 4,
      matrixFamily: 'hadamard',
      injectionFamily: cfg.injectionFamily,
      extractionFamily: cfg.extractionFamily,
      coupling: cfg.coupling,
      delayStrategy: 'primeOriented',
      minDelayMs: 11.3,
      maxDelayMs: 37.9,
      feedbackGain: 0.84,
      damping: 0.16,
      seed: 1337,
    },
    { irDurationSec: 1.0, includeIndependentNoiseCheck: true },
  );
  const earlyWin = ev.stereoLab?.windows.find((w) => w.label === '0-50ms');
  const lateWin = ev.stereoLab?.windows.find((w) => w.label === 'adaptive_late');
  return {
    id: cfg.id,
    injectionFamily: cfg.injectionFamily,
    extractionFamily: cfg.extractionFamily,
    coupling: cfg.coupling,
    bColumnOrthoErr: ev.matrixBDiagnostics.orthonormalityErrorFrob,
    cRowOrthoErr: ev.matrixCDiagnostics.orthonormalityErrorFrob,
    iaccEarly: earlyWin?.iacc ?? null,
    iaccLate: lateWin?.iacc ?? null,
    iaccFull: ev.stereoLab?.iaccFull ?? null,
    zeroLagCorrFull: ev.stereoLab?.zeroLagCorrelationFull ?? null,
    independentStereoCorrelation: ev.stereoLab?.independentStereoCorrelation ?? null,
    meanSigmaRatio: ev.stereoLab?.frequency2x2.meanSingularRatioSigma2OverSigma1 ?? 0,
    rank1Collapsed: ev.stereoLab?.frequency2x2.isGloballyRank1Collapsed ?? false,
    crosstalkLrDb: ev.stereoLab?.channelBalance.crosstalkLrDb ?? null,
    crosstalkRlDb: ev.stereoLab?.channelBalance.crosstalkRlDb ?? null,
    monoDropDb: ev.stereoLab?.monoCompatibility.monoSumDropDb ?? null,
    cancellationWarning: ev.stereoLab?.monoCompatibility.cancellationWarning ?? false,
    faultCount: ev.faultCount,
  };
});

const injectionExtractionReport = {
  schemaVersion: 1,
  milestone: 'M3.2',
  reportType: 'injection_extraction_comparison',
  generatedAt: new Date().toISOString(),
  rows: bcRows,
  status: bcRows.every((r) => r.faultCount === 0 && !r.rank1Collapsed) ? 'PASS' : 'FAIL',
};

fs.writeFileSync(
  path.join(REPORTS_DIR, 'm3_2_injection_extraction.json'),
  JSON.stringify(injectionExtractionReport, null, 2) + '\n',
);

// 3. Diffusion Integration Study (Pure FDN vs Input Diffuser vs Output Diffuser vs Both)
const diffConfigs = [
  { id: 'pure_fdn4', label: 'Pure True Stereo FDN-4', dim: 4 as const, inDiff: false, outDiff: false },
  { id: 'in_diff_fdn4', label: 'Input Diffuser (3st) + FDN-4', dim: 4 as const, inDiff: true, outDiff: false },
  { id: 'fdn4_out_diff', label: 'FDN-4 + Output Diffuser (2st)', dim: 4 as const, inDiff: false, outDiff: true },
  { id: 'in_fdn4_out_diff', label: 'Input (3st) + FDN-4 + Output (2st)', dim: 4 as const, inDiff: true, outDiff: true },
  { id: 'pure_fdn8', label: 'Pure True Stereo FDN-8', dim: 8 as const, inDiff: false, outDiff: false },
  { id: 'in_diff_fdn8', label: 'Input Diffuser (3st) + FDN-8', dim: 8 as const, inDiff: true, outDiff: false },
];

const diffRows = diffConfigs.map((cfg) => {
  const ev = evaluateFdnCandidate(
    {
      id: cfg.id,
      label: cfg.label,
      sampleRate: 48000,
      memoryProfile: 'compact',
      dimension: cfg.dim,
      matrixFamily: 'hadamard',
      injectionFamily: 'dualColumnOrthogonal',
      extractionFamily: 'orthogonal',
      coupling: 'independent',
      delayStrategy: 'primeOriented',
      minDelayMs: 11.3,
      maxDelayMs: 37.9,
      feedbackGain: 0.84,
      damping: 0.16,
      seed: 1337,
      inputDiffuser: cfg.inDiff
        ? { enabled: true, stages: 3, minDelayMs: 2.3, maxDelayMs: 9.7, gain: 0.62, stereoSpread: 0.35 }
        : undefined,
      outputDiffuser: cfg.outDiff
        ? { enabled: true, stages: 2, minDelayMs: 1.9, maxDelayMs: 6.7, gain: 0.58, stereoSpread: 0.4 }
        : undefined,
    },
    { irDurationSec: 1.1, includeIndependentNoiseCheck: true },
  );
  const lateWin = ev.stereoLab?.windows.find((w) => w.label === 'adaptive_late');
  return {
    id: cfg.id,
    label: cfg.label,
    dimension: cfg.dim,
    monoFdnDelayBytes: ev.monoFdnDelayBytes,
    totalDelayMemoryBytes: ev.totalDelayMemoryBytes,
    opsPerSample: ev.opsPerSample,
    t30Sec: ev.decay.t30Sec,
    mixingTimeMs: ev.mixingTimeMs,
    earlyNed100ms: ev.earlyNed100ms,
    meanLateNed: ev.meanLateNed,
    iaccFull: ev.stereoLab?.iaccFull ?? null,
    iaccLate: lateWin?.iacc ?? null,
    monoDropDb: ev.stereoLab?.monoCompatibility.monoSumDropDb ?? null,
    periodicityIndex: ev.colorationPeriodicity,
    faultCount: ev.faultCount,
  };
});

const diffusionIntegrationReport = {
  schemaVersion: 1,
  milestone: 'M3.2',
  reportType: 'diffusion_integration',
  generatedAt: new Date().toISOString(),
  rows: diffRows,
  status: diffRows.every((r) => r.faultCount === 0) ? 'PASS' : 'FAIL',
};

fs.writeFileSync(
  path.join(REPORTS_DIR, 'm3_2_diffusion_integration.json'),
  JSON.stringify(diffusionIntegrationReport, null, 2) + '\n',
);

console.log(
  `M3.2 Stereo & Injection/Extraction Experiments complete: transfer=${stereoTransferReport.status}, bc=${injectionExtractionReport.status}, diffInt=${diffusionIntegrationReport.status}`,
);

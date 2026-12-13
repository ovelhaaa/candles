/**
 * Candles M3.4 — Compact Signature Candidate Refinement Experiment (<= 32 KiB delay RAM)
 *
 * Compares the M3.3 Static Compact Signature baseline against M3.4 Modulated Compact Signature
 * variants (Organic Multi-Rate Sine, Aperiodic Drift SmoothRandom, Eco Linear, Selective 2-Line)
 * under identical <= 32 KiB delay RAM constraints.
 *
 * Generates:
 *   reports/m3_4_compact_signature_refinement.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { compileVisualGraph } from '../src/dsp/compiler';
import { createCausalExecutor } from '../src/dsp/executor';
import {
  captureLtvEnsembleImpulseResponses,
  classifyPitchRegime,
  estimateModulationResources,
  runSustainedTonePitchBattery,
} from '../src/dsp/modulation';
import { FdnDesignerSpec, generateFdnCandidateVisualGraph } from '../src/dsp/fdn/designer/fdnDesigner';
import { resolveStereoFdnLayout } from '../src/dsp/fdn/topology/stereoFdnLayout';

const REPORTS_DIR = path.resolve(process.cwd(), 'reports');
fs.mkdirSync(REPORTS_DIR, { recursive: true });

function getProvenance() {
  try {
    const sha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const branch = execSync('git rev-parse --abbrev-ref HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return { gitMetadataAvailable: true, commitSha: sha, branch };
  } catch {
    return { gitMetadataAvailable: false, commitSha: 'unavailable_no_git_in_sandbox', branch: null };
  }
}

const SAMPLE_RATE = 48000;
const provenance = { ...getProvenance(), timestampIso: new Date().toISOString(), sampleRate: SAMPLE_RATE };

const BASE_SPEC: FdnDesignerSpec = {
  id: 'compact_sig_static_m33',
  label: 'Compact Signature M3.3 Static Baseline',
  sampleRate: SAMPLE_RATE,
  memoryProfile: 'compact',
  dimension: 4,
  matrixFamily: 'hadamard',
  injectionFamily: 'dualColumnOrthogonal',
  extractionFamily: 'orthogonal',
  coupling: 'independent',
  delayStrategy: 'primeOriented',
  minDelayMs: 9.7,
  maxDelayMs: 28.1,
  feedbackGain: 0.85,
  damping: 0.2,
  dryMix: 0,
  wetMix: 1,
  freeze: false,
  seed: 3308,
  absorptionMode: 'THREE_BAND_RT60',
  absorptionTopology: 'firstOrderShelf',
  rt60Sec: 2.0,
  hfDecayRatio: 0.45,
  lfDecayRatio: 1.15,
  lfCrossoverHz: 240,
  hfCrossoverHz: 3200,
  modulationEnabled: false,
  modulationMode: 'none',
  modDepthMs: 0,
  modRateHz: 0.45,
  modRateSpread: 0.25,
  modPhaseMode: 'quadrature',
  modSeed: 3401,
  modInterpolation: 'cubic',
  modulationSafetyPolicy: 'balancedMusical',
};

const variants: Array<{ id: string; label: string; spec: FdnDesignerSpec }> = [
  { id: 'm33_static_baseline', label: 'M3.3 Static Baseline (Zero Mod)', spec: BASE_SPEC },
  {
    id: 'm34_compact_organic',
    label: 'M3.4 Compact Signature — Organic (Multi-Rate Sine · Cubic)',
    spec: {
      ...BASE_SPEC,
      id: 'm34_compact_organic',
      modulationEnabled: true,
      modulationMode: 'multiRateSine',
      modDepthMs: 0.42,
      modRateHz: 0.42,
      modRateSpread: 0.28,
      modPhaseMode: 'quadrature',
      modSeed: 3401,
      modInterpolation: 'cubic',
    },
  },
  {
    id: 'm34_compact_drift',
    label: 'M3.4 Compact Signature — Aperiodic Drift (SmoothRandom · Cubic)',
    spec: {
      ...BASE_SPEC,
      id: 'm34_compact_drift',
      modulationEnabled: true,
      modulationMode: 'smoothRandom',
      modDepthMs: 0.52,
      modRateHz: 0.52,
      modRateSpread: 0.22,
      modPhaseMode: 'independentSeeded',
      modSmoothCurve: 'smoothstep',
      modSeed: 3402,
      modInterpolation: 'cubic',
    },
  },
  {
    id: 'm34_compact_eco',
    label: 'M3.4 Compact Signature — Eco (Multi-Rate Sine · Linear)',
    spec: {
      ...BASE_SPEC,
      id: 'm34_compact_eco',
      modulationEnabled: true,
      modulationMode: 'multiRateSine',
      modDepthMs: 0.38,
      modRateHz: 0.4,
      modRateSpread: 0.25,
      modPhaseMode: 'quadrature',
      modSeed: 3403,
      modInterpolation: 'linear',
    },
  },
  {
    id: 'm34_compact_selective_2line',
    label: 'M3.4 Compact Signature — Selective 2 Longest Lines (Cubic)',
    spec: {
      ...BASE_SPEC,
      id: 'm34_compact_selective_2line',
      modulationEnabled: true,
      modulationMode: 'multiRateSine',
      modDepthMs: 0.5,
      perLineDepthMs: [0, 0, 0.5, 0.5],
      modRateHz: 0.44,
      modRateSpread: 0.25,
      modPhaseMode: 'quadrature',
      modSeed: 3404,
      modInterpolation: 'cubic',
    },
  },
];

const staticEns = captureLtvEnsembleImpulseResponses(BASE_SPEC, {
  ensembleSize: 1,
  captureDurationSec: 2.0,
});

const evaluatedVariants = variants.map((v) => {
  const vg = generateFdnCandidateVisualGraph(v.spec, { includeLimiter: false });
  const comp = compileVisualGraph(vg.nodes, vg.edges, {}, {
    sampleRate: SAMPLE_RATE,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const exec = createCausalExecutor();
  exec.prepare(comp.ir!, { enableParamSmoothing: false });
  const memStats = exec.getMemoryStats();
  exec.dispose();

  const layout = resolveStereoFdnLayout(
    {
      dimension: 4,
      minDelayMs: v.spec.minDelayMs,
      maxDelayMs: v.spec.maxDelayMs,
      delayStrategy: v.spec.delayStrategy,
      matrixFamily: v.spec.matrixFamily,
      modulationEnabled: v.spec.modulationEnabled,
      modulationMode: v.spec.modulationMode,
      modDepthMs: v.spec.modDepthMs,
      perLineDepthMs: v.spec.perLineDepthMs,
      modRateHz: v.spec.modRateHz,
      modRateSpread: v.spec.modRateSpread,
      modPhaseMode: v.spec.modPhaseMode,
      modSeed: v.spec.modSeed,
      modInterpolation: v.spec.modInterpolation,
      modSmoothCurve: v.spec.modSmoothCurve,
    },
    SAMPLE_RATE,
    'compact',
  );

  const ens =
    v.id === 'm33_static_baseline'
      ? staticEns
      : captureLtvEnsembleImpulseResponses(v.spec, {
          ensembleSize: 4,
          captureDurationSec: 2.0,
          staticRefPersistence: staticEns.spectralPersistence,
        });

  const tone = runSustainedTonePitchBattery(v.spec, {
    frequenciesHz: [220, 440, 1000, 2000],
    durationSec: 1.05,
    warmupSec: 0.35,
    compareWithStatic: true,
  });

  const modPlan = layout.modulationPlan;
  const resources = estimateModulationResources(modPlan, 'compact');

  return {
    id: v.id,
    label: v.label,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    systemClass: ens.systemClass,
    delayBufferBytes: memStats.delayBufferBytes,
    delayBufferKiB: Number((memStats.delayBufferBytes / 1024).toFixed(2)),
    totalTypedArrayBytes: memStats.totalTypedArrayBytes,
    totalTypedArrayKiB: Number((memStats.totalTypedArrayBytes / 1024).toFixed(2)),
    within32KiBDelayBudget: memStats.delayBufferBytes <= 32 * 1024,
    modulationHeadroomBytes: resources.headroomBytes,
    modulationStateBytes: resources.modulatorStateBytes + resources.interpolatorStateBytes,
    modulationTotalFlopsPerSample: resources.opsPerSample.totalModulationFlops,
    broadbandT30Sec: ens.t30Stats.mean,
    t30StdSec: ens.t30Stats.std,
    mixingTimeMs: ens.mixingTimeMsStats.mean,
    stereoMeanCorr: ens.stereoMotion.meanCorrelation,
    stereoCorrStd: ens.stereoMotion.correlationStd,
    periodicityIndex: ens.periodicityStats.mean,
    spectralPersistenceDb: ens.spectralPersistence.spectralPeakPersistenceDb,
    persistenceReductionVsStaticDb: ens.spectralPersistence.persistenceReductionVsStaticDb,
    peakPitchCents: Number(modPlan.estimatedPeakPitchCents.toFixed(4)),
    pitchRegime: classifyPitchRegime(modPlan.estimatedPeakPitchCents),
    meanExcessSidebandDb: tone.meanExcessSidebandDb,
    stereoWorstMonoDropDb: ens.stereoMotion.worstMonoDropDb,
    freezePolicy: modPlan.freezePolicy,
    nonFiniteCount: ens.totalNonFinite,
  };
});

const report = {
  milestone: 'M3.4',
  report: 'compact_signature_refinement',
  provenance,
  memoryTargetKiB: 32,
  listeningQualificationStatus: 'LISTENING_QUALIFICATION_PENDING',
  variants: evaluatedVariants,
  recommendedPrimaryCandidate: 'm34_compact_organic',
  recommendedAperiodicAlternative: 'm34_compact_drift',
  recommendedUltraLowCpuAlternative: 'm34_compact_eco',
};

fs.writeFileSync(
  path.join(REPORTS_DIR, 'm3_4_compact_signature_refinement.json'),
  `${JSON.stringify(report, null, 2)}\n`,
  'utf8',
);
console.log('[M3.4] Wrote m3_4_compact_signature_refinement.json');

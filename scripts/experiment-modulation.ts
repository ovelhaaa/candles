/**
 * Candles M3.4 — Comprehensive Modulation Experiments
 *
 * Generates:
 *   1. reports/m3_4_modulation_sweep.json
 *   2. reports/m3_4_pitch_sideband_analysis.json
 *   3. reports/m3_4_rt60_under_modulation.json
 *   4. reports/m3_4_modulation_placement_study.json
 *   5. reports/m3_4_selective_line_modulation.json
 *   6. reports/m3_4_stereo_motion_analysis.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import {
  auditModAllpassPrimitive,
  captureLtvEnsembleImpulseResponses,
  classifyPitchRegime,
  runModulatedEnsembleCalibration,
  runSustainedTonePitchBattery,
} from '../src/dsp/modulation';
import { FdnDesignerSpec } from '../src/dsp/fdn/designer/fdnDesigner';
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

function writeReport(filename: string, data: unknown) {
  const fullPath = path.join(REPORTS_DIR, filename);
  fs.writeFileSync(fullPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  console.log(`[M3.4] Wrote ${filename}`);
}

function computeModulationParetoFront(
  items: Array<{ id: string; spectralPersistenceDb: number; pitchCents: number; t30DriftPct: number }>,
): string[] {
  return items
    .filter(
      (a) =>
        !items.some(
          (b) =>
            b.id !== a.id &&
            b.spectralPersistenceDb <= a.spectralPersistenceDb &&
            b.pitchCents <= a.pitchCents &&
            b.t30DriftPct <= a.t30DriftPct &&
            (b.spectralPersistenceDb < a.spectralPersistenceDb ||
              b.pitchCents < a.pitchCents ||
              b.t30DriftPct < a.t30DriftPct),
        ),
    )
    .map((x) => x.id);
}

const SAMPLE_RATE = 48000;
const provenance = { ...getProvenance(), timestampIso: new Date().toISOString(), sampleRate: SAMPLE_RATE };

const COMPACT_BASE: FdnDesignerSpec = {
  id: 'compact_sig_m33_base',
  label: 'Compact Signature M3.3 Base (FDN-4 Hadamard)',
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

const staticBase = captureLtvEnsembleImpulseResponses(COMPACT_BASE, {
  ensembleSize: 1,
  captureDurationSec: 1.8,
});

// ---------------------------------------------------------------------------
// 1. Modulation Sweep & 3-Objective Pareto Front
// ---------------------------------------------------------------------------
interface SweepConfig {
  id: string;
  mode: 'none' | 'sine' | 'multiRateSine' | 'smoothRandom';
  depthMs: number;
  rateHz: number;
  interp: 'linear' | 'cubic';
  phaseMode: 'quadrature' | 'uniformSpread' | 'independentSeeded';
}

const sweepConfigs: SweepConfig[] = [
  { id: 'static_ref', mode: 'none', depthMs: 0.0, rateHz: 0.45, interp: 'cubic', phaseMode: 'quadrature' },
  { id: 'sine_020ms_035hz_cub', mode: 'sine', depthMs: 0.2, rateHz: 0.35, interp: 'cubic', phaseMode: 'quadrature' },
  { id: 'multi_030ms_040hz_cub', mode: 'multiRateSine', depthMs: 0.3, rateHz: 0.4, interp: 'cubic', phaseMode: 'quadrature' },
  { id: 'multi_045ms_045hz_cub', mode: 'multiRateSine', depthMs: 0.45, rateHz: 0.45, interp: 'cubic', phaseMode: 'quadrature' },
  { id: 'multi_045ms_045hz_lin', mode: 'multiRateSine', depthMs: 0.45, rateHz: 0.45, interp: 'linear', phaseMode: 'quadrature' },
  { id: 'multi_070ms_060hz_cub', mode: 'multiRateSine', depthMs: 0.7, rateHz: 0.6, interp: 'cubic', phaseMode: 'quadrature' },
  { id: 'multi_110ms_075hz_cub', mode: 'multiRateSine', depthMs: 1.1, rateHz: 0.75, interp: 'cubic', phaseMode: 'quadrature' },
  { id: 'multi_180ms_090hz_cub', mode: 'multiRateSine', depthMs: 1.8, rateHz: 0.9, interp: 'cubic', phaseMode: 'quadrature' },
  { id: 'smooth_035ms_045hz_cub', mode: 'smoothRandom', depthMs: 0.35, rateHz: 0.45, interp: 'cubic', phaseMode: 'independentSeeded' },
  { id: 'smooth_055ms_055hz_cub', mode: 'smoothRandom', depthMs: 0.55, rateHz: 0.55, interp: 'cubic', phaseMode: 'independentSeeded' },
  { id: 'smooth_055ms_055hz_lin', mode: 'smoothRandom', depthMs: 0.55, rateHz: 0.55, interp: 'linear', phaseMode: 'independentSeeded' },
  { id: 'smooth_090ms_070hz_cub', mode: 'smoothRandom', depthMs: 0.9, rateHz: 0.7, interp: 'cubic', phaseMode: 'independentSeeded' },
];

const sweepRows = sweepConfigs.map((cfg) => {
  const spec: FdnDesignerSpec = {
    ...COMPACT_BASE,
    id: cfg.id,
    modulationEnabled: cfg.mode !== 'none' && cfg.depthMs > 0,
    modulationMode: cfg.mode,
    modDepthMs: cfg.depthMs,
    modRateHz: cfg.rateHz,
    modInterpolation: cfg.interp,
    modPhaseMode: cfg.phaseMode,
  };
  const ens = captureLtvEnsembleImpulseResponses(spec, {
    ensembleSize: cfg.mode === 'none' ? 1 : 3,
    captureDurationSec: 1.8,
    staticRefPersistence: staticBase.spectralPersistence,
  });
  const tone = runSustainedTonePitchBattery(spec, {
    frequenciesHz: [440, 1000],
    durationSec: 1.0,
    warmupSec: 0.35,
    compareWithStatic: true,
  });
  const layout = resolveStereoFdnLayout(
    {
      dimension: 4,
      minDelayMs: spec.minDelayMs,
      maxDelayMs: spec.maxDelayMs,
      delayStrategy: spec.delayStrategy,
      matrixFamily: spec.matrixFamily,
      modulationEnabled: spec.modulationEnabled,
      modulationMode: spec.modulationMode,
      modDepthMs: spec.modDepthMs,
      modRateHz: spec.modRateHz,
      modRateSpread: spec.modRateSpread,
      modPhaseMode: spec.modPhaseMode,
      modSeed: 3401,
      modInterpolation: spec.modInterpolation,
    },
    SAMPLE_RATE,
    'compact',
  );
  const peakCents = Number(layout.modulationPlan.estimatedPeakPitchCents.toFixed(4));
  return {
    id: cfg.id,
    mode: cfg.mode,
    depthMs: cfg.depthMs,
    rateHz: cfg.rateHz,
    interpolator: cfg.interp,
    broadbandT30Sec: ens.t30Stats.mean,
    t30StdSec: ens.t30Stats.std,
    mixingTimeMs: ens.mixingTimeMsStats.mean,
    meanStereoCorr: ens.stereoMotion.meanCorrelation,
    periodicityIndex: ens.periodicityStats.mean,
    spectralPersistenceDb: ens.spectralPersistence.spectralPeakPersistenceDb,
    persistenceReductionVsStaticDb: ens.spectralPersistence.persistenceReductionVsStaticDb,
    peakPitchCents: peakCents,
    pitchRegime: classifyPitchRegime(peakCents),
    meanExcessSidebandDb: tone.meanExcessSidebandDb,
    maxExcessSidebandDb: tone.maxExcessSidebandDb,
    stereoCorrStd: ens.stereoMotion.correlationStd,
    worstMonoDropDb: ens.stereoMotion.worstMonoDropDb,
    nonFiniteCount: ens.totalNonFinite,
  };
});

const paretoIds = computeModulationParetoFront(
  sweepRows.map((r) => ({
    id: r.id,
    spectralPersistenceDb: r.spectralPersistenceDb ?? 99,
    pitchCents: r.peakPitchCents,
    t30DriftPct:
      r.broadbandT30Sec !== null && staticBase.t30Stats.mean !== null
        ? Math.abs(((r.broadbandT30Sec - staticBase.t30Stats.mean) / staticBase.t30Stats.mean) * 100)
        : 99,
  })),
);

writeReport('m3_4_modulation_sweep.json', {
  milestone: 'M3.4',
  report: 'modulation_sweep',
  provenance,
  candidatesEvaluated: sweepRows.length,
  paretoOptimalIds: paretoIds,
  candidates: sweepRows.map((r) => ({ ...r, isParetoOptimal: paretoIds.includes(r.id) })),
});

// ---------------------------------------------------------------------------
// 2. Pitch Deviation & Sideband Analysis Across Regimes
// ---------------------------------------------------------------------------
const pitchRegimeSpecs = [
  { label: 'Static (0 ms)', mode: 'none' as const, depthMs: 0.0, rateHz: 0.45 },
  { label: 'Subtle (0.25 ms @ 0.35 Hz)', mode: 'multiRateSine' as const, depthMs: 0.25, rateHz: 0.35 },
  { label: 'Organic Sine (0.45 ms @ 0.45 Hz)', mode: 'multiRateSine' as const, depthMs: 0.45, rateHz: 0.45 },
  { label: 'Organic Drift (0.55 ms @ 0.55 Hz)', mode: 'smoothRandom' as const, depthMs: 0.55, rateHz: 0.55 },
  { label: 'Lush (0.95 ms @ 0.65 Hz)', mode: 'multiRateSine' as const, depthMs: 0.95, rateHz: 0.65 },
  { label: 'Creative Chorus (1.80 ms @ 0.90 Hz)', mode: 'multiRateSine' as const, depthMs: 1.8, rateHz: 0.9 },
];

const pitchBatteryReport = pitchRegimeSpecs.map((item) => {
  const spec: FdnDesignerSpec = {
    ...COMPACT_BASE,
    modulationEnabled: item.mode !== 'none',
    modulationMode: item.mode,
    modDepthMs: item.depthMs,
    modRateHz: item.rateHz,
    modInterpolation: 'cubic',
  };
  const layout = resolveStereoFdnLayout(
    {
      dimension: 4,
      minDelayMs: spec.minDelayMs,
      maxDelayMs: spec.maxDelayMs,
      delayStrategy: spec.delayStrategy,
      matrixFamily: spec.matrixFamily,
      modulationEnabled: spec.modulationEnabled,
      modulationMode: spec.modulationMode,
      modDepthMs: spec.modDepthMs,
      modRateHz: spec.modRateHz,
      modRateSpread: 0.25,
      modPhaseMode: 'quadrature',
      modSeed: 3401,
      modInterpolation: 'cubic',
    },
    SAMPLE_RATE,
    'compact',
  );
  const peakCents = Number(layout.modulationPlan.estimatedPeakPitchCents.toFixed(4));
  const battery = runSustainedTonePitchBattery(spec, {
    frequenciesHz: [220, 440, 1000, 2000],
    durationSec: 1.15,
    warmupSec: 0.35,
    compareWithStatic: true,
  });
  return {
    label: item.label,
    mode: item.mode,
    depthMs: item.depthMs,
    rateHz: item.rateHz,
    analyticalPeakPitchCents: peakCents,
    analyticalRmsVelocity: Number(layout.modulationPlan.estimatedRmsVelocity.toFixed(7)),
    analyticalRegime: classifyPitchRegime(peakCents),
    meanExcessSidebandDb: battery.meanExcessSidebandDb,
    maxExcessSidebandDb: battery.maxExcessSidebandDb,
    perFrequency: battery.entries,
  };
});

writeReport('m3_4_pitch_sideband_analysis.json', {
  milestone: 'M3.4',
  report: 'pitch_sideband_analysis',
  provenance,
  testFrequenciesHz: [220, 440, 1000, 2000],
  regimes: pitchBatteryReport,
});

// ---------------------------------------------------------------------------
// 3. RT60 Under Modulation & Modulated Ensemble Calibration
// ---------------------------------------------------------------------------
const rt60Cases = [
  { id: 'static_3band', label: 'Static 3-Band Reference', mode: 'none' as const, depthMs: 0, interp: 'cubic' as const },
  { id: 'mod_linear_045ms', label: 'Modulated Linear (0.45 ms)', mode: 'multiRateSine' as const, depthMs: 0.45, interp: 'linear' as const },
  { id: 'mod_cubic_045ms', label: 'Modulated Cubic (0.45 ms)', mode: 'multiRateSine' as const, depthMs: 0.45, interp: 'cubic' as const },
  { id: 'mod_smooth_055ms', label: 'Modulated SmoothRandom Cubic (0.55 ms)', mode: 'smoothRandom' as const, depthMs: 0.55, interp: 'cubic' as const },
];

const rt60Results = rt60Cases.map((tc) => {
  const spec: FdnDesignerSpec = {
    ...COMPACT_BASE,
    modulationEnabled: tc.mode !== 'none',
    modulationMode: tc.mode,
    modDepthMs: tc.depthMs,
    modRateHz: 0.45,
    modInterpolation: tc.interp,
  };
  const ens = captureLtvEnsembleImpulseResponses(spec, {
    ensembleSize: tc.mode === 'none' ? 1 : 4,
    captureDurationSec: 2.2,
  });
  return {
    id: tc.id,
    label: tc.label,
    mode: tc.mode,
    interpolator: tc.interp,
    depthMs: tc.depthMs,
    broadbandT30MeanSec: ens.t30Stats.mean,
    broadbandT30StdSec: ens.t30Stats.std,
    octaveBandsSec: Object.fromEntries(
      Object.entries(ens.bandT30Stats).map(([k, v]) => [k, { mean: v.mean, std: v.std, validCount: v.validCount }]),
    ),
  };
});

// Run bounded MODULATED_ENSEMBLE_CALIBRATION on Cubic Organic candidate
const modCalTarget: FdnDesignerSpec = {
  ...COMPACT_BASE,
  modulationEnabled: true,
  modulationMode: 'multiRateSine',
  modDepthMs: 0.45,
  modRateHz: 0.45,
  modInterpolation: 'cubic',
};
const modCalResult = runModulatedEnsembleCalibration(modCalTarget, { ensembleSize: 3, maxIterations: 3 });

writeReport('m3_4_rt60_under_modulation.json', {
  milestone: 'M3.4',
  report: 'rt60_under_modulation',
  provenance,
  targetBroadbandRt60Sec: COMPACT_BASE.rt60Sec,
  targetHfDecayRatio: COMPACT_BASE.hfDecayRatio,
  targetLfDecayRatio: COMPACT_BASE.lfDecayRatio,
  comparison: rt60Results,
  modulatedEnsembleCalibration: modCalResult,
  honestyNote:
    'Calibration never applies expansive feedback gain > 1 to compensate interpolator HF attenuation; passive bounds are strictly enforced at every iteration.',
});

// ---------------------------------------------------------------------------
// 4. Modulation Placement Study (Input-Only vs Tank-Only vs Combined + modAllpass Audit)
// ---------------------------------------------------------------------------
const modAllpassAudit = auditModAllpassPrimitive(SAMPLE_RATE);
const placementModes = [
  { id: 'static_none', label: 'No Modulation (Static FDN)', inputDiffuser: true, modTank: false },
  { id: 'tank_only_no_diffuser', label: 'Tank Modulation Only (No Input Diffuser)', inputDiffuser: false, modTank: true },
  { id: 'tank_plus_input_diffuser', label: 'Static Input Diffuser + Modulated FDN Tank', inputDiffuser: true, modTank: true },
];

const placementResults = placementModes.map((pm) => {
  const spec: FdnDesignerSpec = {
    ...COMPACT_BASE,
    inputDiffuser: pm.inputDiffuser
      ? { enabled: true, stages: 4, minDelayMs: 1.8, maxDelayMs: 6.2, gain: 0.62 }
      : undefined,
    modulationEnabled: pm.modTank,
    modulationMode: pm.modTank ? 'multiRateSine' : 'none',
    modDepthMs: pm.modTank ? 0.45 : 0,
    modRateHz: 0.45,
    modInterpolation: 'cubic',
  };
  const ens = captureLtvEnsembleImpulseResponses(spec, {
    ensembleSize: pm.modTank ? 3 : 1,
    captureDurationSec: 1.8,
    staticRefPersistence: staticBase.spectralPersistence,
  });
  return {
    id: pm.id,
    label: pm.label,
    broadbandT30Sec: ens.t30Stats.mean,
    mixingTimeMs: ens.mixingTimeMsStats.mean,
    meanStereoCorr: ens.stereoMotion.meanCorrelation,
    periodicityIndex: ens.periodicityStats.mean,
    spectralPersistenceDb: ens.spectralPersistence.spectralPeakPersistenceDb,
    persistenceReductionVsStaticDb: ens.spectralPersistence.persistenceReductionVsStaticDb,
  };
});

writeReport('m3_4_modulation_placement_study.json', {
  milestone: 'M3.4',
  report: 'modulation_placement_study',
  provenance,
  placements: placementResults,
  modAllpassPrimitiveAudit: modAllpassAudit,
});

// ---------------------------------------------------------------------------
// 5. Selective Per-Line Modulation Study (4-line FDN subsets)
// ---------------------------------------------------------------------------
const selectivePatterns: Array<{ id: string; label: string; perLineDepthMs: number[] }> = [
  { id: 'all_zero', label: '0/4 Lines (Static)', perLineDepthMs: [0, 0, 0, 0] },
  { id: 'longest_2_lines', label: '2/4 Longest Lines Only', perLineDepthMs: [0, 0, 0.55, 0.55] },
  { id: 'shortest_2_lines', label: '2/4 Shortest Lines Only', perLineDepthMs: [0.55, 0.55, 0, 0] },
  { id: 'alternating_2_lines', label: '2/4 Alternating Lines (0, 2)', perLineDepthMs: [0.55, 0, 0.55, 0] },
  { id: 'tapered_all_4', label: '4/4 Tapered Depth (0.25..0.60 ms)', perLineDepthMs: [0.25, 0.35, 0.48, 0.6] },
  { id: 'uniform_all_4', label: '4/4 Uniform Depth (0.45 ms)', perLineDepthMs: [0.45, 0.45, 0.45, 0.45] },
];

const selectiveResults = selectivePatterns.map((pat) => {
  const anyActive = pat.perLineDepthMs.some((d) => d > 0);
  const spec: FdnDesignerSpec = {
    ...COMPACT_BASE,
    modulationEnabled: anyActive,
    modulationMode: anyActive ? 'multiRateSine' : 'none',
    modDepthMs: anyActive ? Math.max(...pat.perLineDepthMs) : 0,
    perLineDepthMs: pat.perLineDepthMs,
    modRateHz: 0.45,
    modInterpolation: 'cubic',
  };
  const ens = captureLtvEnsembleImpulseResponses(spec, {
    ensembleSize: anyActive ? 3 : 1,
    captureDurationSec: 1.7,
    staticRefPersistence: staticBase.spectralPersistence,
  });
  const tone = runSustainedTonePitchBattery(spec, {
    frequenciesHz: [440, 1000],
    durationSec: 1.0,
    warmupSec: 0.35,
    compareWithStatic: true,
  });
  return {
    id: pat.id,
    label: pat.label,
    perLineDepthMs: pat.perLineDepthMs,
    modulatedLineCount: pat.perLineDepthMs.filter((d) => d > 0).length,
    broadbandT30Sec: ens.t30Stats.mean,
    periodicityIndex: ens.periodicityStats.mean,
    spectralPersistenceDb: ens.spectralPersistence.spectralPeakPersistenceDb,
    persistenceReductionVsStaticDb: ens.spectralPersistence.persistenceReductionVsStaticDb,
    meanExcessSidebandDb: tone.meanExcessSidebandDb,
    meanStereoCorr: ens.stereoMotion.meanCorrelation,
  };
});

writeReport('m3_4_selective_line_modulation.json', {
  milestone: 'M3.4',
  report: 'selective_line_modulation',
  provenance,
  patterns: selectiveResults,
});

// ---------------------------------------------------------------------------
// 6. Stereo Motion, Phase Distribution & Mono Compatibility Analysis
// ---------------------------------------------------------------------------
const phaseModesToTest = [
  { id: 'static', label: 'Static Reference', mode: 'none' as const, phaseMode: 'quadrature' as const, depthMs: 0 },
  { id: 'quadrature_045', label: 'Quadrature (0.45 ms)', mode: 'multiRateSine' as const, phaseMode: 'quadrature' as const, depthMs: 0.45 },
  { id: 'uniform_045', label: 'Uniform Spread (0.45 ms)', mode: 'multiRateSine' as const, phaseMode: 'uniformSpread' as const, depthMs: 0.45 },
  { id: 'alternating_045', label: 'Alternating 0/π (0.45 ms)', mode: 'multiRateSine' as const, phaseMode: 'alternating' as const, depthMs: 0.45 },
  { id: 'independent_smooth_055', label: 'Independent Seeded SmoothRandom (0.55 ms)', mode: 'smoothRandom' as const, phaseMode: 'independentSeeded' as const, depthMs: 0.55 },
  { id: 'creative_quad_160', label: 'Creative Quadrature (1.60 ms)', mode: 'multiRateSine' as const, phaseMode: 'quadrature' as const, depthMs: 1.6 },
];

const stereoMotionResults = phaseModesToTest.map((pm) => {
  const spec: FdnDesignerSpec = {
    ...COMPACT_BASE,
    modulationEnabled: pm.mode !== 'none',
    modulationMode: pm.mode,
    modDepthMs: pm.depthMs,
    modRateHz: 0.5,
    modPhaseMode: pm.phaseMode,
    modInterpolation: 'cubic',
  };
  const ens = captureLtvEnsembleImpulseResponses(spec, {
    ensembleSize: pm.mode === 'none' ? 1 : 3,
    captureDurationSec: 1.8,
  });
  return {
    id: pm.id,
    label: pm.label,
    mode: pm.mode,
    phaseMode: pm.phaseMode,
    depthMs: pm.depthMs,
    meanStereoCorr: ens.stereoMotion.meanCorrelation,
    stereoCorrStd: ens.stereoMotion.correlationStd,
    stereoMotion: ens.stereoMotion,
  };
});

writeReport('m3_4_stereo_motion_analysis.json', {
  milestone: 'M3.4',
  report: 'stereo_motion_analysis',
  provenance,
  cases: stereoMotionResults,
});

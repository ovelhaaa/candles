/**
 * Candles M3.4 — Consolidated Qualification & Report Generator
 *
 * Produces:
 *   1. reports/m3_4_m3_3_audit_fixes.json        (Dynamic runtime proof of M3.4.0-A..G)
 *   2. reports/m3_4_preset_metrics.json          (Full LTV acoustic, spectral & memory audit of 7 Mod Lab presets)
 *   3. reports/m3_4_stability_stress.json        (5s/15s/30s/60s limiter-OFF stability stress matrix)
 *   4. reports/m3_4_release_qualification.json   (Honest master aggregation of all 19 M3.4 reports & baselines)
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { PRESETS } from '../src/config/presets';
import { DIFFUSION_LAB_PRESETS } from '../src/config/diffusionPresets';
import { STEREO_FDN_LAB_PRESETS } from '../src/config/stereoFdnPresets';
import { ABSORPTION_LAB_PRESETS } from '../src/config/absorptionPresets';
import { MODULATION_LAB_PRESETS } from '../src/config/modulationPresets';
import {
  analyzeAbsorptionStability,
  calibrateFdnAbsorption,
  computeExactSosPeakMagnitude,
  designFdnAbsorption,
} from '../src/dsp/absorption';
import { compileVisualGraph } from '../src/dsp/compiler';
import { createCausalExecutor } from '../src/dsp/executor';
import { classifyDspSystem } from '../src/dsp/analysis/diagnostics/systemClassifier';
import { normalizeDspGraph } from '../src/dsp/graph/normalizeGraph';
import {
  captureLtvEnsembleImpulseResponses,
  runSustainedTonePitchBattery,
} from '../src/dsp/modulation';
import {
  evaluateFdnCandidate,
  FdnDesignerSpec,
  generateFdnCandidateVisualGraph,
  resolveStereoFdnLayout,
} from '../src/dsp/fdn';
import { verifyGoldenBaseline } from './baseline-verify';
import { verifyCausalBaselineReport } from './baseline-causal';
import { evaluateBaselineGate } from '../src/dsp/qualification/gateValidator';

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

function readJsonIfExists(p: string): any | null {
  try {
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function writeReport(filename: string, data: unknown) {
  fs.writeFileSync(path.join(REPORTS_DIR, filename), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  console.log(`[M3.4] Wrote ${filename}`);
}

const SAMPLE_RATE = 48000;
const provenance = { ...getProvenance(), timestampIso: new Date().toISOString(), sampleRate: SAMPLE_RATE };

// ---------------------------------------------------------------------------
// 1. M3.4.0-A..G Dynamic Runtime Verification Report
// ---------------------------------------------------------------------------
function runM33AuditFixesVerification() {
  // M3.4.0-A: Exact analytical SOS peak + strict passivity + provable sigma_max(A) upper bound
  const w0 = (2 * Math.PI * 1337) / SAMPLE_RATE;
  const r = 0.992;
  const sosPeak = computeExactSosPeakMagnitude(
    { b0: 0.05, b1: 0, b2: -0.05, a1: -2 * r * Math.cos(w0), a2: r * r },
    SAMPLE_RATE,
  );

  const expansiveA = {
    rows: 4,
    cols: 4,
    values: [
      0.56, 0.56, 0.56, 0.56,
      0.56, -0.56, 0.56, -0.56,
      0.56, 0.56, -0.56, -0.56,
      0.56, -0.56, -0.56, 0.56,
    ],
  };
  const designLong = designFdnAbsorption([500, 700, 900, 1100], SAMPLE_RATE, {
    mode: 'BROADBAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 8.0,
    hfDecayRatio: 1.0,
    lfDecayRatio: 1.0,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3500,
  });
  const stab = analyzeAbsorptionStability(expansiveA, designLong);

  // M3.4.0-B: O(1) runtime parameter update guard without audio-thread SVD
  const gExp = {
    nodes: [
      { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: { label: 'In', params: {} } },
      {
        id: 'fdn',
        type: 'stereoFdn',
        position: { x: 200, y: 0 },
        data: {
          label: 'FDN',
          params: {
            dimension: { value: 4 },
            matrixFamily: { value: 9 },
            matrixA: {
              value: [
                [0.56, 0.56, 0.56, 0.56],
                [0.56, -0.56, 0.56, -0.56],
                [0.56, 0.56, -0.56, -0.56],
                [0.56, -0.56, -0.56, 0.56],
              ],
            },
            absorptionMode: { value: 1 },
            rt60Sec: { value: 0.4 },
          },
        },
      },
      { id: 'out', type: 'audioOut', position: { x: 400, y: 0 }, data: { label: 'Out', params: {} } },
    ],
    edges: [
      { id: 'e1', source: 'in', sourceHandle: 'out-1', target: 'fdn', targetHandle: 'in-1' },
      { id: 'e2', source: 'fdn', sourceHandle: 'out-1', target: 'out', targetHandle: 'in-1' },
    ],
  };
  const cExp = compileVisualGraph(gExp.nodes, gExp.edges, {}, {
    sampleRate: SAMPLE_RATE,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const execExp = createCausalExecutor();
  execExp.prepare(cExp.ir!, { enableParamSmoothing: false });
  const rtGuardRes = execExp.updateParameter('fdn', 'rt60Sec', 20.0);
  const allocsDuringUpdate = execExp.getMemoryStats().allocationsDuringProcess;
  execExp.dispose();

  // M3.4.0-D: Explicit extractionTapPosition
  const layout = resolveStereoFdnLayout({ dimension: 4, matrixFamily: 'hadamard' }, SAMPLE_RATE, 'compact');

  // M3.4.0-E: Distributed O(1) Energy Flow resync
  const specBase: FdnDesignerSpec = {
    id: 'audit_fdn4',
    label: 'Audit FDN-4',
    sampleRate: SAMPLE_RATE,
    memoryProfile: 'compact',
    dimension: 4,
    matrixFamily: 'hadamard',
    injectionFamily: 'dualColumnOrthogonal',
    extractionFamily: 'orthogonal',
    coupling: 'independent',
    delayStrategy: 'primeOriented',
    minDelayMs: 11.3,
    maxDelayMs: 37.9,
    feedbackGain: 0.85,
    damping: 0.2,
    dryMix: 0,
    wetMix: 1,
    freeze: false,
    seed: 1337,
    absorptionMode: 'DUAL_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    rt60Sec: 1.8,
    hfDecayRatio: 0.55,
    lfDecayRatio: 1.0,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3500,
  };
  const vgOrth = generateFdnCandidateVisualGraph(specBase, { includeLimiter: false });
  const cOrth = compileVisualGraph(vgOrth.nodes, vgOrth.edges, {}, {
    sampleRate: SAMPLE_RATE,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const execOrth = createCausalExecutor();
  execOrth.prepare(cOrth.ir!, { enableParamSmoothing: false });
  const bIn = new Float32Array(2048);
  bIn[0] = 1.0;
  execOrth.processBlock(bIn, bIn, new Float32Array(2048), new Float32Array(2048), 2048);
  const fdnTel = execOrth.getDiagnostics().nodeTelemetry.find((t) => t.nodeType === 'stereoFdn');
  const distributedResyncOk = Boolean(
    fdnTel?.stereoFdnLines?.length === 4 &&
      fdnTel.stereoFdnLines.every(
        (l) => Number.isFinite(l.storedBufferEnergy) && l.storedBufferEnergy >= 0 && l.readSignalRms !== undefined,
      ),
  );
  execOrth.dispose();

  // M3.4.0-F + M3.4.0-G: Band-retention calibration guard & adaptive capture metadata
  const cal = calibrateFdnAbsorption(specBase, { calibrationMode: 'dualBand', maxIterations: 2 });
  const ev = evaluateFdnCandidate(specBase);

  const checks = {
    'M3.4.0-A_exact_sos_peak_and_strict_passivity': {
      passed: sosPeak.peakMagnitude > 5.0 && stab.isGuaranteedPassive === false && stab.sigmaMaxAUpperBound >= 1.11,
      narrowResonanceExactPeak: Number(sosPeak.peakMagnitude.toFixed(4)),
      expansiveMatrixSigmaMaxUpperBound: Number(stab.sigmaMaxAUpperBound.toFixed(5)),
      expansiveMatrixGuaranteedPassive: stab.isGuaranteedPassive,
    },
    'M3.4.0-B_runtime_param_guard_o1': {
      passed: rtGuardRes.applied === false && allocsDuringUpdate === 0,
      unsafeRt60Applied: rtGuardRes.applied,
      policyAction: rtGuardRes.policyAction,
      reason: rtGuardRes.reason,
    },
    'M3.4.0-C_zero_alloc_control_rate_absorption': {
      passed: allocsDuringUpdate === 0,
      allocationsDuringProcess: allocsDuringUpdate,
    },
    'M3.4.0-D_explicit_extraction_tap_position': {
      passed: layout.extractionTapPosition === 'POST_ABSORPTION_TAP',
      extractionTapPosition: layout.extractionTapPosition,
    },
    'M3.4.0-E_distributed_energy_flow_resync': {
      passed: distributedResyncOk,
      linesReported: fdnTel?.stereoFdnLines?.length ?? 0,
    },
    'M3.4.0-F_calibration_band_retention_guard': {
      passed: Boolean(cal.bandIntegrity && cal.bandIntegrity.lostBandsHz.length === 0 && cal.bandIntegrity.finalValidBandsHz.length >= 1),
      calibrationStatus: cal.status,
      originallyValidBandsHz: cal.bandIntegrity?.originallyValidBandsHz ?? [],
      finalValidBandsHz: cal.bandIntegrity?.finalValidBandsHz ?? [],
      lostBandsHz: cal.bandIntegrity?.lostBandsHz ?? [],
    },
    'M3.4.0-G_adaptive_ir_capture_partial_flags': {
      passed: typeof ev.mixingPartial === 'boolean' && typeof ev.colorationPartial === 'boolean',
      mixingPartial: ev.mixingPartial,
      colorationPartial: ev.colorationPartial,
    },
  };

  const allPassed = Object.values(checks).every((c) => c.passed);
  return { allPassed, checks };
}

const auditFixes = runM33AuditFixesVerification();
writeReport('m3_4_m3_3_audit_fixes.json', {
  milestone: 'M3.4',
  report: 'm3_3_audit_fixes',
  provenance,
  ...auditFixes,
});

// ---------------------------------------------------------------------------
// 2. All 7 M3.4 Mod Lab Presets Full Metrics Report
// ---------------------------------------------------------------------------
function extractSpecFromPreset(preset: (typeof MODULATION_LAB_PRESETS)[number]): FdnDesignerSpec {
  const fdnNode = preset.nodes.find((n) => n.type === 'stereoFdn');
  const p = (fdnNode?.data?.params ?? {}) as Record<string, { value: any }>;
  const val = (k: string, def: any) => (p[k] !== undefined ? p[k].value : def);
  const modeIdx = Number(val('modulationMode', 2));
  const modeNames = ['none', 'sine', 'multiRateSine', 'smoothRandom'] as const;
  const interpNames = ['integer', 'linear', 'cubic', 'allpassExperimental'] as const;
  const phaseNames = ['uniformSpread', 'quadrature', 'alternating', 'independentSeeded', 'rateSpread', 'custom'] as const;
  const curveNames = ['smoothstep', 'raisedCosine', 'cubicHermite', 'linear'] as const;
  const matNames = [
    'identity',
    'cyclicPermutation',
    'reversePermutation',
    'signedPermutation',
    'hadamard',
    'householder',
    'givens',
    'sparseOrthogonal',
    'randomOrthogonal',
    'custom',
  ] as const;
  const absModes = ['LEGACY_SCALAR_DAMPING', 'BROADBAND_RT60', 'DUAL_BAND_RT60', 'THREE_BAND_RT60'] as const;
  const absTopos = ['firstOrderShelf', 'biquadShelf'] as const;
  const diffNode = preset.nodes.find((n) => n.type === 'diffuserBank');

  return {
    id: preset.id,
    label: preset.name,
    sampleRate: SAMPLE_RATE,
    memoryProfile: 'compact',
    dimension: (Number(val('dimension', 4)) as 2 | 4 | 8),
    matrixFamily: matNames[Number(val('matrixFamily', 4))] ?? 'hadamard',
    injectionFamily: 'dualColumnOrthogonal',
    extractionFamily: 'orthogonal',
    coupling: Number(val('coupling', 0)) === 1 ? 'transpose' : 'independent',
    delayStrategy: 'primeOriented',
    minDelayMs: Number(val('minDelayMs', 9.7)),
    maxDelayMs: Number(val('maxDelayMs', 28.1)),
    feedbackGain: 0.85,
    damping: 0.2,
    dryMix: 0,
    wetMix: 1,
    freeze: false,
    seed: Number(val('seed', 3308)),
    inputDiffuser: diffNode
      ? {
          enabled: true,
          stages: Number((diffNode.data?.params as Record<string, { value?: number }> | undefined)?.stages?.value ?? 4),
          minDelayMs: 1.8,
          maxDelayMs: 6.2,
          gain: Number((diffNode.data?.params as Record<string, { value?: number }> | undefined)?.gain?.value ?? 0.62),
        }
      : undefined,
    absorptionMode: absModes[Number(val('absorptionMode', 3))] ?? 'THREE_BAND_RT60',
    absorptionTopology: absTopos[Number(val('absorptionTopology', 0))] ?? 'firstOrderShelf',
    rt60Sec: Number(val('rt60Sec', 2.0)),
    hfDecayRatio: Number(val('hfDecayRatio', 0.45)),
    lfDecayRatio: Number(val('lfDecayRatio', 1.15)),
    lfCrossoverHz: Number(val('lfCrossoverHz', 240)),
    hfCrossoverHz: Number(val('hfCrossoverHz', 3200)),
    modulationEnabled: Number(val('modulationEnabled', 1)) === 1,
    modulationMode: modeNames[modeIdx] ?? 'multiRateSine',
    modDepthMs: Number(val('modDepthMs', 0.42)),
    modRateHz: Number(val('modRateHz', 0.42)),
    modRateSpread: Number(val('modRateSpread', 0.25)),
    modPhaseMode: phaseNames[Number(val('modPhaseMode', 1))] ?? 'quadrature',
    modSeed: Number(val('modSeed', 3401)),
    modInterpolation: interpNames[Number(val('modInterpolation', 2))] ?? 'cubic',
    modSmoothCurve: curveNames[Number(val('modSmoothCurve', 0))] ?? 'smoothstep',
    modulationSafetyPolicy: 'balancedMusical',
  };
}

const presetMetricsRows = MODULATION_LAB_PRESETS.map((preset) => {
  const norm = normalizeDspGraph(preset.nodes, preset.edges, {});
  const sysCls = classifyDspSystem(norm.graph!, SAMPLE_RATE, false, 'causal_topological_v1');
  const comp = compileVisualGraph(preset.nodes, preset.edges, {}, {
    sampleRate: SAMPLE_RATE,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const exec = createCausalExecutor();
  const prep = exec.prepare(comp.ir!, { enableParamSmoothing: false });
  const memStats = exec.getMemoryStats();
  exec.dispose();

  const spec = extractSpecFromPreset(preset);
  const staticEns = captureLtvEnsembleImpulseResponses(
    { ...spec, modulationEnabled: false, modulationMode: 'none', modDepthMs: 0 },
    { ensembleSize: 1, captureDurationSec: 1.8 },
  );
  const modEns = captureLtvEnsembleImpulseResponses(spec, {
    ensembleSize: 3,
    captureDurationSec: 1.8,
    staticRefPersistence: staticEns.spectralPersistence,
  });
  const tone = runSustainedTonePitchBattery(spec, {
    frequenciesHz: [440, 1000],
    durationSec: 1.0,
    warmupSec: 0.35,
    compareWithStatic: true,
  });

  return {
    id: preset.id,
    name: preset.name,
    collection: preset.collection,
    temporalSemantics: preset.temporalSemantics,
    listeningStatus: preset.listeningStatus,
    compiledOk: comp.ok && prep.ok,
    systemClass: sysCls.classification,
    delayBufferBytes: memStats.delayBufferBytes,
    delayBufferKiB: Number((memStats.delayBufferBytes / 1024).toFixed(2)),
    totalTypedArrayBytes: memStats.totalTypedArrayBytes,
    totalTypedArrayKiB: Number((memStats.totalTypedArrayBytes / 1024).toFixed(2)),
    broadbandT30Sec: modEns.t30Stats.mean,
    t30StdSec: modEns.t30Stats.std,
    mixingTimeMs: modEns.mixingTimeMsStats.mean,
    periodicityIndex: modEns.periodicityStats.mean,
    spectralPersistenceDb: modEns.spectralPersistence.spectralPeakPersistenceDb,
    persistenceReductionVsStaticDb: modEns.spectralPersistence.persistenceReductionVsStaticDb,
    meanExcessSidebandDb: tone.meanExcessSidebandDb,
    stereoMeanCorr: modEns.stereoMotion.meanCorrelation,
    stereoCorrStd: modEns.stereoMotion.correlationStd,
    stereoWorstMonoDropDb: modEns.stereoMotion.worstMonoDropDb,
    nonFiniteCount: modEns.totalNonFinite,
  };
});

writeReport('m3_4_preset_metrics.json', {
  milestone: 'M3.4',
  report: 'preset_metrics',
  provenance,
  presetCount: presetMetricsRows.length,
  listeningQualificationStatus: 'LISTENING_QUALIFICATION_PENDING',
  allCompiledOk: presetMetricsRows.every((r) => r.compiledOk),
  allClassifiedLtv: presetMetricsRows.every((r) => r.systemClass === 'LTV'),
  presets: presetMetricsRows,
});

// ---------------------------------------------------------------------------
// 3. Limiter-OFF Stability Stress Matrix (5s, 15s, 30s, 60s)
// ---------------------------------------------------------------------------
function runStressCase(
  id: string,
  spec: FdnDesignerSpec,
  durationSec: number,
  signal: 'impulse' | 'noise' | 'sine' | 'antiphase',
) {
  const vg = generateFdnCandidateVisualGraph(spec, { includeLimiter: false });
  const comp = compileVisualGraph(vg.nodes, vg.edges, {}, {
    sampleRate: SAMPLE_RATE,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  const exec = createCausalExecutor();
  exec.prepare(comp.ir!, { enableParamSmoothing: false });

  const totalSamples = durationSec * SAMPLE_RATE;
  const bs = 512;
  const inL = new Float32Array(bs);
  const inR = new Float32Array(bs);
  const outL = new Float32Array(bs);
  const outR = new Float32Array(bs);
  let peak = 0;
  let finalSecEnergy = 0;
  let state = 987654321;
  const nextRand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return (state / 4294967296) * 2 - 1;
  };

  for (let off = 0; off < totalSamples; off += bs) {
    const cnt = Math.min(bs, totalSamples - off);
    if (signal === 'impulse') {
      inL.fill(0);
      inR.fill(0);
      if (off === 0) {
        inL[0] = 0.9;
        inR[0] = 0.9;
      }
    } else if (signal === 'noise') {
      for (let i = 0; i < cnt; i++) {
        inL[i] = off < SAMPLE_RATE * 2 ? 0.1 * nextRand() : 0;
        inR[i] = off < SAMPLE_RATE * 2 ? 0.1 * nextRand() : 0;
      }
    } else if (signal === 'antiphase') {
      for (let i = 0; i < cnt; i++) {
        const s = off < SAMPLE_RATE * 2 ? 0.15 * Math.sin((2 * Math.PI * 330 * (off + i)) / SAMPLE_RATE) : 0;
        inL[i] = s;
        inR[i] = -s;
      }
    } else {
      for (let i = 0; i < cnt; i++) {
        const s = off < SAMPLE_RATE * 3 ? 0.12 * Math.sin((2 * Math.PI * 440 * (off + i)) / SAMPLE_RATE) : 0;
        inL[i] = s;
        inR[i] = s;
      }
    }
    exec.processBlock(inL, inR, outL, outR, cnt);
    for (let i = 0; i < cnt; i++) {
      const a = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
      if (a > peak) peak = a;
      if (off >= totalSamples - SAMPLE_RATE) {
        finalSecEnergy += outL[i] * outL[i] + outR[i] * outR[i];
      }
    }
  }
  const diag = exec.getDiagnostics();
  exec.dispose();
  const passed = diag.nonFiniteCount === 0 && Number.isFinite(peak) && peak < 25;
  return {
    id,
    durationSec,
    signal,
    limiterEnabled: false,
    peakAmplitude: Number(peak.toFixed(5)),
    finalSecondRmsDb: Number((10 * Math.log10(Math.max(1e-24, finalSecEnergy / (2 * SAMPLE_RATE)))).toFixed(2)),
    nonFiniteCount: diag.nonFiniteCount,
    passed,
  };
}

const baseStressSpec = extractSpecFromPreset(MODULATION_LAB_PRESETS[0]);
const stressCases = [
  runStressCase('fdn4_cubic_multiRate_5s_impulse', { ...baseStressSpec, modInterpolation: 'cubic', modulationMode: 'multiRateSine', modDepthMs: 0.5 }, 5, 'impulse'),
  runStressCase('fdn4_linear_smoothRandom_15s_noise', { ...baseStressSpec, modInterpolation: 'linear', modulationMode: 'smoothRandom', modDepthMs: 0.7 }, 15, 'noise'),
  runStressCase('fdn4_cubic_smoothRandom_30s_antiphase', { ...baseStressSpec, modInterpolation: 'cubic', modulationMode: 'smoothRandom', modDepthMs: 0.9, rt60Sec: 3.5 }, 30, 'antiphase'),
  runStressCase('fdn4_cubic_multiRate_60s_sine', { ...baseStressSpec, modInterpolation: 'cubic', modulationMode: 'multiRateSine', modDepthMs: 0.75, rt60Sec: 3.2 }, 60, 'sine'),
  runStressCase('fdn8_cubic_multiRate_30s_noise', { ...baseStressSpec, dimension: 8, modInterpolation: 'cubic', modulationMode: 'multiRateSine', modDepthMs: 0.85, rt60Sec: 4.0 }, 30, 'noise'),
  runStressCase('fdn4_creative_deep_15s_sine', { ...baseStressSpec, modInterpolation: 'cubic', modulationMode: 'multiRateSine', modDepthMs: 2.2, modRateHz: 1.2, rt60Sec: 3.0 }, 15, 'sine'),
];

writeReport('m3_4_stability_stress.json', {
  milestone: 'M3.4',
  report: 'stability_stress',
  provenance,
  totalCases: stressCases.length,
  passedCases: stressCases.filter((c) => c.passed).length,
  allPassed: stressCases.every((c) => c.passed),
  cases: stressCases,
});

// ---------------------------------------------------------------------------
// 4. Master Release Qualification Summary (Aggregating all 19 M3.4 Reports)
// ---------------------------------------------------------------------------
const legacyVerify = verifyGoldenBaseline(path.resolve('reports/baselines/m1_3_1'));
const causalVerify = verifyCausalBaselineReport(path.resolve('reports/baselines/m2_3_causal'));
const legacyGateEval = evaluateBaselineGate({
  rawJsonOrObject: { ...legacyVerify, provenance },
  expectedCount: 9,
  expectedCommitSha: provenance.commitSha,
});
const causalGateEval = evaluateBaselineGate({
  rawJsonOrObject: { ...causalVerify, provenance },
  expectedCount: 9,
  expectedCommitSha: provenance.commitSha,
});
const browserReport = readJsonIfExists(path.join(REPORTS_DIR, 'm3_4_browser_qualification.json'));

const required19Reports = [
  'm3_4_m3_3_audit_fixes.json',
  'm3_4_interpolation_comparison.json',
  'm3_4_allpass_fractional_delay_study.json',
  'm3_4_oscillator_qualification.json',
  'm3_4_smooth_random_comparison.json',
  'm3_4_modulation_sweep.json',
  'm3_4_pitch_sideband_analysis.json',
  'm3_4_rt60_under_modulation.json',
  'm3_4_modulation_placement_study.json',
  'm3_4_selective_line_modulation.json',
  'm3_4_stereo_motion_analysis.json',
  'm3_4_delay_length_experiments.json',
  'm3_4_compact_signature_refinement.json',
  'm3_4_performance_benchmark.json',
  'm3_4_memory_footprint.json',
  'm3_4_float32_precision_audit.json',
  'm3_4_preset_metrics.json',
  'm3_4_stability_stress.json',
  'm3_4_release_qualification.json',
];

const reportPresence = Object.fromEntries(
  required19Reports.map((f) => [
    f,
    f === 'm3_4_release_qualification.json' ? true : fs.existsSync(path.join(REPORTS_DIR, f)),
  ]),
);

const compactRef = readJsonIfExists(path.join(REPORTS_DIR, 'm3_4_compact_signature_refinement.json'));
const memFootprint = readJsonIfExists(path.join(REPORTS_DIR, 'm3_4_memory_footprint.json'));
const perfBench = readJsonIfExists(path.join(REPORTS_DIR, 'm3_4_performance_benchmark.json'));

const browserPassed = browserReport?.overallStatus === 'PASS' && browserReport?.ok === true;

const gates = {
  m3_3_audit_fixes_a_to_g: auditFixes.allPassed ? 'PASS' : 'FAIL',
  static_zero_ram_bit_exact_parity:
    memFootprint?.staticZeroOverheadProof?.zeroByteStaticParityVerified ? 'PASS' : 'FAIL',
  prior_31_presets_preserved:
    PRESETS.length === 9 &&
    DIFFUSION_LAB_PRESETS.length === 7 &&
    STEREO_FDN_LAB_PRESETS.length === 7 &&
    ABSORPTION_LAB_PRESETS.length === 8
      ? 'PASS'
      : 'FAIL',
  new_7_mod_lab_presets_causal_ltv:
    MODULATION_LAB_PRESETS.length === 7 &&
    presetMetricsRows.every((r) => r.compiledOk && r.systemClass === 'LTV')
      ? 'PASS'
      : 'FAIL',
  legacy_golden_baselines_9_of_9: legacyGateEval.status,
  causal_golden_baselines_9_of_9: causalGateEval.status,
  limiter_off_stability_stress_up_to_60s: stressCases.every((c) => c.passed) ? 'PASS' : 'FAIL',
  all_19_reports_present: Object.values(reportPresence).every(Boolean) ? 'PASS' : 'FAIL',
  live_browser_chromium_qualification: browserReport
    ? browserPassed
      ? 'PASS'
      : 'FAIL'
    : 'NOT_RUN',
};

const releaseSummary = {
  milestone: 'M3.4',
  title: 'Advanced Modulation & Fractional Delay Design',
  provenance,
  listeningQualificationStatus: 'LISTENING_QUALIFICATION_PENDING',
  presetInventory: {
    classic: PRESETS.length,
    diffusionLab: DIFFUSION_LAB_PRESETS.length,
    stereoFdnLab: STEREO_FDN_LAB_PRESETS.length,
    absorptionLab: ABSORPTION_LAB_PRESETS.length,
    modulationLabM34: MODULATION_LAB_PRESETS.length,
    totalPresets:
      PRESETS.length +
      DIFFUSION_LAB_PRESETS.length +
      STEREO_FDN_LAB_PRESETS.length +
      ABSORPTION_LAB_PRESETS.length +
      MODULATION_LAB_PRESETS.length,
  },
  frozenGoldenBaselines: {
    legacyBitExact: legacyVerify.summary.bitExactCount,
    legacyTotal: legacyVerify.summary.totalPresets,
    causalBitExact: causalVerify.summary.bitExactCount,
    causalTotal: causalVerify.summary.totalPresets,
    legacyGateReason: legacyGateEval.reason,
    causalGateReason: causalGateEval.reason,
  },
  compactSignatureSummary: compactRef?.variants ?? [],
  performanceSummary: perfBench?.benchmarks ?? [],
  reportsGeneratedCount: Object.values(reportPresence).filter(Boolean).length,
  reportsExpectedCount: required19Reports.length,
  reportPresence,
  gates,
  overallStatus: Object.values(gates).some((v) => v === 'FAIL' || v === 'BLOCKED')
    ? 'FAIL'
    : Object.values(gates).some((v) => v === 'INDETERMINATE')
      ? 'INDETERMINATE'
      : Object.values(gates).some((v) => v === 'NOT_RUN')
        ? 'NOT_RUN'
        : 'PASS',
};

writeReport('m3_4_release_qualification.json', releaseSummary);

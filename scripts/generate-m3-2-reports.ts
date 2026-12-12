/**
 * Candles M3.2 — Consolidated Qualification & Report Generator
 *
 * Produces 6 structured reports:
 *   1. reports/m3_2_foundation_fixes.json   (Dynamic runtime verification of M3.2.0-A..I)
 *   2. reports/m3_2_presets_matrix.json     (Qualification of all 7 Stereo FDN Lab presets)
 *   3. reports/m3_2_memory_report.json      (Compact vs Flexible + Mono vs Stereo-Equivalent RAM proof)
 *   4. reports/m3_2_stability_report.json   (Multi-excitation stress across all 7 presets)
 *   5. reports/m3_2_regression_report.json  (9 Classic + 7 Diffusion presets intact & 18 frozen baselines bit-exact)
 *   6. reports/m3_2_validation_report.json  (Honest aggregation of ALL 17 M3.2 reports & gates)
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { PRESETS } from '../src/config/presets';
import { DIFFUSION_LAB_PRESETS } from '../src/config/diffusionPresets';
import { STEREO_FDN_LAB_PRESETS } from '../src/config/stereoFdnPresets';
import { compileVisualGraph } from '../src/dsp/compiler';
import { prepareCausalPlan } from '../src/dsp/executor/preparation/preparePlan';
import { CandlesCausalExecutor } from '../src/dsp/executor/runtime/causalExecutor';
import {
  runAcousticAnalysis,
  calibrateT30Numerically,
} from '../src/dsp/analysis';
import {
  evaluateColorationMetrics,
  evaluateGuardedMixingTime,
  computeParetoFront,
} from '../src/dsp/diffusion';
import {
  analyzeTrueStereo2x2,
  captureStereo2x2ImpulseResponses,
  computeMonoFdnDelayMemory,
} from '../src/dsp/fdn';
import { verifyGoldenBaseline } from './baseline-verify';

type GateStatus = 'PASS' | 'FAIL' | 'NOT_RUN' | 'BLOCKED' | 'INDETERMINATE';

function readJsonIfExists(p: string): any | null {
  try {
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

function getGitMetadata(): { gitMetadataAvailable: boolean; commitSha: string | null; branch: string | null } {
  try {
    const commitSha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const branch = execSync('git rev-parse --abbrev-ref HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return { gitMetadataAvailable: true, commitSha, branch };
  } catch {
    return { gitMetadataAvailable: false, commitSha: null, branch: null };
  }
}

function runCausalBaselineCheck(): { ok: boolean; bitExactCount: number; totalCount: number } {
  try {
    const out = execSync('npx tsx scripts/baseline-causal.ts --verify', {
      stdio: ['ignore', 'pipe', 'pipe'],
    }).toString();
    const m = out.match(/(\d+)\/(\d+)\s+bit-exact/i);
    if (m) {
      const bitExact = Number(m[1]);
      const total = Number(m[2]);
      return { ok: bitExact === total && total === 9, bitExactCount: bitExact, totalCount: total };
    }
    return { ok: false, bitExactCount: 0, totalCount: 9 };
  } catch {
    return { ok: false, bitExactCount: 0, totalCount: 9 };
  }
}

function verifyPartAFoundationFixes(reportsDir: string): Array<{
  id: string;
  title: string;
  status: GateStatus;
  evidence: string;
  files: string[];
}> {
  // A: CI consolidate-reports uses pure ESM script (no inline CJS `require(...)`)
  const ciYml = fs.existsSync(path.resolve('.github/workflows/ci.yml'))
    ? fs.readFileSync(path.resolve('.github/workflows/ci.yml'), 'utf8')
    : '';
  const consolidateScriptExists = fs.existsSync(path.resolve('scripts/consolidate-ci-reports.mjs'));
  const ciUsesEsmScript =
    consolidateScriptExists &&
    !ciYml.includes('require("node:fs")') &&
    ciYml.includes('scripts/consolidate-ci-reports.mjs');

  // B: M2.3 transitions report cleanly separates 2.2x overlap fade vs 1.4x rejection (schemaVersion >= 2)
  const m23Trans = readJsonIfExists(path.join(reportsDir, 'm2_3_transitions_report.json'));
  const checkB: GateStatus = !m23Trans
    ? 'NOT_RUN'
    : m23Trans.schemaVersion >= 2 &&
        m23Trans.status === 'PASS' &&
        m23Trans.scenarios?.tightBudgetRejectionPreservesActivePlan?.status === 'PASS' &&
        m23Trans.scenarios?.fadeOutSwapFadeInSufficientOverlapBudget?.status === 'PASS'
      ? 'PASS'
      : 'FAIL';

  // C: M3.1 Part A fixes dynamically verified (schemaVersion >= 2)
  const m31Found = readJsonIfExists(path.join(reportsDir, 'm3_1_foundation_fixes.json'));
  const checkC: GateStatus = !m31Found
    ? 'NOT_RUN'
    : m31Found.schemaVersion >= 2 && m31Found.overallStatus === 'PASS'
      ? 'PASS'
      : 'FAIL';

  // D: Full-FFT spectral coloration coverage (no silent 16384 truncation on 48k+ IRs)
  const longIr = new Float32Array(48000);
  longIr[0] = 1.0;
  for (let i = 1; i < longIr.length; i++) {
    longIr[i] = Math.exp(-i / 12000) * Math.sin(i * 0.13);
  }
  const colLong = evaluateColorationMetrics(longIr, 48000, 'LTI');
  const checkD: GateStatus =
    colLong.isTruncated === false && colLong.coverageRatio >= 0.999 ? 'PASS' : 'FAIL';

  // E: UNKNOWN systemClass preserved honestly (never coerced to LTI; LTI-only magnitudeRippleDb stays null)
  const colUnknown = evaluateColorationMetrics(longIr.subarray(0, 4096), 48000, 'UNKNOWN');
  const checkE: GateStatus =
    colUnknown.systemClass === 'UNKNOWN' &&
    colUnknown.magnitudeRippleDb === null &&
    colUnknown.notes.some((n) => n.includes('UNKNOWN'))
      ? 'PASS'
      : 'FAIL';

  // F: Nullable NED & Pareto exclusion of invalid candidates
  const silentIr = new Float32Array(4800);
  const gSilent = evaluateGuardedMixingTime(silentIr, 48000);
  const paretoTest = computeParetoFront([
    {
      id: 'invalid',
      label: 'Invalid',
      delayMemoryBytes: 1000,
      totalMemoryBytes: 1200,
      opsPerSample: 10,
      mixingTimeMs: null,
      earlyNed100ms: null,
      meanLateNed: null,
      colorationPeriodicity: 0.1,
      crestFactorDb: 10,
      stereoDecorrelation: 0.5,
    },
    {
      id: 'valid',
      label: 'Valid',
      delayMemoryBytes: 4000,
      totalMemoryBytes: 4500,
      opsPerSample: 20,
      mixingTimeMs: 42,
      earlyNed100ms: 0.5,
      meanLateNed: 0.95,
      colorationPeriodicity: 0.2,
      crestFactorDb: 12,
      stereoDecorrelation: 0.8,
    },
  ]);
  const paretoFrontIds = paretoTest.paretoFront.map((c) => c.id);
  const checkF: GateStatus =
    gSilent.earlyNed50ms === null &&
    gSilent.meanLateNed === null &&
    !paretoFrontIds.includes('invalid') &&
    paretoFrontIds.includes('valid')
      ? 'PASS'
      : 'FAIL';

  // G: Safeguarded bounded numerical T30 calibration utility
  const cal = calibrateT30Numerically(
    (g) => ({
      t30Sec: g >= 0.999 ? null : (-3 * 0.03) / Math.log10(Math.max(1e-4, g)),
      valid: g > 0.05 && g < 0.999,
    }),
    { targetT30Sec: 1.5, minParam: 0.5, maxParam: 0.98, tolerancePct: 1.5 },
  );
  const checkG: GateStatus = cal.converged && cal.metricValid && (cal.relativeErrorPct ?? 99) <= 1.5 ? 'PASS' : 'FAIL';

  // H: Dedicated LabExperimentWorker exists and is wired into Diffusion & FDN panels
  const workerExists =
    fs.existsSync(path.resolve('src/workers/labExperimentWorker.ts')) &&
    fs.existsSync(path.resolve('src/workers/labExperimentClient.ts'));
  const diffPanel = fs.existsSync(path.resolve('src/components/DiffusionDesignerPanel.tsx'))
    ? fs.readFileSync(path.resolve('src/components/DiffusionDesignerPanel.tsx'), 'utf8')
    : '';
  const fdnPanel = fs.existsSync(path.resolve('src/components/FdnDesignerPanel.tsx'))
    ? fs.readFileSync(path.resolve('src/components/FdnDesignerPanel.tsx'), 'utf8')
    : '';
  const checkH: GateStatus =
    workerExists &&
    (diffPanel.includes('LabExperimentWorkerClient') || diffPanel.includes('getLabExperimentClient')) &&
    (fdnPanel.includes('LabExperimentWorkerClient') || fdnPanel.includes('getLabExperimentClient'))
      ? 'PASS'
      : 'FAIL';

  // I: Standardized processingLoad / realTimeSpeedFactor in M3.1 & M3.2 benchmarks
  const m31Bench = readJsonIfExists(path.join(reportsDir, 'm3_1_benchmarks.json'));
  const m32Bench = readJsonIfExists(path.join(reportsDir, 'm3_2_benchmarks.json'));
  const m31HasStd = Boolean(
    m31Bench?.presetBenchmarks?.[0]?.processingLoadMedian !== undefined &&
      m31Bench?.presetBenchmarks?.[0]?.realTimeSpeedFactorMedian !== undefined,
  );
  const m32HasStd = Boolean(
    m32Bench?.presetBenchmarks?.[0]?.processingLoadMedian !== undefined &&
      m32Bench?.presetBenchmarks?.[0]?.realTimeSpeedFactorMedian !== undefined,
  );
  const checkI: GateStatus = !m31Bench || !m32Bench ? 'NOT_RUN' : m31HasStd && m32HasStd ? 'PASS' : 'FAIL';

  return [
    {
      id: 'M3.2.0-A',
      title: 'Fix CI consolidate-reports ESM Module Failure (Run 48654527990)',
      status: ciUsesEsmScript ? 'PASS' : 'FAIL',
      evidence: `consolidate-ci-reports.mjs=${consolidateScriptExists}, ci.yml references ESM script=${ciUsesEsmScript}`,
      files: ['scripts/consolidate-ci-reports.mjs', '.github/workflows/ci.yml'],
    },
    {
      id: 'M3.2.0-B',
      title: 'Honest M2.3 Transition Report Separation (2.2x Overlap vs 1.4x Rejection)',
      status: checkB,
      evidence: m23Trans
        ? `schemaVersion=${m23Trans.schemaVersion}, status=${m23Trans.status}, tightBudget=${m23Trans.scenarios?.tightBudgetRejectionPreservesActivePlan?.status}`
        : 'reports/m2_3_transitions_report.json not found',
      files: ['scripts/generate-m2-3-reports.ts'],
    },
    {
      id: 'M3.2.0-C',
      title: 'Dynamic Verification of M3.1 Foundation Fixes (Zero Hardcoded PASS)',
      status: checkC,
      evidence: m31Found ? `schemaVersion=${m31Found.schemaVersion}, status=${m31Found.overallStatus}` : 'reports/m3_1_foundation_fixes.json not found',
      files: ['scripts/generate-m3-1-reports.ts'],
    },
    {
      id: 'M3.2.0-D',
      title: 'Full-IR Spectral Coloration Analysis (Eliminate Silent 16384 Truncation)',
      status: checkD,
      evidence: `48k IR coverageRatio=${colLong.coverageRatio}, isTruncated=${colLong.isTruncated}, dftSize=${colLong.dftSize}`,
      files: ['src/dsp/diffusion/paretoAndColoration.ts'],
    },
    {
      id: 'M3.2.0-E',
      title: 'Preserve UNKNOWN System Class Honestly Without LTI Coercion',
      status: checkE,
      evidence: `systemClass=${colUnknown.systemClass}, magnitudeRippleDb=${String(colUnknown.magnitudeRippleDb)}`,
      files: ['src/dsp/diffusion/paretoAndColoration.ts'],
    },
    {
      id: 'M3.2.0-F',
      title: 'Nullable NED Metrics & Strict Pareto Exclusion of Invalid Candidates',
      status: checkF,
      evidence: `silentEarlyNed=${String(gSilent.earlyNed50ms)}, paretoFrontIds=${JSON.stringify(paretoFrontIds)}`,
      files: ['src/dsp/diffusion/paretoAndColoration.ts', 'src/dsp/diffusion/diffusionDesigner.ts'],
    },
    {
      id: 'M3.2.0-G',
      title: 'Bounded Numerical T30 Calibration Utility',
      status: checkG,
      evidence: `converged=${cal.converged}, achieved=${cal.achievedT30Sec}s, relErr=${cal.relativeErrorPct}%, iters=${cal.iterations}`,
      files: ['src/dsp/analysis/calibration.ts'],
    },
    {
      id: 'M3.2.0-H',
      title: 'Dedicated LabExperimentWorker With Cancellation & Stale-Result Guard',
      status: checkH,
      evidence: `workerFiles=${workerExists}, wiredInDiffusionAndFdnPanels=${checkH === 'PASS'}`,
      files: ['src/workers/labExperimentWorker.ts', 'src/workers/labExperimentClient.ts', 'src/components/DiffusionDesignerPanel.tsx', 'src/components/FdnDesignerPanel.tsx'],
    },
    {
      id: 'M3.2.0-I',
      title: 'Standardized Benchmark Terminology (processingLoad & realTimeSpeedFactor)',
      status: checkI,
      evidence: `m31HasStd=${m31HasStd}, m32HasStd=${m32HasStd}`,
      files: ['scripts/benchmark-diffusion.ts', 'scripts/benchmark-fdn.ts'],
    },
  ];
}

function runStabilityStressOnPreset(preset: typeof STEREO_FDN_LAB_PRESETS[number], sampleRate = 48000) {
  const c = compileVisualGraph(preset.nodes, preset.edges, {}, {
    sampleRate,
    memoryProfile: 'flexible',
    temporalSemantics: 'causal_topological_v1',
    presetName: preset.name,
  });
  if (!c.ok || !c.ir) {
    return {
      presetId: preset.id,
      name: preset.name,
      compiledOk: false,
      allPassed: false,
      scenarios: [],
    };
  }

  const blockSize = 128;
  const totalBlocks = 160;
  const scenarioKinds = ['impulse_dual', 'impulse_left_only', 'impulse_right_only', 'stereo_uncorrelated_noise', 'dc_step', 'param_automation'] as const;

  const scenarios = scenarioKinds.map((kind) => {
    const exec = new CandlesCausalExecutor();
    const prep = exec.prepare(c.ir!, { interpolationMode: 'cubic' });
    if (!prep.ok) {
      return { kind, ok: false, peakL: 0, peakR: 0, faultCount: 1, nonFiniteCount: 0 };
    }

    const inL = new Float32Array(blockSize);
    const inR = new Float32Array(blockSize);
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);
    let seed = 1337;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };

    let peakL = 0;
    let peakR = 0;
    let nonFiniteCount = 0;

    for (let b = 0; b < totalBlocks; b++) {
      inL.fill(0);
      inR.fill(0);
      if (kind === 'impulse_dual' && b === 0) {
        inL[0] = 1;
        inR[0] = 1;
      } else if (kind === 'impulse_left_only' && b === 0) {
        inL[0] = 1;
      } else if (kind === 'impulse_right_only' && b === 0) {
        inR[0] = 1;
      } else if (kind === 'stereo_uncorrelated_noise' && b < 40) {
        for (let i = 0; i < blockSize; i++) {
          inL[i] = rand() * 0.25;
          inR[i] = rand() * 0.25;
        }
      } else if (kind === 'dc_step' && b < 10) {
        inL.fill(0.2);
        inR.fill(-0.2);
      } else if (kind === 'param_automation') {
        if (b === 0) {
          inL[0] = 1;
          inR[0] = 0.8;
        }
        const fdnNode = preset.nodes.find((n) => n.type === 'stereoFdn');
        if (fdnNode) {
          const g = 0.65 + 0.25 * Math.sin(b * 0.18);
          exec.updateParameter(fdnNode.id, 'feedbackGain', g);
        }
      }

      exec.processBlock(inL, inR, outL, outR, blockSize);
      for (let i = 0; i < blockSize; i++) {
        const vl = outL[i];
        const vr = outR[i];
        if (!Number.isFinite(vl)) nonFiniteCount++;
        else if (Math.abs(vl) > peakL) peakL = Math.abs(vl);
        if (!Number.isFinite(vr)) nonFiniteCount++;
        else if (Math.abs(vr) > peakR) peakR = Math.abs(vr);
      }
    }

    const diag = exec.getDiagnostics();
    const ok = nonFiniteCount === 0 && diag.faultCount === 0 && peakL < 20 && peakR < 20;
    return {
      kind,
      ok,
      peakL: Number(peakL.toFixed(5)),
      peakR: Number(peakR.toFixed(5)),
      faultCount: diag.faultCount,
      nonFiniteCount,
    };
  });

  return {
    presetId: preset.id,
    name: preset.name,
    compiledOk: true,
    allPassed: scenarios.every((s) => s.ok),
    scenarios,
  };
}

function main() {
  const reportsDir = path.resolve('reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const git = getGitMetadata();
  const runId = process.env.GITHUB_RUN_ID || `local-${Date.now()}`;
  const sampleRate = 48000;

  // 1. Foundation Fixes Report (M3.2.0-A..I)
  const verifiedFixes = verifyPartAFoundationFixes(reportsDir);
  const fixStatuses = verifiedFixes.map((f) => f.status);
  const foundationStatus: GateStatus = fixStatuses.includes('FAIL')
    ? 'FAIL'
    : fixStatuses.includes('BLOCKED')
      ? 'BLOCKED'
      : fixStatuses.includes('NOT_RUN')
        ? 'NOT_RUN'
        : 'PASS';

  const foundationReport = {
    schemaVersion: 1,
    milestone: 'M3.2',
    reportType: 'foundation_fixes',
    generatedAt: new Date().toISOString(),
    runId,
    ...git,
    overallStatus: foundationStatus,
    fixes: verifiedFixes,
  };

  // 2 & 3. Stereo FDN Lab 7 Presets Matrix + Memory Report
  const presetsMatrix: any[] = [];
  const memoryEntries: any[] = [];

  for (const preset of STEREO_FDN_LAB_PRESETS) {
    const compFlex = compileVisualGraph(preset.nodes, preset.edges, {}, {
      sampleRate,
      memoryProfile: 'flexible',
      temporalSemantics: 'causal_topological_v1',
      presetName: preset.name,
    });
    const prepFlex = compFlex.ok && compFlex.ir ? prepareCausalPlan(compFlex.ir) : null;

    const compCompact = compileVisualGraph(preset.nodes, preset.edges, {}, {
      sampleRate,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
      presetName: preset.name,
    });
    const prepCompact = compCompact.ok && compCompact.ir ? prepareCausalPlan(compCompact.ir) : null;

    // Run stereo 2x2 impulse response analysis (LL, LR, RL, RR) on CausalExecutor
    let monoDelayBytes = 0;
    let stereoEquivalentBytes = 0;
    let savingsBytes = 0;
    let stereoLab: ReturnType<typeof analyzeTrueStereo2x2> | null = null;

    if (compFlex.ok && compFlex.ir) {
      const exec = new CandlesCausalExecutor();
      exec.prepare(compFlex.ir, { enableParamSmoothing: false });
      const ir2x2 = captureStereo2x2ImpulseResponses(
        (inL, inR) => {
          exec.reset();
          const outL = new Float32Array(inL.length);
          const outR = new Float32Array(inR.length);
          exec.processBlock(inL, inR, outL, outR, inL.length);
          return { outL, outR };
        },
        sampleRate,
        1.5,
      );
      stereoLab = analyzeTrueStereo2x2(ir2x2);
      const d = exec.getDiagnostics();
      const sfdnMem = d.nodeTelemetry.find((nt) => nt.nodeType === 'stereoFdn')?.stereoFdnMemory;
      monoDelayBytes = sfdnMem?.monoDelayBytes ?? 0;
      stereoEquivalentBytes = sfdnMem?.stereoEquivalentDelayBytes ?? 0;
      savingsBytes = sfdnMem?.savingsBytes ?? 0;
      exec.dispose();
    }

    const acoustic = runAcousticAnalysis(
      { nodes: preset.nodes, edges: preset.edges, macros: {} },
      {
        sampleRate,
        durationSec: 2.0,
        blockSize: 128,
        channelMode: 'dual-mono',
        limiterMode: 'off',
        memoryProfile: 'flexible',
        temporalSemantics: 'causal_topological_v1',
        excitation: { kind: 'unitImpulse', amplitude: 1.0 },
        computeOctaveBands: false,
        computeEchoDensity: true,
        computeSpectral: false,
      },
    );

    const guarded = evaluateGuardedMixingTime(acoustic.render.channelL, sampleRate);
    const lateWin = stereoLab?.windows.find((w) => w.label === 'adaptive_late');

    const totalDelayFlex = prepFlex?.plan?.delayBufferBytes ?? 0;
    const totalDelayCompact = prepCompact?.plan?.delayBufferBytes ?? 0;
    const meetsMemoryTarget =
      preset.memoryTargetKiB === undefined
        ? true
        : totalDelayFlex <= preset.memoryTargetKiB * 1024;

    presetsMatrix.push({
      id: preset.id,
      name: preset.name,
      collection: preset.collection,
      experimental: preset.experimental,
      temporalSemantics: preset.temporalSemantics,
      dimension: preset.dimension,
      matrixFamily: preset.matrixFamily,
      expectedSystemClass: preset.systemClassExpected,
      observedSystemClass: acoustic.system.classification,
      compiledOk: compFlex.ok,
      faultCount: acoustic.render.faultCount,
      monoDelayBytes,
      stereoEquivalentBytes,
      savingsBytes,
      totalDelayBytesFlexible: totalDelayFlex,
      totalDelayBytesCompact: totalDelayCompact,
      totalTypedArrayBytesFlexible: prepFlex?.plan?.totalTypedArrayBytes ?? 0,
      memoryTargetKiB: preset.memoryTargetKiB ?? null,
      meetsMemoryTarget,
      t20Sec: acoustic.decayL.t20.valid ? acoustic.decayL.t20.valueSec : null,
      t30Sec: acoustic.decayL.t30.valid ? acoustic.decayL.t30.valueSec : null,
      mixingTimeMs: guarded.mixingTimeMs,
      earlyNed50ms: guarded.earlyNed50ms,
      meanLateNed: guarded.meanLateNed,
      iaccFull: stereoLab?.iaccFull ?? null,
      iaccLate: lateWin?.iacc ?? null,
      channelBalanceDb: stereoLab?.channelBalance.inputBalanceDb ?? null,
      monoCompatibilityDropDb: stereoLab?.monoCompatibility.monoSumDropDb ?? null,
      crossFeedRatioDb: stereoLab?.channelBalance.crosstalkLrDb ?? null,
      rankOneCollapsed: stereoLab?.frequency2x2.isGloballyRank1Collapsed ?? false,
      listeningQualificationStatus: preset.listeningStatus,
    });

    memoryEntries.push({
      id: preset.id,
      name: preset.name,
      dimension: preset.dimension,
      monoDelayBytes,
      stereoEquivalentBytes,
      savingsBytes,
      monoHalvesFdnDelayRam: monoDelayBytes > 0 && stereoEquivalentBytes === monoDelayBytes * 2,
      totalDelayBytesFlexible: totalDelayFlex,
      totalDelayBytesCompact: totalDelayCompact,
      scalarStateBytesFlexible: prepFlex?.plan?.scalarStateBytes ?? 0,
      totalTypedArrayBytesFlexible: prepFlex?.plan?.totalTypedArrayBytes ?? 0,
      memoryTargetKiB: preset.memoryTargetKiB ?? null,
      meetsMemoryTarget,
    });
  }

  const budgetProofN4 = computeMonoFdnDelayMemory([541, 797, 1103, 1499]);
  const budgetProofN8 = computeMonoFdnDelayMemory([541, 677, 823, 997, 1187, 1399, 1657, 1949]);

  const presetsMatrixReport = {
    schemaVersion: 1,
    milestone: 'M3.2',
    reportType: 'stereo_fdn_presets_matrix',
    generatedAt: new Date().toISOString(),
    runId,
    ...git,
    sampleRate,
    historicalPresetsMutated: false,
    listeningQualificationStatus: 'LISTENING_QUALIFICATION_PENDING',
    allPresetsQualified: presetsMatrix.every(
      (p) => p.compiledOk && p.faultCount === 0 && p.meetsMemoryTarget && !p.rankOneCollapsed,
    ),
    presets: presetsMatrix,
  };

  const memoryReport = {
    schemaVersion: 1,
    milestone: 'M3.2',
    reportType: 'fdn_memory_report',
    generatedAt: new Date().toISOString(),
    runId,
    ...git,
    sampleRate,
    monoInvariantFormula: 'delayBytes = 4 * sum(capacity_i) (Float32 mono delay lines, NEVER 8 * sum)',
    analyticBudgetProof: {
      fdn4: budgetProofN4,
      fdn8: budgetProofN8,
    },
    allPresetsMeetMonoInvariant: memoryEntries.every((m) => m.monoHalvesFdnDelayRam && m.meetsMemoryTarget),
    presets: memoryEntries,
  };

  // 4. Stability Stress Report across all 7 Stereo FDN presets
  const stabilityPresets = STEREO_FDN_LAB_PRESETS.map((p) => runStabilityStressOnPreset(p, sampleRate));
  const stabilityReport = {
    schemaVersion: 1,
    milestone: 'M3.2',
    reportType: 'fdn_stability_report',
    generatedAt: new Date().toISOString(),
    runId,
    ...git,
    sampleRate,
    status: (stabilityPresets.every((s) => s.allPassed) ? 'PASS' : 'FAIL') as GateStatus,
    totalScenarios: stabilityPresets.reduce((acc, s) => acc + s.scenarios.length, 0),
    passedScenarios: stabilityPresets.reduce(
      (acc, s) => acc + s.scenarios.filter((sc) => sc.ok).length,
      0,
    ),
    presets: stabilityPresets,
  };

  // 5. Historical Regression Report (9 Classic + 7 Diffusion + 18 Frozen Baselines bit-exact)
  const legacyBaseline = verifyGoldenBaseline(path.resolve('reports/baselines/m1_3_1'));
  const causalBaseline = runCausalBaselineCheck();
  const legacyBitExact = legacyBaseline.presets.filter((r) => r.classification === 'bit_exact').length;
  const legacyPassed = legacyBaseline.overallStatus === 'PASS';
  const regressionOk =
    PRESETS.length === 9 &&
    DIFFUSION_LAB_PRESETS.length === 7 &&
    legacyPassed &&
    legacyBitExact === 9 &&
    causalBaseline.ok &&
    causalBaseline.bitExactCount === 9;

  const regressionReport = {
    schemaVersion: 1,
    milestone: 'M3.2',
    reportType: 'historical_regression_report',
    generatedAt: new Date().toISOString(),
    runId,
    ...git,
    status: (regressionOk ? 'PASS' : 'FAIL') as GateStatus,
    classicPresetCount: PRESETS.length,
    diffusionLabPresetCount: DIFFUSION_LAB_PRESETS.length,
    stereoFdnLabPresetCount: STEREO_FDN_LAB_PRESETS.length,
    legacyFrozenBaseline: {
      ok: legacyPassed,
      bitExactCount: legacyBitExact,
      totalCount: legacyBaseline.presets.length,
    },
    causalFrozenBaseline: causalBaseline,
    totalFrozenBitExactReferences: legacyBitExact + causalBaseline.bitExactCount,
  };

  // 6. Consolidated M3.2 Validation Report aggregating ALL 16 sibling reports
  const matrixVal = readJsonIfExists(path.join(reportsDir, 'm3_2_matrix_validation.json'));
  const energyVal = readJsonIfExists(path.join(reportsDir, 'm3_2_energy_validation.json'));
  const matrixCmp = readJsonIfExists(path.join(reportsDir, 'm3_2_matrix_comparison.json'));
  const stereoXfer = readJsonIfExists(path.join(reportsDir, 'm3_2_stereo_transfer.json'));
  const injExt = readJsonIfExists(path.join(reportsDir, 'm3_2_injection_extraction.json'));
  const diffInt = readJsonIfExists(path.join(reportsDir, 'm3_2_diffusion_integration.json'));
  const eqMem = readJsonIfExists(path.join(reportsDir, 'm3_2_equal_memory_experiments.json'));
  const compactCand = readJsonIfExists(path.join(reportsDir, 'm3_2_compact_candidates.json'));
  const paretoCand = readJsonIfExists(path.join(reportsDir, 'm3_2_pareto_candidates.json'));
  const bench = readJsonIfExists(path.join(reportsDir, 'm3_2_benchmarks.json'));
  const browser = readJsonIfExists(path.join(reportsDir, 'm3_2_browser_qualification.json'));

  const gates: Record<string, GateStatus> = {
    foundationFixesPartA: foundationStatus,
    matrixMathematicalValidation: !matrixVal
      ? 'NOT_RUN'
      : matrixVal.status === 'PASS'
        ? 'PASS'
        : 'FAIL',
    energyConservationAndLosslessProof: !energyVal
      ? 'NOT_RUN'
      : energyVal.status === 'PASS'
        ? 'PASS'
        : 'FAIL',
    matrixFamilyComparisonExperiment: !matrixCmp
      ? 'NOT_RUN'
      : matrixCmp.status === 'PASS' && Array.isArray(matrixCmp.rows) && matrixCmp.rows.length > 0
        ? 'PASS'
        : 'FAIL',
    stereo2x2TransferAndFloat64Parity: !stereoXfer
      ? 'NOT_RUN'
      : stereoXfer.status === 'PASS'
        ? 'PASS'
        : 'FAIL',
    injectionExtractionAndRank1Experiments: !injExt
      ? 'NOT_RUN'
      : injExt.status === 'PASS' && Array.isArray(injExt.rows) && injExt.rows.length > 0
        ? 'PASS'
        : 'FAIL',
    diffusionFdnIntegrationExperiment: !diffInt
      ? 'NOT_RUN'
      : diffInt.status === 'PASS' && Array.isArray(diffInt.rows) && diffInt.rows.length > 0
        ? 'PASS'
        : 'FAIL',
    equalMemoryFdnExperiments: !eqMem
      ? 'NOT_RUN'
      : eqMem.status === 'PASS' && Array.isArray(eqMem.entries) && eqMem.entries.length > 0
        ? 'PASS'
        : 'FAIL',
    compactFdnCandidates: !compactCand
      ? 'NOT_RUN'
      : compactCand.status === 'PASS' &&
          (compactCand.targetA_32KiB?.feasibleCount ?? 0) > 0 &&
          (compactCand.targetB_64KiB?.feasibleCount ?? 0) > 0
        ? 'PASS'
        : 'FAIL',
    paretoOptimalCandidates: !paretoCand
      ? 'NOT_RUN'
      : paretoCand.status === 'PASS' && Array.isArray(paretoCand.paretoFront) && paretoCand.paretoFront.length > 0
        ? 'PASS'
        : 'FAIL',
    headlessFdnBenchmarks: !bench
      ? 'NOT_RUN'
      : bench.status === 'PASS'
        ? 'PASS'
        : 'FAIL',
    stereoFdn7PresetsMatrix: presetsMatrixReport.allPresetsQualified ? 'PASS' : 'FAIL',
    monoDelayMemoryProof: memoryReport.allPresetsMeetMonoInvariant ? 'PASS' : 'FAIL',
    multiExcitationStabilityStress: stabilityReport.status,
    historicalBaselines18BitExact: regressionReport.status,
    realBrowserQualification: !browser
      ? 'NOT_RUN'
      : browser.overallStatus === 'PASS' || browser.ok === true
        ? 'PASS'
        : 'FAIL',
  };

  const failedGates = Object.entries(gates)
    .filter(([, v]) => v === 'FAIL')
    .map(([k]) => k);
  const notRunGates = Object.entries(gates)
    .filter(([, v]) => v === 'NOT_RUN')
    .map(([k]) => k);
  const blockedOrIndeterminate = Object.entries(gates)
    .filter(([, v]) => v === 'BLOCKED' || v === 'INDETERMINATE')
    .map(([k]) => k);

  const overallStatus: GateStatus =
    failedGates.length > 0
      ? 'FAIL'
      : blockedOrIndeterminate.length > 0
        ? 'INDETERMINATE'
        : notRunGates.length > 0
          ? 'NOT_RUN'
          : 'PASS';

  const validationReport = {
    schemaVersion: 1,
    milestone: 'M3.2',
    reportType: 'consolidated_validation',
    generatedAt: new Date().toISOString(),
    runId,
    ...git,
    overallStatus,
    listeningQualificationStatus: 'LISTENING_QUALIFICATION_PENDING',
    historicalBaselinesUntouched: regressionOk,
    gates,
    failedGates,
    notRunGates,
    blockedOrIndeterminateGates: blockedOrIndeterminate,
    summary: {
      stereoFdnPresetCount: presetsMatrix.length,
      frozenBitExactCount: regressionReport.totalFrozenBitExactReferences,
      compactStereoTankDelayBytes:
        presetsMatrix.find((p) => p.id === 'm32-compact-stereo-tank')?.totalDelayBytesFlexible ?? null,
      denseEightMonoDelayBytes:
        presetsMatrix.find((p) => p.id === 'm32-dense-eight')?.monoDelayBytes ?? null,
      denseEightStereoEquivalentBytes:
        presetsMatrix.find((p) => p.id === 'm32-dense-eight')?.stereoEquivalentBytes ?? null,
      equalMemoryRowCount: eqMem?.entries?.length ?? 0,
      paretoFrontIds: Array.isArray(paretoCand?.paretoFront)
        ? paretoCand.paretoFront.map((c: any) => c.id)
        : [],
      stabilityPassedScenarios: stabilityReport.passedScenarios,
      stabilityTotalScenarios: stabilityReport.totalScenarios,
    },
  };

  const outputs: Array<[string, unknown]> = [
    ['m3_2_foundation_fixes.json', foundationReport],
    ['m3_2_presets_matrix.json', presetsMatrixReport],
    ['m3_2_memory_report.json', memoryReport],
    ['m3_2_stability_report.json', stabilityReport],
    ['m3_2_regression_report.json', regressionReport],
    ['m3_2_validation_report.json', validationReport],
  ];

  for (const [filename, payload] of outputs) {
    fs.writeFileSync(path.join(reportsDir, filename), JSON.stringify(payload, null, 2) + '\n', 'utf8');
  }

  console.log(`Generated ${outputs.length} M3.2 qualification reports.`);
  console.log(
    `M3.2 overallStatus=${overallStatus} (failed=${failedGates.length}, notRun=${notRunGates.length}, indeterminate=${blockedOrIndeterminate.length})`,
  );
  if (failedGates.length > 0) console.log('Failed gates:', failedGates.join(', '));
  if (notRunGates.length > 0) console.log('Not-run gates:', notRunGates.join(', '));
}

main();

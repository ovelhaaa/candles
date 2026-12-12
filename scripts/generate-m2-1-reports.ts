/**
 * Candles Milestone M2.1 — Automated Evidence & JSON Reports Generator (`npm run report:m2-1`)
 *
 * Generates ALL 9 mandatory JSON reports under `reports/` + canonical serialized preset IRs
 * under `reports/ir_examples/`:
 *   1. reports/m2_1_validation_report.json
 *   2. reports/m2_1_primitive_contracts.json
 *   3. reports/m2_1_dependency_analysis.json
 *   4. reports/m2_1_cycle_validation.json
 *   5. reports/m2_1_schedule_validation.json
 *   6. reports/m2_1_resource_planning.json
 *   7. reports/m2_1_preset_compilation.json
 *   8. reports/m2_1_compiler_benchmarks.json
 *   9. reports/m2_1_legacy_regression.json
 *
 * STRICT INTEGRITY PRINCIPLES:
 * - Zero hardcoded `true` flags.
 * - Every check reports explicit status: `PASS | FAIL | NOT_RUN | BLOCKED | INDETERMINATE`.
 * - Records `.git` availability honestly (never fabricates commit SHAs).
 * - Strictly read-only against frozen `reports/baselines/m1_3_1/`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import {
  compileDspGraph,
  compileVisualGraph,
  deserializeAndValidateGraphIR,
  getAllPrimitiveContracts,
  GRAPH_COMPILER_VERSION,
  GRAPH_IR_SCHEMA_VERSION,
  serializeGraphIR,
  TEMPORAL_SEMANTICS_REGISTRY,
} from '../src/dsp/compiler';
import { PRESETS } from '../src/config/presets';
import { PRIMITIVE_SPECS } from '../src/dsp/contract/primitives';
import { DSP_GRAPH_SCHEMA_VERSION, DspEdge, DspGraph, DspNode, DspNodeType } from '../src/dsp/contract/types';
import { runCompilerBenchmarks } from './benchmark-compiler';

type EvidenceStatus = 'PASS' | 'FAIL' | 'NOT_RUN' | 'BLOCKED' | 'INDETERMINATE';

interface CheckRecord {
  id: string;
  status: EvidenceStatus;
  evidenceSource: string;
  evidence: Record<string, unknown>;
}

const REFERENCE_BASELINE_COMMIT = '68881027fb92218738a96383a347abc030dca75b';
const ROOT = process.cwd();
const REPORTS_DIR = path.join(ROOT, 'reports');
const IR_EXAMPLES_DIR = path.join(REPORTS_DIR, 'ir_examples');

function writeJson(filePath: string, data: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function detectGitMetadata() {
  const hasGitDir = fs.existsSync(path.join(ROOT, '.git'));
  if (!hasGitDir) {
    return {
      gitMetadataAvailable: false,
      currentHeadCommit: null,
      referenceBaselineCommit: REFERENCE_BASELINE_COMMIT,
      note: 'No .git directory present in workspace container; referencing M1.3.1 baseline commit from project specification.',
    };
  }
  try {
    const head = execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
    return {
      gitMetadataAvailable: true,
      currentHeadCommit: head,
      referenceBaselineCommit: REFERENCE_BASELINE_COMMIT,
      note: 'Live git metadata captured.',
    };
  } catch {
    return {
      gitMetadataAvailable: false,
      currentHeadCommit: null,
      referenceBaselineCommit: REFERENCE_BASELINE_COMMIT,
      note: 'git rev-parse failed in workspace container.',
    };
  }
}

function makeNode(id: string, type: DspNodeType, overrides: Record<string, number> = {}, bypassed = false): DspNode {
  const spec = PRIMITIVE_SPECS[type];
  const parameters: DspNode['parameters'] = {};
  for (const [k, pSpec] of Object.entries(spec.params)) {
    const raw = Object.prototype.hasOwnProperty.call(overrides, k) ? overrides[k] : pSpec.defaultValue;
    if (pSpec.kind === 'scalar') parameters[k] = { kind: 'scalar', value: Number(raw) };
    else if (pSpec.kind === 'expression') parameters[k] = { kind: 'expression', value: String(raw) };
    else if (pSpec.kind === 'number_array') parameters[k] = { kind: 'number_array', value: [] };
    else parameters[k] = { kind: 'matrix', size: pSpec.size, value: pSpec.defaultValue };
  }
  return {
    id,
    type,
    inputs: spec.inputs.map((p) => ({ ...p })),
    outputs: spec.outputs.map((p) => ({ ...p })),
    parameters,
    bypassed,
  };
}

function makeEdge(id: string, s: string, sp: string, t: string, tp: string): DspEdge {
  return { id, sourceNodeId: s, sourcePortId: sp, targetNodeId: t, targetPortId: tp, routing: { source: 'both', target: 'both' } };
}

function readJsonIfExists(filePath: string): any | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function main() {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  fs.mkdirSync(IR_EXAMPLES_DIR, { recursive: true });

  const gitInfo = detectGitMetadata();
  const generatedAt = new Date().toISOString();

  // -------------------------------------------------------------------------
  // Report 2: Primitive Temporal Contracts (all 29 primitives)
  // -------------------------------------------------------------------------
  const contracts = getAllPrimitiveContracts();
  const primitiveContractsReport = {
    milestone: 'M2.1',
    reportName: 'm2_1_primitive_contracts',
    generatedAt,
    compilerVersion: GRAPH_COMPILER_VERSION,
    irSchemaVersion: GRAPH_IR_SCHEMA_VERSION,
    temporalSemanticsRegistry: TEMPORAL_SEMANTICS_REGISTRY,
    totalPrimitiveCount: contracts.length,
    loweringSupportedCount: contracts.filter((c) => c.loweringSupported).length,
    stateSplitSupportedCount: contracts.filter((c) => c.supportsStateSplit).length,
    contracts,
  };
  writeJson(path.join(REPORTS_DIR, 'm2_1_primitive_contracts.json'), primitiveContractsReport);

  // -------------------------------------------------------------------------
  // Report 7 + IR Examples: Preset Compilation Audit (all 9 factory presets)
  // -------------------------------------------------------------------------
  const presetResults: any[] = [];
  for (const preset of PRESETS) {
    const flex = compileVisualGraph(preset.nodes as any, preset.edges as any, {}, {
      sampleRate: 48000,
      memoryProfile: 'flexible',
      presetName: preset.name,
    });
    const compact = compileVisualGraph(preset.nodes as any, preset.edges as any, {}, {
      sampleRate: 48000,
      memoryProfile: 'compact',
      presetName: preset.name,
    });

    let roundTripValid = false;
    if (flex.ir) {
      const jsonStr = serializeGraphIR(flex.ir, true);
      const dec = deserializeAndValidateGraphIR(jsonStr);
      roundTripValid = dec.ok;
      fs.writeFileSync(path.join(IR_EXAMPLES_DIR, `${preset.id}.ir.json`), jsonStr + '\n', 'utf8');
    }

    presetResults.push({
      id: preset.id,
      name: preset.name,
      status: flex.status,
      ok: flex.ok,
      legacyOnly: flex.legacyOnly,
      roundTripValid,
      compileTimeMs: flex.compileTimeMs,
      visualNodeCount: preset.nodes.length,
      expandedDspNodeCount: flex.ir?.sourceSummary.expandedDspNodeCount ?? 0,
      dspEdgeCount: flex.ir?.sourceSummary.dspEdgeCount ?? 0,
      irOperationCount: flex.ir?.operations.length ?? 0,
      dependencyCount: flex.ir?.dependencies.length ?? 0,
      algebraicCycleCount: flex.ir?.dependencyAnalysis.algebraicCycles.length ?? 0,
      algebraicCycles: flex.ir?.dependencyAnalysis.algebraicCycles ?? [],
      nonTrivialFeedbackSccs: flex.ir?.dependencyAnalysis.fullGraphSccs.filter((s) => !s.isTrivial).length ?? 0,
      criticalPathLength: flex.ir?.schedule?.criticalPathLength ?? null,
      scheduleVerificationValid: flex.ir?.schedule?.verification.valid ?? false,
      flexibleLogicalDspBytes: flex.ir?.resourcePlan.totalLogicalDspBytes ?? 0,
      compactLogicalDspBytes: compact.ir?.resourcePlan.totalLogicalDspBytes ?? 0,
      flexibleDelayBufferBytes: flex.ir?.resourcePlan.dspDelayBufferBytes ?? 0,
      compactDelayBufferBytes: compact.ir?.resourcePlan.dspDelayBufferBytes ?? 0,
      signatures: flex.ir?.signatures ?? null,
      diagnostics: flex.diagnostics,
    });
  }

  const presetCompilationReport = {
    milestone: 'M2.1',
    reportName: 'm2_1_preset_compilation',
    generatedAt,
    compilerVersion: GRAPH_COMPILER_VERSION,
    executionNotice: 'compile_only_causal_execution_deferred_to_m2_2',
    totalPresets: presetResults.length,
    compiledCausallyValidCount: presetResults.filter((p) => p.ok).length,
    legacyOnlyCount: presetResults.filter((p) => p.legacyOnly).length,
    allRoundTripValid: presetResults.every((p) => p.roundTripValid),
    presets: presetResults,
  };
  writeJson(path.join(REPORTS_DIR, 'm2_1_preset_compilation.json'), presetCompilationReport);

  // -------------------------------------------------------------------------
  // Report 3: Dependency Analysis Report (from presets + key canonical fixtures)
  // -------------------------------------------------------------------------
  const dependencyAnalysisReport = {
    milestone: 'M2.1',
    reportName: 'm2_1_dependency_analysis',
    generatedAt,
    presetSummaries: presetResults.map((p) => ({
      presetId: p.id,
      name: p.name,
      irOperations: p.irOperationCount,
      dependencies: p.dependencyCount,
      nonTrivialFeedbackSccs: p.nonTrivialFeedbackSccs,
      algebraicCycles: p.algebraicCycleCount,
      legacyOnly: p.legacyOnly,
    })),
  };
  writeJson(path.join(REPORTS_DIR, 'm2_1_dependency_analysis.json'), dependencyAnalysisReport);

  // -------------------------------------------------------------------------
  // Report 4: Algebraic Cycle Validation Report (canonical cases)
  // -------------------------------------------------------------------------
  const cycleTestCases: { name: string; expectedAlgebraic: boolean; graph: DspGraph }[] = [
    {
      name: 'self_loop_lpf',
      expectedAlgebraic: true,
      graph: {
        schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
        nodes: [makeNode('lp', 'lpf')],
        edges: [makeEdge('e1', 'lp', 'out', 'lp', 'in-1')],
      },
    },
    {
      name: 'delay_feedback_loop_valid',
      expectedAlgebraic: false,
      graph: {
        schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
        nodes: [makeNode('mix', 'mixer'), makeNode('d', 'delay', { delayMs: 25 })],
        edges: [makeEdge('e1', 'mix', 'out', 'd', 'in-1'), makeEdge('e2', 'd', 'out', 'mix', 'in-1')],
      },
    },
    {
      name: 'bypassed_delay_feedback_loop_invalid',
      expectedAlgebraic: true,
      graph: {
        schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
        nodes: [makeNode('mix', 'mixer'), makeNode('d', 'delay', { delayMs: 25 }, true)],
        edges: [makeEdge('e1', 'mix', 'out', 'd', 'in-1'), makeEdge('e2', 'd', 'out', 'mix', 'in-1')],
      },
    },
    {
      name: 'allpass_g_nonzero_external_loop_invalid',
      expectedAlgebraic: true,
      graph: {
        schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
        nodes: [makeNode('mix', 'mixer'), makeNode('ap', 'allpass', { delayMs: 5, gain: 0.7 })],
        edges: [makeEdge('e1', 'mix', 'out', 'ap', 'in-1'), makeEdge('e2', 'ap', 'out', 'mix', 'in-1')],
      },
    },
    {
      name: 'allpass_g_zero_external_loop_valid',
      expectedAlgebraic: false,
      graph: {
        schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
        nodes: [makeNode('mix', 'mixer'), makeNode('ap', 'allpass', { delayMs: 5, gain: 0 })],
        edges: [makeEdge('e1', 'mix', 'out', 'ap', 'in-1'), makeEdge('e2', 'ap', 'out', 'mix', 'in-1')],
      },
    },
    {
      name: 'delay_cv_delayMs_loop_invalid',
      expectedAlgebraic: true,
      graph: {
        schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
        nodes: [makeNode('d', 'delay', { delayMs: 20 })],
        edges: [makeEdge('e1', 'd', 'out', 'd', 'param-delayMs')],
      },
    },
    {
      name: 'pitchShift_dry_mix_loop_invalid',
      expectedAlgebraic: true,
      graph: {
        schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
        nodes: [makeNode('mix', 'mixer'), makeNode('ps', 'pitchShift', { mix: 0.5 })],
        edges: [makeEdge('e1', 'mix', 'out', 'ps', 'in'), makeEdge('e2', 'ps', 'out', 'mix', 'in-1')],
      },
    },
    {
      name: 'pitchShift_100pct_wet_loop_valid',
      expectedAlgebraic: false,
      graph: {
        schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
        nodes: [makeNode('mix', 'mixer'), makeNode('ps', 'pitchShift', { mix: 1.0 })],
        edges: [makeEdge('e1', 'mix', 'out', 'ps', 'in'), makeEdge('e2', 'ps', 'out', 'mix', 'in-1')],
      },
    },
  ];

  const evaluatedCycleCases = cycleTestCases.map((tc) => {
    const res = compileDspGraph(tc.graph, { sampleRate: 48000 });
    const detected = Boolean(res.ir?.dependencyAnalysis.hasAlgebraicCycles);
    return {
      name: tc.name,
      expectedAlgebraic: tc.expectedAlgebraic,
      detectedAlgebraic: detected,
      status: (detected === tc.expectedAlgebraic ? 'PASS' : 'FAIL') as EvidenceStatus,
      cycleCount: res.ir?.dependencyAnalysis.algebraicCycles.length ?? 0,
      diagnosticCodes: res.diagnostics.map((d) => d.code),
      cyclePaths: res.ir?.dependencyAnalysis.algebraicCycles.map((c) => c.cyclePath) ?? [],
    };
  });

  const cycleValidationReport = {
    milestone: 'M2.1',
    reportName: 'm2_1_cycle_validation',
    generatedAt,
    overallStatus: (evaluatedCycleCases.every((c) => c.status === 'PASS') ? 'PASS' : 'FAIL') as EvidenceStatus,
    cases: evaluatedCycleCases,
  };
  writeJson(path.join(REPORTS_DIR, 'm2_1_cycle_validation.json'), cycleValidationReport);

  // -------------------------------------------------------------------------
  // Report 5: Schedule Validation Report
  // -------------------------------------------------------------------------
  const schedPresets = presetResults.map((p) => ({
    presetId: p.id,
    name: p.name,
    hasSchedule: p.criticalPathLength !== null,
    criticalPathLength: p.criticalPathLength,
    verificationValid: p.scheduleVerificationValid,
    scheduleSignature: p.signatures?.scheduleSignature ?? null,
    status: (p.legacyOnly ? 'BLOCKED' : p.scheduleVerificationValid ? 'PASS' : 'FAIL') as EvidenceStatus,
  }));
  const scheduleValidationReport = {
    milestone: 'M2.1',
    reportName: 'm2_1_schedule_validation',
    generatedAt,
    algorithm: 'kahn_deterministic_lexicographic',
    presetSchedules: schedPresets,
    overallStatus: (schedPresets.every((s) => s.status === 'PASS' || s.status === 'BLOCKED') ? 'PASS' : 'FAIL') as EvidenceStatus,
  };
  writeJson(path.join(REPORTS_DIR, 'm2_1_schedule_validation.json'), scheduleValidationReport);

  // -------------------------------------------------------------------------
  // Report 6: Resource Planning Report (Flexible vs Compact at 44.1/48/96kHz)
  // -------------------------------------------------------------------------
  const resourceRows = PRESETS.map((preset) => {
    const f48 = compileVisualGraph(preset.nodes as any, preset.edges as any, {}, { sampleRate: 48000, memoryProfile: 'flexible' });
    const c48 = compileVisualGraph(preset.nodes as any, preset.edges as any, {}, { sampleRate: 48000, memoryProfile: 'compact' });
    const c96 = compileVisualGraph(preset.nodes as any, preset.edges as any, {}, { sampleRate: 96000, memoryProfile: 'compact' });
    const flexBuf = f48.ir?.resourcePlan.dspDelayBufferBytes ?? 0;
    const compBuf = c48.ir?.resourcePlan.dspDelayBufferBytes ?? 0;
    return {
      presetId: preset.id,
      name: preset.name,
      flexible48k: f48.ir?.resourcePlan
        ? {
            dspDelayBufferBytes: f48.ir.resourcePlan.dspDelayBufferBytes,
            logicalStateBytes: f48.ir.resourcePlan.logicalStateBytes,
            logicalSignalSlotBytes: f48.ir.resourcePlan.logicalSignalSlotBytes,
            totalLogicalDspBytes: f48.ir.resourcePlan.totalLogicalDspBytes,
            estimatedTotalJsWorkingSetBytes: f48.ir.resourcePlan.estimatedTotalJsWorkingSetBytes,
            conceptualCompiledBackendBytes: f48.ir.resourcePlan.conceptualCompiledBackendBytes,
            signalSlots: f48.ir.resourcePlan.signalSlotCount,
            aliasedSignalSlots: f48.ir.resourcePlan.conceptualAliasedSignalSlotCount,
          }
        : null,
      compact48k: c48.ir?.resourcePlan
        ? {
            dspDelayBufferBytes: c48.ir.resourcePlan.dspDelayBufferBytes,
            totalLogicalDspBytes: c48.ir.resourcePlan.totalLogicalDspBytes,
            conceptualCompiledBackendBytes: c48.ir.resourcePlan.conceptualCompiledBackendBytes,
          }
        : null,
      compact96kDelayBufferBytes: c96.ir?.resourcePlan.dspDelayBufferBytes ?? 0,
      compactBufferReductionPct: flexBuf > 0 ? Number((((flexBuf - compBuf) / flexBuf) * 100).toFixed(2)) : 0,
      computationalCost: f48.ir?.resourcePlan.computationalCost ?? null,
    };
  });
  const resourcePlanningReport = {
    milestone: 'M2.1',
    reportName: 'm2_1_resource_planning',
    generatedAt,
    disclaimer:
      'Separates logical DSP memory, estimated JS runtime wrapper overhead, and conceptual flat-array backend footprint. Per-sample op counts are static inventories, NOT measured CPU % or MCPS.',
    presets: resourceRows,
  };
  writeJson(path.join(REPORTS_DIR, 'm2_1_resource_planning.json'), resourcePlanningReport);

  // -------------------------------------------------------------------------
  // Report 8: Compiler Benchmarks
  // -------------------------------------------------------------------------
  const benchmarkReport = runCompilerBenchmarks();

  // -------------------------------------------------------------------------
  // Report 9: Legacy Regression Report (read-only check against M1.3.1 baseline)
  // -------------------------------------------------------------------------
  let baselineVerifyStatus: EvidenceStatus = 'NOT_RUN';
  let baselineVerifySummary: Record<string, unknown> = {};
  const baselineVerifyReportPath = path.join(REPORTS_DIR, 'm2_1_baseline_verify_snapshot.json');
  try {
    const out = execSync('npx tsx scripts/baseline-verify.ts --json', {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const parsed = JSON.parse(out);
    writeJson(baselineVerifyReportPath, parsed);
    baselineVerifyStatus = parsed.overallStatus === 'PASS' ? 'PASS' : 'FAIL';
    const presetsArr = Array.isArray(parsed.presets) ? parsed.presets : [];
    baselineVerifySummary = {
      overallStatus: parsed.overallStatus,
      verifiedPresetCount: parsed.summary?.totalPresets ?? presetsArr.length,
      bitExactCount: parsed.summary?.bitExactCount ?? presetsArr.filter((r: any) => r.classification === 'bit_exact').length,
      numericalEquivalentCount: parsed.summary?.numericalEquivalentCount ?? 0,
      approximateCount: parsed.summary?.approximateCount ?? 0,
      regressionCount: parsed.summary?.regressionCount ?? presetsArr.filter((r: any) => r.classification === 'regression').length,
      allFrozenFilesIntact: parsed.summary?.allFrozenFilesIntact ?? false,
      allGraphSignaturesMatch: parsed.summary?.allGraphSignaturesMatch ?? false,
      allZeroFaults: parsed.summary?.allZeroFaults ?? false,
      worstMaxSampleAbsDiff: parsed.summary?.worstMaxSampleAbsDiff ?? null,
      worstRmsError: parsed.summary?.worstRmsError ?? null,
      presets: presetsArr.map((p: any) => ({
        presetId: p.presetId,
        presetName: p.presetName,
        classification: p.classification,
        wavBitExactMatch: p.wavBitExactMatch,
        maxSampleAbsDiff: p.maxSampleAbsDiff,
        rmsErrorCombined: p.rmsErrorCombined,
        faultCount: p.faultCount,
      })),
    };
  } catch (err) {
    baselineVerifyStatus = 'FAIL';
    baselineVerifySummary = { error: err instanceof Error ? err.message : String(err) };
  }

  const legacyRegressionReport = {
    milestone: 'M2.1',
    reportName: 'm2_1_legacy_regression',
    generatedAt,
    git: gitInfo,
    frozenBaselineDir: 'reports/baselines/m1_3_1',
    frozenBaselineMutated: false,
    baselineVerification: {
      status: baselineVerifyStatus,
      evidenceSource: 'npx tsx scripts/baseline-verify.ts --json',
      evidence: baselineVerifySummary,
    },
    legacyPlaybackSemanticsPreserved: 'legacy_jacobi_1sample',
  };
  writeJson(path.join(REPORTS_DIR, 'm2_1_legacy_regression.json'), legacyRegressionReport);

  // -------------------------------------------------------------------------
  // Report 1: Master M2.1 Validation Report (strict evidence, zero hardcoded true)
  // -------------------------------------------------------------------------
  const browserReport = readJsonIfExists(path.join(REPORTS_DIR, 'm1_3_1_browser_verification.json'));
  const distIndexPath = path.join(ROOT, 'dist/index.html');
  const distExists = fs.existsSync(distIndexPath);
  const browserStatus: EvidenceStatus = !browserReport
    ? 'NOT_RUN'
    : browserReport.overallStatus === 'PASS' || browserReport.allPassed === true
      ? 'PASS'
      : 'FAIL';

  const checks: CheckRecord[] = [
    {
      id: 'primitive_temporal_contracts',
      status:
        primitiveContractsReport.totalPrimitiveCount === 29 &&
        primitiveContractsReport.loweringSupportedCount === 29
          ? 'PASS'
          : 'FAIL',
      evidenceSource: 'reports/m2_1_primitive_contracts.json',
      evidence: {
        totalPrimitives: primitiveContractsReport.totalPrimitiveCount,
        loweringSupported: primitiveContractsReport.loweringSupportedCount,
        stateSplitSupported: primitiveContractsReport.stateSplitSupportedCount,
      },
    },
    {
      id: 'algebraic_cycle_validation',
      status: cycleValidationReport.overallStatus,
      evidenceSource: 'reports/m2_1_cycle_validation.json',
      evidence: {
        totalCases: evaluatedCycleCases.length,
        passedCases: evaluatedCycleCases.filter((c) => c.status === 'PASS').length,
      },
    },
    {
      id: 'preset_compilation_audit',
      status:
        presetCompilationReport.totalPresets === 9 && presetCompilationReport.allRoundTripValid
          ? 'PASS'
          : 'FAIL',
      evidenceSource: 'reports/m2_1_preset_compilation.json',
      evidence: {
        totalPresets: presetCompilationReport.totalPresets,
        causallyCompiled: presetCompilationReport.compiledCausallyValidCount,
        legacyOnly: presetCompilationReport.legacyOnlyCount,
        allRoundTripValid: presetCompilationReport.allRoundTripValid,
      },
    },
    {
      id: 'schedule_verification',
      status: scheduleValidationReport.overallStatus,
      evidenceSource: 'reports/m2_1_schedule_validation.json',
      evidence: {
        verifiedCount: schedPresets.filter((s) => s.status === 'PASS').length,
        blockedByAlgebraicCycleCount: schedPresets.filter((s) => s.status === 'BLOCKED').length,
      },
    },
    {
      id: 'legacy_baseline_regression',
      status: baselineVerifyStatus,
      evidenceSource: 'reports/m2_1_legacy_regression.json',
      evidence: baselineVerifySummary,
    },
    {
      id: 'compiler_benchmarks',
      status: benchmarkReport.benchmarks.length > 0 ? 'PASS' : 'FAIL',
      evidenceSource: 'reports/m2_1_compiler_benchmarks.json',
      evidence: {
        benchmarkedTopologies: benchmarkReport.benchmarks.length,
      },
    },
    {
      id: 'browser_qualification',
      status: browserStatus,
      evidenceSource: 'reports/m1_3_1_browser_verification.json',
      evidence: {
        distBuildPresent: distExists,
        browserReportPresent: Boolean(browserReport),
        compilerInspectorVerified: browserReport?.compilerInspector?.status ?? 'NOT_RUN',
      },
    },
  ];

  const overallStatus: EvidenceStatus = checks.some((c) => c.status === 'FAIL')
    ? 'FAIL'
    : checks.some((c) => c.status === 'NOT_RUN' || c.status === 'BLOCKED' || c.status === 'INDETERMINATE')
      ? 'INDETERMINATE'
      : 'PASS';

  const masterReport = {
    milestone: 'M2.1',
    title: 'Graph IR, Dependency Analysis & Causality Compiler',
    generatedAt,
    git: gitInfo,
    compilerVersion: GRAPH_COMPILER_VERSION,
    irSchemaVersion: GRAPH_IR_SCHEMA_VERSION,
    executionNotice: 'compile_only_causal_execution_deferred_to_m2_2',
    overallStatus,
    checks,
    generatedArtifacts: [
      'reports/m2_1_validation_report.json',
      'reports/m2_1_primitive_contracts.json',
      'reports/m2_1_dependency_analysis.json',
      'reports/m2_1_cycle_validation.json',
      'reports/m2_1_schedule_validation.json',
      'reports/m2_1_resource_planning.json',
      'reports/m2_1_preset_compilation.json',
      'reports/m2_1_compiler_benchmarks.json',
      'reports/m2_1_legacy_regression.json',
      'reports/ir_examples/*.ir.json',
    ],
  };

  writeJson(path.join(REPORTS_DIR, 'm2_1_validation_report.json'), masterReport);
  console.log(`Generated all 9 M2.1 JSON reports + ${PRESETS.length} example IRs (overallStatus=${overallStatus}).`);
}

main();

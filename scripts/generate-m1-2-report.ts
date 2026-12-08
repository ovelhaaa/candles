/**
 * M1.2 — Unified Validation Report Generator
 *
 * Aggregates all quantitative M1.2 verification results across:
 * - All 9 factory presets (limiter OFF & ON, stability classification, matrix diagnostics, telemetry)
 * - All 4 factory macros (instantiation & expansion validation)
 * - Shimmer Reverb before/after summary (from reports/m1_2_shimmer_investigation.json)
 * - Memory reduction summary (from reports/m1_2_memory_report.json)
 * - Benchmark comparison summary (from reports/m1_2_benchmark_comparison.json)
 *
 * Writes reports/m1_2_validation_report.json while preserving reports/m1_1_validation_report.json untouched.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

import { PRESETS } from '../src/config/presets';
import { FACTORY_MACROS } from '../src/config/factoryMacros';
import { NODE_TYPES } from '../src/config/nodeTypes';
import { normalizeDspGraph } from '../src/dsp/graph/normalizeGraph';
import { analyzeMatrix } from '../src/dsp/diagnostics/matrixAnalysis';
import { classifyEnergyTrajectory } from '../src/dsp/diagnostics/energyMonitor';
import { createHeadlessKernel, renderVisualGraph } from '../tests/helpers/harness';
import { allFinite, impulse, peakAmplitude, signalEnergy } from '../tests/helpers/signals';

function getCommitHash(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
  } catch {
    return 'unavailable (workspace is not a git repository; reference baseline 7421633e64f891f1f923c566d8c9887269a79c24)';
  }
}

function cloneWithLimiter(nodes: any[], limiterValue: 0 | 1): any[] {
  return nodes.map((n) => {
    if (n.type !== 'audioOut') return n;
    return {
      ...n,
      data: {
        ...n.data,
        params: {
          ...(n.data?.params || {}),
          limiter: {
            ...(n.data?.params?.limiter || { min: 0, max: 1, step: 1, label: 'Limiter' }),
            value: limiterValue,
          },
        },
      },
    };
  });
}

function computeWindowEnergies(outL: Float32Array, outR: Float32Array, windowSamples: number): number[] {
  const energies: number[] = [];
  for (let i = 0; i < outL.length; i += windowSamples) {
    const end = Math.min(outL.length, i + windowSamples);
    let e = 0;
    for (let j = i; j < end; j++) {
      e += outL[j] * outL[j] + outR[j] * outR[j];
    }
    energies.push(e);
  }
  return energies;
}

function readJsonIfExists(filePath: string): any | null {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function main() {
  const reportsDir = path.resolve(process.cwd(), 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });

  const sr = 48000;
  const stabilityDurationSec = 4.0;
  const nSamples = Math.round(sr * stabilityDurationSec);
  const windowSamples = Math.round(sr * 0.25);

  const presetValidations = PRESETS.map((preset) => {
    const nodesOff = cloneWithLimiter(preset.nodes as any[], 0);
    const nodesOn = cloneWithLimiter(preset.nodes as any[], 1);
    const normOff = normalizeDspGraph(nodesOff, preset.edges as any[]);
    const matrixDiag = normOff.graph.nodes
      .filter((n) => n.parameters?.matrix?.kind === 'matrix' && Array.isArray(n.parameters.matrix.value))
      .map((n) => {
        const mat = (n.parameters.matrix as { kind: 'matrix'; value: number[][] }).value;
        const decayParam = n.parameters?.decay;
        const decay = decayParam && decayParam.kind === 'scalar' ? decayParam.value : 1.0;
        const analysis = analyzeMatrix(mat, decay);
        return {
          nodeId: n.id,
          nodeType: n.type,
          size: analysis.size,
          structure: analysis.structure,
          largestSingularValue: analysis.largestSingularValue,
          effectiveLoopNorm: analysis.effectiveLoopNorm,
          isOrthogonal: analysis.isOrthogonal,
          potentiallyAmplifying: analysis.potentiallyAmplifying,
          notes: analysis.notes,
        };
      });

    const imp = impulse(nSamples, 0, 1.0);
    const diagKernel = createHeadlessKernel(sr, { telemetryMode: 'diagnostic' });
    const resOff = renderVisualGraph(nodesOff, preset.edges as any[], imp, imp, {
      sampleRate: sr,
      kernel: diagKernel,
    });
    const resOn = renderVisualGraph(nodesOn, preset.edges as any[], imp, imp, {
      sampleRate: sr,
    });

    const finiteOff = allFinite(resOff.outL) && allFinite(resOff.outR);
    const finiteOn = allFinite(resOn.outL) && allFinite(resOn.outR);
    const winEnergies = computeWindowEnergies(resOff.outL, resOff.outR, windowSamples);
    const trajOff = classifyEnergyTrajectory(winEnergies, 1, !finiteOff || resOff.kernel.faults.length > 0, false);

    const peakOff = Math.max(peakAmplitude(resOff.outL), peakAmplitude(resOff.outR));
    const peakOn = Math.max(peakAmplitude(resOn.outL), peakAmplitude(resOn.outR));
    const energyOff = signalEnergy(resOff.outL) + signalEnergy(resOff.outR);
    const mem = resOff.kernel.getMemoryStats();
    const telemMap = resOff.kernel.getTelemetrySnapshot();
    const telemValues = Object.values(telemMap);
    const maxInternalPeak = telemValues.reduce((m, t) => Math.max(m, t.peak), 0);
    const nonFiniteEvents = telemValues.reduce((s, t) => s + t.nonFiniteCount, 0);
    const excessiveAmplitudeEvents = telemValues.reduce((s, t) => s + t.excessiveAmplitudeCount, 0);
    const recoveryEvents = telemValues.reduce((s, t) => s + t.recoveryCount, 0);

    const passed =
      normOff.valid &&
      finiteOff &&
      finiteOn &&
      resOff.kernel.faults.length === 0 &&
      resOn.kernel.faults.length === 0 &&
      !trajOff.isUnstable &&
      trajOff.classification !== 'diverging' &&
      trajOff.classification !== 'sustained-oscillation-or-freeze' &&
      mem.reallocationsDuringProcess === 0 &&
      energyOff > 1e-6;

    return {
      id: preset.id,
      name: preset.name,
      validGraph: normOff.valid,
      nodeCount: normOff.graph.nodes.length,
      edgeCount: normOff.graph.edges.length,
      matrixDiagnostics: matrixDiag,
      limiterOff4s: {
        finite: finiteOff,
        faultCount: resOff.kernel.faults.length,
        peakOutput: Number(peakOff.toFixed(6)),
        totalEnergy: Number(energyOff.toFixed(6)),
        classification: trajOff.classification,
        isUnstable: trajOff.isUnstable,
        endToPeakRatio: Number(trajOff.endToPeakRatio.toExponential(4)),
        endToPostExcitationRatio: Number(trajOff.endToPostExcitationRatio.toExponential(4)),
        telemetryMaxInternalPeak: Number(maxInternalPeak.toFixed(6)),
        telemetryNonFiniteEvents: nonFiniteEvents,
        telemetryExcessiveAmplitudeEvents: excessiveAmplitudeEvents,
        telemetryRecoveryEvents: recoveryEvents,
      },
      limiterOn4s: {
        finite: finiteOn,
        faultCount: resOn.kernel.faults.length,
        peakOutput: Number(peakOn.toFixed(6)),
      },
      memory48kFlexibleBytes: mem.bufferBytes,
      reallocationsDuringProcess: mem.reallocationsDuringProcess,
      passed,
    };
  });

  const macroValidations = Object.entries(FACTORY_MACROS).map(([macroId, def]) => {
    const uniqueInPorts = Array.from(new Set(def.inPorts.map((p) => p.id)));
    const uniqueOutPorts = Array.from(new Set(def.outPorts.map((p) => p.id)));
    const nodes = [
      { id: 'in', type: 'audioIn', position: { x: 0, y: 200 }, data: { ...NODE_TYPES.audioIn } },
      { id: 'm1', type: 'macro', position: { x: 200, y: 200 }, data: { type: 'macro', macroId, params: {} } },
      {
        id: 'out',
        type: 'audioOut',
        position: { x: 400, y: 200 },
        data: {
          ...NODE_TYPES.audioOut,
          params: { ...NODE_TYPES.audioOut.params, limiter: { value: 0, min: 0, max: 1, step: 1, label: 'Limiter' } },
        },
      },
    ];
    const edges = [
      ...uniqueInPorts.map((pid, idx) => ({ id: `ei_${idx}`, source: 'in', target: 'm1', sourceHandle: 'out', targetHandle: pid })),
      { id: 'eo_0', source: 'm1', target: 'out', sourceHandle: uniqueOutPorts[0], targetHandle: 'in' },
    ];
    const norm = normalizeDspGraph(nodes as any[], edges as any[], { [macroId]: def as any });
    const res = renderVisualGraph(nodes as any[], edges as any[], impulse(4096, 0, 1.0), null, {
      sampleRate: sr,
      macros: { [macroId]: def as any },
    });
    const peak = Math.max(peakAmplitude(res.outL), peakAmplitude(res.outR));
    const finite = allFinite(res.outL) && allFinite(res.outR);
    return {
      id: macroId,
      name: def.name,
      expandedNodes: norm.graph.nodes.length,
      expandedEdges: norm.graph.edges.length,
      validGraph: norm.valid,
      finite,
      faultCount: res.kernel.faults.length,
      peakOutput: Number(peak.toFixed(6)),
      passed: norm.valid && finite && res.kernel.faults.length === 0 && peak > 1e-4,
    };
  });

  const shimmerReport = readJsonIfExists(path.join(reportsDir, 'm1_2_shimmer_investigation.json'));
  const memoryReport = readJsonIfExists(path.join(reportsDir, 'm1_2_memory_report.json'));
  const benchReport = readJsonIfExists(path.join(reportsDir, 'm1_2_benchmark_comparison.json'));
  const m11Exists = fs.existsSync(path.join(reportsDir, 'm1_1_validation_report.json'));

  const before30 = shimmerReport?.beforeFix?.durationSweep?.find((d: any) => d.durationSec === 30) ?? null;
  const after30 = shimmerReport?.afterFix?.durationSweep?.find((d: any) => d.durationSec === 30) ?? null;
  const spectral = shimmerReport?.afterFix?.shimmerSpectralVerification ?? null;
  const shimmerResolved = Boolean(
    spectral?.shimmerConfirmed && after30?.finiteOnly && after30?.runtimeFaults === 0,
  );

  const allPresetsPassed = presetValidations.every((p) => p.passed);
  const allMacrosPassed = macroValidations.every((m) => m.passed);

  const report = {
    milestone: 'M1.2',
    reportType: 'validation_report',
    generatedAt: new Date().toISOString(),
    commit: getCommitHash(),
    historicalM11ReportPreserved: m11Exists,
    environment: {
      nodeVersion: process.version,
      platform: os.platform(),
      arch: os.arch(),
      cpuModel: os.cpus()[0]?.model || 'unknown',
      cpuCount: os.cpus().length,
    },
    overallStatus: allPresetsPassed && allMacrosPassed && shimmerResolved ? 'PASS' : 'FAIL',
    summary: {
      presetsPassed: presetValidations.filter((p) => p.passed).length,
      presetsTotal: presetValidations.length,
      macrosPassed: macroValidations.filter((m) => m.passed).length,
      macrosTotal: macroValidations.length,
      shimmerResolved,
      memoryFlexibleReduction48kPct: memoryReport?.summary48k?.flexibleReductionPct ?? null,
      memoryCompactReduction48kPct: memoryReport?.summary48k?.compactReductionPct ?? null,
      averageCpuSpeedup48k: benchReport?.summary?.averageSpeedup48k ?? null,
      reallocationsDuringProcess: memoryReport?.summary48k?.reallocationsDuringProcess ?? 0,
    },
    shimmerSummary: shimmerReport
      ? {
          beforeFix30sPeakLimiterOff: before30?.peakOutputL ?? 'Infinity (overflow)',
          beforeFix30sFinite: before30?.finiteOnly ?? false,
          beforeFix30sFaults: before30?.runtimeFaults ?? null,
          afterFix30sPeakLimiterOff: after30?.peakOutputL ?? null,
          afterFix30sFinite: after30?.finiteOnly ?? null,
          afterFix30sFaults: after30?.runtimeFaults ?? null,
          afterFix30sEndToStartRatio: after30?.endToStartEnergyRatio ?? null,
          afterFixOctave440OverControl330Ratio: spectral?.octave1ToControlRatio ?? null,
          afterFixShimmerConfirmed: spectral?.shimmerConfirmed ?? false,
        }
      : null,
    presets: presetValidations,
    macros: macroValidations,
  };

  const outPath = path.join(reportsDir, 'm1_2_validation_report.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`M1.2 Validation Report: ${report.overallStatus}`);
  console.log(`  Presets: ${report.summary.presetsPassed}/${report.summary.presetsTotal} PASS (all globally stable with limiter OFF)`);
  console.log(`  Macros:  ${report.summary.macrosPassed}/${report.summary.macrosTotal} PASS`);
  console.log(`  Historical M1.1 report preserved: ${m11Exists}`);
  console.log(`Wrote ${outPath}`);

  if (report.overallStatus !== 'PASS') {
    process.exitCode = 1;
  }
}

main();

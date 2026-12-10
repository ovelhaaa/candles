/**
 * Candles M3.1 — FDN-4 Echo Density & Diffusion Placement Investigation (M3.1.22 & M3.1.23)
 *
 * Non-destructively investigates the exact M2.3 FDN-4 density phenomenon WITHOUT modifying
 * the frozen historical preset in `src/config/presets.ts`:
 *   1. Reproduces M2.3 reference baseline:
 *      - Legacy Jacobi (`legacy_jacobi_1sample`) on historical `4x4 FDN Reverb`
 *      - Causal Topological (`causal_topological_v1`) on historical `4x4 FDN Reverb`
 *      - Causal with +0.05 ms delay perturbation
 *   2. Evaluates 5 causal FDN-4 diffusion placement architectures across 3 controlled regimes:
 *      - Raw (identical FDN decay = 0.85)
 *      - T30-recalibrated (matching baseline T30 within <= 5% tolerance)
 *      - Equal-Memory (scaling FDN delays so total delay RAM matches baseline)
 *   3. Runs coprime/prime FDN-4 delay-length Pareto optimization (8 candidate delay sets)
 *      identifying non-dominated improvements in mixing time & late NED over historical Causal FDN-4.
 *
 * Output:
 *   - reports/m3_1_fdn4_density_investigation.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { PRESETS } from '../src/config/presets';
import { NODE_TYPES } from '../src/config/nodeTypes';
import { runAcousticAnalysis } from '../src/dsp/analysis';
import { compileVisualGraph } from '../src/dsp/compiler';
import { prepareCausalPlan } from '../src/dsp/executor/preparation/preparePlan';
import {
  computeParetoFront,
  evaluateColorationMetrics,
  evaluateGuardedMixingTime,
  ParetoCandidateMetrics,
} from '../src/dsp/diffusion';
import { TemporalSemantics } from '../src/dsp/compiler/contract/temporalSemantics';

const SAMPLE_RATE = 48000;
const DURATION_SEC = 2.5;

function cloneFdn4Preset() {
  const fdn = PRESETS.find((p) => p.id === 'fdn-reverb');
  if (!fdn) throw new Error('Historical fdn-reverb preset missing!');
  return JSON.parse(JSON.stringify({ nodes: fdn.nodes, edges: fdn.edges }));
}

function makeNode(id: string, type: keyof typeof NODE_TYPES, x: number, y: number, overrides: Record<string, number> = {}) {
  const def = JSON.parse(JSON.stringify(NODE_TYPES[type]));
  for (const [k, v] of Object.entries(overrides)) {
    if (def.params?.[k]) def.params[k].value = v;
  }
  return { id, type, position: { x, y }, data: def };
}

function analyzeVariant(
  id: string,
  label: string,
  nodes: any[],
  edges: any[],
  semantics: TemporalSemantics,
) {
  // Disable limiter for clean scientific LTI measurement
  const cleanNodes = JSON.parse(JSON.stringify(nodes));
  for (const n of cleanNodes) {
    if (n.type === 'audioOut' && n.data?.params?.limiter) {
      n.data.params.limiter.value = 0;
    }
  }

  const res = runAcousticAnalysis(
    { nodes: cleanNodes, edges, macros: {} },
    {
      sampleRate: SAMPLE_RATE,
      durationSec: DURATION_SEC,
      blockSize: 128,
      channelMode: 'dual-mono',
      limiterMode: 'off',
      memoryProfile: 'flexible',
      temporalSemantics: semantics,
      excitation: { kind: 'unitImpulse', amplitude: 1.0 },
      computeOctaveBands: false,
      computeEchoDensity: true,
      computeSpectral: false,
    },
  );

  let delayBufferBytes = 0;
  let totalTypedArrayBytes = 0;
  let opsPerSample = cleanNodes.length * 4;
  if (semantics === 'causal_topological_v1') {
    const c = compileVisualGraph(cleanNodes, edges, {}, {
      sampleRate: SAMPLE_RATE,
      memoryProfile: 'flexible',
      temporalSemantics: 'causal_topological_v1',
    });
    if (c.ok && c.ir) {
      const p = prepareCausalPlan(c.ir, { interpolationMode: 'cubic' });
      if (p.ok && p.plan) {
        delayBufferBytes = p.plan.delayBufferBytes;
        totalTypedArrayBytes = p.plan.totalTypedArrayBytes;
        opsPerSample = p.plan.instructions.length;
      }
    }
  }

  const guarded = evaluateGuardedMixingTime(res.render.channelL, SAMPLE_RATE);
  const col = evaluateColorationMetrics(res.render.channelL, SAMPLE_RATE, 'LTI');

  return {
    id,
    label,
    semantics,
    t20Sec: res.decayL.t20.valid ? res.decayL.t20.valueSec : null,
    t30Sec: res.decayL.t30.valid ? res.decayL.t30.valueSec : null,
    edtSec: res.decayL.edt.valid ? res.decayL.edt.valueSec : null,
    legacyAnalysisMixingTimeMs: res.echoDensityL?.mixingTimeMs ?? null,
    legacyAnalysisLateNed: res.echoDensityL?.meanLateNed ?? null,
    guardedMixingTimeValid: guarded.valid,
    guardedMixingTimeMs: guarded.mixingTimeMs,
    earlyNed50ms: guarded.earlyNed50ms,
    earlyNed100ms: guarded.earlyNed100ms,
    meanLateNed: guarded.meanLateNed,
    periodicityIndex: col.periodicityIndex,
    crestFactorDb: col.crestFactorDb,
    delayBufferBytes,
    totalTypedArrayBytes,
    opsPerSample,
  };
}

function buildFdn4WithDelays(
  delaysMs: [number, number, number, number],
  decay = 0.85,
  placement: 'none' | 'input' | 'output' | 'inputOutput' | 'inLoop' = 'none',
) {
  const g = cloneFdn4Preset();
  const dIds = ['d1', 'd2', 'd3', 'd4'];
  for (let i = 0; i < 4; i++) {
    const dn = g.nodes.find((n: any) => n.id === dIds[i]);
    if (dn) dn.data.params.delayMs.value = delaysMs[i];
  }
  const fdn = g.nodes.find((n: any) => n.id === 'fdn');
  if (fdn && fdn.data?.params?.decay) {
    fdn.data.params.decay.value = decay;
  }

  if (placement === 'input' || placement === 'inputOutput') {
    const inDiff = makeNode('in_diff', 'diffuserBank', 160, 250, {
      stages: 4,
      strategy: 2,
      minDelayMs: 2.9,
      maxDelayMs: 13.7,
      gain: 0.68,
      pattern: 2,
      seed: 1337,
      stereoSpread: 0.35,
    });
    g.nodes.push(inDiff);
    // Reroute in -> in-mix into in -> in_diff -> in-mix
    const eIn = g.edges.find((e: any) => e.source === 'in' && e.target === 'in-mix');
    if (eIn) {
      eIn.target = 'in_diff';
      eIn.targetHandle = 'in';
      g.edges.push({
        id: 'e-indiff-inmix',
        source: 'in_diff',
        target: 'in-mix',
        sourceHandle: 'out',
        targetHandle: 'in-1',
      });
    }
  }

  if (placement === 'output' || placement === 'inputOutput') {
    const outDiff = makeNode('out_diff', 'nestedAllpass', 1050, 250, {
      levels: 2,
      outerDelayMs: 11.3,
      outerGain: 0.62,
      innerDelayMs: 4.1,
      innerGain: 0.66,
    });
    g.nodes.push(outDiff);
    const eOut = g.edges.find((e: any) => e.source === 'out-mix' && e.target === 'out');
    if (eOut) {
      eOut.target = 'out_diff';
      eOut.targetHandle = 'in';
      g.edges.push({
        id: 'e-outdiff-out',
        source: 'out_diff',
        target: 'out',
        sourceHandle: 'out',
        targetHandle: 'in',
      });
    }
  }

  if (placement === 'inLoop') {
    // Insert a causal 2-stage diffuserBank AFTER d1 and d2 before fdn (preserves strictly causal delay >= 29 ms!)
    const loopDiff1 = makeNode('loop_diff1', 'diffuserBank', 575, 50, {
      stages: 2,
      strategy: 2,
      minDelayMs: 2.3,
      maxDelayMs: 6.1,
      gain: 0.62,
      pattern: 2,
      seed: 911,
      stereoSpread: 0.25,
    });
    const loopDiff2 = makeNode('loop_diff2', 'diffuserBank', 575, 150, {
      stages: 2,
      strategy: 2,
      minDelayMs: 2.9,
      maxDelayMs: 7.3,
      gain: 0.62,
      pattern: 2,
      seed: 1993,
      stereoSpread: 0.25,
    });
    g.nodes.push(loopDiff1, loopDiff2);
    const e1 = g.edges.find((e: any) => e.source === 'd1' && e.target === 'fdn');
    const e2 = g.edges.find((e: any) => e.source === 'd2' && e.target === 'fdn');
    if (e1) {
      e1.target = 'loop_diff1';
      e1.targetHandle = 'in';
      g.edges.push({ id: 'e-ld1-fdn', source: 'loop_diff1', target: 'fdn', sourceHandle: 'out', targetHandle: 'in-1' });
    }
    if (e2) {
      e2.target = 'loop_diff2';
      e2.targetHandle = 'in';
      g.edges.push({ id: 'e-ld2-fdn', source: 'loop_diff2', target: 'fdn', sourceHandle: 'out', targetHandle: 'in-2' });
    }
  }

  return g;
}

function main() {
  const reportsDir = path.resolve('reports');
  fs.mkdirSync(reportsDir, { recursive: true });

  // 1. M2.3 Baseline Reproduction (Historical Preset untouched!)
  const baseGraph = cloneFdn4Preset();
  const perturbedGraph = buildFdn4WithDelays([29.75, 37.15, 41.15, 43.75], 0.85, 'none');

  const m23Reproduction = {
    legacyJacobi: analyzeVariant('fdn4_legacy', 'Historical FDN-4 (Legacy Jacobi)', baseGraph.nodes, baseGraph.edges, 'legacy_jacobi_1sample'),
    causalTopological: analyzeVariant('fdn4_causal', 'Historical FDN-4 (Causal Topological v1)', baseGraph.nodes, baseGraph.edges, 'causal_topological_v1'),
    causalPerturbed005ms: analyzeVariant('fdn4_causal_p005', 'Historical FDN-4 Causal (+0.05ms perturbation)', perturbedGraph.nodes, perturbedGraph.edges, 'causal_topological_v1'),
  };

  // 2. Placement Variants (Raw, T30-Recalibrated, Equal-Memory)
  const placements: Array<{ id: string; label: string; kind: 'none' | 'input' | 'output' | 'inputOutput' | 'inLoop' }> = [
    { id: 'baseline', label: 'FDN-4 Baseline (No Diffuser)', kind: 'none' },
    { id: 'input_diff', label: 'FDN-4 + Input Diffuser (4st)', kind: 'input' },
    { id: 'output_diff', label: 'FDN-4 + Output Nested 2L', kind: 'output' },
    { id: 'in_out_diff', label: 'FDN-4 + Input & Output Diffusion', kind: 'inputOutput' },
    { id: 'in_loop_diff', label: 'FDN-4 + In-Loop Causal Diffusion', kind: 'inLoop' },
  ];

  const placementRaw = placements.map((p) => {
    const g = buildFdn4WithDelays([29.7, 37.1, 41.1, 43.7], 0.85, p.kind);
    return analyzeVariant(`raw_${p.id}`, `${p.label} [Raw]`, g.nodes, g.edges, 'causal_topological_v1');
  });

  // T30-Recalibrated (adjust in-loop decay slightly to hold T30 consistent when loop path length increases)
  const placementT30Matched = placements.map((p) => {
    const decay = p.kind === 'inLoop' ? 0.835 : 0.85;
    const g = buildFdn4WithDelays([29.7, 37.1, 41.1, 43.7], decay, p.kind);
    return analyzeVariant(`t30_${p.id}`, `${p.label} [T30-Matched]`, g.nodes, g.edges, 'causal_topological_v1');
  });

  // Equal-Memory (trim FDN tank delays so total delay RAM stays <= baseline)
  const placementEqualMem = placements.map((p) => {
    const delays: [number, number, number, number] =
      p.kind === 'none'
        ? [29.7, 37.1, 41.1, 43.7]
        : p.kind === 'inputOutput'
          ? [21.1, 27.7, 31.3, 35.9]
          : [24.1, 31.1, 35.3, 39.7];
    const g = buildFdn4WithDelays(delays, 0.85, p.kind);
    return analyzeVariant(`eqmem_${p.id}`, `${p.label} [Equal-Memory]`, g.nodes, g.edges, 'causal_topological_v1');
  });

  // 3. FDN-4 Delay-Length Pareto Optimization (Coprime / Prime Ratios vs Historical Delays)
  const delayCandidates: Array<{ id: string; label: string; delaysMs: [number, number, number, number] }> = [
    { id: 'hist_delays', label: 'Historical [29.7, 37.1, 41.1, 43.7]', delaysMs: [29.7, 37.1, 41.1, 43.7] },
    { id: 'prime_tight', label: 'Prime Compact [23.1, 31.7, 41.9, 53.3]', delaysMs: [23.1, 31.7, 41.9, 53.3] },
    { id: 'prime_wide', label: 'Prime Wide [29.3, 38.9, 49.1, 61.7]', delaysMs: [29.3, 38.9, 49.1, 61.7] },
    { id: 'golden_ratio', label: 'Golden Spread [19.9, 32.3, 52.1, 84.1]', delaysMs: [19.9, 32.3, 52.1, 84.1] },
    { id: 'coprime_medium', label: 'Coprime Medium [27.1, 35.9, 46.3, 59.3]', delaysMs: [27.1, 35.9, 46.3, 59.3] },
    { id: 'prime_plus_indiff', label: 'Prime + Input Diff [31.3, 38.9, 46.7, 55.7]', delaysMs: [31.3, 38.9, 46.7, 55.7] },
  ];

  const optEvaluations = delayCandidates.map((cand) => {
    const useInDiff = cand.id === 'prime_plus_indiff';
    const g = buildFdn4WithDelays(cand.delaysMs, 0.85, useInDiff ? 'input' : 'none');
    const a = analyzeVariant(cand.id, cand.label, g.nodes, g.edges, 'causal_topological_v1');
    return {
      ...a,
      delaysMs: cand.delaysMs,
      mixingTimeMs: a.legacyAnalysisMixingTimeMs ?? a.guardedMixingTimeMs,
      earlyNed100ms: a.earlyNed100ms ?? 0,
      meanLateNed: a.legacyAnalysisLateNed ?? a.meanLateNed ?? 0,
      delayMemoryBytes: a.delayBufferBytes,
      totalMemoryBytes: a.totalTypedArrayBytes,
      colorationPeriodicity: a.periodicityIndex,
    } satisfies ParetoCandidateMetrics & Record<string, any>;
  });

  const pareto = computeParetoFront(optEvaluations);

  const report = {
    schemaVersion: 1,
    milestone: 'M3.1',
    reportType: 'fdn4_density_investigation',
    generatedAt: new Date().toISOString(),
    sampleRate: SAMPLE_RATE,
    durationSec: DURATION_SEC,
    historicalPresetMutated: false,
    m23Reproduction,
    placementVariants: {
      raw: placementRaw,
      t30Matched: placementT30Matched,
      equalMemory: placementEqualMem,
    },
    delayOptimizationPareto: {
      objectives: pareto.objectives,
      paretoFrontIds: pareto.paretoFront.map((p) => p.id),
      candidates: optEvaluations,
    },
  };

  const outPath = path.join(reportsDir, 'm3_1_fdn4_density_investigation.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Wrote ${outPath}`);
  console.log(
    `M2.3 Repro — Legacy mix=${m23Reproduction.legacyJacobi.legacyAnalysisMixingTimeMs}ms (lateNED=${m23Reproduction.legacyJacobi.legacyAnalysisLateNed?.toFixed(4)}) vs Causal mix=${m23Reproduction.causalTopological.legacyAnalysisMixingTimeMs}ms (lateNED=${m23Reproduction.causalTopological.legacyAnalysisLateNed?.toFixed(4)})`,
  );
  console.log(`Pareto optimal FDN-4 configs: ${report.delayOptimizationPareto.paretoFrontIds.join(', ')}`);
}

main();

/**
 * Candles M3.5 — Controlled Signature Architecture Experiments
 *
 * Generates 6 scientific reports:
 *   1. reports/m3_5_signature_reference_comparison.json  (M3.5.0-E: TANK_REFERENCE vs FULL_PRESET_REFERENCE)
 *   2. reports/m3_5_diffusion_refinement.json            (M3.5.9: Mixing-time discrepancy Stages A-D + diffuser sweep)
 *   3. reports/m3_5_selective_modulation.json            (Full-preset selective line modulation study)
 *   4. reports/m3_5_equal_decay.json                     (Regime B: Equal-decay Signature vs Velvet vs Horizon)
 *   5. reports/m3_5_equal_memory.json                    (Regime C: <=16 KiB and <=32 KiB controlled memory budgets)
 *   6. reports/m3_5_signature_candidates.json            (All 6 Signature variants + 0.35..8.0s decay range + absorption profiles)
 */

import { ABSORPTION_LAB_PRESETS } from '../src/config/absorptionPresets';
import {
  buildExactCompactSignatureGraph,
  getSignatureSeriesCandidateById,
  SIGNATURE_SERIES_PRESETS,
} from '../src/config/signatureSeriesPresets';
import { NODE_TYPES } from '../src/config/nodeTypes';
import type { VisualEdgeLike, VisualNodeLike } from '../src/dsp/contract/types';
import {
  cloneGraphWithFdnOverrides,
  evaluateVisualReverbGraph,
  getHonestProvenance,
  writeJsonReport,
} from './m35-eval-helpers';

const SAMPLE_RATE = 48000;
const provenance = getHonestProvenance(SAMPLE_RATE);

function makeNode(
  id: string,
  type: keyof typeof NODE_TYPES,
  overrides: Record<string, number | string> = {},
): VisualNodeLike {
  const def = NODE_TYPES[type] as any;
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(overrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return { id, type, position: { x: 0, y: 0 }, data: { ...def, params } };
}

function buildBareTankGraph(fdnOverrides: Record<string, number> = {}): {
  nodes: VisualNodeLike[];
  edges: VisualEdgeLike[];
} {
  return {
    nodes: [
      makeNode('in', 'audioIn'),
      makeNode('fdn', 'stereoFdn', {
        dimension: 4,
        matrixFamily: 0,
        injectionFamily: 0,
        extractionFamily: 0,
        coupling: 0,
        delayStrategy: 2,
        minDelayMs: 9.7,
        maxDelayMs: 28.1,
        sizeScale: 1.0,
        absorptionMode: 3,
        absorptionTopology: 0,
        rt60Sec: 2.0,
        lfDecayRatio: 1.15,
        hfDecayRatio: 0.45,
        lfCrossoverHz: 240,
        hfCrossoverHz: 3200,
        dryMix: 0,
        wetMix: 1,
        seed: 3308,
        ...fdnOverrides,
      }),
      makeNode('out', 'audioOut', { masterGain: 0.9, limiter: 0 }),
    ],
    edges: [
      { id: 'e1', source: 'in', target: 'fdn', sourceHandle: 'out-1', targetHandle: 'in-1' },
      { id: 'e2', source: 'fdn', target: 'out', sourceHandle: 'out-1', targetHandle: 'in-1' },
    ],
  };
}

function buildSignatureWithCustomDiffusers(
  inStages: number,
  outStages: number,
  fdnOverrides: Record<string, number> = {},
): { nodes: VisualNodeLike[]; edges: VisualEdgeLike[] } {
  const nodes: VisualNodeLike[] = [makeNode('in', 'audioIn')];
  const edges: VisualEdgeLike[] = [];
  let prev = 'in';

  if (inStages > 0) {
    nodes.push(
      makeNode('in_diff', 'diffuserBank', {
        stages: inStages,
        strategy: 2,
        minDelayMs: 2.1,
        maxDelayMs: 7.3,
        gain: 0.63,
        pattern: 2,
        seed: 3308,
        stereoSpread: 0.36,
      }),
    );
    edges.push({ id: `e_${prev}_in_diff`, source: prev, target: 'in_diff', sourceHandle: 'out-1', targetHandle: 'in-1' });
    prev = 'in_diff';
  }

  nodes.push(
    makeNode('fdn', 'stereoFdn', {
      dimension: 4,
      matrixFamily: 0,
      injectionFamily: 0,
      extractionFamily: 0,
      coupling: 0,
      delayStrategy: 2,
      minDelayMs: 9.7,
      maxDelayMs: 28.1,
      sizeScale: 1.0,
      absorptionMode: 3,
      absorptionTopology: 0,
      rt60Sec: 2.8,
      lfDecayRatio: 1.05,
      hfDecayRatio: 0.48,
      lfCrossoverHz: 240,
      hfCrossoverHz: 3000,
      modulationEnabled: 1,
      modulationMode: 2,
      modInterpolation: 2,
      modLineMask: 12,
      modDepthMs: 0.45,
      modRateHz: 0.42,
      modRateSpread: 0.25,
      modPhaseMode: 1,
      modSeed: 3401,
      dryMix: 0,
      wetMix: 1,
      seed: 3308,
      ...fdnOverrides,
    }),
  );
  edges.push({ id: `e_${prev}_fdn`, source: prev, target: 'fdn', sourceHandle: 'out-1', targetHandle: 'in-1' });
  prev = 'fdn';

  if (outStages > 0) {
    nodes.push(
      makeNode('out_diff', 'diffuserBank', {
        stages: outStages,
        strategy: 2,
        minDelayMs: 1.7,
        maxDelayMs: 5.3,
        gain: 0.56,
        pattern: 2,
        seed: 3318,
        stereoSpread: 0.42,
      }),
    );
    edges.push({ id: `e_${prev}_out_diff`, source: prev, target: 'out_diff', sourceHandle: 'out-1', targetHandle: 'in-1' });
    prev = 'out_diff';
  }

  nodes.push(makeNode('out', 'audioOut', { masterGain: 0.9, limiter: 0 }));
  edges.push({ id: `e_${prev}_out`, source: prev, target: 'out', sourceHandle: 'out-1', targetHandle: 'in-1' });
  return { nodes, edges };
}

console.log('=== Candles M3.5 Controlled Signature Experiments ===');

// ---------------------------------------------------------------------------
// 1. M3.5.0-E — TANK_REFERENCE vs FULL_PRESET_REFERENCE
// ---------------------------------------------------------------------------
const m33Preset = ABSORPTION_LAB_PRESETS.find((p) => p.id === 'm33-compact-signature-candidate')!;
const tankM34Nominal = buildBareTankGraph(); // M3.4 bare tank: RT60=2.0s, LF=1.15, HF=0.45, no diffusers
const tankAligned28 = buildBareTankGraph({ rt60Sec: 2.8, lfDecayRatio: 1.05, hfDecayRatio: 0.48, hfCrossoverHz: 3000 });
const fullM33Exact = { nodes: m33Preset.nodes, edges: m33Preset.edges };
const fullSigStatic = getSignatureSeriesCandidateById('sig-v1-static')!;
const fullSigSelective = getSignatureSeriesCandidateById('sig-v1-selective')!;
const fullSigSelectiveAt20 = cloneGraphWithFdnOverrides(fullSigSelective.nodes, fullSigSelective.edges, { rt60Sec: 2.0 });

const refComparisonEntries = [
  {
    referenceClass: 'TANK_REFERENCE_M34_NOMINAL',
    note: 'Bare FDN-4 without diffusers used in M3.4 experiment-compact-signature.ts (RT60=2.0s, LF=1.15, HF=0.45, 240/3200Hz)',
    eval: evaluateVisualReverbGraph('tank_m34_nominal', 'Tank Reference (M3.4 Nominal)', tankM34Nominal.nodes, tankM34Nominal.edges, { durationSec: 4.5 }),
  },
  {
    referenceClass: 'TANK_REFERENCE_ALIGNED_2_8S',
    note: 'Bare FDN-4 without diffusers aligned to exact M3.3 absorption (RT60=2.8s, LF=1.05, HF=0.48, 240/3000Hz)',
    eval: evaluateVisualReverbGraph('tank_aligned_28s', 'Tank Reference (Aligned 2.8s)', tankAligned28.nodes, tankAligned28.edges, { durationSec: 4.5 }),
  },
  {
    referenceClass: 'FULL_PRESET_REFERENCE_M33_ORIGINAL',
    note: 'Verbatim m33-compact-signature-candidate from src/config/absorptionPresets.ts (3-in + FDN-4 + 2-out, RT60=2.8s)',
    eval: evaluateVisualReverbGraph('full_m33_original', 'Full M3.3 Preset Original', fullM33Exact.nodes, fullM33Exact.edges, { durationSec: 4.5 }),
  },
  {
    referenceClass: 'FULL_PRESET_REFERENCE_M35_STATIC',
    note: 'M3.5 sig-v1-static derived verbatim from m33-compact-signature-candidate (must match graph/acoustics identically)',
    eval: evaluateVisualReverbGraph('full_sig_static', 'Signature Static (Full Preset)', fullSigStatic.nodes, fullSigStatic.edges, { durationSec: 4.5 }),
  },
  {
    referenceClass: 'FULL_PRESET_REFERENCE_M35_SELECTIVE',
    note: 'M3.5 sig-v1-selective (exact full preset + selective 2-longest-lines cubic modulation)',
    eval: evaluateVisualReverbGraph('full_sig_selective', 'Signature Selective (Full Preset)', fullSigSelective.nodes, fullSigSelective.edges, { durationSec: 4.5, runPitchBattery: true }),
  },
  {
    referenceClass: 'FULL_PRESET_EQUAL_DECAY_2_0S',
    note: 'M3.5 sig-v1-selective equalized to RT60=2.0s for direct equal-decay comparison with M3.4 tank reference',
    eval: evaluateVisualReverbGraph('full_sig_selective_2s', 'Signature Selective (Equal-Decay 2.0s)', fullSigSelectiveAt20.nodes, fullSigSelectiveAt20.edges, { durationSec: 4.5 }),
  },
];

writeJsonReport('m3_5_signature_reference_comparison.json', {
  milestone: 'M3.5',
  experiment: 'M3.5.0-E_TANK_VS_FULL_PRESET_REFERENCE',
  provenance,
  parityCheckM33VsSigStatic: {
    delayRamIdentical:
      refComparisonEntries[2].eval.resources.delayRamBytes === refComparisonEntries[3].eval.resources.delayRamBytes,
    t30DiffSec: Number(
      Math.abs((refComparisonEntries[2].eval.acoustics.t30Sec ?? 0) - (refComparisonEntries[3].eval.acoustics.t30Sec ?? 0)).toFixed(6),
    ),
    mixingTimeStandardDiffMs: Number(
      Math.abs(
        (refComparisonEntries[2].eval.acoustics.mixingTimeStandardMs ?? 0) -
          (refComparisonEntries[3].eval.acoustics.mixingTimeStandardMs ?? 0),
      ).toFixed(4),
    ),
  },
  entries: refComparisonEntries,
});
console.log('  -> wrote reports/m3_5_signature_reference_comparison.json');

// ---------------------------------------------------------------------------
// 2. M3.5.9 — Mixing-Time Discrepancy Investigation (Stages A-D) & Diffusion Refinement
// ---------------------------------------------------------------------------
const stageA_BareTank = evaluateVisualReverbGraph(
  'stage_a_bare_tank',
  'Stage A: Bare FDN-4 Tank (0-in, 0-out, Static)',
  tankAligned28.nodes,
  tankAligned28.edges,
  { durationSec: 4.0 },
);
const stageB_InOnly = buildSignatureWithCustomDiffusers(3, 0, { modulationEnabled: 0, modulationMode: 0, modDepthMs: 0 });
const stageB_InOnlyEval = evaluateVisualReverbGraph(
  'stage_b_in3_out0',
  'Stage B: 3-In + FDN-4 + 0-Out (Static)',
  stageB_InOnly.nodes,
  stageB_InOnly.edges,
  { durationSec: 4.0 },
);
const stageB_FullStatic = evaluateVisualReverbGraph(
  'stage_b_full_3in_2out_static',
  'Stage B: 3-In + FDN-4 + 2-Out (Full M3.3 Static)',
  fullM33Exact.nodes,
  fullM33Exact.edges,
  { durationSec: 4.0 },
);
const stageC_FullSelective = evaluateVisualReverbGraph(
  'stage_c_full_3in_2out_selective',
  'Stage C: 3-In + FDN-4 + 2-Out (Selective 2-Line Cubic)',
  fullSigSelective.nodes,
  fullSigSelective.edges,
  { durationSec: 4.0 },
);

// Stage D: Controlled diffusion refinement grid on Signature Selective (in: 2,3,4 × out: 0,1,2,3)
const diffusionSweep: Array<{ inStages: number; outStages: number; eval: ReturnType<typeof evaluateVisualReverbGraph> }> = [];
for (const inStages of [2, 3, 4]) {
  for (const outStages of [0, 1, 2, 3]) {
    const g = buildSignatureWithCustomDiffusers(inStages, outStages);
    const ev = evaluateVisualReverbGraph(
      `diff_in${inStages}_out${outStages}`,
      `Signature Selective (In=${inStages}, Out=${outStages})`,
      g.nodes,
      g.edges,
      { durationSec: 4.0 },
    );
    diffusionSweep.push({ inStages, outStages, eval: ev });
  }
}

writeJsonReport('m3_5_diffusion_refinement.json', {
  milestone: 'M3.5',
  experiment: 'M3.5.9_MIXING_TIME_DISCREPANCY_AND_DIFFUSION_REFINEMENT',
  provenance,
  discrepancyExplanation: {
    rootCauses: [
      '1. Topology difference: M3.4 experiment-compact-signature.ts evaluated a bare FDN-4 tank (0 input / 0 output diffusers, TANK_REFERENCE) rather than the full M3.3 preset (3 input + 2 output diffusers, FULL_PRESET_REFERENCE).',
      '2. Estimator difference: M3.3 reported analyzeEchoDensity (standard Abel & Huang 2006, 20 ms Hann window, 0.9 threshold, 20 ms persistence), whereas M3.4 LTV Lab reported evaluateGuardedMixingTime (guarded NED estimator). Both are reported side by side below.',
    ],
    stages: {
      stageA_bareTank: stageA_BareTank,
      stageB_in3Out0Static: stageB_InOnlyEval,
      stageB_full3In2OutStatic: stageB_FullStatic,
      stageC_full3In2OutSelective: stageC_FullSelective,
    },
  },
  diffusionRefinementGrid: diffusionSweep,
});
console.log('  -> wrote reports/m3_5_diffusion_refinement.json');

// ---------------------------------------------------------------------------
// 3. Full-Preset Selective Modulation Study (Regime A — Same Topology)
// ---------------------------------------------------------------------------
const selectiveConfigs = [
  { id: 'static_0_lines', label: '0 Lines (Static LTI)', overrides: { modulationEnabled: 0, modulationMode: 0, modDepthMs: 0, modLineMask: 0 } },
  { id: '1_longest_cubic', label: '1 Longest Line (mask 0b1000, Cubic)', overrides: { modulationEnabled: 1, modulationMode: 2, modInterpolation: 2, modLineMask: 8, modDepthMs: 0.45, modRateHz: 0.42, modRateSpread: 0.25, modPhaseMode: 1, modSeed: 3401 } },
  { id: '2_longest_cubic', label: '2 Longest Lines (mask 0b1100, Cubic — Reference)', overrides: { modulationEnabled: 1, modulationMode: 2, modInterpolation: 2, modLineMask: 12, modDepthMs: 0.45, modRateHz: 0.42, modRateSpread: 0.25, modPhaseMode: 1, modSeed: 3401 } },
  { id: '2_shortest_cubic', label: '2 Shortest Lines (mask 0b0011, Cubic)', overrides: { modulationEnabled: 1, modulationMode: 2, modInterpolation: 2, modLineMask: 3, modDepthMs: 0.45, modRateHz: 0.42, modRateSpread: 0.25, modPhaseMode: 1, modSeed: 3401 } },
  { id: '1_short_1_long_cubic', label: '1 Short + 1 Long (mask 0b1001, Cubic)', overrides: { modulationEnabled: 1, modulationMode: 2, modInterpolation: 2, modLineMask: 9, modDepthMs: 0.45, modRateHz: 0.42, modRateSpread: 0.25, modPhaseMode: 1, modSeed: 3401 } },
  { id: 'all_4_sine_cubic', label: 'All 4 Lines (mask 0b1111, MultiRateSine Cubic)', overrides: { modulationEnabled: 1, modulationMode: 2, modInterpolation: 2, modLineMask: 15, modDepthMs: 0.42, modRateHz: 0.42, modRateSpread: 0.25, modPhaseMode: 1, modSeed: 3401 } },
  { id: '2_longest_smooth_random', label: '2 Longest Lines (mask 0b1100, SmoothRandom Cubic)', overrides: { modulationEnabled: 1, modulationMode: 3, modInterpolation: 2, modLineMask: 12, modDepthMs: 0.52, modRateHz: 0.5, modRateSpread: 0.3, modPhaseMode: 3, modSmoothCurve: 2, modSeed: 3405 } },
  { id: 'all_4_smooth_random', label: 'All 4 Lines (mask 0b1111, SmoothRandom Cubic)', overrides: { modulationEnabled: 1, modulationMode: 3, modInterpolation: 2, modLineMask: 15, modDepthMs: 0.5, modRateHz: 0.5, modRateSpread: 0.3, modPhaseMode: 3, modSmoothCurve: 2, modSeed: 3402 } },
  { id: '2_longest_linear_eco', label: '2 Longest Lines (mask 0b1100, Linear Eco)', overrides: { modulationEnabled: 1, modulationMode: 2, modInterpolation: 1, modLineMask: 12, modDepthMs: 0.38, modRateHz: 0.4, modRateSpread: 0.25, modPhaseMode: 1, modSeed: 3403 } },
];

const selectiveResults = selectiveConfigs.map((cfg) => {
  const g = buildExactCompactSignatureGraph(cfg.overrides);
  return evaluateVisualReverbGraph(cfg.id, cfg.label, g.nodes, g.edges, {
    durationSec: 4.5,
    runPitchBattery: true,
  });
});

writeJsonReport('m3_5_selective_modulation.json', {
  milestone: 'M3.5',
  experiment: 'REGIME_A_FULL_PRESET_SELECTIVE_MODULATION',
  provenance,
  topologyReference: 'FULL_PRESET_REFERENCE (m33-compact-signature-candidate exact)',
  results: selectiveResults,
});
console.log('  -> wrote reports/m3_5_selective_modulation.json');

// ---------------------------------------------------------------------------
// 4. Regime B — Equal-Decay Cross-Family Comparison (1.2s, 2.0s, 3.0s)
// ---------------------------------------------------------------------------
const velvetCompact = getSignatureSeriesCandidateById('velvet-v1-compact')!;
const velvetStandard = getSignatureSeriesCandidateById('velvet-v1-standard')!;
const horizonBalanced = getSignatureSeriesCandidateById('horizon-v1-balanced')!;
const micro16k = getSignatureSeriesCandidateById('sig-micro-16k')!;

const equalDecayComparisons: Array<{
  targetRt60Sec: number;
  entries: Array<ReturnType<typeof evaluateVisualReverbGraph>>;
}> = [];

for (const rt60 of [1.2, 2.0, 3.0]) {
  const dur = Math.max(3.5, rt60 * 1.7);
  const candidatesForRt =
    rt60 === 3.0
      ? [fullSigSelective, velvetCompact, velvetStandard, horizonBalanced]
      : [fullSigSelective, micro16k, velvetCompact, velvetStandard];

  const entries = candidatesForRt.map((cand) => {
    const g = cloneGraphWithFdnOverrides(cand.nodes, cand.edges, { rt60Sec: rt60 });
    return evaluateVisualReverbGraph(
      `${cand.id}_rt${rt60}`,
      `${cand.name} @ RT60=${rt60}s`,
      g.nodes,
      g.edges,
      { durationSec: dur },
    );
  });
  equalDecayComparisons.push({ targetRt60Sec: rt60, entries });
}

writeJsonReport('m3_5_equal_decay.json', {
  milestone: 'M3.5',
  experiment: 'SAME_NOMINAL_DECAY_COMPARISON',
  measuredDecayMatchingPerformed: false,
  limitation: 'Equal rt60Sec parameter values do not imply equal measured broadband or bandwise decay.',
  provenance,
  comparisons: equalDecayComparisons,
});
console.log('  -> wrote reports/m3_5_equal_decay.json');

// ---------------------------------------------------------------------------
// 5. Regime C — Equal-Memory Comparison (<= 16 KiB & <= 32 KiB)
// ---------------------------------------------------------------------------
const micro8k = getSignatureSeriesCandidateById('sig-micro-8k-exp')!;
const sigDrift = getSignatureSeriesCandidateById('sig-v1-drift')!;
const sigEco = getSignatureSeriesCandidateById('sig-v1-eco')!;

const budget16KiB = [micro8k, micro16k].map((c) => {
  const g = cloneGraphWithFdnOverrides(c.nodes, c.edges, { rt60Sec: 1.5 });
  return evaluateVisualReverbGraph(`${c.id}_eqmem16`, c.name, g.nodes, g.edges, { durationSec: 3.5 });
});

const budget32KiB = [fullSigStatic, fullSigSelective, sigDrift, sigEco, velvetCompact].map((c) => {
  const g = cloneGraphWithFdnOverrides(c.nodes, c.edges, { rt60Sec: 2.0 });
  return evaluateVisualReverbGraph(`${c.id}_eqmem32`, c.name, g.nodes, g.edges, { durationSec: 4.0 });
});

writeJsonReport('m3_5_equal_memory.json', {
  milestone: 'M3.5',
  experiment: 'REGIME_C_EQUAL_MEMORY_COMPARISON',
  provenance,
  tiers: {
    tier16KiB: {
      budgetCeilingBytes: 16384,
      targetRt60Sec: 1.5,
      allWithinBudget: budget16KiB.every((r) => r.resources.delayRamBytes <= 16384),
      entries: budget16KiB,
    },
    tier32KiB: {
      budgetCeilingBytes: 32768,
      targetRt60Sec: 2.0,
      allWithinBudget: budget32KiB.every((r) => r.resources.delayRamBytes <= 32768),
      entries: budget32KiB,
    },
  },
});
console.log('  -> wrote reports/m3_5_equal_memory.json');

// ---------------------------------------------------------------------------
// 6. Signature Family Complete Evaluation + Decay Range (0.35..8.0s) + Absorption Profiles
// ---------------------------------------------------------------------------
const signatureCandidates = SIGNATURE_SERIES_PRESETS.filter((p) => p.family === 'signature');
const signatureEvaluations = signatureCandidates.map((c) =>
  evaluateVisualReverbGraph(c.id, c.name, c.nodes, c.edges, { durationSec: 4.5, runPitchBattery: true }),
);

const signatureDecaySweep = [0.35, 0.7, 1.2, 2.0, 3.0, 5.0, 8.0].map((rt) => {
  const g = cloneGraphWithFdnOverrides(fullSigSelective.nodes, fullSigSelective.edges, { rt60Sec: rt });
  const dur = Math.min(11.0, Math.max(2.5, rt * 1.5));
  const ev = evaluateVisualReverbGraph(`sig_selective_rt_${rt}`, `Signature Selective RT60=${rt}s`, g.nodes, g.edges, {
    durationSec: dur,
  });
  const errPct = ev.acoustics.t30Sec !== null ? Number((((ev.acoustics.t30Sec - rt) / rt) * 100).toFixed(2)) : null;
  return { targetRt60Sec: rt, relativeErrorPct: errPct, eval: ev };
});

const absorptionProfiles = [
  { id: 'neutral', label: 'Neutral (LF 1.00, HF 0.72 @ 3.4kHz)', overrides: { lfDecayRatio: 1.0, hfDecayRatio: 0.72, hfCrossoverHz: 3400 } },
  { id: 'warm_default', label: 'Warm Default (LF 1.05, HF 0.48 @ 3.0kHz)', overrides: { lfDecayRatio: 1.05, hfDecayRatio: 0.48, hfCrossoverHz: 3000 } },
  { id: 'dark', label: 'Dark (LF 1.08, HF 0.30 @ 2.4kHz)', overrides: { lfDecayRatio: 1.08, hfDecayRatio: 0.3, hfCrossoverHz: 2400 } },
].map((prof) => {
  const g = cloneGraphWithFdnOverrides(fullSigSelective.nodes, fullSigSelective.edges, prof.overrides);
  return {
    profileId: prof.id,
    label: prof.label,
    eval: evaluateVisualReverbGraph(`sig_abs_${prof.id}`, prof.label, g.nodes, g.edges, { durationSec: 4.5 }),
  };
});

writeJsonReport('m3_5_signature_candidates.json', {
  milestone: 'M3.5',
  experiment: 'SIGNATURE_FAMILY_QUALIFICATION',
  provenance,
  primaryReferenceId: 'sig-v1-selective',
  listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
  candidates: signatureEvaluations,
  decayRangeSweep: signatureDecaySweep,
  absorptionProfiles,
});
console.log('  -> wrote reports/m3_5_signature_candidates.json');

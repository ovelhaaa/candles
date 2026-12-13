/**
 * Candles M3.4 — Experimental Modulation Lab Preset Collection
 *
 * Strictly separate from ALL 31 prior presets:
 *   - 9 Classic presets (`src/config/presets.ts`) — untouched, 18 frozen baselines bit-exact.
 *   - 7 Diffusion Lab presets (`src/config/diffusionPresets.ts`) — untouched.
 *   - 7 Stereo FDN Lab presets (`src/config/stereoFdnPresets.ts`) — untouched.
 *   - 8 Absorption Lab presets (`src/config/absorptionPresets.ts`) — untouched.
 *
 * Every preset in this collection is explicitly tagged:
 *   - `collection: 'modulation_lab_m3_4'`
 *   - `experimental: true`
 *   - `temporalSemantics: 'causal_topological_v1'`
 *   - `systemClassExpected: 'LTV'`
 *   - `listeningStatus: 'LISTENING_QUALIFICATION_PENDING'`
 */

import { NODE_TYPES } from './nodeTypes';
import type { VisualEdgeLike, VisualNodeLike } from '../dsp/contract/types';
import type { TemporalSemantics } from '../dsp/compiler/contract/temporalSemantics';
import type { FractionalDelayInterpolator } from '../dsp/primitives/fractionalDelay';
import type { ModulationModeName } from '../dsp/modulation/types';

export interface ModulationLabPreset {
  id: string;
  name: string;
  description: string;
  scientificNote: string;
  collection: 'modulation_lab_m3_4';
  experimental: true;
  temporalSemantics: TemporalSemantics;
  systemClassExpected: 'LTV';
  dimension: 2 | 4 | 8;
  matrixFamily: string;
  modulationMode: ModulationModeName;
  interpolation: FractionalDelayInterpolator;
  modDepthMs: number;
  modRateHz: number;
  targetRt60Sec: number;
  memoryTargetKiB?: number;
  listeningStatus: 'LISTENING_QUALIFICATION_PENDING';
  nodes: VisualNodeLike[];
  edges: VisualEdgeLike[];
}

function pNode(
  id: string,
  type: keyof typeof NODE_TYPES,
  x: number,
  y: number,
  overrides: Record<string, number | string | number[]> = {},
  label?: string,
): VisualNodeLike {
  const def = NODE_TYPES[type] as any;
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(overrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return {
    id,
    type,
    position: { x, y },
    data: {
      ...def,
      label: label ?? def.label,
      params,
    },
  };
}

function pEdge(
  id: string,
  source: string,
  target: string,
  sourceHandle = 'out-1',
  targetHandle = 'in-1',
): VisualEdgeLike {
  return { id, source, target, sourceHandle, targetHandle };
}

export const MODULATION_LAB_PRESETS: ModulationLabPreset[] = [
  // 1. Compact Signature Organic (<= 32 KiB delay RAM, subtle multi-rate sine + cubic)
  {
    id: 'm34-compact-signature-organic',
    name: 'Compact Signature Organic',
    description:
      'Refined <=32 KiB FDN-4 Hadamard + 3-stage input / 2-stage output diffusion + 3-band 1st-order shelf + subtle multi-rate sine cubic modulation (0.35 ms @ 0.38 Hz).',
    scientificNote:
      'Primary M3.4 Compact Signature evolution: breaks late-tail metallic persistence with < 2 cents analytical peak pitch deviation while preserving calibrated 3-band RT60(f) and <= 32 KiB delay RAM.',
    collection: 'modulation_lab_m3_4',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTV',
    dimension: 4,
    matrixFamily: 'hadamard',
    modulationMode: 'multiRateSine',
    interpolation: 'cubic',
    modDepthMs: 0.35,
    modRateHz: 0.38,
    targetRt60Sec: 2.8,
    memoryTargetKiB: 32,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 40, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        260,
        180,
        {
          stages: 3,
          strategy: 2,
          minDelayMs: 2.1,
          maxDelayMs: 7.3,
          gain: 0.63,
          pattern: 2,
          seed: 3401,
          stereoSpread: 0.36,
        },
        'Compact Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        520,
        180,
        {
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
          modulationMode: 2, // multiRateSine
          modDepthMs: 0.35,
          modRateHz: 0.38,
          modRateSpread: 0.28,
          modPhaseMode: 1, // quadrature
          modSeed: 3401,
          modInterpolation: 2, // cubic
          modulationSafetyPolicy: 1,
          modLineMask: 0,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3308,
        },
        'Compact FDN-4 Organic',
      ),
      pNode(
        'out_diff',
        'diffuserBank',
        780,
        180,
        {
          stages: 2,
          strategy: 2,
          minDelayMs: 1.7,
          maxDelayMs: 5.3,
          gain: 0.56,
          pattern: 2,
          seed: 3318,
          stereoSpread: 0.42,
        },
        'Compact Output Diffuser',
      ),
      pNode('out', 'audioOut', 1040, 180, { masterGain: 0.9, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out_diff'),
      pEdge('e4', 'out_diff', 'out'),
    ],
  },

  // 2. Compact Signature Drift (<= 32 KiB delay RAM, deterministic smooth random + cubic)
  {
    id: 'm34-compact-signature-drift',
    name: 'Compact Signature Drift',
    description:
      'Aperiodic smooth-random modulation (0.45 ms @ 0.48 Hz, C1 smoothstep, cubic) on the <=32 KiB FDN-4 Hadamard Compact Signature architecture.',
    scientificNote:
      'Eliminates periodic LFO sideband combs by using deterministic per-line SplitMix32/Mulberry32 smoothstep trajectories (zero Math.random()).',
    collection: 'modulation_lab_m3_4',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTV',
    dimension: 4,
    matrixFamily: 'hadamard',
    modulationMode: 'smoothRandom',
    interpolation: 'cubic',
    modDepthMs: 0.45,
    modRateHz: 0.48,
    targetRt60Sec: 2.8,
    memoryTargetKiB: 32,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 40, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        260,
        180,
        {
          stages: 3,
          strategy: 2,
          minDelayMs: 2.1,
          maxDelayMs: 7.3,
          gain: 0.63,
          pattern: 2,
          seed: 3402,
          stereoSpread: 0.36,
        },
        'Compact Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        520,
        180,
        {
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
          modulationMode: 3, // smoothRandom
          modDepthMs: 0.45,
          modRateHz: 0.48,
          modRateSpread: 0.3,
          modPhaseMode: 3, // independentSeeded
          modSeed: 3402,
          modInterpolation: 2, // cubic
          modulationSafetyPolicy: 1,
          modSmoothCurve: 0, // smoothstep
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3308,
        },
        'Compact FDN-4 Drift',
      ),
      pNode(
        'out_diff',
        'diffuserBank',
        780,
        180,
        {
          stages: 2,
          strategy: 2,
          minDelayMs: 1.7,
          maxDelayMs: 5.3,
          gain: 0.56,
          pattern: 2,
          seed: 3318,
          stereoSpread: 0.42,
        },
        'Compact Output Diffuser',
      ),
      pNode('out', 'audioOut', 1040, 180, { masterGain: 0.9, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out_diff'),
      pEdge('e4', 'out_diff', 'out'),
    ],
  },

  // 3. Compact Signature Eco (<= 32 KiB, selective 2-line linear modulation for ultra-low MCU CPU)
  {
    id: 'm34-compact-signature-eco',
    name: 'Compact Signature Eco',
    description:
      'Ultra-low-CPU embedded variant: selective 2-of-4 line linear modulation (mask=0b1010, 0.35 ms @ 0.42 Hz) keeping 2 lines on zero-cost integer reads.',
    scientificNote:
      'Modulates lines 1 and 3 with 2-point linear interpolation (~50% lower modulation CPU & headroom RAM) while Hadamard mixing propagates time-variance across all 4 lines.',
    collection: 'modulation_lab_m3_4',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTV',
    dimension: 4,
    matrixFamily: 'hadamard',
    modulationMode: 'multiRateSine',
    interpolation: 'linear',
    modDepthMs: 0.35,
    modRateHz: 0.42,
    targetRt60Sec: 2.8,
    memoryTargetKiB: 32,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 40, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        260,
        180,
        {
          stages: 3,
          strategy: 2,
          minDelayMs: 2.1,
          maxDelayMs: 7.3,
          gain: 0.63,
          pattern: 2,
          seed: 3403,
          stereoSpread: 0.36,
        },
        'Compact Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        520,
        180,
        {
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
          modDepthMs: 0.35,
          modRateHz: 0.42,
          modRateSpread: 0.25,
          modPhaseMode: 1,
          modSeed: 3403,
          modInterpolation: 1, // linear
          modulationSafetyPolicy: 1,
          modLineMask: 10, // lines 1 & 3 (0b1010)
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3308,
        },
        'Compact FDN-4 Eco (2-Line)',
      ),
      pNode(
        'out_diff',
        'diffuserBank',
        780,
        180,
        {
          stages: 2,
          strategy: 2,
          minDelayMs: 1.7,
          maxDelayMs: 5.3,
          gain: 0.56,
          pattern: 2,
          seed: 3318,
          stereoSpread: 0.42,
        },
        'Compact Output Diffuser',
      ),
      pNode('out', 'audioOut', 1040, 180, { masterGain: 0.9, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out_diff'),
      pEdge('e4', 'out_diff', 'out'),
    ],
  },

  // 4. Living Velvet (dense diffused plate-inspired FDN-4 with multi-rate cubic modulation)
  {
    id: 'm34-living-velvet',
    name: 'Living Velvet',
    description:
      'Dense 4-stage diffused FDN-4 Householder tank with bright balanced 3-band absorption (T60 = 2.4 s) and smooth quadrature cubic modulation.',
    scientificNote:
      'Pairs high early echo density from a 4-stage prime diffuser with gentle quadrature multi-rate modulation (0.45 ms @ 0.45 Hz) for non-metallic plate-like sustain.',
    collection: 'modulation_lab_m3_4',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTV',
    dimension: 4,
    matrixFamily: 'householder',
    modulationMode: 'multiRateSine',
    interpolation: 'cubic',
    modDepthMs: 0.45,
    modRateHz: 0.45,
    targetRt60Sec: 2.4,
    memoryTargetKiB: 48,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 40, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        260,
        180,
        {
          stages: 4,
          strategy: 2,
          minDelayMs: 1.9,
          maxDelayMs: 9.7,
          gain: 0.66,
          pattern: 2,
          seed: 3404,
          stereoSpread: 0.45,
        },
        'Velvet Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        520,
        180,
        {
          dimension: 4,
          matrixFamily: 1, // householder
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 12.7,
          maxDelayMs: 37.3,
          sizeScale: 1.0,
          absorptionMode: 3,
          absorptionTopology: 0,
          rt60Sec: 2.4,
          lfDecayRatio: 0.92,
          hfDecayRatio: 0.62,
          lfCrossoverHz: 260,
          hfCrossoverHz: 3800,
          modulationEnabled: 1,
          modulationMode: 2,
          modDepthMs: 0.45,
          modRateHz: 0.45,
          modRateSpread: 0.3,
          modPhaseMode: 1,
          modSeed: 3404,
          modInterpolation: 2,
          modulationSafetyPolicy: 1,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3404,
        },
        'Living Velvet FDN-4',
      ),
      pNode('out', 'audioOut', 800, 180, { masterGain: 0.9, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  // 5. Slow Bloom (longer lush organic tail T60 = 4.2 s)
  {
    id: 'm34-slow-bloom',
    name: 'Slow Bloom',
    description:
      'Long-tail diffused FDN-4 Hadamard hall (T60 = 4.2 s, warm LF 1.15x, gentle HF 0.42x) with slow breathing multi-rate modulation (0.65 ms @ 0.28 Hz).',
    scientificNote:
      'Low modulation rate (0.28 Hz) keeps Doppler pitch shift below ~2.5 cents despite generous 0.65 ms excursion, giving slow organic motion on long sustains.',
    collection: 'modulation_lab_m3_4',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTV',
    dimension: 4,
    matrixFamily: 'hadamard',
    modulationMode: 'multiRateSine',
    interpolation: 'cubic',
    modDepthMs: 0.65,
    modRateHz: 0.28,
    targetRt60Sec: 4.2,
    memoryTargetKiB: 64,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 40, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        260,
        180,
        {
          stages: 4,
          strategy: 2,
          minDelayMs: 3.1,
          maxDelayMs: 14.3,
          gain: 0.68,
          pattern: 2,
          seed: 3405,
          stereoSpread: 0.4,
        },
        'Bloom Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        520,
        180,
        {
          dimension: 4,
          matrixFamily: 0,
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 17.3,
          maxDelayMs: 49.9,
          sizeScale: 1.0,
          absorptionMode: 3,
          absorptionTopology: 0,
          rt60Sec: 4.2,
          lfDecayRatio: 1.15,
          hfDecayRatio: 0.42,
          lfCrossoverHz: 220,
          hfCrossoverHz: 2800,
          modulationEnabled: 1,
          modulationMode: 2,
          modDepthMs: 0.65,
          modRateHz: 0.28,
          modRateSpread: 0.32,
          modPhaseMode: 1,
          modSeed: 3405,
          modInterpolation: 2,
          modulationSafetyPolicy: 1,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3405,
        },
        'Slow Bloom FDN-4',
      ),
      pNode('out', 'audioOut', 800, 180, { masterGain: 0.9, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  // 6. Dark Drift (warm dark ambient tail with smooth random modulation)
  {
    id: 'm34-dark-drift',
    name: 'Dark Drift',
    description:
      'Dark warm ambient FDN-4 (T60 = 3.6 s, HF ratio 0.28x, LF ratio 1.25x) animated by aperiodic C2 quintic smooth-random drift (0.85 ms @ 0.34 Hz).',
    scientificNote:
      'Uses C2 cubicHermite smooth-random trajectories with steep HF absorption for moody, non-cyclic ambient motion without noticeable LFO periodicity.',
    collection: 'modulation_lab_m3_4',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTV',
    dimension: 4,
    matrixFamily: 'hadamard',
    modulationMode: 'smoothRandom',
    interpolation: 'cubic',
    modDepthMs: 0.85,
    modRateHz: 0.34,
    targetRt60Sec: 3.6,
    memoryTargetKiB: 64,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 40, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        260,
        180,
        {
          stages: 3,
          strategy: 2,
          minDelayMs: 2.9,
          maxDelayMs: 11.3,
          gain: 0.64,
          pattern: 2,
          seed: 3406,
          stereoSpread: 0.38,
        },
        'Dark Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        520,
        180,
        {
          dimension: 4,
          matrixFamily: 0,
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 14.9,
          maxDelayMs: 43.1,
          sizeScale: 1.0,
          absorptionMode: 3,
          absorptionTopology: 0,
          rt60Sec: 3.6,
          lfDecayRatio: 1.25,
          hfDecayRatio: 0.28,
          lfCrossoverHz: 260,
          hfCrossoverHz: 2100,
          modulationEnabled: 1,
          modulationMode: 3, // smoothRandom
          modDepthMs: 0.85,
          modRateHz: 0.34,
          modRateSpread: 0.35,
          modPhaseMode: 3,
          modSeed: 3406,
          modInterpolation: 2,
          modulationSafetyPolicy: 1,
          modSmoothCurve: 2, // cubicHermite
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3406,
        },
        'Dark Drift FDN-4',
      ),
      pNode('out', 'audioOut', 800, 180, { masterGain: 0.9, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  // 7. Modulation Laboratory (bare FDN-4 reference tank for clean A/B static vs modulated study)
  {
    id: 'm34-modulation-lab',
    name: 'Modulation Laboratory',
    description:
      'Clean bare True Stereo FDN-4 Hadamard tank (no diffusers, broadband T60 = 2.0 s, 0.50 ms @ 0.50 Hz cubic) for controlled static vs modulated A/B measurement.',
    scientificNote:
      'Isolates pure internal FDN delay modulation effects on metallic persistence, Doppler sidebands, and stereo motion without external diffusion masking.',
    collection: 'modulation_lab_m3_4',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTV',
    dimension: 4,
    matrixFamily: 'hadamard',
    modulationMode: 'multiRateSine',
    interpolation: 'cubic',
    modDepthMs: 0.5,
    modRateHz: 0.5,
    targetRt60Sec: 2.0,
    memoryTargetKiB: 32,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 80, 180, {}, 'Audio In'),
      pNode(
        'fdn',
        'stereoFdn',
        380,
        180,
        {
          dimension: 4,
          matrixFamily: 0,
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 11.3,
          maxDelayMs: 37.9,
          sizeScale: 1.0,
          absorptionMode: 1, // BROADBAND_RT60
          absorptionTopology: 0,
          rt60Sec: 2.0,
          lfDecayRatio: 1.0,
          hfDecayRatio: 1.0,
          modulationEnabled: 1,
          modulationMode: 2,
          modDepthMs: 0.5,
          modRateHz: 0.5,
          modRateSpread: 0.25,
          modPhaseMode: 1,
          modSeed: 3407,
          modInterpolation: 2,
          modulationSafetyPolicy: 1,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3407,
        },
        'Modulation Lab FDN-4',
      ),
      pNode('out', 'audioOut', 700, 180, { masterGain: 0.9, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'fdn'),
      pEdge('e2', 'fdn', 'out'),
    ],
  },
];

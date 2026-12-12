/**
 * Candles M3.3 — Experimental Absorption Lab Preset Collection
 *
 * Completely separate from:
 *   - 9 historical Classic presets (`src/config/presets.ts`) — untouched, 18 frozen baselines bit-exact.
 *   - 7 Diffusion Lab presets (`src/config/diffusionPresets.ts`) — untouched.
 *   - 7 Stereo FDN Lab presets (`src/config/stereoFdnPresets.ts`) — untouched.
 *
 * Every preset in this collection is explicitly tagged:
 *   - `collection: 'absorption_lab_m3_3'`
 *   - `experimental: true`
 *   - `temporalSemantics: 'causal_topological_v1'`
 *   - `listeningStatus: 'LISTENING_QUALIFICATION_PENDING'`
 */

import { NODE_TYPES } from './nodeTypes';
import type { VisualEdgeLike, VisualNodeLike } from '../dsp/contract/types';
import type { TemporalSemantics } from '../dsp/compiler/contract/temporalSemantics';
import type { AbsorptionModeName, AbsorptionTopologyName } from '../dsp/fdn/topology/stereoFdnLayout';

export interface AbsorptionLabPreset {
  id: string;
  name: string;
  description: string;
  scientificNote: string;
  collection: 'absorption_lab_m3_3';
  experimental: true;
  temporalSemantics: TemporalSemantics;
  systemClassExpected: 'LTI' | 'LTV' | 'NONLINEAR';
  dimension: 2 | 4 | 8;
  matrixFamily: string;
  absorptionMode: AbsorptionModeName;
  absorptionTopology: AbsorptionTopologyName;
  targetRt60Sec: number;
  targetHfRatio: number;
  targetLfRatio: number;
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
  overrides: Record<string, number | string> = {},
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

export const ABSORPTION_LAB_PRESETS: AbsorptionLabPreset[] = [
  // 1. Neutral Chamber
  {
    id: 'm33-neutral-chamber',
    name: 'Neutral Chamber',
    description:
      'Calibrated broadband per-line absorption (T60 = 1.8 s) on a True Stereo FDN-4 Hadamard tank with 3-stage input diffusion.',
    scientificNote:
      'Uniform frequency-independent dissipation g_i = 10^(-3*D_i/1.8) across all 4 mono lines; serves as the neutral equal-decay reference.',
    collection: 'absorption_lab_m3_3',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 4,
    matrixFamily: 'hadamard',
    absorptionMode: 'BROADBAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    targetRt60Sec: 1.8,
    targetHfRatio: 1.0,
    targetLfRatio: 1.0,
    memoryTargetKiB: 32,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        300,
        180,
        {
          stages: 3,
          strategy: 2,
          minDelayMs: 2.3,
          maxDelayMs: 8.3,
          gain: 0.62,
          pattern: 2,
          seed: 3301,
          stereoSpread: 0.35,
        },
        'Chamber Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        580,
        180,
        {
          dimension: 4,
          matrixFamily: 0, // hadamard
          injectionFamily: 0, // dualColumnOrthogonal
          extractionFamily: 0, // orthogonal
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 11.3,
          maxDelayMs: 33.7,
          sizeScale: 1.0,
          absorptionMode: 1, // BROADBAND_RT60
          absorptionTopology: 0, // firstOrderShelf
          rt60Sec: 1.8,
          hfDecayRatio: 1.0,
          lfDecayRatio: 1.0,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3301,
        },
        'FDN-4 Broadband Absorption',
      ),
      pNode('out', 'audioOut', 880, 180, { masterGain: 0.9, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  // 2. Warm Chamber
  {
    id: 'm33-warm-chamber',
    name: 'Warm Chamber',
    description:
      'Dual-band first-order shelf absorption (T60 = 2.2 s, HF = 0.45× @ 2.6 kHz) on a True Stereo FDN-4 Householder tank.',
    scientificNote:
      'Exact DC/Nyquist per-line 1st-order shelves smoothly damp high frequencies inside the feedback loop without post-EQ coloration.',
    collection: 'absorption_lab_m3_3',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 4,
    matrixFamily: 'householder',
    absorptionMode: 'DUAL_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    targetRt60Sec: 2.2,
    targetHfRatio: 0.45,
    targetLfRatio: 1.0,
    memoryTargetKiB: 32,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        300,
        180,
        {
          stages: 3,
          strategy: 2,
          minDelayMs: 2.1,
          maxDelayMs: 8.7,
          gain: 0.64,
          pattern: 2,
          seed: 3302,
          stereoSpread: 0.38,
        },
        'Warm Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        580,
        180,
        {
          dimension: 4,
          matrixFamily: 1, // householder
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 11.7,
          maxDelayMs: 34.9,
          sizeScale: 1.0,
          absorptionMode: 2, // DUAL_BAND_RT60
          absorptionTopology: 0, // firstOrderShelf
          rt60Sec: 2.2,
          hfDecayRatio: 0.45,
          lfDecayRatio: 1.0,
          hfCrossoverHz: 2600,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3302,
        },
        'FDN-4 Dual-Band Warm',
      ),
      pNode('out', 'audioOut', 880, 180, { masterGain: 0.9, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  // 3. Velvet Plate Study (explicitly NOT claiming physical plate emulation!)
  {
    id: 'm33-velvet-plate-study',
    name: 'Velvet Plate Study',
    description:
      'High-density FDN-8 Hadamard + input/output diffusers with bright dual-band loop absorption (T60 = 2.5 s, HF = 0.72×).',
    scientificNote:
      'Smooth high-density FDN decay study with bright high-frequency tail; explicitly NOT a physical steel-plate dispersion model (Dattorro/plate modeling is out of M3.3 scope).',
    collection: 'absorption_lab_m3_3',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 8,
    matrixFamily: 'hadamard',
    absorptionMode: 'DUAL_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    targetRt60Sec: 2.5,
    targetHfRatio: 0.72,
    targetLfRatio: 1.0,
    memoryTargetKiB: 128,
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
          maxDelayMs: 11.3,
          gain: 0.66,
          pattern: 2,
          seed: 3303,
          stereoSpread: 0.42,
        },
        'Dense Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        520,
        180,
        {
          dimension: 8,
          matrixFamily: 0, // hadamard
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 10.3,
          maxDelayMs: 36.7,
          sizeScale: 1.0,
          absorptionMode: 2, // DUAL_BAND_RT60
          absorptionTopology: 0, // firstOrderShelf
          rt60Sec: 2.5,
          hfDecayRatio: 0.72,
          lfDecayRatio: 1.0,
          hfCrossoverHz: 4600,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3303,
        },
        'FDN-8 Bright Dual-Band',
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
          maxDelayMs: 5.9,
          gain: 0.58,
          pattern: 2,
          seed: 3313,
          stereoSpread: 0.45,
        },
        'Output Finisher',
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

  // 4. Dark Ambient
  {
    id: 'm33-dark-ambient',
    name: 'Dark Ambient',
    description:
      'Three-band biquad-shelf absorption (T60 = 6.5 s, LF = 1.25×, HF = 0.28×) on an FDN-8 Householder tank for deep warm tails.',
    scientificNote:
      'Cascaded Butterworth S=1 low-shelf + high-shelf per delay line (2nd-order sections) yield steep high-frequency absorption with warm low-band sustain.',
    collection: 'absorption_lab_m3_3',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 8,
    matrixFamily: 'householder',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'biquadShelf',
    targetRt60Sec: 6.5,
    targetHfRatio: 0.28,
    targetLfRatio: 1.25,
    memoryTargetKiB: 128,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        300,
        180,
        {
          stages: 4,
          strategy: 2,
          minDelayMs: 3.1,
          maxDelayMs: 14.3,
          gain: 0.65,
          pattern: 2,
          seed: 3304,
          stereoSpread: 0.45,
        },
        'Ambient Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        580,
        180,
        {
          dimension: 8,
          matrixFamily: 1, // householder
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 15.7,
          maxDelayMs: 53.3,
          sizeScale: 1.0,
          absorptionMode: 3, // THREE_BAND_RT60
          absorptionTopology: 1, // biquadShelf
          rt60Sec: 6.5,
          lfDecayRatio: 1.25,
          hfDecayRatio: 0.28,
          lfCrossoverHz: 240,
          hfCrossoverHz: 1800,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3304,
        },
        'FDN-8 Dark 3-Band Biquad',
      ),
      pNode('out', 'audioOut', 880, 180, { masterGain: 0.88, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  // 5. Airy Hall
  {
    id: 'm33-airy-hall',
    name: 'Airy Hall',
    description:
      'Three-band first-order shelf absorption (T60 = 3.4 s, LF = 0.85×, HF = 0.78×) on an FDN-8 Givens orthogonal network.',
    scientificNote:
      'Controlled low-frequency tightness (0.85×) prevents low-mid muddiness while preserving open upper-mid airiness across 8 Givens-coupled lines.',
    collection: 'absorption_lab_m3_3',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 8,
    matrixFamily: 'givens',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    targetRt60Sec: 3.4,
    targetHfRatio: 0.78,
    targetLfRatio: 0.85,
    memoryTargetKiB: 128,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        300,
        180,
        {
          stages: 4,
          strategy: 2,
          minDelayMs: 2.9,
          maxDelayMs: 13.7,
          gain: 0.63,
          pattern: 2,
          seed: 3305,
          stereoSpread: 0.4,
        },
        'Hall Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        580,
        180,
        {
          dimension: 8,
          matrixFamily: 2, // givens
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 13.9,
          maxDelayMs: 47.9,
          sizeScale: 1.0,
          absorptionMode: 3, // THREE_BAND_RT60
          absorptionTopology: 0, // firstOrderShelf
          rt60Sec: 3.4,
          lfDecayRatio: 0.85,
          hfDecayRatio: 0.78,
          lfCrossoverHz: 220,
          hfCrossoverHz: 4800,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3305,
        },
        'FDN-8 Airy 3-Band Hall',
      ),
      pNode('out', 'audioOut', 880, 180, { masterGain: 0.9, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  // 6. Tight Studio
  {
    id: 'm33-tight-studio',
    name: 'Tight Studio',
    description:
      'Short calibrated room decay (T60 = 0.65 s, HF = 0.55×) on an FDN-4 Hadamard tank with short prime-oriented delays.',
    scientificNote:
      'Short-decay qualification preset exercising stronger per-round-trip attenuation without compromising passivity or early density.',
    collection: 'absorption_lab_m3_3',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 4,
    matrixFamily: 'hadamard',
    absorptionMode: 'DUAL_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    targetRt60Sec: 0.65,
    targetHfRatio: 0.55,
    targetLfRatio: 1.0,
    memoryTargetKiB: 32,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        300,
        180,
        {
          stages: 3,
          strategy: 2,
          minDelayMs: 1.7,
          maxDelayMs: 6.1,
          gain: 0.6,
          pattern: 2,
          seed: 3306,
          stereoSpread: 0.35,
        },
        'Studio Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        580,
        180,
        {
          dimension: 4,
          matrixFamily: 0, // hadamard
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 7.3,
          maxDelayMs: 21.1,
          sizeScale: 1.0,
          absorptionMode: 2, // DUAL_BAND_RT60
          absorptionTopology: 0, // firstOrderShelf
          rt60Sec: 0.65,
          hfDecayRatio: 0.55,
          lfDecayRatio: 1.0,
          hfCrossoverHz: 3200,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3306,
        },
        'FDN-4 Tight Studio',
      ),
      pNode('out', 'audioOut', 880, 180, { masterGain: 0.9, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  // 7. Endless Horizon (strictly passive long tail)
  {
    id: 'm33-endless-horizon',
    name: 'Endless Horizon',
    description:
      'Long strictly passive three-band tail (T60 = 14.0 s, LF = 0.90×, HF = 0.52×) on an FDN-8 Hadamard orthogonal network.',
    scientificNote:
      'Demonstrates energy-controlled ultra-long reverberation with guaranteed passivity (sigma_max(A)*max|H_i| < 1) and zero limiter dependence.',
    collection: 'absorption_lab_m3_3',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 8,
    matrixFamily: 'hadamard',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    targetRt60Sec: 14.0,
    targetHfRatio: 0.52,
    targetLfRatio: 0.9,
    memoryTargetKiB: 128,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        300,
        180,
        {
          stages: 4,
          strategy: 2,
          minDelayMs: 3.7,
          maxDelayMs: 16.3,
          gain: 0.66,
          pattern: 2,
          seed: 3307,
          stereoSpread: 0.45,
        },
        'Horizon Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        580,
        180,
        {
          dimension: 8,
          matrixFamily: 0, // hadamard
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 17.3,
          maxDelayMs: 59.3,
          sizeScale: 1.0,
          absorptionMode: 3, // THREE_BAND_RT60
          absorptionTopology: 0, // firstOrderShelf
          rt60Sec: 14.0,
          lfDecayRatio: 0.9,
          hfDecayRatio: 0.52,
          lfCrossoverHz: 220,
          hfCrossoverHz: 3000,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3307,
        },
        'FDN-8 Endless Passive',
      ),
      pNode('out', 'audioOut', 880, 180, { masterGain: 0.85, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  // 8. Compact Signature Candidate (<= 32 KiB delay RAM in compact profile!)
  {
    id: 'm33-compact-signature-candidate',
    name: 'Compact Signature Candidate',
    description:
      'True Stereo FDN-4 mono + compact 3-stage input & 2-stage output diffusion + 3-band absorption (T60 = 2.8 s) fitting under 32 KiB delay RAM.',
    scientificNote:
      'Primary embedded-budget candidate combining M3.1 compact diffusion, M3.2 mono-line FDN-4 (50% delay RAM savings), and M3.3 three-band per-line RT60 absorption.',
    collection: 'absorption_lab_m3_3',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 4,
    matrixFamily: 'hadamard',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    targetRt60Sec: 2.8,
    targetHfRatio: 0.48,
    targetLfRatio: 1.05,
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
          seed: 3308,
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
          matrixFamily: 0, // hadamard
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 9.7,
          maxDelayMs: 28.1,
          sizeScale: 1.0,
          absorptionMode: 3, // THREE_BAND_RT60
          absorptionTopology: 0, // firstOrderShelf
          rt60Sec: 2.8,
          lfDecayRatio: 1.05,
          hfDecayRatio: 0.48,
          lfCrossoverHz: 240,
          hfCrossoverHz: 3000,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3308,
        },
        'Compact FDN-4 3-Band',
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
];

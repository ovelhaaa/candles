/**
 * Candles M3.1 — Experimental Diffusion Lab Preset Collection (M3.1.24)
 *
 * Completely separate from the 9 historical presets in `src/config/presets.ts`
 * (which remain 100% untouched and bit-exact across M1.3.1 / M2.2 / M2.3 baselines).
 *
 * Every preset in this collection is explicitly tagged:
 *   - `collection: 'diffusion_lab_m3_1'`
 *   - `experimental: true`
 *   - `temporalSemantics: 'causal_topological_v1'`
 *   - `listeningStatus: 'LISTENING_QUALIFICATION_PENDING'`
 */

import { NODE_TYPES } from './nodeTypes';
import type { VisualEdgeLike, VisualNodeLike } from '../dsp/contract/types';
import type { TemporalSemantics } from '../dsp/compiler/contract/temporalSemantics';

export interface DiffusionLabPreset {
  id: string;
  name: string;
  description: string;
  collection: 'diffusion_lab_m3_1';
  experimental: true;
  temporalSemantics: TemporalSemantics;
  systemClassExpected: 'LTI' | 'LTV';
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
  sourceHandle = 'out',
  targetHandle = 'in-1',
): VisualEdgeLike {
  return { id, source, target, sourceHandle, targetHandle };
}

export const DIFFUSION_LAB_PRESETS: DiffusionLabPreset[] = [
  // 1. Diffusion Reference
  {
    id: 'm31-diffusion-reference',
    name: 'Diffusion Reference',
    description:
      'Clean 4-stage prime-oriented causal all-pass diffuser bank (LTI reference, zero coloration baseline).',
    collection: 'diffusion_lab_m3_1',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 200, { gain: 1.0 }),
      pNode(
        'diff1',
        'diffuserBank',
        300,
        200,
        {
          stages: 4,
          strategy: 2,
          minDelayMs: 3.1,
          maxDelayMs: 17.9,
          gain: 0.68,
          pattern: 2,
          seed: 1337,
          stereoSpread: 0.0,
        },
        'Reference Diffuser (4st)',
      ),
      pNode('out', 'audioOut', 580, 200, { gain: 1.0, limiter: 0 }),
    ],
    edges: [
      pEdge('e-in-d1', 'in', 'diff1', 'out', 'in'),
      pEdge('e-d1-out', 'diff1', 'out', 'out', 'in'),
    ],
  },

  // 2. Dense Compact
  {
    id: 'm31-dense-compact',
    name: 'Dense Compact',
    description:
      'Compact 6-stage prime causal diffuser bank maximizing early echo density (NED) with minimal delay RAM.',
    collection: 'diffusion_lab_m3_1',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    memoryTargetKiB: 32,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 200, { gain: 1.0 }),
      pNode(
        'diff_compact',
        'diffuserBank',
        300,
        200,
        {
          stages: 6,
          strategy: 2,
          minDelayMs: 1.9,
          maxDelayMs: 11.7,
          gain: 0.71,
          pattern: 2,
          seed: 2027,
          stereoSpread: 0.35,
        },
        'Dense Compact Bank (6st)',
      ),
      pNode('rot', 'stereoRotate', 540, 200, { angleDeg: 28 }, 'Stereo Rotate 28°'),
      pNode('out', 'audioOut', 760, 200, { gain: 1.0, limiter: 0 }),
    ],
    edges: [
      pEdge('e-in-dc', 'in', 'diff_compact', 'out', 'in'),
      pEdge('e-dc-rot', 'diff_compact', 'rot', 'out', 'in'),
      pEdge('e-rot-out', 'rot', 'out', 'out', 'in'),
    ],
  },

  // 3. Nested Atmosphere
  {
    id: 'm31-nested-atmosphere',
    name: 'Nested Atmosphere',
    description:
      'Gardner-inspired 2-level + 3-level strictly causal nested all-pass chain driving a damped stereo tank.',
    collection: 'diffusion_lab_m3_1',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 50, 200, { gain: 1.0 }),
      pNode(
        'nest2',
        'nestedAllpass',
        240,
        200,
        {
          levels: 2,
          outerDelayMs: 14.3,
          outerGain: 0.65,
          midDelayMs: 7.7,
          midGain: 0.55,
          innerDelayMs: 4.1,
          innerGain: 0.68,
        },
        'Input Nested 2L',
      ),
      pNode(
        'tank_mix',
        'mixer',
        450,
        200,
        { gain1: 0.65, gain2: 0.74, gain3: 0, gain4: 0, masterGain: 1.0 },
        'Tank Sum',
      ),
      pNode('tank_delay', 'delay', 650, 120, { delayMs: 47.3 }, 'Tank Delay'),
      pNode(
        'nest3',
        'nestedAllpass',
        850,
        120,
        {
          levels: 3,
          outerDelayMs: 23.7,
          outerGain: 0.62,
          midDelayMs: 12.1,
          midGain: 0.58,
          innerDelayMs: 5.3,
          innerGain: 0.66,
        },
        'Tank Nested 3L',
      ),
      pNode('damp', 'lpf', 1050, 120, { cutoff: 5200 }, 'HF Damp'),
      pNode('rot', 'stereoRotate', 1050, 280, { angleDeg: 33 }, 'Tank Rotate'),
      pNode(
        'out_mix',
        'mixer',
        1240,
        200,
        { gain1: 0.35, gain2: 0.8, gain3: 0, gain4: 0, masterGain: 1.0 },
        'Dry/Wet',
      ),
      pNode('out', 'audioOut', 1420, 200, { gain: 1.0, limiter: 0 }),
    ],
    edges: [
      pEdge('e-in-n2', 'in', 'nest2', 'out', 'in'),
      pEdge('e-n2-tmix', 'nest2', 'tank_mix', 'out', 'in-1'),
      pEdge('e-tmix-td', 'tank_mix', 'tank_delay', 'out', 'in-1'),
      pEdge('e-td-n3', 'tank_delay', 'nest3', 'out', 'in'),
      pEdge('e-n3-damp', 'nest3', 'damp', 'out', 'in-1'),
      pEdge('e-damp-rot', 'damp', 'rot', 'out', 'in'),
      pEdge('e-rot-tmix', 'rot', 'tank_mix', 'out', 'in-2'),
      pEdge('e-in-omix', 'in', 'out_mix', 'out', 'in-1'),
      pEdge('e-n3-omix', 'nest3', 'out_mix', 'out', 'in-2'),
      pEdge('e-omix-out', 'out_mix', 'out', 'out', 'in'),
    ],
  },

  // 4. Organic Diffusion
  {
    id: 'm31-organic-diffusion',
    name: 'Organic Diffusion',
    description:
      'Time-varying (LTV) modulated all-pass diffusion chain with quadrature stereo LFOs suppressing metallic modes.',
    collection: 'diffusion_lab_m3_1',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTV',
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 50, 200, { gain: 1.0 }),
      pNode(
        'mod1',
        'modAllpass',
        240,
        200,
        { delayMs: 6.7, gain: 0.66, modRateHz: 0.43, modDepthMs: 0.55, stereoPhaseDeg: 90, interpMode: 1 },
        'Mod AP 1',
      ),
      pNode(
        'mod2',
        'modAllpass',
        450,
        200,
        { delayMs: 11.3, gain: -0.64, modRateHz: 0.59, modDepthMs: 0.7, stereoPhaseDeg: 110, interpMode: 1 },
        'Mod AP 2',
      ),
      pNode(
        'mod3',
        'modAllpass',
        660,
        200,
        { delayMs: 19.7, gain: 0.62, modRateHz: 0.37, modDepthMs: 0.85, stereoPhaseDeg: 75, interpMode: 1 },
        'Mod AP 3',
      ),
      pNode(
        'tank_mix',
        'mixer',
        870,
        200,
        { gain1: 0.7, gain2: 0.72, gain3: 0, gain4: 0, masterGain: 1.0 },
        'Loop Sum',
      ),
      pNode('loop_d', 'delay', 1070, 120, { delayMs: 41.9 }, 'Loop Delay'),
      pNode('loop_lp', 'lpf', 1070, 280, { cutoff: 5800 }, 'Loop Damp'),
      pNode('out', 'audioOut', 1270, 200, { gain: 1.0, limiter: 0 }),
    ],
    edges: [
      pEdge('e-in-m1', 'in', 'mod1', 'out', 'in-1'),
      pEdge('e-m1-m2', 'mod1', 'mod2', 'out', 'in-1'),
      pEdge('e-m2-m3', 'mod2', 'mod3', 'out', 'in-1'),
      pEdge('e-m3-tm', 'mod3', 'tank_mix', 'out', 'in-1'),
      pEdge('e-tm-ld', 'tank_mix', 'loop_d', 'out', 'in-1'),
      pEdge('e-ld-lp', 'loop_d', 'loop_lp', 'out', 'in-1'),
      pEdge('e-lp-tm', 'loop_lp', 'tank_mix', 'out', 'in-2'),
      pEdge('e-tm-out', 'tank_mix', 'out', 'out', 'in'),
    ],
  },

  // 5. Stereo Bloom
  {
    id: 'm31-stereo-bloom',
    name: 'Stereo Bloom',
    description:
      'Decorrelated dual-bank all-pass cascade interleaved with orthogonal Givens rotations for wide, mono-safe bloom.',
    collection: 'diffusion_lab_m3_1',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 50, 200, { gain: 1.0 }),
      pNode(
        'sb1',
        'diffuserBank',
        240,
        200,
        {
          stages: 4,
          strategy: 4,
          minDelayMs: 2.7,
          maxDelayMs: 13.1,
          gain: 0.67,
          pattern: 2,
          seed: 3137,
          stereoSpread: 0.7,
        },
        'Stereo Bank A',
      ),
      pNode('r1', 'stereoRotate', 460, 200, { angleDeg: 36 }, 'Rotate +36°'),
      pNode(
        'sb2',
        'diffuserBank',
        660,
        200,
        {
          stages: 4,
          strategy: 2,
          minDelayMs: 5.3,
          maxDelayMs: 21.7,
          gain: 0.65,
          pattern: 2,
          seed: 6199,
          stereoSpread: 0.8,
        },
        'Stereo Bank B',
      ),
      pNode('r2', 'stereoRotate', 880, 200, { angleDeg: -26 }, 'Rotate -26°'),
      pNode('out', 'audioOut', 1090, 200, { gain: 1.0, limiter: 0 }),
    ],
    edges: [
      pEdge('e-in-sb1', 'in', 'sb1', 'out', 'in'),
      pEdge('e-sb1-r1', 'sb1', 'r1', 'out', 'in'),
      pEdge('e-r1-sb2', 'r1', 'sb2', 'out', 'in'),
      pEdge('e-sb2-r2', 'sb2', 'r2', 'out', 'in'),
      pEdge('e-r2-out', 'r2', 'out', 'out', 'in'),
    ],
  },

  // 6. FDN-4 Diffusion Lab
  {
    id: 'm31-fdn4-diffusion-lab',
    name: 'FDN-4 Diffusion Lab',
    description:
      '4x4 Hadamard FDN with coprime delay lengths, causal 4-stage input diffusion, and 2-level nested stereo output bloom.',
    collection: 'diffusion_lab_m3_1',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 40, 240, { gain: 1.0 }),
      pNode(
        'in_diff',
        'diffuserBank',
        210,
        240,
        {
          stages: 4,
          strategy: 2,
          minDelayMs: 2.9,
          maxDelayMs: 14.7,
          gain: 0.68,
          pattern: 2,
          seed: 4219,
          stereoSpread: 0.45,
        },
        'Input Diffuser (4st)',
      ),
      pNode('d1', 'delay', 440, 80, { delayMs: 31.3 }, 'FDN Delay 1'),
      pNode('d2', 'delay', 440, 180, { delayMs: 38.9 }, 'FDN Delay 2'),
      pNode('d3', 'delay', 440, 280, { delayMs: 46.7 }, 'FDN Delay 3'),
      pNode('d4', 'delay', 440, 380, { delayMs: 55.7 }, 'FDN Delay 4'),
      pNode('fdn', 'fdn4', 680, 230, { decay: 0.81 }, 'FDN-4 Hadamard'),
      pNode(
        'out_mix',
        'mixer',
        900,
        230,
        { gain1: 0.35, gain2: 0.35, gain3: 0.35, gain4: 0.35, masterGain: 1.0 },
        'FDN Sum',
      ),
      pNode(
        'out_nest',
        'nestedAllpass',
        1100,
        230,
        { levels: 2, outerDelayMs: 11.9, outerGain: 0.58, midDelayMs: 6.1, midGain: 0.5, innerDelayMs: 3.7, innerGain: 0.62 },
        'Output Nested 2L',
      ),
      pNode('out_rot', 'stereoRotate', 1300, 230, { angleDeg: 24 }, 'Output Rotate'),
      pNode('out', 'audioOut', 1490, 230, { gain: 1.0, limiter: 0 }),
    ],
    edges: [
      pEdge('e-in-id', 'in', 'in_diff', 'out', 'in'),
      pEdge('e-id-d1', 'in_diff', 'd1', 'out', 'in-1'),
      pEdge('e-id-d2', 'in_diff', 'd2', 'out', 'in-1'),
      pEdge('e-id-d3', 'in_diff', 'd3', 'out', 'in-1'),
      pEdge('e-id-d4', 'in_diff', 'd4', 'out', 'in-1'),
      pEdge('e-d1-f', 'd1', 'fdn', 'out', 'in-1'),
      pEdge('e-d2-f', 'd2', 'fdn', 'out', 'in-2'),
      pEdge('e-d3-f', 'd3', 'fdn', 'out', 'in-3'),
      pEdge('e-d4-f', 'd4', 'fdn', 'out', 'in-4'),
      pEdge('e-f-d1', 'fdn', 'd1', 'out-1', 'in-1'),
      pEdge('e-f-d2', 'fdn', 'd2', 'out-2', 'in-1'),
      pEdge('e-f-d3', 'fdn', 'd3', 'out-3', 'in-1'),
      pEdge('e-f-d4', 'fdn', 'd4', 'out-4', 'in-1'),
      pEdge('e-f-m1', 'fdn', 'out_mix', 'out-1', 'in-1'),
      pEdge('e-f-m2', 'fdn', 'out_mix', 'out-2', 'in-2'),
      pEdge('e-f-m3', 'fdn', 'out_mix', 'out-3', 'in-3'),
      pEdge('e-f-m4', 'fdn', 'out_mix', 'out-4', 'in-4'),
      pEdge('e-om-on', 'out_mix', 'out_nest', 'out', 'in'),
      pEdge('e-on-or', 'out_nest', 'out_rot', 'out', 'in'),
      pEdge('e-or-out', 'out_rot', 'out', 'out', 'in'),
    ],
  },

  // 7. Memory-Constrained Reverb (strictly <= 64 KiB delay buffer RAM at 48 kHz!)
  {
    id: 'm31-memory-constrained-reverb',
    name: 'Memory-Constrained Reverb',
    description:
      'Complete causal stereo reverb engineered to fit strictly under 64 KiB of delay buffer RAM at 48 kHz (both compact & flexible profiles).',
    collection: 'diffusion_lab_m3_1',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    memoryTargetKiB: 64,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 50, 200, { gain: 1.0 }),
      pNode(
        'pre_diff',
        'diffuserBank',
        230,
        200,
        {
          stages: 4,
          strategy: 2,
          minDelayMs: 2.3,
          maxDelayMs: 9.1,
          gain: 0.68,
          pattern: 2,
          seed: 5501,
          stereoSpread: 0.35,
        },
        'Compact Input Diffuser',
      ),
      pNode(
        'tank_mix',
        'mixer',
        450,
        200,
        { gain1: 0.65, gain2: 0.77, gain3: 0, gain4: 0, masterGain: 1.0 },
        'Tank Sum',
      ),
      pNode('tank_d', 'delay', 650, 120, { delayMs: 31.7 }, 'Tank Delay (31.7ms)'),
      pNode(
        'tank_nest',
        'nestedAllpass',
        860,
        120,
        {
          levels: 3,
          outerDelayMs: 16.7,
          outerGain: 0.63,
          midDelayMs: 9.7,
          midGain: 0.59,
          innerDelayMs: 4.3,
          innerGain: 0.66,
        },
        'Tank Nested 3L',
      ),
      pNode('tank_rot', 'stereoRotate', 1060, 120, { angleDeg: 35 }, 'Tank Rotate 35°'),
      pNode('tank_lp', 'lpf', 1060, 280, { cutoff: 4400 }, 'HF Damp'),
      pNode(
        'wet_mix',
        'mixer',
        1250,
        200,
        { gain1: 0.35, gain2: 0.85, gain3: 0, gain4: 0, masterGain: 1.0 },
        'Dry/Wet',
      ),
      pNode('out', 'audioOut', 1430, 200, { gain: 1.0, limiter: 0 }),
    ],
    edges: [
      pEdge('e-in-pd', 'in', 'pre_diff', 'out', 'in'),
      pEdge('e-pd-tm', 'pre_diff', 'tank_mix', 'out', 'in-1'),
      pEdge('e-tm-td', 'tank_mix', 'tank_d', 'out', 'in-1'),
      pEdge('e-td-tn', 'tank_d', 'tank_nest', 'out', 'in'),
      pEdge('e-tn-tr', 'tank_nest', 'tank_rot', 'out', 'in'),
      pEdge('e-tr-lp', 'tank_rot', 'tank_lp', 'out', 'in-1'),
      pEdge('e-lp-tm', 'tank_lp', 'tank_mix', 'out', 'in-2'),
      pEdge('e-in-wm', 'in', 'wet_mix', 'out', 'in-1'),
      pEdge('e-tn-wm', 'tank_nest', 'wet_mix', 'out', 'in-2'),
      pEdge('e-wm-out', 'wet_mix', 'out', 'out', 'in'),
    ],
  },
];

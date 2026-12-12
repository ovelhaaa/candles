/**
 * Candles M3.2 — Experimental True Stereo FDN Lab Preset Collection (M3.2.45–M3.2.46)
 *
 * Completely separate from:
 *   - 9 historical Classic presets (`src/config/presets.ts`) — untouched, 18 frozen baselines bit-exact.
 *   - 7 Diffusion Lab presets (`src/config/diffusionPresets.ts`) — untouched.
 *
 * Every preset in this collection is explicitly tagged:
 *   - `collection: 'stereo_fdn_lab_m3_2'`
 *   - `experimental: true`
 *   - `temporalSemantics: 'causal_topological_v1'`
 *   - `listeningStatus: 'LISTENING_QUALIFICATION_PENDING'`
 */

import { NODE_TYPES } from './nodeTypes';
import type { VisualEdgeLike, VisualNodeLike } from '../dsp/contract/types';
import type { TemporalSemantics } from '../dsp/compiler/contract/temporalSemantics';

export interface StereoFdnLabPreset {
  id: string;
  name: string;
  description: string;
  collection: 'stereo_fdn_lab_m3_2';
  experimental: true;
  temporalSemantics: TemporalSemantics;
  systemClassExpected: 'LTI' | 'LTV' | 'NONLINEAR';
  dimension: 2 | 4 | 8;
  matrixFamily: string;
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

export const STEREO_FDN_LAB_PRESETS: StereoFdnLabPreset[] = [
  // 1. Compact Stereo Tank (Compact Target A <= 32 KiB)
  {
    id: 'm32-compact-stereo-tank',
    name: 'Compact Stereo Tank',
    description:
      'True Stereo FDN-4 with single-channel mono delay lines + compact 3-stage input diffuser fitting under 32 KiB delay RAM.',
    collection: 'stereo_fdn_lab_m3_2',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 4,
    matrixFamily: 'hadamard',
    memoryTargetKiB: 32,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        310,
        180,
        {
          stages: 3,
          strategy: 2,
          minDelayMs: 2.1,
          maxDelayMs: 7.9,
          gain: 0.62,
          pattern: 2,
          seed: 1103,
          stereoSpread: 0.35,
        },
        'Compact Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        600,
        180,
        {
          dimension: 4,
          matrixFamily: 0, // hadamard
          injectionFamily: 0, // dualColumnOrthogonal
          extractionFamily: 0, // orthogonal
          coupling: 0, // independent
          delayStrategy: 2, // primeOriented
          minDelayMs: 9.7,
          maxDelayMs: 29.3,
          feedbackGain: 0.85,
          damping: 0.16,
          dryMix: 0,
          wetMix: 1,
          freeze: 0,
          seed: 1337,
        },
        'Mono FDN-4 Hadamard',
      ),
      pNode('out', 'audioOut', 900, 180, { gain: 1.0, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  // 2. Wide Field
  {
    id: 'm32-wide-field',
    name: 'Wide Field',
    description:
      'FDN-4 with Givens rotation cascade, Mid/Side decorrelated injection B, and energy-balanced independent stereo extraction C.',
    collection: 'stereo_fdn_lab_m3_2',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 4,
    matrixFamily: 'givens',
    memoryTargetKiB: 32,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 180, {}, 'Audio In'),
      pNode(
        'fdn',
        'stereoFdn',
        380,
        180,
        {
          dimension: 4,
          matrixFamily: 2, // givens
          injectionFamily: 1, // hadamardColumns
          extractionFamily: 1, // orthogonal
          coupling: 0, // independent
          delayStrategy: 2, // primeOriented
          minDelayMs: 13.1,
          maxDelayMs: 41.7,
          feedbackGain: 0.86,
          damping: 0.14,
          dryMix: 0,
          wetMix: 1,
          freeze: 0,
          seed: 2411,
        },
        'Wide Givens FDN-4',
      ),
      pNode('out', 'audioOut', 720, 180, { gain: 1.0, limiter: 0 }, 'Audio Out'),
    ],
    edges: [pEdge('e1', 'in', 'fdn'), pEdge('e2', 'fdn', 'out')],
  },

  // 3. Dense Eight (Compact Target B <= 64 KiB)
  {
    id: 'm32-dense-eight',
    name: 'Dense Eight',
    description:
      '8-line True Stereo FDN using FWHT Hadamard scattering and real mono delay buffers under 64 KiB (half the RAM of stereo-duplicated FDN-8).',
    collection: 'stereo_fdn_lab_m3_2',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 8,
    matrixFamily: 'hadamard',
    memoryTargetKiB: 64,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 180, {}, 'Audio In'),
      pNode(
        'fdn',
        'stereoFdn',
        380,
        180,
        {
          dimension: 8,
          matrixFamily: 0, // hadamard
          injectionFamily: 0, // dualColumnOrthogonal
          extractionFamily: 0, // orthogonal
          coupling: 0, // independent
          delayStrategy: 2, // primeOriented
          minDelayMs: 11.3,
          maxDelayMs: 43.9,
          feedbackGain: 0.84,
          damping: 0.18,
          dryMix: 0,
          wetMix: 1,
          freeze: 0,
          seed: 3001,
        },
        'Mono FDN-8 Hadamard',
      ),
      pNode('out', 'audioOut', 720, 180, { gain: 1.0, limiter: 0 }, 'Audio Out'),
    ],
    edges: [pEdge('e1', 'in', 'fdn'), pEdge('e2', 'fdn', 'out')],
  },

  // 4. Sparse Bloom
  {
    id: 'm32-sparse-bloom',
    name: 'Sparse Bloom',
    description:
      '8-line FDN with butterfly sparse-orthogonal feedback matrix and split L/R injection for gradual stereo blooming density.',
    collection: 'stereo_fdn_lab_m3_2',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 8,
    matrixFamily: 'sparseOrthogonal',
    memoryTargetKiB: 64,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 180, {}, 'Audio In'),
      pNode(
        'fdn',
        'stereoFdn',
        380,
        180,
        {
          dimension: 8,
          matrixFamily: 3, // sparseOrthogonal
          sparseMode: 1, // butterfly
          injectionFamily: 3, // pairwise
          extractionFamily: 2, // alternatingSigns
          coupling: 2, // sharedBasis
          delayStrategy: 2, // primeOriented
          minDelayMs: 12.7,
          maxDelayMs: 46.1,
          feedbackGain: 0.85,
          damping: 0.15,
          dryMix: 0,
          wetMix: 1,
          freeze: 0,
          seed: 4219,
        },
        'Sparse Orthogonal FDN-8',
      ),
      pNode('out', 'audioOut', 720, 180, { gain: 1.0, limiter: 0 }, 'Audio Out'),
    ],
    edges: [pEdge('e1', 'in', 'fdn'), pEdge('e2', 'fdn', 'out')],
  },

  // 5. Velvet Chamber
  {
    id: 'm32-velvet-chamber',
    name: 'Velvet Chamber',
    description:
      '4-stage prime-oriented input diffuser feeding a damped Householder FDN-4 mono tank for smooth chamber reverberation.',
    collection: 'stereo_fdn_lab_m3_2',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 4,
    matrixFamily: 'householder',
    memoryTargetKiB: 64,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        310,
        180,
        {
          stages: 4,
          strategy: 2,
          minDelayMs: 2.3,
          maxDelayMs: 11.3,
          gain: 0.62,
          pattern: 2,
          seed: 5113,
          stereoSpread: 0.35,
        },
        'Chamber Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        600,
        180,
        {
          dimension: 4,
          matrixFamily: 1, // householder
          injectionFamily: 0, // dualColumnOrthogonal
          extractionFamily: 1, // alternatingSigns
          coupling: 0, // independent
          delayStrategy: 2, // primeOriented
          minDelayMs: 13.7,
          maxDelayMs: 38.9,
          feedbackGain: 0.83,
          damping: 0.24,
          dryMix: 0,
          wetMix: 1,
          freeze: 0,
          seed: 5209,
        },
        'Householder FDN-4 Tank',
      ),
      pNode('out', 'audioOut', 900, 180, { gain: 1.0, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  // 6. Deep Space
  {
    id: 'm32-deep-space',
    name: 'Deep Space',
    description:
      'Long ambient 8-line Seeded Random Orthogonal FDN with input diffusion and asymmetric independent stereo extraction.',
    collection: 'stereo_fdn_lab_m3_2',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 8,
    matrixFamily: 'randomOrthogonal',
    memoryTargetKiB: 128,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        310,
        180,
        {
          stages: 3,
          strategy: 2,
          minDelayMs: 3.1,
          maxDelayMs: 13.7,
          gain: 0.64,
          pattern: 2,
          seed: 6101,
          stereoSpread: 0.4,
        },
        'Deep Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        600,
        180,
        {
          dimension: 8,
          matrixFamily: 4, // randomOrthogonal
          injectionFamily: 0, // dualColumnOrthogonal
          extractionFamily: 5, // asymmetric
          coupling: 4, // asymmetric
          delayStrategy: 2, // primeOriented
          minDelayMs: 21.1,
          maxDelayMs: 67.3,
          feedbackGain: 0.91,
          damping: 0.12,
          dryMix: 0,
          wetMix: 1,
          freeze: 0,
          seed: 6421,
        },
        'Random Orthogonal FDN-8 Deep Tank',
      ),
      pNode('out', 'audioOut', 900, 180, { gain: 1.0, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  // 7. Matrix Laboratory
  {
    id: 'm32-matrix-laboratory',
    name: 'Matrix Laboratory',
    description:
      'Controlled LTI FDN-4 Householder testbed designed for inspecting A/B/C orthogonality, 2x2 transfer SVD, and per-line energy flow.',
    collection: 'stereo_fdn_lab_m3_2',
    experimental: true,
    temporalSemantics: 'causal_topological_v1',
    systemClassExpected: 'LTI',
    dimension: 4,
    matrixFamily: 'householder',
    memoryTargetKiB: 32,
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    nodes: [
      pNode('in', 'audioIn', 60, 180, {}, 'Audio In'),
      pNode(
        'fdn',
        'stereoFdn',
        380,
        180,
        {
          dimension: 4,
          matrixFamily: 1, // householder
          injectionFamily: 0, // dualColumnOrthogonal
          extractionFamily: 0, // orthogonal
          coupling: 0, // independent
          delayStrategy: 2, // primeOriented
          minDelayMs: 11.3,
          maxDelayMs: 37.9,
          feedbackGain: 0.84,
          damping: 0.1,
          dryMix: 0,
          wetMix: 1,
          freeze: 0,
          seed: 7331,
        },
        'Matrix Lab FDN-4',
      ),
      pNode('out', 'audioOut', 720, 180, { gain: 1.0, limiter: 0 }, 'Audio Out'),
    ],
    edges: [pEdge('e1', 'in', 'fdn'), pEdge('e2', 'fdn', 'out')],
  },
];

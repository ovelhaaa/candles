/**
 * Candles M3.5 — Reverb Candidate Schema & Common Musical Control Contract
 * (M3.5.1, M3.5.33–M3.5.41, M3.5.47, M3.5.64–M3.5.67)
 *
 * Reuses existing Candles visual graph (`VisualNodeLike[]`, `VisualEdgeLike[]`),
 * Graph IR v2, and Preset conventions without creating a redundant graph format.
 *
 * Pure TypeScript — zero React/DOM/WebAudio dependencies.
 */

import type { VisualEdgeLike, VisualNodeLike } from '../contract/types';
import type { TemporalSemantics } from '../compiler/contract/temporalSemantics';
import type { MemoryProfile } from '../memory/bufferPolicy';
import type { AbsorptionModeName, AbsorptionTopologyName } from '../fdn/topology/stereoFdnLayout';
import type { FractionalDelayInterpolator } from '../primitives/fractionalDelay';
import type { ModulationModeName } from '../modulation/types';

export type ReverbFamilyId = 'signature' | 'signature_micro' | 'velvet' | 'horizon';

export type CandidateQualificationBadge =
  | 'EXPERIMENTAL'
  | 'DSP_QUALIFIED'
  | 'STABILITY_QUALIFIED'
  | 'REFERENCE_FROZEN'
  | 'LISTENING_PENDING'
  | 'HUMAN_EVALUATED'
  | 'CPP_PROTOTYPE_PENDING';

export type ListeningQualificationStatus =
  | 'LISTENING_QUALIFICATION_PENDING'
  | 'LISTENING_SESSION_PREPARED'
  | 'LISTENING_IN_PROGRESS'
  | 'HUMAN_LISTENING_COMPLETED';

export type MixCrossfadeLaw = 'linear' | 'equalPower';

export type MusicalControlId =
  | 'mix'
  | 'decay'
  | 'size'
  | 'damping'
  | 'bassDecay'
  | 'diffusion'
  | 'modAmount'
  | 'modRate'
  | 'stereoWidth'
  | 'preDelay'
  | 'tone'
  | 'freeze';

export type MusicalControlScope = 'shared' | 'family_specific' | 'structural' | 'research';

export interface MusicalControlDefinition {
  id: MusicalControlId;
  label: string;
  scope: MusicalControlScope;
  unit: string;
  min: number;
  max: number;
  defaultValue: number;
  step: number;
  /** True if changing this control is hot-smoothed in-place; false if it requires structural recompile */
  hotRuntimeUpdate: boolean;
  mappingDescription: string;
}

export interface MusicalControlValues {
  mix: number; // 0..1 (1.0 = wet-only analysis mode)
  mixLaw: MixCrossfadeLaw;
  decay: number; // RT60 target in seconds
  size: number; // structural scale factor (0.5..1.5, recompile required)
  damping: number; // 0..1 normalized (0 = airy/bright HF ratio ~0.85, 1 = dark HF ratio ~0.22)
  bassDecay: number; // 0.5..1.4 LF decay ratio
  diffusion: number; // 0..1 scales input/output diffuser all-pass gain safely within [0, 0.72]
  modAmount: number; // 0..1 scales depthMs within pre-allocated headroom
  modRate: number; // Hz (0.05..2.0)
  stereoWidth: number; // 0..1.5 (1.0 = nominal stereo, 0.0 = mono foldback)
  preDelay: number; // ms (structural / separate memory budget!)
  tone: number; // -1..+1 output tilt (independent of internal loop absorption)
  freeze: boolean;
}

export interface SignatureSeriesCandidate {
  id: string;
  version: string;
  name: string;
  family: ReverbFamilyId;
  familyLabel: string;
  collection: 'signature_series_m3_5';
  musicalObjective: string;
  description: string;
  scientificNote: string;
  intendedApplications: string[];
  limitations: string[];
  temporalSemantics: TemporalSemantics;
  memoryProfile: MemoryProfile;
  delayBudgetTargetKiB: number;
  systemClassExpected: 'LTI' | 'LTV';
  isPrimaryFamilyReference: boolean;
  isFrozenCppReference: boolean;
  qualificationBadges: CandidateQualificationBadge[];
  listeningStatus: ListeningQualificationStatus;
  dimension: 2 | 4 | 8;
  matrixFamily: string;
  absorptionMode: AbsorptionModeName;
  absorptionTopology: AbsorptionTopologyName;
  modulationMode: ModulationModeName;
  interpolation: FractionalDelayInterpolator;
  modLineMask: number;
  qualifiedDecayRangeSec: [number, number];
  defaultMusicalControls: MusicalControlValues;
  exposedControls: MusicalControlId[];
  nodes: VisualNodeLike[];
  edges: VisualEdgeLike[];
}

export const COMMON_MUSICAL_CONTROL_CONTRACT: MusicalControlDefinition[] = [
  {
    id: 'mix',
    label: 'Mix',
    scope: 'shared',
    unit: '%',
    min: 0,
    max: 1,
    defaultValue: 1.0,
    step: 0.01,
    hotRuntimeUpdate: true,
    mappingDescription:
      'Maps dryMix & wetMix via selectable linear (1-m, m) or equal-power (cos(m*pi/2), sin(m*pi/2)) law; 1.0 preserves strict wet-only analysis.',
  },
  {
    id: 'decay',
    label: 'Decay',
    scope: 'shared',
    unit: 's',
    min: 0.35,
    max: 12.0,
    defaultValue: 2.8,
    step: 0.05,
    hotRuntimeUpdate: true,
    mappingDescription:
      'Maps directly to stereoFdn.rt60Sec with smooth internal dissipation-rate interpolation (preserves tail without resetting buffers).',
  },
  {
    id: 'damping',
    label: 'Damping',
    scope: 'shared',
    unit: '%',
    min: 0,
    max: 1,
    defaultValue: 0.56,
    step: 0.01,
    hotRuntimeUpdate: true,
    mappingDescription:
      'Maps inversely to internal loop stereoFdn.hfDecayRatio = 0.88 - 0.68 * damping (true in-loop HF absorption, distinct from post-output Tone EQ).',
  },
  {
    id: 'bassDecay',
    label: 'Bass Decay',
    scope: 'shared',
    unit: '×',
    min: 0.5,
    max: 1.35,
    defaultValue: 1.05,
    step: 0.01,
    hotRuntimeUpdate: true,
    mappingDescription:
      'Maps directly to internal loop stereoFdn.lfDecayRatio (three-band first-order shelf low-frequency decay multiplier).',
  },
  {
    id: 'diffusion',
    label: 'Diffusion',
    scope: 'shared',
    unit: '%',
    min: 0,
    max: 1,
    defaultValue: 0.85,
    step: 0.01,
    hotRuntimeUpdate: true,
    mappingDescription:
      'Scales input/output diffuserBank all-pass gains proportionally within passive bounds [0.0, 0.72] without mutating stage topology.',
  },
  {
    id: 'modAmount',
    label: 'Mod Amount',
    scope: 'shared',
    unit: '%',
    min: 0,
    max: 1,
    defaultValue: 0.5,
    step: 0.01,
    hotRuntimeUpdate: true,
    mappingDescription:
      'Scales stereoFdn.modDepthMs within the pre-allocated safe headroom envelope (never triggers audio-thread buffer reallocation).',
  },
  {
    id: 'modRate',
    label: 'Mod Rate',
    scope: 'shared',
    unit: 'Hz',
    min: 0.05,
    max: 2.0,
    defaultValue: 0.42,
    step: 0.01,
    hotRuntimeUpdate: true,
    mappingDescription:
      'Maps directly to stereoFdn.modRateHz updating phase increments continuously without resetting oscillator phase.',
  },
  {
    id: 'stereoWidth',
    label: 'Stereo Width',
    scope: 'shared',
    unit: '×',
    min: 0,
    max: 1.5,
    defaultValue: 1.0,
    step: 0.02,
    hotRuntimeUpdate: true,
    mappingDescription:
      'Output Mid/Side balance (0 = mono sum for compatibility check, 1.0 = natural FDN extraction; bounded <= 1.5 to prevent artificial Side inflation).',
  },
  {
    id: 'size',
    label: 'Size',
    scope: 'structural',
    unit: '×',
    min: 0.65,
    max: 1.45,
    defaultValue: 1.0,
    step: 0.05,
    hotRuntimeUpdate: false,
    mappingDescription:
      'STRUCTURAL PARAMETER: Scales FDN delay geometry (stereoFdn.sizeScale), recalculates capacities & per-line absorption, and requires deterministic plan recompile.',
  },
  {
    id: 'preDelay',
    label: 'Pre-Delay',
    scope: 'structural',
    unit: 'ms',
    min: 0,
    max: 100,
    defaultValue: 0,
    step: 1,
    hotRuntimeUpdate: false,
    mappingDescription:
      'STRUCTURAL / SEPARATE MEMORY BUDGET: Optional stereo pre-delay (100 ms @ 48 kHz Float32 = 38.4 kB additional RAM, always accounted separately from tank RAM).',
  },
  {
    id: 'tone',
    label: 'Tone',
    scope: 'family_specific',
    unit: 'tilt',
    min: -1,
    max: 1,
    defaultValue: 0,
    step: 0.05,
    hotRuntimeUpdate: true,
    mappingDescription:
      'Optional post-reverb output spectral tilt, kept strictly independent of in-loop frequency-dependent absorption.',
  },
  {
    id: 'freeze',
    label: 'Freeze',
    scope: 'shared',
    unit: 'on/off',
    min: 0,
    max: 1,
    defaultValue: 0,
    step: 1,
    hotRuntimeUpdate: true,
    mappingDescription:
      'Engages STATIC_SAFE_FREEZE on certified unitary matrices (smoothly ramps modulation to 0 before holding lossless feedback; rejected on expansive matrices).',
  },
];

export interface MappedRuntimeUpdate {
  nodeId: string;
  paramName: string;
  value: number;
  requiresRecompile: boolean;
}

/**
 * Computes exact dryMix / wetMix gains for linear or equal-power crossfade law (M3.5.34).
 * At mix = 1.0, both laws produce exact wet-only (dry = 0, wet = 1).
 */
export function computeMixGains(mix: number, law: MixCrossfadeLaw): { dryMix: number; wetMix: number } {
  const m = Math.max(0, Math.min(1, Number.isFinite(mix) ? mix : 1));
  if (m >= 0.999999) return { dryMix: 0, wetMix: 1 };
  if (m <= 1e-6) return { dryMix: 1, wetMix: 0 };
  if (law === 'equalPower') {
    const theta = m * Math.PI * 0.5;
    return {
      dryMix: Number(Math.cos(theta).toFixed(6)),
      wetMix: Number(Math.sin(theta).toFixed(6)),
    };
  }
  return {
    dryMix: Number((1 - m).toFixed(6)),
    wetMix: Number(m.toFixed(6)),
  };
}

/**
 * Maps high-level Musical Controls to deterministic node parameter updates for a Signature Series candidate.
 */
export function mapMusicalControlToUpdates(
  candidate: SignatureSeriesCandidate,
  controlId: MusicalControlId,
  value: number,
  options: { mixLaw?: MixCrossfadeLaw; maxModDepthMs?: number } = {},
): MappedRuntimeUpdate[] {
  const fdnNode = candidate.nodes.find((n) => n.type === 'stereoFdn');
  const inDiff = candidate.nodes.find((n) => n.id === 'in_diff');
  const outDiff = candidate.nodes.find((n) => n.id === 'out_diff');
  const fdnId = fdnNode?.id ?? 'fdn';

  switch (controlId) {
    case 'mix': {
      const { dryMix, wetMix } = computeMixGains(value, options.mixLaw ?? candidate.defaultMusicalControls.mixLaw);
      return [
        { nodeId: fdnId, paramName: 'dryMix', value: dryMix, requiresRecompile: false },
        { nodeId: fdnId, paramName: 'wetMix', value: wetMix, requiresRecompile: false },
      ];
    }
    case 'decay': {
      const [lo, hi] = candidate.qualifiedDecayRangeSec;
      const clamped = Math.max(lo, Math.min(hi, value));
      return [{ nodeId: fdnId, paramName: 'rt60Sec', value: clamped, requiresRecompile: false }];
    }
    case 'damping': {
      const d = Math.max(0, Math.min(1, value));
      const hfRatio = Number((0.88 - 0.68 * d).toFixed(4));
      return [{ nodeId: fdnId, paramName: 'hfDecayRatio', value: hfRatio, requiresRecompile: false }];
    }
    case 'bassDecay': {
      const lfRatio = Math.max(0.5, Math.min(1.35, value));
      return [{ nodeId: fdnId, paramName: 'lfDecayRatio', value: Number(lfRatio.toFixed(4)), requiresRecompile: false }];
    }
    case 'diffusion': {
      const amt = Math.max(0, Math.min(1, value));
      const updates: MappedRuntimeUpdate[] = [];
      if (inDiff) {
        const nomGain = Number((inDiff.data?.params as any)?.gain?.value ?? 0.63);
        updates.push({
          nodeId: inDiff.id,
          paramName: 'gain',
          value: Number(Math.min(0.72, nomGain * (amt / Math.max(0.01, candidate.defaultMusicalControls.diffusion))).toFixed(4)),
          requiresRecompile: false,
        });
      }
      if (outDiff) {
        const nomGain = Number((outDiff.data?.params as any)?.gain?.value ?? 0.56);
        updates.push({
          nodeId: outDiff.id,
          paramName: 'gain',
          value: Number(Math.min(0.72, nomGain * (amt / Math.max(0.01, candidate.defaultMusicalControls.diffusion))).toFixed(4)),
          requiresRecompile: false,
        });
      }
      return updates;
    }
    case 'modAmount': {
      const nomDepth = Number((fdnNode?.data?.params as any)?.modDepthMs?.value ?? 0.45);
      const ceiling = options.maxModDepthMs ?? Math.max(nomDepth, 0.45);
      const targetDepth = Math.max(0, Math.min(ceiling, Math.max(0, Math.min(1, value)) * ceiling));
      return [{ nodeId: fdnId, paramName: 'modDepthMs', value: Number(targetDepth.toFixed(4)), requiresRecompile: false }];
    }
    case 'modRate': {
      const r = Math.max(0.05, Math.min(2.0, value));
      return [{ nodeId: fdnId, paramName: 'modRateHz', value: Number(r.toFixed(4)), requiresRecompile: false }];
    }
    case 'freeze': {
      return [{ nodeId: fdnId, paramName: 'freeze', value: value >= 0.5 ? 1 : 0, requiresRecompile: false }];
    }
    case 'size': {
      const s = Math.max(0.65, Math.min(1.45, value));
      return [{ nodeId: fdnId, paramName: 'sizeScale', value: Number(s.toFixed(4)), requiresRecompile: true }];
    }
    default:
      return [];
  }
}

/**
 * Estimates optional stereo pre-delay RAM separately so it is NEVER hidden inside the 32 KiB tank budget (M3.5.41).
 */
export function estimatePreDelayMemoryBytes(preDelayMs: number, sampleRate = 48000): {
  samplesPerChannel: number;
  stereoFloat32Bytes: number;
  stereoFloat32KiB: number;
} {
  const clampedMs = Math.max(0, Math.min(250, preDelayMs));
  const samplesPerChannel = clampedMs > 0 ? Math.ceil((clampedMs * sampleRate) / 1000) + 4 : 0;
  const stereoFloat32Bytes = samplesPerChannel * 2 * 4;
  return {
    samplesPerChannel,
    stereoFloat32Bytes,
    stereoFloat32KiB: Number((stereoFloat32Bytes / 1024).toFixed(2)),
  };
}

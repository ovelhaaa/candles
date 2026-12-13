/**
 * Candles M3.5 — Signature Series Author Reverb Collection (`signature_series_m3_5`)
 *
 * Strictly separate from ALL 38 historical presets:
 *   - 9 Classic presets (`src/config/presets.ts`) — untouched, 18 frozen baselines bit-exact.
 *   - 7 Diffusion Lab presets (`src/config/diffusionPresets.ts`) — untouched.
 *   - 7 Stereo FDN Lab presets (`src/config/stereoFdnPresets.ts`) — untouched.
 *   - 8 Absorption Lab presets (`src/config/absorptionPresets.ts`) — untouched.
 *   - 7 Modulation Lab presets (`src/config/modulationPresets.ts`) — untouched.
 *
 * Families:
 *   1. Signature (Primary Reference — derived directly from exact compiled `m33-compact-signature-candidate`!)
 *      - Signature Selective (v1 Frozen Reference Candidate, 2 longest lines cubic, <= 24 KiB delay RAM)
 *      - Signature Static (Full-preset LTI anchor)
 *      - Signature Organic (4-line multi-rate sine cubic)
 *      - Signature Drift (4-line smooth-random cubic)
 *      - Signature Selective Drift (2-longest-lines smooth-random cubic)
 *      - Signature Eco (2-longest-lines linear low-cost)
 *   2. Signature Micro (`<= 16 KiB` primary embedded candidate + `<= 8 KiB` experimental room)
 *   3. Velvet (High-density rapid-mixing smooth tail, Compact `<= 32 KiB` & Standard `<= 64 KiB`)
 *   4. Horizon (Long atmospheric decay `2–12 s`, Balanced & Dark spectral evolution, certified `STATIC_SAFE_FREEZE`)
 *
 * Honesty contract:
 *   All presets start with `listeningStatus: 'LISTENING_QUALIFICATION_PENDING'` and
 *   `CPP_PROTOTYPE_PENDING`. No human listening results are fabricated.
 */

import { NODE_TYPES } from './nodeTypes';
import type { VisualEdgeLike, VisualNodeLike } from '../dsp/contract/types';
import type { SignatureSeriesCandidate } from '../dsp/architectures/candidateSchema';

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

/**
 * Exact M3.3 Compact Signature Candidate (`m33-compact-signature-candidate`) graph builder (M3.5.0-E).
 * Preserves EVERY parameter of the original preset verbatim (diffusers, matrices, seeds, delays,
 * 3-band absorption RT60=2.8s, LF=1.05, HF=0.48, xovers 240/3000 Hz, masterGain=0.9, limiter=0),
 * varying ONLY explicit `fdnOverrides` for controlled Regime-A / Same-Topology comparisons!
 */
export function buildExactCompactSignatureGraph(
  fdnOverrides: Record<string, number | string | number[]> = {},
  fdnLabel = 'Signature FDN-4 3-Band',
): { nodes: VisualNodeLike[]; edges: VisualEdgeLike[] } {
  return {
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
          injectionFamily: 0, // dualColumnOrthogonal
          extractionFamily: 0, // orthogonal
          coupling: 0, // independent
          delayStrategy: 2, // primeOriented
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
          ...fdnOverrides,
        },
        fdnLabel,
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
  };
}

export const SIGNATURE_SERIES_PRESETS: SignatureSeriesCandidate[] = [
  // =========================================================================
  // FAMILY 1 — SIGNATURE (Primary Reference Collection)
  // =========================================================================
  {
    id: 'sig-v1-selective',
    version: '1.0.0',
    name: 'Signature Selective (Reference v1)',
    family: 'signature',
    familyLabel: 'Signature',
    collection: 'signature_series_m3_5',
    musicalObjective:
      'General-purpose studio/embedded reverb: dense tail, suppressed metallic ringing, low estimated pitch deviation, <= 24 KiB delay RAM.',
    description:
      'Primary M3.5 reference candidate: exact Compact Signature topology (3-in + FDN-4 Hadamard + 3-band 1st-order shelf + 2-out) with selective cubic modulation on the 2 longest delay lines (0.45 ms @ 0.42 Hz).',
    scientificNote:
      'Halves modulation FLOPs (46 vs 92 FLOPs/smp) and headroom bytes relative to 4-line modulation while preserving strong periodicity suppression and strict PRE_ABSORPTION_TAP / STATIC_SAFE_FREEZE behavior.',
    intendedApplications: ['Clean & driven guitar', 'Synthesizers & pads', 'Acoustic piano', 'General mix ambience'],
    limitations: [
      'Human listening qualification is pending (LISTENING_QUALIFICATION_PENDING).',
      'Size & Pre-Delay require structural recompile rather than continuous hot-morphing.',
      'Shared sine LUT (32.0 KiB Float64 in JS; planned 1–4 KiB Flash ROM in C++) is accounted separately from instance delay RAM.',
    ],
    temporalSemantics: 'causal_topological_v1',
    memoryProfile: 'compact',
    delayBudgetTargetKiB: 24,
    systemClassExpected: 'LTV',
    isPrimaryFamilyReference: true,
    isFrozenCppReference: true,
    qualificationBadges: [
      'DSP_QUALIFIED',
      'STABILITY_QUALIFIED',
      'REFERENCE_FROZEN',
      'LISTENING_PENDING',
      'CPP_PROTOTYPE_PENDING',
    ],
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    dimension: 4,
    matrixFamily: 'hadamard',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    modulationMode: 'multiRateSine',
    interpolation: 'cubic',
    modLineMask: 12, // 0b1100 -> 2 longest lines (indices 2, 3)
    qualifiedDecayRangeSec: [0.35, 8.0],
    defaultMusicalControls: {
      mix: 1.0,
      mixLaw: 'linear',
      decay: 2.8,
      size: 1.0,
      damping: 0.59,
      bassDecay: 1.05,
      diffusion: 0.85,
      modAmount: 1.0,
      modRate: 0.42,
      stereoWidth: 1.0,
      preDelay: 0,
      tone: 0,
      freeze: false,
    },
    exposedControls: ['mix', 'decay', 'damping', 'bassDecay', 'diffusion', 'modAmount', 'modRate', 'stereoWidth', 'size', 'freeze'],
    ...buildExactCompactSignatureGraph(
      {
        modulationEnabled: 1,
        modulationMode: 2, // multiRateSine
        modInterpolation: 2, // cubic
        modLineMask: 12, // 0b1100 (lines 2 & 3 = two longest lines)
        modDepthMs: 0.45,
        modRateHz: 0.42,
        modRateSpread: 0.25,
        modPhaseMode: 1, // quadrature
        modSeed: 3401,
        modulationSafetyPolicy: 1,
      },
      'Signature FDN-4 Selective Cubic',
    ),
  },

  {
    id: 'sig-v1-static',
    version: '1.0.0',
    name: 'Signature Static (LTI Reference)',
    family: 'signature',
    familyLabel: 'Signature',
    collection: 'signature_series_m3_5',
    musicalObjective:
      'Zero-modulation full-preset LTI anchor identical to M3.3 Compact Signature Candidate for controlled Regime-A comparisons.',
    description:
      'Bit-identical LTI counterpart to Signature Selective with modulation disabled (0 B modulation RAM, 0 modulation FLOPs).',
    scientificNote:
      'Full-preset reference (`FULL_PRESET_REFERENCE`) preserving exact M3.3 Compact Signature Candidate topology, delays, gains, seeds, and 3-band absorption.',
    intendedApplications: ['Controlled A/B reference vs modulated variants', 'Zero-pitch-shift acoustic tails'],
    limitations: [
      'Higher late-tail periodicity than modulated variants on dry percussive impulses.',
      'Human listening qualification pending.',
    ],
    temporalSemantics: 'causal_topological_v1',
    memoryProfile: 'compact',
    delayBudgetTargetKiB: 24,
    systemClassExpected: 'LTI',
    isPrimaryFamilyReference: false,
    isFrozenCppReference: false,
    qualificationBadges: ['DSP_QUALIFIED', 'STABILITY_QUALIFIED', 'LISTENING_PENDING'],
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    dimension: 4,
    matrixFamily: 'hadamard',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    modulationMode: 'none',
    interpolation: 'integer',
    modLineMask: 0,
    qualifiedDecayRangeSec: [0.35, 8.0],
    defaultMusicalControls: {
      mix: 1.0,
      mixLaw: 'linear',
      decay: 2.8,
      size: 1.0,
      damping: 0.59,
      bassDecay: 1.05,
      diffusion: 0.85,
      modAmount: 0.0,
      modRate: 0.42,
      stereoWidth: 1.0,
      preDelay: 0,
      tone: 0,
      freeze: false,
    },
    exposedControls: ['mix', 'decay', 'damping', 'bassDecay', 'diffusion', 'stereoWidth', 'size', 'freeze'],
    ...buildExactCompactSignatureGraph(
      {
        modulationEnabled: 0,
        modulationMode: 0,
        modDepthMs: 0,
      },
      'Signature FDN-4 Static LTI',
    ),
  },

  {
    id: 'sig-v1-organic',
    version: '1.0.0',
    name: 'Signature Organic (4-Line Cubic)',
    family: 'signature',
    familyLabel: 'Signature',
    collection: 'signature_series_m3_5',
    musicalObjective:
      'All-4-line quadrature multi-rate sine cubic modulation for maximum periodic decorrelation in the exact Signature topology.',
    description:
      'Exact Signature topology with independent multi-rate sine cubic modulation across all 4 mono delay lines (0.42 ms @ 0.42 Hz).',
    scientificNote:
      'Direct controlled Regime-A contrast against Signature Static and Signature Selective.',
    intendedApplications: ['Lush guitar & synth chords', 'Sustained pad immersion'],
    limitations: [
      '2× modulation FLOPs vs Signature Selective (92 vs 46 FLOPs/smp).',
      'Human listening qualification pending.',
    ],
    temporalSemantics: 'causal_topological_v1',
    memoryProfile: 'compact',
    delayBudgetTargetKiB: 24,
    systemClassExpected: 'LTV',
    isPrimaryFamilyReference: false,
    isFrozenCppReference: false,
    qualificationBadges: ['DSP_QUALIFIED', 'STABILITY_QUALIFIED', 'LISTENING_PENDING'],
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    dimension: 4,
    matrixFamily: 'hadamard',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    modulationMode: 'multiRateSine',
    interpolation: 'cubic',
    modLineMask: 15,
    qualifiedDecayRangeSec: [0.35, 8.0],
    defaultMusicalControls: {
      mix: 1.0,
      mixLaw: 'linear',
      decay: 2.8,
      size: 1.0,
      damping: 0.59,
      bassDecay: 1.05,
      diffusion: 0.85,
      modAmount: 1.0,
      modRate: 0.42,
      stereoWidth: 1.0,
      preDelay: 0,
      tone: 0,
      freeze: false,
    },
    exposedControls: ['mix', 'decay', 'damping', 'bassDecay', 'diffusion', 'modAmount', 'modRate', 'stereoWidth', 'size', 'freeze'],
    ...buildExactCompactSignatureGraph(
      {
        modulationEnabled: 1,
        modulationMode: 2, // multiRateSine
        modInterpolation: 2, // cubic
        modLineMask: 15, // all 4 lines
        modDepthMs: 0.42,
        modRateHz: 0.42,
        modRateSpread: 0.25,
        modPhaseMode: 1, // quadrature
        modSeed: 3401,
        modulationSafetyPolicy: 1,
      },
      'Signature FDN-4 Organic Cubic',
    ),
  },

  {
    id: 'sig-v1-drift',
    version: '1.0.0',
    name: 'Signature Drift (SmoothRandom)',
    family: 'signature',
    familyLabel: 'Signature',
    collection: 'signature_series_m3_5',
    musicalObjective:
      'Aperiodic non-cyclic tail evolution without sine LFO periodicity or shared sine LUT memory.',
    description:
      'Exact Signature topology using deterministic cubic-Hermite SmoothRandom modulation across all 4 lines (0.50 ms @ 0.50 Hz, 0 B sine LUT).',
    scientificNote:
      'Zero shared sine LUT required; eliminates periodic FM sideband clustering on sustained harmonic material.',
    intendedApplications: ['Solo piano & acoustic strings', 'Sustained synth leads sensitive to cyclic LFOs'],
    limitations: [
      'Slightly higher per-line modulator state bytes (304 B vs 160 B), though 0 B shared sine LUT.',
      'Human listening qualification pending.',
    ],
    temporalSemantics: 'causal_topological_v1',
    memoryProfile: 'compact',
    delayBudgetTargetKiB: 24,
    systemClassExpected: 'LTV',
    isPrimaryFamilyReference: false,
    isFrozenCppReference: false,
    qualificationBadges: ['DSP_QUALIFIED', 'STABILITY_QUALIFIED', 'LISTENING_PENDING'],
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    dimension: 4,
    matrixFamily: 'hadamard',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    modulationMode: 'smoothRandom',
    interpolation: 'cubic',
    modLineMask: 15,
    qualifiedDecayRangeSec: [0.35, 8.0],
    defaultMusicalControls: {
      mix: 1.0,
      mixLaw: 'linear',
      decay: 2.8,
      size: 1.0,
      damping: 0.59,
      bassDecay: 1.05,
      diffusion: 0.85,
      modAmount: 1.0,
      modRate: 0.5,
      stereoWidth: 1.0,
      preDelay: 0,
      tone: 0,
      freeze: false,
    },
    exposedControls: ['mix', 'decay', 'damping', 'bassDecay', 'diffusion', 'modAmount', 'modRate', 'stereoWidth', 'size', 'freeze'],
    ...buildExactCompactSignatureGraph(
      {
        modulationEnabled: 1,
        modulationMode: 3, // smoothRandom
        modInterpolation: 2, // cubic
        modLineMask: 15,
        modDepthMs: 0.5,
        modRateHz: 0.5,
        modRateSpread: 0.3,
        modPhaseMode: 3, // independentSeeded
        modSmoothCurve: 2, // cubicHermite
        modSeed: 3402,
        modulationSafetyPolicy: 1,
      },
      'Signature FDN-4 SmoothRandom Drift',
    ),
  },

  {
    id: 'sig-v1-selective-drift',
    version: '1.0.0',
    name: 'Signature Selective Drift (2-Line)',
    family: 'signature',
    familyLabel: 'Signature',
    collection: 'signature_series_m3_5',
    musicalObjective:
      'Combines aperiodic SmoothRandom (zero sine LUT!) with selective 2-longest-lines cubic modulation (50 FLOPs/smp).',
    description:
      'Exact Signature topology with deterministic SmoothRandom cubic modulation on the 2 longest lines only (0.52 ms @ 0.50 Hz, 0 B shared LUT).',
    scientificNote:
      'Strong embedded alternative to Signature Selective when Flash/RAM budget prefers eliminating the sine LUT entirely.',
    intendedApplications: ['LUT-free embedded DSP', 'Piano & clean guitar tails'],
    limitations: ['Human listening qualification pending.'],
    temporalSemantics: 'causal_topological_v1',
    memoryProfile: 'compact',
    delayBudgetTargetKiB: 24,
    systemClassExpected: 'LTV',
    isPrimaryFamilyReference: false,
    isFrozenCppReference: false,
    qualificationBadges: ['DSP_QUALIFIED', 'STABILITY_QUALIFIED', 'LISTENING_PENDING'],
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    dimension: 4,
    matrixFamily: 'hadamard',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    modulationMode: 'smoothRandom',
    interpolation: 'cubic',
    modLineMask: 12,
    qualifiedDecayRangeSec: [0.35, 8.0],
    defaultMusicalControls: {
      mix: 1.0,
      mixLaw: 'linear',
      decay: 2.8,
      size: 1.0,
      damping: 0.59,
      bassDecay: 1.05,
      diffusion: 0.85,
      modAmount: 1.0,
      modRate: 0.5,
      stereoWidth: 1.0,
      preDelay: 0,
      tone: 0,
      freeze: false,
    },
    exposedControls: ['mix', 'decay', 'damping', 'bassDecay', 'diffusion', 'modAmount', 'modRate', 'stereoWidth', 'size', 'freeze'],
    ...buildExactCompactSignatureGraph(
      {
        modulationEnabled: 1,
        modulationMode: 3, // smoothRandom
        modInterpolation: 2, // cubic
        modLineMask: 12, // 2 longest lines
        modDepthMs: 0.52,
        modRateHz: 0.5,
        modRateSpread: 0.3,
        modPhaseMode: 3,
        modSmoothCurve: 2, // cubicHermite
        modSeed: 3405,
        modulationSafetyPolicy: 1,
      },
      'Signature FDN-4 Selective Drift',
    ),
  },

  {
    id: 'sig-v1-eco',
    version: '1.0.0',
    name: 'Signature Eco (2-Line Linear)',
    family: 'signature',
    familyLabel: 'Signature',
    collection: 'signature_series_m3_5',
    musicalObjective:
      'Minimum modulation compute (20 FLOPs/smp) inside the exact Signature topology for ultra-low-CPU targets.',
    description:
      'Exact Signature topology using selective 2-longest-lines linear interpolation (0.38 ms @ 0.40 Hz) — 20 FLOPs/smp modulation cost.',
    scientificNote:
      'Accepts measurable HF interpolation damping on the 2 modulated lines in exchange for >4× lower modulation FLOPs than 4-line cubic.',
    intendedApplications: ['Multi-effect chains with tight CPU headroom', 'Warm/dark guitar ambience'],
    limitations: [
      'Linear fractional interpolation introduces additional HF damping above 6 kHz on the 2 modulated lines.',
      'Human listening qualification pending.',
    ],
    temporalSemantics: 'causal_topological_v1',
    memoryProfile: 'compact',
    delayBudgetTargetKiB: 24,
    systemClassExpected: 'LTV',
    isPrimaryFamilyReference: false,
    isFrozenCppReference: false,
    qualificationBadges: ['DSP_QUALIFIED', 'STABILITY_QUALIFIED', 'LISTENING_PENDING'],
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    dimension: 4,
    matrixFamily: 'hadamard',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    modulationMode: 'multiRateSine',
    interpolation: 'linear',
    modLineMask: 12,
    qualifiedDecayRangeSec: [0.35, 6.0],
    defaultMusicalControls: {
      mix: 1.0,
      mixLaw: 'linear',
      decay: 2.8,
      size: 1.0,
      damping: 0.59,
      bassDecay: 1.05,
      diffusion: 0.85,
      modAmount: 1.0,
      modRate: 0.4,
      stereoWidth: 1.0,
      preDelay: 0,
      tone: 0,
      freeze: false,
    },
    exposedControls: ['mix', 'decay', 'damping', 'bassDecay', 'diffusion', 'modAmount', 'modRate', 'stereoWidth', 'size', 'freeze'],
    ...buildExactCompactSignatureGraph(
      {
        modulationEnabled: 1,
        modulationMode: 2,
        modInterpolation: 1, // linear
        modLineMask: 12,
        modDepthMs: 0.38,
        modRateHz: 0.4,
        modRateSpread: 0.25,
        modPhaseMode: 1,
        modSeed: 3403,
        modulationSafetyPolicy: 1,
      },
      'Signature FDN-4 Eco Linear',
    ),
  },

  // =========================================================================
  // FAMILY 2 — SIGNATURE MICRO (<= 16 KiB primary & <= 8 KiB experimental)
  // =========================================================================
  {
    id: 'sig-micro-16k',
    version: '1.0.0',
    name: 'Signature Micro 16K',
    family: 'signature_micro',
    familyLabel: 'Signature Micro',
    collection: 'signature_series_m3_5',
    musicalObjective:
      'Ultra-compact <= 16 KiB delay RAM stereo room/chamber reverb targeting RP2350, ESP32-S3, and multi-FX chains.',
    description:
      '2-stage input diffuser + FDN-4 Hadamard (7.1–21.1 ms) + 3-band 1st-order shelf + selective 2-longest-lines cubic modulation, fitting under 16 KiB total delay RAM.',
    scientificNote:
      'Removes output diffuser and scales FDN mean free path cleanly to stay <= 16 KiB delay RAM while preserving 3-band absorption and cubic selective modulation.',
    intendedApplications: ['RP2350 / ESP32-S3 multi-effect chains', 'Tight studio rooms & chambers (0.4–2.5 s)'],
    limitations: [
      'Shorter delay lines yield lower modal density than full Signature above ~3.5 s decay.',
      'Not physically benchmarked on MCU silicon yet; human listening pending.',
    ],
    temporalSemantics: 'causal_topological_v1',
    memoryProfile: 'compact',
    delayBudgetTargetKiB: 16,
    systemClassExpected: 'LTV',
    isPrimaryFamilyReference: true,
    isFrozenCppReference: false,
    qualificationBadges: ['DSP_QUALIFIED', 'STABILITY_QUALIFIED', 'LISTENING_PENDING', 'CPP_PROTOTYPE_PENDING'],
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    dimension: 4,
    matrixFamily: 'hadamard',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    modulationMode: 'multiRateSine',
    interpolation: 'cubic',
    modLineMask: 12,
    qualifiedDecayRangeSec: [0.35, 4.0],
    defaultMusicalControls: {
      mix: 1.0,
      mixLaw: 'linear',
      decay: 1.8,
      size: 1.0,
      damping: 0.63,
      bassDecay: 1.0,
      diffusion: 0.8,
      modAmount: 1.0,
      modRate: 0.42,
      stereoWidth: 1.0,
      preDelay: 0,
      tone: 0,
      freeze: false,
    },
    exposedControls: ['mix', 'decay', 'damping', 'bassDecay', 'diffusion', 'modAmount', 'modRate', 'stereoWidth', 'freeze'],
    nodes: [
      pNode('in', 'audioIn', 40, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        260,
        180,
        {
          stages: 2,
          strategy: 2,
          minDelayMs: 1.7,
          maxDelayMs: 4.9,
          gain: 0.58,
          pattern: 2,
          seed: 3516,
          stereoSpread: 0.36,
        },
        'Micro 2-Stage Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        540,
        180,
        {
          dimension: 4,
          matrixFamily: 0, // hadamard
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 7.1,
          maxDelayMs: 21.1,
          sizeScale: 1.0,
          absorptionMode: 3, // THREE_BAND_RT60
          absorptionTopology: 0,
          rt60Sec: 1.8,
          lfDecayRatio: 1.0,
          hfDecayRatio: 0.45,
          lfCrossoverHz: 240,
          hfCrossoverHz: 3000,
          modulationEnabled: 1,
          modulationMode: 2, // multiRateSine
          modInterpolation: 2, // cubic
          modLineMask: 12, // 2 longest lines
          modDepthMs: 0.38,
          modRateHz: 0.42,
          modRateSpread: 0.25,
          modPhaseMode: 1,
          modSeed: 3516,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3516,
        },
        'Micro FDN-4 16K',
      ),
      pNode('out', 'audioOut', 840, 180, { masterGain: 0.9, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  {
    id: 'sig-micro-8k-exp',
    version: '1.0.0',
    name: 'Signature Micro 8K (Experimental)',
    family: 'signature_micro',
    familyLabel: 'Signature Micro',
    collection: 'signature_series_m3_5',
    musicalObjective:
      'Experimental <= 8 KiB delay RAM short room/ambience research network for severely SRAM-constrained MCUs.',
    description:
      '2-stage micro input diffuser + short FDN-4 Hadamard (3.7–10.7 ms) + dual-band shelf + 1-line cubic modulation fitting under 8 KiB total delay RAM.',
    scientificNote:
      'Research candidate scoped strictly to short room/plate-like ambience (0.35–1.5 s); NOT intended to substitute for large ambient halls.',
    intendedApplications: ['Short room / cabinet ambience (0.35–1.5 s)', 'Sub-8 KiB SRAM research'],
    limitations: [
      'Experimental: short delay lines exhibit higher modal density limits on long decays (> 1.8 s).',
      'Human listening qualification pending.',
    ],
    temporalSemantics: 'causal_topological_v1',
    memoryProfile: 'compact',
    delayBudgetTargetKiB: 8,
    systemClassExpected: 'LTV',
    isPrimaryFamilyReference: false,
    isFrozenCppReference: false,
    qualificationBadges: ['EXPERIMENTAL', 'DSP_QUALIFIED', 'STABILITY_QUALIFIED', 'LISTENING_PENDING'],
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    dimension: 4,
    matrixFamily: 'hadamard',
    absorptionMode: 'DUAL_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    modulationMode: 'multiRateSine',
    interpolation: 'cubic',
    modLineMask: 8, // single longest line
    qualifiedDecayRangeSec: [0.35, 2.0],
    defaultMusicalControls: {
      mix: 1.0,
      mixLaw: 'linear',
      decay: 1.1,
      size: 1.0,
      damping: 0.63,
      bassDecay: 1.0,
      diffusion: 0.76,
      modAmount: 1.0,
      modRate: 0.48,
      stereoWidth: 1.0,
      preDelay: 0,
      tone: 0,
      freeze: false,
    },
    exposedControls: ['mix', 'decay', 'damping', 'diffusion', 'modAmount', 'modRate', 'stereoWidth'],
    nodes: [
      pNode('in', 'audioIn', 40, 180, {}, 'Audio In'),
      pNode(
        'in_diff',
        'diffuserBank',
        260,
        180,
        {
          stages: 2,
          strategy: 2,
          minDelayMs: 1.1,
          maxDelayMs: 2.9,
          gain: 0.55,
          pattern: 2,
          seed: 3508,
          stereoSpread: 0.34,
        },
        'Micro 8K Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        540,
        180,
        {
          dimension: 4,
          matrixFamily: 0,
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 3.7,
          maxDelayMs: 10.7,
          sizeScale: 1.0,
          absorptionMode: 2, // DUAL_BAND_RT60
          absorptionTopology: 0,
          rt60Sec: 1.1,
          hfDecayRatio: 0.45,
          lfDecayRatio: 1.0,
          hfCrossoverHz: 2800,
          modulationEnabled: 1,
          modulationMode: 2,
          modInterpolation: 2,
          modLineMask: 8, // single longest line
          modDepthMs: 0.28,
          modRateHz: 0.48,
          modRateSpread: 0.2,
          modPhaseMode: 1,
          modSeed: 3508,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3508,
        },
        'Micro FDN-4 8K',
      ),
      pNode('out', 'audioOut', 840, 180, { masterGain: 0.9, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  // =========================================================================
  // FAMILY 3 — VELVET (High-Density Smooth Tail)
  // =========================================================================
  {
    id: 'velvet-v1-compact',
    version: '1.0.0',
    name: 'Velvet Compact (<= 32 KiB)',
    family: 'velvet',
    familyLabel: 'Velvet',
    collection: 'signature_series_m3_5',
    musicalObjective:
      'Rapid early echo densification and uniform silky tail within <= 32 KiB delay RAM (distinct from Signature, not a physical plate model).',
    description:
      '4-stage input + 3-stage output diffusion around a Householder FDN-4 with brighter 3-band absorption (RT60 = 2.0 s, HF = 0.62×) and subtle 2-line cubic modulation.',
    scientificNote:
      'Allocates higher diffusion share (~42% of delay RAM) plus Householder mixing to accelerate early echo density and reduce spectral peak persistence.',
    intendedApplications: ['Vocals', 'Snare & percussion', 'Piano & clean guitar', 'Keyboards'],
    limitations: [
      'Higher diffusion stage count increases early transient smoothing vs Signature.',
      'Not a physical steel-plate dispersion model; human listening pending.',
    ],
    temporalSemantics: 'causal_topological_v1',
    memoryProfile: 'compact',
    delayBudgetTargetKiB: 32,
    systemClassExpected: 'LTV',
    isPrimaryFamilyReference: false,
    isFrozenCppReference: false,
    qualificationBadges: ['DSP_QUALIFIED', 'STABILITY_QUALIFIED', 'LISTENING_PENDING'],
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    dimension: 4,
    matrixFamily: 'householder',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    modulationMode: 'multiRateSine',
    interpolation: 'cubic',
    modLineMask: 12,
    qualifiedDecayRangeSec: [0.5, 5.0],
    defaultMusicalControls: {
      mix: 1.0,
      mixLaw: 'linear',
      decay: 2.0,
      size: 1.0,
      damping: 0.38,
      bassDecay: 0.96,
      diffusion: 0.9,
      modAmount: 1.0,
      modRate: 0.36,
      stereoWidth: 1.0,
      preDelay: 0,
      tone: 0,
      freeze: false,
    },
    exposedControls: ['mix', 'decay', 'damping', 'bassDecay', 'diffusion', 'modAmount', 'modRate', 'stereoWidth', 'size', 'freeze'],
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
          maxDelayMs: 8.3,
          gain: 0.65,
          pattern: 2,
          seed: 3521,
          stereoSpread: 0.42,
        },
        'Velvet 4-Stage Input Diffuser',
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
          minDelayMs: 10.3,
          maxDelayMs: 29.3,
          sizeScale: 1.0,
          absorptionMode: 3, // THREE_BAND_RT60
          absorptionTopology: 0,
          rt60Sec: 2.0,
          lfDecayRatio: 0.96,
          hfDecayRatio: 0.62,
          lfCrossoverHz: 220,
          hfCrossoverHz: 3600,
          modulationEnabled: 1,
          modulationMode: 2,
          modInterpolation: 2,
          modLineMask: 12,
          modDepthMs: 0.34,
          modRateHz: 0.36,
          modRateSpread: 0.25,
          modPhaseMode: 1,
          modSeed: 3521,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3521,
        },
        'Velvet Compact FDN-4',
      ),
      pNode(
        'out_diff',
        'diffuserBank',
        780,
        180,
        {
          stages: 3,
          strategy: 2,
          minDelayMs: 1.5,
          maxDelayMs: 6.1,
          gain: 0.59,
          pattern: 2,
          seed: 3531,
          stereoSpread: 0.44,
        },
        'Velvet 3-Stage Output Diffuser',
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

  {
    id: 'velvet-v1-standard',
    version: '1.0.0',
    name: 'Velvet Standard (FDN-8 <= 64 KiB)',
    family: 'velvet',
    familyLabel: 'Velvet',
    collection: 'signature_series_m3_5',
    musicalObjective:
      'Flagship high-density Velvet architecture combining FDN-8 Hadamard modal density with 4-in / 2-out diffusion under 64 KiB delay RAM.',
    description:
      '4-stage input diffuser + FDN-8 Hadamard (10.9–37.9 ms) + 3-band shelf (RT60 = 2.0 s, HF = 0.65×) + selective 4-longest-lines cubic modulation + 2-stage output diffuser.',
    scientificNote:
      'Doubles modal density over FDN-4 while using selective 4-of-8 cubic modulation to keep modulation compute modest (~92 FLOPs/smp).',
    intendedApplications: ['Lead vocals', 'Acoustic piano & strings', 'Percussion & drums', 'Studio mixing'],
    limitations: [
      'Uses ~46 KiB delay RAM (Standard <= 64 KiB profile rather than Compact <= 32 KiB).',
      'Human listening qualification pending.',
    ],
    temporalSemantics: 'causal_topological_v1',
    memoryProfile: 'compact',
    delayBudgetTargetKiB: 64,
    systemClassExpected: 'LTV',
    isPrimaryFamilyReference: true,
    isFrozenCppReference: false,
    qualificationBadges: ['DSP_QUALIFIED', 'STABILITY_QUALIFIED', 'LISTENING_PENDING'],
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    dimension: 8,
    matrixFamily: 'hadamard',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    modulationMode: 'multiRateSine',
    interpolation: 'cubic',
    modLineMask: 240, // 0b11110000 -> 4 longest lines
    qualifiedDecayRangeSec: [0.5, 6.0],
    defaultMusicalControls: {
      mix: 1.0,
      mixLaw: 'linear',
      decay: 2.0,
      size: 1.0,
      damping: 0.34,
      bassDecay: 0.98,
      diffusion: 0.9,
      modAmount: 1.0,
      modRate: 0.38,
      stereoWidth: 1.0,
      preDelay: 0,
      tone: 0,
      freeze: false,
    },
    exposedControls: ['mix', 'decay', 'damping', 'bassDecay', 'diffusion', 'modAmount', 'modRate', 'stereoWidth', 'size', 'freeze'],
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
          minDelayMs: 2.1,
          maxDelayMs: 9.7,
          gain: 0.65,
          pattern: 2,
          seed: 3528,
          stereoSpread: 0.42,
        },
        'Velvet FDN-8 Input Diffuser',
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
          minDelayMs: 10.9,
          maxDelayMs: 37.9,
          sizeScale: 1.0,
          absorptionMode: 3, // THREE_BAND_RT60
          absorptionTopology: 0,
          rt60Sec: 2.0,
          lfDecayRatio: 0.98,
          hfDecayRatio: 0.65,
          lfCrossoverHz: 220,
          hfCrossoverHz: 3800,
          modulationEnabled: 1,
          modulationMode: 2,
          modInterpolation: 2,
          modLineMask: 240, // 4 longest lines
          modDepthMs: 0.36,
          modRateHz: 0.38,
          modRateSpread: 0.28,
          modPhaseMode: 1,
          modSeed: 3528,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3528,
        },
        'Velvet Standard FDN-8',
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
          seed: 3538,
          stereoSpread: 0.45,
        },
        'Velvet Output Diffuser',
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

  // =========================================================================
  // FAMILY 4 — HORIZON (Atmospheric Long Tails 2–12 s + Safe Freeze)
  // =========================================================================
  {
    id: 'horizon-v1-balanced',
    version: '1.0.0',
    name: 'Horizon Balanced (6s Atmospheric)',
    family: 'horizon',
    familyLabel: 'Horizon',
    collection: 'signature_series_m3_5',
    musicalObjective:
      'Expansive atmospheric reverb (2–12 s) with controlled low-end accumulation, slow aperiodic drift, and certified STATIC_SAFE_FREEZE.',
    description:
      '4-stage input diffuser + FDN-8 Hadamard (13.7–46.3 ms) + 3-band shelf (RT60 = 6.0 s, LF = 0.92×, HF = 0.56×) + slow SmoothRandom cubic modulation on 4 longest lines.',
    scientificNote:
      'No shimmer or pitch-shifting; atmospheric identity emerges purely from FDN-8 Hadamard density, slow aperiodic SmoothRandom motion, and controlled 3-band spectral evolution.',
    intendedApplications: ['Ambient pads & soundscapes', 'Sustained guitar & swells', 'Cinematic synth textures'],
    limitations: [
      'Uses ~55 KiB delay RAM (Standard <= 64 KiB profile); freeze smoothly ramps modulation to 0 before holding static sustain.',
      'Human listening qualification pending.',
    ],
    temporalSemantics: 'causal_topological_v1',
    memoryProfile: 'compact',
    delayBudgetTargetKiB: 64,
    systemClassExpected: 'LTV',
    isPrimaryFamilyReference: true,
    isFrozenCppReference: false,
    qualificationBadges: ['DSP_QUALIFIED', 'STABILITY_QUALIFIED', 'LISTENING_PENDING'],
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    dimension: 8,
    matrixFamily: 'hadamard',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    modulationMode: 'smoothRandom',
    interpolation: 'cubic',
    modLineMask: 240, // 4 longest lines
    qualifiedDecayRangeSec: [2.0, 12.0],
    defaultMusicalControls: {
      mix: 1.0,
      mixLaw: 'linear',
      decay: 6.0,
      size: 1.0,
      damping: 0.47,
      bassDecay: 0.92,
      diffusion: 0.9,
      modAmount: 1.0,
      modRate: 0.28,
      stereoWidth: 1.0,
      preDelay: 0,
      tone: 0,
      freeze: false,
    },
    exposedControls: ['mix', 'decay', 'damping', 'bassDecay', 'diffusion', 'modAmount', 'modRate', 'stereoWidth', 'size', 'freeze'],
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
          maxDelayMs: 13.7,
          gain: 0.66,
          pattern: 2,
          seed: 3541,
          stereoSpread: 0.45,
        },
        'Horizon Input Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        540,
        180,
        {
          dimension: 8,
          matrixFamily: 0, // hadamard (certified unitary for STATIC_SAFE_FREEZE)
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 13.7,
          maxDelayMs: 46.3,
          sizeScale: 1.0,
          absorptionMode: 3, // THREE_BAND_RT60
          absorptionTopology: 0,
          rt60Sec: 6.0,
          lfDecayRatio: 0.92,
          hfDecayRatio: 0.56,
          lfCrossoverHz: 220,
          hfCrossoverHz: 3200,
          modulationEnabled: 1,
          modulationMode: 3, // smoothRandom
          modInterpolation: 2, // cubic
          modLineMask: 240, // 4 longest lines
          modDepthMs: 0.65,
          modRateHz: 0.28,
          modRateSpread: 0.35,
          modPhaseMode: 3,
          modSmoothCurve: 2, // cubicHermite
          modSeed: 3541,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3541,
        },
        'Horizon FDN-8 Balanced',
      ),
      pNode('out', 'audioOut', 840, 180, { masterGain: 0.85, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },

  {
    id: 'horizon-v1-dark',
    version: '1.0.0',
    name: 'Horizon Dark (8s Spectral Drift)',
    family: 'horizon',
    familyLabel: 'Horizon',
    collection: 'signature_series_m3_5',
    musicalObjective:
      'Long dark atmospheric tail (8.0 s) where high frequencies melt away while warm lows/mids bloom slowly.',
    description:
      'FDN-8 Hadamard + 4-stage input diffuser with dark 3-band spectral evolution (RT60 = 8.0 s, LF = 1.06×, HF = 0.32× @ 2.4 kHz) and slow SmoothRandom drift.',
    scientificNote:
      'Musical dark spectral profile implemented strictly inside the FDN loop via 1st-order shelving absorption (not post-EQ).',
    intendedApplications: ['Dark ambient drones', 'Driven guitars & fuzzy leads', 'Slow cello/synth swells'],
    limitations: [
      'Deep HF absorption reduces upper-octave tail air; verify low-end headroom on bass-heavy inputs.',
      'Human listening qualification pending.',
    ],
    temporalSemantics: 'causal_topological_v1',
    memoryProfile: 'compact',
    delayBudgetTargetKiB: 64,
    systemClassExpected: 'LTV',
    isPrimaryFamilyReference: false,
    isFrozenCppReference: false,
    qualificationBadges: ['DSP_QUALIFIED', 'STABILITY_QUALIFIED', 'LISTENING_PENDING'],
    listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
    dimension: 8,
    matrixFamily: 'hadamard',
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    modulationMode: 'smoothRandom',
    interpolation: 'cubic',
    modLineMask: 240,
    qualifiedDecayRangeSec: [2.0, 12.0],
    defaultMusicalControls: {
      mix: 1.0,
      mixLaw: 'linear',
      decay: 8.0,
      size: 1.0,
      damping: 0.82,
      bassDecay: 1.06,
      diffusion: 0.9,
      modAmount: 1.0,
      modRate: 0.22,
      stereoWidth: 1.0,
      preDelay: 0,
      tone: 0,
      freeze: false,
    },
    exposedControls: ['mix', 'decay', 'damping', 'bassDecay', 'diffusion', 'modAmount', 'modRate', 'stereoWidth', 'size', 'freeze'],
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
          maxDelayMs: 13.7,
          gain: 0.66,
          pattern: 2,
          seed: 3542,
          stereoSpread: 0.45,
        },
        'Horizon Dark Diffuser',
      ),
      pNode(
        'fdn',
        'stereoFdn',
        540,
        180,
        {
          dimension: 8,
          matrixFamily: 0,
          injectionFamily: 0,
          extractionFamily: 0,
          coupling: 0,
          delayStrategy: 2,
          minDelayMs: 13.7,
          maxDelayMs: 46.3,
          sizeScale: 1.0,
          absorptionMode: 3,
          absorptionTopology: 0,
          rt60Sec: 8.0,
          lfDecayRatio: 1.06,
          hfDecayRatio: 0.32,
          lfCrossoverHz: 220,
          hfCrossoverHz: 2400,
          modulationEnabled: 1,
          modulationMode: 3,
          modInterpolation: 2,
          modLineMask: 240,
          modDepthMs: 0.72,
          modRateHz: 0.22,
          modRateSpread: 0.35,
          modPhaseMode: 3,
          modSmoothCurve: 2,
          modSeed: 3542,
          dryMix: 0.0,
          wetMix: 1.0,
          seed: 3542,
        },
        'Horizon FDN-8 Dark',
      ),
      pNode('out', 'audioOut', 840, 180, { masterGain: 0.85, limiter: 0 }, 'Audio Out'),
    ],
    edges: [
      pEdge('e1', 'in', 'in_diff'),
      pEdge('e2', 'in_diff', 'fdn'),
      pEdge('e3', 'fdn', 'out'),
    ],
  },
];

export function getSignatureSeriesCandidateById(id: string): SignatureSeriesCandidate | undefined {
  return SIGNATURE_SERIES_PRESETS.find((p) => p.id === id);
}

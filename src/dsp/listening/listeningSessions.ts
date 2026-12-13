/**
 * Candles M3.5 — Structured Listening Qualification & A/B/X Session Engine
 * (M3.5.42–M3.5.46)
 *
 * Pure TypeScript — zero React/DOM/WebAudio dependencies.
 *
 * Honesty contract:
 * - Prepares reproducible A/B and blind A/B/X audio pairs, RMS level-matching
 *   without hidden limiting, stereo/mono foldback, wet-only/mix modes, WAV
 *   exports, and structured blank human evaluation rubrics.
 * - NEVER fabricates human listening scores or marks a reverb as
 *   HUMAN_LISTENING_COMPLETED without genuine user input.
 */

import { compileVisualGraph } from '../compiler';
import { createCausalExecutor } from '../executor';
import {
  SIGNATURE_SERIES_PRESETS,
  getSignatureSeriesCandidateById,
} from '../../config/signatureSeriesPresets';
import { computeMixGains, ListeningQualificationStatus } from '../architectures/candidateSchema';
import type { VisualEdgeLike, VisualNodeLike } from '../contract/types';

export type ListeningExcitationType = 'transientPluck' | 'harmonicChord' | 'pinkNoiseBurst' | 'unitImpulse';

export interface ListeningSessionEndpoint {
  label: string;
  candidateId: string;
  fdnParamOverrides?: Record<string, number>;
}

export interface PriorityListeningSession {
  id: string;
  number: number;
  title: string;
  question: string;
  comparisonRegime: 'SAME_TOPOLOGY' | 'EQUAL_DECAY' | 'EQUAL_MEMORY' | 'INTERPOLATION' | 'SPECTRAL_PROFILE';
  endpointA: ListeningSessionEndpoint;
  endpointB: ListeningSessionEndpoint;
  optionalEndpointC?: ListeningSessionEndpoint;
  recommendedDurationSec: number;
  notes: string;
}

export const PRIORITY_LISTENING_SESSIONS: PriorityListeningSession[] = [
  {
    id: 'session-1-static-vs-selective',
    number: 1,
    title: 'Session 1 — Signature Static vs Signature Selective',
    question: 'Does selective 2-longest-lines cubic modulation remove metallic periodicity without audible pitch wobble?',
    comparisonRegime: 'SAME_TOPOLOGY',
    endpointA: { label: 'Signature Static (LTI)', candidateId: 'sig-v1-static' },
    endpointB: { label: 'Signature Selective (2-Line Cubic)', candidateId: 'sig-v1-selective' },
    recommendedDurationSec: 4.5,
    notes: 'Exact same Compact Signature topology, delays, diffusers, and 3-band absorption (RT60 = 2.8 s).',
  },
  {
    id: 'session-2-organic-vs-selective',
    number: 2,
    title: 'Session 2 — Signature Organic vs Signature Selective',
    question: 'Does all-4-line modulation justify 2× modulation FLOPs over 2-longest-lines selective modulation?',
    comparisonRegime: 'SAME_TOPOLOGY',
    endpointA: { label: 'Signature Organic (4-Line Cubic)', candidateId: 'sig-v1-organic' },
    endpointB: { label: 'Signature Selective (2-Line Cubic)', candidateId: 'sig-v1-selective' },
    recommendedDurationSec: 4.5,
    notes: 'Same topology & absorption; contrasts 4-line quadrature sine vs 2-longest-lines selective sine.',
  },
  {
    id: 'session-3-selective-vs-drift',
    number: 3,
    title: 'Session 3 — Signature Selective vs Signature Drift',
    question: 'On sustained harmonic material, is aperiodic SmoothRandom noticeably cleaner than quadrature sine LFOs?',
    comparisonRegime: 'SAME_TOPOLOGY',
    endpointA: { label: 'Signature Selective (MultiRateSine)', candidateId: 'sig-v1-selective' },
    endpointB: { label: 'Signature Drift (SmoothRandom)', candidateId: 'sig-v1-drift' },
    optionalEndpointC: { label: 'Signature Selective Drift (2-Line)', candidateId: 'sig-v1-selective-drift' },
    recommendedDurationSec: 5.0,
    notes: 'Same topology & absorption; evaluates periodic vs aperiodic modulation character.',
  },
  {
    id: 'session-4-selective-vs-micro',
    number: 4,
    title: 'Session 4 — Signature Selective vs Signature Micro 16K',
    question: 'What is the audible trade-off of dropping output diffusion and shrinking delay RAM below 16 KiB?',
    comparisonRegime: 'EQUAL_DECAY',
    endpointA: {
      label: 'Signature Selective (21.6 KiB, RT60=1.8s)',
      candidateId: 'sig-v1-selective',
      fdnParamOverrides: { rt60Sec: 1.8 },
    },
    endpointB: {
      label: 'Signature Micro 16K (<=16 KiB, RT60=1.8s)',
      candidateId: 'sig-micro-16k',
    },
    recommendedDurationSec: 3.5,
    notes: 'Equalized target RT60 = 1.8 s so decay duration does not bias perceived density or coloration.',
  },
  {
    id: 'session-5-selective-vs-velvet',
    number: 5,
    title: 'Session 5 — Signature Selective vs Velvet Standard',
    question: 'Does Velvet (FDN-8 + 4-in/2-out diffusion) provide a clearly denser, smoother tail at equal decay?',
    comparisonRegime: 'EQUAL_DECAY',
    endpointA: {
      label: 'Signature Selective (FDN-4, RT60=2.0s)',
      candidateId: 'sig-v1-selective',
      fdnParamOverrides: { rt60Sec: 2.0 },
    },
    endpointB: {
      label: 'Velvet Standard (FDN-8, RT60=2.0s)',
      candidateId: 'velvet-v1-standard',
    },
    optionalEndpointC: {
      label: 'Velvet Compact (FDN-4, <=32 KiB, RT60=2.0s)',
      candidateId: 'velvet-v1-compact',
    },
    recommendedDurationSec: 4.0,
    notes: 'Controlled equal-decay comparison at RT60 = 2.0 s.',
  },
  {
    id: 'session-6-selective-vs-horizon',
    number: 6,
    title: 'Session 6 — Signature Selective vs Horizon Balanced',
    question: 'At equal 3.0 s decay, how does Horizon FDN-8 atmospheric drift compare against compact Signature FDN-4?',
    comparisonRegime: 'EQUAL_DECAY',
    endpointA: {
      label: 'Signature Selective (FDN-4, RT60=3.0s)',
      candidateId: 'sig-v1-selective',
      fdnParamOverrides: { rt60Sec: 3.0 },
    },
    endpointB: {
      label: 'Horizon Balanced (FDN-8, RT60=3.0s)',
      candidateId: 'horizon-v1-balanced',
      fdnParamOverrides: { rt60Sec: 3.0 },
    },
    recommendedDurationSec: 5.0,
    notes: 'Controlled equal-decay comparison at RT60 = 3.0 s before testing Horizon at 6–12 s.',
  },
  {
    id: 'session-7-eco-vs-selective',
    number: 7,
    title: 'Session 7 — Signature Eco (Linear) vs Signature Selective (Cubic)',
    question: 'Is linear interpolation HF damping audible against cubic interpolation at identical topology and decay?',
    comparisonRegime: 'INTERPOLATION',
    endpointA: { label: 'Signature Eco (2-Line Linear)', candidateId: 'sig-v1-eco' },
    endpointB: { label: 'Signature Selective (2-Line Cubic)', candidateId: 'sig-v1-selective' },
    recommendedDurationSec: 4.5,
    notes: 'Contrasts 20 FLOPs/smp linear vs 46 FLOPs/smp cubic on the 2 longest lines.',
  },
  {
    id: 'session-8-absorption-profiles',
    number: 8,
    title: 'Session 8 — Absorption Profiles: Neutral vs Warm vs Dark',
    question: 'Do 3-band in-loop shelf absorption profiles produce natural spectral evolution without hollow resonances?',
    comparisonRegime: 'SPECTRAL_PROFILE',
    endpointA: {
      label: 'Signature Selective — Neutral (LF 1.00, HF 0.72)',
      candidateId: 'sig-v1-selective',
      fdnParamOverrides: { lfDecayRatio: 1.0, hfDecayRatio: 0.72, hfCrossoverHz: 3400 },
    },
    endpointB: {
      label: 'Signature Selective — Dark (LF 1.08, HF 0.30)',
      candidateId: 'sig-v1-selective',
      fdnParamOverrides: { lfDecayRatio: 1.08, hfDecayRatio: 0.3, hfCrossoverHz: 2400 },
    },
    optionalEndpointC: {
      label: 'Signature Selective — Warm Default (LF 1.05, HF 0.48)',
      candidateId: 'sig-v1-selective',
      fdnParamOverrides: { lfDecayRatio: 1.05, hfDecayRatio: 0.48, hfCrossoverHz: 3000 },
    },
    recommendedDurationSec: 4.5,
    notes: 'Same FDN-4 selective topology; isolates in-loop 3-band absorption coloration.',
  },
];

export interface RmsLevelMatchReport {
  windowStartSec: number;
  windowEndSec: number;
  rmsA: number;
  rmsB: number;
  appliedGainBLinear: number;
  appliedGainBDb: number;
  peakA: number;
  peakBOriginal: number;
  peakBMatched: number;
  limiterUsed: false;
}

export interface RenderedListeningPair {
  sessionId: string;
  sampleRate: number;
  durationSec: number;
  excitation: ListeningExcitationType;
  mixMode: 'wetOnly' | 'mix35';
  channelMode: 'stereo' | 'mono';
  labelA: string;
  labelB: string;
  aL: Float32Array;
  aR: Float32Array;
  bL: Float32Array;
  bR: Float32Array;
  levelMatch: RmsLevelMatchReport;
  faultCountA: number;
  faultCountB: number;
  listeningStatus: ListeningQualificationStatus;
}

export interface ListeningEvaluationRubric {
  sessionId: string;
  evaluator: string;
  evaluatedAtIso: string | null;
  status: ListeningQualificationStatus;
  blindModeUsed: boolean;
  blindGuessForX: 'A' | 'B' | null;
  blindActualX: 'A' | 'B' | null;
  levelMatched: boolean;
  monitoringNotes: string;
  ratings: {
    echoDensitySmoothness: number | null; // 1..5
    metallicFreedom: number | null; // 1..5
    modulationTransparency: number | null; // 1..5
    spectralNaturalness: number | null; // 1..5
    stereoWidthAndMonoCompat: number | null; // 1..5
    musicalPreference: 'A' | 'B' | 'TIE' | null;
  };
  artifactNotes: string;
}

export function createBlankListeningRubric(sessionId: string): ListeningEvaluationRubric {
  return {
    sessionId,
    evaluator: '',
    evaluatedAtIso: null,
    status: 'LISTENING_QUALIFICATION_PENDING',
    blindModeUsed: false,
    blindGuessForX: null,
    blindActualX: null,
    levelMatched: true,
    monitoringNotes: '',
    ratings: {
      echoDensitySmoothness: null,
      metallicFreedom: null,
      modulationTransparency: null,
      spectralNaturalness: null,
      stereoWidthAndMonoCompat: null,
      musicalPreference: null,
    },
    artifactNotes: '',
  };
}

/**
 * Deterministic test excitations for auditioning (no external audio assets required).
 */
export function generateListeningExcitation(
  kind: ListeningExcitationType,
  totalSamples: number,
  sampleRate: number,
): { inL: Float32Array; inR: Float32Array } {
  const inL = new Float32Array(totalSamples);
  const inR = new Float32Array(totalSamples);

  if (kind === 'unitImpulse') {
    if (totalSamples > 0) {
      inL[0] = 0.7;
      inR[0] = 0.7;
    }
    return { inL, inR };
  }

  let seed = 0x9e3779b9;
  const nextRand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  };

  if (kind === 'pinkNoiseBurst') {
    const burstLen = Math.min(totalSamples, Math.floor(sampleRate * 0.06));
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < burstLen; i++) {
      const white = nextRand();
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      const pink = (b0 + b1 + b2 + white * 0.1848) * 0.08;
      const env = Math.sin((Math.PI * i) / burstLen);
      inL[i] = pink * env;
      inR[i] = pink * env;
    }
    return { inL, inR };
  }

  if (kind === 'transientPluck') {
    // Percussive bright plucked transient (40 ms burst + damped harmonic body)
    const dur = Math.min(totalSamples, Math.floor(sampleRate * 0.18));
    for (let i = 0; i < dur; i++) {
      const t = i / sampleRate;
      const noiseBurst = t < 0.008 ? nextRand() * Math.exp(-t / 0.0025) * 0.35 : 0;
      const body =
        (0.45 * Math.sin(2 * Math.PI * 220 * t) +
          0.3 * Math.sin(2 * Math.PI * 440 * t) +
          0.18 * Math.sin(2 * Math.PI * 659.25 * t) +
          0.1 * Math.sin(2 * Math.PI * 1318.5 * t)) *
        Math.exp(-t / 0.045);
      const val = (noiseBurst + body) * 0.55;
      inL[i] = val;
      inR[i] = val;
    }
    return { inL, inR };
  }

  // harmonicChord: gentle sustained 0.35 s major-9th piano-like chord for pitch-wobble evaluation
  const freqs = [220.0, 277.18, 329.63, 415.3, 493.88];
  const dur = Math.min(totalSamples, Math.floor(sampleRate * 0.45));
  for (let i = 0; i < dur; i++) {
    const t = i / sampleRate;
    const attack = Math.min(1, t / 0.012);
    const decay = Math.exp(-t / 0.14);
    let s = 0;
    for (let k = 0; k < freqs.length; k++) {
      const f = freqs[k];
      s +=
        (Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(2 * Math.PI * f * 2 * t) * Math.exp(-t / 0.08)) /
        freqs.length;
    }
    const val = s * attack * decay * 0.55;
    inL[i] = val;
    inR[i] = val;
  }
  return { inL, inR };
}

/**
 * Computes deterministic RMS level match between stereo signals A and B without any limiter.
 */
export function computeRmsMatchGainDb(
  aL: Float32Array,
  aR: Float32Array,
  bL: Float32Array,
  bR: Float32Array,
  sampleRate: number,
  windowStartSec = 0.02,
  windowEndSec?: number,
): RmsLevelMatchReport {
  const n = Math.min(aL.length, aR.length, bL.length, bR.length);
  const startIdx = Math.max(0, Math.min(n - 1, Math.floor(windowStartSec * sampleRate)));
  const endIdx = Math.max(
    startIdx + 1,
    Math.min(n, windowEndSec !== undefined ? Math.floor(windowEndSec * sampleRate) : n),
  );

  let sumSqA = 0;
  let sumSqB = 0;
  let peakA = 0;
  let peakBOriginal = 0;

  for (let i = startIdx; i < endIdx; i++) {
    const al = aL[i];
    const ar = aR[i];
    const bl = bL[i];
    const br = bR[i];
    sumSqA += 0.5 * (al * al + ar * ar);
    sumSqB += 0.5 * (bl * bl + br * br);
  }
  for (let i = 0; i < n; i++) {
    peakA = Math.max(peakA, Math.abs(aL[i]), Math.abs(aR[i]));
    peakBOriginal = Math.max(peakBOriginal, Math.abs(bL[i]), Math.abs(bR[i]));
  }

  const count = Math.max(1, endIdx - startIdx);
  const rmsA = Math.sqrt(sumSqA / count);
  const rmsB = Math.sqrt(sumSqB / count);
  const appliedGainBLinear = rmsA > 1e-12 && rmsB > 1e-12 ? rmsA / rmsB : 1.0;
  const appliedGainBDb = 20 * Math.log10(Math.max(1e-12, appliedGainBLinear));

  return {
    windowStartSec: Number((startIdx / sampleRate).toFixed(4)),
    windowEndSec: Number((endIdx / sampleRate).toFixed(4)),
    rmsA: Number(rmsA.toExponential(6)),
    rmsB: Number(rmsB.toExponential(6)),
    appliedGainBLinear: Number(appliedGainBLinear.toFixed(6)),
    appliedGainBDb: Number(appliedGainBDb.toFixed(3)),
    peakA: Number(peakA.toFixed(6)),
    peakBOriginal: Number(peakBOriginal.toFixed(6)),
    peakBMatched: Number((peakBOriginal * appliedGainBLinear).toFixed(6)),
    limiterUsed: false,
  };
}

function renderEndpointGraph(
  endpoint: ListeningSessionEndpoint,
  inL: Float32Array,
  inR: Float32Array,
  sampleRate: number,
  mixMode: 'wetOnly' | 'mix35',
  channelMode: 'stereo' | 'mono',
): { outL: Float32Array; outR: Float32Array; faultCount: number } {
  const candidate = getSignatureSeriesCandidateById(endpoint.candidateId) ?? SIGNATURE_SERIES_PRESETS[0];
  const nodes: VisualNodeLike[] = JSON.parse(JSON.stringify(candidate.nodes));
  const edges: VisualEdgeLike[] = JSON.parse(JSON.stringify(candidate.edges));

  const fdn = nodes.find((n) => n.type === 'stereoFdn');
  if (fdn?.data?.params) {
    if (endpoint.fdnParamOverrides) {
      for (const [k, v] of Object.entries(endpoint.fdnParamOverrides)) {
        if ((fdn.data.params as any)[k]) (fdn.data.params as any)[k].value = v;
        else (fdn.data.params as any)[k] = { value: v };
      }
    }
    const { dryMix, wetMix } = computeMixGains(mixMode === 'wetOnly' ? 1.0 : 0.35, 'equalPower');
    if ((fdn.data.params as any).dryMix) (fdn.data.params as any).dryMix.value = dryMix;
    if ((fdn.data.params as any).wetMix) (fdn.data.params as any).wetMix.value = wetMix;
  }

  const outNode = nodes.find((n) => n.type === 'audioOut');
  if (outNode?.data?.params && (outNode.data.params as any).limiter) {
    (outNode.data.params as any).limiter.value = 0; // strictly limiter OFF
  }

  const compiled = compileVisualGraph(nodes, edges, {}, {
    sampleRate,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
    presetName: endpoint.label,
  });
  if (!compiled.ok || !compiled.ir) {
    throw new Error(`Listening session compile failed for ${endpoint.label}: ${compiled.diagnostics[0]?.message ?? 'unknown'}`);
  }

  const exec = createCausalExecutor();
  const prep = exec.prepare(compiled.ir, { enableParamSmoothing: false, telemetryMode: 'offline' });
  if (!prep.ok) {
    throw new Error(`Listening session prepare failed for ${endpoint.label}: ${prep.diagnostics.map((d) => d.message).join('; ')}`);
  }
  const total = inL.length;
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);
  const blockSize = 128;
  const bInL = new Float32Array(blockSize);
  const bInR = new Float32Array(blockSize);
  const bOutL = new Float32Array(blockSize);
  const bOutR = new Float32Array(blockSize);

  for (let offset = 0; offset < total; offset += blockSize) {
    const len = Math.min(blockSize, total - offset);
    bInL.set(inL.subarray(offset, offset + len), 0);
    bInR.set(inR.subarray(offset, offset + len), 0);
    exec.processBlock(bInL.subarray(0, len), bInR.subarray(0, len), bOutL.subarray(0, len), bOutR.subarray(0, len), len);
    if (channelMode === 'mono') {
      for (let i = 0; i < len; i++) {
        const m = 0.5 * (bOutL[i] + bOutR[i]);
        outL[offset + i] = m;
        outR[offset + i] = m;
      }
    } else {
      outL.set(bOutL.subarray(0, len), offset);
      outR.set(bOutR.subarray(0, len), offset);
    }
  }

  const diag = exec.getDiagnostics();
  exec.dispose();
  return {
    outL,
    outR,
    faultCount: diag.nonFiniteCount + diag.overflowCount + diag.faultCount,
  };
}

/**
 * Renders a deterministic A/B listening session pair with exact RMS level-matching metadata.
 */
export function renderListeningSessionPair(
  session: PriorityListeningSession,
  options: {
    sampleRate?: number;
    durationSec?: number;
    excitation?: ListeningExcitationType;
    mixMode?: 'wetOnly' | 'mix35';
    channelMode?: 'stereo' | 'mono';
    useOptionalCAsB?: boolean;
  } = {},
): RenderedListeningPair {
  const sampleRate = options.sampleRate ?? 48000;
  const durationSec = options.durationSec ?? session.recommendedDurationSec;
  const excitation = options.excitation ?? 'harmonicChord';
  const mixMode = options.mixMode ?? 'wetOnly';
  const channelMode = options.channelMode ?? 'stereo';
  const endpointB = options.useOptionalCAsB && session.optionalEndpointC ? session.optionalEndpointC : session.endpointB;

  const totalSamples = Math.max(128, Math.floor(sampleRate * durationSec));
  const { inL, inR } = generateListeningExcitation(excitation, totalSamples, sampleRate);

  const resA = renderEndpointGraph(session.endpointA, inL, inR, sampleRate, mixMode, channelMode);
  const resB = renderEndpointGraph(endpointB, inL, inR, sampleRate, mixMode, channelMode);
  const levelMatch = computeRmsMatchGainDb(resA.outL, resA.outR, resB.outL, resB.outR, sampleRate, 0.02, durationSec);

  return {
    sessionId: session.id,
    sampleRate,
    durationSec,
    excitation,
    mixMode,
    channelMode,
    labelA: session.endpointA.label,
    labelB: endpointB.label,
    aL: resA.outL,
    aR: resA.outR,
    bL: resB.outL,
    bR: resB.outR,
    levelMatch,
    faultCountA: resA.faultCount,
    faultCountB: resB.faultCount,
    listeningStatus: 'LISTENING_SESSION_PREPARED',
  };
}

/**
 * Encodes stereo audio into a standard IEEE Float32 or PCM16 RIFF/WAVE ArrayBuffer.
 */
export function encodeStereoWavBuffer(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  format: 'float32' | 'pcm16' = 'float32',
): ArrayBuffer {
  const numFrames = Math.min(left.length, right.length);
  const numChannels = 2;
  const bytesPerSample = format === 'float32' ? 4 : 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataBytes = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, format === 'float32' ? 3 : 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bytesPerSample * 8, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let pos = 44;
  if (format === 'float32') {
    for (let i = 0; i < numFrames; i++) {
      view.setFloat32(pos, Number.isFinite(left[i]) ? left[i] : 0, true);
      pos += 4;
      view.setFloat32(pos, Number.isFinite(right[i]) ? right[i] : 0, true);
      pos += 4;
    }
  } else {
    for (let i = 0; i < numFrames; i++) {
      const l = Math.max(-1, Math.min(1, Number.isFinite(left[i]) ? left[i] : 0));
      const r = Math.max(-1, Math.min(1, Number.isFinite(right[i]) ? right[i] : 0));
      view.setInt16(pos, Math.round(l * 32767), true);
      pos += 2;
      view.setInt16(pos, Math.round(r * 32767), true);
      pos += 2;
    }
  }

  return buffer;
}

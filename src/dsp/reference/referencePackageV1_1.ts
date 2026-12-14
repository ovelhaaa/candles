/**
 * Reference DSP Package v1.1 Builder — Candles M3.5.2
 *
 * Evolves the Signature Selective reference bundle cleanly into `reference/signature/v1.1/`
 * WITHOUT breaking `reference/signature/v1/` compatibility:
 *  - Distinguishes `algorithmVersion: "1.0.0"` from `packageFormatVersion: "1.1.0"`.
 *  - Exports ALL 14 fixtures (F01..F14) as integral IEEE-754 Float32 LE planar binary PCM
 *    (`in.f32le.bin` + `out.f32le.bin`) with full SHA-256 hashes (explicitly separated from
 *    the legacy sparse digest).
 *  - Records explicit deterministic Event Timelines (requested vs applied sample, block-boundary
 *    semantics, expected vs actual status, rejection reason, smoothing policy).
 *  - Captures REAL `CausalExecutor` Reference Trace snapshots (BEFORE and AFTER states across
 *    `in_diff`, `stereoFdn`, modulation, DF2T shelves, `out_diff`) on F04, F10, F11, F12, F13.
 *  - Emits `precision-contract.json`, `fixture-index.json`, `qualification/stability-evidence.json`,
 *    and a complete per-file SHA-256 integrity manifest covering EVERY JSON, PCM, and trace file.
 */

import { SignatureSeriesCandidate } from '../architectures/candidateSchema';
import {
  compileVisualGraph,
  GRAPH_COMPILER_VERSION,
  GRAPH_EXECUTOR_VERSION,
  GRAPH_IR_SCHEMA_VERSION,
} from '../compiler';
import { createCausalExecutor, ExecutorTraceSampleSnapshot } from '../executor';
import {
  BINARY_PCM_LAYOUT_SPEC,
  computePlanarFloat32Sha256,
  encodePlanarFloat32LE,
  SIGNATURE_PRECISION_CONTRACT_V1_1,
} from './pcmComparator';
import { sha256Bytes, sha256String } from './sha256';
import {
  buildSignatureReferencePackage,
  EffectiveSignatureConfig,
  InternalStateCheckpoint,
  SignatureReferencePackage,
  StabilityQualificationEvidence,
} from './signatureReference';

export const REFERENCE_PACKAGE_V1_1_SCHEMA = 'candles-reference-dsp-v1.1.0' as const;
export const REFERENCE_PACKAGE_V1_1_FORMAT_VERSION = '1.1.0' as const;

export interface FixtureEventTimelineEntry {
  eventIndex: number;
  eventType: 'param_update' | 'reset';
  sampleIndexRequested: number;
  sampleIndexApplied: number;
  blockBoundarySemantics: 'APPLIED_AT_BLOCK_START_BEFORE_PROCESS_BLOCK';
  nodeId: string | null;
  parameter: string | null;
  requestedValue: number | null;
  acceptedValue: number | null;
  expectedStatus: 'ACCEPTED' | 'REJECTED';
  actualStatus: 'ACCEPTED' | 'REJECTED';
  policyAction: string;
  rejectionReason: string | null;
  smoothingActive: boolean;
  smoothingPolicy: string;
}

export interface FixtureV1_1Metadata {
  id: string;
  name: string;
  purpose: string;
  tier: 'fast' | 'extended';
  sampleRate: number;
  blockSize: number;
  totalSamples: number;
  channels: 2;
  seed: number;
  pcmLayout: typeof BINARY_PCM_LAYOUT_SPEC;
  inputPcmFile: string;
  inputPcmByteLength: number;
  inputPcmSha256: string;
  outputPcmFile: string;
  outputPcmByteLength: number;
  outputPcmSha256: string;
  legacySparseDigestHex: string;
  traceFile: string | null;
  traceCheckpointCount: number;
  events: FixtureEventTimelineEntry[];
  summary: {
    peakL: number;
    peakR: number;
    rmsDbL: number;
    rmsDbR: number;
    totalEnergy: number;
    onsetSampleIndex: number | null;
    nonFiniteCount: number;
    overflowCount: number;
    faultCount: number;
    recoveryCount: number;
  };
  /** Explicitly separated auxiliary standalone FDN model (NOT real CausalExecutor trace) */
  auxiliaryStandaloneFdnModelNote?: string;
  auxiliaryStandaloneFdnModelCheckpoints?: InternalStateCheckpoint[];
}

export interface ExecutorTraceFileV1_1 {
  schemaVersion: 'candles-executor-trace-v1.1.0';
  fixtureId: string;
  algorithmId: string;
  algorithmVersion: string;
  effectiveConfigDigest: string;
  executorVersion: string;
  sampleRate: number;
  blockSize: number;
  sampleIndexConvention: 'ZERO_BASED_GLOBAL_SAMPLE';
  beforeAfterSemantics: 'BEFORE_CAPTURED_PRIOR_TO_INSTRUCTION_LOOP_AFTER_CAPTURED_POST_WRITE_STATE';
  checkpointSamples: number[];
  snapshots: ExecutorTraceSampleSnapshot[];
}

export interface PackageV1_1Manifest {
  schemaVersion: typeof REFERENCE_PACKAGE_V1_1_SCHEMA;
  packageFormatVersion: typeof REFERENCE_PACKAGE_V1_1_FORMAT_VERSION;
  packageId: string;
  algorithmId: string;
  algorithmVersion: string;
  generatedAtIso: string;
  provenance: {
    gitMetadataAvailable: boolean;
    commitSha: string;
    branch: string | null;
  };
  compilerVersion: string;
  executorVersion: string;
  irSchemaVersion: string;
  sampleRate: number;
  referenceBlockSize: number;
  listeningStatus: string;
  cppPrototypeStatus: 'CPP_PROTOTYPE_PENDING';
  effectiveConfigDigest: string;
  files: Record<string, { sha256: string; byteLength: number; kind: 'json' | 'pcm_f32le' | 'trace_json' }>;
}

export interface ReferencePackageV1_1Bundle {
  manifest: PackageV1_1Manifest;
  baseV1Package: SignatureReferencePackage;
  fixtureIndex: {
    schemaVersion: 'candles-fixture-index-v1.1.0';
    algorithmId: string;
    algorithmVersion: string;
    sampleRate: number;
    referenceBlockSize: number;
    pcmLayout: typeof BINARY_PCM_LAYOUT_SPEC;
    fixtureCount: number;
    fastFixtureIds: string[];
    extendedFixtureIds: string[];
    fixtures: Array<{
      id: string;
      tier: 'fast' | 'extended';
      totalSamples: number;
      metaFile: string;
      inputPcmFile: string;
      outputPcmFile: string;
      inputPcmSha256: string;
      outputPcmSha256: string;
      legacySparseDigestHex: string;
      traceFile: string | null;
      eventCount: number;
    }>;
  };
  fixturesMeta: FixtureV1_1Metadata[];
  traces: Record<string, ExecutorTraceFileV1_1>;
  /** Complete deterministic virtual file map relative to `reference/signature/v1.1/` */
  fileMap: Map<string, Uint8Array>;
}

function makeFixturePrng(seed: number) {
  let s = (seed >>> 0) || 1337;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 0xffffffff) * 2 - 1;
  };
}

interface FixtureSpecInternal {
  id: string;
  name: string;
  purpose: string;
  tier: 'fast' | 'extended';
  totalSamples: number;
  seed: number;
  traceCheckpoints?: number[];
  events?: Array<
    | { eventType: 'param_update'; atSample: number; nodeId: string; parameter: string; value: number; expectedStatus?: 'ACCEPTED' | 'REJECTED' }
    | { eventType: 'reset'; atSample: number }
  >;
  fillInput: (sr: number, inL: Float32Array, inR: Float32Array, seed: number) => void;
}

function buildSignatureFixtureSpecs(
  fdnId: string,
  sr: number,
  effectiveConfig: EffectiveSignatureConfig,
  includeExtendedLongStress: boolean,
): FixtureSpecInternal[] {
  const delays = effectiveConfig.fdn.nominalDelaysSamples;
  const delayBoundaries: number[] = [];
  for (const d of delays) {
    delayBoundaries.push(d - 1, d, d + 1);
  }
  const f04Checkpoints = Array.from(
    new Set([
      0, 1, 2, 3, 63, 64, 127, 128, 255, 256,
      ...delayBoundaries,
      2048, 4096, 8192,
    ]),
  ).sort((a, b) => a - b);

  return [
    {
      id: 'F01_silence',
      name: 'Silence (Zero Input)',
      purpose: 'Verify exact zero-state output, zero DC offset, and zero denormal drift.',
      tier: 'fast',
      totalSamples: 8192,
      seed: 101,
      fillInput: () => {
        /* all zeros */
      },
    },
    {
      id: 'F02_left_impulse',
      name: 'Left Impulse (Unit Delta L)',
      purpose: 'Verify left channel onset, stereo injection matrix B, and cross-channel diffusion.',
      tier: 'fast',
      totalSamples: 16384,
      seed: 102,
      fillInput: (_sr, inL) => {
        inL[0] = 1.0;
      },
    },
    {
      id: 'F03_right_impulse',
      name: 'Right Impulse (Unit Delta R)',
      purpose: 'Verify right channel symmetry/asymmetry and independent stereo diffuser delays.',
      tier: 'fast',
      totalSamples: 16384,
      seed: 103,
      fillInput: (_sr, _inL, inR) => {
        inR[0] = 1.0;
      },
    },
    {
      id: 'F04_center_impulse',
      name: 'Center Impulse (L=R=1.0) + Real Executor Reference Trace',
      purpose: 'Primary golden impulse response with real executor BEFORE/AFTER trace checkpoints across diffuser, FDN, modulation, and shelf boundaries.',
      tier: 'fast',
      totalSamples: 24000,
      seed: 104,
      traceCheckpoints: f04Checkpoints,
      fillInput: (_sr, inL, inR) => {
        inL[0] = 1.0;
        inR[0] = 1.0;
      },
    },
    {
      id: 'F05_antiphase_impulse',
      name: 'Anti-Phase Impulse (L=+1, R=-1)',
      purpose: 'Verify true stereo injection matrix B and absence of accidental mono collapse.',
      tier: 'fast',
      totalSamples: 16384,
      seed: 105,
      fillInput: (_sr, inL, inR) => {
        inL[0] = 1.0;
        inR[0] = -1.0;
      },
    },
    {
      id: 'F06_noise_burst',
      name: 'Deterministic Stereo Noise Burst (50 ms)',
      purpose: 'Verify broadband excitation energy, early density buildup, and late decay curve.',
      tier: 'fast',
      totalSamples: 24000,
      seed: 106,
      fillInput: (rate, inL, inR, seed) => {
        const prngL = makeFixturePrng(seed);
        const prngR = makeFixturePrng(seed ^ 0x9e3779b9);
        const burstLen = Math.floor(rate * 0.05);
        for (let i = 0; i < burstLen; i++) {
          inL[i] = Math.fround(prngL() * 0.35);
          inR[i] = Math.fround(prngR() * 0.35);
        }
      },
    },
    {
      id: 'F07_multitone',
      name: 'Deterministic 5-Tone Multitone (137/440/1180/3150/7400 Hz)',
      purpose: 'Verify 3-band shelving frequency response across LF, mid, and HF bands.',
      tier: 'fast',
      totalSamples: 24000,
      seed: 107,
      fillInput: (rate, inL, inR) => {
        const freqs = [137, 440, 1180, 3150, 7400];
        for (let i = 0; i < inL.length; i++) {
          const t = i / rate;
          let s = 0;
          for (const f of freqs) s += Math.sin(2 * Math.PI * f * t);
          const v = Math.fround((s / freqs.length) * 0.25);
          inL[i] = v;
          inR[i] = v;
        }
      },
    },
    {
      id: 'F08_sustained_sine',
      name: 'Sustained Sine (440 Hz)',
      purpose: 'Verify time-varying modulation sideband envelope on pitched tonal input.',
      tier: 'fast',
      totalSamples: 24000,
      seed: 108,
      fillInput: (rate, inL, inR) => {
        for (let i = 0; i < inL.length; i++) {
          const v = Math.fround(Math.sin((2 * Math.PI * 440 * i) / rate) * 0.25);
          inL[i] = v;
          inR[i] = v;
        }
      },
    },
    {
      id: 'F09_stereo_independent',
      name: 'Stereo Independent Input (330 Hz L / 495 Hz R)',
      purpose: 'Verify true stereo decorrelation and channel independence.',
      tier: 'fast',
      totalSamples: 24000,
      seed: 109,
      fillInput: (rate, inL, inR) => {
        for (let i = 0; i < inL.length; i++) {
          const t = i / rate;
          inL[i] = Math.fround(Math.sin(2 * Math.PI * 330 * t) * 0.25);
          inR[i] = Math.fround(Math.sin(2 * Math.PI * 495 * t) * 0.25);
        }
      },
    },
    {
      id: 'F10_decay_automation',
      name: 'Decay Automation (2.8s -> 5.0s -> 1.0s)',
      purpose: 'Verify smooth RT60 dissipation transitions preserving tail continuity without clicks.',
      tier: 'fast',
      totalSamples: 24000,
      seed: 110,
      traceCheckpoints: [0, 128, 4095, 4096, 4097, 4128, 4224, 12287, 12288, 12289, 12320, 12416, 16384],
      events: [
        { eventType: 'param_update', atSample: 4096, nodeId: fdnId, parameter: 'rt60Sec', value: 5.0, expectedStatus: 'ACCEPTED' },
        { eventType: 'param_update', atSample: 12288, nodeId: fdnId, parameter: 'rt60Sec', value: 1.0, expectedStatus: 'ACCEPTED' },
      ],
      fillInput: (_rate, inL, inR, seed) => {
        const prngL = makeFixturePrng(seed);
        const prngR = makeFixturePrng(seed ^ 0x9e3779b9);
        for (let i = 0; i < 2400; i++) {
          inL[i] = Math.fround(prngL() * 0.25);
          inR[i] = Math.fround(prngR() * 0.25);
        }
      },
    },
    {
      id: 'F11_modulation_automation',
      name: 'Modulation Automation (Rate & Active-Line Headroom Depth Ramp)',
      purpose: 'Verify phase-continuous rate changes and click-free depth changes within active-line headroom (including M3.5.2 selective headroom fix).',
      tier: 'fast',
      totalSamples: 24000,
      seed: 111,
      traceCheckpoints: [0, 128, 4095, 4096, 4097, 8191, 8192, 8193, 8320, 16383, 16384, 16385, 16512],
      events: [
        { eventType: 'param_update', atSample: 4096, nodeId: fdnId, parameter: 'modRateHz', value: 0.72, expectedStatus: 'ACCEPTED' },
        { eventType: 'param_update', atSample: 8192, nodeId: fdnId, parameter: 'modDepthMs', value: 0.2, expectedStatus: 'ACCEPTED' },
        { eventType: 'param_update', atSample: 16384, nodeId: fdnId, parameter: 'modDepthMs', value: 0.45, expectedStatus: 'ACCEPTED' },
      ],
      fillInput: (rate, inL, inR) => {
        for (let i = 0; i < inL.length; i++) {
          const v = Math.fround(Math.sin((2 * Math.PI * 440 * i) / rate) * 0.22);
          inL[i] = v;
          inR[i] = v;
        }
      },
    },
    {
      id: 'F12_reset_reproducibility',
      name: 'Reset Mid-Stream Reproducibility',
      purpose: 'Verify reset() restores exact deterministic zero state and initial modulator phases.',
      tier: 'fast',
      totalSamples: 16384,
      seed: 112,
      traceCheckpoints: [0, 1, 128, 466, 8191, 8192, 8193, 8320, 8658],
      events: [{ eventType: 'reset', atSample: 8192 }],
      fillInput: (_rate, inL, inR) => {
        inL[0] = 1.0;
        inR[0] = 1.0;
        inL[8192] = 1.0;
        inR[8192] = 1.0;
      },
    },
    {
      id: 'F13_freeze_transition',
      name: 'Freeze Entry, Sustain & Release (STATIC_SAFE_FREEZE)',
      purpose: 'Verify smooth modulation ramp to 0, lossless hold, and clean return to decaying tail.',
      tier: 'fast',
      totalSamples: 32768,
      seed: 113,
      traceCheckpoints: [0, 6143, 6144, 6145, 6656, 8192, 12288, 20479, 20480, 20481, 20992, 24576],
      events: [
        { eventType: 'param_update', atSample: 6144, nodeId: fdnId, parameter: 'freeze', value: 1, expectedStatus: 'ACCEPTED' },
        { eventType: 'param_update', atSample: 20480, nodeId: fdnId, parameter: 'freeze', value: 0, expectedStatus: 'ACCEPTED' },
      ],
      fillInput: (_rate, inL, inR, seed) => {
        const prngL = makeFixturePrng(seed);
        const prngR = makeFixturePrng(seed ^ 0x9e3779b9);
        for (let i = 0; i < 4096; i++) {
          inL[i] = Math.fround(prngL() * 0.25);
          inR[i] = Math.fround(prngR() * 0.25);
        }
      },
    },
    {
      id: 'F14_long_stress',
      name: 'Extended Sustained Stress (Limiter OFF)',
      purpose: 'Verify bounded energy, zero faults, and zero non-finite output over sustained input.',
      tier: 'extended',
      totalSamples: includeExtendedLongStress ? sr * 10 : sr * 2,
      seed: 114,
      fillInput: (_rate, inL, inR, seed) => {
        const prngL = makeFixturePrng(seed);
        const prngR = makeFixturePrng(seed ^ 0x9e3779b9);
        for (let i = 0; i < inL.length; i++) {
          inL[i] = Math.fround(prngL() * 0.18);
          inR[i] = Math.fround(prngR() * 0.18);
        }
      },
    },
  ];
}

function encodeJsonUtf8(obj: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(obj, null, 2)}\n`);
}

function computeLegacySparseDigestHex(l: Float32Array, r: Float32Array): string {
  let acc = '';
  const step = Math.max(1, Math.floor(l.length / 512));
  for (let i = 0; i < l.length; i += step) {
    acc += `${Math.round(l[i] * 1e6)},${Math.round(r[i] * 1e6)};`;
  }
  for (let i = 0; i < Math.min(32, l.length); i++) {
    acc += `H${i}:${Math.round(l[i] * 1e7)},${Math.round(r[i] * 1e7)};`;
  }
  for (let i = Math.max(0, l.length - 16); i < l.length; i++) {
    acc += `T${i}:${Math.round(l[i] * 1e7)},${Math.round(r[i] * 1e7)};`;
  }
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  for (let i = 0; i < acc.length; i++) {
    const c = acc.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + ((h1 >>> 16) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function smoothingPolicyForParam(param: string): string {
  if (param === 'rt60Sec' || param === 'hfDecayRatio' || param === 'lfDecayRatio' || param === 'lfCrossoverHz' || param === 'hfCrossoverHz') {
    return 'ONE_POLE_ABSORPTION_SMOOTH_12MS_STRIDE_32';
  }
  if (param === 'modDepthMs' || param === 'freeze') {
    return 'ONE_POLE_MOD_DEPTH_SMOOTH_10MS_PER_SAMPLE';
  }
  if (param === 'modRateHz') {
    return 'IMMEDIATE_PHASE_CONTINUOUS_INC_UPDATE';
  }
  return 'DEFAULT_EXECUTOR_PARAM_POLICY';
}

export function buildReferencePackageV1_1(
  candidate: SignatureSeriesCandidate,
  provenance: { gitMetadataAvailable: boolean; commitSha: string; branch: string | null },
  options: {
    sampleRate?: number;
    blockSize?: number;
    includeExtendedLongStress?: boolean;
    stressEvidence?: StabilityQualificationEvidence | null;
  } = {},
): ReferencePackageV1_1Bundle {
  const sampleRate = options.sampleRate ?? 48000;
  const blockSize = options.blockSize ?? 128;

  const baseV1Package = buildSignatureReferencePackage(candidate, provenance, {
    sampleRate,
    blockSize,
    includeLongStress: options.includeExtendedLongStress,
    stressEvidence: options.stressEvidence ?? null,
  });

  const effectiveConfig = baseV1Package.effectiveConfig;
  const comp = compileVisualGraph(candidate.nodes, candidate.edges, {}, {
    sampleRate,
    memoryProfile: candidate.memoryProfile,
    temporalSemantics: candidate.temporalSemantics,
  });
  if (!comp.ok || !comp.ir) {
    throw new Error(`Compilation failed for v1.1 package: ${comp.diagnostics.map((d) => d.message).join('; ')}`);
  }

  const fdnId = effectiveConfig.fdn.nodeId;
  const specs = buildSignatureFixtureSpecs(
    fdnId,
    sampleRate,
    effectiveConfig,
    Boolean(options.includeExtendedLongStress),
  );

  const fileMap = new Map<string, Uint8Array>();
  const fileKinds = new Map<string, 'json' | 'pcm_f32le' | 'trace_json'>();
  const putFile = (relPath: string, bytes: Uint8Array, kind: 'json' | 'pcm_f32le' | 'trace_json') => {
    fileMap.set(relPath, bytes);
    fileKinds.set(relPath, kind);
  };

  const fixturesMeta: FixtureV1_1Metadata[] = [];
  const traces: Record<string, ExecutorTraceFileV1_1> = {};

  for (const spec of specs) {
    const inL = new Float32Array(spec.totalSamples);
    const inR = new Float32Array(spec.totalSamples);
    spec.fillInput(sampleRate, inL, inR, spec.seed);

    const outL = new Float32Array(spec.totalSamples);
    const outR = new Float32Array(spec.totalSamples);

    const exec = createCausalExecutor();
    const prep = exec.prepare(comp.ir, { enableParamSmoothing: false, telemetryMode: 'offline' });
    if (!prep.ok) {
      exec.dispose();
      throw new Error(`Executor prepare failed on fixture ${spec.id}`);
    }

    if (spec.traceCheckpoints && spec.traceCheckpoints.length > 0 && exec.enableReferenceTrace) {
      exec.enableReferenceTrace(spec.traceCheckpoints);
    }

    const sortedEvents = [...(spec.events ?? [])].sort((a, b) => a.atSample - b.atSample);
    let evIdx = 0;
    const recordedEvents: FixtureEventTimelineEntry[] = [];

    for (let pos = 0; pos < spec.totalSamples; pos += blockSize) {
      const frames = Math.min(blockSize, spec.totalSamples - pos);

      while (evIdx < sortedEvents.length && sortedEvents[evIdx].atSample <= pos) {
        const ev = sortedEvents[evIdx];
        if (ev.eventType === 'reset') {
          exec.reset();
          recordedEvents.push({
            eventIndex: evIdx,
            eventType: 'reset',
            sampleIndexRequested: ev.atSample,
            sampleIndexApplied: pos,
            blockBoundarySemantics: 'APPLIED_AT_BLOCK_START_BEFORE_PROCESS_BLOCK',
            nodeId: null,
            parameter: null,
            requestedValue: null,
            acceptedValue: null,
            expectedStatus: 'ACCEPTED',
            actualStatus: 'ACCEPTED',
            policyAction: 'RESET_APPLIED',
            rejectionReason: null,
            smoothingActive: false,
            smoothingPolicy: 'IMMEDIATE_ZERO_STATE_AND_PHASE_RESTORE',
          });
        } else {
          const res = exec.updateParameter(ev.nodeId, ev.parameter, ev.value, {
            allowSynchronousResize: false,
          });
          const actualStatus: 'ACCEPTED' | 'REJECTED' = res.applied ? 'ACCEPTED' : 'REJECTED';
          recordedEvents.push({
            eventIndex: evIdx,
            eventType: 'param_update',
            sampleIndexRequested: ev.atSample,
            sampleIndexApplied: pos,
            blockBoundarySemantics: 'APPLIED_AT_BLOCK_START_BEFORE_PROCESS_BLOCK',
            nodeId: ev.nodeId,
            parameter: ev.parameter,
            requestedValue: ev.value,
            acceptedValue: res.applied && typeof res.effectiveValue === 'number' ? res.effectiveValue : null,
            expectedStatus: ev.expectedStatus ?? 'ACCEPTED',
            actualStatus,
            policyAction: res.policyAction,
            rejectionReason: res.applied ? null : res.reason,
            smoothingActive: res.smoothingActive,
            smoothingPolicy: smoothingPolicyForParam(ev.parameter),
          });
        }
        evIdx++;
      }

      exec.processBlock(
        inL.subarray(pos, pos + frames),
        inR.subarray(pos, pos + frames),
        outL.subarray(pos, pos + frames),
        outR.subarray(pos, pos + frames),
        frames,
      );
    }

    const diag = exec.getDiagnostics();
    const traceSnaps =
      spec.traceCheckpoints && spec.traceCheckpoints.length > 0 && exec.getReferenceTraceSnapshots
        ? exec.getReferenceTraceSnapshots()
        : [];
    exec.dispose();

    const inPcm = computePlanarFloat32Sha256(inL, inR);
    const outPcm = computePlanarFloat32Sha256(outL, outR);
    const inputPcmFile = `fixtures/${spec.id}.in.f32le.bin`;
    const outputPcmFile = `fixtures/${spec.id}.out.f32le.bin`;
    putFile(inputPcmFile, inPcm.bytes, 'pcm_f32le');
    putFile(outputPcmFile, outPcm.bytes, 'pcm_f32le');

    let traceFile: string | null = null;
    if (traceSnaps.length > 0) {
      traceFile = `traces/${spec.id}.trace.json`;
      const tracePayload: ExecutorTraceFileV1_1 = {
        schemaVersion: 'candles-executor-trace-v1.1.0',
        fixtureId: spec.id,
        algorithmId: candidate.id,
        algorithmVersion: candidate.version,
        effectiveConfigDigest: effectiveConfig.effectiveConfigDigest,
        executorVersion: GRAPH_EXECUTOR_VERSION,
        sampleRate,
        blockSize,
        sampleIndexConvention: 'ZERO_BASED_GLOBAL_SAMPLE',
        beforeAfterSemantics: 'BEFORE_CAPTURED_PRIOR_TO_INSTRUCTION_LOOP_AFTER_CAPTURED_POST_WRITE_STATE',
        checkpointSamples: traceSnaps.map((s) => s.sampleIndex),
        snapshots: traceSnaps,
      };
      traces[spec.id] = tracePayload;
      putFile(traceFile, encodeJsonUtf8(tracePayload), 'trace_json');
    }

    let peakL = 0;
    let peakR = 0;
    let sumSqL = 0;
    let sumSqR = 0;
    let onsetSampleIndex: number | null = null;
    for (let i = 0; i < spec.totalSamples; i++) {
      const aL = Math.abs(outL[i]);
      const aR = Math.abs(outR[i]);
      if (aL > peakL) peakL = aL;
      if (aR > peakR) peakR = aR;
      sumSqL += outL[i] * outL[i];
      sumSqR += outR[i] * outR[i];
      if (onsetSampleIndex === null && (aL > 1e-6 || aR > 1e-6)) onsetSampleIndex = i;
    }

    const v1Match = baseV1Package.fixtures.find((f) => f.id === spec.id);

    const meta: FixtureV1_1Metadata = {
      id: spec.id,
      name: spec.name,
      purpose: spec.purpose,
      tier: spec.tier,
      sampleRate,
      blockSize,
      totalSamples: spec.totalSamples,
      channels: 2,
      seed: spec.seed,
      pcmLayout: BINARY_PCM_LAYOUT_SPEC,
      inputPcmFile,
      inputPcmByteLength: inPcm.byteLength,
      inputPcmSha256: inPcm.sha256,
      outputPcmFile,
      outputPcmByteLength: outPcm.byteLength,
      outputPcmSha256: outPcm.sha256,
      legacySparseDigestHex: computeLegacySparseDigestHex(outL, outR),
      traceFile,
      traceCheckpointCount: traceSnaps.length,
      events: recordedEvents,
      summary: {
        peakL: Number(peakL.toFixed(8)),
        peakR: Number(peakR.toFixed(8)),
        rmsDbL: sumSqL > 0 ? Number((10 * Math.log10(sumSqL / spec.totalSamples)).toFixed(3)) : -Infinity,
        rmsDbR: sumSqR > 0 ? Number((10 * Math.log10(sumSqR / spec.totalSamples)).toFixed(3)) : -Infinity,
        totalEnergy: Number((sumSqL + sumSqR).toFixed(8)),
        onsetSampleIndex,
        nonFiniteCount: diag.nonFiniteCount,
        overflowCount: diag.overflowCount,
        faultCount: diag.faultCount,
        recoveryCount: diag.recoveryCount,
      },
      ...(spec.id === 'F04_center_impulse' && v1Match?.internalCheckpoints
        ? {
            auxiliaryStandaloneFdnModelNote:
              'AUXILIARY_STANDALONE_FDN_MODEL_ONLY: Generated by standalone computeInternalFdnCheckpoints() for educational cross-check. Authoritative real-executor state trace is stored in traces/F04_center_impulse.trace.json.',
            auxiliaryStandaloneFdnModelCheckpoints: v1Match.internalCheckpoints,
          }
        : {}),
    };
    fixturesMeta.push(meta);
    putFile(`fixtures/${spec.id}.meta.json`, encodeJsonUtf8(meta), 'json');
  }

  const fixtureIndex: ReferencePackageV1_1Bundle['fixtureIndex'] = {
    schemaVersion: 'candles-fixture-index-v1.1.0',
    algorithmId: candidate.id,
    algorithmVersion: candidate.version,
    sampleRate,
    referenceBlockSize: blockSize,
    pcmLayout: BINARY_PCM_LAYOUT_SPEC,
    fixtureCount: fixturesMeta.length,
    fastFixtureIds: fixturesMeta.filter((f) => f.tier === 'fast').map((f) => f.id),
    extendedFixtureIds: fixturesMeta.filter((f) => f.tier === 'extended').map((f) => f.id),
    fixtures: fixturesMeta.map((f) => ({
      id: f.id,
      tier: f.tier,
      totalSamples: f.totalSamples,
      metaFile: `fixtures/${f.id}.meta.json`,
      inputPcmFile: f.inputPcmFile,
      outputPcmFile: f.outputPcmFile,
      inputPcmSha256: f.inputPcmSha256,
      outputPcmSha256: f.outputPcmSha256,
      legacySparseDigestHex: f.legacySparseDigestHex,
      traceFile: f.traceFile,
      eventCount: f.events.length,
    })),
  };

  // Core package JSON files
  putFile('graph.json', encodeJsonUtf8(baseV1Package.graph), 'json');
  putFile('graph-ir.json', encodeJsonUtf8(baseV1Package.graphIr), 'json');
  putFile('effective-config.json', encodeJsonUtf8(baseV1Package.effectiveConfig), 'json');
  putFile('matrices.json', encodeJsonUtf8(baseV1Package.matrices), 'json');
  putFile('delay-layout.json', encodeJsonUtf8(baseV1Package.delayLayout), 'json');
  putFile('absorption.json', encodeJsonUtf8(baseV1Package.absorption), 'json');
  putFile('modulation.json', encodeJsonUtf8(baseV1Package.modulation), 'json');
  putFile('parameter-contract.json', encodeJsonUtf8(baseV1Package.parameterContract), 'json');
  putFile('precision-contract.json', encodeJsonUtf8(SIGNATURE_PRECISION_CONTRACT_V1_1), 'json');
  putFile('resource-inventory.json', encodeJsonUtf8(baseV1Package.resourceInventory), 'json');
  putFile('fixture-index.json', encodeJsonUtf8(fixtureIndex), 'json');
  putFile(
    'qualification/stability-evidence.json',
    encodeJsonUtf8({
      schemaVersion: 'candles-stability-evidence-v1.1.0',
      algorithmId: candidate.id,
      algorithmVersion: candidate.version,
      effectiveConfigDigest: effectiveConfig.effectiveConfigDigest,
      executorVersion: GRAPH_EXECUTOR_VERSION,
      sampleRate,
      ltvStabilityClass: effectiveConfig.fdn.absorption.ltvStabilityClass,
      stabilityEvidenceBinding: effectiveConfig.stabilityEvidenceBinding,
      float32PrecisionCheck: baseV1Package.float32PrecisionCheck,
    }),
    'json',
  );

  // Build deterministic SHA-256 manifest over every file in sorted path order
  const filesRecord: PackageV1_1Manifest['files'] = {};
  for (const relPath of Array.from(fileMap.keys()).sort()) {
    const bytes = fileMap.get(relPath)!;
    filesRecord[relPath] = {
      sha256: sha256Bytes(bytes),
      byteLength: bytes.byteLength,
      kind: fileKinds.get(relPath) ?? 'json',
    };
  }

  const manifest: PackageV1_1Manifest = {
    schemaVersion: REFERENCE_PACKAGE_V1_1_SCHEMA,
    packageFormatVersion: REFERENCE_PACKAGE_V1_1_FORMAT_VERSION,
    packageId: `${candidate.id}@${candidate.version}/pkg-${REFERENCE_PACKAGE_V1_1_FORMAT_VERSION}`,
    algorithmId: candidate.id,
    algorithmVersion: candidate.version,
    generatedAtIso: new Date().toISOString(),
    provenance,
    compilerVersion: GRAPH_COMPILER_VERSION,
    executorVersion: GRAPH_EXECUTOR_VERSION,
    irSchemaVersion: String(GRAPH_IR_SCHEMA_VERSION),
    sampleRate,
    referenceBlockSize: blockSize,
    listeningStatus: candidate.listeningStatus,
    cppPrototypeStatus: 'CPP_PROTOTYPE_PENDING',
    effectiveConfigDigest: effectiveConfig.effectiveConfigDigest,
    files: filesRecord,
  };

  putFile('manifest.json', encodeJsonUtf8(manifest), 'json');

  // Sanity guard: ensure encodePlanarFloat32LE & sha256String stay linked cleanly
  void encodePlanarFloat32LE;
  void sha256String;

  return {
    manifest,
    baseV1Package,
    fixtureIndex,
    fixturesMeta,
    traces,
    fileMap,
  };
}

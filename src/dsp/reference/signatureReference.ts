/**
 * Reference DSP Package Generator, Validator & Auto-Spec Renderer — Candles M3.5
 * (M3.5.0-B, M3.5.49–M3.5.57, M3.5.75)
 *
 * Pure TypeScript (zero Node fs / zero React/DOM) so it executes identically in:
 *   - CLI generator (`scripts/generate-reference-package.ts`)
 *   - Automated test suite (`tests/m3_5/`)
 *   - Browser JSON reference export
 *
 * Single Source of Truth Guarantee (M3.5.0-B):
 *   Every delay length, capacity, extraction tap (`PRE_ABSORPTION_TAP`), matrix element,
 *   SOS absorption coefficient, modulation rate/phase/seed, and RAM byte count is extracted
 *   directly from `compileVisualGraph()` + `resolveStereoFdnLayout()` + `computeDiffuserBankLayout()`
 *   + prepared `CausalExecutor`. Zero manually reconstructed numbers!
 */

import {
  compileVisualGraph,
  GRAPH_COMPILER_VERSION,
  GRAPH_EXECUTOR_VERSION,
  GRAPH_IR_SCHEMA_VERSION,
} from '../compiler';
import { createCausalExecutor } from '../executor';
import { computeDiffuserBankLayout } from '../diffusion/nodeLayout';
import { resolveStereoFdnLayout } from '../fdn/topology/stereoFdnLayout';
import { designFdnAbsorption } from '../absorption/threeBand';
import { analyzeAbsorptionStability, classifyLtvStability } from '../absorption/stability';
import { estimateModulationResources } from '../modulation/resourcePlanning';
import { SINE_LUT_SHARED_BYTES, SINE_LUT_SIZE, lookupSineNormPhase } from '../modulation/oscillators';
import {
  canonicalStringify,
  computeDeterministicDigestHex,
} from '../qualification/gateValidator';
import {
  COMMON_MUSICAL_CONTROL_CONTRACT,
  SignatureSeriesCandidate,
} from '../architectures/candidateSchema';

export const REFERENCE_PACKAGE_SCHEMA_VERSION = 'candles-reference-dsp-v1.0.0';

export interface StabilityQualificationEvidence {
  effectiveConfigDigest: string;
  executorVersion: string;
  sampleRate: number;
  passed: boolean;
  reportPath: string;
}

export interface StabilityEvidenceBinding {
  evidenceBound: boolean;
  requiredEffectiveConfigDigest: string;
  requiredExecutorVersion: string;
  requiredSampleRate: number;
  providedReportPath: string | null;
  providedEffectiveConfigDigest: string | null;
  bindingReason: string;
}

export interface DiffuserEffectiveConfig {
  nodeId: string;
  label: string;
  stages: number;
  strategy: string;
  pattern: string;
  nominalGain: number;
  stageGains: number[];
  stageDelaysSamplesL: number[];
  stageDelaysSamplesR: number[];
  stageOffsetsSamples: number[];
  totalCapacitySamplesPerChannel: number;
  stereoDelayBytes: number;
  seed: number;
  stereoSpread: number;
  processingEquation: string;
}

export interface EffectiveSignatureConfig {
  schemaVersion: string;
  candidateId: string;
  candidateVersion: string;
  candidateName: string;
  compilerVersion: string;
  executorVersion: string;
  irSchemaVersion: string;
  sampleRate: number;
  referenceBlockSize: number;
  temporalSemantics: string;
  memoryProfile: 'compact' | 'flexible';
  inputChannels: 2;
  outputChannels: 2;
  nodeExecutionOrder: string[];
  inputDiffuser: DiffuserEffectiveConfig | null;
  outputDiffuser: DiffuserEffectiveConfig | null;
  fdn: {
    nodeId: string;
    dimension: 2 | 4 | 8;
    matrixFamily: string;
    hasHadamardFastPath: boolean;
    injectionFamily: string;
    extractionFamily: string;
    coupling: string;
    extractionTapPosition: 'PRE_ABSORPTION_TAP' | 'POST_ABSORPTION_TAP';
    nominalDelaysSamples: number[];
    capacitiesSamples: number[];
    guardSamplesPerLine: number[];
    headroomSamplesPerLine: number[];
    contiguousOffsetsSamples: number[];
    monoDelayBytes: number;
    dryMix: number;
    wetMix: number;
    seed: number;
    signConvention: string;
    matrixA: { rows: number; cols: number; values: number[] };
    matrixB: { rows: number; cols: number; values: number[] };
    matrixC: { rows: number; cols: number; values: number[] };
    matrixD: { rows: number; cols: number; values: number[] };
    sigmaMaxAEstimate: number;
    sigmaMaxAUpperBound: number;
    sigmaMaxBoundMethod: string;
    orthogonalityErrorFrobenius: number;
    freezeEligibility: string;
    freezeOperatorClass: string;
    absorption: {
      mode: string;
      topology: string;
      rt60Sec: number;
      lfDecayRatio: number;
      hfDecayRatio: number;
      lfCrossoverHz: number;
      hfCrossoverHz: number;
      stabilityClass: string;
      ltvStabilityClass: string;
      staticLoopBound: number;
      maxPoleRadius: number;
      lines: Array<{
        lineIndex: number;
        effectiveDelaySamples: number;
        broadbandGain: number;
        targetGainDc: number;
        targetGainMid: number;
        targetGainNyq: number;
        sectionCount: 0 | 1 | 2;
        sec1: { b0: number; b1: number; b2: number; a1: number; a2: number };
        sec2: { b0: number; b1: number; b2: number; a1: number; a2: number };
        maxPoleRadius: number;
        float32GainErrorDb: number;
      }>;
    };
    modulation: {
      enabled: boolean;
      isStaticBitExact: boolean;
      mode: string;
      interpolation: string;
      phaseMode: string;
      smoothRandomCurve: string;
      safetyPolicy: string;
      lineMask: number;
      activeLineCount: number;
      maxDepthMs: number;
      estimatedPeakPitchCents: number;
      estimatedPeakVelocity: number;
      freezePolicy: string;
      prngAlgorithm: string;
      lutSpec: {
        used: boolean;
        size: number;
        sharedTableBytesF64: number;
        recommendedCppFlashLutIntervals: number;
        recommendedCppPhaseType: 'uint32_t_Q32';
      };
      lines: Array<{
        lineIndex: number;
        active: boolean;
        depthMs: number;
        depthSamples: number;
        rateHz: number;
        initialPhaseNorm: number;
        seed: number;
        minInstantDelaySamples: number;
        maxInstantDelaySamples: number;
      }>;
    };
  };
  outputStage: {
    nodeId: string;
    masterGain: number;
    limiterEnabled: boolean;
  };
  smoothingPolicy: {
    defaultTauMs: number;
    absorptionSmoothTauMs: number;
    absorptionUpdateStrideSamples: number;
    modulationDepthSmoothTauMs: number;
    modulationDepthFreezeRampNote: string;
  };
  catmullRomSpec: {
    equation: string;
    stencil: string;
    fractionalConvention: string;
    wraparoundRule: string;
    guardSamples: number;
    minCausalDelaySamples: number;
    maxDelayRule: string;
    exactIntegerPath: string;
    zeroDepthOrInactiveBehavior: string;
  };
  oscillatorSpec: {
    waveform: string;
    lutSize: number;
    lutLength: number;
    generationFormula: string;
    linearLookupFormula: string;
    phaseIncrementFormula: string;
    phaseWrapRule: string;
    advanceOrder: string;
    resetBehavior: string;
  };
  stabilityEvidenceBinding: StabilityEvidenceBinding;
  precisionPolicy: {
    delayBufferStorage: 'Float32';
    jsReferenceAccumulator: 'Float64';
    filterStateStorage: 'Float64_in_JS_Float32_ready_TDF2';
    plannedCppTarget: 'Float32_storage_Float32_or_Float64_filters_Q32_phase';
  };
  numericalGuards: {
    overflowLimit: number;
    nonFiniteRecoveryPolicy: string;
    minCausalCubicDelaySamples: number;
    freezeLosslessEps: number;
  };
  exactProcessingOrder: {
    staticPath: string[];
    modulatedPath: string[];
    freezePath: string[];
    bypassPath: string[];
    resetPath: string[];
    parameterUpdatePath: string[];
  };
  effectiveConfigDigest: string;
}

export interface InternalStateCheckpoint {
  sampleIndex: number;
  inputL: number;
  inputR: number;
  outputL: number;
  outputR: number;
  fdnInstantDelaysSamples: number[];
  fdnModPhasesNorm: number[];
  fdnWritePtrs: number[];
  fdnDelayedSamples: number[];
  fdnAbsorbedSamples: number[];
  fdnMatrixOutSamples: number[];
}

export interface ReferenceFixtureRecord {
  id: string;
  name: string;
  purpose: string;
  sampleRate: number;
  blockSize: number;
  totalSamples: number;
  seed: number;
  automationEvents: Array<{ atSample: number; nodeId: string; paramName: string; value: number }>;
  outputDigestHex: string;
  peakL: number;
  peakR: number;
  rmsDbL: number;
  rmsDbR: number;
  totalEnergy: number;
  onsetSampleIndex: number | null;
  nonFiniteCount: number;
  faultCount: number;
  sampleCheckpoints: Array<{ sampleIndex: number; outL: number; outR: number }>;
  internalCheckpoints?: InternalStateCheckpoint[];
}

export interface Float32PrecisionComparison {
  fixtureId: string;
  tolerances: {
    maxAbsErrorLimit: number;
    rmsErrorLimit: number;
    minSnrDb: number;
    minCorrelation: number;
    maxEnergyDeviationDb: number;
  };
  measured: {
    maxAbsError: number;
    rmsError: number;
    snrDb: number;
    correlation: number;
    onsetParityExact: boolean;
    energyDeviationDb: number;
  };
  passed: boolean;
}

export interface SignatureReferencePackage {
  manifest: {
    schemaVersion: string;
    packageId: string;
    candidateId: string;
    candidateVersion: string;
    generatedAtIso: string;
    provenance: {
      gitMetadataAvailable: boolean;
      commitSha: string;
      branch: string | null;
    };
    compilerVersion: string;
    executorVersion: string;
    irSchemaVersion: string;
    listeningStatus: string;
    digests: {
      graphDigest: string;
      graphIrDigest: string;
      effectiveConfigDigest: string;
      matricesDigest: string;
      absorptionDigest: string;
      modulationDigest: string;
      fixturesDigest: string;
    };
  };
  graph: {
    nodes: SignatureSeriesCandidate['nodes'];
    edges: SignatureSeriesCandidate['edges'];
  };
  graphIr: unknown;
  effectiveConfig: EffectiveSignatureConfig;
  matrices: EffectiveSignatureConfig['fdn']['matrixA'] extends infer M
    ? {
        matrixA: M;
        matrixB: M;
        matrixC: M;
        matrixD: M;
        hasHadamardFastPath: boolean;
        sigmaMaxAEstimate: number;
        sigmaMaxAUpperBound: number;
        sigmaMaxBoundMethod: string;
        orthogonalityErrorFrobenius: number;
        signConvention: string;
      }
    : never;
  delayLayout: {
    sampleRate: number;
    inputDiffuser: DiffuserEffectiveConfig | null;
    fdnLines: Array<{
      lineIndex: number;
      nominalDelaySamples: number;
      nominalDelayMs: number;
      guardSamples: number;
      headroomSamples: number;
      capacitySamples: number;
      contiguousOffsetSamples: number;
      delayBytesFloat32: number;
    }>;
    outputDiffuser: DiffuserEffectiveConfig | null;
    totalDelayRamBytes: number;
    totalDelayRamKiB: number;
  };
  absorption: EffectiveSignatureConfig['fdn']['absorption'];
  modulation: EffectiveSignatureConfig['fdn']['modulation'];
  parameterContract: {
    controls: typeof COMMON_MUSICAL_CONTROL_CONTRACT;
    exposedControls: SignatureSeriesCandidate['exposedControls'];
    defaultValues: SignatureSeriesCandidate['defaultMusicalControls'];
    qualifiedDecayRangeSec: SignatureSeriesCandidate['qualifiedDecayRangeSec'];
  };
  resourceInventory: {
    sampleRate: number;
    referenceBlockSize: number;
    delayRamBytes: number;
    delayRamKiB: number;
    instanceTypedArrayBytes: number;
    instanceTypedArrayKiB: number;
    instanceStateAndCoeffBytes: number;
    sharedLutRamBytesJsF64: number;
    sharedLutRamKiBJsF64: number;
    recommendedCppFlashLutBytesF32_512: number;
    scratchBytes: number;
    audioIoBuffersBytes: number;
    estimatedStackBytes: number;
    peakTransitionBytes: number;
    analyticalModFlopsPerSample: number;
    embeddedProfiles: Array<{
      mcu: 'STM32H743' | 'RP2350' | 'ESP32-S3' | 'ESP32-P4';
      role: string;
      sramTargetBudgetKiB: number;
      estimatedInstanceSramKiB: number;
      flashRomLutBytes: number;
      siliconMeasured: false;
      notes: string;
    }>;
  };
  fixtures: ReferenceFixtureRecord[];
  float32PrecisionCheck: Float32PrecisionComparison[];
}

function getNumericParam(node: SignatureSeriesCandidate['nodes'][number] | undefined, key: string, fallback: number): number {
  const raw = (node?.data?.params as Record<string, any> | undefined)?.[key];
  const v = raw && typeof raw === 'object' && 'value' in raw ? raw.value : raw;
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function extractDiffuserConfig(
  node: SignatureSeriesCandidate['nodes'][number] | undefined,
  sampleRate: number,
): DiffuserEffectiveConfig | null {
  if (!node || node.type !== 'diffuserBank') return null;
  const stages = getNumericParam(node, 'stages', 3);
  const strategy = getNumericParam(node, 'strategy', 2);
  const minDelayMs = getNumericParam(node, 'minDelayMs', 2.1);
  const maxDelayMs = getNumericParam(node, 'maxDelayMs', 7.3);
  const gain = getNumericParam(node, 'gain', 0.63);
  const pattern = getNumericParam(node, 'pattern', 2);
  const seed = getNumericParam(node, 'seed', 3308);
  const stereoSpread = getNumericParam(node, 'stereoSpread', 0.36);

  const layout = computeDiffuserBankLayout(
    { stages, strategy, minDelayMs, maxDelayMs, pattern, seed, stereoSpread },
    sampleRate,
  );

  return {
    nodeId: node.id,
    label: String(node.data?.label ?? node.id),
    stages: layout.stages,
    strategy: layout.strategy,
    pattern: layout.pattern,
    nominalGain: gain,
    stageGains: layout.stageMults.map((m) => Number((gain * m).toFixed(6))),
    stageDelaysSamplesL: [...layout.stageLenL],
    stageDelaysSamplesR: [...layout.stageLenR],
    stageOffsetsSamples: [...layout.stageOffsets],
    totalCapacitySamplesPerChannel: layout.totalCapacitySamples,
    stereoDelayBytes: layout.totalCapacitySamples * 2 * 4,
    seed,
    stereoSpread,
    processingEquation: 'For each stage k: d = buf[read]; v = x + g_k * d; y = d - g_k * v; buf[write] = v',
  };
}

function stripEvidenceFieldsForDigest(
  cfg: Omit<EffectiveSignatureConfig, 'effectiveConfigDigest'>,
): Record<string, unknown> {
  const { stabilityEvidenceBinding: _binding, fdn, ...rest } = cfg;
  const { absorption, ...fdnRest } = fdn;
  const { ltvStabilityClass: _ltv, ...absRest } = absorption;
  return {
    ...rest,
    fdn: {
      ...fdnRest,
      absorption: absRest,
    },
  };
}

/**
 * Extracts 100% authoritative effective configuration directly from compiled Graph IR + prepared executor.
 */
export function extractEffectiveSignatureConfig(
  candidate: SignatureSeriesCandidate,
  options: {
    sampleRate?: number;
    blockSize?: number;
    stressEvidence?: StabilityQualificationEvidence | null;
  } = {},
): {
  effectiveConfig: EffectiveSignatureConfig;
  graphIr: unknown;
  executorMemoryStats: { delayBufferBytes: number; totalTypedArrayBytes: number; stateBytes: number };
} {
  const sampleRate = options.sampleRate ?? 48000;
  const blockSize = options.blockSize ?? 128;

  const comp = compileVisualGraph(candidate.nodes, candidate.edges, {}, {
    sampleRate,
    memoryProfile: candidate.memoryProfile,
    temporalSemantics: candidate.temporalSemantics,
  });
  if (!comp.ok || !comp.ir) {
    throw new Error(`Failed to compile candidate "${candidate.id}": ${comp.diagnostics.map((d) => d.message).join('; ')}`);
  }

  const exec = createCausalExecutor();
  const prep = exec.prepare(comp.ir, { enableParamSmoothing: false });
  if (!prep.ok) {
    exec.dispose();
    throw new Error(`Failed to prepare candidate "${candidate.id}": ${prep.diagnostics.map((d) => d.message).join('; ')}`);
  }
  const memStats = exec.getMemoryStats();
  exec.dispose();

  const inDiffNode = candidate.nodes.find((n) => n.id === 'in_diff');
  const outDiffNode = candidate.nodes.find((n) => n.id === 'out_diff');
  const fdnNode = candidate.nodes.find((n) => n.type === 'stereoFdn');
  const outNode = candidate.nodes.find((n) => n.type === 'audioOut');
  if (!fdnNode) throw new Error(`Candidate "${candidate.id}" has no stereoFdn node.`);

  const rawFdnParams: Record<string, any> = {};
  for (const [k, v] of Object.entries((fdnNode.data?.params ?? {}) as Record<string, any>)) {
    rawFdnParams[k] = v && typeof v === 'object' && 'value' in v ? v.value : v;
  }

  const layout = resolveStereoFdnLayout(rawFdnParams, sampleRate, candidate.memoryProfile);
  const absDesign = designFdnAbsorption(layout.effectiveDelaysSamples, sampleRate, {
    mode: layout.absorptionMode,
    topology: layout.absorptionTopology,
    rt60Sec: layout.rt60Sec,
    hfDecayRatio: layout.hfDecayRatio,
    lfDecayRatio: layout.lfDecayRatio,
    lfCrossoverHz: layout.lfCrossoverHz,
    hfCrossoverHz: layout.hfCrossoverHz,
  });
  const stab = analyzeAbsorptionStability(layout.matrixA, absDesign);
  const modPlan = layout.modulationPlan;

  const unboundLtvStab = classifyLtvStability({
    isModulationActive: modPlan.enabled,
    isExperimentalInterpolator: modPlan.isExperimental,
    staticStabilityClass: stab.stabilityClass,
    staticLoopBound: stab.sufficientDissipationBound,
    maxDelayVelocitySamplesPerSample: modPlan.estimatedPeakVelocity,
    rt60Sec: absDesign.spec.rt60Sec,
    empiricallyStressQualified: false,
  });

  let runningOff = 0;
  const contiguousOffsetsSamples: number[] = [];
  for (const cap of layout.capacitiesSamples) {
    contiguousOffsetsSamples.push(runningOff);
    runningOff += cap;
  }

  const inputDiffuser = extractDiffuserConfig(inDiffNode, sampleRate);
  const outputDiffuser = extractDiffuserConfig(outDiffNode, sampleRate);

  const usesSineLut = modPlan.enabled && (modPlan.mode === 'sine' || modPlan.mode === 'multiRateSine');

  const baseConfig: Omit<EffectiveSignatureConfig, 'effectiveConfigDigest'> = {
    schemaVersion: REFERENCE_PACKAGE_SCHEMA_VERSION,
    candidateId: candidate.id,
    candidateVersion: candidate.version,
    candidateName: candidate.name,
    compilerVersion: GRAPH_COMPILER_VERSION,
    executorVersion: GRAPH_EXECUTOR_VERSION,
    irSchemaVersion: String(GRAPH_IR_SCHEMA_VERSION),
    sampleRate,
    referenceBlockSize: blockSize,
    temporalSemantics: candidate.temporalSemantics,
    memoryProfile: candidate.memoryProfile,
    inputChannels: 2,
    outputChannels: 2,
    nodeExecutionOrder: comp.ir.operations.map((op) => `${op.nodeId} (${op.nodeType})`),
    inputDiffuser,
    outputDiffuser,
    fdn: {
      nodeId: fdnNode.id,
      dimension: layout.dimension,
      matrixFamily: layout.matrixFamily,
      hasHadamardFastPath: layout.matrixFamily === 'hadamard',
      injectionFamily: layout.injectionFamily,
      extractionFamily: layout.extractionFamily,
      coupling: layout.coupling,
      extractionTapPosition: layout.extractionTapPosition,
      nominalDelaysSamples: [...layout.effectiveDelaysSamples],
      capacitiesSamples: [...layout.capacitiesSamples],
      guardSamplesPerLine: [...modPlan.guardSamplesPerLine],
      headroomSamplesPerLine: [...modPlan.headroomSamplesPerLine],
      contiguousOffsetsSamples,
      monoDelayBytes: layout.monoDelayBytes,
      dryMix: getNumericParam(fdnNode, 'dryMix', 0),
      wetMix: getNumericParam(fdnNode, 'wetMix', 1),
      seed: getNumericParam(fdnNode, 'seed', 3308),
      signConvention: 'Row-major A[r*N+c], B[r*2+ch], C[ch*N+c], D[outCh*2+inCh]; Hadamard scale = 1/sqrt(N) = 0.5 for N=4',
      matrixA: { rows: layout.matrixA.rows, cols: layout.matrixA.cols, values: [...layout.matrixA.values] },
      matrixB: { rows: layout.matrixB.rows, cols: layout.matrixB.cols, values: [...layout.matrixB.values] },
      matrixC: { rows: layout.matrixC.rows, cols: layout.matrixC.cols, values: [...layout.matrixC.values] },
      matrixD: { rows: layout.matrixD.rows, cols: layout.matrixD.cols, values: [...layout.matrixD.values] },
      sigmaMaxAEstimate: stab.sigmaMaxA,
      sigmaMaxAUpperBound: stab.sigmaMaxAUpperBound,
      sigmaMaxBoundMethod: stab.sigmaMaxBoundMethod,
      orthogonalityErrorFrobenius: Number(stab.matrixADiagnostics.orthogonalityErrorFrob.toExponential(4)),
      freezeEligibility: stab.freezeEligibility,
      freezeOperatorClass: stab.freezeOperatorClass ?? 'LOSSLESS_UNITARY',
      absorption: {
        mode: absDesign.spec.mode,
        topology: absDesign.spec.topology,
        rt60Sec: absDesign.spec.rt60Sec,
        lfDecayRatio: absDesign.spec.lfDecayRatio,
        hfDecayRatio: absDesign.spec.hfDecayRatio,
        lfCrossoverHz: absDesign.spec.lfCrossoverHz,
        hfCrossoverHz: absDesign.spec.hfCrossoverHz,
        stabilityClass: stab.stabilityClass,
        ltvStabilityClass: unboundLtvStab.classification,
        staticLoopBound: stab.sufficientDissipationBound,
        maxPoleRadius: stab.maxPoleRadius,
        lines: absDesign.lines.map((l) => ({
          lineIndex: l.lineIndex,
          effectiveDelaySamples: l.effectiveDelaySamples,
          broadbandGain: Number(l.broadbandGain.toPrecision(12)),
          targetGainDc: Number(l.targetGainDc.toPrecision(12)),
          targetGainMid: Number(l.targetGainMid.toPrecision(12)),
          targetGainNyq: Number(l.targetGainNyq.toPrecision(12)),
          sectionCount: l.sectionCount,
          sec1: {
            b0: Number(l.sec1.b0.toPrecision(12)),
            b1: Number(l.sec1.b1.toPrecision(12)),
            b2: Number(l.sec1.b2.toPrecision(12)),
            a1: Number(l.sec1.a1.toPrecision(12)),
            a2: Number(l.sec1.a2.toPrecision(12)),
          },
          sec2: {
            b0: Number(l.sec2.b0.toPrecision(12)),
            b1: Number(l.sec2.b1.toPrecision(12)),
            b2: Number(l.sec2.b2.toPrecision(12)),
            a1: Number(l.sec2.a1.toPrecision(12)),
            a2: Number(l.sec2.a2.toPrecision(12)),
          },
          maxPoleRadius: Number(l.maxPoleRadius.toPrecision(10)),
          float32GainErrorDb: Number(l.float32GainErrorDb.toFixed(6)),
        })),
      },
      modulation: {
        enabled: modPlan.enabled,
        isStaticBitExact: modPlan.isStaticBitExact,
        mode: modPlan.mode,
        interpolation: modPlan.interpolation,
        phaseMode: modPlan.phaseMode,
        smoothRandomCurve: modPlan.smoothRandomCurve,
        safetyPolicy: modPlan.safetyPolicy,
        lineMask: getNumericParam(fdnNode, 'modLineMask', (1 << layout.dimension) - 1),
        activeLineCount: modPlan.activeLineCount,
        maxDepthMs: modPlan.maxDepthMs,
        estimatedPeakPitchCents: modPlan.estimatedPeakPitchCents,
        estimatedPeakVelocity: modPlan.estimatedPeakVelocity,
        freezePolicy: modPlan.freezePolicy,
        prngAlgorithm: 'XorShift32 (seed derived via SplitMix-style line hash, strictly deterministic)',
        lutSpec: {
          used: usesSineLut,
          size: SINE_LUT_SIZE,
          sharedTableBytesF64: usesSineLut ? SINE_LUT_SHARED_BYTES : 0,
          recommendedCppFlashLutIntervals: 512,
          recommendedCppPhaseType: 'uint32_t_Q32',
        },
        lines: modPlan.lines.map((l, idx) => ({
          lineIndex: l.lineIndex,
          active: l.active,
          depthMs: l.depthMs,
          depthSamples: Number(l.depthSamples.toFixed(6)),
          rateHz: Number(l.rateHz.toFixed(6)),
          initialPhaseNorm: Number(l.initialPhaseNorm.toFixed(8)),
          seed: l.seed,
          minInstantDelaySamples: modPlan.minInstantDelaysSamples[idx],
          maxInstantDelaySamples: modPlan.maxInstantDelaysSamples[idx],
        })),
      },
    },
    outputStage: {
      nodeId: outNode?.id ?? 'out',
      masterGain: getNumericParam(outNode, 'masterGain', 0.9),
      limiterEnabled: getNumericParam(outNode, 'limiter', 0) >= 0.5,
    },
    smoothingPolicy: {
      defaultTauMs: 12.0,
      absorptionSmoothTauMs: 12.0,
      absorptionUpdateStrideSamples: 32,
      modulationDepthSmoothTauMs: 10.0,
      modulationDepthFreezeRampNote:
        'One-pole per-sample smoothing (tau = 10.0 ms) toward 0 on freeze request; lossless unity feedback activates only once max(modDepthCurr) < 1e-4 samples.',
    },
    catmullRomSpec: {
      equation: 'y = y0 + 0.5 * mu * ((y1 - ym1) + mu * (2*ym1 - 5*y0 + 4*y1 - y2 + mu * (3*(y0 - y1) + y2 - ym1)))',
      stencil:
        'd0 = floor(dInst), mu = dInst - d0; ym1 = buf[wrap(ptr - (d0 - 1))], y0 = buf[wrap(ptr - d0)], y1 = buf[wrap(ptr - (d0 + 1))], y2 = buf[wrap(ptr - (d0 + 2))]',
      fractionalConvention:
        'mu = dInst - floor(dInst) in [0, 1); interpolates between delay d0 (y0) and d0+1 (y1) using neighbors d0-1 (ym1) and d0+2 (y2).',
      wraparoundRule:
        'For any index idx = ptr - offset: if idx < 0 -> idx += capacity; if idx >= capacity -> idx -= capacity (all offsets strictly within [1, capacity - 1]).',
      guardSamples: 2,
      minCausalDelaySamples: 2,
      maxDelayRule: 'capacitySamples - 3.0 (clamped to min(m_i + maxExcursion, cap - 3))',
      exactIntegerPath: 'When mu === 0, returns y0 = buf[wrap(ptr - d0)] directly without cubic polynomial evaluation.',
      zeroDepthOrInactiveBehavior:
        'When modLineActive[i] === 0 OR modDepthCurr[i] === 0, modulator does NOT advance and line reads exact static integer delay m_i: buf[wrap(ptr - m_i)].',
    },
    oscillatorSpec: {
      waveform: 'Pure sine via 4096-interval (4097-entry) Float64 LUT with linear interpolation',
      lutSize: SINE_LUT_SIZE,
      lutLength: SINE_LUT_SIZE + 1,
      generationFormula: 'LUT[k] = sin((2 * PI * k) / 4096) for k = 0..4095; LUT[4096] = 0.0 (sentinel)',
      linearLookupFormula:
        'idxF = phaseNorm * 4096; idx = floor(idxF) & 4095; frac = idxF - idx; y = LUT[idx] + frac * (LUT[idx + 1] - LUT[idx])',
      phaseIncrementFormula: 'phaseInc[i] = rateHz[i] / sampleRate',
      phaseWrapRule:
        'next = p + phaseInc[i]; if (next >= 1.0) next -= Math.floor(next); else if (next < 0) next -= Math.floor(next)',
      advanceOrder:
        'Evaluate LUT at current phase p (READ BEFORE ADVANCE), then store wrapped next phase p + phaseInc[i] for sample n+1.',
      resetBehavior:
        'reset() and panic() restore modPhase[i] = initialPhaseNorm[i] and modPrngState[i] = seed[i] identically to prepare().',
    },
    stabilityEvidenceBinding: {
      evidenceBound: false,
      requiredEffectiveConfigDigest: '',
      requiredExecutorVersion: GRAPH_EXECUTOR_VERSION,
      requiredSampleRate: sampleRate,
      providedReportPath: null,
      providedEffectiveConfigDigest: null,
      bindingReason: 'No verified empirical stress report bound; LTV classification uses conservative unbound bound.',
    },
    precisionPolicy: {
      delayBufferStorage: 'Float32',
      jsReferenceAccumulator: 'Float64',
      filterStateStorage: 'Float64_in_JS_Float32_ready_TDF2',
      plannedCppTarget: 'Float32_storage_Float32_or_Float64_filters_Q32_phase',
    },
    numericalGuards: {
      overflowLimit: 1e4,
      nonFiniteRecoveryPolicy: 'Zeroes node state & increments nonFiniteCount/overflowCount/faults (qualification REJECTS any run with recovery > 0)',
      minCausalCubicDelaySamples: 2.0,
      freezeLosslessEps: 1e-6,
    },
    exactProcessingOrder: {
      staticPath: [
        '1. Input diffuser (in_diff): 3-stage stereo Schroeder all-pass chain (L/R independent delays)',
        '2. stereoFdn READ_STATE: read static integer delayed sample u_i = buf[off_i + wrap(ptr_i - m_i)] for i=0..N-1',
        '3. stereoFdn PRE_ABSORPTION_TAP extraction: wetL = sum_i C[0,i]*u_i, wetR = sum_i C[1,i]*u_i (when absorptionModeIndex >= 1)',
        '4. stereoFdn COMPUTE: add dryMix * (D * x_in) to wetMix * (wetL, wetR)',
        '5. stereoFdn WRITE_STATE: apply per-line 2-section cascaded DF2T SOS absorption H_i(z) to u_i -> f_i',
        '6. stereoFdn WRITE_STATE: apply orthogonal feedback matrix A * f (Hadamard butterfly fast path * 0.5 for N=4) -> aOut_i',
        '7. stereoFdn WRITE_STATE: inject stereo input B * x_in -> write s_i = aOut_i + B[i,0]*xL + B[i,1]*xR into buf[off_i + ptr_i]; advance ptr_i',
        '8. Output diffuser (out_diff): 2-stage stereo Schroeder all-pass chain',
        '9. Output stage (audioOut): multiply by masterGain (limiter = OFF in reference/analysis mode)',
      ],
      modulatedPath: [
        '1. Input diffuser (in_diff): 3-stage stereo Schroeder all-pass chain',
        '2. stereoFdn READ_STATE: smooth per-line modDepthCurr[i] toward target (tau = 10.0 ms, or 0 if freeze requested)',
        '3. stereoFdn READ_STATE: if absSmoothingActive == 1, smooth gammaMid/hfRatio/lfRatio/lfHz/hfHz (tau = 12.0 ms) and recompute SOS coefficients every 32 samples (or upon convergence)',
        '4. stereoFdn READ_STATE: for each active line i (modLineMask bit i == 1 & modDepthCurr[i] > 0): evaluate LUT sine at current phase p then advance p += phaseInc[i] (mod 1), clamp dInst = m_i + q_i * modDepthCurr[i] within [minD_i, maxD_i], read causal Catmull-Rom cubic sample u_i (inactive lines read static integer delay m_i)',
        '5. stereoFdn PRE_ABSORPTION_TAP extraction: wetL = sum_i C[0,i]*u_i, wetR = sum_i C[1,i]*u_i',
        '6. stereoFdn COMPUTE: combine dryMix * (D * x_in) + wetMix * (wetL, wetR)',
        '7. stereoFdn WRITE_STATE: apply per-line cascaded DF2T SOS absorption H_i(z) to u_i -> f_i',
        '8. stereoFdn WRITE_STATE: apply Hadamard butterfly A * f -> aOut_i; add stereo injection B * x_in; write Math.fround(s_i) to buf[off_i + ptr_i] and advance ptr_i',
        '9. Output diffuser (out_diff) -> audioOut (masterGain)',
      ],
      freezePath: [
        '1. Runtime guard verifies freezeEligibility === FREEZE_SUPPORTED (sigma_max_UB <= 1 + 1e-6) and modFreezePolicy === STATIC_SAFE_FREEZE',
        '2. On freeze=1: target modulation depth ramps smoothly to 0 via depthAlpha (tau = 10.0 ms) while absorption stays active (modFreezeRampingToStatic = 1)',
        '3. Once max(modDepthCurr) < 1e-4: effectiveFreeze activates, modulation snaps to 0 (static integer read), absorption H_i(z) is bypassed (f_i = rawDelayed[i]), and stereo input injection is muted',
        '4. On freeze=0: absorption & input injection resume immediately and modulation depth ramps smoothly back to target',
      ],
      bypassPath: [
        '1. Node bypass or mix=0 passes dry stereo input directly without advancing wet tail into output (wetMix=0, dryMix=1)',
      ],
      resetPath: [
        '1. Zero all delay buffers, write pointers, DF2T filter states (z1, z2), and modulator depth ramp states',
        '2. Restore deterministic initial oscillator phases (initialPhaseNorm) and PRNG seeds (lineSeed) identically to prepare()',
      ],
      parameterUpdatePath: [
        '1. Validate finite range and causality assumptions BEFORE mutating state',
        '2. Run O(1) runtime safety guard (freezeEligibility, headroom check, staticLoopBound margin)',
        '3. If rejected: return applied=false and preserve prior valid targets/coefficients untouched',
        '4. If accepted: update target parameter; RT60/ratio changes smooth dissipation rate gamma = 3/RT60 (tau = 12.0 ms) and recompute SOS coefficients every 32 samples',
      ],
    },
  };

  const effectiveConfigDigest = computeDeterministicDigestHex(
    canonicalStringify(stripEvidenceFieldsForDigest(baseConfig)),
  );

  // Evidence-based LTV stability classification: NEVER auto-qualifies and NEVER inherits across mutated digests!
  const ev = options.stressEvidence ?? null;
  let evidenceBound = false;
  let bindingReason = 'No verified empirical stress report provided; LTV classification stays conservative.';
  if (ev) {
    if (!ev.passed) {
      bindingReason = `Provided stress report (${ev.reportPath}) did not pass.`;
    } else if (ev.effectiveConfigDigest !== effectiveConfigDigest) {
      bindingReason = `Rejected inheritance: evidence digest ${ev.effectiveConfigDigest} does not match compiled config digest ${effectiveConfigDigest}.`;
    } else if (ev.executorVersion !== GRAPH_EXECUTOR_VERSION) {
      bindingReason = `Rejected inheritance: evidence executorVersion ${ev.executorVersion} does not match ${GRAPH_EXECUTOR_VERSION}.`;
    } else if (ev.sampleRate !== sampleRate) {
      bindingReason = `Rejected inheritance: evidence sampleRate ${ev.sampleRate} does not match ${sampleRate}.`;
    } else {
      evidenceBound = true;
      bindingReason = `Verified stress evidence bound from ${ev.reportPath} for exact config digest ${effectiveConfigDigest}.`;
    }
  }

  const finalLtvStab = classifyLtvStability({
    isModulationActive: modPlan.enabled,
    isExperimentalInterpolator: modPlan.isExperimental,
    staticStabilityClass: stab.stabilityClass,
    staticLoopBound: stab.sufficientDissipationBound,
    maxDelayVelocitySamplesPerSample: modPlan.estimatedPeakVelocity,
    rt60Sec: absDesign.spec.rt60Sec,
    empiricallyStressQualified: evidenceBound,
  });

  baseConfig.fdn.absorption.ltvStabilityClass = finalLtvStab.classification;
  baseConfig.stabilityEvidenceBinding = {
    evidenceBound,
    requiredEffectiveConfigDigest: effectiveConfigDigest,
    requiredExecutorVersion: GRAPH_EXECUTOR_VERSION,
    requiredSampleRate: sampleRate,
    providedReportPath: ev ? ev.reportPath : null,
    providedEffectiveConfigDigest: ev ? ev.effectiveConfigDigest : null,
    bindingReason,
  };

  return {
    effectiveConfig: {
      ...baseConfig,
      effectiveConfigDigest,
    },
    graphIr: comp.ir,
    executorMemoryStats: {
      delayBufferBytes: memStats.delayBufferBytes,
      totalTypedArrayBytes: memStats.totalTypedArrayBytes,
      stateBytes: Math.max(0, memStats.totalTypedArrayBytes - memStats.delayBufferBytes),
    },
  };
}

function hashStereoFloat32(l: Float32Array, r: Float32Array): string {
  // Quantize to 1e-6 precision deterministic string chunks for platform-safe JS/C++ hash matching
  let acc = '';
  const step = Math.max(1, Math.floor(l.length / 512));
  for (let i = 0; i < l.length; i += step) {
    acc += `${Math.round(l[i] * 1e6)},${Math.round(r[i] * 1e6)};`;
  }
  // Always include first 32 and last 16 samples verbatim for strict onset & tail verification
  for (let i = 0; i < Math.min(32, l.length); i++) {
    acc += `H${i}:${Math.round(l[i] * 1e7)},${Math.round(r[i] * 1e7)};`;
  }
  for (let i = Math.max(0, l.length - 16); i < l.length; i++) {
    acc += `T${i}:${Math.round(l[i] * 1e7)},${Math.round(r[i] * 1e7)};`;
  }
  return computeDeterministicDigestHex(acc);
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

/**
 * AUXILIARY_STANDALONE_FDN_MODEL_ONLY:
 * Standalone FDN-core model retained solely for educational cross-check against real
 * `CausalExecutor` Reference Trace snapshots (`traces/*.trace.json`), which are the
 * sole authoritative C++ port reference.
 */
export function computeInternalFdnCheckpoints(
  cfg: EffectiveSignatureConfig,
  checkpointSamples: number[],
): InternalStateCheckpoint[] {
  const dim = cfg.fdn.dimension;
  const maxSample = Math.max(...checkpointSamples) + 1;
  const caps = cfg.fdn.capacitiesSamples;
  const delays = cfg.fdn.nominalDelaysSamples;
  const bufs = caps.map((c) => new Float32Array(c));
  const ptrs = new Int32Array(dim);
  const phases = new Float64Array(cfg.fdn.modulation.lines.map((l) => l.initialPhaseNorm));
  const phaseIncs = new Float64Array(cfg.fdn.modulation.lines.map((l) => l.rateHz / cfg.sampleRate));
  const z1_1 = new Float64Array(dim);
  const z2_1 = new Float64Array(dim);
  const z1_2 = new Float64Array(dim);
  const z2_2 = new Float64Array(dim);

  const wanted = new Set(checkpointSamples);
  const checkpoints: InternalStateCheckpoint[] = [];

  for (let n = 0; n < maxSample; n++) {
    const xL = n === 0 ? 1.0 : 0.0;
    const xR = n === 0 ? 1.0 : 0.0;

    const instDelays: number[] = [];
    const delayed: number[] = [];
    const absorbed: number[] = [];
    const modPhasesSnap: number[] = [];

    for (let i = 0; i < dim; i++) {
      const lineMod = cfg.fdn.modulation.lines[i];
      const cap = caps[i];
      const p = ptrs[i];
      modPhasesSnap.push(Number(phases[i].toFixed(8)));

      let u: number;
      let dInst = delays[i];
      if (cfg.fdn.modulation.enabled && lineMod.active && lineMod.depthSamples > 0) {
        const q = lookupSineNormPhase(phases[i]);
        phases[i] += phaseIncs[i];
        if (phases[i] >= 1) phases[i] -= Math.floor(phases[i]);
        dInst = Math.max(
          lineMod.minInstantDelaySamples,
          Math.min(lineMod.maxInstantDelaySamples, delays[i] + q * lineMod.depthSamples),
        );
        const iDelay = Math.floor(dInst);
        const frac = dInst - iDelay;
        const wrap = (idx: number) => {
          let r = idx % cap;
          if (r < 0) r += cap;
          return r;
        };
        const y_m1 = bufs[i][wrap(p - iDelay + 1)];
        const y_0 = bufs[i][wrap(p - iDelay)];
        const y_1 = bufs[i][wrap(p - iDelay - 1)];
        const y_2 = bufs[i][wrap(p - iDelay - 2)];
        const c0 = y_0;
        const c1 = 0.5 * (y_1 - y_m1);
        const c2 = y_m1 - 2.5 * y_0 + 2.0 * y_1 - 0.5 * y_2;
        const c3 = 0.5 * (y_2 - y_m1) + 1.5 * (y_0 - y_1);
        u = ((c3 * frac + c2) * frac + c1) * frac + c0;
      } else {
        let rIdx = p - delays[i];
        if (rIdx < 0) rIdx += cap;
        u = bufs[i][rIdx];
      }
      instDelays.push(Number(dInst.toFixed(6)));
      delayed.push(Number(u.toPrecision(8)));

      // Apply 2-section cascaded DF2T SOS
      const absL = cfg.fdn.absorption.lines[i];
      const y1 = absL.sec1.b0 * u + z1_1[i];
      z1_1[i] = absL.sec1.b1 * u - absL.sec1.a1 * y1 + z2_1[i];
      z2_1[i] = absL.sec1.b2 * u - absL.sec1.a2 * y1;
      const y2 = absL.sec2.b0 * y1 + z1_2[i];
      z1_2[i] = absL.sec2.b1 * y1 - absL.sec2.a1 * y2 + z2_2[i];
      z2_2[i] = absL.sec2.b2 * y1 - absL.sec2.a2 * y2;
      absorbed.push(Number(y2.toPrecision(8)));
    }

    // PRE_ABSORPTION_TAP extraction
    let wetL = 0;
    let wetR = 0;
    for (let i = 0; i < dim; i++) {
      wetL += cfg.fdn.matrixC.values[i] * delayed[i];
      wetR += cfg.fdn.matrixC.values[dim + i] * delayed[i];
    }

    // Matrix A * absorbed
    const aOut = new Array<number>(dim).fill(0);
    for (let r = 0; r < dim; r++) {
      let s = 0;
      for (let c = 0; c < dim; c++) s += cfg.fdn.matrixA.values[r * dim + c] * absorbed[c];
      aOut[r] = Number(s.toPrecision(8));
    }

    if (wanted.has(n)) {
      checkpoints.push({
        sampleIndex: n,
        inputL: xL,
        inputR: xR,
        outputL: Number(wetL.toPrecision(8)),
        outputR: Number(wetR.toPrecision(8)),
        fdnInstantDelaysSamples: instDelays,
        fdnModPhasesNorm: modPhasesSnap,
        fdnWritePtrs: Array.from(ptrs),
        fdnDelayedSamples: delayed,
        fdnAbsorbedSamples: absorbed,
        fdnMatrixOutSamples: aOut,
      });
    }

    for (let i = 0; i < dim; i++) {
      const inj = cfg.fdn.matrixB.values[i * 2] * xL + cfg.fdn.matrixB.values[i * 2 + 1] * xR;
      bufs[i][ptrs[i]] = aOut[i] + inj;
      ptrs[i] = (ptrs[i] + 1) % caps[i];
    }
  }
  return checkpoints;
}

/**
 * Simulates a Float32-accumulator FDN core vs Float64-accumulator FDN core on impulse & noise
 * to quantify Float32 C++/MCU readiness with pre-declared tolerances (M3.5.54 & M3.5.57).
 */
export function runFloat32CoreParityCheck(cfg: EffectiveSignatureConfig): Float32PrecisionComparison[] {
  const runCore = (useF32: boolean, kind: 'impulse' | 'noise', len: number) => {
    const f = (v: number) => (useF32 ? Math.fround(v) : v);
    const dim = cfg.fdn.dimension;
    const caps = cfg.fdn.capacitiesSamples;
    const delays = cfg.fdn.nominalDelaysSamples;
    const bufs = caps.map((c) => new Float32Array(c));
    const ptrs = new Int32Array(dim);
    const phases = new Float64Array(cfg.fdn.modulation.lines.map((l) => l.initialPhaseNorm));
    const phaseIncs = new Float64Array(cfg.fdn.modulation.lines.map((l) => l.rateHz / cfg.sampleRate));
    const z1_1 = new Float64Array(dim);
    const z2_1 = new Float64Array(dim);
    const z1_2 = new Float64Array(dim);
    const z2_2 = new Float64Array(dim);
    const prng = makeFixturePrng(3557);
    const outL = new Float32Array(len);
    const outR = new Float32Array(len);

    for (let n = 0; n < len; n++) {
      const xL = kind === 'impulse' ? (n === 0 ? 1 : 0) : n < 4800 ? prng() * 0.2 : 0;
      const xR = kind === 'impulse' ? (n === 0 ? 1 : 0) : n < 4800 ? prng() * 0.2 : 0;

      const delayed = new Array<number>(dim);
      const absorbed = new Array<number>(dim);
      for (let i = 0; i < dim; i++) {
        const lineMod = cfg.fdn.modulation.lines[i];
        const cap = caps[i];
        const p = ptrs[i];
        let u: number;
        if (cfg.fdn.modulation.enabled && lineMod.active && lineMod.depthSamples > 0) {
          const q = f(lookupSineNormPhase(phases[i]));
          phases[i] += phaseIncs[i];
          if (phases[i] >= 1) phases[i] -= Math.floor(phases[i]);
          const dInst = Math.max(
            lineMod.minInstantDelaySamples,
            Math.min(lineMod.maxInstantDelaySamples, delays[i] + q * lineMod.depthSamples),
          );
          const iDelay = Math.floor(dInst);
          const frac = f(dInst - iDelay);
          const wrap = (idx: number) => {
            let r = idx % cap;
            if (r < 0) r += cap;
            return r;
          };
          const y_m1 = bufs[i][wrap(p - iDelay + 1)];
          const y_0 = bufs[i][wrap(p - iDelay)];
          const y_1 = bufs[i][wrap(p - iDelay - 1)];
          const y_2 = bufs[i][wrap(p - iDelay - 2)];
          const c0 = y_0;
          const c1 = f(0.5 * f(y_1 - y_m1));
          const c2 = f(f(y_m1 - f(2.5 * y_0)) + f(f(2.0 * y_1) - f(0.5 * y_2)));
          const c3 = f(f(0.5 * f(y_2 - y_m1)) + f(1.5 * f(y_0 - y_1)));
          u = f(f(f(f(c3 * frac) + c2) * frac + c1) * frac + c0);
        } else {
          let rIdx = p - delays[i];
          if (rIdx < 0) rIdx += cap;
          u = bufs[i][rIdx];
        }
        delayed[i] = u;
        const absL = cfg.fdn.absorption.lines[i];
        const b0_1 = f(absL.sec1.b0), b1_1 = f(absL.sec1.b1), b2_1 = f(absL.sec1.b2), a1_1 = f(absL.sec1.a1), a2_1 = f(absL.sec1.a2);
        const y1 = f(f(b0_1 * u) + f(z1_1[i]));
        z1_1[i] = f(f(f(b1_1 * u) - f(a1_1 * y1)) + f(z2_1[i]));
        z2_1[i] = f(f(b2_1 * u) - f(a2_1 * y1));

        const b0_2 = f(absL.sec2.b0), b1_2 = f(absL.sec2.b1), b2_2 = f(absL.sec2.b2), a1_2 = f(absL.sec2.a1), a2_2 = f(absL.sec2.a2);
        const y2 = f(f(b0_2 * y1) + f(z1_2[i]));
        z1_2[i] = f(f(f(b1_2 * y1) - f(a1_2 * y2)) + f(z2_2[i]));
        z2_2[i] = f(f(b2_2 * y1) - f(a2_2 * y2));
        absorbed[i] = y2;
      }

      let wL = 0;
      let wR = 0;
      for (let i = 0; i < dim; i++) {
        wL = f(wL + f(f(cfg.fdn.matrixC.values[i]) * delayed[i]));
        wR = f(wR + f(f(cfg.fdn.matrixC.values[dim + i]) * delayed[i]));
      }
      outL[n] = wL;
      outR[n] = wR;

      for (let r = 0; r < dim; r++) {
        let s = 0;
        for (let c = 0; c < dim; c++) s = f(s + f(f(cfg.fdn.matrixA.values[r * dim + c]) * absorbed[c]));
        const inj = f(f(f(cfg.fdn.matrixB.values[r * 2]) * xL) + f(f(cfg.fdn.matrixB.values[r * 2 + 1]) * xR));
        bufs[r][ptrs[r]] = f(s + inj);
        ptrs[r] = (ptrs[r] + 1) % caps[r];
      }
    }
    return { outL, outR };
  };

  const cases: Array<{ fixtureId: string; kind: 'impulse' | 'noise'; len: number }> = [
    { fixtureId: 'F04_center_impulse_fdn_core', kind: 'impulse', len: 48000 },
    { fixtureId: 'F06_seeded_noise_fdn_core', kind: 'noise', len: 48000 },
  ];

  const tolerances = {
    maxAbsErrorLimit: 1e-4,
    rmsErrorLimit: 2e-5,
    minSnrDb: 75.0,
    minCorrelation: 0.99999,
    maxEnergyDeviationDb: 0.05,
  };

  return cases.map((c) => {
    const ref = runCore(false, c.kind, c.len);
    const f32 = runCore(true, c.kind, c.len);
    let maxAbs = 0;
    let errSq = 0;
    let refSq = 0;
    let f32Sq = 0;
    let dot = 0;
    let onsetRef = -1;
    let onsetF32 = -1;
    for (let i = 0; i < c.len; i++) {
      const dl = ref.outL[i] - f32.outL[i];
      const dr = ref.outR[i] - f32.outR[i];
      const m = Math.max(Math.abs(dl), Math.abs(dr));
      if (m > maxAbs) maxAbs = m;
      errSq += 0.5 * (dl * dl + dr * dr);
      refSq += 0.5 * (ref.outL[i] * ref.outL[i] + ref.outR[i] * ref.outR[i]);
      f32Sq += 0.5 * (f32.outL[i] * f32.outL[i] + f32.outR[i] * f32.outR[i]);
      dot += 0.5 * (ref.outL[i] * f32.outL[i] + ref.outR[i] * f32.outR[i]);
      if (onsetRef < 0 && Math.max(Math.abs(ref.outL[i]), Math.abs(ref.outR[i])) > 1e-5) onsetRef = i;
      if (onsetF32 < 0 && Math.max(Math.abs(f32.outL[i]), Math.abs(f32.outR[i])) > 1e-5) onsetF32 = i;
    }
    const rmsError = Math.sqrt(errSq / c.len);
    const snrDb = 10 * Math.log10(Math.max(1e-24, refSq) / Math.max(1e-24, errSq));
    const corr = dot / Math.max(1e-24, Math.sqrt(refSq * f32Sq));
    const energyDevDb = Math.abs(10 * Math.log10(Math.max(1e-24, f32Sq) / Math.max(1e-24, refSq)));
    const passed =
      maxAbs <= tolerances.maxAbsErrorLimit &&
      rmsError <= tolerances.rmsErrorLimit &&
      snrDb >= tolerances.minSnrDb &&
      corr >= tolerances.minCorrelation &&
      onsetRef === onsetF32 &&
      energyDevDb <= tolerances.maxEnergyDeviationDb;

    return {
      fixtureId: c.fixtureId,
      tolerances,
      measured: {
        maxAbsError: Number(maxAbs.toExponential(4)),
        rmsError: Number(rmsError.toExponential(4)),
        snrDb: Number(snrDb.toFixed(2)),
        correlation: Number(corr.toFixed(8)),
        onsetParityExact: onsetRef === onsetF32,
        energyDeviationDb: Number(energyDevDb.toFixed(6)),
      },
      passed,
    };
  });
}

/**
 * Generates all 14 reproducible C++ reference fixtures (F01..F14) directly via CausalExecutor.
 */
export function generateSignatureFixtures(
  candidate: SignatureSeriesCandidate,
  effectiveConfig: EffectiveSignatureConfig,
  options: { sampleRate?: number; blockSize?: number; includeLongStress?: boolean } = {},
): ReferenceFixtureRecord[] {
  const sr = options.sampleRate ?? 48000;
  const blockSize = options.blockSize ?? 128;

  const comp = compileVisualGraph(candidate.nodes, candidate.edges, {}, {
    sampleRate: sr,
    memoryProfile: candidate.memoryProfile,
    temporalSemantics: candidate.temporalSemantics,
  });
  if (!comp.ok || !comp.ir) {
    throw new Error(`Cannot compile candidate "${candidate.id}" for fixtures.`);
  }
  const ir = comp.ir;

  const runFixture = (spec: {
    id: string;
    name: string;
    purpose: string;
    totalSamples: number;
    seed: number;
    fillBlock: (base: number, frames: number, inL: Float32Array, inR: Float32Array, prngL: () => number, prngR: () => number) => void;
    automation?: Array<{ atSample: number; nodeId: string; paramName: string; value: number }>;
    resetAtSample?: number;
    internalCheckpoints?: InternalStateCheckpoint[];
  }): ReferenceFixtureRecord => {
    const exec = createCausalExecutor();
    exec.prepare(ir, { enableParamSmoothing: true });
    const fullL = new Float32Array(spec.totalSamples);
    const fullR = new Float32Array(spec.totalSamples);
    const inL = new Float32Array(blockSize);
    const inR = new Float32Array(blockSize);
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);
    const prngL = makeFixturePrng(spec.seed);
    const prngR = makeFixturePrng(spec.seed + 997);
    const auto = [...(spec.automation ?? [])].sort((a, b) => a.atSample - b.atSample);
    let autoIdx = 0;

    for (let base = 0; base < spec.totalSamples; base += blockSize) {
      const frames = Math.min(blockSize, spec.totalSamples - base);
      if (spec.resetAtSample !== undefined && base === spec.resetAtSample) {
        exec.reset();
      }
      while (autoIdx < auto.length && auto[autoIdx].atSample <= base) {
        const ev = auto[autoIdx++];
        exec.updateParameter(ev.nodeId, ev.paramName, ev.value);
      }
      inL.fill(0);
      inR.fill(0);
      spec.fillBlock(base, frames, inL, inR, prngL, prngR);
      exec.processBlock(inL, inR, outL, outR, frames);
      fullL.set(outL.subarray(0, frames), base);
      fullR.set(outR.subarray(0, frames), base);
    }

    const diag = exec.getDiagnostics();
    exec.dispose();

    let peakL = 0;
    let peakR = 0;
    let sumSqL = 0;
    let sumSqR = 0;
    let onset: number | null = null;
    for (let i = 0; i < fullL.length; i++) {
      const aL = Math.abs(fullL[i]);
      const aR = Math.abs(fullR[i]);
      if (aL > peakL) peakL = aL;
      if (aR > peakR) peakR = aR;
      sumSqL += fullL[i] * fullL[i];
      sumSqR += fullR[i] * fullR[i];
      if (onset === null && Math.max(aL, aR) > 1e-6) onset = i;
    }

    const cpIndices = [0, 1, 16, 128, 512, 1024, 2048, 4096, Math.max(0, fullL.length - 1)]
      .filter((idx) => idx < fullL.length);
    const uniqueCp = Array.from(new Set(cpIndices)).sort((a, b) => a - b);

    return {
      id: spec.id,
      name: spec.name,
      purpose: spec.purpose,
      sampleRate: sr,
      blockSize,
      totalSamples: spec.totalSamples,
      seed: spec.seed,
      automationEvents: auto,
      outputDigestHex: hashStereoFloat32(fullL, fullR),
      peakL: Number(peakL.toFixed(7)),
      peakR: Number(peakR.toFixed(7)),
      rmsDbL: Number((10 * Math.log10(Math.max(1e-24, sumSqL / fullL.length))).toFixed(3)),
      rmsDbR: Number((10 * Math.log10(Math.max(1e-24, sumSqR / fullR.length))).toFixed(3)),
      totalEnergy: Number((0.5 * (sumSqL + sumSqR)).toFixed(6)),
      onsetSampleIndex: onset,
      nonFiniteCount: diag.nonFiniteCount,
      faultCount: diag.faults.length,
      sampleCheckpoints: uniqueCp.map((idx) => ({
        sampleIndex: idx,
        outL: Number(fullL[idx].toPrecision(8)),
        outR: Number(fullR[idx].toPrecision(8)),
      })),
      ...(spec.internalCheckpoints ? { internalCheckpoints: spec.internalCheckpoints } : {}),
    };
  };

  const fdnId = effectiveConfig.fdn.nodeId;
  const fixtures: ReferenceFixtureRecord[] = [
    runFixture({
      id: 'F01_silence',
      name: 'Silence (Idle State)',
      purpose: 'Verify exact zero rest state and absence of DC offset or self-oscillation.',
      totalSamples: 4096,
      seed: 101,
      fillBlock: () => {},
    }),
    runFixture({
      id: 'F02_left_impulse',
      name: 'Left Unit Impulse (LL/LR)',
      purpose: 'Capture left-to-left and left-to-right stereo cross-coupling response.',
      totalSamples: 24000,
      seed: 102,
      fillBlock: (base, frames, inL) => {
        if (base === 0 && frames > 0) inL[0] = 1.0;
      },
    }),
    runFixture({
      id: 'F03_right_impulse',
      name: 'Right Unit Impulse (RL/RR)',
      purpose: 'Capture right-to-left and right-to-right stereo cross-coupling response.',
      totalSamples: 24000,
      seed: 103,
      fillBlock: (base, frames, _inL, inR) => {
        if (base === 0 && frames > 0) inR[0] = 1.0;
      },
    }),
    runFixture({
      id: 'F04_center_impulse',
      name: 'Center Unit Impulse (Normalized Mono)',
      purpose: 'Primary stereo impulse response fixture with FDN internal state checkpoints.',
      totalSamples: 24000,
      seed: 104,
      fillBlock: (base, frames, inL, inR) => {
        if (base === 0 && frames > 0) {
          inL[0] = 1.0;
          inR[0] = 1.0;
        }
      },
      internalCheckpoints: computeInternalFdnCheckpoints(effectiveConfig, [0, 1, 32, 256, 512, 1024]),
    }),
    runFixture({
      id: 'F05_antiphase_impulse',
      name: 'Anti-Phase Impulse (+1 / -1)',
      purpose: 'Verify differential stereo handling and absence of destructive cancellation collapse.',
      totalSamples: 24000,
      seed: 105,
      fillBlock: (base, frames, inL, inR) => {
        if (base === 0 && frames > 0) {
          inL[0] = 1.0;
          inR[0] = -1.0;
        }
      },
    }),
    runFixture({
      id: 'F06_seeded_noise_burst',
      name: 'Seeded Noise Burst (100 ms)',
      purpose: 'Complex broadband excitation verifying echo density, absorption, and Float32 parity.',
      totalSamples: 24000,
      seed: 106,
      fillBlock: (base, frames, inL, inR, prngL, prngR) => {
        for (let i = 0; i < frames; i++) {
          if (base + i < 4800) {
            inL[i] = prngL() * 0.25;
            inR[i] = prngR() * 0.25;
          }
        }
      },
    }),
    runFixture({
      id: 'F07_multitone',
      name: 'Multitone Spectral Probe (5 Frequencies)',
      purpose: 'Verify 3-band shelving absorption and harmonic preservation.',
      totalSamples: 24000,
      seed: 107,
      fillBlock: (base, frames, inL, inR) => {
        const freqs = [137, 440, 1180, 3150, 7400];
        for (let i = 0; i < frames; i++) {
          const t = (base + i) / sr;
          let s = 0;
          for (const f of freqs) s += Math.sin(2 * Math.PI * f * t);
          const v = (s / freqs.length) * 0.25;
          inL[i] = v;
          inR[i] = v;
        }
      },
    }),
    runFixture({
      id: 'F08_sustained_sine',
      name: 'Sustained Sine (440 Hz)',
      purpose: 'Verify time-varying modulation sideband envelope on pitched tonal input.',
      totalSamples: 24000,
      seed: 108,
      fillBlock: (base, frames, inL, inR) => {
        for (let i = 0; i < frames; i++) {
          const v = Math.sin((2 * Math.PI * 440 * (base + i)) / sr) * 0.25;
          inL[i] = v;
          inR[i] = v;
        }
      },
    }),
    runFixture({
      id: 'F09_stereo_independent',
      name: 'Stereo Independent Input (330 Hz L / 495 Hz R)',
      purpose: 'Verify true stereo decorrelation and channel independence.',
      totalSamples: 24000,
      seed: 109,
      fillBlock: (base, frames, inL, inR) => {
        for (let i = 0; i < frames; i++) {
          const t = (base + i) / sr;
          inL[i] = Math.sin(2 * Math.PI * 330 * t) * 0.25;
          inR[i] = Math.sin(2 * Math.PI * 495 * t) * 0.25;
        }
      },
    }),
    runFixture({
      id: 'F10_decay_automation',
      name: 'Decay Automation (2.8s -> 5.0s -> 1.0s)',
      purpose: 'Verify smooth RT60 dissipation transitions preserving tail continuity without clicks.',
      totalSamples: 24000,
      seed: 110,
      fillBlock: (base, frames, inL, inR, prngL, prngR) => {
        for (let i = 0; i < frames; i++) {
          if (base + i < 2400) {
            inL[i] = prngL() * 0.25;
            inR[i] = prngR() * 0.25;
          }
        }
      },
      automation: [
        { atSample: 4096, nodeId: fdnId, paramName: 'rt60Sec', value: 5.0 },
        { atSample: 12288, nodeId: fdnId, paramName: 'rt60Sec', value: 1.0 },
      ],
    }),
    runFixture({
      id: 'F11_modulation_automation',
      name: 'Modulation Automation (Depth & Rate Ramp)',
      purpose: 'Verify phase-continuous rate changes and click-free depth changes within headroom.',
      totalSamples: 24000,
      seed: 111,
      fillBlock: (base, frames, inL, inR) => {
        for (let i = 0; i < frames; i++) {
          const v = Math.sin((2 * Math.PI * 440 * (base + i)) / sr) * 0.22;
          inL[i] = v;
          inR[i] = v;
        }
      },
      automation: [
        { atSample: 4096, nodeId: fdnId, paramName: 'modRateHz', value: 0.72 },
        { atSample: 8192, nodeId: fdnId, paramName: 'modDepthMs', value: 0.2 },
        { atSample: 16384, nodeId: fdnId, paramName: 'modDepthMs', value: 0.45 },
      ],
    }),
    runFixture({
      id: 'F12_reset_reproducibility',
      name: 'Reset Mid-Stream Reproducibility',
      purpose: 'Verify reset() restores exact deterministic zero state and initial modulator phases.',
      totalSamples: 16384,
      seed: 112,
      resetAtSample: 8192,
      fillBlock: (base, frames, inL, inR) => {
        if ((base === 0 || base === 8192) && frames > 0) {
          inL[0] = 1.0;
          inR[0] = 1.0;
        }
      },
    }),
    runFixture({
      id: 'F13_freeze_transition',
      name: 'Freeze Entry, Sustain & Release (STATIC_SAFE_FREEZE)',
      purpose: 'Verify smooth modulation ramp to 0, lossless hold, and clean return to decaying tail.',
      totalSamples: 32768,
      seed: 113,
      fillBlock: (base, frames, inL, inR, prngL, prngR) => {
        for (let i = 0; i < frames; i++) {
          if (base + i < 4096) {
            inL[i] = prngL() * 0.25;
            inR[i] = prngR() * 0.25;
          }
        }
      },
      automation: [
        { atSample: 6144, nodeId: fdnId, paramName: 'freeze', value: 1 },
        { atSample: 20480, nodeId: fdnId, paramName: 'freeze', value: 0 },
      ],
    }),
    runFixture({
      id: 'F14_long_stress',
      name: 'Extended Sustained Stress (Limiter OFF)',
      purpose: 'Verify bounded energy, zero faults, and zero non-finite output over sustained input.',
      totalSamples: options.includeLongStress ? sr * 10 : sr * 2,
      seed: 114,
      fillBlock: (base, frames, inL, inR, prngL, prngR) => {
        for (let i = 0; i < frames; i++) {
          inL[i] = prngL() * 0.18;
          inR[i] = prngR() * 0.18;
        }
      },
    }),
  ];

  return fixtures;
}

/**
 * Builds the complete self-contained Reference DSP Package for a Signature Series candidate.
 */
export function buildSignatureReferencePackage(
  candidate: SignatureSeriesCandidate,
  provenance: { gitMetadataAvailable: boolean; commitSha: string; branch: string | null },
  options: {
    sampleRate?: number;
    blockSize?: number;
    includeLongStress?: boolean;
    stressEvidence?: StabilityQualificationEvidence | null;
  } = {},
): SignatureReferencePackage {
  const sampleRate = options.sampleRate ?? 48000;
  const blockSize = options.blockSize ?? 128;

  const { effectiveConfig, graphIr, executorMemoryStats } = extractEffectiveSignatureConfig(candidate, {
    sampleRate,
    blockSize,
    stressEvidence: options.stressEvidence ?? null,
  });

  const fixtures = generateSignatureFixtures(candidate, effectiveConfig, {
    sampleRate,
    blockSize,
    includeLongStress: options.includeLongStress,
  });
  const float32PrecisionCheck = runFloat32CoreParityCheck(effectiveConfig);

  const rawFdnParams: Record<string, any> = {};
  const fdnNode = candidate.nodes.find((n) => n.type === 'stereoFdn');
  for (const [k, v] of Object.entries((fdnNode?.data?.params ?? {}) as Record<string, any>)) {
    rawFdnParams[k] = v && typeof v === 'object' && 'value' in v ? v.value : v;
  }
  const fdnLayout = resolveStereoFdnLayout(rawFdnParams, sampleRate, candidate.memoryProfile);
  const modRes = estimateModulationResources(fdnLayout.modulationPlan, candidate.memoryProfile);

  const delayLayout = {
    sampleRate,
    inputDiffuser: effectiveConfig.inputDiffuser,
    fdnLines: effectiveConfig.fdn.nominalDelaysSamples.map((m, i) => ({
      lineIndex: i,
      nominalDelaySamples: m,
      nominalDelayMs: Number(((m / sampleRate) * 1000).toFixed(4)),
      guardSamples: effectiveConfig.fdn.guardSamplesPerLine[i],
      headroomSamples: effectiveConfig.fdn.headroomSamplesPerLine[i],
      capacitySamples: effectiveConfig.fdn.capacitiesSamples[i],
      contiguousOffsetSamples: effectiveConfig.fdn.contiguousOffsetsSamples[i],
      delayBytesFloat32: effectiveConfig.fdn.capacitiesSamples[i] * 4,
    })),
    outputDiffuser: effectiveConfig.outputDiffuser,
    totalDelayRamBytes: executorMemoryStats.delayBufferBytes,
    totalDelayRamKiB: Number((executorMemoryStats.delayBufferBytes / 1024).toFixed(2)),
  };

  const matrices = {
    matrixA: effectiveConfig.fdn.matrixA,
    matrixB: effectiveConfig.fdn.matrixB,
    matrixC: effectiveConfig.fdn.matrixC,
    matrixD: effectiveConfig.fdn.matrixD,
    hasHadamardFastPath: effectiveConfig.fdn.hasHadamardFastPath,
    sigmaMaxAEstimate: effectiveConfig.fdn.sigmaMaxAEstimate,
    sigmaMaxAUpperBound: effectiveConfig.fdn.sigmaMaxAUpperBound,
    sigmaMaxBoundMethod: effectiveConfig.fdn.sigmaMaxBoundMethod,
    orthogonalityErrorFrobenius: effectiveConfig.fdn.orthogonalityErrorFrobenius,
    signConvention: effectiveConfig.fdn.signConvention,
  };

  const instanceKiB = Number((executorMemoryStats.totalTypedArrayBytes / 1024).toFixed(2));
  const resourceInventory: SignatureReferencePackage['resourceInventory'] = {
    sampleRate,
    referenceBlockSize: blockSize,
    delayRamBytes: executorMemoryStats.delayBufferBytes,
    delayRamKiB: Number((executorMemoryStats.delayBufferBytes / 1024).toFixed(2)),
    instanceTypedArrayBytes: executorMemoryStats.totalTypedArrayBytes,
    instanceTypedArrayKiB: instanceKiB,
    instanceStateAndCoeffBytes: executorMemoryStats.stateBytes + modRes.coefficientsBytes,
    sharedLutRamBytesJsF64: modRes.sharedLutRamBytes,
    sharedLutRamKiBJsF64: Number((modRes.sharedLutRamBytes / 1024).toFixed(2)),
    recommendedCppFlashLutBytesF32_512: effectiveConfig.fdn.modulation.lutSpec.used ? 513 * 4 : 0,
    scratchBytes: modRes.scratchBytes,
    audioIoBuffersBytes: modRes.audioIoBuffersBytes,
    estimatedStackBytes: modRes.estimatedStackBytes,
    peakTransitionBytes: modRes.peakTransitionBytes,
    analyticalModFlopsPerSample: modRes.opsPerSample.totalModulationFlops,
    embeddedProfiles: [
      {
        mcu: 'STM32H743',
        role: 'Primary initial C++ prototyping target (Cortex-M7 DP-FPU @ 480 MHz, 1 MiB RAM)',
        sramTargetBudgetKiB: 32,
        estimatedInstanceSramKiB: instanceKiB,
        flashRomLutBytes: effectiveConfig.fdn.modulation.lutSpec.used ? 513 * 4 : 0,
        siliconMeasured: false,
        notes: 'Fits comfortably inside DTCM SRAM (128 KiB); supports Float32 delay arena + optional Float64 filter states; hardware cycle profiling pending physical bring-up.',
      },
      {
        mcu: 'RP2350',
        role: 'Low-cost embedded / Signature Micro target (Dual Cortex-M33 FP32 @ 150 MHz, 520 KiB SRAM)',
        sramTargetBudgetKiB: 32,
        estimatedInstanceSramKiB: instanceKiB,
        flashRomLutBytes: effectiveConfig.fdn.modulation.lutSpec.used ? 513 * 4 : 0,
        siliconMeasured: false,
        notes: 'Use uint32_t Q32 phase accumulator + Flash Float32 512-interval sine LUT (2,052 B Flash, 0 B SRAM); silicon timing unmeasured.',
      },
      {
        mcu: 'ESP32-S3',
        role: 'Multi-effect chain participant (Dual Xtensa LX7 FP32 @ 240 MHz, 512 KiB SRAM)',
        sramTargetBudgetKiB: 32,
        estimatedInstanceSramKiB: instanceKiB,
        flashRomLutBytes: effectiveConfig.fdn.modulation.lutSpec.used ? 513 * 4 : 0,
        siliconMeasured: false,
        notes: 'Selective 2-line cubic modulation halves modulation FLOPs (~46 FLOPs/smp) leaving headroom for companion amp/delay/EQ modules; silicon timing unmeasured.',
      },
      {
        mcu: 'ESP32-P4',
        role: 'High-headroom audio/synth engine host (Dual RISC-V 400 MHz + PIE SIMD, 768 KiB HP SRAM)',
        sramTargetBudgetKiB: 32,
        estimatedInstanceSramKiB: instanceKiB,
        flashRomLutBytes: effectiveConfig.fdn.modulation.lutSpec.used ? 513 * 4 : 0,
        siliconMeasured: false,
        notes: 'Contiguous SoA delay arena aligns cleanly to RISC-V SIMD loads; silicon timing unmeasured.',
      },
    ],
  };

  const graph = { nodes: candidate.nodes, edges: candidate.edges };

  const manifest = {
    schemaVersion: REFERENCE_PACKAGE_SCHEMA_VERSION,
    packageId: `${candidate.id}@${candidate.version}`,
    candidateId: candidate.id,
    candidateVersion: candidate.version,
    generatedAtIso: new Date().toISOString(),
    provenance,
    compilerVersion: GRAPH_COMPILER_VERSION,
    executorVersion: GRAPH_EXECUTOR_VERSION,
    irSchemaVersion: String(GRAPH_IR_SCHEMA_VERSION),
    listeningStatus: candidate.listeningStatus,
    digests: {
      graphDigest: computeDeterministicDigestHex(canonicalStringify(graph)),
      graphIrDigest: computeDeterministicDigestHex(canonicalStringify(graphIr)),
      effectiveConfigDigest: effectiveConfig.effectiveConfigDigest,
      matricesDigest: computeDeterministicDigestHex(canonicalStringify(matrices)),
      absorptionDigest: computeDeterministicDigestHex(canonicalStringify(effectiveConfig.fdn.absorption)),
      modulationDigest: computeDeterministicDigestHex(canonicalStringify(effectiveConfig.fdn.modulation)),
      fixturesDigest: computeDeterministicDigestHex(canonicalStringify(fixtures)),
    },
  };

  return {
    manifest,
    graph,
    graphIr,
    effectiveConfig,
    matrices,
    delayLayout,
    absorption: effectiveConfig.fdn.absorption,
    modulation: effectiveConfig.fdn.modulation,
    parameterContract: {
      controls: COMMON_MUSICAL_CONTROL_CONTRACT,
      exposedControls: candidate.exposedControls,
      defaultValues: candidate.defaultMusicalControls,
      qualifiedDecayRangeSec: candidate.qualifiedDecayRangeSec,
    },
    resourceInventory,
    fixtures,
    float32PrecisionCheck,
  };
}

/**
 * Validates round-trip export -> import -> recompile -> fixture reproduction (M3.5.75).
 */
export function validateReferencePackageRoundTrip(
  pkg: SignatureReferencePackage,
  candidate: SignatureSeriesCandidate,
): {
  passed: boolean;
  checks: Record<string, boolean>;
  errors: string[];
} {
  const errors: string[] = [];
  // Exercise the serialized representation rather than recompiling the caller's
  // original graph. The registered candidate supplies identity/metadata only.
  const imported: SignatureReferencePackage = JSON.parse(JSON.stringify(pkg));
  const digest = (value: unknown) => computeDeterministicDigestHex(canonicalStringify(value));
  const { effectiveConfigDigest: embeddedDigest, ...configBody } = imported.effectiveConfig;
  const d = imported.manifest.digests;
  const packageIntegrityMatch =
    imported.manifest.schemaVersion === REFERENCE_PACKAGE_SCHEMA_VERSION &&
    imported.manifest.candidateId === candidate.id &&
    imported.manifest.candidateVersion === candidate.version &&
    d.graphDigest === digest(imported.graph) &&
    d.graphDigest === digest({ nodes: candidate.nodes, edges: candidate.edges }) &&
    d.graphIrDigest === digest(imported.graphIr) &&
    d.effectiveConfigDigest === embeddedDigest &&
    d.effectiveConfigDigest === digest(stripEvidenceFieldsForDigest(configBody)) &&
    d.matricesDigest === digest(imported.matrices) &&
    d.absorptionDigest === digest(imported.absorption) &&
    d.modulationDigest === digest(imported.modulation) &&
    d.fixturesDigest === digest(imported.fixtures);
  if (!packageIntegrityMatch) {
    return { passed: false, checks: { packageIntegrityMatch }, errors: ['Serialized reference package identity or digest mismatch.'] };
  }
  const importedCandidate: SignatureSeriesCandidate = {
    ...candidate,
    nodes: imported.graph.nodes,
    edges: imported.graph.edges,
  };
  const reExtracted = extractEffectiveSignatureConfig(importedCandidate, {
    sampleRate: imported.effectiveConfig.sampleRate,
    blockSize: imported.effectiveConfig.referenceBlockSize,
  });

  const configDigestMatch =
    reExtracted.effectiveConfig.effectiveConfigDigest === d.effectiveConfigDigest &&
    digest(reExtracted.graphIr) === d.graphIrDigest;
  if (!configDigestMatch) errors.push('Recompiled effectiveConfigDigest diverged from manifest digest.');

  const tapMatch =
    reExtracted.effectiveConfig.fdn.extractionTapPosition === pkg.effectiveConfig.fdn.extractionTapPosition;
  if (!tapMatch) errors.push('extractionTapPosition mismatch on round-trip.');

  const coeffsMatch =
    canonicalStringify(reExtracted.effectiveConfig.fdn.absorption.lines) ===
    canonicalStringify(pkg.absorption.lines);
  if (!coeffsMatch) errors.push('Per-line SOS absorption coefficients diverged on round-trip.');

  const matricesMatch =
    canonicalStringify(reExtracted.effectiveConfig.fdn.matrixA) === canonicalStringify(pkg.matrices.matrixA) &&
    canonicalStringify(reExtracted.effectiveConfig.fdn.matrixB) === canonicalStringify(pkg.matrices.matrixB) &&
    canonicalStringify(reExtracted.effectiveConfig.fdn.matrixC) === canonicalStringify(pkg.matrices.matrixC) &&
    canonicalStringify(reExtracted.effectiveConfig.fdn.matrixD) === canonicalStringify(pkg.matrices.matrixD);
  if (!matricesMatch) errors.push('Feedback/extraction matrices diverged on round-trip.');

  const reFixtures = generateSignatureFixtures(importedCandidate, reExtracted.effectiveConfig, {
    sampleRate: imported.effectiveConfig.sampleRate,
    blockSize: imported.effectiveConfig.referenceBlockSize,
    includeLongStress: imported.fixtures.find((f) => f.id === 'F14_long_stress')?.totalSamples === imported.effectiveConfig.sampleRate * 10,
  });
  const fixtureIds = new Set(imported.fixtures.map((f) => f.id));
  const all14FixturesPresent = imported.fixtures.length === 14 && fixtureIds.size === 14 &&
    reFixtures.every((f) => fixtureIds.has(f.id));
  let fixturesMatch = all14FixturesPresent;
  // Compare every record, including automation metadata, checkpoints and
  // measured metrics; the existing audio digest is still sparse/quantized.
  for (const expected of reFixtures) {
    const actual = imported.fixtures.find((f) => f.id === expected.id);
    if (!actual || canonicalStringify(actual) !== canonicalStringify(expected)) {
      fixturesMatch = false;
      errors.push(`Fixture ${expected.id} record diverged on round-trip.`);
    }
  }

  const float32AllPassed = pkg.float32PrecisionCheck.every((c) => c.passed);
  if (!float32AllPassed) errors.push('One or more Float32 parity checks exceeded pre-declared tolerances.');

  const checks = {
    packageIntegrityMatch,
    configDigestMatch,
    tapMatch,
    coeffsMatch,
    matricesMatch,
    fixturesMatch,
    float32AllPassed,
    all14FixturesPresent,
  };

  return {
    passed: Object.values(checks).every(Boolean),
    checks,
    errors,
  };
}

/**
 * M3.5.0-B & M3.5.56: Auto-generates `docs/COMPACT_SIGNATURE_DSP_SPEC.md` directly from the compiled
 * Reference DSP Package so documentation NEVER diverges from the live CausalExecutor!
 */
export function renderCompactSignatureDspSpecMarkdown(pkg: SignatureReferencePackage): string {
  const c = pkg.effectiveConfig;
  const r = pkg.resourceInventory;
  const inD = c.inputDiffuser;
  const outD = c.outputDiffuser;

  const lines: string[] = [
    `# Compact Signature — Authoritative Executable DSP Specification`,
    ``,
    `> **Auto-Generated From Compiled Plan (M3.5.0-B / M3.5.56)** — Do NOT edit numerical tables by hand.`,
    `> Verified automatically by \`tests/m3_5/foundationIntegrity.test.ts\`. Any divergence between this specification and the compiled \`CausalExecutor\` fails qualification.`,
    ``,
    `- **Candidate ID:** \`${c.candidateId}\` (version \`${c.candidateVersion}\`)`,
    `- **Canonical Effective Config Digest:** \`${c.effectiveConfigDigest}\``,
    `- **Compiler / Executor / IR:** \`${c.compilerVersion}\` / \`${c.executorVersion}\` / \`${c.irSchemaVersion}\``,
    `- **Sample Rate / Reference Block Size:** \`${c.sampleRate} Hz\` / \`${c.referenceBlockSize} frames\``,
    `- **Temporal Semantics:** \`${c.temporalSemantics}\` (\`${c.memoryProfile}\` memory profile)`,
    `- **Extraction Tap Position (Verified Against Executor):** \`${c.fdn.extractionTapPosition}\``,
    `- **Listening Qualification Status:** \`${pkg.manifest.listeningStatus}\``,
    ``,
    `---`,
    ``,
    `## 1. Signal Topology & Exact Execution Order`,
    ``,
    `Node execution order: \`${c.nodeExecutionOrder.join(' -> ')}\``,
    ``,
    `### Modulated Runtime Path (Verified Against \`src/dsp/executor/runtime/causalExecutor.ts\`)`,
    ...c.exactProcessingOrder.modulatedPath.map((s) => `- ${s}`),
    ``,
    `### Freeze Path (\`${c.fdn.modulation.freezePolicy}\` · \`${c.fdn.freezeOperatorClass}\`)`,
    ...c.exactProcessingOrder.freezePath.map((s) => `- ${s}`),
    ``,
    `---`,
    ``,
    `## 2. Diffuser Stages (Exact Compiled Values)`,
    ``,
    inD
      ? [
          `### Input Diffuser (\`${inD.nodeId}\`, ${inD.stages} stages, seed \`${inD.seed}\`, stereoSpread \`${inD.stereoSpread}\`)`,
          `- Nominal gain: \`${inD.nominalGain}\`, pattern: \`${inD.pattern}\`, strategy: \`${inD.strategy}\``,
          `- Stage gains: \`[${inD.stageGains.join(', ')}]\``,
          `- Left delays (samples @ ${c.sampleRate} Hz): \`[${inD.stageDelaysSamplesL.join(', ')}]\``,
          `- Right delays (samples @ ${c.sampleRate} Hz): \`[${inD.stageDelaysSamplesR.join(', ')}]\``,
          `- Stereo delay RAM: \`${inD.stereoDelayBytes} B\` (\`${(inD.stereoDelayBytes / 1024).toFixed(2)} KiB\`)`,
          `- Per-stage equation: \`${inD.processingEquation}\``,
        ].join('\n')
      : `- Input Diffuser: None`,
    ``,
    outD
      ? [
          `### Output Diffuser (\`${outD.nodeId}\`, ${outD.stages} stages, seed \`${outD.seed}\`, stereoSpread \`${outD.stereoSpread}\`)`,
          `- Nominal gain: \`${outD.nominalGain}\`, pattern: \`${outD.pattern}\`, strategy: \`${outD.strategy}\``,
          `- Stage gains: \`[${outD.stageGains.join(', ')}]\``,
          `- Left delays (samples @ ${c.sampleRate} Hz): \`[${outD.stageDelaysSamplesL.join(', ')}]\``,
          `- Right delays (samples @ ${c.sampleRate} Hz): \`[${outD.stageDelaysSamplesR.join(', ')}]\``,
          `- Stereo delay RAM: \`${outD.stereoDelayBytes} B\` (\`${(outD.stereoDelayBytes / 1024).toFixed(2)} KiB\`)`,
        ].join('\n')
      : `- Output Diffuser: None`,
    ``,
    `---`,
    ``,
    `## 3. True Stereo FDN-${c.fdn.dimension} Layout & Matrices`,
    ``,
    `- **Matrix Family:** \`${c.fdn.matrixFamily}\` (Hadamard fast path: \`${c.fdn.hasHadamardFastPath}\`)`,
    `- **Extraction Tap:** \`${c.fdn.extractionTapPosition}\` (for \`absorptionModeIndex >= 1\`, \`C\` extracts raw delayed \`u_i[n]\` BEFORE per-line SOS absorption \`H_i(z)\` in \`WRITE_STATE\`)`,
    `- **Provable Matrix Bound:** \`sigma_max(A) <= ${c.fdn.sigmaMaxAUpperBound}\` (\`${c.fdn.sigmaMaxBoundMethod}\`, orthogonality error \`${c.fdn.orthogonalityErrorFrobenius}\`)`,
    `- **Freeze Eligibility:** \`${c.fdn.freezeEligibility}\` (\`${c.fdn.freezeOperatorClass}\`)`,
    `- **Sign Convention:** ${c.fdn.signConvention}`,
    `- **Output Stage:** \`masterGain = ${c.outputStage.masterGain}\`, \`limiterEnabled = ${c.outputStage.limiterEnabled}\``,
    ``,
    `| Line | Nominal Delay (smp) | Nominal (ms) | Guard (smp) | Headroom (smp) | Capacity (smp) | Mod Active | Depth (ms) | Rate (Hz) | Initial Phase |`,
    `| --- | ---: | ---: | ---: | ---: | ---: | :---: | ---: | ---: | ---: |`,
    ...c.fdn.nominalDelaysSamples.map((m, i) => {
      const ml = c.fdn.modulation.lines[i];
      return `| ${i} | ${m} | ${((m / c.sampleRate) * 1000).toFixed(3)} | ${c.fdn.guardSamplesPerLine[i]} | ${c.fdn.headroomSamplesPerLine[i]} | ${c.fdn.capacitiesSamples[i]} | ${ml.active ? 'YES' : 'NO'} | ${ml.depthMs.toFixed(3)} | ${ml.rateHz.toFixed(4)} | ${ml.initialPhaseNorm.toFixed(4)} |`;
    }),
    ``,
    `### Exact Matrices (Row-Major)`,
    `- **A (${c.fdn.matrixA.rows}×${c.fdn.matrixA.cols}):** \`[${c.fdn.matrixA.values.map((v) => Number(v.toFixed(6))).join(', ')}]\``,
    `- **B (${c.fdn.matrixB.rows}×${c.fdn.matrixB.cols}):** \`[${c.fdn.matrixB.values.map((v) => Number(v.toFixed(6))).join(', ')}]\``,
    `- **C (${c.fdn.matrixC.rows}×${c.fdn.matrixC.cols}):** \`[${c.fdn.matrixC.values.map((v) => Number(v.toFixed(6))).join(', ')}]\``,
    `- **D (${c.fdn.matrixD.rows}×${c.fdn.matrixD.cols}):** \`[${c.fdn.matrixD.values.map((v) => Number(v.toFixed(6))).join(', ')}]\``,
    ``,
    `---`,
    ``,
    `## 4. Per-Line Three-Band Shelving Absorption (\`${c.fdn.absorption.mode}\` · \`${c.fdn.absorption.topology}\`)`,
    ``,
    `- **Nominal Target:** \`RT60 = ${c.fdn.absorption.rt60Sec} s\`, \`LF ratio = ${c.fdn.absorption.lfDecayRatio}\` (\`xover = ${c.fdn.absorption.lfCrossoverHz} Hz\`), \`HF ratio = ${c.fdn.absorption.hfDecayRatio}\` (\`xover = ${c.fdn.absorption.hfCrossoverHz} Hz\`)`,
    `- **Static Stability Class:** \`${c.fdn.absorption.stabilityClass}\` (static loop bound \`${c.fdn.absorption.staticLoopBound}\`, max pole radius \`${c.fdn.absorption.maxPoleRadius}\`)`,
    `- **LTV Stability Class:** \`${c.fdn.absorption.ltvStabilityClass}\` *(static loop bound is NOT a general LTV Lyapunov proof)*`,
    ``,
    `| Line | Sec1 b0 | Sec1 b1 | Sec1 a1 | Sec2 b0 | Sec2 b1 | Sec2 a1 | Max Pole | F32 Err (dB) |`,
    `| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`,
    ...c.fdn.absorption.lines.map(
      (l) =>
        `| ${l.lineIndex} | ${l.sec1.b0.toFixed(7)} | ${l.sec1.b1.toFixed(7)} | ${l.sec1.a1.toFixed(7)} | ${l.sec2.b0.toFixed(7)} | ${l.sec2.b1.toFixed(7)} | ${l.sec2.a1.toFixed(7)} | ${l.maxPoleRadius.toFixed(7)} | ${l.float32GainErrorDb.toFixed(5)} |`,
    ),
    ``,
    `---`,
    ``,
    `## 5. Catmull-Rom Cubic Fractional Delay & LUT Sine Oscillator Specifications`,
    ``,
    `### 5.1 Catmull-Rom Cubic Interpolator (\`src/dsp/primitives/fractionalDelay.ts\`)`,
    `- **Equation:** \`${c.catmullRomSpec.equation}\``,
    `- **4-Tap Stencil:** \`${c.catmullRomSpec.stencil}\``,
    `- **Fractional Convention (\`mu\`):** ${c.catmullRomSpec.fractionalConvention}`,
    `- **Circular Wraparound:** ${c.catmullRomSpec.wraparoundRule}`,
    `- **Guard Samples / Causal Bounds:** \`guard = ${c.catmullRomSpec.guardSamples}\`, \`minCausalDelay = ${c.catmullRomSpec.minCausalDelaySamples}\`, \`maxDelay = ${c.catmullRomSpec.maxDelayRule}\``,
    `- **Exact Integer Path (\`mu == 0\`):** ${c.catmullRomSpec.exactIntegerPath}`,
    `- **Zero Depth / Inactive Line Behavior:** ${c.catmullRomSpec.zeroDepthOrInactiveBehavior}`,
    ``,
    `### 5.2 Deterministic Sine LUT Oscillator (\`src/dsp/modulation/oscillators.ts\`)`,
    `- **Waveform & Table:** ${c.oscillatorSpec.waveform} (\`size = ${c.oscillatorSpec.lutSize}\`, \`length = ${c.oscillatorSpec.lutLength}\`)`,
    `- **Generation:** \`${c.oscillatorSpec.generationFormula}\``,
    `- **Linear Lookup:** \`${c.oscillatorSpec.linearLookupFormula}\``,
    `- **Phase Increment & Wrap:** \`${c.oscillatorSpec.phaseIncrementFormula}\`; \`${c.oscillatorSpec.phaseWrapRule}\``,
    `- **Advance Order:** ${c.oscillatorSpec.advanceOrder}`,
    `- **Reset Behavior:** ${c.oscillatorSpec.resetBehavior}`,
    `- **Smoothing Policy:** \`defaultTauMs = ${c.smoothingPolicy.defaultTauMs} ms\`, \`absorptionSmoothTauMs = ${c.smoothingPolicy.absorptionSmoothTauMs} ms\`, \`absorptionUpdateStrideSamples = ${c.smoothingPolicy.absorptionUpdateStrideSamples}\`, \`modulationDepthSmoothTauMs = ${c.smoothingPolicy.modulationDepthSmoothTauMs} ms\``,
    ``,
    `---`,
    ``,
    `## 6. Complete Resource Inventory (M3.5.0-H — Shared Tables Accounted Explicitly)`,
    ``,
    `| Category | Bytes | KiB | Notes |`,
    `| --- | ---: | ---: | --- |`,
    `| Total Delay Buffer RAM (in_diff + FDN + out_diff) | ${r.delayRamBytes} | ${r.delayRamKiB} | Mono FDN + stereo diffusers (Float32) |`,
    `| Total Instance TypedArray RAM | ${r.instanceTypedArrayBytes} | ${r.instanceTypedArrayKiB} | Instance delay + state + smoothing arrays |`,
    `| Instance States & Coefficients | ${r.instanceStateAndCoeffBytes} | ${(r.instanceStateAndCoeffBytes / 1024).toFixed(2)} | DF2T filter states, SOS coeffs, modulator state |`,
    `| Shared Sine LUT RAM (Current JS Float64 4097-pt) | ${r.sharedLutRamBytesJsF64} | ${r.sharedLutRamKiBJsF64} | Shared across instances; explicitly accounted |`,
    `| Planned C++ Flash ROM LUT (512-interval Float32) | ${r.recommendedCppFlashLutBytesF32_512} | ${(r.recommendedCppFlashLutBytesF32_512 / 1024).toFixed(2)} | \`const float[513]\` in Flash (0 B SRAM) + Q32 phase |`,
    `| Scratch Buffers | ${r.scratchBytes} | ${(r.scratchBytes / 1024).toFixed(2)} | Working vectors per sample |`,
    `| Reference Audio I/O Buffers (${r.referenceBlockSize} frames stereo) | ${r.audioIoBuffersBytes} | ${(r.audioIoBuffersBytes / 1024).toFixed(2)} | 4 × ${r.referenceBlockSize} × 4 B |`,
    `| Estimated Call Stack | ${r.estimatedStackBytes} | ${(r.estimatedStackBytes / 1024).toFixed(2)} | Conservative \`processBlock()\` estimate |`,
    `| Peak Transition Memory | ${r.peakTransitionBytes} | ${(r.peakTransitionBytes / 1024).toFixed(2)} | Double-buffered coefficient/param update |`,
    `| Analytical Modulation FLOPs / sample | ${r.analyticalModFlopsPerSample} | — | ${c.fdn.modulation.activeLineCount}/${c.fdn.dimension} lines (${c.fdn.modulation.interpolation}), 0 trig calls |`,
    ``,
    `---`,
    ``,
    `## 7. Reference Fixtures, Binary PCM & Float32 Parity`,
    ``,
    `All **${pkg.fixtures.length} reference fixtures** (\`F01_silence\` through \`F14_long_stress\`) are stored as integral binary IEEE-754 Float32 LE planar PCM with SHA-256 hashes and real executor Reference Traces in \`reference/signature/v1.1/\` (legacy v1 summary preserved in \`reference/signature/v1/\`).`,
    ``,
    `| Float32 Parity Fixture | Max Abs Err | RMS Err | SNR (dB) | Correlation | Onset Parity | Energy Dev (dB) | Pass |`,
    `| --- | ---: | ---: | ---: | ---: | :---: | ---: | :---: |`,
    ...pkg.float32PrecisionCheck.map(
      (p) =>
        `| \`${p.fixtureId}\` | ${p.measured.maxAbsError} | ${p.measured.rmsError} | ${p.measured.snrDb} | ${p.measured.correlation} | ${p.measured.onsetParityExact ? 'EXACT' : 'DIFF'} | ${p.measured.energyDeviationDb} | ${p.passed ? 'PASS' : 'FAIL'} |`,
    ),
    ``,
  ];

  return `${lines.join('\n')}\n`;
}

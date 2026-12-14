import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sha256Bytes, sha256String } from '../../src/dsp/reference/sha256';
import {
  compareStereoPcm,
  decodePlanarFloat32LE,
  encodePlanarFloat32LE,
  encodeStereoFloat32Wav,
  SIGNATURE_PRECISION_CONTRACT_V1_1,
} from '../../src/dsp/reference/pcmComparator';
import {
  loadAndValidateReferencePackageV1_1,
  runPackageCorruptionSuite,
} from '../../src/dsp/reference/packageLoader';
import { buildReferencePackageV1_1 } from '../../src/dsp/reference/referencePackageV1_1';
import { extractEffectiveSignatureConfig } from '../../src/dsp/reference/signatureReference';
import { getSignatureSeriesCandidateById } from '../../src/config/signatureSeriesPresets';
import { compileVisualGraph, GRAPH_EXECUTOR_VERSION } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';
import { analyzeSustainedToneSidebands } from '../../src/dsp/modulation/pitchAnalysis';
import { evaluateBaselineGate } from '../../src/dsp/qualification/gateValidator';

test('M3.5.2-A: Pure TS SHA-256 matches NIST FIPS 180-4 test vectors', () => {
  assert.equal(
    sha256String(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
  assert.equal(
    sha256String('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(
    sha256String('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  );
});

test('M3.5.2-B: Binary planar Float32 LE codec, Float32 WAV header, and independent PCM comparator silence/edge policies', () => {
  const L = Float32Array.from([0, 0.25, -0.5, 1.0]);
  const R = Float32Array.from([0, -0.125, 0.75, -1.0]);
  const bytes = encodePlanarFloat32LE(L, R);
  assert.equal(bytes.byteLength, 32);
  const dec = decodePlanarFloat32LE(bytes, 4);
  assert.deepEqual(Array.from(dec.L), Array.from(L));
  assert.deepEqual(Array.from(dec.R), Array.from(R));

  const wav = encodeStereoFloat32Wav(L, R, 48000);
  assert.equal(wav.byteLength, 44 + 32);
  assert.equal(new TextDecoder().decode(wav.subarray(0, 4)), 'RIFF');
  assert.equal(new DataView(wav.buffer).getUint16(20, true), 3); // IEEE float

  // Silence policy: near-zero reference must return null for SNR/correlation/relRms
  const z = new Float32Array(256);
  const zNoise = new Float32Array(256);
  zNoise[10] = 1e-4;
  const cmpSilence = compareStereoPcm(z, z, zNoise, z);
  assert.equal(cmpSilence.autoAlignmentApplied, false);
  assert.equal(cmpSilence.left.isNearZeroReference, true);
  assert.equal(cmpSilence.left.snrDb, null);
  assert.equal(cmpSilence.left.correlation, null);
  assert.equal(cmpSilence.left.relativeRmsError, null);
  assert.ok(Math.abs(cmpSilence.left.maxAbsError - 1e-4) < 1e-7);

  // Zero auto-alignment: 1-sample shift must fail onsetParityExact!
  const a = new Float32Array(64);
  const b = new Float32Array(64);
  a[5] = 1.0;
  b[6] = 1.0;
  const cmpShift = compareStereoPcm(a, a, b, b);
  assert.equal(cmpShift.left.onsetParityExact, false);
  assert.equal(cmpShift.left.onsetRef, 5);
  assert.equal(cmpShift.left.onsetTest, 6);
  assert.equal(SIGNATURE_PRECISION_CONTRACT_V1_1.comparisonRules.noAutoTimeAlignment, true);
});

test('M3.5.2-C: M3.5.1 gateValidator regressionCount compatibility & sidebands argument-order guard', () => {
  const res = evaluateBaselineGate({
    rawJsonOrObject: {
      overallStatus: 'PASS',
      summary: { totalPresets: 9, bitExactCount: 9, regressionCount: 0 },
    },
    expectedCount: 9,
  });
  assert.equal(res.status, 'PASS');

  const resFail = evaluateBaselineGate({
    rawJsonOrObject: {
      overallStatus: 'PASS',
      summary: { totalPresets: 9, bitExactCount: 8, regressionCount: 1 },
    },
    expectedCount: 9,
  });
  assert.equal(resFail.status, 'FAIL');

  // Swapped (signal, 48000, 440) MUST throw RangeError!
  const sig = new Float32Array(4096);
  assert.throws(() => analyzeSustainedToneSidebands(sig, 48000, 440), RangeError);

  // Proper order with unresolved sub-Hz component must explicitly report it
  for (let i = 0; i < sig.length; i++) sig[i] = Math.sin((2 * Math.PI * 440 * i) / 48000);
  const sb = analyzeSustainedToneSidebands(sig, 440, 48000, {
    startSample: 0,
    fftSize: 4096,
    windowType: 'hann',
    expectedModRateHz: 0.42,
  });
  assert.equal(sb.unresolvedModulationComponents, true);
  assert.ok(sb.resolvedOffsetMinHz > 0.42);
});

test('M3.5.2-D: Selective-modulation headroom fix accepts active-line depths <= 0.479 ms and rejects > headroom', () => {
  const sig = getSignatureSeriesCandidateById('sig-v1-selective')!;
  const comp = compileVisualGraph(sig.nodes, sig.edges, {}, {
    sampleRate: 48000,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.ok(comp.ok && comp.ir);

  const exec = createCausalExecutor();
  assert.ok(exec.prepare(comp.ir, { enableParamSmoothing: false, telemetryMode: 'offline' }).ok);

  const r1 = exec.updateParameter('fdn', 'modDepthMs', 0.2, { allowSynchronousResize: false });
  assert.equal(r1.applied, true);
  assert.equal(r1.policyAction, 'HOT_UPDATE');

  const r2 = exec.updateParameter('fdn', 'modDepthMs', 0.45, { allowSynchronousResize: false });
  assert.equal(r2.applied, true);
  assert.equal(r2.policyAction, 'HOT_UPDATE');

  // Exceeding active-line 24-sample headroom (0.75 ms = 36 samples) MUST be rejected!
  const r3 = exec.updateParameter('fdn', 'modDepthMs', 0.75, { allowSynchronousResize: false });
  assert.equal(r3.applied, false);
  assert.equal(r3.policyAction, 'BUFFER_RESIZE_REQUIRED');

  exec.dispose();
});

test('M3.5.2-E: Real CausalExecutor Reference Trace Mode causes ZERO perturbation and is block-size invariant', () => {
  const sig = getSignatureSeriesCandidateById('sig-v1-selective')!;
  const comp = compileVisualGraph(sig.nodes, sig.edges, {}, {
    sampleRate: 48000,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.ok(comp.ok && comp.ir);

  const n = 2048;
  const inL = new Float32Array(n);
  const inR = new Float32Array(n);
  inL[0] = 1.0;
  inR[0] = 1.0;
  const checkpoints = [0, 1, 2, 64, 128, 466, 467, 660, 661, 946, 947, 1326, 1327];

  const run = (trace: boolean, bs: number) => {
    const ex = createCausalExecutor();
    ex.prepare(comp.ir!, { enableParamSmoothing: false, telemetryMode: 'offline' });
    if (trace) ex.enableReferenceTrace!(checkpoints);
    const oL = new Float32Array(n);
    const oR = new Float32Array(n);
    for (let p = 0; p < n; p += bs) {
      const len = Math.min(bs, n - p);
      ex.processBlock(inL.subarray(p, p + len), inR.subarray(p, p + len), oL.subarray(p, p + len), oR.subarray(p, p + len), len);
    }
    const snaps = trace ? ex.getReferenceTraceSnapshots!() : [];
    const energy = ex.getDetailedInternalEnergy!();
    ex.dispose();
    return { oL, oR, snaps, energy };
  };

  const off = run(false, 128);
  const on128 = run(true, 128);
  const on16 = run(true, 16);

  const cmp = compareStereoPcm(off.oL, off.oR, on128.oL, on128.oR);
  assert.equal(cmp.exactBitParityFloat32, true);
  assert.equal(cmp.stereo.maxAbsError, 0);
  assert.equal(on128.snaps.length, checkpoints.length);
  assert.deepEqual(on128.snaps, on16.snaps);
  assert.ok(on128.energy.totalFdnNominalWindowEnergy > 0);
  assert.equal(on128.energy.fdnEnergyWindowDefinition, 'NOMINAL_DELAY_WINDOW_M_I');
});

test('M3.5.2-F: Evidence-based LTV stability classification refuses automatic qualification and refuses inheritance on mutated config', () => {
  const sig = getSignatureSeriesCandidateById('sig-v1-selective')!;
  const unbound = extractEffectiveSignatureConfig(sig, { sampleRate: 48000, blockSize: 128 }).effectiveConfig;
  assert.equal(unbound.stabilityEvidenceBinding.evidenceBound, false);
  assert.notEqual(unbound.fdn.absorption.ltvStabilityClass, 'LTV_EMPIRICALLY_QUALIFIED');

  // Verify exact smoothing parity with preparePlan.ts
  assert.equal(unbound.smoothingPolicy.absorptionSmoothTauMs, 12.0);
  assert.equal(unbound.smoothingPolicy.absorptionUpdateStrideSamples, 32);
  assert.equal(unbound.smoothingPolicy.modulationDepthSmoothTauMs, 10.0);

  const evidence = {
    effectiveConfigDigest: unbound.effectiveConfigDigest,
    executorVersion: GRAPH_EXECUTOR_VERSION,
    sampleRate: 48000,
    passed: true,
    reportPath: 'reports/m3_5_2_internal_energy_stability.json',
  };
  const bound = extractEffectiveSignatureConfig(sig, {
    sampleRate: 48000,
    blockSize: 128,
    stressEvidence: evidence,
  }).effectiveConfig;
  assert.equal(bound.stabilityEvidenceBinding.evidenceBound, true);
  assert.equal(bound.fdn.absorption.ltvStabilityClass, 'LTV_EMPIRICALLY_QUALIFIED');

  // Mutating RT60 must change digest and REFUSE inheriting evidence!
  const mutated = {
    ...sig,
    nodes: sig.nodes.map((n) =>
      n.type === 'stereoFdn'
        ? { ...n, data: { ...(n.data as any), params: { ...(n.data as any).params, rt60Sec: 3.2 } } }
        : n,
    ),
  };
  const mutatedCfg = extractEffectiveSignatureConfig(mutated, {
    sampleRate: 48000,
    blockSize: 128,
    stressEvidence: evidence,
  }).effectiveConfig;
  assert.notEqual(mutatedCfg.effectiveConfigDigest, unbound.effectiveConfigDigest);
  assert.equal(mutatedCfg.stabilityEvidenceBinding.evidenceBound, false);
  assert.notEqual(mutatedCfg.fdn.absorption.ltvStabilityClass, 'LTV_EMPIRICALLY_QUALIFIED');
});

test('M3.5.2-G: Reference DSP Package v1.1 builds, passes independent preset-free loader, and catches all 12 corruption cases', () => {
  // Verify packageLoader.ts has ZERO imports from signatureSeriesPresets
  const loaderSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/dsp/reference/packageLoader.ts'),
    'utf8',
  );
  const loaderImportBlock = loaderSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  assert.equal(loaderImportBlock.includes('signatureSeriesPresets'), false);
  assert.equal(loaderImportBlock.includes('SignatureSeriesCandidate'), false);

  const sig = getSignatureSeriesCandidateById('sig-v1-selective')!;
  const bundle = buildReferencePackageV1_1(
    sig,
    { gitMetadataAvailable: false, commitSha: 'unavailable_no_git_in_sandbox', branch: null },
    { sampleRate: 48000, blockSize: 128, includeExtendedLongStress: false },
  );

  assert.equal(bundle.manifest.algorithmVersion, '1.0.0');
  assert.equal(bundle.manifest.packageFormatVersion, '1.1.0');
  assert.equal(bundle.fixturesMeta.length, 14);

  // Verify F11 modulation automation events are ALL accepted post-fix!
  const f11 = bundle.fixturesMeta.find((f) => f.id === 'F11_modulation_automation')!;
  assert.equal(f11.events.length, 3);
  assert.ok(f11.events.every((e) => e.actualStatus === 'ACCEPTED' && e.expectedStatus === 'ACCEPTED'));

  const validation = loadAndValidateReferencePackageV1_1(bundle.fileMap);
  assert.equal(validation.passed, true, `Independent validation failed: ${validation.errors.join('; ')}`);
  assert.equal(validation.fixtureOutcomes.length, 14);
  assert.ok(validation.fixtureOutcomes.every((f) => f.passed && f.exactBitParityFloat32));

  const corrupt = runPackageCorruptionSuite(bundle.fileMap);
  assert.equal(corrupt.totalCases, 12);
  assert.equal(corrupt.detectedCount, 12, `Missed corruption cases: ${JSON.stringify(corrupt.results.filter((r) => !r.detected))}`);
  assert.equal(corrupt.allDetected, true);
  void sha256Bytes;
});

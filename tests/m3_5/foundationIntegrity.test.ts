import test from 'node:test';
import { analyzeSustainedToneSidebands } from '../../src/dsp/modulation/pitchAnalysis';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computePresetCanonicalFingerprint,
  evaluateBaselineGate,
} from '../../src/dsp/qualification/gateValidator';
import {
  classifyFreezeEligibility,
  classifyLtvStability,
  FREEZE_LOSSLESS_EPS,
} from '../../src/dsp/absorption/stability';
import { analyzeSquareMatrix } from '../../src/dsp/fdn/matrix/feedbackMatrices';
import {
  classifyPitchRegime,
  evaluateSineLutVariants,
  SINE_LUT_SHARED_BYTES,
} from '../../src/dsp/modulation';
import { extractEffectiveSignatureConfig } from '../../src/dsp/reference/signatureReference';
import { PRESETS } from '../../src/config/presets';
import { DIFFUSION_LAB_PRESETS } from '../../src/config/diffusionPresets';
import { STEREO_FDN_LAB_PRESETS } from '../../src/config/stereoFdnPresets';
import { ABSORPTION_LAB_PRESETS } from '../../src/config/absorptionPresets';
import { MODULATION_LAB_PRESETS } from '../../src/config/modulationPresets';
import { getSignatureSeriesCandidateById } from '../../src/config/signatureSeriesPresets';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';

test('M3.5.0-A: evaluateBaselineGate rejects missing, corrupted, failed, wrong-count, and wrong-revision artifacts', () => {
  assert.equal(evaluateBaselineGate({ rawJsonOrObject: null, expectedCount: 9 }).status, 'NOT_RUN');
  assert.equal(evaluateBaselineGate({ rawJsonOrObject: '{corrupt-json', expectedCount: 9 }).status, 'FAIL');
  assert.equal(
    evaluateBaselineGate({
      rawJsonOrObject: { overallStatus: 'PASS', summary: { totalPresets: 9, bitExactCount: 8, failedCount: 1 } },
      expectedCount: 9,
    }).status,
    'FAIL',
  );
  assert.equal(
    evaluateBaselineGate({
      rawJsonOrObject: { overallStatus: 'PASS', summary: { totalPresets: 8, bitExactCount: 8, failedCount: 0 } },
      expectedCount: 9,
    }).status,
    'FAIL',
  );
  assert.equal(
    evaluateBaselineGate({
      rawJsonOrObject: {
        overallStatus: 'PASS',
        provenance: { commitSha: 'aaaaaaa111111111111111111111111111111111' },
        summary: { totalPresets: 9, bitExactCount: 9, failedCount: 0 },
      },
      expectedCount: 9,
      expectedCommitSha: 'bbbbbbb222222222222222222222222222222222',
    }).status,
    'FAIL',
  );
  assert.equal(
    evaluateBaselineGate({
      rawJsonOrObject: {
        overallStatus: 'PASS',
        provenance: { commitSha: 'unavailable_no_git_in_sandbox' },
        summary: { totalPresets: 9, bitExactCount: 9, failedCount: 0 },
      },
      expectedCount: 9,
      expectedCommitSha: 'bbbbbbb222222222222222222222222222222222',
    }).status,
    'INDETERMINATE',
  );
  assert.equal(
    evaluateBaselineGate({
      rawJsonOrObject: {
        overallStatus: 'PASS',
        provenance: { commitSha: 'unavailable_no_git_in_sandbox' },
        summary: { totalPresets: 9, bitExactCount: 9, failedCount: 0 },
      },
      expectedCount: 9,
      expectedCommitSha: 'unavailable_no_git_in_sandbox',
    }).status,
    'PASS',
  );
});

test('M3.5.0-A: scripts/generate-m3-4-reports.ts contains zero hardcoded PASS ternary fallbacks', () => {
  const scriptSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/generate-m3-4-reports.ts'), 'utf8');
  assert.equal(/\?\s*['"]PASS['"]\s*:\s*['"]PASS['"]/.test(scriptSrc), false);
});

test('M3.5.0-B: Signature effective config uses PRE_ABSORPTION_TAP and stays synced with docs/COMPACT_SIGNATURE_DSP_SPEC.md', () => {
  const sigSelective = getSignatureSeriesCandidateById('sig-v1-selective')!;
  const { effectiveConfig: cfg } = extractEffectiveSignatureConfig(sigSelective, { sampleRate: 48000, blockSize: 128 });
  assert.equal(cfg.fdn.extractionTapPosition, 'PRE_ABSORPTION_TAP');
  assert.equal(cfg.fdn.absorption.rt60Sec, 2.8);
  assert.equal(cfg.fdn.absorption.lfDecayRatio, 1.05);
  assert.equal(cfg.fdn.absorption.hfDecayRatio, 0.48);
  assert.equal(cfg.fdn.absorption.lfCrossoverHz, 240);
  assert.equal(cfg.fdn.absorption.hfCrossoverHz, 3000);
  assert.equal(cfg.inputDiffuser?.stages, 3);
  assert.equal(cfg.outputDiffuser?.stages, 2);

  const specPath = path.resolve(process.cwd(), 'docs/COMPACT_SIGNATURE_DSP_SPEC.md');
  if (fs.existsSync(specPath)) {
    const md = fs.readFileSync(specPath, 'utf8');
    assert.ok(md.includes('PRE_ABSORPTION_TAP'), 'DSP spec must document PRE_ABSORPTION_TAP');
    assert.ok(md.includes(cfg.effectiveConfigDigest), 'DSP spec must match live compiled effectiveConfigDigest');
  }
});

test('M3.5.0-C & M3.5.0-D: Freeze tolerance is 1e-6, distinguishes unitary vs contractive, and LTV classification is honest', () => {
  assert.equal(FREEZE_LOSSLESS_EPS, 1e-6);

  const scaledDiag = (scale: number) =>
    analyzeSquareMatrix({
      rows: 4,
      cols: 4,
      values: [
        scale, 0, 0, 0,
        0, scale, 0, 0,
        0, 0, scale, 0,
        0, 0, 0, scale,
      ],
    });

  const expansive = classifyFreezeEligibility(scaledDiag(1.0 + 1e-4), 1.0 + 1e-4);
  assert.equal(expansive.status, 'FREEZE_REJECTED');

  const uncertified = classifyFreezeEligibility(scaledDiag(1.0), undefined);
  assert.equal(uncertified.status, 'FREEZE_UNVERIFIED');

  const contractive = classifyFreezeEligibility(scaledDiag(0.92), 0.92);
  assert.equal(contractive.operatorClass, 'CONTRACTIVE_DISSIPATIVE');

  const unitary = classifyFreezeEligibility(scaledDiag(1.0), 1.0 + 1e-12);
  assert.equal(unitary.operatorClass, 'LOSSLESS_UNITARY');
  assert.equal(unitary.status, 'FREEZE_SUPPORTED');

  assert.equal(
    classifyLtvStability({
      isModulationActive: false,
      isExperimentalInterpolator: false,
      staticStabilityClass: 'GUARANTEED_PASSIVE_SUFFICIENT',
      staticLoopBound: 0.99,
      maxDelayVelocitySamplesPerSample: 0,
      rt60Sec: 2.8,
      empiricallyStressQualified: false,
    }).classification,
    'STATIC_PROVEN_PASSIVE',
  );
  assert.equal(
    classifyLtvStability({
      isModulationActive: true,
      isExperimentalInterpolator: false,
      staticStabilityClass: 'GUARANTEED_PASSIVE_SUFFICIENT',
      staticLoopBound: 0.99,
      maxDelayVelocitySamplesPerSample: 0.002,
      rt60Sec: 2.8,
      empiricallyStressQualified: false,
    }).classification,
    'STATIC_CONSERVATIVE_BOUND',
  );
  assert.equal(
    classifyLtvStability({
      isModulationActive: true,
      isExperimentalInterpolator: false,
      staticStabilityClass: 'GUARANTEED_PASSIVE_SUFFICIENT',
      staticLoopBound: 0.99,
      maxDelayVelocitySamplesPerSample: 0.04,
      rt60Sec: 2.8,
      empiricallyStressQualified: false,
    }).classification,
    'LTV_UNQUALIFIED',
  );
  assert.equal(
    classifyLtvStability({
      isModulationActive: true,
      isExperimentalInterpolator: false,
      staticStabilityClass: 'GUARANTEED_PASSIVE_SUFFICIENT',
      staticLoopBound: 0.99,
      maxDelayVelocitySamplesPerSample: 0.002,
      rt60Sec: 2.8,
      empiricallyStressQualified: true,
    }).classification,
    'LTV_EMPIRICALLY_QUALIFIED',
  );
  assert.equal(
    classifyLtvStability({
      isModulationActive: true,
      isExperimentalInterpolator: false,
      staticStabilityClass: 'EXPANSIVE_OR_UNSTABLE',
      staticLoopBound: 1.01,
      maxDelayVelocitySamplesPerSample: 0.002,
      rt60Sec: 2.8,
      empiricallyStressQualified: true,
    }).classification,
    'POTENTIALLY_EXPANSIVE',
  );
});

test('M3.5.0-E: Signature Static matches m33-compact-signature-candidate sample-for-sample', () => {
  const m33 = ABSORPTION_LAB_PRESETS.find((p) => p.id === 'm33-compact-signature-candidate')!;
  const sigStatic = getSignatureSeriesCandidateById('sig-v1-static')!;

  const c1 = compileVisualGraph(m33.nodes, m33.edges, {}, { sampleRate: 48000, memoryProfile: 'compact', temporalSemantics: 'causal_topological_v1' });
  const c2 = compileVisualGraph(sigStatic.nodes, sigStatic.edges, {}, { sampleRate: 48000, memoryProfile: 'compact', temporalSemantics: 'causal_topological_v1' });
  assert.ok(c1.ok && c1.ir && c2.ok && c2.ir);

  const e1 = createCausalExecutor();
  const e2 = createCausalExecutor();
  e1.prepare(c1.ir, { enableParamSmoothing: false, telemetryMode: 'offline' });
  e2.prepare(c2.ir, { enableParamSmoothing: false, telemetryMode: 'offline' });

  assert.equal(e1.getMemoryStats().delayBufferBytes, e2.getMemoryStats().delayBufferBytes);

  const n = 2048;
  const inL = new Float32Array(n);
  const inR = new Float32Array(n);
  inL[0] = 1;
  inR[0] = 1;
  const o1L = new Float32Array(n);
  const o1R = new Float32Array(n);
  const o2L = new Float32Array(n);
  const o2R = new Float32Array(n);
  e1.processBlock(inL, inR, o1L, o1R, n);
  e2.processBlock(inL, inR, o2L, o2R, n);
  e1.dispose();
  e2.dispose();

  let maxDiff = 0;
  for (let i = 0; i < n; i++) {
    maxDiff = Math.max(maxDiff, Math.abs(o1L[i] - o2L[i]), Math.abs(o1R[i] - o2R[i]));
  }
  assert.equal(maxDiff, 0, `Signature Static must match m33-compact-signature-candidate bit-exact, got diff ${maxDiff}`);
});

test('M3.5.0-G & M3.5.0-H: Objective pitch regime labels & shared sine LUT / Q32 precision bounds', () => {
  assert.equal(classifyPitchRegime(0.35), 'LOW_ESTIMATED_PITCH_DEVIATION');
  assert.equal(classifyPitchRegime(5.0), 'MODERATE_ESTIMATED_PITCH_DEVIATION');
  assert.equal(SINE_LUT_SHARED_BYTES, 32776);

  const variants = evaluateSineLutVariants({ sizes: [128, 256, 512, 1024, 4096], durationSec: 2.0 });
  assert.ok(variants.length >= 10);
  const f64_512 = variants.find((v) => v.intervals === 512 && v.precision === 'Float64')!;
  const f64_4096 = variants.find((v) => v.intervals === 4096 && v.precision === 'Float64')!;
  const f32_512 = variants.find((v) => v.intervals === 512 && v.precision === 'Float32')!;
  assert.ok(f64_4096.maxAmplitudeErrorVsMathSin < f64_512.maxAmplitudeErrorVsMathSin, 'Larger Float64 LUT must reduce amplitude error');
  assert.ok(f32_512.maxAmplitudeErrorVsMathSin < 1.5e-4, `512-pt Float32 Q32 LUT error should be < 1.5e-4, got ${f32_512.maxAmplitudeErrorVsMathSin}`);
  assert.ok(f32_512.peakPitchErrorCents < 0.05, `512-pt Float32 Q32 pitch error should be < 0.05 cents, got ${f32_512.peakPitchErrorCents}`);
});

test('M3.5.0-I: All 38 historical presets remain present with deterministic canonical DSP fingerprints', () => {
  const allHistorical = [
    ...PRESETS,
    ...DIFFUSION_LAB_PRESETS,
    ...STEREO_FDN_LAB_PRESETS,
    ...ABSORPTION_LAB_PRESETS,
    ...MODULATION_LAB_PRESETS,
  ];
  assert.equal(allHistorical.length, 38);

  const ids = new Set<string>();
  for (const p of allHistorical) {
    assert.ok(!ids.has(p.id), `Duplicate preset id ${p.id}`);
    ids.add(p.id);
    const fp1 = computePresetCanonicalFingerprint(p as any);
    const fp2 = computePresetCanonicalFingerprint(p as any);
    assert.equal(fp1.digest, fp2.digest);
    assert.equal(fp1.digest.length, 32);
  }
});

test('M3.5.1: legacy golden verification schema is accepted without hiding regressions', () => {
  const report = { overallStatus: 'PASS', summary: { totalPresets: 9, bitExactCount: 9, regressionCount: 0 } };
  assert.equal(evaluateBaselineGate({ rawJsonOrObject: report, expectedCount: 9 }).status, 'PASS');
  assert.equal(evaluateBaselineGate({ rawJsonOrObject: { ...report, summary: { ...report.summary, regressionCount: 1 } }, expectedCount: 9 }).status, 'FAIL');
  assert.equal(evaluateBaselineGate({ rawJsonOrObject: { ...report, summary: { ...report.summary, regressionCount: -1 } }, expectedCount: 9 }).status, 'FAIL');
  assert.equal(evaluateBaselineGate({ rawJsonOrObject: { ...report, summary: { totalPresets: 9, bitExactCount: 9 } }, expectedCount: 9 }).status, 'FAIL');
});

test('M3.5.1: sideband probe rejects reversed arguments and measures a known spur', () => {
  const sampleRate = 8192;
  const tone = new Float32Array(sampleRate);
  for (let i = 0; i < tone.length; i++) {
    tone[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / sampleRate) +
      0.05 * Math.sin(2 * Math.PI * 470 * i / sampleRate);
  }
  assert.throws(() => analyzeSustainedToneSidebands(tone, sampleRate, 440), RangeError);
  const result = analyzeSustainedToneSidebands(tone, 440, sampleRate, { fftSize: sampleRate, startSample: 0 });
  assert.ok(Math.abs(result.sidebandToCarrierDb + 20) < 0.3, `Expected -20 dB, got ${result.sidebandToCarrierDb}`);
  assert.equal(result.peakSidebandOffsetHz, 30);
});

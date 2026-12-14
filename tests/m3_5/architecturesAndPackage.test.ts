import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getSignatureSeriesCandidateById,
  SIGNATURE_SERIES_PRESETS,
} from '../../src/config/signatureSeriesPresets';
import {
  computeMixGains,
  estimatePreDelayMemoryBytes,
  mapMusicalControlToUpdates,
} from '../../src/dsp/architectures/candidateSchema';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';
import {
  buildSignatureReferencePackage,
  validateReferencePackageRoundTrip,
} from '../../src/dsp/reference/signatureReference';
import {
  createBlankListeningRubric,
  PRIORITY_LISTENING_SESSIONS,
  renderListeningSessionPair,
} from '../../src/dsp/listening/listeningSessions';
import { runExtendedStabilityCase } from '../../src/dsp/qualification/stabilityQualification';

test('Signature Series collection has 12 candidates across 4 families and all compile & meet RAM targets', () => {
  assert.equal(SIGNATURE_SERIES_PRESETS.length, 12);
  const families = new Set(SIGNATURE_SERIES_PRESETS.map((p) => p.family));
  assert.deepEqual(Array.from(families).sort(), ['horizon', 'signature', 'signature_micro', 'velvet']);

  for (const cand of SIGNATURE_SERIES_PRESETS) {
    assert.equal(cand.listeningStatus, 'LISTENING_QUALIFICATION_PENDING');
    const comp = compileVisualGraph(cand.nodes, cand.edges, {}, {
      sampleRate: 48000,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
      presetName: cand.name,
    });
    assert.ok(comp.ok && comp.ir, `Candidate ${cand.id} failed to compile`);

    const exec = createCausalExecutor();
    const prep = exec.prepare(comp.ir, { enableParamSmoothing: false, telemetryMode: 'offline' });
    assert.ok(prep.ok, `Candidate ${cand.id} failed to prepare`);

    const mem = exec.getMemoryStats();
    assert.ok(
      mem.delayBufferBytes <= cand.delayBudgetTargetKiB * 1024,
      `Candidate ${cand.id} delay RAM ${mem.delayBufferBytes} B exceeded target ${cand.delayBudgetTargetKiB} KiB`,
    );

    const inL = new Float32Array(256);
    const inR = new Float32Array(256);
    const outL = new Float32Array(256);
    const outR = new Float32Array(256);
    inL[0] = 1.0;
    inR[0] = 1.0;
    exec.processBlock(inL, inR, outL, outR, 256);
    const diag = exec.getDiagnostics();
    exec.dispose();

    assert.equal(diag.nonFiniteCount, 0);
    assert.equal(diag.overflowCount, 0);
    assert.equal(diag.faultCount, 0);
  }
});

test('Musical Control Contract: linear & equal-power mix, mapping, and separate pre-delay RAM', () => {
  const linHalf = computeMixGains(0.5, 'linear');
  assert.equal(linHalf.dryMix, 0.5);
  assert.equal(linHalf.wetMix, 0.5);

  const eqHalf = computeMixGains(0.5, 'equalPower');
  assert.ok(Math.abs(eqHalf.dryMix * eqHalf.dryMix + eqHalf.wetMix * eqHalf.wetMix - 1.0) < 1e-4);

  const wetOnly = computeMixGains(1.0, 'equalPower');
  assert.equal(wetOnly.dryMix, 0);
  assert.equal(wetOnly.wetMix, 1);

  const sig = getSignatureSeriesCandidateById('sig-v1-selective')!;
  const dampUpdates = mapMusicalControlToUpdates(sig, 'damping', 0.5);
  assert.equal(dampUpdates[0].paramName, 'hfDecayRatio');
  assert.equal(dampUpdates[0].requiresRecompile, false);

  const sizeUpdates = mapMusicalControlToUpdates(sig, 'size', 1.2);
  assert.equal(sizeUpdates[0].requiresRecompile, true);

  const pd = estimatePreDelayMemoryBytes(100, 48000);
  assert.ok(pd.stereoFloat32Bytes >= 38400 && pd.stereoFloat32KiB > 37);
});

test('Block-size independence across 1, 16, 32, 64, 128, 256 on Signature Selective (bit-exact)', () => {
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
  inL[0] = 0.8;
  inR[0] = 0.8;
  for (let i = 10; i < 40; i++) {
    inL[i] = 0.2 * Math.sin(i * 0.4);
    inR[i] = 0.2 * Math.cos(i * 0.4);
  }

  const render = (bs: number) => {
    const exec = createCausalExecutor();
    exec.prepare(comp.ir!, { enableParamSmoothing: false, telemetryMode: 'offline' });
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    for (let off = 0; off < n; off += bs) {
      const len = Math.min(bs, n - off);
      exec.processBlock(inL.subarray(off, off + len), inR.subarray(off, off + len), outL.subarray(off, off + len), outR.subarray(off, off + len), len);
    }
    exec.dispose();
    return { outL, outR };
  };

  const ref = render(128);
  for (const bs of [1, 16, 32, 64, 256]) {
    const cur = render(bs);
    let maxDiff = 0;
    for (let i = 0; i < n; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(cur.outL[i] - ref.outL[i]), Math.abs(cur.outR[i] - ref.outR[i]));
    }
    assert.equal(maxDiff, 0, `Block size ${bs} diverged from 128 by ${maxDiff}`);
  }
});

test('Reference DSP Package (Signature Selective v1) builds 14 fixtures, passes round-trip, and meets Float32 parity', () => {
  const sig = getSignatureSeriesCandidateById('sig-v1-selective')!;
  const pkg = buildSignatureReferencePackage(
    sig,
    { gitMetadataAvailable: false, commitSha: 'unavailable_no_git_in_sandbox', branch: null },
    { sampleRate: 48000, blockSize: 128 },
  );
  assert.equal(pkg.manifest.candidateId, 'sig-v1-selective');
  assert.equal(pkg.fixtures.length, 14);
  assert.equal(pkg.effectiveConfig.fdn.extractionTapPosition, 'PRE_ABSORPTION_TAP');

  const rt = validateReferencePackageRoundTrip(pkg, sig);
  assert.equal(rt.passed, true, `Round-trip failed: ${rt.errors.join('; ')}`);
  const corruptFixture: typeof pkg = JSON.parse(JSON.stringify(pkg));
  corruptFixture.fixtures.find((f) => f.id === 'F10_decay_automation')!.outputDigestHex = 'corrupted';
  assert.equal(validateReferencePackageRoundTrip(corruptFixture, sig).passed, false);
  const corruptMatrix: typeof pkg = JSON.parse(JSON.stringify(pkg));
  corruptMatrix.matrices.matrixB.values[0] += 0.1;
  assert.equal(validateReferencePackageRoundTrip(corruptMatrix, sig).passed, false);
  const duplicateFixture: typeof pkg = JSON.parse(JSON.stringify(pkg));
  duplicateFixture.fixtures[13] = duplicateFixture.fixtures[0];
  assert.equal(validateReferencePackageRoundTrip(duplicateFixture, sig).passed, false);
  assert.ok(pkg.float32PrecisionCheck.every((c) => c.passed), 'Float32 parity checks must pass');
});

test('Priority Listening Sessions (1..8) prepare fault-free with limiter-free RMS match and blank PENDING rubric', () => {
  assert.equal(PRIORITY_LISTENING_SESSIONS.length, 8);
  const rubric = createBlankListeningRubric(PRIORITY_LISTENING_SESSIONS[0].id);
  assert.equal(rubric.status, 'LISTENING_QUALIFICATION_PENDING');
  assert.equal(rubric.ratings.musicalPreference, null);

  for (const s of PRIORITY_LISTENING_SESSIONS) {
    const pair = renderListeningSessionPair(s, { sampleRate: 48000, durationSec: 1.0, excitation: 'transientPluck' });
    assert.equal(pair.faultCountA, 0);
    assert.equal(pair.faultCountB, 0);
    assert.equal(pair.levelMatch.limiterUsed, false);
    assert.ok(Number.isFinite(pair.levelMatch.appliedGainBDb));
  }
});

test('Extended Stability & Safe Freeze (limiter OFF, zero recovery events) on Signature Selective & Horizon Balanced', () => {
  const sig = getSignatureSeriesCandidateById('sig-v1-selective')!;
  const resSig = runExtendedStabilityCase({
    id: 'test_sig_freeze',
    label: 'Signature Selective Freeze Test',
    nodes: sig.nodes,
    edges: sig.edges,
    durationSec: 4.0,
    excitation: 'noiseBurst',
    excitationDurationSec: 0.3,
    automation: [
      { atSample: 24000, nodeId: 'fdn', paramName: 'freeze', value: 1 },
      { atSample: 120000, nodeId: 'fdn', paramName: 'freeze', value: 0 },
    ],
  });
  assert.equal(resSig.passed, true, `Signature stability failed: ${resSig.failureReasons.join('; ')}`);
  assert.equal(resSig.recoveryEventCount, 0);

  const hor = getSignatureSeriesCandidateById('horizon-v1-balanced')!;
  const resHor = runExtendedStabilityCase({
    id: 'test_horizon_freeze',
    label: 'Horizon Balanced Freeze Test',
    nodes: hor.nodes,
    edges: hor.edges,
    durationSec: 4.0,
    excitation: 'syntheticChords',
    excitationDurationSec: 0.4,
    automation: [
      { atSample: 24000, nodeId: 'fdn', paramName: 'freeze', value: 1 },
      { atSample: 120000, nodeId: 'fdn', paramName: 'freeze', value: 0 },
    ],
  });
  assert.equal(resHor.passed, true, `Horizon stability failed: ${resHor.failureReasons.join('; ')}`);
  assert.equal(resHor.recoveryEventCount, 0);
});

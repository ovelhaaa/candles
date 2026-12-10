/**
 * M2.2.40 – M2.2.43 — Factory Preset Causal Qualification, Diagnostic Schedule Audit,
 * Offline Acoustic Analysis Integration & Legacy vs Causal Comparative Verification
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS } from '../../src/config/presets';
import { compileVisualAndPrepareCausalExecutor } from '../../src/dsp/executor';
import { runAcousticAnalysis } from '../../src/dsp/analysis';

function firstSignificantSample(buf: Float32Array, eps = 1e-6): number {
  for (let i = 0; i < buf.length; i++) {
    if (Math.abs(buf[i]) > eps) return i;
  }
  return -1;
}

test('M2.2.40: All 9 factory presets execute causally with diagnosticMode=true, zero violations, zero faults, and zero preset mutation', () => {
  assert.equal(PRESETS.length, 9);
  const beforeSnapshot = JSON.stringify(PRESETS);

  for (const preset of PRESETS) {
    const built = compileVisualAndPrepareCausalExecutor(
      preset.nodes as any,
      preset.edges as any,
      {},
      { sampleRate: 48000, memoryProfile: 'flexible' },
      { enableParamSmoothing: false, diagnosticMode: true },
    );
    assert.equal(built.compileResult.ok, true, `${preset.name} failed compile`);
    assert.equal(built.prepareResult?.ok, true, `${preset.name} failed prepare`);
    const exec = built.executor!;

    const N = 2048;
    const inL = new Float32Array(N);
    const inR = new Float32Array(N);
    inL[0] = 1.0;
    inR[0] = 1.0;
    const outL = new Float32Array(N);
    const outR = new Float32Array(N);
    exec.processBlock(inL, inR, outL, outR, N);

    const diag = exec.getDiagnostics();
    assert.equal(diag.faultCount, 0, `${preset.name} had runtime faults`);
    assert.equal(
      diag.scheduleDiagnostics.violations.length,
      0,
      `${preset.name} diagnosticMode violations: ${diag.scheduleDiagnostics.violations.join('; ')}`,
    );
    assert.equal(diag.scheduleDiagnostics.samplesVerified, N);

    // Determinism across fresh reset
    exec.reset();
    const outL2 = new Float32Array(N);
    const outR2 = new Float32Array(N);
    exec.processBlock(inL, inR, outL2, outR2, N);
    for (let i = 0; i < N; i++) {
      assert.equal(outL[i], outL2[i], `${preset.name} non-deterministic L at ${i}`);
      assert.equal(outR[i], outR2[i], `${preset.name} non-deterministic R at ${i}`);
    }
  }

  assert.equal(JSON.stringify(PRESETS), beforeSnapshot, 'Factory presets MUST NOT be mutated');
});

test('M2.2.41 & M2.2.42: Offline analysis API runs both legacy_jacobi_1sample (default) and causal_topological_v1 on all 9 presets with distinct signatures and expected earlier causal arrival', () => {
  for (const preset of PRESETS) {
    const baseCfg = {
      sampleRate: 48000,
      durationSec: 2.0,
      blockSize: 256,
      channelMode: 'dual-mono' as const,
      limiterMode: 'off' as const,
      memoryProfile: 'flexible' as const,
      computeOctaveBands: false,
      computeEchoDensity: true,
      computeSpectral: false,
    };

    const legacy = runAcousticAnalysis(
      { nodes: preset.nodes as any, edges: preset.edges as any, presetName: preset.name },
      baseCfg, // default must remain legacy_jacobi_1sample!
    );
    const causal = runAcousticAnalysis(
      { nodes: preset.nodes as any, edges: preset.edges as any, presetName: preset.name },
      { ...baseCfg, temporalSemantics: 'causal_topological_v1' },
    );

    assert.equal(legacy.provenance.temporalSemantics, 'legacy_jacobi_1sample');
    assert.equal(causal.provenance.temporalSemantics, 'causal_topological_v1');
    assert.notEqual(legacy.provenance.graphSignature, causal.provenance.graphSignature);
    assert.ok(causal.provenance.compilationSignature);
    assert.ok(causal.provenance.scheduleSignature);
    assert.equal(causal.provenance.irSchemaVersion, 2);

    assert.equal(legacy.render.faultCount, 0);
    assert.equal(causal.render.faultCount, 0);
    assert.equal(causal.render.nonFiniteDetected, false);

    // Causal removes implicit 1-sample-per-hop latency -> first arrival sample must be <= legacy first arrival
    const arrLeg = firstSignificantSample(legacy.render.channelL);
    const arrCau = firstSignificantSample(causal.render.channelL);
    assert.ok(arrLeg >= 0 && arrCau >= 0, `${preset.name} produced silence`);
    assert.ok(
      arrCau <= arrLeg,
      `${preset.name}: causal arrival (${arrCau}) should be <= legacy arrival (${arrLeg})`,
    );
  }
});

test('M2.2.41: Offline analysis stereo-matrix and adaptiveCapture modes work cleanly under causal_topological_v1', () => {
  const preset = PRESETS[0]; // Clean Hall / first preset
  const matRes = runAcousticAnalysis(
    { nodes: preset.nodes as any, edges: preset.edges as any, presetName: preset.name },
    {
      sampleRate: 48000,
      durationSec: 0.5,
      channelMode: 'stereo-matrix',
      limiterMode: 'off',
      temporalSemantics: 'causal_topological_v1',
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );
  assert.equal(matRes.provenance.temporalSemantics, 'causal_topological_v1');
  assert.ok(matRes.render.transferMatrix);
  assert.equal(matRes.render.renderPassCount, 3);
  assert.equal(matRes.render.faultCount, 0);

  const adaptRes = runAcousticAnalysis(
    { nodes: preset.nodes as any, edges: preset.edges as any, presetName: preset.name },
    {
      sampleRate: 48000,
      durationSec: 1.0,
      channelMode: 'dual-mono',
      limiterMode: 'off',
      temporalSemantics: 'causal_topological_v1',
      adaptiveCapture: {
        enabled: true,
        initialDurationSec: 0.5,
        maxDurationSec: 2.0,
        minObservationSec: 0.5,
        residualEnergyDbThreshold: -50,
        windowSec: 0.25,
      },
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );
  assert.equal(adaptRes.provenance.temporalSemantics, 'causal_topological_v1');
  assert.ok(adaptRes.render.adaptiveDiagnostics?.internalBufferEnergyChecked);
  assert.equal(adaptRes.render.faultCount, 0);
});

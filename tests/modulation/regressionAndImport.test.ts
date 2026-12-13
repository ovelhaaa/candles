import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS } from '../../src/config/presets';
import { DIFFUSION_LAB_PRESETS } from '../../src/config/diffusionPresets';
import { STEREO_FDN_LAB_PRESETS } from '../../src/config/stereoFdnPresets';
import { ABSORPTION_LAB_PRESETS } from '../../src/config/absorptionPresets';
import { MODULATION_LAB_PRESETS } from '../../src/config/modulationPresets';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';
import { classifyDspSystem } from '../../src/dsp/analysis/diagnostics/systemClassifier';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';

test('Strict compiler rejection of invalid modulation parameters (non-finite, negative depth, bad seed, mismatched perLine arrays)', () => {
  const makeBadGraph = (badParams: Record<string, unknown>) => {
    const params: Record<string, { value: unknown }> = {
      dimension: { value: 4 },
      modulationEnabled: { value: 1 },
      modulationMode: { value: 2 },
      modDepthMs: { value: 0.4 },
      modRateHz: { value: 0.5 },
      modSeed: { value: 3401 },
    };
    for (const [k, v] of Object.entries(badParams)) params[k] = { value: v };
    return {
      nodes: [
        { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: { label: 'In', params: {} } },
        { id: 'fdn', type: 'stereoFdn', position: { x: 200, y: 0 }, data: { label: 'FDN', params } },
        { id: 'out', type: 'audioOut', position: { x: 400, y: 0 }, data: { label: 'Out', params: {} } },
      ],
      edges: [
        { id: 'e1', source: 'in', sourceHandle: 'out-1', target: 'fdn', targetHandle: 'in-1' },
        { id: 'e2', source: 'fdn', sourceHandle: 'out-1', target: 'out', targetHandle: 'in-1' },
      ],
    };
  };

  const invalidCases: Array<{ label: string; params: Record<string, unknown> }> = [
    { label: 'NaN modDepthMs', params: { modDepthMs: Number.NaN } },
    { label: 'negative modDepthMs', params: { modDepthMs: -0.5 } },
    { label: 'invalid modSeed < 1', params: { modSeed: 0 } },
    { label: 'mismatched perLineDepthMs length', params: { perLineDepthMs: [0.3, 0.4] } },
    { label: 'mismatched perLineRateHz length', params: { perLineRateHz: [0.4, 0.5, 0.6] } },
    { label: 'out-of-range modInterpolation', params: { modInterpolation: 99 } },
  ];

  for (const tc of invalidCases) {
    const g = makeBadGraph(tc.params);
    const res = compileVisualGraph(g.nodes, g.edges, {}, {
      sampleRate: 48000,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    });
    assert.equal(res.ok, false, `Expected strict rejection for ${tc.label}`);
  }
});

test('All 31 prior presets remain intact (9 Classic + 7 Diffusion + 7 Stereo FDN + 8 Absorption) and all 7 new M3.4 presets compile & execute cleanly', () => {
  assert.equal(PRESETS.length, 9);
  assert.equal(DIFFUSION_LAB_PRESETS.length, 7);
  assert.equal(STEREO_FDN_LAB_PRESETS.length, 7);
  assert.equal(ABSORPTION_LAB_PRESETS.length, 8);
  assert.equal(MODULATION_LAB_PRESETS.length, 7);

  // Every M3.4 preset compiles cleanly under Compact profile, classifies as LTV, and Compact Signature presets stay <= 32 KiB delay RAM!
  for (const preset of MODULATION_LAB_PRESETS) {
    assert.equal(preset.collection, 'modulation_lab_m3_4');
    assert.equal(preset.experimental, true);
    assert.equal(preset.temporalSemantics, 'causal_topological_v1');
    assert.equal(preset.systemClassExpected, 'LTV');
    assert.equal(preset.listeningStatus, 'LISTENING_QUALIFICATION_PENDING');

    const norm = normalizeDspGraph(preset.nodes, preset.edges, {});
    const cls = classifyDspSystem(norm.graph!, 48000, false, 'causal_topological_v1');
    assert.equal(cls.classification, 'LTV', `Preset ${preset.id} must classify as LTV`);

    const compiled = compileVisualGraph(preset.nodes, preset.edges, {}, {
      sampleRate: 48000,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    });
    assert.equal(compiled.ok, true, `Preset ${preset.id} failed causal compile`);

    const exec = createCausalExecutor();
    const prep = exec.prepare(compiled.ir!, { enableParamSmoothing: false });
    assert.equal(prep.ok, true, `Preset ${preset.id} failed prepare`);

    const delayBytes = exec.getMemoryStats().delayBufferBytes;
    if (preset.id.startsWith('m34-compact-signature-')) {
      assert.ok(
        delayBytes <= 32 * 1024,
        `Compact Signature preset ${preset.id} exceeded 32 KiB delay RAM: ${delayBytes} B`,
      );
    }

    const inL = new Float32Array(2048);
    const inR = new Float32Array(2048);
    inL[0] = 0.8;
    inR[0] = 0.8;
    const outL = new Float32Array(2048);
    const outR = new Float32Array(2048);
    exec.processBlock(inL, inR, outL, outR, 2048);

    let peak = 0;
    for (let i = 0; i < 2048; i++) {
      assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]));
      peak = Math.max(peak, Math.abs(outL[i]), Math.abs(outR[i]));
    }
    assert.ok(peak > 1e-4 && peak < 15, `Preset ${preset.id} produced unexpected peak ${peak}`);
    assert.equal(exec.getDiagnostics().nonFiniteCount, 0);
  }
});

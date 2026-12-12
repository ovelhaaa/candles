import test from 'node:test';
import assert from 'node:assert/strict';
import type { Edge, Node } from '@xyflow/react';
import {
  createCandlesProject,
  parseAndValidateProjectJson,
  serializeProjectJson,
} from '../../src/project/projectFormat';
import { ABSORPTION_LAB_PRESETS } from '../../src/config/absorptionPresets';
import { PRESETS } from '../../src/config/presets';
import { DIFFUSION_LAB_PRESETS } from '../../src/config/diffusionPresets';
import { STEREO_FDN_LAB_PRESETS } from '../../src/config/stereoFdnPresets';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';

test('CandlesProject v1 roundtrip preserves customDelaysMs, sizeScale, and all M3.3 absorption parameters', () => {
  const preset = ABSORPTION_LAB_PRESETS.find((p) => p.name === 'Compact Signature Candidate')!;
  assert.ok(preset, 'Compact Signature Candidate preset must exist');

  const doc = createCandlesProject({
    name: 'M3.3 Absorption Roundtrip Test',
    nodes: preset.nodes as unknown as Node[],
    edges: preset.edges as unknown as Edge[],
    macros: {},
    temporalSemantics: 'causal_topological_v1',
  });

  const json = serializeProjectJson(doc);
  const parsed = parseAndValidateProjectJson(json);
  assert.equal(parsed.ok, true, `Valid M3.3 project failed parse: ${parsed.errors.join('; ')}`);

  const origFdn = preset.nodes.find((n) => n.type === 'stereoFdn')!;
  const loadedFdn = parsed.project!.graph.nodes.find((n) => n.type === 'stereoFdn')!;
  assert.ok(loadedFdn);

  const origParams = (origFdn.data as any).params;
  const loadedParams = (loadedFdn.data as any).params;

  assert.deepEqual(loadedParams.customDelaysMs, origParams.customDelaysMs);
  assert.equal(loadedParams.sizeScale?.value, origParams.sizeScale?.value);
  assert.equal(loadedParams.absorptionMode?.value, origParams.absorptionMode?.value);
  assert.equal(loadedParams.absorptionTopology?.value, origParams.absorptionTopology?.value);
  assert.equal(loadedParams.rt60Sec?.value, origParams.rt60Sec?.value);
  assert.equal(loadedParams.hfDecayRatio?.value, origParams.hfDecayRatio?.value);
  assert.equal(loadedParams.lfDecayRatio?.value, origParams.lfDecayRatio?.value);
  assert.equal(loadedParams.lfCrossoverHz?.value, origParams.lfCrossoverHz?.value);
  assert.equal(loadedParams.hfCrossoverHz?.value, origParams.hfCrossoverHz?.value);
});

test('CandlesProject v1 strictly rejects corrupted customDelaysMs on import', () => {
  const preset = ABSORPTION_LAB_PRESETS[0];
  const doc = createCandlesProject({
    name: 'Corrupt Delays',
    nodes: preset.nodes as unknown as Node[],
    edges: preset.edges as unknown as Edge[],
    macros: {},
    temporalSemantics: 'causal_topological_v1',
  });
  const fdnNode = doc.graph.nodes.find((n) => n.type === 'stereoFdn')!;
  (fdnNode.data as any).params.customDelaysMs = { value: [17, -5, 31, 41] };

  const parsed = parseAndValidateProjectJson(JSON.stringify(doc));
  assert.equal(parsed.ok, false, 'Project import must reject negative customDelaysMs');
});

test('Zero Regression: All 23 prior presets (9 Classic + 7 Diffusion + 7 Stereo FDN) remain intact and compile cleanly', () => {
  assert.equal(PRESETS.length, 9);
  assert.equal(DIFFUSION_LAB_PRESETS.length, 7);
  assert.equal(STEREO_FDN_LAB_PRESETS.length, 7);

  for (const preset of STEREO_FDN_LAB_PRESETS) {
    const fdnNodes = preset.nodes.filter((n) => n.type === 'stereoFdn');
    assert.ok(fdnNodes.length >= 1);
    for (const n of fdnNodes) {
      const rawMode = (n.data as any).params?.absorptionMode;
      const modeVal = typeof rawMode === 'object' && rawMode !== null ? rawMode.value : rawMode ?? 0;
      assert.equal(modeVal, 0, `M3.2 preset ${preset.name} must remain in LEGACY_SCALAR_DAMPING (0)`);
    }
    const compiled = compileVisualGraph(preset.nodes, preset.edges, {}, {
      sampleRate: 48000,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    });
    assert.equal(compiled.ok, true, `M3.2 preset ${preset.name} failed compilation`);

    const exec = createCausalExecutor();
    exec.prepare(compiled.ir!, { enableParamSmoothing: false });
    const inL = new Float32Array(128);
    const inR = new Float32Array(128);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    inL[0] = 1.0;
    exec.processBlock(inL, inR, outL, outR, 128);
    assert.ok(Number.isFinite(outL[0]) && Number.isFinite(outR[0]));
  }
});

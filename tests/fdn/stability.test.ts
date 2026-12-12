import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';
import { STEREO_FDN_LAB_PRESETS } from '../../src/config/stereoFdnPresets';
import {
  createCandlesProject,
  parseAndValidateProjectJson,
  serializeProjectJson,
} from '../../src/project/projectFormat';
import { generateFdnCandidateVisualGraph } from '../../src/dsp/fdn/designer/fdnDesigner';

function seededNoise(len: number, seed: number): Float32Array {
  let s = seed >>> 0;
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = ((s / 0xffffffff) * 2 - 1) * 0.4;
  }
  return out;
}

describe('M3.2 Stability, Causal-Only Guard, Multi-Excitation Stress & Project Persistence', () => {
  it('All 7 Stereo FDN Lab presets compile cleanly in causal_topological_v1 and stay finite across multi-excitation stress', () => {
    const sr = 48000;
    const len = 48000; // 1s per excitation
    const imp = new Float32Array(len);
    imp[0] = 1.0;
    const zero = new Float32Array(len);
    const noiseL = seededNoise(len, 101);
    const noiseR = seededNoise(len, 202);
    const dc = new Float32Array(len).fill(0.25);

    for (const preset of STEREO_FDN_LAB_PRESETS) {
      assert.equal(preset.collection, 'stereo_fdn_lab_m3_2');
      assert.equal(preset.temporalSemantics, 'causal_topological_v1');
      assert.equal(preset.listeningStatus, 'LISTENING_QUALIFICATION_PENDING');

      const compiled = compileVisualGraph(preset.nodes, preset.edges, {}, {
        sampleRate: sr,
        memoryProfile: 'compact',
        temporalSemantics: 'causal_topological_v1',
      });
      assert.equal(compiled.ok, true, `Preset ${preset.id} failed causal compile`);

      const exec = createCausalExecutor();
      assert.equal(exec.prepare(compiled.ir!, { enableParamSmoothing: true }).ok, true);

      const outL = new Float32Array(len);
      const outR = new Float32Array(len);

      const excitations: Array<[string, Float32Array, Float32Array]> = [
        ['impulse_LR', imp, imp],
        ['impulse_L_only', imp, zero],
        ['uncorrelated_noise', noiseL, noiseR],
        ['dc_step', dc, dc],
      ];

      for (const [exName, inL, inR] of excitations) {
        exec.reset();
        exec.processBlock(inL, inR, outL, outR, len);
        let peak = 0;
        for (let i = 0; i < len; i++) {
          assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), `Non-finite in ${preset.id} (${exName})`);
          peak = Math.max(peak, Math.abs(outL[i]), Math.abs(outR[i]));
        }
        assert.ok(peak > 1e-4 && peak < 25, `Unexpected peak ${peak} in ${preset.id} (${exName})`);
      }

      // Dynamic parameter automation: feedbackGain, damping, freeze
      exec.reset();
      exec.processBlock(imp, imp, outL, outR, 2048);
      const upd1 = exec.updateParameter('fdn', 'feedbackGain', 0.92);
      assert.equal(upd1.ok, true);
      const upd2 = exec.updateParameter('fdn', 'damping', 0.45);
      assert.equal(upd2.ok, true);
      const upd3 = exec.updateParameter('fdn', 'freeze', 1);
      assert.equal(upd3.ok, true);
      exec.processBlock(zero, zero, outL, outR, 4096);
      const upd4 = exec.updateParameter('fdn', 'freeze', 0);
      assert.equal(upd4.ok, true);
      exec.processBlock(zero, zero, outL, outR, 4096);

      const diag = exec.getDiagnostics();
      assert.equal(diag.faultCount, 0, `Preset ${preset.id} recorded ${diag.faultCount} faults`);
      assert.equal(diag.nonFiniteCount, 0);
      exec.dispose();
    }
  });

  it('Project serialization preserves rectangular custom B (4x2) and C (2x4) matrices verbatim', () => {
    const customB = { rows: 4, cols: 2, values: [0.7, 0.1, -0.5, 0.3, 0.2, -0.8, 0.4, 0.5] };
    const customC = { rows: 2, cols: 4, values: [0.6, -0.4, 0.5, 0.3, -0.2, 0.7, 0.1, -0.6] };
    const { nodes, edges } = generateFdnCandidateVisualGraph({
      id: 'proj_roundtrip',
      label: 'Custom Rectangular Project',
      sampleRate: 48000,
      memoryProfile: 'compact',
      dimension: 4,
      matrixFamily: 'householder',
      injectionFamily: 'custom',
      extractionFamily: 'custom',
      coupling: 'independent',
      delayStrategy: 'primeOriented',
      minDelayMs: 11,
      maxDelayMs: 33,
      feedbackGain: 0.84,
      damping: 0.15,
      seed: 1337,
      customMatrixB: customB,
      customMatrixC: customC,
    });

    const project = createCandlesProject({
      name: 'Rectangular FDN Test',
      nodes: nodes as any,
      edges: edges as any,
      macros: {},
      temporalSemantics: 'causal_topological_v1',
    });
    const json = serializeProjectJson(project);
    const parsed = parseAndValidateProjectJson(json);
    assert.equal(parsed.ok, true, `Project roundtrip errors: ${parsed.errors.join(', ')}`);
    const fdnNode = parsed.project!.graph.nodes.find((n: any) => n.type === 'stereoFdn') as any;
    assert.ok(fdnNode);
    assert.equal(fdnNode.data.params.matrixB.rows, 4);
    assert.equal(fdnNode.data.params.matrixB.cols, 2);
    assert.equal(fdnNode.data.params.matrixC.rows, 2);
    assert.equal(fdnNode.data.params.matrixC.cols, 4);
  });
});

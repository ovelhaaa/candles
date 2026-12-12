import test from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { prepareCausalPlan } from '../../src/dsp/executor/preparation/preparePlan';
import { CandlesCausalExecutor } from '../../src/dsp/executor/runtime/causalExecutor';
import { classifyDspSystemStatic } from '../../src/dsp/analysis/diagnostics/systemClassifier';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { DIFFUSION_LAB_PRESETS } from '../../src/config/diffusionPresets';
import { NODE_TYPES } from '../../src/config/nodeTypes';

test('M3.1.10 & M3.1.12 — modAllpass is classified LTV when active, LTI when modDepthMs=0, and stays finite for 30s', () => {
  const sampleRate = 48000;
  const makeModGraph = (modRateHz: number, modDepthMs: number) => {
    const def = JSON.parse(JSON.stringify(NODE_TYPES.modAllpass));
    def.params.delayMs.value = 9.5;
    def.params.gain.value = 0.72;
    def.params.modRateHz.value = modRateHz;
    def.params.modDepthMs.value = modDepthMs;
    return {
      nodes: [
        { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: JSON.parse(JSON.stringify(NODE_TYPES.audioIn)) },
        { id: 'ma', type: 'modAllpass', position: { x: 200, y: 0 }, data: def },
        { id: 'out', type: 'audioOut', position: { x: 400, y: 0 }, data: { ...JSON.parse(JSON.stringify(NODE_TYPES.audioOut)), params: { gain: { value: 1 }, limiter: { value: 0 } } } },
      ],
      edges: [
        { id: 'e1', source: 'in', target: 'ma', sourceHandle: 'out', targetHandle: 'in-1' },
        { id: 'e2', source: 'ma', target: 'out', sourceHandle: 'out', targetHandle: 'in' },
      ],
    };
  };

  // Active modulation -> LTV
  const gLtv = makeModGraph(0.65, 0.85);
  const clsLtv = classifyDspSystemStatic(normalizeDspGraph(gLtv.nodes, gLtv.edges, {}).graph);
  assert.equal(clsLtv.classification, 'LTV');

  // Zero modulation depth -> LTI
  const gLti = makeModGraph(0.65, 0.0);
  const clsLti = classifyDspSystemStatic(normalizeDspGraph(gLti.nodes, gLti.edges, {}).graph);
  assert.equal(clsLti.classification, 'LTI');

  // 30-second stability test with limiter OFF
  const compiled = compileVisualGraph(gLtv.nodes, gLtv.edges, {}, {
    sampleRate,
    memoryProfile: 'flexible',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.equal(compiled.ok, true);
  const exec = new CandlesCausalExecutor();
  const prep = exec.prepare(compiled.ir!, { interpolationMode: 'cubic' });
  assert.equal(prep.ok, true);

  const block = 128;
  const totalBlocks = Math.ceil((sampleRate * 30) / block);
  const inL = new Float32Array(block);
  const inR = new Float32Array(block);
  const outL = new Float32Array(block);
  const outR = new Float32Array(block);

  let maxPeak = 0;
  let nonFinite = 0;
  for (let b = 0; b < totalBlocks; b++) {
    inL.fill(0);
    inR.fill(0);
    if (b === 0) {
      inL[0] = 1.0;
      inR[0] = 1.0;
    } else if (b < 200) {
      // Periodic gentle impulse train
      if (b % 40 === 0) {
        inL[0] = 0.25;
        inR[0] = -0.25;
      }
    }
    exec.processBlock(inL, inR, outL, outR, block);
    for (let i = 0; i < block; i++) {
      if (!Number.isFinite(outL[i]) || !Number.isFinite(outR[i])) nonFinite++;
      const p = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
      if (p > maxPeak) maxPeak = p;
    }
  }
  assert.equal(nonFinite, 0, 'Zero NaN/Inf allowed over 30s modulated allpass run');
  assert.ok(maxPeak > 0.1 && maxPeak < 8.0, `Bounded output peak expected, got ${maxPeak}`);
});

test('M3.1.12 — Live update exceeding modAllpass buffer capacity rejects synchronously when allowSynchronousResize=false', () => {
  const sampleRate = 48000;
  const def = JSON.parse(JSON.stringify(NODE_TYPES.modAllpass));
  def.params.delayMs.value = 5.0;
  def.params.modDepthMs.value = 0.5;
  const nodes = [
    { id: 'in', type: 'audioIn', position: { x: 0, y: 0 }, data: JSON.parse(JSON.stringify(NODE_TYPES.audioIn)) },
    { id: 'ma', type: 'modAllpass', position: { x: 200, y: 0 }, data: def },
    { id: 'out', type: 'audioOut', position: { x: 400, y: 0 }, data: JSON.parse(JSON.stringify(NODE_TYPES.audioOut)) },
  ];
  const edges = [
    { id: 'e1', source: 'in', target: 'ma', sourceHandle: 'out', targetHandle: 'in-1' },
    { id: 'e2', source: 'ma', target: 'out', sourceHandle: 'out', targetHandle: 'in' },
  ];
  const c = compileVisualGraph(nodes, edges, {}, {
    sampleRate,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  assert.equal(c.ok, true);
  const exec = new CandlesCausalExecutor();
  const p = exec.prepare(c.ir!, { interpolationMode: 'cubic' });
  assert.equal(p.ok, true);

  // Request a huge delay jump far beyond compact allocated buffer -> MUST reject rather than allocate in audio thread!
  const upd = exec.updateParameter('ma', 'delayMs', 85.0, { allowSynchronousResize: false });
  assert.equal(upd.ok, false);
  assert.equal(upd.policyAction, 'BUFFER_RESIZE_REQUIRED');
});

test('M3.1.24 — All 7 Diffusion Lab presets compile causally and stay finite/bounded over 30s (limiter OFF)', () => {
  const sampleRate = 48000;
  const block = 128;
  const totalBlocks = Math.ceil((sampleRate * 30) / block);
  const inL = new Float32Array(block);
  const inR = new Float32Array(block);
  const outL = new Float32Array(block);
  const outR = new Float32Array(block);

  for (const preset of DIFFUSION_LAB_PRESETS) {
    const c = compileVisualGraph(preset.nodes, preset.edges, {}, {
      sampleRate,
      memoryProfile: 'flexible',
      temporalSemantics: 'causal_topological_v1',
      presetName: preset.name,
    });
    assert.equal(c.ok, true, `Preset "${preset.name}" must compile causally`);
    const exec = new CandlesCausalExecutor();
    const p = exec.prepare(c.ir!, { interpolationMode: 'cubic' });
    assert.equal(p.ok, true, `Preset "${preset.name}" must prepare cleanly`);
    let maxPeak = 0;
    let tailPeak = 0;
    let nonFinite = 0;

    for (let b = 0; b < totalBlocks; b++) {
      inL.fill(0);
      inR.fill(0);
      if (b === 0) {
        inL[0] = 1.0;
        inR[0] = 1.0;
      }
      exec.processBlock(inL, inR, outL, outR, block);
      for (let i = 0; i < block; i++) {
        if (!Number.isFinite(outL[i]) || !Number.isFinite(outR[i])) nonFinite++;
        const a = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
        if (a > maxPeak) maxPeak = a;
        if (b >= totalBlocks - 10) {
          if (a > tailPeak) tailPeak = a;
        }
      }
    }
    assert.equal(nonFinite, 0, `${preset.name}: zero NaN/Inf`);
    assert.ok(maxPeak > 0.05 && maxPeak < 12.0, `${preset.name}: bounded peak ${maxPeak}`);
    assert.ok(tailPeak < 0.05, `${preset.name}: 30s tail must decay safely, got ${tailPeak}`);
  }
});

test('M3.2.0-H — Expanded 7-preset Diffusion Lab multi-excitation stability (noise->silence, impulses, sine, asymmetric L/R, param sweeps, near-limit)', () => {
  const sampleRate = 48000;
  const block = 128;
  const totalSec = 3.0;
  const totalBlocks = Math.ceil((sampleRate * totalSec) / block);
  const inL = new Float32Array(block);
  const inR = new Float32Array(block);
  const outL = new Float32Array(block);
  const outR = new Float32Array(block);

  // Deterministic PRNG for reproducible white noise bursts
  let seed = 0x5eed1234;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  const excitations = ['noiseToSilence', 'repeatedImpulses', 'sinusoid', 'asymmetricLR'] as const;

  for (const preset of DIFFUSION_LAB_PRESETS) {
    const c = compileVisualGraph(preset.nodes, preset.edges, {}, {
      sampleRate,
      memoryProfile: 'flexible',
      temporalSemantics: 'causal_topological_v1',
      presetName: preset.name,
    });
    assert.equal(c.ok, true, `${preset.name}: compile ok`);

    for (const exc of excitations) {
      const exec = new CandlesCausalExecutor();
      const prep = exec.prepare(c.ir!, { interpolationMode: 'cubic', telemetryMode: 'offline' });
      assert.equal(prep.ok, true, `${preset.name}/${exc}: prepare ok`);

      let maxPeak = 0;
      let nonFinite = 0;
      let sampleIdx = 0;

      for (let b = 0; b < totalBlocks; b++) {
        const tSec = (b * block) / sampleRate;
        for (let i = 0; i < block; i++, sampleIdx++) {
          if (exc === 'noiseToSilence') {
            if (tSec < 0.75) {
              inL[i] = nextRand() * 0.25;
              inR[i] = nextRand() * 0.25;
            } else {
              inL[i] = 0;
              inR[i] = 0;
            }
          } else if (exc === 'repeatedImpulses') {
            inL[i] = sampleIdx % 2400 === 0 && tSec < 1.5 ? 0.8 : 0;
            inR[i] = sampleIdx % 2400 === 1200 && tSec < 1.5 ? -0.8 : 0;
          } else if (exc === 'sinusoid') {
            const ph = (2 * Math.PI * 440 * sampleIdx) / sampleRate;
            inL[i] = tSec < 1.0 ? 0.35 * Math.sin(ph) : 0;
            inR[i] = tSec < 1.0 ? 0.35 * Math.cos(ph) : 0;
          } else {
            // asymmetricLR: strong L burst, quiet inverted R burst
            inL[i] = tSec < 0.5 ? nextRand() * 0.45 : 0;
            inR[i] = tSec >= 0.25 && tSec < 0.75 ? -0.08 * Math.sin((2 * Math.PI * 880 * sampleIdx) / sampleRate) : 0;
          }
        }

        // Valid live parameter sweep & near-limit gain probe on diffuserBank / allpass / modAllpass
        if (b === 30 || b === 60) {
          for (const node of preset.nodes) {
            if (node.type === 'diffuserBank' || node.type === 'modAllpass' || node.type === 'allpass') {
              const targetGain = b === 30 ? 0.78 : 0.62;
              exec.updateParameter(node.id, 'gain', targetGain, { allowSynchronousResize: false });
            }
          }
        }

        exec.processBlock(inL, inR, outL, outR, block);
        for (let i = 0; i < block; i++) {
          if (!Number.isFinite(outL[i]) || !Number.isFinite(outR[i])) nonFinite++;
          const a = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
          if (a > maxPeak) maxPeak = a;
        }
      }

      const diag = exec.getDiagnostics();
      assert.equal(nonFinite, 0, `${preset.name}/${exc}: zero NaN/Inf`);
      assert.equal(diag.faultCount, 0, `${preset.name}/${exc}: zero runtime faults`);
      assert.ok(maxPeak > 1e-4 && maxPeak < 16.0, `${preset.name}/${exc}: bounded peak (${maxPeak})`);
    }
  }
});

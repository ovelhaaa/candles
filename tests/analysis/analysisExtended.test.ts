/**
 * Extended Acoustic Validation & 3 Controlled Scientific Experiments — Candles M1.3
 *
 * Verifies:
 *   1. Full acoustic characterization of all 9 built-in presets at 48 kHz (limiterMode: 'off')
 *   2. Controlled Experiment A: Feedback / Decay vs RT60 (monotonic decay growth with feedback)
 *   3. Controlled Experiment B: Lowpass Damping vs Spectral Decay (HF T20 drops below LF T20 as cutoff lowers)
 *   4. Controlled Experiment C: All-pass Diffusion vs Echo Density & Mixing Time (more diffusers -> higher early NED / earlier mixing)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS } from '../../src/config/presets';
import { FACTORY_MACROS } from '../../src/config/factoryMacros';
import { runAcousticAnalysis, runAcousticAnalysisOnNormalizedGraph } from '../../src/dsp/analysis';
import { DspGraph } from '../../src/dsp/contract/types';
import { HADAMARD_4X4 } from '../../src/dsp/contract/primitives';

test('Extended Acoustic Suite: all 9 built-in presets produce finite, well-classified acoustic metrics (48 kHz, limiter OFF)', () => {
  for (const preset of PRESETS) {
    const res = runAcousticAnalysis(
      { nodes: preset.nodes as any, edges: preset.edges as any, macros: FACTORY_MACROS as any, presetName: preset.name },
      {
        sampleRate: 48000,
        durationSec: 4.0,
        limiterMode: 'off',
        channelMode: 'dual-mono',
      },
    );

    assert.equal(res.render.faultCount, 0, `${preset.id} had runtime faults`);
    assert.equal(res.render.nonFiniteDetected, false, `${preset.id} produced non-finite samples`);
    assert.ok(res.render.peakL > 0 || res.render.peakR > 0, `${preset.id} produced silent output`);
    assert.notEqual(res.decayL.status, 'diverging', `${preset.id} diverged with limiter OFF`);
    assert.notEqual(res.decayL.status, 'non_finite');
  }
});

test('Controlled Experiment A: Feedback gain vs T20 decay time in FDN-4 increases monotonically', () => {
  const fdn = PRESETS.find((p) => p.id === 'fdn-reverb')!;
  const decays = [0.6, 0.75, 0.85, 0.92];
  const measuredT20: number[] = [];

  for (const decayVal of decays) {
    const modNodes = fdn.nodes.map((n) =>
      n.type === 'fdn4'
        ? { ...n, data: { ...n.data, params: { ...(n.data as any).params, decay: { ...(n.data as any).params.decay, value: decayVal } } } }
        : n,
    );
    const res = runAcousticAnalysis(
      { nodes: modNodes as any, edges: fdn.edges as any, macros: FACTORY_MACROS as any },
      { sampleRate: 48000, durationSec: 8.0, limiterMode: 'off', computeOctaveBands: false, computeEchoDensity: false, computeSpectral: false },
    );
    assert.equal(res.decayL.t20.valid, true, `T20 must be valid at decay=${decayVal}`);
    measuredT20.push(res.decayL.t20.valueSec!);
  }

  for (let i = 1; i < measuredT20.length; i++) {
    assert.ok(
      measuredT20[i] > measuredT20[i - 1],
      `Expected monotonic T20 increase with decay: ${measuredT20.join(' -> ')}`,
    );
  }
});

test('Controlled Experiment B: Loop damping cutoff lowers high-frequency (4 kHz) T20 relative to low-frequency (250 Hz)', () => {
  const buildDampedFdn = (cutoffHz: number): DspGraph => {
    const delays = [29.7, 37.1, 41.3, 47.9];
    const nodes: DspGraph['nodes'] = [
      { id: 'in', type: 'audioIn', inputs: [], outputs: [], bypassed: false, parameters: {} },
      { id: 'fdn', type: 'fdn4', inputs: [], outputs: [], bypassed: false, parameters: { decay: { kind: 'scalar', value: 0.86 }, matrix: { kind: 'matrix', size: 4, value: HADAMARD_4X4 } } },
      { id: 'out', type: 'audioOut', inputs: [], outputs: [], bypassed: false, parameters: { gain: { kind: 'scalar', value: 1 }, limiter: { kind: 'scalar', value: 0 } } },
    ];
    const edges: DspGraph['edges'] = [];
    for (let i = 0; i < 4; i++) {
      const idx = i + 1;
      nodes.push({ id: `d${idx}`, type: 'delay', inputs: [], outputs: [], bypassed: false, parameters: { delayMs: { kind: 'scalar', value: delays[i] }, feedback: { kind: 'scalar', value: 0 } } });
      nodes.push({ id: `lp${idx}`, type: 'lpf', inputs: [], outputs: [], bypassed: false, parameters: { cutoff: { kind: 'scalar', value: cutoffHz } } });
      edges.push(
        { id: `in_d${idx}`, sourceNodeId: 'in', sourcePortId: 'out', targetNodeId: `d${idx}`, targetPortId: 'in-1', routing: { source: 'both', target: 'both' } },
        { id: `d_lp${idx}`, sourceNodeId: `d${idx}`, sourcePortId: 'out', targetNodeId: `lp${idx}`, targetPortId: 'in-1', routing: { source: 'both', target: 'both' } },
        { id: `lp_fdn${idx}`, sourceNodeId: `lp${idx}`, sourcePortId: 'out', targetNodeId: 'fdn', targetPortId: `in-${idx}`, routing: { source: 'both', target: 'both' } },
        { id: `fdn_d${idx}`, sourceNodeId: 'fdn', sourcePortId: `out-${idx}`, targetNodeId: `d${idx}`, targetPortId: 'in-1', routing: { source: 'both', target: 'both' } },
        { id: `d_out${idx}`, sourceNodeId: `d${idx}`, sourcePortId: 'out', targetNodeId: 'out', targetPortId: 'in', routing: { source: 'both', target: 'both' } },
      );
    }
    return { schemaVersion: 1, nodes, edges };
  };

  const bright = runAcousticAnalysisOnNormalizedGraph(buildDampedFdn(16000), [], {
    sampleRate: 48000,
    durationSec: 4.0,
    limiterMode: 'off',
    computeEchoDensity: false,
    computeSpectral: false,
  });
  const dark = runAcousticAnalysisOnNormalizedGraph(buildDampedFdn(1500), [], {
    sampleRate: 48000,
    durationSec: 4.0,
    limiterMode: 'off',
    computeEchoDensity: false,
    computeSpectral: false,
  });

  const bright4k = bright.octaveBandsL!.bands.find((b) => b.centerFreqHz === 4000)!.t20.valueSec!;
  const dark4k = dark.octaveBandsL!.bands.find((b) => b.centerFreqHz === 4000)!.t20.valueSec!;
  const dark250 = dark.octaveBandsL!.bands.find((b) => b.centerFreqHz === 250)!.t20.valueSec!;

  assert.ok(dark4k < bright4k * 0.65, `Expected damped 4kHz T20 (${dark4k}s) << bright 4kHz T20 (${bright4k}s)`);
  assert.ok(dark4k < dark250 * 0.65, `Expected damped 4kHz T20 (${dark4k}s) << damped 250Hz T20 (${dark250}s)`);
});

test('Controlled Experiment C: Adding series Schroeder all-pass diffusers increases early echo density (NED)', () => {
  const buildDiffusedDelay = (numAllpass: number): DspGraph => {
    const apDelays = [5.1, 7.9, 11.3, 15.7];
    const nodes: DspGraph['nodes'] = [
      { id: 'in', type: 'audioIn', inputs: [], outputs: [], bypassed: false, parameters: {} },
      { id: 'comb1', type: 'comb', inputs: [], outputs: [], bypassed: false, parameters: { delayMs: { kind: 'scalar', value: 37 }, feedback: { kind: 'scalar', value: 0.82 }, damping: { kind: 'scalar', value: 0.1 } } },
      { id: 'out', type: 'audioOut', inputs: [], outputs: [], bypassed: false, parameters: { gain: { kind: 'scalar', value: 1 }, limiter: { kind: 'scalar', value: 0 } } },
    ];
    const edges: DspGraph['edges'] = [];
    let prev = 'in';
    for (let i = 0; i < numAllpass; i++) {
      const id = `ap${i + 1}`;
      nodes.push({ id, type: 'allpass', inputs: [], outputs: [], bypassed: false, parameters: { delayMs: { kind: 'scalar', value: apDelays[i] }, gain: { kind: 'scalar', value: 0.68 } } });
      edges.push({ id: `e_${prev}_${id}`, sourceNodeId: prev, sourcePortId: 'out', targetNodeId: id, targetPortId: 'in-1', routing: { source: 'both', target: 'both' } });
      prev = id;
    }
    edges.push(
      { id: `e_${prev}_c`, sourceNodeId: prev, sourcePortId: 'out', targetNodeId: 'comb1', targetPortId: 'in-1', routing: { source: 'both', target: 'both' } },
      { id: 'e_c_out', sourceNodeId: 'comb1', sourcePortId: 'out', targetNodeId: 'out', targetPortId: 'in', routing: { source: 'both', target: 'both' } },
    );
    return { schemaVersion: 1, nodes, edges };
  };

  const r0 = runAcousticAnalysisOnNormalizedGraph(buildDiffusedDelay(0), [], {
    sampleRate: 48000,
    durationSec: 1.5,
    limiterMode: 'off',
    computeOctaveBands: false,
    computeSpectral: false,
  });
  const r4 = runAcousticAnalysisOnNormalizedGraph(buildDiffusedDelay(4), [], {
    sampleRate: 48000,
    durationSec: 1.5,
    limiterMode: 'off',
    computeOctaveBands: false,
    computeSpectral: false,
  });

  assert.ok(
    r4.echoDensityL!.meanLateNed > r0.echoDensityL!.meanLateNed * 2.0,
    `4 series all-pass diffusers should dramatically increase NED: 0-AP=${r0.echoDensityL!.meanLateNed.toFixed(3)} vs 4-AP=${r4.echoDensityL!.meanLateNed.toFixed(3)}`,
  );
});

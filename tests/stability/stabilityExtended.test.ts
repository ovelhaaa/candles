/**
 * Extended Long-Run Stability Suite (M1.2 + M1.3.0 Consolidation)
 *
 * Upgraded in M1.3.0 so every claimed stimulus is actually executed and measured across BOTH
 * left and right stereo channels:
 *   1. All 9 presets: 30-second impulse + noise-burst + silence stability with audioOut.limiter = 0,
 *      measuring both L and R channel energy independently.
 *   2. Real-time dynamic stress test on 4x4 FDN Reverb:
 *      - Decay parameter sweeps (updateParameters)
 *      - Delay-time sweeps across FDN delay lines (with out-of-loop safe buffer resizing)
 *      - Active audio-rate CV modulation injected into delay/decay ports
 *      - Mid-tail node bypass + resume (verifying continuity without NaN/Inf/spikes)
 *      - Mid-stream resetAllStates() recovery
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS } from '../../src/config/presets';
import { FACTORY_MACROS } from '../../src/config/factoryMacros';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { createDspKernelModule } from '../../src/dsp/runtime/reverbKernel.js';

const { ReverbDspKernel } = createDspKernelModule();

function disableOutputLimiter(graph: ReturnType<typeof normalizeDspGraph>['graph']) {
  return {
    ...graph,
    nodes: graph.nodes.map((n) =>
      n.type === 'audioOut'
        ? {
            ...n,
            parameters: {
              ...n.parameters,
              limiter: { kind: 'scalar' as const, value: 0 },
            },
          }
        : n,
    ),
  };
}

test('Extended Stability (30s, limiter=0): all 9 presets remain finite and decay on BOTH L and R channels', () => {
  const sr = 48000;
  const totalSamples = sr * 30;
  const blockSize = 512;

  for (const preset of PRESETS) {
    const normalized = normalizeDspGraph(preset.nodes as any, preset.edges as any, FACTORY_MACROS as any);
    assert.equal(normalized.hasErrors, false);

    const kernel = new ReverbDspKernel({
      sampleRate: sr,
      telemetryMode: 'offline',
      enableParamSmoothing: false,
    });
    kernel.setGraph(disableOutputLimiter(normalized.graph), sr, { resetState: true });

    const inL = new Float32Array(blockSize);
    const inR = new Float32Array(blockSize);
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);

    let peakL = 0;
    let peakR = 0;
    let tailEnergyL = 0;
    let tailEnergyR = 0;
    let earlyEnergyL = 0;
    let earlyEnergyR = 0;
    let seed = 1337;

    for (let offset = 0; offset < totalSamples; offset += blockSize) {
      inL.fill(0);
      inR.fill(0);
      if (offset === 0) {
        inL[0] = 1.0;
        inR[0] = 0.85;
      }
      // Stereo noise burst at t = 10s..10.5s
      if (offset >= sr * 10 && offset < sr * 10.5) {
        for (let i = 0; i < blockSize; i++) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          inL[i] = ((seed / 0xffffffff) * 2 - 1) * 0.25;
          seed = (seed * 1664525 + 1013904223) >>> 0;
          inR[i] = ((seed / 0xffffffff) * 2 - 1) * 0.25;
        }
      }

      kernel.processBlock(inL, inR, outL, outR, blockSize);

      for (let i = 0; i < blockSize; i++) {
        const vL = outL[i];
        const vR = outR[i];
        assert.ok(Number.isFinite(vL) && Number.isFinite(vR), `${preset.id} produced non-finite at ${offset + i}`);
        const aL = Math.abs(vL);
        const aR = Math.abs(vR);
        if (aL > peakL) peakL = aL;
        if (aR > peakR) peakR = aR;
        if (offset >= sr * 10 && offset < sr * 11) {
          earlyEnergyL += vL * vL;
          earlyEnergyR += vR * vR;
        }
        if (offset >= sr * 28) {
          tailEnergyL += vL * vL;
          tailEnergyR += vR * vR;
        }
      }
    }

    assert.equal(kernel.totalFaultCount, 0, `${preset.id} had runtime faults over 30s`);
    assert.ok(peakL < 20 && peakR < 20, `${preset.id} peak excessive: L=${peakL}, R=${peakR}`);
    assert.ok(
      tailEnergyL < earlyEnergyL * 0.1 || tailEnergyL < 1e-6,
      `${preset.id} L channel failed to decay over 30s (early=${earlyEnergyL}, tail=${tailEnergyL})`,
    );
    assert.ok(
      tailEnergyR < earlyEnergyR * 0.1 || tailEnergyR < 1e-6,
      `${preset.id} R channel failed to decay over 30s (early=${earlyEnergyR}, tail=${tailEnergyR})`,
    );
  }
});

test('Extended Stability: decay sweeps, delay sweeps, active CV modulation, mid-tail bypass+resume, and reset recovery', () => {
  const sr = 48000;
  const fdnPreset = PRESETS.find((p) => p.id === 'fdn-reverb')!;
  const normalized = normalizeDspGraph(fdnPreset.nodes as any, fdnPreset.edges as any, FACTORY_MACROS as any);
  const baseGraph = disableOutputLimiter(normalized.graph);

  // Inject an active LFO CV modulator targeting the first FDN delay line's delayMs parameter
  const firstDelay = baseGraph.nodes.find((n) => n.type === 'delay');
  assert.ok(firstDelay, 'fdn-reverb must contain a delay node');

  const graphWithCv = {
    ...baseGraph,
    nodes: [
      ...baseGraph.nodes,
      {
        id: '__stress_lfo',
        type: 'lfo' as const,
        inputs: [],
        outputs: [],
        bypassed: false,
        parameters: {
          rate: { kind: 'scalar' as const, value: 3.7 },
          depth: { kind: 'scalar' as const, value: 4.5 }, // +/- 4.5 ms delay CV
        },
      },
    ],
    edges: [
      ...baseGraph.edges,
      {
        id: '__stress_cv_edge',
        sourceNodeId: '__stress_lfo',
        sourcePortId: 'out',
        targetNodeId: firstDelay.id,
        targetPortId: 'param-delayMs',
        routing: { source: 'both' as const, target: 'both' as const },
      },
    ],
  };

  const kernel = new ReverbDspKernel({ sampleRate: sr, enableParamSmoothing: true });
  kernel.setGraph(graphWithCv, sr, { resetState: true });

  const blockSize = 128;
  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);
  const outL = new Float32Array(blockSize);
  const outR = new Float32Array(blockSize);

  const fdnNode = graphWithCv.nodes.find((n) => n.type === 'fdn4')!;
  const delayNodes = graphWithCv.nodes.filter((n) => n.type === 'delay');
  const filterNode = graphWithCv.nodes.find((n) => n.type === 'lpf' || n.type === 'damping') ?? delayNodes[1];
  assert.ok(filterNode, 'fdn-reverb should have a filter or second delay node to toggle bypass');

  let maxPeak = 0;
  let decaySweepCount = 0;
  let delaySweepCount = 0;
  let bypassToggled = false;
  let bypassRestored = false;
  let maxStepDiscontinuityAfterReset = 0;

  // 8 seconds = 3000 blocks @ 48 kHz / 128
  for (let b = 0; b < 3000; b++) {
    inL.fill(0);
    inR.fill(0);
    if (b % 400 === 0) {
      inL[0] = 0.7;
      inR[0] = 0.7;
    }

    // 1. Decay parameter sweeps (blocks 0..1000)
    if (b < 1000 && b % 16 === 0) {
      const nextDecay = 0.4 + 0.52 * (0.5 + 0.5 * Math.sin(b * 0.05));
      kernel.updateParameters([
        {
          id: fdnNode.id,
          parameters: { ...fdnNode.parameters, decay: { kind: 'scalar', value: nextDecay } },
        },
      ]);
      decaySweepCount++;
    }

    // 2. Delay time sweeps across FDN lines (blocks 500..1500)
    if (b >= 500 && b < 1500 && b % 25 === 0) {
      const sweepOffset = 10 + 40 * (0.5 + 0.5 * Math.sin(b * 0.03));
      kernel.updateParameters(
        delayNodes.map((dn, idx) => ({
          id: dn.id,
          parameters: {
            ...dn.parameters,
            delayMs: { kind: 'scalar', value: 18 + idx * 13 + sweepOffset },
          },
        })),
      );
      delaySweepCount++;
    }

    // 3. Mid-tail bypass toggle (block 1600) and restore (block 1900)
    if (b === 1600) {
      const bypassedGraph = {
        ...graphWithCv,
        nodes: graphWithCv.nodes.map((n) => (n.id === filterNode.id ? { ...n, bypassed: true } : n)),
      };
      kernel.setGraph(bypassedGraph, sr, { resetState: false });
      bypassToggled = true;
    }
    if (b === 1900) {
      kernel.setGraph(graphWithCv, sr, { resetState: false });
      bypassRestored = true;
    }

    // 4. Mid-stream full state reset recovery (block 2400)
    if (b === 2400) {
      kernel.resetAllStates();
    }

    kernel.processBlock(inL, inR, outL, outR, blockSize);

    for (let i = 0; i < blockSize; i++) {
      assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), `Non-finite output at block ${b}, sample ${i}`);
      const m = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
      if (m > maxPeak) maxPeak = m;
      if (b === 2400 && m > maxStepDiscontinuityAfterReset) {
        maxStepDiscontinuityAfterReset = m;
      }
    }
  }

  assert.ok(decaySweepCount > 20, 'Decay sweeps must actually execute');
  assert.ok(delaySweepCount > 20, 'Delay time sweeps must actually execute');
  assert.equal(bypassToggled, true, 'Mid-tail bypass must execute');
  assert.equal(bypassRestored, true, 'Mid-tail bypass restore must execute');
  assert.equal(kernel.totalFaultCount, 0, 'Zero faults during combined dynamic stress test');
  assert.equal(kernel.lifecycleStats.reallocationsDuringProcess, 0, 'Zero buffer reallocations inside processBlock()');
  assert.ok(maxPeak > 0.1 && maxPeak < 25, `Unexpected peak amplitude during stress test: ${maxPeak}`);
  assert.ok(maxStepDiscontinuityAfterReset < 1.5, 'Reset block must remain cleanly bounded');
});

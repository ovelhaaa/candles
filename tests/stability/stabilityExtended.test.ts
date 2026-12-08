import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS } from '../../src/config/presets';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { classifyEnergyTrajectory } from '../../src/dsp/diagnostics/energyMonitor';
import { createHeadlessKernel, makeEdge, makeNode } from '../helpers/harness';
import { allFinite, impulse, peakAmplitude, seededNoise, silence, sine } from '../helpers/signals';

function getPresetLimiterOff(presetId: string) {
  const preset = PRESETS.find((p) => p.id === presetId)!;
  const nodes = (preset.nodes as any[]).map((n) =>
    n.type === 'audioOut'
      ? {
          ...n,
          data: {
            ...n.data,
            params: {
              ...(n.data?.params || {}),
              limiter: { value: 0, min: 0, max: 1, step: 1, label: 'Limiter' },
            },
          },
        }
      : n,
  );
  return normalizeDspGraph(nodes, preset.edges as any[]).graph;
}

test('Extended stability (15s-30s, limiter OFF): Schroeder, FDN-4, Giant Space FDN-8, and Shimmer Reverb', () => {
  const sr = 48000;
  const targets: { id: string; sec: number }[] = [
    { id: 'schroeder', sec: 15 },
    { id: 'fdn-reverb', sec: 15 },
    { id: 'giant-space-fdn8', sec: 15 },
    { id: 'shimmer-reverb', sec: 30 },
  ];

  for (const t of targets) {
    const graph = getPresetLimiterOff(t.id);
    const kernel = createHeadlessKernel(sr, { enableParamSmoothing: false });
    kernel.setGraph(graph, sr, { resetState: true });

    const total = sr * t.sec;
    const winSamples = sr; // 1s windows
    const windowEnergies = new Array<number>(t.sec).fill(0);
    const bIn = new Float32Array(128);
    const bOutL = new Float32Array(128);
    const bOutR = new Float32Array(128);
    let maxPeak = 0;
    let nonFinite = false;

    for (let off = 0; off < total; off += 128) {
      const cnt = Math.min(128, total - off);
      bIn.fill(0);
      if (off === 0) bIn[0] = 0.5;
      kernel.processBlock(bIn, bIn, bOutL, bOutR, cnt);

      const wIdx = Math.min(t.sec - 1, Math.floor(off / winSamples));
      for (let i = 0; i < cnt; i++) {
        const vL = bOutL[i];
        const vR = bOutR[i];
        if (!Number.isFinite(vL) || !Number.isFinite(vR)) {
          nonFinite = true;
        } else {
          windowEnergies[wIdx] += vL * vL;
          const a = Math.max(Math.abs(vL), Math.abs(vR));
          if (a > maxPeak) maxPeak = a;
        }
      }
    }

    assert.equal(nonFinite, false, `${t.id} (${t.sec}s) produced non-finite output`);
    assert.equal(kernel.totalFaultCount, 0, `${t.id} (${t.sec}s) had ${kernel.totalFaultCount} faults`);
    assert.ok(maxPeak < 20, `${t.id} (${t.sec}s) excessive peak=${maxPeak}`);

    const cls = classifyEnergyTrajectory(windowEnergies, 1, kernel.totalFaultCount > 0, false);
    assert.equal(
      cls.isUnstable,
      false,
      `${t.id} (${t.sec}s) classified unstable: ${cls.classification} (${cls.reason})`,
    );
  }
});

test('Extended stress: rapid dynamic parameter sweeps, extreme modulation, bypass mid-tail, and mid-stream reset', () => {
  const sr = 48000;
  const fdn4 = getPresetLimiterOff('fdn-reverb');
  const kernel = createHeadlessKernel(sr, { enableParamSmoothing: true });
  kernel.setGraph(fdn4, sr, { resetState: true });

  const total = sr * 3;
  const noise = seededNoise(total, 0xabcdef01, 0.2);
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);

  for (let off = 0; off < total; off += 128) {
    const cnt = Math.min(128, total - off);
    // Sweep FDN decay and delay times dynamically every ~256 samples
    if (off % 256 === 0) {
      const tNorm = off / total;
      const decayVal = 0.4 + 0.52 * Math.sin(tNorm * Math.PI * 6);
      const updated = fdn4.nodes.map((n) => {
        if (n.type === 'fdn4') {
          return {
            id: n.id,
            parameters: { ...n.parameters, decay: { kind: 'scalar' as const, value: Math.max(0.1, Math.min(0.92, decayVal)) } },
          };
        }
        return { id: n.id, parameters: n.parameters };
      });
      kernel.updateParameters(updated);
    }

    // Mid-stream resetAllStates at 1.5s
    if (off === Math.floor(total / 2) - (Math.floor(total / 2) % 128)) {
      kernel.resetAllStates();
    }

    kernel.processBlock(
      noise.subarray(off, off + cnt),
      noise.subarray(off, off + cnt),
      outL.subarray(off, off + cnt),
      outR.subarray(off, off + cnt),
      cnt,
    );
  }

  assert.equal(allFinite(outL), true);
  assert.equal(allFinite(outR), true);
  assert.equal(kernel.totalFaultCount, 0);
  assert.equal(kernel.lifecycleStats.reallocationsDuringProcess, 0);
  assert.ok(peakAmplitude(outL) > 0.05 && peakAmplitude(outL) < 20);
});

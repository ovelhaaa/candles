/**
 * M2.2.39 (Extended) — 15s & 30s Long-Horizon Stability Qualification for All 9 Factory Presets
 * under `causal_topological_v1` with Limiter OFF at 48 kHz.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS } from '../../src/config/presets';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { applyLimiterModeToGraph } from '../../src/dsp/analysis/render/offlineRenderer';
import { compileAndPrepareCausalExecutor } from '../../src/dsp/executor';

test('M2.2.39 Extended: All 9 factory presets remain finite, bounded, and fault-free for 15s and 30s (limiter OFF @ 48 kHz)', () => {
  const sr = 48000;
  const samples15s = sr * 15;
  const samples30s = sr * 30;
  const bs = 512;

  const inL = new Float32Array(bs);
  const inR = new Float32Array(bs);
  const outL = new Float32Array(bs);
  const outR = new Float32Array(bs);

  for (const preset of PRESETS) {
    const norm = normalizeDspGraph(preset.nodes as any, preset.edges as any, {});
    assert.equal(norm.hasErrors, false);
    const limiterOff = applyLimiterModeToGraph(norm.graph, 'off');

    const built = compileAndPrepareCausalExecutor(
      limiterOff,
      { sampleRate: sr, memoryProfile: 'flexible' },
      { telemetryMode: 'offline', enableParamSmoothing: false },
    );
    assert.equal(built.compileResult.ok, true, `${preset.name} failed causal compile`);
    const exec = built.executor!;

    let peak15s = 0;
    let peak30s = 0;
    let rmsEnd = 0;
    let rmsEndCount = 0;

    for (let off = 0; off < samples30s; off += bs) {
      inL.fill(0);
      inR.fill(0);
      if (off === 0) {
        inL[0] = 1.0;
        inR[0] = 1.0;
      }
      const cnt = Math.min(bs, samples30s - off);
      exec.processBlock(inL, inR, outL, outR, cnt);
      for (let i = 0; i < cnt; i++) {
        const vL = outL[i];
        const vR = outR[i];
        assert.ok(Number.isFinite(vL) && Number.isFinite(vR), `${preset.name} non-finite at sample ${off + i}`);
        const a = Math.max(Math.abs(vL), Math.abs(vR));
        if (off + i < samples15s && a > peak15s) peak15s = a;
        if (a > peak30s) peak30s = a;
        if (off + i >= samples30s - sr) {
          rmsEnd += 0.5 * (vL * vL + vR * vR);
          rmsEndCount++;
        }
      }
    }

    const diag = exec.getDiagnostics();
    assert.equal(diag.faultCount, 0, `${preset.name} had ${diag.faultCount} faults over 30s`);
    assert.ok(peak15s > 1e-4 && peak15s < 25, `${preset.name} unexpected 15s peak=${peak15s}`);
    assert.ok(peak30s < 25, `${preset.name} diverged over 30s: peak=${peak30s}`);
    const tailRms = Math.sqrt(rmsEnd / Math.max(1, rmsEndCount));
    assert.ok(Number.isFinite(tailRms) && tailRms < 5, `${preset.name} tail RMS unbounded: ${tailRms}`);
  }
});

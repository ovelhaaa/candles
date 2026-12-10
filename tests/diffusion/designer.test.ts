import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_DESIGNER_SPEC,
  DiffusionTopologyFamily,
  evaluateDiffusionCandidate,
  evaluateGuardedMixingTime,
  exportSweepToCsv,
  exportSweepToJson,
  runBoundedParameterSweep,
} from '../../src/dsp/diffusion';

test('M3.1.18 — Guarded Mixing-Time returns valid=false and null on silent or unmixed IRs', () => {
  const silent = new Float32Array(24000);
  const resSilent = evaluateGuardedMixingTime(silent, 48000);
  assert.equal(resSilent.valid, false);
  assert.equal(resSilent.mixingTimeMs, null);
  assert.equal(resSilent.invalidReason, 'INSUFFICIENT_SIGNAL_ENERGY');

  // Single unit impulse has zero diffuse tail -> must NOT claim a valid mixing time!
  const dryImp = new Float32Array(24000);
  dryImp[0] = 1.0;
  const resDry = evaluateGuardedMixingTime(dryImp, 48000);
  assert.equal(resDry.valid, false);
  assert.equal(resDry.mixingTimeMs, null);
  assert.ok(resDry.invalidReason !== null);
});

test('M3.1.15 — Diffusion Designer generates & causally evaluates all 5 topology families without mutating external state', () => {
  const families: DiffusionTopologyFamily[] = ['cascade', 'nested', 'modulated', 'stereoCascade', 'hybrid'];

  for (const family of families) {
    const ev = evaluateDiffusionCandidate(
      {
        ...DEFAULT_DESIGNER_SPEC,
        family,
      },
      { irDurationSec: 0.45, includeRenderedIr: true },
    );
    assert.equal(ev.compiledOk, true, `Family ${family} must compile causally: ${ev.compileError}`);
    assert.equal(ev.feasible, true, `Family ${family} must be feasible`);
    assert.ok(ev.renderedIr && ev.renderedIr.channelL.length > 1000);
    assert.ok(ev.memory.delayBufferBytes > 0);
    assert.ok(ev.insertableSubgraph.nodes.length >= 1);
    if (family === 'modulated' || family === 'hybrid') {
      assert.equal(ev.systemClass, 'LTV', `Family ${family} must classify as LTV`);
    } else {
      assert.equal(ev.systemClass, 'LTI', `Family ${family} must classify as LTI`);
    }
  }
});

test('M3.1.17 & M3.1.20 — Bounded parameter sweep supports progress, cancellation, Pareto front, and JSON/CSV export', async () => {
  const progressLog: Array<[number, number]> = [];
  const res = await runBoundedParameterSweep(
    {
      family: 'cascade',
      sampleRate: 48000,
      strategies: ['linear', 'primeOriented'],
      stagesList: [3, 4],
      baseGains: [0.55, 0.7],
      minDelayMs: 3.0,
      maxDelayMs: 18.0,
      pattern: 'alternating',
      maxPoints: 8,
      irDurationSec: 0.35,
    },
    (done, total) => progressLog.push([done, total]),
  );

  assert.equal(res.cancelled, false);
  assert.equal(res.completedCount, 8);
  assert.equal(progressLog.length, 8);
  assert.ok(res.pareto.paretoFront.length >= 1 && res.pareto.paretoFront.length <= 8);
  assert.equal(res.pareto.paretoFront.length + res.pareto.dominated.length, 8);

  const jsonStr = exportSweepToJson(res);
  const parsed = JSON.parse(jsonStr);
  assert.equal(parsed.schema, 'candles.m3_1.diffusion_sweep.v1');
  assert.equal(parsed.candidates.length, 8);

  const csvStr = exportSweepToCsv(res);
  const lines = csvStr.trim().split('\n');
  assert.equal(lines.length, 9); // header + 8 rows

  // Verify AbortSignal cancellation stops sweep cleanly
  const ac = new AbortController();
  const cancelledRes = await runBoundedParameterSweep(
    {
      family: 'cascade',
      sampleRate: 48000,
      strategies: ['linear', 'geometric', 'primeOriented', 'decorrelated'],
      stagesList: [3, 4, 6],
      baseGains: [0.55, 0.68, 0.78],
      minDelayMs: 3.0,
      maxDelayMs: 18.0,
      pattern: 'alternating',
      maxPoints: 24,
      irDurationSec: 0.3,
    },
    (done) => {
      if (done >= 3) ac.abort();
    },
    ac.signal,
  );
  assert.equal(cancelledRes.cancelled, true);
  assert.ok(cancelledRes.completedCount >= 3 && cancelledRes.completedCount < 24);
});

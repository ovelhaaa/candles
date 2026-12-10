import test from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { prepareCausalPlan } from '../../src/dsp/executor/preparation/preparePlan';
import { runEqualMemoryComparison } from '../../src/dsp/diffusion';
import { DIFFUSION_LAB_PRESETS } from '../../src/config/diffusionPresets';

test('M3.1.24 — Memory-Constrained Reverb fits strictly <= 64 KiB (65,536 B) delay buffer RAM at 48 kHz', () => {
  const preset = DIFFUSION_LAB_PRESETS.find((p) => p.id === 'm31-memory-constrained-reverb');
  assert.ok(preset, 'Memory-Constrained Reverb preset must exist');

  for (const profile of ['compact', 'flexible'] as const) {
    const compiled = compileVisualGraph(preset.nodes, preset.edges, {}, {
      sampleRate: 48000,
      memoryProfile: profile,
      temporalSemantics: 'causal_topological_v1',
      presetName: preset.name,
    });
    assert.equal(compiled.ok, true, `Compile failed for ${profile}`);
    const prep = prepareCausalPlan(compiled.ir!, {
      interpolationMode: 'cubic',
    });
    assert.equal(prep.ok, true, `Prepare failed for ${profile}: ${prep.diagnostics.map((d) => d.message).join('; ')}`);

    const delayBytes = prep.plan!.delayBufferBytes;
    assert.ok(
      delayBytes <= 65536,
      `Memory-Constrained Reverb (${profile}) delay buffer bytes ${delayBytes} must be <= 65536 (64 KiB)`,
    );
    // Preflight estimate must be >= actual allocated bytes (honest non-underestimated preflight)
    assert.ok(
      prep.plan!.preflightEstimate.candidateTotalBytes >= prep.plan!.totalTypedArrayBytes,
      `Preflight ${prep.plan!.preflightEstimate.candidateTotalBytes} must cover actual ${prep.plan!.totalTypedArrayBytes}`,
    );
  }
});

test('M3.1.16 — Equal-Memory comparison honors strict budgets, reports overhead separately, and flags infeasible topologies honestly', () => {
  const report = runEqualMemoryComparison([8, 16, 32, 64, 128], 48000);
  assert.equal(report.budgetsKiB.length, 5);
  assert.ok(report.entries.length >= 30);

  for (const e of report.entries) {
    // Non-delay overhead (scalar state + signals + params + 5120 B scratch) must always be positive & separated
    assert.ok(e.nonDelayOverheadBytes >= 5120, `Overhead must include 128-sample scratch (>=5120 B), got ${e.nonDelayOverheadBytes}`);
    assert.equal(e.totalWithScratchBytes, e.delayBufferBytes + e.nonDelayOverheadBytes);

    if (e.feasible) {
      assert.ok(
        e.delayBufferBytes <= e.budgetBytes,
        `Feasible entry ${e.topologyId} @ ${e.budgetKiB} KiB violated budget: ${e.delayBufferBytes} > ${e.budgetBytes}`,
      );
      assert.equal(e.infeasibleReason, null);
    } else {
      assert.ok(
        e.infeasibleReason && e.infeasibleReason.length > 0,
        `Infeasible entry ${e.topologyId} @ ${e.budgetKiB} KiB must carry explicit infeasibleReason`,
      );
    }
  }

  // At 8 KiB, modulated_3 MUST honestly flag infeasible rather than shrinking
  const mod8k = report.entries.find((e) => e.budgetKiB === 8 && e.topologyId === 'modulated_3');
  assert.ok(mod8k);
  assert.equal(mod8k.feasible, false, 'Modulated 3-stage must honestly report infeasible at 8 KiB');

  // At 128 KiB, all 6 topologies must be feasible, and at 64 KiB at least 5/6 topologies are feasible
  const rows64 = report.entries.filter((e) => e.budgetKiB === 64);
  assert.ok(rows64.filter((r) => r.feasible).length >= 5, 'At least 5 topologies should be feasible at 64 KiB');
  const rows128 = report.entries.filter((e) => e.budgetKiB === 128);
  assert.ok(rows128.every((r) => r.feasible), 'All 6 topologies should be feasible at 128 KiB');
});

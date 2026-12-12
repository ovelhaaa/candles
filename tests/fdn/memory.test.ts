import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';
import { STEREO_FDN_LAB_PRESETS } from '../../src/config/stereoFdnPresets';
import { runFdnEqualMemoryComparison } from '../../src/dsp/fdn/designer/fdnDesigner';

describe('M3.2 Memory Policy, Preflight Budgets & Equal-Memory Feasibility Honesty', () => {
  it('All 7 Stereo FDN Lab presets meet their documented Compact delay memory targets at 48 kHz', () => {
    assert.equal(STEREO_FDN_LAB_PRESETS.length, 7);
    for (const preset of STEREO_FDN_LAB_PRESETS) {
      const compiled = compileVisualGraph(preset.nodes, preset.edges, {}, {
        sampleRate: 48000,
        memoryProfile: 'compact',
        temporalSemantics: 'causal_topological_v1',
      });
      assert.equal(compiled.ok, true, `Preset ${preset.id} failed compilation`);
      const exec = createCausalExecutor();
      const prep = exec.prepare(compiled.ir!, { enableParamSmoothing: false });
      assert.equal(prep.ok, true, `Preset ${preset.id} failed prepare`);
      const mem = exec.getMemoryStats();
      exec.dispose();

      if (preset.memoryTargetKiB) {
        const limitBytes = preset.memoryTargetKiB * 1024;
        assert.ok(
          mem.delayBufferBytes <= limitBytes,
          `Preset "${preset.name}" delay RAM ${mem.delayBufferBytes} B exceeds target ${limitBytes} B (${preset.memoryTargetKiB} KiB)`,
        );
      }
    }
  });

  it('Executor memory preflight rejects stereoFdn cleanly when memoryBudgetBytes is tighter than required mono RAM', () => {
    const preset = STEREO_FDN_LAB_PRESETS[2]; // Dense Eight (~42 KiB)
    const compiled = compileVisualGraph(preset.nodes, preset.edges, {}, {
      sampleRate: 48000,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    });
    assert.equal(compiled.ok, true);

    const exec = createCausalExecutor();
    const prep = exec.prepare(compiled.ir!, { memoryBudgetBytes: 8192 });
    assert.equal(prep.ok, false);
    assert.ok(prep.diagnostics.some((d) => d.code === 'MEMORY_BUDGET_EXCEEDED'));
    exec.dispose();
  });

  it('Equal-Memory comparison explicitly flags infeasible topologies instead of silently downsizing or mislabeling', () => {
    const report = runFdnEqualMemoryComparison([16, 32], 48000, { irDurationSec: 0.45 });
    assert.equal(report.budgetsKiB.length, 2);
    const entries16 = report.entries.filter((e) => e.budgetKiB === 16);
    assert.ok(entries16.length >= 6);

    for (const entry of report.entries) {
      if (entry.actualDelayMemoryBytes > entry.budgetBytes) {
        assert.equal(entry.feasible, false, `Entry ${entry.topologyId} exceeded budget but marked feasible!`);
        assert.ok(entry.infeasibleReason);
      } else {
        assert.equal(entry.feasible, true, `Entry ${entry.topologyId} fit within budget but marked infeasible!`);
      }
    }

    // Mono FDN-4 must achieve significant RAM savings (> 0) vs stereo-equivalent
    const monoFdn4 = entries16.find((e) => e.topologyId === 'fdn4_hadamard_16k');
    assert.ok(monoFdn4);
    assert.equal(monoFdn4!.feasible, true);
    assert.ok(monoFdn4!.monoSavingsBytes > 4000);
  });
});

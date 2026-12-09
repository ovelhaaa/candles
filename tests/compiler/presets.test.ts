import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS } from '../../src/config/presets';
import {
  compileVisualGraph,
  deserializeAndValidateGraphIR,
  serializeGraphIR,
} from '../../src/dsp/compiler';

test('All 9 factory presets compile cleanly without mutating any preset definition', () => {
  assert.equal(PRESETS.length, 9, `Expected 9 factory presets, found ${PRESETS.length}`);
  const presetsBefore = JSON.stringify(PRESETS);

  for (const preset of PRESETS) {
    const flexRes = compileVisualGraph(preset.nodes as any, preset.edges as any, {}, {
      sampleRate: 48000,
      memoryProfile: 'flexible',
      presetName: preset.name,
    });
    const compactRes = compileVisualGraph(preset.nodes as any, preset.edges as any, {}, {
      sampleRate: 48000,
      memoryProfile: 'compact',
      presetName: preset.name,
    });

    assert.ok(flexRes.ir, `Preset "${preset.name}" must produce a GraphIR`);
    assert.ok(compactRes.ir, `Preset "${preset.name}" compact must produce a GraphIR`);

    // Every preset's IR must round-trip cleanly through strict serialization/deserialization
    const serialized = serializeGraphIR(flexRes.ir, false);
    const roundTripped = deserializeAndValidateGraphIR(serialized);
    assert.equal(
      roundTripped.ok,
      true,
      `Preset "${preset.name}" serialized IR failed strict deserialization: ${roundTripped.diagnostics.map((d) => d.message).join('; ')}`,
    );

    // If causally valid (no algebraic cycles), schedule must exist and pass all 6 independent invariants
    if (!flexRes.ir.dependencyAnalysis.hasAlgebraicCycles) {
      assert.equal(flexRes.ok, true, `Preset "${preset.name}" has no algebraic cycles and should compile ok`);
      assert.ok(flexRes.ir.schedule, `Preset "${preset.name}" must have a deterministic schedule`);
      assert.equal(flexRes.ir.schedule.verification.valid, true);
    } else {
      // If a preset genuinely has an algebraic cycle under causal_topological_v1, it must be classified honestly as legacyOnly
      assert.equal(flexRes.legacyOnly, true);
      assert.equal(flexRes.ir.schedule, null);
      assert.ok(flexRes.diagnostics.some((d) => d.code === 'ALGEBRAIC_CYCLE'));
    }

    // Compact profile must be <= flexible buffer footprint
    assert.ok(
      compactRes.ir.resourcePlan.dspDelayBufferBytes <= flexRes.ir.resourcePlan.dspDelayBufferBytes,
      `Preset "${preset.name}" compact delay buffers should be <= flexible`,
    );
  }

  // Zero mutation of factory PRESETS
  assert.equal(JSON.stringify(PRESETS), presetsBefore);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS } from '../../src/config/presets';
import { FACTORY_MACROS } from '../../src/config/factoryMacros';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import {
  STANDARD_SAMPLE_RATES,
  makeEdge,
  makeNode,
  renderDspGraph,
} from '../helpers/harness';
import {
  allFinite,
  impulse,
  peakAmplitude,
  signalEnergy,
} from '../helpers/signals';

test('All 9 built-in presets normalize cleanly, run without faults, and produce finite non-zero impulse responses across 44.1/48/96kHz', () => {
  assert.equal(PRESETS.length, 9, `Expected 9 built-in presets, found ${PRESETS.length}`);

  for (const preset of PRESETS) {
    const normalized = normalizeDspGraph(preset.nodes as any, preset.edges as any);
    const errors = normalized.diagnostics.filter((d) => d.severity === 'ERROR');
    assert.equal(
      errors.length,
      0,
      `Preset '${preset.name}' has normalization errors: ${JSON.stringify(errors)}`,
    );

    for (const sr of STANDARD_SAMPLE_RATES) {
      // 0.6s impulse response is long enough to capture 400ms echoes (e.g. Tape Echo, Shimmer Echo)
      const length = Math.floor(sr * 0.6);
      const imp = impulse(length, 0, 1.0);
      const res = renderDspGraph(normalized.graph, imp, imp, sr, 128);

      assert.equal(allFinite(res.outL), true, `Preset '${preset.name}' L non-finite at ${sr}Hz`);
      assert.equal(allFinite(res.outR), true, `Preset '${preset.name}' R non-finite at ${sr}Hz`);
      assert.equal(
        res.kernel.faults.length,
        0,
        `Preset '${preset.name}' logged runtime faults at ${sr}Hz: ${JSON.stringify(res.kernel.faults)}`,
      );

      const peakL = peakAmplitude(res.outL);
      const energyL = signalEnergy(res.outL);
      assert.ok(peakL > 1e-4, `Preset '${preset.name}' produced silent output at ${sr}Hz (peak=${peakL})`);
      assert.ok(energyL > 1e-6, `Preset '${preset.name}' produced zero energy at ${sr}Hz`);
    }
  }
});

test('Tape Echo preset wet feedback loop produces audible delayed echoes (regression for in-1 LPF/Clamp bug)', () => {
  const tapeEcho = PRESETS.find((p) => p.id === 'tape-echo')!;
  assert.ok(tapeEcho);
  const norm = normalizeDspGraph(tapeEcho.nodes as any, tapeEcho.edges as any);
  const sr = 48000;
  const imp = impulse(sr, 0, 1.0); // 1 second
  const res = renderDspGraph(norm.graph, imp, imp, sr, 128);

  // Dry impulse arrives around sample 2..4; 400ms wet echo arrives around sample 19200!
  const lateSlice = res.outL.subarray(18000, 22000);
  const latePeak = peakAmplitude(lateSlice);
  assert.ok(
    latePeak > 0.05,
    `Tape Echo wet 400ms echo must be audible (was silent before M1.1!), got peak=${latePeak}`,
  );
});

test('Legacy preset migration: obsolete params (baseDelay/modDepth/modRate) and legacy handles migrate cleanly with INFO diagnostics', () => {
  const legacyNodes = [
    makeNode('in', 'audioIn'),
    makeNode('mod', 'modDelay', { baseDelay: 15, modDepth: 5, modRate: 1.5, feedback: 0.2 }),
    makeNode('damp', 'damping', { cutoff: 4000 }),
    makeNode('pitch', 'pitchShift', { semitones: 12 }),
    makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
  ];
  const legacyEdges = [
    makeEdge('e1', 'in', 'mod', 'out-both', 'in-both'),
    makeEdge('e2', 'mod', 'damp', 'out', 'in'),
    makeEdge('e3', 'damp', 'pitch', 'out', 'in-1'),
    makeEdge('e4', 'pitch', 'out', 'out', 'in'),
  ];

  const norm = normalizeDspGraph(legacyNodes, legacyEdges);
  assert.equal(norm.valid, true);

  const infoCodes = norm.diagnostics.filter((d) => d.severity === 'INFO').map((d) => d.code);
  assert.ok(infoCodes.includes('LEGACY_PARAM_MIGRATED'));
  assert.ok(infoCodes.includes('LEGACY_PARAM_IGNORED'));
  assert.ok(infoCodes.includes('LEGACY_PORT_MIGRATED'));

  const modNode = norm.graph.nodes.find((n) => n.id === 'mod')!;
  assert.deepEqual(modNode.parameters.delayMs, { kind: 'scalar', value: 15 });
});

test('All 4 factory macros instantiate, expand, and produce finite non-zero output', () => {
  for (const [macroId, def] of Object.entries(FACTORY_MACROS)) {
    const uniqueInPorts = Array.from(new Set(def.inPorts.map((p) => p.id)));
    const uniqueOutPorts = Array.from(new Set(def.outPorts.map((p) => p.id)));

    const nodes = [
      makeNode('in', 'audioIn'),
      {
        id: 'm1',
        type: 'macro',
        data: { type: 'macro', macroId, params: {} },
      },
      makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
    ];

    const edges = [
      ...uniqueInPorts.map((pid, idx) => makeEdge(`ei_${idx}`, 'in', 'm1', 'out', pid)),
      makeEdge('eo_0', 'm1', 'out', uniqueOutPorts[0], 'in'),
    ];

    const norm = normalizeDspGraph(nodes as any, edges, { [macroId]: def as any });
    assert.equal(norm.valid, true, `Factory macro '${macroId}' failed normalization: ${JSON.stringify(norm.diagnostics)}`);

    const res = renderDspGraph(norm.graph, impulse(4096, 0, 1.0), null, 48000, 128);
    assert.equal(allFinite(res.outL), true);
    assert.ok(peakAmplitude(res.outL) > 1e-4, `Factory macro '${macroId}' produced silent output`);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeGraphMemorySummary,
  computeNodeBufferRequirements,
} from '../../src/dsp/memory/bufferPolicy';
import { PRESETS } from '../../src/config/presets';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import { createHeadlessKernel, makeEdge, makeNode } from '../helpers/harness';
import { impulse, peakAmplitude, silence } from '../helpers/signals';

test('Buffer policy: Flexible vs Compact sizing produces huge memory savings over old fixed 2s buffers', () => {
  const sr = 48000;
  // Compare Giant Space (FDN-8) against old M1.1 2-second fixed allocation (8 * 96000 * 2 * 4 = 6,144,000 bytes = 5.8594 MB)
  const giantSpace = PRESETS.find((p) => p.id === 'giant-space-fdn8')!;
  const norm = normalizeDspGraph(giantSpace.nodes as any, giantSpace.edges as any);
  assert.equal(norm.hasErrors, false);

  const flexSummary = computeGraphMemorySummary(norm.graph, sr, 'flexible');
  const compactSummary = computeGraphMemorySummary(norm.graph, sr, 'compact');

  const legacyFixedBytes = 8 * sr * 2 * 2 * 4; // 6,144,000 bytes
  assert.ok(
    flexSummary.totalBytes < legacyFixedBytes * 0.25,
    `Expected Flexible FDN-8 memory (${flexSummary.totalBytes} B) to save >75% vs legacy (${legacyFixedBytes} B)`,
  );
  assert.ok(
    compactSummary.totalBytes < flexSummary.totalBytes,
    `Expected Compact (${compactSummary.totalBytes} B) < Flexible (${flexSummary.totalBytes} B)`,
  );

  // Verify kernel runtime stats match bufferPolicy summary exactly!
  const flexKernel = createHeadlessKernel(sr, { memoryProfile: 'flexible' });
  flexKernel.setGraph(norm.graph, sr, { resetState: true });
  assert.equal(flexKernel.getMemoryStats().bufferBytes, flexSummary.totalBytes);

  const compactKernel = createHeadlessKernel(sr, { memoryProfile: 'compact' });
  compactKernel.setGraph(norm.graph, sr, { resetState: true });
  assert.equal(compactKernel.getMemoryStats().bufferBytes, compactSummary.totalBytes);
});

test('Buffer policy: modulated delay nodes receive larger modulation headroom than unmodulated nodes', () => {
  const sr = 48000;
  const gStatic = normalizeDspGraph(
    [makeNode('in', 'audioIn'), makeNode('d', 'delay', { delayMs: 25 }), makeNode('out', 'audioOut')],
    [makeEdge('e1', 'in', 'd', 'out', 'in-1'), makeEdge('e2', 'd', 'out', 'out', 'in')],
  ).graph;

  const gMod = normalizeDspGraph(
    [
      makeNode('in', 'audioIn'),
      makeNode('lfo', 'lfo', { rate: 1, depth: 5 }),
      makeNode('d', 'delay', { delayMs: 25 }),
      makeNode('out', 'audioOut'),
    ],
    [
      makeEdge('e1', 'in', 'd', 'out', 'in-1'),
      makeEdge('e2', 'lfo', 'd', 'out', 'in-2'),
      makeEdge('e3', 'd', 'out', 'out', 'in'),
    ],
  ).graph;

  const reqStatic = computeNodeBufferRequirements(gStatic.nodes[1], sr, gStatic.edges, 'compact')!;
  const reqMod = computeNodeBufferRequirements(gMod.nodes[2], sr, gMod.edges, 'compact')!;
  assert.ok(
    reqMod.capacitySamples > reqStatic.capacitySamples,
    `Modulated node capacity (${reqMod.capacitySamples}) must exceed static (${reqStatic.capacitySamples})`,
  );
});

test('Buffer policy: safe out-of-loop resize preserves chronological history and zero reallocations occur in processBlock', () => {
  const sr = 48000;
  const buildGraph = (delayMs: number) =>
    normalizeDspGraph(
      [
        makeNode('in', 'audioIn'),
        makeNode('d', 'delay', { delayMs, feedback: 0.0 }),
        makeNode('out', 'audioOut', { gain: 1, limiter: 0 }),
      ],
      [makeEdge('e1', 'in', 'd', 'out', 'in-1'), makeEdge('e2', 'd', 'out', 'out', 'in')],
    ).graph;

  // Start in compact profile with 10ms delay
  const kernel = createHeadlessKernel(sr, { memoryProfile: 'compact', enableParamSmoothing: false });
  const g10 = buildGraph(10);
  kernel.setGraph(g10, sr, { resetState: true });
  const cap10 = kernel.state['d'].bufferCapacity;

  // Feed an impulse at sample 0, process 240 samples (5ms) so impulse is STILL inside the delay line (age=5ms)!
  const block1 = impulse(240, 0, 1.0);
  kernel.processBlock(block1, block1, new Float32Array(240), new Float32Array(240), 240);
  assert.equal(kernel.lifecycleStats.reallocationsDuringProcess, 0);

  // Now expand delay to 100ms via updateParameters -> triggers safe resize preserving the 5ms-old impulse!
  const g100 = buildGraph(100);
  kernel.updateParameters(g100.nodes.map((n) => ({ id: n.id, parameters: n.parameters })));
  const cap100 = kernel.state['d'].bufferCapacity;
  assert.ok(cap100 > cap10, `Expected buffer expansion ${cap10} -> ${cap100}`);
  assert.equal(kernel.lifecycleStats.bufferResizes, 1);

  // Process remaining 95ms + margin (4800 samples): the original impulse MUST emerge intact around sample 4562!
  const tailLen = 4800;
  const outL = new Float32Array(tailLen);
  const outR = new Float32Array(tailLen);
  const sil = silence(tailLen);
  kernel.processBlock(sil, sil, outL, outR, tailLen);

  assert.equal(kernel.lifecycleStats.reallocationsDuringProcess, 0);
  const pk = peakAmplitude(outL);
  assert.ok(
    Math.abs(pk - 1.0) < 1e-4,
    `Expected preserved impulse peak ~1.0 after safe buffer resize, got ${pk}`,
  );
});

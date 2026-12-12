import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMonoFdnDelayMemory,
  MonoDelayLine,
} from '../../src/dsp/fdn/monoDelayLine';
import { resolveStereoFdnLayout } from '../../src/dsp/fdn/topology/stereoFdnLayout';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';
import { generateFdnCandidateVisualGraph } from '../../src/dsp/fdn/designer/fdnDesigner';

describe('M3.2 Mono Delay-Line Storage & Zero Duplication', () => {
  it('MonoDelayLine stores exact single-channel Float32 buffer and exact integer delay', () => {
    const line = new MonoDelayLine(64);
    assert.equal(line.byteLength, 64 * 4);
    assert.equal(line.capacitySamples, 64);

    // Push impulse and verify arrival after exact 17 samples
    const delay = 17;
    const out: number[] = [];
    for (let n = 0; n < 30; n++) {
      const y = line.readInteger(delay);
      out.push(y);
      line.write(n === 0 ? 1.0 : 0.0);
    }
    for (let n = 0; n < 30; n++) {
      assert.equal(out[n], n === delay ? 1.0 : 0.0, `Mismatch at sample ${n}`);
    }
  });

  it('computeMonoFdnDelayMemory reports exact 4 * sum(c_i) and 50% savings vs stereo-equivalent', () => {
    const caps = [512, 768, 1024, 1536];
    const mem = computeMonoFdnDelayMemory(caps);
    const total = caps.reduce((a, b) => a + b, 0);
    assert.equal(mem.totalSamples, total);
    assert.equal(mem.monoDelayBytes, total * 4);
    assert.equal(mem.stereoEquivalentDelayBytes, total * 8);
    assert.equal(mem.savingsBytes, total * 4);
  });

  it('CausalExecutor allocates single-channel mono delay buffer (bufferR empty) for stereoFdn N=2,4,8', () => {
    for (const dim of [2, 4, 8] as const) {
      const layout = resolveStereoFdnLayout(
        {
          dimension: dim,
          matrixFamily: 'hadamard',
          delayStrategy: 'primeOriented',
          minDelayMs: 10.5,
          maxDelayMs: 31.7,
          seed: 1337,
        },
        48000,
        'compact',
      );
      const { nodes, edges } = generateFdnCandidateVisualGraph({
        id: `mono_test_${dim}`,
        label: `Mono FDN-${dim}`,
        sampleRate: 48000,
        memoryProfile: 'compact',
        dimension: dim,
        matrixFamily: 'hadamard',
        injectionFamily: 'dualColumnOrthogonal',
        extractionFamily: 'orthogonal',
        coupling: 'independent',
        delayStrategy: 'primeOriented',
        minDelayMs: 10.5,
        maxDelayMs: 31.7,
        feedbackGain: 0.84,
        damping: 0.15,
        seed: 1337,
      });

      const compiled = compileVisualGraph(nodes, edges, {}, {
        sampleRate: 48000,
        memoryProfile: 'compact',
        temporalSemantics: 'causal_topological_v1',
      });
      assert.equal(compiled.ok, true);
      assert.ok(compiled.ir);
      assert.equal(compiled.ir.bufferSlots.length, 1);
      assert.equal(compiled.ir.bufferSlots[0].channels, 1);
      assert.equal(compiled.ir.bufferSlots[0].allocatedBytes, layout.monoDelayBytes);

      const exec = createCausalExecutor();
      const prep = exec.prepare(compiled.ir, { enableParamSmoothing: false });
      assert.equal(prep.ok, true);

      const memStats = exec.getMemoryStats();
      assert.equal(memStats.delayBufferBytes, layout.monoDelayBytes);
      assert.equal(memStats.delayBufferBytes * 2, layout.stereoEquivalentDelayBytes);

      // Process samples and ensure internal buffer energy accounting works with channels=1
      const inL = new Float32Array(128);
      const inR = new Float32Array(128);
      inL[0] = 1.0;
      inR[0] = -0.5;
      exec.processBlock(inL, inR, new Float32Array(128), new Float32Array(128), 128);
      const energy = exec.getInternalBufferEnergy();
      assert.ok(energy.totalBufferEnergy > 0, `Expected non-zero mono buffer energy for N=${dim}`);
      assert.equal(energy.perNode[0].energyR, 0, 'Mono delay buffer must not accumulate stereo R channel energy');
      exec.dispose();
    }
  });
});

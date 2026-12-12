import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';
import {
  evaluateLtiTransferMatrix,
  simulateTrueStereoFdnReference,
} from '../../src/dsp/fdn/analysis/transferMatrix';
import { generateFdnCandidateVisualGraph } from '../../src/dsp/fdn/designer/fdnDesigner';
import { resolveStereoFdnLayout } from '../../src/dsp/fdn/topology/stereoFdnLayout';
import { fftRadix2InPlace } from '../../src/dsp/analysis/spectral/fft';

describe('M3.2 Mathematical Correctness — Causal Executor vs Float64 Reference & Closed-Form 2x2 LTI Transfer', () => {
  it('CausalExecutor stereoFdn matches independent Float64 reference simulator within Float32 buffer precision', () => {
    const sampleRate = 48000;
    const spec = {
      id: 'math_parity',
      label: 'Math Parity FDN-4',
      sampleRate,
      memoryProfile: 'compact' as const,
      dimension: 4 as const,
      matrixFamily: 'householder' as const,
      injectionFamily: 'dualColumnOrthogonal' as const,
      extractionFamily: 'orthogonal' as const,
      coupling: 'independent' as const,
      delayStrategy: 'primeOriented' as const,
      minDelayMs: 6.1,
      maxDelayMs: 19.3,
      feedbackGain: 0.82,
      damping: 0.22,
      dryMix: 0.0,
      wetMix: 1.0,
      seed: 1337,
    };

    const layout = resolveStereoFdnLayout(spec, sampleRate, 'compact');
    const { nodes, edges } = generateFdnCandidateVisualGraph(spec, { includeLimiter: false });
    const compiled = compileVisualGraph(nodes, edges, {}, {
      sampleRate,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    });
    assert.equal(compiled.ok, true);
    assert.ok(compiled.ir);

    // Zero direct feedthrough when dryMix === 0 -> READ_STATE and WRITE_STATE without COMPUTE
    const fdnOps = compiled.ir.operations.filter((o) => o.nodeType === 'stereoFdn');
    assert.ok(fdnOps.some((o) => o.kind === 'READ_STATE'));
    assert.ok(fdnOps.some((o) => o.kind === 'WRITE_STATE'));
    assert.equal(fdnOps.some((o) => o.kind === 'COMPUTE'), false);

    const exec = createCausalExecutor();
    assert.equal(exec.prepare(compiled.ir, { enableParamSmoothing: false }).ok, true);

    const N = 4096;
    const inL = new Float32Array(N);
    const inR = new Float32Array(N);
    inL[0] = 1.0;
    inR[0] = -0.35;
    inL[17] = 0.25;
    inR[31] = 0.6;

    const outL = new Float32Array(N);
    const outR = new Float32Array(N);
    exec.processBlock(inL, inR, outL, outR, N);
    exec.dispose();

    const ref = simulateTrueStereoFdnReference(
      {
        dimension: layout.dimension,
        sampleRate,
        delaysSamples: layout.delaysSamples,
        gains: new Array(layout.dimension).fill(layout.feedbackGain),
        damping: new Array(layout.dimension).fill(layout.damping),
        matrixA: layout.matrixA,
        matrixB: layout.matrixB,
        matrixC: {
          rows: layout.matrixC.rows,
          cols: layout.matrixC.cols,
          values: layout.matrixC.values.map((v) => v * layout.wetMix),
        },
        matrixD: layout.matrixD,
      },
      inL,
      inR,
    );

    let maxErr = 0;
    for (let i = 0; i < N; i++) {
      maxErr = Math.max(maxErr, Math.abs(outL[i] - ref.outL[i]), Math.abs(outR[i] - ref.outR[i]));
    }
    assert.ok(maxErr < 1e-5, `Expected Float32-buffer parity < 1e-5 vs Float64 ref, got ${maxErr}`);
  });

  it('Closed-form LTI 2x2 transfer matrix H(e^{jw}) matches FFT of captured 2x2 causal IRs', () => {
    const sampleRate = 16000; // Shorter IR decays completely inside 8192 FFT
    const spec = {
      id: 'lti_transfer_check',
      label: 'LTI Transfer FDN-4',
      sampleRate,
      memoryProfile: 'compact' as const,
      dimension: 4 as const,
      matrixFamily: 'hadamard' as const,
      injectionFamily: 'dualColumnOrthogonal' as const,
      extractionFamily: 'orthogonal' as const,
      coupling: 'independent' as const,
      delayStrategy: 'primeOriented' as const,
      minDelayMs: 4.0,
      maxDelayMs: 11.0,
      feedbackGain: 0.65, // Fast enough to reach <-120 dB within 8192 samples
      damping: 0.15,
      dryMix: 0.2,
      wetMix: 1.0,
      seed: 99,
    };

    const layout = resolveStereoFdnLayout(spec, sampleRate, 'compact');
    const { nodes, edges } = generateFdnCandidateVisualGraph(spec, { includeLimiter: false });
    const compiled = compileVisualGraph(nodes, edges, {}, {
      sampleRate,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    });
    assert.equal(compiled.ok, true);
    const exec = createCausalExecutor();
    assert.equal(exec.prepare(compiled.ir!, { enableParamSmoothing: false }).ok, true);

    const fftSize = 8192;
    const imp = new Float32Array(fftSize);
    const zero = new Float32Array(fftSize);
    imp[0] = 1.0;

    const hLL = new Float32Array(fftSize);
    const hLR = new Float32Array(fftSize);
    const hRL = new Float32Array(fftSize);
    const hRR = new Float32Array(fftSize);

    exec.reset();
    exec.processBlock(imp, zero, hLL, hLR, fftSize);
    exec.reset();
    exec.processBlock(zero, imp, hRL, hRR, fftSize);
    exec.dispose();

    const toFft = (x: Float32Array) => {
      const re = new Float64Array(fftSize);
      const im = new Float64Array(fftSize);
      for (let i = 0; i < fftSize; i++) re[i] = x[i];
      fftRadix2InPlace(re, im, false);
      return { re, im };
    };
    const FLL = toFft(hLL);
    const FLR = toFft(hLR);
    const FRL = toFft(hRL);
    const FRR = toFft(hRR);

    // Compare across representative bins
    const testBins = [64, 211, 577, 1301, 2473, 3511];
    const testFreqs = testBins.map((k) => (k * sampleRate) / fftSize);
    const analyticList = evaluateLtiTransferMatrix(
      {
        dimension: layout.dimension,
        sampleRate,
        delaysSamples: layout.delaysSamples,
        gains: new Array(layout.dimension).fill(layout.feedbackGain),
        damping: new Array(layout.dimension).fill(layout.damping),
        matrixA: layout.matrixA,
        matrixB: layout.matrixB,
        matrixC: {
          rows: layout.matrixC.rows,
          cols: layout.matrixC.cols,
          values: layout.matrixC.values.map((v) => v * layout.wetMix),
        },
        matrixD: layout.matrixD,
      },
      testFreqs,
    );
    for (let idx = 0; idx < testBins.length; idx++) {
      const k = testBins[idx];
      const analytic = analyticList[idx];
      const err00 = Math.hypot(FLL.re[k] - analytic.tLL.re, FLL.im[k] - analytic.tLL.im);
      const err01 = Math.hypot(FRL.re[k] - analytic.tLR.re, FRL.im[k] - analytic.tLR.im);
      const err10 = Math.hypot(FLR.re[k] - analytic.tRL.re, FLR.im[k] - analytic.tRL.im);
      const err11 = Math.hypot(FRR.re[k] - analytic.tRR.re, FRR.im[k] - analytic.tRR.im);
      assert.ok(Math.max(err00, err01, err10, err11) < 1e-4, `LTI transfer error at bin ${k} too large`);
    }
  });
});

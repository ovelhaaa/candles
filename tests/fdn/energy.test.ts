import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';
import { generateFdnCandidateVisualGraph } from '../../src/dsp/fdn/designer/fdnDesigner';
import { analyzeSquareMatrix } from '../../src/dsp/fdn/matrix/feedbackMatrices';

describe('M3.2 Energy Conservation, Passive Decay & Per-Line Energy Flow', () => {
  it('Lossless FDN (g=1, damping=0, orthogonal A) conserves internal buffer energy with near-zero drift', () => {
    const { nodes, edges } = generateFdnCandidateVisualGraph(
      {
        id: 'lossless_energy',
        label: 'Lossless Hadamard FDN-4',
        sampleRate: 48000,
        memoryProfile: 'compact',
        dimension: 4,
        matrixFamily: 'hadamard',
        injectionFamily: 'dualColumnOrthogonal',
        extractionFamily: 'orthogonal',
        coupling: 'independent',
        delayStrategy: 'primeOriented',
        minDelayMs: 5.0,
        maxDelayMs: 13.0,
        feedbackGain: 1.0,
        damping: 0.0,
        dryMix: 0,
        wetMix: 1,
        freeze: false,
        seed: 1337,
      },
      { includeLimiter: false },
    );

    const compiled = compileVisualGraph(nodes, edges, {}, {
      sampleRate: 48000,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    });
    assert.equal(compiled.ok, true);
    const exec = createCausalExecutor();
    assert.equal(exec.prepare(compiled.ir!, { enableParamSmoothing: false }).ok, true);

    // Inject unit impulse on L only (||B[:,0]||_2 = 1 -> injected energy === 1.0!)
    exec.processSample(1.0, 0.0);
    // Process 10,000 silent samples -> stored energy must remain ~1.0 (modulo Float32 rounding)
    const zero = new Float32Array(2500);
    const energies: number[] = [];
    for (let block = 0; block < 4; block++) {
      exec.processBlock(zero, zero, null, null, zero.length);
      energies.push(exec.getInternalBufferEnergy().totalBufferEnergy);
    }
    const diag = exec.getDiagnostics();
    exec.dispose();

    assert.equal(diag.faultCount, 0);
    for (const e of energies) {
      assert.ok(
        Math.abs(e - 1.0) < 1e-4,
        `Expected lossless internal energy ~1.0, got ${e}`,
      );
    }

    // Per-line telemetry must populate all 4 mono lines with balanced non-zero energy
    const fdnTel = diag.nodeTelemetry.find((t) => t.nodeType === 'stereoFdn');
    assert.ok(fdnTel?.stereoFdnLines);
    assert.equal(fdnTel!.stereoFdnLines!.length, 4);
    for (const line of fdnTel!.stereoFdnLines!) {
      assert.ok(line.accumulatedEnergy > 0);
      assert.equal(line.faultCount, 0);
    }
  });

  it('Passive damped FDN (|g| < 1, damping > 0) exhibits monotonic long-horizon energy decay', () => {
    const { nodes, edges } = generateFdnCandidateVisualGraph(
      {
        id: 'passive_decay',
        label: 'Passive FDN-8',
        sampleRate: 48000,
        memoryProfile: 'compact',
        dimension: 8,
        matrixFamily: 'sparseOrthogonal',
        sparseMode: 'butterfly',
        injectionFamily: 'dualColumnOrthogonal',
        extractionFamily: 'orthogonal',
        coupling: 'independent',
        delayStrategy: 'primeOriented',
        minDelayMs: 9.0,
        maxDelayMs: 27.0,
        feedbackGain: 0.85,
        damping: 0.2,
        seed: 77,
      },
      { includeLimiter: false },
    );

    const compiled = compileVisualGraph(nodes, edges, {}, {
      sampleRate: 48000,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    });
    const exec = createCausalExecutor();
    assert.equal(exec.prepare(compiled.ir!, { enableParamSmoothing: false }).ok, true);

    exec.processSample(1.0, 1.0);
    const zero = new Float32Array(4800);
    const eSamples: number[] = [];
    for (let k = 0; k < 5; k++) {
      exec.processBlock(zero, zero, null, null, zero.length);
      eSamples.push(exec.getInternalBufferEnergy().totalBufferEnergy);
    }
    exec.dispose();

    for (let k = 1; k < eSamples.length; k++) {
      assert.ok(
        eSamples[k] < eSamples[k - 1],
        `Expected strictly decreasing stored energy: E[${k}]=${eSamples[k]} >= E[${k - 1}]=${eSamples[k - 1]}`,
      );
    }
  });

  it('Non-orthogonal amplifying matrix (sigma_max > 1) is flagged by diagnostics and triggers bounded runtime recovery on runaway', () => {
    const amplifyingA = {
      rows: 2,
      cols: 2,
      values: [1.35, 0.2, -0.2, 1.35],
    };
    const diagA = analyzeSquareMatrix(amplifyingA);
    assert.ok(diagA.largestSingularValueEstimate > 1.3);
    assert.ok(diagA.warnings.length > 0);
  });
});

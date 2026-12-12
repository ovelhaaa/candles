import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateFdnCandidate,
  exportFdnCandidatesToCsv,
  runFdnParameterSweep,
} from '../../src/dsp/fdn/designer/fdnDesigner';
import { LabExperimentWorkerClient } from '../../src/workers/labExperimentClient';
import {
  computeParetoFront,
  evaluateColorationMetrics,
  evaluateGuardedMixingTime,
  ParetoCandidateMetrics,
} from '../../src/dsp/diffusion/paretoAndColoration';
import { calibrateT30Numerically } from '../../src/dsp/analysis/calibration';

describe('M3.2 FDN Designer, Worker Client & M3.2 Part A Foundation Fixes', () => {
  it('FDN Parameter Sweep produces Pareto front and valid CSV export', () => {
    const res = runFdnParameterSweep({
      sampleRate: 48000,
      memoryProfile: 'compact',
      dimensions: [4],
      matrixFamilies: ['hadamard', 'householder'],
      injectionFamilies: ['dualColumnOrthogonal'],
      extractionFamilies: ['orthogonal', 'alternatingSigns'],
      couplings: ['independent'],
      delayStrategy: 'primeOriented',
      minDelayMs: 11.3,
      maxDelayMs: 35.1,
      feedbackGain: 0.84,
      damping: 0.16,
      irDurationSec: 0.45,
      maxPoints: 4,
    });
    assert.equal(res.completedCount, 4);
    assert.equal(res.cancelled, false);
    assert.ok(res.pareto.paretoFront.length >= 1);
    const csv = exportFdnCandidatesToCsv(res.candidates);
    assert.ok(csv.includes('monoFdnDelayBytes'));
    assert.equal(csv.split('\n').length, 5);
  });

  it('LabExperimentWorkerClient runs FDN Equal-Memory cleanly in headless fallback', async () => {
    const client = new LabExperimentWorkerClient();
    const { report, meta } = await client.runFdnEqualMemory([32], 48000);
    assert.equal(meta.executedInWorker, false);
    assert.equal(report.budgetsKiB[0], 32);
    assert.ok(report.entries.length >= 5);
    client.dispose();
  });

  it('M3.2.0-D & M3.2.0-E: Full FFT does not silently truncate 48,000-sample IR and preserves UNKNOWN systemClass', () => {
    const ir = new Float32Array(48000);
    ir[0] = 1.0;
    ir[40000] = 0.25; // Beyond legacy 32,768 cutoff!
    const col = evaluateColorationMetrics(ir, 48000, 'UNKNOWN');
    assert.equal(col.systemClass, 'UNKNOWN');
    assert.equal(col.isTruncated, false);
    assert.equal(col.analyzedSamples, 48000);
    assert.equal(col.dftSize, 65536);
    assert.equal(col.residualTailEnergyRatio, 0);
    assert.equal(col.magnitudeRippleDb, null, 'UNKNOWN systems must not report certified LTI magnitudeRippleDb');
  });

  it('M3.2.0-F: Guarded mixing time preserves null NED on silent signals and Pareto excludes invalid candidates from dominating valid ones', () => {
    const silent = new Float32Array(4800);
    const mix = evaluateGuardedMixingTime(silent, 48000);
    assert.equal(mix.valid, false);
    assert.equal(mix.instantNed50ms, null);
    assert.equal(mix.meanNed0to100ms, null);
    assert.equal(mix.meanLateNed, null);

    const candidates: ParetoCandidateMetrics[] = [
      {
        id: 'valid_good',
        label: 'Valid Good',
        mixingTimeMs: 42,
        earlyNed100ms: 0.85,
        meanLateNed: 0.96,
        delayMemoryBytes: 16000,
        totalMemoryBytes: 20000,
        opsPerSample: 40,
        colorationPeriodicity: 0.12,
        crestFactorDb: 12,
      },
      {
        id: 'invalid_missing_metrics',
        label: 'Invalid Missing',
        mixingTimeMs: null,
        earlyNed100ms: null,
        meanLateNed: null,
        delayMemoryBytes: 4000,
        totalMemoryBytes: 5000,
        opsPerSample: 10,
        colorationPeriodicity: null,
        crestFactorDb: null,
      },
    ];
    const pareto = computeParetoFront(candidates, {
      missingMetricPolicy: 'exclude_invalid_from_dominance',
    });
    assert.equal(pareto.paretoFront.length, 1);
    assert.equal(pareto.paretoFront[0].id, 'valid_good');
    assert.equal(pareto.invalidMetricCandidates.length, 1);
    assert.equal(pareto.invalidMetricCandidates[0].id, 'invalid_missing_metrics');
  });

  it('M3.2.0-G: Safeguarded T30 calibration converges honestly within tolerance or reports non-convergence', () => {
    // Simple analytic monotonic model: T30(g) = -0.15 / log10(g) -> target 1.5s at g = 10^(-0.1) ~= 0.7943
    const res = calibrateT30Numerically(
      (g) => ({ t30Sec: -0.15 / Math.log10(g), valid: true }),
      {
        targetT30Sec: 1.5,
        tolerancePct: 3.0,
        minParam: 0.5,
        maxParam: 0.98,
        maxIterations: 18,
      },
    );
    assert.equal(res.converged, true);
    assert.equal(res.metricValid, true);
    assert.ok(res.achievedT30Sec !== null && Math.abs(res.achievedT30Sec - 1.5) <= 0.05);

    const impossible = calibrateT30Numerically(
      (g) => ({ t30Sec: -0.15 / Math.log10(g), valid: true }),
      {
        targetT30Sec: 10.0,
        tolerancePct: 3.0,
        minParam: 0.5,
        maxParam: 0.7,
        maxIterations: 8,
      },
    );
    assert.equal(impossible.converged, false);
  });

  it('evaluateFdnCandidate populates complete energyFlowLines and monoSavingsBytes', () => {
    const ev = evaluateFdnCandidate(
      {
        id: 'designer_smoke',
        label: 'Designer Smoke FDN-4',
        sampleRate: 48000,
        memoryProfile: 'compact',
        dimension: 4,
        matrixFamily: 'hadamard',
        injectionFamily: 'dualColumnOrthogonal',
        extractionFamily: 'orthogonal',
        coupling: 'independent',
        delayStrategy: 'primeOriented',
        minDelayMs: 11.3,
        maxDelayMs: 37.9,
        feedbackGain: 0.84,
        damping: 0.18,
        seed: 1337,
      },
      { irDurationSec: 0.5 },
    );
    assert.equal(ev.compiledOk, true);
    assert.equal(ev.energyFlowLines.length, 4);
    assert.ok(ev.monoSavingsBytes > 0);
  });
});

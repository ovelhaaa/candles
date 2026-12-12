import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeInjectionMatrix,
  buildInjectionMatrix,
  orthonormalizeInjectionMatrix,
} from '../../src/dsp/fdn/injection/injectionMatrix';
import {
  analyzeExtractionMatrix,
  buildExtractionMatrix,
  orthonormalizeExtractionMatrix,
} from '../../src/dsp/fdn/extraction/extractionMatrix';
import { evaluateFdnCandidate } from '../../src/dsp/fdn/designer/fdnDesigner';
import { RectangularMatrixData } from '../../src/dsp/fdn/matrix/types';

describe('M3.2 True Stereo 2x2 Laboratory, Rectangular B/C & Rank-1 Collapse Detection', () => {
  it('Built-in orthogonal B and C families have rank 2 and pass column/row orthogonality', () => {
    for (const dim of [2, 4, 8] as const) {
      const B = buildInjectionMatrix({ dimension: dim, family: 'dualColumnOrthogonal', seed: 1337 });
      assert.equal(B.rows, dim);
      assert.equal(B.cols, 2);
      const diagB = analyzeInjectionMatrix(B);
      assert.equal(diagB.isRankDeficient, false);
      assert.ok(diagB.orthonormalityErrorFrob < 1e-10);

      const C = buildExtractionMatrix({ dimension: dim, family: 'orthogonal', coupling: 'independent', seed: 1337 }, B);
      assert.equal(C.rows, 2);
      assert.equal(C.cols, dim);
      const diagC = analyzeExtractionMatrix(C);
      assert.equal(diagC.isRankDeficient, false);
      assert.ok(diagC.orthonormalityErrorFrob < 1e-10);
    }
  });

  it('Collinear B matrix triggers Rank-1 collapse detection in BOTH structural diagnostics and 2x2 FFT SVD', () => {
    // Both stereo inputs inject identically into the tank -> pure mono bottleneck!
    const rank1B: RectangularMatrixData = {
      rows: 4,
      cols: 2,
      values: [
        0.5, 0.5,
        0.5, 0.5,
        0.5, 0.5,
        0.5, 0.5,
      ],
    };
    const diagB = analyzeInjectionMatrix(rank1B);
    assert.equal(diagB.isRankDeficient, true);
    assert.ok(diagB.warnings.length > 0);

    const ev = evaluateFdnCandidate(
      {
        id: 'rank1_bottle_test',
        label: 'Rank-1 Bottleneck Test',
        sampleRate: 48000,
        memoryProfile: 'compact',
        dimension: 4,
        matrixFamily: 'hadamard',
        injectionFamily: 'custom',
        extractionFamily: 'orthogonal',
        coupling: 'independent',
        delayStrategy: 'primeOriented',
        minDelayMs: 11.3,
        maxDelayMs: 37.9,
        feedbackGain: 0.8,
        damping: 0.15,
        seed: 1337,
        customMatrixB: rank1B,
      },
      { irDurationSec: 0.6 },
    );

    assert.equal(ev.compiledOk, true);
    assert.ok(ev.stereoLab);
    assert.equal(ev.stereoLab!.frequency2x2.isGloballyRank1Collapsed, true);
    assert.ok(ev.stereoLab!.frequency2x2.rank1CollapsedFraction > 0.95);
    assert.ok(ev.warnings.some((w) => w.includes('Rank-1')));
  });

  it('Full-rank True Stereo FDN-4 produces full-rank 2x2 transfer matrix, non-identical L/R paths, and valid stereo windows', () => {
    const ev = evaluateFdnCandidate(
      {
        id: 'full_rank_stereo_test',
        label: 'Full-Rank True Stereo FDN-4',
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
        damping: 0.16,
        seed: 1337,
      },
      { irDurationSec: 0.8 },
    );

    assert.equal(ev.compiledOk, true);
    assert.ok(ev.stereoLab);
    assert.equal(ev.stereoLab!.frequency2x2.isGloballyRank1Collapsed, false);
    assert.ok(ev.stereoLab!.frequency2x2.meanSingularRatioSigma2OverSigma1 > 0.15);
    assert.ok(ev.stereoLab!.iaccFull !== null && ev.stereoLab!.iaccFull < 0.95);
    assert.equal(ev.stereoLab!.windows.length, 5);
    assert.ok(ev.stereoLab!.channelBalance.energyLL > 0);
    assert.ok(ev.stereoLab!.channelBalance.energyRR > 0);
    assert.ok(ev.stereoLab!.channelBalance.energyLR > 0);
    assert.ok(ev.stereoLab!.channelBalance.energyRL > 0);
  });

  it('Explicit orthonormalize helpers restore unit norms and orthogonality for custom B and C', () => {
    const skewedB: RectangularMatrixData = {
      rows: 4,
      cols: 2,
      values: [1.2, 0.4, 0.8, -0.5, -0.3, 1.1, 0.6, 0.7],
    };
    const orthB = orthonormalizeInjectionMatrix(skewedB);
    assert.ok(analyzeInjectionMatrix(orthB).orthonormalityErrorFrob < 1e-10);

    const skewedC: RectangularMatrixData = {
      rows: 2,
      cols: 4,
      values: [1.0, 0.5, -0.4, 0.8, 0.3, -0.9, 1.1, -0.2],
    };
    const orthC = orthonormalizeExtractionMatrix(skewedC);
    assert.ok(analyzeExtractionMatrix(orthC).orthonormalityErrorFrob < 1e-10);
  });
});

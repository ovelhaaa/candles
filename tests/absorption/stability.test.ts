import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeAbsorptionStability,
  classifyFreezeEligibility,
  designFdnAbsorption,
} from '../../src/dsp/absorption';
import { analyzeSquareMatrix, buildFeedbackMatrix } from '../../src/dsp/fdn/matrix/feedbackMatrices';
import { ABSORPTION_LAB_PRESETS } from '../../src/config/absorptionPresets';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';

test('Stability Inspector accurately classifies orthogonal, non-normal, and expansive matrices', () => {
  const fs = 48000;
  const delays = [811, 1291, 1789, 2347];
  const design = designFdnAbsorption(delays, fs, {
    mode: 'THREE_BAND_RT60',
    topology: 'firstOrderShelf',
    rt60Sec: 2.5,
    hfDecayRatio: 0.45,
    lfDecayRatio: 1.2,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3500,
  });

  const matOrtho = buildFeedbackMatrix({ family: 'hadamard', dimension: 4 });
  const repOrtho = analyzeAbsorptionStability(matOrtho, design);
  assert.equal(repOrtho.stabilityClass, 'GUARANTEED_PASSIVE_SUFFICIENT');
  assert.equal(repOrtho.freezeEligibility, 'FREEZE_SUPPORTED');
  assert.equal(repOrtho.isGuaranteedPassive, true);
  assert.ok(repOrtho.sufficientDissipationBound < 1.0);

  const matNonNormal = {
    rows: 4,
    cols: 4,
    values: [
      0.8, 0.9, 0, 0,
      0, 0.8, 0, 0,
      0, 0, 0.8, 0,
      0, 0, 0, 0.8,
    ],
  };
  const freezeNonNormal = classifyFreezeEligibility(analyzeSquareMatrix(matNonNormal));
  assert.equal(freezeNonNormal.status, 'FREEZE_REQUIRES_ATTENUATION');

  const matExp = {
    rows: 4,
    cols: 4,
    values: [
      1.3, 0, 0, 0,
      0, 1.3, 0, 0,
      0, 0, 1.3, 0,
      0, 0, 0, 1.3,
    ],
  };
  const repExp = analyzeAbsorptionStability(matExp, design);
  assert.equal(repExp.stabilityClass, 'EXPANSIVE_OR_UNSTABLE');
  assert.equal(repExp.freezeEligibility, 'FREEZE_REJECTED');
  assert.equal(repExp.isGuaranteedPassive, false);
});

test('Extreme RT60 values (0.05s and 60s) remain strictly passive with all poles inside unit circle', () => {
  const fs = 48000;
  const delays = [907, 1321, 1811, 2293];
  const matA = buildFeedbackMatrix({ family: 'householder', dimension: 4 });

  for (const rt60 of [0.05, 60.0]) {
    for (const topology of ['firstOrderShelf', 'biquadShelf', 'onePole'] as const) {
      const design = designFdnAbsorption(delays, fs, {
        mode: 'THREE_BAND_RT60',
        topology,
        rt60Sec: rt60,
        hfDecayRatio: 0.4,
        lfDecayRatio: 1.2,
        lfCrossoverHz: 250,
        hfCrossoverHz: 3500,
      });
      const report = analyzeAbsorptionStability(matA, design);
      assert.equal(design.allFinite, true, `Non-finite coeffs for RT60=${rt60}, topo=${topology}`);
      assert.equal(design.allPolesInsideUnitCircle, true, `Pole >= 1 for RT60=${rt60}, topo=${topology}`);
      assert.equal(report.isGuaranteedPassive, true, `Not passive for RT60=${rt60}, topo=${topology}`);
    }
  }
});

test('All 8 Absorption Lab presets pass 30-second limiter-OFF numerical stability & finiteness stress', () => {
  assert.equal(ABSORPTION_LAB_PRESETS.length, 8);
  const fs = 48000;
  const totalSamples = fs * 30;
  const blockSize = 128;
  const inL = new Float32Array(blockSize);
  const inR = new Float32Array(blockSize);
  const outL = new Float32Array(blockSize);
  const outR = new Float32Array(blockSize);

  for (const preset of ABSORPTION_LAB_PRESETS) {
    const compiled = compileVisualGraph(preset.nodes, preset.edges, {}, {
      sampleRate: fs,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    });
    assert.equal(compiled.ok, true, `Preset ${preset.name} failed to compile`);

    const exec = createCausalExecutor();
    exec.prepare(compiled.ir!, { enableParamSmoothing: false });

    let maxAbs = 0;
    let nonFiniteCount = 0;
    let lcg = 0x12345678;

    for (let off = 0; off < totalSamples; off += blockSize) {
      if (off < fs * 0.25) {
        for (let i = 0; i < blockSize; i++) {
          lcg = (Math.imul(lcg, 1664525) + 1013904223) >>> 0;
          inL[i] = ((lcg / 0xffffffff) * 2 - 1) * 0.25;
          lcg = (Math.imul(lcg, 1664525) + 1013904223) >>> 0;
          inR[i] = ((lcg / 0xffffffff) * 2 - 1) * 0.25;
        }
      } else {
        inL.fill(0);
        inR.fill(0);
      }

      exec.processBlock(inL, inR, outL, outR, blockSize);
      for (let i = 0; i < blockSize; i++) {
        const aL = Math.abs(outL[i]);
        const aR = Math.abs(outR[i]);
        if (!Number.isFinite(aL) || !Number.isFinite(aR)) nonFiniteCount++;
        if (aL > maxAbs) maxAbs = aL;
        if (aR > maxAbs) maxAbs = aR;
      }
    }

    assert.equal(nonFiniteCount, 0, `Preset ${preset.name} produced non-finite output in 30s limiter-OFF run`);
    assert.ok(maxAbs > 1e-4 && maxAbs < 20.0, `Preset ${preset.name} peak amplitude out of bounds: ${maxAbs}`);
  }
});

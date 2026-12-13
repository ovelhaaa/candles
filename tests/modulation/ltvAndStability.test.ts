import test from 'node:test';
import assert from 'node:assert/strict';
import { compileVisualGraph } from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';
import { classifyDspSystem } from '../../src/dsp/analysis/diagnostics/systemClassifier';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';
import {
  analyzeDelayCollisions,
  auditModAllpassPrimitive,
  captureLtvEnsembleImpulseResponses,
  runDelayPerturbationStudy,
  runModulatedEnsembleCalibration,
  runSustainedTonePitchBattery,
} from '../../src/dsp/modulation';
import { FdnDesignerSpec, generateFdnCandidateVisualGraph } from '../../src/dsp/fdn/designer/fdnDesigner';

function makeModSpec(overrides: Partial<FdnDesignerSpec> = {}): FdnDesignerSpec {
  return {
    id: 'ltv_test_fdn4',
    label: 'LTV Test FDN-4',
    sampleRate: 48000,
    memoryProfile: 'compact',
    dimension: 4,
    matrixFamily: 'hadamard',
    injectionFamily: 'dualColumnOrthogonal',
    extractionFamily: 'orthogonal',
    coupling: 'independent',
    delayStrategy: 'primeOriented',
    minDelayMs: 9.7,
    maxDelayMs: 28.1,
    feedbackGain: 0.85,
    damping: 0.2,
    dryMix: 0,
    wetMix: 1,
    freeze: false,
    seed: 3308,
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    rt60Sec: 2.2,
    hfDecayRatio: 0.5,
    lfDecayRatio: 1.05,
    lfCrossoverHz: 240,
    hfCrossoverHz: 3000,
    modulationEnabled: true,
    modulationMode: 'multiRateSine',
    modDepthMs: 0.45,
    modRateHz: 0.45,
    modRateSpread: 0.28,
    modPhaseMode: 'quadrature',
    modSeed: 3401,
    modInterpolation: 'cubic',
    modulationSafetyPolicy: 'balancedMusical',
    ...overrides,
  };
}

test('System classifier distinguishes static stereoFdn (LTI) from modulated stereoFdn (LTV)', () => {
  const staticSpec = makeModSpec({ modulationEnabled: false, modulationMode: 'none', modDepthMs: 0 });
  const modSpec = makeModSpec();

  const vgStatic = generateFdnCandidateVisualGraph(staticSpec, { includeLimiter: false });
  const vgMod = generateFdnCandidateVisualGraph(modSpec, { includeLimiter: false });

  const normStatic = normalizeDspGraph(vgStatic.nodes, vgStatic.edges, {});
  const normMod = normalizeDspGraph(vgMod.nodes, vgMod.edges, {});
  const clsStatic = classifyDspSystem(normStatic.graph!, 48000, false, 'causal_topological_v1');
  const clsMod = classifyDspSystem(normMod.graph!, 48000, false, 'causal_topological_v1');

  assert.equal(clsStatic.classification, 'LTI');
  assert.equal(clsMod.classification, 'LTV');
});

test('LTV Ensemble IR capture, sustained-tone sideband battery, modulated calibration, delay perturbation & modAllpass audit', () => {
  const staticSpec = makeModSpec({ modulationEnabled: false, modulationMode: 'none', modDepthMs: 0 });
  const modSpec = makeModSpec();

  const staticEns = captureLtvEnsembleImpulseResponses(staticSpec, {
    ensembleSize: 1,
    captureDurationSec: 1.35,
  });
  const modEns = captureLtvEnsembleImpulseResponses(modSpec, {
    ensembleSize: 3,
    captureDurationSec: 1.35,
    staticRefPersistence: staticEns.spectralPersistence,
  });

  assert.equal(staticEns.systemClass, 'LTI');
  assert.equal(modEns.systemClass, 'LTV');
  assert.equal(modEns.runs.length, 3);
  assert.equal(modEns.totalNonFinite, 0);
  assert.ok(modEns.t30Stats.validCount >= 1 && modEns.t30Stats.mean !== null);
  assert.ok(modEns.spectralPersistence.spectralPeakPersistenceDb !== null);
  assert.ok(modEns.stereoMotion.windowsEvaluated >= 1);

  const toneBattery = runSustainedTonePitchBattery(modSpec, {
    frequenciesHz: [440, 1000],
    durationSec: 1.0,
    warmupSec: 0.35,
    compareWithStatic: true,
  });
  assert.equal(toneBattery.entries.length, 2);
  assert.ok(toneBattery.meanExcessSidebandDb !== null);
  // Modulated tank must generate measurable sideband energy above static reference!
  assert.ok(toneBattery.maxExcessSidebandDb! > 0, `Expected positive excess sidebands over static, got ${toneBattery.maxExcessSidebandDb}`);

  const modCal = runModulatedEnsembleCalibration(modSpec, { ensembleSize: 2, maxIterations: 1 });
  assert.equal(modCal.calibrationTag, 'MODULATED_ENSEMBLE_CALIBRATION');
  assert.equal(modCal.passivePreserved, true);

  const collisions = analyzeDelayCollisions([466, 619, 919, 1349], 48000);
  assert.equal(collisions.delaysSamples.length, 4);
  assert.ok(collisions.coprimePairRatio >= 0 && collisions.coprimePairRatio <= 1);

  const perturb = runDelayPerturbationStudy(modSpec, { memoryProfile: 'compact' });
  assert.ok(perturb.candidates.length >= 2);
  assert.ok(perturb.targetBudgetSamples > 0);
  assert.ok(perturb.candidates[0].monoDelayBytes > 0);

  const modApAudit = auditModAllpassPrimitive(48000);
  assert.equal(modApAudit.passed, true);
  assert.equal(modApAudit.staticParityBitExact, true);
  assert.equal(modApAudit.energyBoundedUnderModulation, true);
  assert.equal(modApAudit.modulatedNonFiniteCount, 0);
});

test('Long-duration limiter-OFF stability stress (5s, 15s, 30s, 60s) under modulated cubic, linear & smoothRandom', () => {
  const fs = 48000;
  const configs: Array<{ name: string; spec: FdnDesignerSpec; durationSec: number; signal: 'impulse' | 'noise' | 'sine' | 'antiphase' }> = [
    { name: 'cubic_multiRate_5s_impulse', spec: makeModSpec({ modInterpolation: 'cubic', modulationMode: 'multiRateSine' }), durationSec: 5, signal: 'impulse' },
    { name: 'linear_smoothRandom_15s_noise', spec: makeModSpec({ modInterpolation: 'linear', modulationMode: 'smoothRandom', modDepthMs: 0.7 }), durationSec: 15, signal: 'noise' },
    { name: 'cubic_smoothRandom_30s_antiphase', spec: makeModSpec({ modInterpolation: 'cubic', modulationMode: 'smoothRandom', modDepthMs: 0.85, rt60Sec: 3.5 }), durationSec: 30, signal: 'antiphase' },
    { name: 'cubic_multiRate_60s_sine', spec: makeModSpec({ modInterpolation: 'cubic', modulationMode: 'multiRateSine', modDepthMs: 0.65, rt60Sec: 3.2 }), durationSec: 60, signal: 'sine' },
  ];

  for (const cfg of configs) {
    const vg = generateFdnCandidateVisualGraph(cfg.spec, { includeLimiter: false });
    const compiled = compileVisualGraph(vg.nodes, vg.edges, {}, {
      sampleRate: fs,
      memoryProfile: 'compact',
      temporalSemantics: 'causal_topological_v1',
    });
    assert.equal(compiled.ok, true, `Failed compiling ${cfg.name}`);
    const exec = createCausalExecutor();
    exec.prepare(compiled.ir!, { enableParamSmoothing: false });

    const totalSamples = cfg.durationSec * fs;
    const bs = 512;
    const inL = new Float32Array(bs);
    const inR = new Float32Array(bs);
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);
    let peak = 0;
    let state = 1234567;
    const nextRand = () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return (state / 4294967296) * 2 - 1;
    };

    for (let off = 0; off < totalSamples; off += bs) {
      const cnt = Math.min(bs, totalSamples - off);
      if (cfg.signal === 'impulse') {
        inL.fill(0);
        inR.fill(0);
        if (off === 0) {
          inL[0] = 0.9;
          inR[0] = 0.9;
        }
      } else if (cfg.signal === 'noise') {
        for (let i = 0; i < cnt; i++) {
          inL[i] = off < fs * 2 ? 0.1 * nextRand() : 0;
          inR[i] = off < fs * 2 ? 0.1 * nextRand() : 0;
        }
      } else if (cfg.signal === 'antiphase') {
        for (let i = 0; i < cnt; i++) {
          const s = off < fs * 2 ? 0.15 * Math.sin((2 * Math.PI * 330 * (off + i)) / fs) : 0;
          inL[i] = s;
          inR[i] = -s;
        }
      } else {
        for (let i = 0; i < cnt; i++) {
          const s = off < fs * 3 ? 0.12 * Math.sin((2 * Math.PI * 440 * (off + i)) / fs) : 0;
          inL[i] = s;
          inR[i] = s;
        }
      }

      exec.processBlock(inL, inR, outL, outR, cnt);
      for (let i = 0; i < cnt; i++) {
        assert.ok(Number.isFinite(outL[i]) && Number.isFinite(outR[i]), `Non-finite output in ${cfg.name}`);
        const a = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
        if (a > peak) peak = a;
      }
    }
    assert.ok(peak < 25, `${cfg.name} diverged: peak=${peak}`);
    assert.equal(exec.getDiagnostics().nonFiniteCount, 0);
  }
});

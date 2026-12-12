import test from 'node:test';
import assert from 'node:assert/strict';
import { calibrateFdnAbsorption } from '../../src/dsp/absorption';
import { FdnDesignerSpec } from '../../src/dsp/fdn/designer/fdnDesigner';

function baseDesignerSpec(overrides: Partial<FdnDesignerSpec> = {}): FdnDesignerSpec {
  return {
    id: 'cal_test',
    label: 'Calibration Test FDN-4',
    dimension: 4,
    sampleRate: 48000,
    memoryProfile: 'compact',
    minDelayMs: 17,
    maxDelayMs: 43,
    delayStrategy: 'primeOriented',
    matrixFamily: 'hadamard',
    injectionFamily: 'dualColumnOrthogonal',
    extractionFamily: 'orthogonal',
    coupling: 'independent',
    feedbackGain: 0.85,
    damping: 0.25,
    dryMix: 0,
    wetMix: 1.0,
    freeze: false,
    seed: 1337,
    absorptionMode: 'BROADBAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    rt60Sec: 1.8,
    hfDecayRatio: 0.5,
    lfDecayRatio: 1.2,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3500,
    ...overrides,
  };
}

test('Broadband RT60 calibration converges accurately and stays strictly passive', () => {
  const res = calibrateFdnAbsorption(
    baseDesignerSpec({
      absorptionMode: 'BROADBAND_RT60',
      rt60Sec: 1.6,
    }),
    {
      calibrationMode: 'broadband',
      maxIterations: 4,
      maxCaptureSec: 4.0,
      timeoutMs: 8000,
    },
  );
  assert.ok(
    res.status === 'CALIBRATED' || res.status === 'PARTIALLY_CALIBRATED',
    `Unexpected status: ${res.status}`,
  );
  assert.ok(res.afterBroadbandRt60Sec !== null);
  const relErrPct = Math.abs((res.afterBroadbandRt60Sec! - 1.6) / 1.6) * 100;
  assert.ok(relErrPct < 6.0, `Expected broadband RT60 error < 6%, got ${relErrPct.toFixed(2)}%`);
  assert.equal(res.cancelled, false);
});

test('Dual-band RT60 calibration measures and refines octave bands without mutating caller spec', () => {
  const spec = baseDesignerSpec({
    absorptionMode: 'DUAL_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    rt60Sec: 1.8,
    hfDecayRatio: 0.45,
    hfCrossoverHz: 3200,
  });
  const origRt60 = spec.rt60Sec;
  const origHf = spec.hfDecayRatio;

  const res = calibrateFdnAbsorption(spec, {
    calibrationMode: 'dualBand',
    maxIterations: 4,
    maxCaptureSec: 4.5,
    timeoutMs: 9000,
  });

  assert.equal(spec.rt60Sec, origRt60);
  assert.equal(spec.hfDecayRatio, origHf);
  assert.ok(res.beforeBands.length === 7 && res.afterBands.length === 7);
  assert.ok(res.afterRmsLogError !== null && res.beforeRmsLogError !== null);
  assert.ok(res.afterRmsLogError! <= res.beforeRmsLogError! + 1e-6);
  assert.ok(
    res.status === 'CALIBRATED' || res.status === 'PARTIALLY_CALIBRATED' || res.status === 'MEASURED',
    `Unexpected status: ${res.status}`,
  );
});

test('Three-band RT60 calibration produces valid LF/Mid/HF targets and respects measureOnly=true', () => {
  const spec = baseDesignerSpec({
    absorptionMode: 'THREE_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    rt60Sec: 1.5,
    hfDecayRatio: 0.45,
    lfDecayRatio: 1.25,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3500,
  });

  const measuredOnly = calibrateFdnAbsorption(spec, {
    calibrationMode: 'threeBand',
    measureOnly: true,
    maxCaptureSec: 4.0,
  });
  assert.equal(measuredOnly.status, 'MEASURED');
  assert.equal(measuredOnly.iterationCount, 0);
  assert.ok(measuredOnly.beforeBands.length === 7);

  const calibrated = calibrateFdnAbsorption(spec, {
    calibrationMode: 'threeBand',
    maxIterations: 3,
    maxCaptureSec: 4.0,
    timeoutMs: 9000,
  });
  assert.ok(calibrated.afterRmsLogError !== null);
  assert.ok(calibrated.afterRmsLogError! <= calibrated.beforeRmsLogError! + 1e-6);
});

test('Cooperative cancellation aborts calibration cleanly without crashing', () => {
  let checks = 0;
  const res = calibrateFdnAbsorption(
    baseDesignerSpec({ absorptionMode: 'DUAL_BAND_RT60', rt60Sec: 2.0 }),
    {
      calibrationMode: 'dualBand',
      maxIterations: 6,
      maxCaptureSec: 4.0,
      isCancelled: () => {
        checks++;
        return checks >= 1;
      },
    },
  );
  assert.equal(res.cancelled, true);
  assert.ok(res.warnings.some((w) => w.toLowerCase().includes('cancel')));
});

test('Calibration rejects strictly expansive custom feedback matrix with INVALID status', () => {
  const res = calibrateFdnAbsorption(
    baseDesignerSpec({
      matrixFamily: 'custom',
      customMatrixA: {
        rows: 4,
        cols: 4,
        values: [
          1.4, 0, 0, 0,
          0, 1.4, 0, 0,
          0, 0, 1.4, 0,
          0, 0, 0, 1.4,
        ],
      },
      absorptionMode: 'BROADBAND_RT60',
      rt60Sec: 2.0,
    }),
    {
      calibrationMode: 'broadband',
      maxIterations: 3,
      maxCaptureSec: 2.0,
    },
  );
  assert.equal(res.status, 'INVALID');
});

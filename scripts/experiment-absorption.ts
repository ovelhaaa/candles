/**
 * Candles M3.3 — Dual-Band, Three-Band, Filter Topology Comparison & Octave Filterbank Qualification
 *
 * Writes:
 *   - reports/m3_3_dualband_absorption_validation.json
 *   - reports/m3_3_threeband_absorption_validation.json
 *   - reports/m3_3_filter_topology_comparison.json
 *   - reports/m3_3_octave_filterbank_qualification.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import {
  analyzeAbsorptionStability,
  calibrateFdnAbsorption,
  computeAbsorptionResourceEstimate,
  designFdnAbsorption,
  qualifyOctaveBandFilterbankOnSynthetics,
} from '../src/dsp/absorption';
import { buildFeedbackMatrix } from '../src/dsp/fdn';
import { FdnDesignerSpec } from '../src/dsp/fdn/designer/fdnDesigner';
import type { AbsorptionFilterTopology } from '../src/dsp/absorption/types';

function getProvenance() {
  try {
    const sha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return { gitMetadataAvailable: true, commitSha: sha };
  } catch {
    return { gitMetadataAvailable: false, commitSha: 'unavailable_no_git_in_sandbox' };
  }
}

function makeBaseSpec(overrides: Partial<FdnDesignerSpec> = {}): FdnDesignerSpec {
  return {
    id: 'abs_exp',
    label: 'Absorption Experiment FDN-4',
    sampleRate: 48000,
    memoryProfile: 'compact',
    dimension: 4,
    matrixFamily: 'hadamard',
    injectionFamily: 'dualColumnOrthogonal',
    extractionFamily: 'orthogonal',
    coupling: 'independent',
    delayStrategy: 'primeOriented',
    minDelayMs: 13.7,
    maxDelayMs: 41.3,
    feedbackGain: 0.85,
    damping: 0.0,
    dryMix: 0,
    wetMix: 1.0,
    freeze: false,
    seed: 3311,
    absorptionMode: 'DUAL_BAND_RT60',
    absorptionTopology: 'firstOrderShelf',
    rt60Sec: 2.0,
    hfDecayRatio: 0.45,
    lfDecayRatio: 1.2,
    lfCrossoverHz: 250,
    hfCrossoverHz: 3200,
    ...overrides,
  };
}

async function main() {
  const sampleRate = 48000;
  const prov = getProvenance();
  const reportsDir = path.resolve('reports');
  fs.mkdirSync(reportsDir, { recursive: true });

  // ------------------------------------------------------------------
  // 1. Dual-Band Absorption Validation
  // ------------------------------------------------------------------
  const dualCases = [
    { name: 'Warm Chamber (HF=0.45 @ 2.8k)', rt60Sec: 2.0, hfDecayRatio: 0.45, hfCrossoverHz: 2800 },
    { name: 'Dark Velvet (HF=0.25 @ 1.8k)', rt60Sec: 2.8, hfDecayRatio: 0.25, hfCrossoverHz: 1800 },
    { name: 'Bright Airy (HF=0.80 @ 4.5k)', rt60Sec: 1.8, hfDecayRatio: 0.80, hfCrossoverHz: 4500 },
    { name: 'Tight Studio (HF=0.50 @ 3.5k)', rt60Sec: 0.8, hfDecayRatio: 0.50, hfCrossoverHz: 3500 },
  ];

  const dualResults = dualCases.map((tc) => {
    const spec = makeBaseSpec({
      absorptionMode: 'DUAL_BAND_RT60',
      absorptionTopology: 'firstOrderShelf',
      rt60Sec: tc.rt60Sec,
      hfDecayRatio: tc.hfDecayRatio,
      hfCrossoverHz: tc.hfCrossoverHz,
    });
    const cal = calibrateFdnAbsorption(spec, {
      calibrationMode: 'dualBand',
      maxIterations: 4,
      maxCaptureSec: Math.min(7.0, Math.max(2.5, tc.rt60Sec * 1.4)),
      timeoutMs: 9000,
    });
    return {
      caseName: tc.name,
      target: tc,
      status: cal.status,
      beforeRmsLogError: cal.beforeRmsLogError,
      afterRmsLogError: cal.afterRmsLogError,
      beforeMaxRelErrorPct: cal.beforeMaxRelErrorPct,
      afterMaxRelErrorPct: cal.afterMaxRelErrorPct,
      calibratedSpec: {
        rt60Sec: cal.calibratedSpec.rt60Sec,
        hfDecayRatio: cal.calibratedSpec.hfDecayRatio,
      },
      bandsAfter: cal.afterBands.map((b) => ({
        hz: b.centerFreqHz,
        targetSec: b.targetRt60Sec,
        measuredSec: b.measuredRt60Sec,
        relErrPct: b.relativeErrorPct,
        valid: b.validForCalibration,
      })),
      elapsedMs: cal.elapsedMs,
    };
  });

  const dualPassed = dualResults.every(
    (r) =>
      r.status !== 'INVALID' &&
      r.afterRmsLogError !== null &&
      r.beforeRmsLogError !== null &&
      r.afterRmsLogError <= r.beforeRmsLogError + 1e-6,
  );
  fs.writeFileSync(
    path.join(reportsDir, 'm3_3_dualband_absorption_validation.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        milestone: 'M3.3',
        reportType: 'dualband_absorption_validation',
        generatedAtIso: new Date().toISOString(),
        provenance: prov,
        status: dualPassed ? 'PASS' : 'FAIL',
        sampleRate,
        cases: dualResults,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  // ------------------------------------------------------------------
  // 2. Three-Band Absorption Validation
  // ------------------------------------------------------------------
  const threeCases = [
    { name: 'Concert Hall Warm LF + Damped HF', rt60Sec: 2.2, lfDecayRatio: 1.25, hfDecayRatio: 0.45, lfCrossoverHz: 250, hfCrossoverHz: 3200 },
    { name: 'Tight LF Control + Dark HF', rt60Sec: 1.8, lfDecayRatio: 0.75, hfDecayRatio: 0.35, lfCrossoverHz: 220, hfCrossoverHz: 2600 },
    { name: 'Cathedral Bloom (LF=1.35, HF=0.30)', rt60Sec: 3.2, lfDecayRatio: 1.35, hfDecayRatio: 0.30, lfCrossoverHz: 280, hfCrossoverHz: 2400 },
    { name: 'Airy Plate (LF=0.85, HF=0.75)', rt60Sec: 2.0, lfDecayRatio: 0.85, hfDecayRatio: 0.75, lfCrossoverHz: 240, hfCrossoverHz: 4500 },
  ];

  const threeResults = threeCases.map((tc) => {
    const spec = makeBaseSpec({
      absorptionMode: 'THREE_BAND_RT60',
      absorptionTopology: 'firstOrderShelf',
      rt60Sec: tc.rt60Sec,
      lfDecayRatio: tc.lfDecayRatio,
      hfDecayRatio: tc.hfDecayRatio,
      lfCrossoverHz: tc.lfCrossoverHz,
      hfCrossoverHz: tc.hfCrossoverHz,
    });
    const cal = calibrateFdnAbsorption(spec, {
      calibrationMode: 'threeBand',
      maxIterations: 4,
      maxCaptureSec: Math.min(8.0, Math.max(3.0, tc.rt60Sec * tc.lfDecayRatio * 1.35)),
      timeoutMs: 9000,
    });
    return {
      caseName: tc.name,
      target: tc,
      status: cal.status,
      beforeRmsLogError: cal.beforeRmsLogError,
      afterRmsLogError: cal.afterRmsLogError,
      beforeMaxRelErrorPct: cal.beforeMaxRelErrorPct,
      afterMaxRelErrorPct: cal.afterMaxRelErrorPct,
      calibratedSpec: {
        rt60Sec: cal.calibratedSpec.rt60Sec,
        lfDecayRatio: cal.calibratedSpec.lfDecayRatio,
        hfDecayRatio: cal.calibratedSpec.hfDecayRatio,
      },
      bandsAfter: cal.afterBands.map((b) => ({
        hz: b.centerFreqHz,
        targetSec: b.targetRt60Sec,
        measuredSec: b.measuredRt60Sec,
        relErrPct: b.relativeErrorPct,
        valid: b.validForCalibration,
      })),
      elapsedMs: cal.elapsedMs,
    };
  });

  const threePassed = threeResults.every(
    (r) =>
      r.status !== 'INVALID' &&
      r.afterRmsLogError !== null &&
      r.beforeRmsLogError !== null &&
      r.afterRmsLogError <= r.beforeRmsLogError + 1e-6,
  );
  fs.writeFileSync(
    path.join(reportsDir, 'm3_3_threeband_absorption_validation.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        milestone: 'M3.3',
        reportType: 'threeband_absorption_validation',
        generatedAtIso: new Date().toISOString(),
        provenance: prov,
        status: threePassed ? 'PASS' : 'FAIL',
        sampleRate,
        cases: threeResults,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  // ------------------------------------------------------------------
  // 3. Filter Topology Comparison (firstOrderShelf vs biquadShelf vs onePole)
  // ------------------------------------------------------------------
  const topologies: AbsorptionFilterTopology[] = ['firstOrderShelf', 'biquadShelf', 'onePole'];
  const delays = [659, 997, 1423, 1987];
  const matA = buildFeedbackMatrix({ family: 'hadamard', dimension: 4 });

  const topoEntries = topologies.map((topology) => {
    const design = designFdnAbsorption(delays, sampleRate, {
      mode: 'THREE_BAND_RT60',
      topology,
      rt60Sec: 2.2,
      hfDecayRatio: 0.45,
      lfDecayRatio: 1.25,
      lfCrossoverHz: 250,
      hfCrossoverHz: 3200,
    });
    const stab = analyzeAbsorptionStability(matA, design);
    const res = computeAbsorptionResourceEstimate('THREE_BAND_RT60', topology, 4);
    const cal = calibrateFdnAbsorption(
      makeBaseSpec({
        absorptionMode: 'THREE_BAND_RT60',
        absorptionTopology: topology,
        rt60Sec: 2.2,
        hfDecayRatio: 0.45,
        lfDecayRatio: 1.25,
        lfCrossoverHz: 250,
        hfCrossoverHz: 3200,
      }),
      { calibrationMode: 'threeBand', measureOnly: true, maxCaptureSec: 5.5 },
    );
    return {
      topology,
      allLinesStrictlyPassive: design.allLinesStrictlyPassive,
      maxPoleRadius: Number(design.maxPoleRadiusOverall.toFixed(6)),
      maxLineGainAcrossAllFreqs: Number(design.maxLineGainAcrossAllFreqs.toFixed(6)),
      sufficientDissipationBound: Number(stab.sufficientDissipationBound.toFixed(6)),
      stabilityClass: stab.stabilityClass,
      opsPerSampleAbsorption: res.opsPerSampleAbsorption,
      totalAbsorptionOverheadBytes: res.totalAbsorptionOverheadBytes,
      analyticalDesignRmsLogError: cal.beforeRmsLogError,
      analyticalDesignMaxRelErrorPct: cal.beforeMaxRelErrorPct,
      measuredBands: cal.beforeBands.map((b) => ({
        hz: b.centerFreqHz,
        targetSec: b.targetRt60Sec,
        measuredSec: b.measuredRt60Sec,
        relErrPct: b.relativeErrorPct,
      })),
    };
  });

  const topoPassed = topoEntries.every((e) => e.allLinesStrictlyPassive && e.maxPoleRadius < 1.0);
  fs.writeFileSync(
    path.join(reportsDir, 'm3_3_filter_topology_comparison.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        milestone: 'M3.3',
        reportType: 'filter_topology_comparison',
        generatedAtIso: new Date().toISOString(),
        provenance: prov,
        status: topoPassed ? 'PASS' : 'FAIL',
        sampleRate,
        comparisonTarget: {
          mode: 'THREE_BAND_RT60',
          rt60Sec: 2.2,
          lfDecayRatio: 1.25,
          hfDecayRatio: 0.45,
          lfCrossoverHz: 250,
          hfCrossoverHz: 3200,
        },
        topologies: topoEntries,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  // ------------------------------------------------------------------
  // 4. Octave-Band Filterbank Synthetic Ground-Truth Qualification
  // ------------------------------------------------------------------
  const synthQual = qualifyOctaveBandFilterbankOnSynthetics(sampleRate);
  const absErrs = synthQual.entries
    .map((e) => e.relativeErrorPct)
    .filter((v): v is number => v !== null)
    .map((v) => Math.abs(v));
  fs.writeFileSync(
    path.join(reportsDir, 'm3_3_octave_filterbank_qualification.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        milestone: 'M3.3',
        reportType: 'octave_filterbank_qualification',
        generatedAtIso: new Date().toISOString(),
        provenance: prov,
        status: synthQual.passed ? 'PASS' : 'FAIL',
        sampleRate,
        summary: {
          totalFixtureBands: synthQual.entries.length,
          passedBands: synthQual.entries.filter((e) => e.passed).length,
          meanAbsRelErrorPct: Number((absErrs.reduce((a, b) => a + b, 0) / Math.max(1, absErrs.length)).toFixed(2)),
          maxAbsRelErrorPct: Number(Math.max(0, ...absErrs).toFixed(2)),
        },
        entries: synthQual.entries,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  console.log(
    `[experiment:absorption] dual=${dualPassed ? 'PASS' : 'FAIL'} three=${threePassed ? 'PASS' : 'FAIL'} topo=${topoPassed ? 'PASS' : 'FAIL'} synth=${synthQual.passed ? 'PASS' : 'FAIL'}`,
  );
  if (!dualPassed || !threePassed || !topoPassed || !synthQual.passed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

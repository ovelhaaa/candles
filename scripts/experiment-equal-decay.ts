/**
 * Candles M3.3 — Controlled Equal-Decay & Equal-Memory Experiments + Compact Signature Candidates
 *
 * Writes:
 *   - reports/m3_3_equal_decay_experiments.json
 *   - reports/m3_3_compact_signature_candidates.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import {
  analyzeMultichannelOctaveDecay,
  buildOctaveCalibrationPoints,
  computeAbsorptionResourceEstimate,
} from '../src/dsp/absorption';
import { analyzeSchroederDecay } from '../src/dsp/analysis/decay/schroeder';
import {
  evaluateColorationMetrics,
  evaluateGuardedMixingTime,
} from '../src/dsp/diffusion';
import { compileVisualGraph } from '../src/dsp/compiler';
import { createCausalExecutor } from '../src/dsp/executor';
import {
  analyzeTrueStereo2x2,
  captureStereo2x2ImpulseResponses,
  FdnDesignerSpec,
  generateFdnCandidateVisualGraph,
} from '../src/dsp/fdn';
import { ABSORPTION_LAB_PRESETS } from '../src/config/absorptionPresets';
import type { AbsorptionModeName } from '../src/dsp/fdn/topology/stereoFdnLayout';

function getProvenance() {
  try {
    const sha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return { gitMetadataAvailable: true, commitSha: sha };
  } catch {
    return { gitMetadataAvailable: false, commitSha: 'unavailable_no_git_in_sandbox' };
  }
}

function evaluateGraphAcoustics(
  nodes: any[],
  edges: any[],
  sampleRate: number,
  captureSec: number,
) {
  const compiled = compileVisualGraph(nodes, edges, {}, {
    sampleRate,
    memoryProfile: 'compact',
    temporalSemantics: 'causal_topological_v1',
  });
  if (!compiled.ok || !compiled.ir) {
    throw new Error(`Graph compilation failed: ${compiled.diagnostics.map((d) => d.message).join('; ')}`);
  }

  const exec = createCausalExecutor();
  const prep = exec.prepare(compiled.ir, { enableParamSmoothing: false });
  if (!prep.ok || !prep.planSummary) {
    throw new Error(`Plan prep failed: ${prep.diagnostics.map((d) => d.message).join('; ')}`);
  }

  const totalSamples = Math.round(sampleRate * captureSec);
  const inL = new Float32Array(totalSamples);
  const inR = new Float32Array(totalSamples);
  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);
  inL[0] = 1.0;
  inR[0] = 1.0;

  for (let off = 0; off < totalSamples; off += 128) {
    const len = Math.min(128, totalSamples - off);
    exec.processBlock(
      inL.subarray(off, off + len),
      inR.subarray(off, off + len),
      outL.subarray(off, off + len),
      outR.subarray(off, off + len),
      len,
    );
  }

  const energyMono = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    energyMono[i] = Math.sqrt(0.5 * (outL[i] * outL[i] + outR[i] * outR[i]));
  }
  const decay = analyzeSchroederDecay(energyMono, sampleRate);
  const octaves = analyzeMultichannelOctaveDecay(outL, outR, sampleRate, { includeMidSide: false });
  const mix = evaluateGuardedMixingTime(outL, sampleRate);
  const col = evaluateColorationMetrics(outL, sampleRate, 'LTI');

  const renderStereo = (rInL: Float32Array, rInR: Float32Array) => {
    exec.reset();
    const len = rInL.length;
    const rOutL = new Float32Array(len);
    const rOutR = new Float32Array(len);
    for (let off = 0; off < len; off += 128) {
      const n = Math.min(128, len - off);
      exec.processBlock(
        rInL.subarray(off, off + n),
        rInR.subarray(off, off + n),
        rOutL.subarray(off, off + n),
        rOutR.subarray(off, off + n),
        n,
      );
    }
    return { outL: rOutL, outR: rOutR };
  };
  const stereo2x2 = captureStereo2x2ImpulseResponses(renderStereo, sampleRate, Math.min(1.5, captureSec));
  const stereo = analyzeTrueStereo2x2(stereo2x2);

  const diag = exec.getDiagnostics();
  const memRep = exec.getMemoryStats();
  const fdnTel = diag.nodeTelemetry.find((t) => t.nodeType === 'stereoFdn');
  const delayBufferBytes = memRep.delayBufferBytes;
  const totalTypedArrayBytes = memRep.totalTypedArrayBytes;
  exec.dispose();

  return {
    t30Sec: decay.t30.valid ? decay.t30.valueSec : decay.t20.valid ? decay.t20.valueSec : null,
    edtSec: decay.edt.valid ? decay.edt.valueSec : null,
    octaveBands: octaves.bands.map((b) => ({
      hz: b.centerFreqHz,
      rt60Sec: b.stereoEnergyRt60Sec,
      valid: b.validForCalibration,
    })),
    mixingTimeMs: mix.valid ? mix.mixingTimeMs : null,
    spectralFlatnessDb: col.spectralFlatnessDb,
    delayBufferBytes,
    totalTypedArrayBytes,
    fdnMonoDelayBytes: fdnTel?.stereoFdnMemory?.monoDelayBytes ?? null,
    stereoLateIacc: stereo.windows[stereo.windows.length - 1]?.iacc ?? stereo.iaccFull ?? null,
    stereoSingularRatio: stereo.frequency2x2.meanSingularRatioSigma2OverSigma1,
    stereoIsRank1Collapsed: stereo.frequency2x2.isGloballyRank1Collapsed,
  };
}

async function main() {
  const sampleRate = 48000;
  const prov = getProvenance();
  const reportsDir = path.resolve('reports');
  fs.mkdirSync(reportsDir, { recursive: true });

  // ------------------------------------------------------------------
  // 1. Equal-Decay & Equal-Memory Experiment across 16, 32, 64, 128, 256 KiB
  // ------------------------------------------------------------------
  const budgetsKiB = [16, 32, 64, 128, 256];
  const targetRt60Sec = 2.0;
  const modes: AbsorptionModeName[] = [
    'LEGACY_SCALAR_DAMPING',
    'BROADBAND_RT60',
    'DUAL_BAND_RT60',
    'THREE_BAND_RT60',
  ];

  const equalDecayEntries: Array<Record<string, unknown>> = [];

  for (const budgetKiB of budgetsKiB) {
    const budgetBytes = budgetKiB * 1024;
    const dim: 4 | 8 = budgetKiB >= 128 ? 8 : 4;
    // Choose delay spans that cleanly fit inside each memory budget (Float32 mono = 4 B/sample)
    const maxTotalSamples = Math.floor((budgetBytes * 0.78) / 4);
    const meanDelaySamples = Math.floor(maxTotalSamples / dim);
    const meanDelayMs = (meanDelaySamples / sampleRate) * 1000;
    const minDelayMs = Number(Math.max(5.5, meanDelayMs * 0.58).toFixed(2));
    const maxDelayMs = Number(Math.min(180, meanDelayMs * 1.42).toFixed(2));

    for (const mode of modes) {
      const spec: FdnDesignerSpec = {
        id: `eq_${budgetKiB}k_${mode}`,
        label: `${budgetKiB} KiB FDN-${dim} ${mode}`,
        sampleRate,
        memoryProfile: 'compact',
        dimension: dim,
        matrixFamily: 'hadamard',
        injectionFamily: 'dualColumnOrthogonal',
        extractionFamily: 'orthogonal',
        coupling: 'independent',
        delayStrategy: 'primeOriented',
        minDelayMs,
        maxDelayMs,
        // For legacy scalar damping, estimate equivalent scalar gain from mean delay:
        feedbackGain: Number(Math.pow(10, (-3 * (meanDelayMs / 1000)) / targetRt60Sec).toFixed(5)),
        damping: 0.22,
        dryMix: 0,
        wetMix: 1.0,
        freeze: false,
        seed: 3350 + budgetKiB,
        absorptionMode: mode,
        absorptionTopology: 'firstOrderShelf',
        rt60Sec: targetRt60Sec,
        hfDecayRatio: mode === 'BROADBAND_RT60' ? 1.0 : 0.45,
        lfDecayRatio: mode === 'THREE_BAND_RT60' ? 1.2 : 1.0,
        lfCrossoverHz: 250,
        hfCrossoverHz: 3200,
      };
      const { nodes, edges } = generateFdnCandidateVisualGraph(spec, { includeLimiter: false });
      const metrics = evaluateGraphAcoustics(nodes, edges, sampleRate, 4.0);
      const resEst = computeAbsorptionResourceEstimate(mode, 'firstOrderShelf', dim);

      equalDecayEntries.push({
        budgetKiB,
        budgetBytes,
        dimension: dim,
        absorptionMode: mode,
        withinDelayBudget: metrics.delayBufferBytes <= budgetBytes,
        delayBufferBytes: metrics.delayBufferBytes,
        absorptionOverheadBytes: resEst.totalAbsorptionOverheadBytes,
        totalTypedArrayBytes: metrics.totalTypedArrayBytes,
        targetRt60Sec,
        measuredT30Sec: metrics.t30Sec,
        measuredEdtSec: metrics.edtSec,
        rt60ErrorPct:
          metrics.t30Sec !== null
            ? Number((((metrics.t30Sec - targetRt60Sec) / targetRt60Sec) * 100).toFixed(2))
            : null,
        octaveBands: metrics.octaveBands,
        mixingTimeMs: metrics.mixingTimeMs,
        spectralFlatnessDb: metrics.spectralFlatnessDb,
        stereoLateIacc: metrics.stereoLateIacc,
      });
    }
  }

  const eqPassed = equalDecayEntries.every(
    (e) => e.withinDelayBudget === true && e.measuredT30Sec !== null,
  );
  fs.writeFileSync(
    path.join(reportsDir, 'm3_3_equal_decay_experiments.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        milestone: 'M3.3',
        reportType: 'equal_decay_experiments',
        generatedAtIso: new Date().toISOString(),
        provenance: prov,
        status: eqPassed ? 'PASS' : 'FAIL',
        sampleRate,
        targetRt60Sec,
        budgetsKiB,
        totalExperiments: equalDecayEntries.length,
        entries: equalDecayEntries,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  // ------------------------------------------------------------------
  // 2. Compact Signature Candidates (<= 32 KiB and <= 64 KiB)
  // ------------------------------------------------------------------
  const compactPresetNames = [
    'Neutral Chamber',
    'Warm Chamber',
    'Tight Studio',
    'Compact Signature Candidate',
    'Velvet Plate Study',
    'Dark Ambient',
  ];

  const candidates = compactPresetNames
    .map((name) => ABSORPTION_LAB_PRESETS.find((p) => p.name === name))
    .filter((p): p is NonNullable<typeof p> => Boolean(p))
    .map((preset) => {
      const m = evaluateGraphAcoustics(
        preset.nodes,
        preset.edges,
        sampleRate,
        Math.min(6.0, Math.max(3.5, preset.targetRt60Sec * 1.35)),
      );
      const octReport = analyzeMultichannelOctaveDecay(
        new Float32Array(1),
        new Float32Array(1),
        sampleRate,
      );
      void octReport;
      const targetSpec = {
        mode: preset.absorptionMode,
        topology: preset.absorptionTopology,
        rt60Sec: preset.targetRt60Sec,
        hfDecayRatio: preset.targetHfRatio,
        lfDecayRatio: preset.targetLfRatio,
        lfCrossoverHz: 250,
        hfCrossoverHz: 3200,
      };
      void buildOctaveCalibrationPoints;
      void targetSpec;

      return {
        presetId: preset.id,
        presetName: preset.name,
        dimension: preset.dimension,
        matrixFamily: preset.matrixFamily,
        absorptionMode: preset.absorptionMode,
        absorptionTopology: preset.absorptionTopology,
        targetRt60Sec: preset.targetRt60Sec,
        targetHfRatio: preset.targetHfRatio,
        targetLfRatio: preset.targetLfRatio,
        memoryTier: m.delayBufferBytes <= 32768 ? 'UNDER_32_KIB' : m.delayBufferBytes <= 65536 ? 'UNDER_64_KIB' : 'OVER_64_KIB',
        delayBufferBytes: m.delayBufferBytes,
        delayBufferKiB: Number((m.delayBufferBytes / 1024).toFixed(2)),
        fdnMonoDelayBytes: m.fdnMonoDelayBytes,
        totalTypedArrayBytes: m.totalTypedArrayBytes,
        measuredT30Sec: m.t30Sec,
        measuredEdtSec: m.edtSec,
        mixingTimeMs: m.mixingTimeMs,
        spectralFlatnessDb: m.spectralFlatnessDb,
        stereoLateIacc: m.stereoLateIacc,
        stereoSingularRatio: m.stereoSingularRatio,
        stereoIsRank1Collapsed: m.stereoIsRank1Collapsed,
        octaveBands: m.octaveBands,
        listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
      };
    });

  const sigCandidate = candidates.find((c) => c.presetName === 'Compact Signature Candidate');
  const sigPassed = Boolean(sigCandidate && sigCandidate.delayBufferBytes <= 32768 && sigCandidate.measuredT30Sec !== null);

  fs.writeFileSync(
    path.join(reportsDir, 'm3_3_compact_signature_candidates.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        milestone: 'M3.3',
        reportType: 'compact_signature_candidates',
        generatedAtIso: new Date().toISOString(),
        provenance: prov,
        status: sigPassed ? 'PASS' : 'FAIL',
        sampleRate,
        listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
        signatureCandidateSummary: sigCandidate ?? null,
        candidates,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  console.log(
    `[experiment:equal-decay] eq=${eqPassed ? 'PASS' : 'FAIL'} (${equalDecayEntries.length} runs) sig=${sigPassed ? 'PASS' : 'FAIL'} (${sigCandidate?.delayBufferBytes} B, T30=${sigCandidate?.measuredT30Sec}s)`,
  );
  if (!eqPassed || !sigPassed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

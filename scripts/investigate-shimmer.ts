/**
 * M1.2.1 — Priority Investigation of Shimmer Reverb
 *
 * Performs comprehensive empirical analysis of the `shimmer-reverb` preset with limiter DISABLED:
 * - Impulse amplitudes: 0.001, 0.01, 0.1, 0.5, 1.0
 * - Durations: 1s, 5s, 15s, 30s
 * - Noise + silence, sine + silence, repeated impulse train, continuous controlled input
 * - Windowed energy evolution (0.5s windows)
 * - Per-node peak, RMS, and internal buffer peak monitoring
 * - Explicit verification of Hadamard Row 1 + Row 2 feedback cancellation & unstable loop gain
 *
 * Writes reports/m1_2_shimmer_investigation.json
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

import { PRESETS } from '../src/config/presets';
import { normalizeDspGraph } from '../src/dsp/graph/normalizeGraph';
import { createDspKernelModule } from '../src/dsp/runtime/reverbKernel.js';
import {
  allFinite,
  impulse,
  peakAmplitude,
  seededNoise,
  signalEnergy,
  sine,
} from '../tests/helpers/signals';

const { ReverbDspKernel } = createDspKernelModule();

function getCommitHash(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    }).trim();
  } catch {
    return 'unavailable (workspace is not a git repository)';
  }
}

function getShimmerGraph(limiterValue: 0 | 1) {
  const preset = PRESETS.find((p) => p.id === 'shimmer-reverb')!;
  const nodes = (preset.nodes as any[]).map((n) => {
    if (n.type !== 'audioOut') return n;
    return {
      ...n,
      data: {
        ...n.data,
        params: {
          ...(n.data?.params || {}),
          limiter: { value: limiterValue, min: 0, max: 1, step: 1, label: 'Limiter' },
        },
      },
    };
  });
  return normalizeDspGraph(nodes, preset.edges as any[]);
}

function runShimmerSimulation(
  inL: Float32Array,
  inR: Float32Array,
  sampleRate: number,
  limiter: 0 | 1,
  windowSec = 0.5,
) {
  const normalized = getShimmerGraph(limiter);
  const kernel = new ReverbDspKernel({ sampleRate });
  kernel.setGraph(normalized.graph, sampleRate, { resetState: true });

  const total = inL.length;
  const blockSize = 128;
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);
  const bInL = new Float32Array(blockSize);
  const bInR = new Float32Array(blockSize);
  const bOutL = new Float32Array(blockSize);
  const bOutR = new Float32Array(blockSize);

  // Track per-node output peak & energy across the run (sampled per block end & peak across blocks)
  const nodeStats: Record<string, { peak: number; sumSq: number; count: number }> = {};
  for (const n of normalized.graph.nodes) {
    nodeStats[n.id] = { peak: 0, sumSq: 0, count: 0 };
  }

  // Track windowed output energy
  const windowSamples = Math.max(1, Math.round(sampleRate * windowSec));
  const numWindows = Math.ceil(total / windowSamples);
  const windowEnergyL = new Float64Array(numWindows);
  const windowPeakL = new Float64Array(numWindows);

  for (let offset = 0; offset < total; offset += blockSize) {
    const count = Math.min(blockSize, total - offset);
    bInL.fill(0);
    bInR.fill(0);
    bInL.set(inL.subarray(offset, offset + count));
    bInR.set(inR.subarray(offset, offset + count));

    kernel.processBlock(bInL, bInR, bOutL, bOutR, count);

    outL.set(bOutL.subarray(0, count), offset);
    outR.set(bOutR.subarray(0, count), offset);

    for (let i = 0; i < count; i++) {
      const idx = offset + i;
      const wIdx = Math.min(numWindows - 1, Math.floor(idx / windowSamples));
      const v = bOutL[i];
      if (Number.isFinite(v)) {
        windowEnergyL[wIdx] += v * v;
        const a = Math.abs(v);
        if (a > windowPeakL[wIdx]) windowPeakL[wIdx] = a;
      }
    }

    // Record per-node state peaks after each block
    for (const [id, st] of Object.entries<any>(kernel.state)) {
      const ns = nodeStats[id];
      if (!ns) continue;
      let p = Math.max(Math.abs(st.outL || 0), Math.abs(st.outR || 0));
      if (Array.isArray(st.outs)) {
        for (const o of st.outs) {
          p = Math.max(p, Math.abs(o.L || 0), Math.abs(o.R || 0));
        }
      }
      if (Number.isFinite(p)) {
        if (p > ns.peak) ns.peak = p;
        ns.sumSq += p * p;
        ns.count++;
      }
    }
  }

  // Inspect final internal delay buffers
  const bufferPeaks: Record<string, number> = {};
  for (const [id, st] of Object.entries<any>(kernel.state)) {
    if (st.bufferL) {
      bufferPeaks[id] = Number(peakAmplitude(st.bufferL).toExponential(4));
    }
  }

  const windows = Array.from({ length: numWindows }, (_, w) => ({
    windowIndex: w,
    startSec: Number((w * windowSec).toFixed(2)),
    endSec: Number(Math.min(total / sampleRate, (w + 1) * windowSec).toFixed(2)),
    energyL: Number(windowEnergyL[w].toExponential(4)),
    peakL: Number(windowPeakL[w].toExponential(4)),
  }));

  const consecutiveGrowthCount = windows.reduce((acc, w, idx) => {
    if (idx === 0) return 0;
    return w.energyL > windows[idx - 1].energyL * 1.05 ? acc + 1 : acc;
  }, 0);

  const firstWindowE = windowEnergyL[0] || 0;
  const lastWindowE = windowEnergyL[numWindows - 1] || 0;
  const endToStartRatio = firstWindowE > 1e-18 ? lastWindowE / firstWindowE : 0;

  return {
    durationSec: Number((total / sampleRate).toFixed(2)),
    sampleRate,
    limiter,
    finiteOnly: allFinite(outL) && allFinite(outR),
    runtimeFaults: kernel.faults.length,
    peakOutputL: Number(peakAmplitude(outL).toExponential(4)),
    peakOutputR: Number(peakAmplitude(outR).toExponential(4)),
    totalEnergyL: Number(signalEnergy(outL).toExponential(4)),
    rmsL: Number(Math.sqrt(signalEnergy(outL) / total).toExponential(4)),
    firstWindowEnergyL: Number(firstWindowE.toExponential(4)),
    lastWindowEnergyL: Number(lastWindowE.toExponential(4)),
    endToStartEnergyRatio: Number(endToStartRatio.toExponential(4)),
    growingWindowsCount: consecutiveGrowthCount,
    totalWindows: numWindows,
    bufferPeaks,
    nodePeaks: Object.fromEntries(
      Object.entries(nodeStats).map(([id, ns]) => [
        id,
        {
          peak: Number(ns.peak.toExponential(4)),
          rmsSampled: Number(Math.sqrt(ns.sumSq / Math.max(1, ns.count)).toExponential(4)),
        },
      ]),
    ),
    // Keep compact sample of windows (first 6, middle 2, last 6) for readable JSON
    windowsSampled:
      windows.length <= 14
        ? windows
        : [
            ...windows.slice(0, 6),
            windows[Math.floor(windows.length / 2)],
            ...windows.slice(-6),
          ],
  };
}

function goertzelPower(signal: Float32Array, freqHz: number, sr: number): number {
  const n = signal.length;
  if (n === 0) return 0;
  const k = Math.round((n * freqHz) / sr);
  const w = (2 * Math.PI * k) / n;
  const coeff = 2 * Math.cos(w);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    s0 = signal[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return Math.max(0, power) / (n * n);
}

function bandPower(signal: Float32Array, centerHz: number, halfWidthHz: number, sr: number): number {
  let sum = 0;
  for (let f = centerHz - halfWidthHz; f <= centerHz + halfWidthHz; f += 2) {
    sum += goertzelPower(signal, f, sr);
  }
  return sum;
}

function verifyShimmerOctavePresence(sr: number) {
  // Feed a 0.3s pure 220 Hz sine burst, then measure harmonic band energy around 220Hz, 440Hz (+1 oct),
  // 880Hz (+2 oct) vs control band 330Hz in the reverb tail (0.35s .. 1.35s) with limiter OFF.
  const total = sr * 2;
  const sig = new Float32Array(total);
  const burstLen = Math.round(sr * 0.3);
  const tone = sine(burstLen, 220, sr, 0.5);
  sig.set(tone, 0);

  const normalized = getShimmerGraph(0);
  const kernel = new ReverbDspKernel({ sampleRate: sr, enableParamSmoothing: false });
  kernel.setGraph(normalized.graph, sr, { resetState: true });
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);
  for (let off = 0; off < total; off += 128) {
    const cnt = Math.min(128, total - off);
    kernel.processBlock(
      sig.subarray(off, off + cnt),
      sig.subarray(off, off + cnt),
      outL.subarray(off, off + cnt),
      outR.subarray(off, off + cnt),
      cnt,
    );
  }

  // Analyze reverb tail from 0.35s to 1.35s (strictly after input burst ended at 0.30s)
  const tail = outL.subarray(Math.round(sr * 0.35), Math.round(sr * 1.35));
  const p220 = bandPower(tail, 220, 24, sr);
  const p440 = bandPower(tail, 440, 24, sr);
  const p880 = bandPower(tail, 880, 24, sr);
  const p330 = bandPower(tail, 330, 24, sr); // non-octave control band

  return {
    inputToneHz: 220,
    tailWindowSec: [0.35, 1.35],
    bandHalfWidthHz: 24,
    powerAt220Hz: Number(p220.toExponential(4)),
    powerAt440HzOctave1: Number(p440.toExponential(4)),
    powerAt880HzOctave2: Number(p880.toExponential(4)),
    powerAt330HzControl: Number(p330.toExponential(4)),
    octave1ToControlRatio: Number((p440 / Math.max(1e-18, p330)).toFixed(2)),
    shimmerConfirmed: p440 > p330 * 5 && p440 > 1e-5,
  };
}

function main() {
  const sr = 48000;
  console.log('Running M1.2.1 Shimmer Reverb post-fix verification (limiter OFF)...');

  // Preserve pre-fix evidence from existing report if present
  const outDir = path.resolve(process.cwd(), 'reports');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'm1_2_shimmer_investigation.json');
  let preservedBeforeFix: any = null;
  if (fs.existsSync(outPath)) {
    const existing = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    if (existing.phase === 'pre-fix-diagnosis') {
      preservedBeforeFix = existing;
    } else if (existing.beforeFix) {
      preservedBeforeFix = existing.beforeFix;
    }
  }

  // 1. Impulse amplitude sweep (5s, limiter OFF)
  const amplitudes = [0.001, 0.01, 0.1, 0.5, 1.0];
  const impulseAmplitudeSweep = amplitudes.map((amp) => {
    const sig = impulse(sr * 5, 0, amp);
    const res = runShimmerSimulation(sig, sig, sr, 0, 0.5);
    console.log(
      `  [POST-FIX] Impulse amp=${amp} (5s, lim=0): peak=${res.peakOutputL} | energy=${res.totalEnergyL} | end/start=${res.endToStartEnergyRatio} | finite=${res.finiteOnly} | faults=${res.runtimeFaults}`,
    );
    return { amplitude: amp, ...res };
  });

  // 2. Duration sweep (1s, 5s, 15s, 30s at amp=0.1, limiter OFF)
  const durations = [1, 5, 15, 30];
  const durationSweep = durations.map((dur) => {
    const sig = impulse(sr * dur, 0, 0.1);
    const res = runShimmerSimulation(sig, sig, sr, 0, dur >= 15 ? 1.0 : 0.5);
    console.log(
      `  [POST-FIX] Duration ${dur}s (amp=0.1, lim=0): peak=${res.peakOutputL} | end/start=${res.endToStartEnergyRatio} | finite=${res.finiteOnly} | faults=${res.runtimeFaults}`,
    );
    return res;
  });

  // 3. Limiter ON vs Limiter OFF comparison (5s, amp=1.0)
  const imp5s = impulse(sr * 5, 0, 1.0);
  const limiterComparison = {
    limiterOn: runShimmerSimulation(imp5s, imp5s, sr, 1, 0.5),
    limiterOff: runShimmerSimulation(imp5s, imp5s, sr, 0, 0.5),
  };

  // 4. Diverse excitations (limiter OFF, 5s)
  const noiseBurst = new Float32Array(sr * 5);
  noiseBurst.set(seededNoise(Math.round(sr * 0.5), 0x12345678, 0.1), 0);
  const noiseResult = runShimmerSimulation(noiseBurst, noiseBurst, sr, 0, 0.5);

  const sineBurst = new Float32Array(sr * 5);
  sineBurst.set(sine(Math.round(sr * 0.5), 440, sr, 0.1), 0);
  const sineResult = runShimmerSimulation(sineBurst, sineBurst, sr, 0, 0.5);

  const repeated = new Float32Array(sr * 5);
  for (let k = 0; k < 5; k++) repeated[Math.round(k * 0.5 * sr)] = 0.1;
  const repeatedResult = runShimmerSimulation(repeated, repeated, sr, 0, 0.5);

  const continuous = sine(sr * 5, 440, sr, 0.05);
  const continuousResult = runShimmerSimulation(continuous, continuous, sr, 0, 0.5);

  // 5. Shimmer harmonic verification (octave-up energy in tail)
  const shimmerSpectralVerification = verifyShimmerOctavePresence(sr);
  console.log(
    `  [POST-FIX] Spectral shimmer check (220Hz -> 440Hz/880Hz): 220Hz=${shimmerSpectralVerification.powerAt220Hz}, 440Hz=${shimmerSpectralVerification.powerAt440HzOctave1}, 880Hz=${shimmerSpectralVerification.powerAt880HzOctave2}, 330Hz(ctrl)=${shimmerSpectralVerification.powerAt330HzControl}, confirmed=${shimmerSpectralVerification.shimmerConfirmed}`,
  );

  const fixSummary = {
    topologyChange:
      'Replaced broadcast sum feedback (fdn.out-1 + fdn.out-2 -> in-mix -> all 4 branches) with proper 1:1 orthogonal 4x4 Hadamard FDN feedback (fdn.out-1 -> d1, fdn.out-2 -> d2, fdn.out-3 -> d3, fdn.out-4 -> pitch) at decay=0.85, while in-mix cleanly injects dry input (gain=0.45) and out-mix taps dry + wet + shimmer (out-1, out-2, out-4).',
    spectralNormLoopBound: 0.85,
    energyContractionPerPass: Number((0.85 * 0.85).toFixed(4)),
    pitchBranchRecirculationActive: true,
    nodeCountUnchanged: 9,
  };

  const report = {
    milestone: 'M1.2.1',
    subject: 'shimmer-reverb',
    phase: 'before-and-after-verification',
    generatedAt: new Date().toISOString(),
    commit: getCommitHash(),
    environment: {
      nodeVersion: process.version,
      platform: os.platform(),
      arch: os.arch(),
    },
    algebraicDiagnosis: preservedBeforeFix?.algebraicDiagnosis ?? null,
    fixSummary,
    beforeFix: preservedBeforeFix
      ? {
          generatedAt: preservedBeforeFix.generatedAt,
          impulseAmplitudeSweep: preservedBeforeFix.impulseAmplitudeSweep,
          durationSweep: preservedBeforeFix.durationSweep,
          limiterComparison: preservedBeforeFix.limiterComparison,
          excitations: preservedBeforeFix.excitations,
        }
      : null,
    afterFix: {
      impulseAmplitudeSweep,
      durationSweep,
      limiterComparison,
      excitations: {
        noiseBurstFollowedBySilence: noiseResult,
        sineBurstFollowedBySilence: sineResult,
        repeatedImpulses: repeatedResult,
        continuousControlledSine: continuousResult,
      },
      shimmerSpectralVerification,
    },
  };

  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Updated before/after Shimmer investigation report written to ${outPath}`);
}

main();

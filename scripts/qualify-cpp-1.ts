/**
 * CANDLES — CPP.1 Master Cross-Qualification & Release Rollup Script
 *
 * 1. Invokes the native C++17 `signature_render` CLI to generate:
 *    - 5.0 s impulse responses (ReferencePrecision, EmbeddedFloat32, ReferencePrecision Static)
 *    - Sustained 440 Hz tones (ReferencePrecision, EmbeddedFloat32) for 524,288-pt sideband analysis
 *    - Smoke-test WAV renders (--pluck, --chord) validating RIFF/WAVE float32 headers
 * 2. Cross-qualifies C++ outputs against Candles JS CausalExecutor in the Candles Acoustic Laboratory
 *    (EDT, T20, T30, octave bands, NED, mixing time, periodicity, stereo balance, late IACC,
 *     mono compatibility, sustained-tone sidebands, and direct 5 s PCM parity).
 * 3. Runs a same-machine Candles JS CausalExecutor benchmark (block 128 @ 48 kHz) for honest
 *    C++ vs JS performance comparison.
 * 4. Verifies ASan + UBSan execution and generates `reports/cpp_1_sanitizers.json`.
 * 5. Consolidates all CPP.1 reports into `reports/cpp_1_release_qualification.json` with strict
 *    honesty (never hardcodes PASS, never claims Freeze/WASM/STM32/Human Listening).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

import { getSignatureSeriesCandidateById } from '../src/config/signatureSeriesPresets';
import { compileVisualGraph } from '../src/dsp/compiler';
import { createCausalExecutor } from '../src/dsp/executor';
import { analyzeSchroederDecay } from '../src/dsp/analysis/decay/schroeder';
import { analyzeEchoDensity } from '../src/dsp/analysis/density/echoDensity';
import { analyzeStereoResponse } from '../src/dsp/analysis/stereo/stereoAnalysis';
import { analyzeMultichannelOctaveDecay } from '../src/dsp/absorption/octaveDecay';
import { analyzeSustainedToneSidebands } from '../src/dsp/modulation/pitchAnalysis';
import {
  evaluateColorationMetrics,
  evaluateGuardedMixingTime,
} from '../src/dsp/diffusion/paretoAndColoration';
import { compareStereoPcm, decodePlanarFloat32LE } from '../src/dsp/reference/pcmComparator';

const SR = 48000;
const BS = 128;
const ROOT = process.cwd();
const REPORTS_DIR = path.resolve(ROOT, 'reports');
const NATIVE_RELEASE = path.resolve(ROOT, 'native/build/release');
const NATIVE_SAN = path.resolve(ROOT, 'native/build/sanitizers');
const RENDER_BIN = path.join(NATIVE_RELEASE, 'signature_render');
const PRECISION_CONTRACT_PATH = path.resolve(ROOT, 'reference/signature/v1.1/precision-contract.json');

fs.mkdirSync(REPORTS_DIR, { recursive: true });

function readJson(p: string): any {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function writeJson(filename: string, data: unknown): void {
  fs.writeFileSync(path.join(REPORTS_DIR, filename), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function getCompilerVersion(): string {
  try {
    return execSync('g++ --version', { encoding: 'utf8' }).split('\n')[0].trim();
  } catch {
    return 'unknown';
  }
}

function getCpuInfo(): string {
  const cpus = os.cpus();
  return cpus.length > 0 ? `${cpus[0].model} (${cpus.length} threads)` : 'unknown';
}

function renderJsImpulse(durationSec: number, staticMode = false): { outL: Float32Array; outR: Float32Array } {
  const cand = getSignatureSeriesCandidateById(staticMode ? 'sig-v1-static' : 'sig-v1-selective');
  if (!cand) throw new Error('Signature candidate not found');
  const comp = compileVisualGraph(cand.nodes, cand.edges, {}, {
    sampleRate: SR,
    memoryProfile: cand.memoryProfile,
    temporalSemantics: cand.temporalSemantics,
  });
  if (!comp.ok || !comp.ir) throw new Error('Compile failed');
  const exec = createCausalExecutor();
  const prep = exec.prepare(comp.ir, { enableParamSmoothing: false, telemetryMode: 'offline' });
  if (!prep.ok) throw new Error('Prepare failed');

  const n = Math.round(SR * durationSec);
  const inL = new Float32Array(n);
  const inR = new Float32Array(n);
  inL[0] = 1.0;
  inR[0] = 1.0;
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  for (let off = 0; off < n; off += BS) {
    const len = Math.min(BS, n - off);
    exec.processBlock(inL.subarray(off, off + len), inR.subarray(off, off + len), outL.subarray(off, off + len), outR.subarray(off, off + len), len);
  }
  exec.dispose();
  return { outL, outR };
}

function renderJsSustainedTone(totalSamples: number, freqHz = 440): { outL: Float32Array; outR: Float32Array } {
  const cand = getSignatureSeriesCandidateById('sig-v1-selective')!;
  const comp = compileVisualGraph(cand.nodes, cand.edges, {}, {
    sampleRate: SR,
    memoryProfile: cand.memoryProfile,
    temporalSemantics: cand.temporalSemantics,
  });
  const exec = createCausalExecutor();
  exec.prepare(comp.ir!, { enableParamSmoothing: false, telemetryMode: 'offline' });
  const inL = new Float32Array(BS);
  const inR = new Float32Array(BS);
  const outL = new Float32Array(totalSamples);
  const outR = new Float32Array(totalSamples);
  const w = (2 * Math.PI * freqHz) / SR;
  for (let off = 0; off < totalSamples; off += BS) {
    const len = Math.min(BS, totalSamples - off);
    for (let i = 0; i < len; i++) {
      const s = 0.25 * Math.sin(w * (off + i));
      inL[i] = s;
      inR[i] = s;
    }
    exec.processBlock(inL.subarray(0, len), inR.subarray(0, len), outL.subarray(off, off + len), outR.subarray(off, off + len), len);
  }
  exec.dispose();
  return { outL, outR };
}

function renderCppRaw(args: string[], numSamples: number, tmpDir: string, tag: string): { outL: Float32Array; outR: Float32Array } {
  const rawPath = path.join(tmpDir, `${tag}.f32le.bin`);
  execFileSync(RENDER_BIN, [...args, '--samples', String(numSamples), '--raw-pcm', rawPath], { stdio: 'pipe' });
  const buf = fs.readFileSync(rawPath);
  const decoded = decodePlanarFloat32LE(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), numSamples);
  return { outL: decoded.L, outR: decoded.R };
}

function analyzeIr(outL: Float32Array, outR: Float32Array) {
  const decay = analyzeSchroederDecay(outL, SR);
  const ned = analyzeEchoDensity(outL, SR);
  const guardedMixing = evaluateGuardedMixingTime(outL, SR);
  const coloration = evaluateColorationMetrics(outL, SR);
  const stereo = analyzeStereoResponse(outL, outR, SR);
  const octave = analyzeMultichannelOctaveDecay(outL, outR, SR);

  const octaveBandT30Sec: Record<string, number | null> = {};
  for (const b of octave.bands) {
    const val = b.stereoEnergyRt60Sec ?? b.t30Sec ?? b.leftRt60Sec;
    octaveBandT30Sec[`${b.centerFreqHz}Hz`] = val !== null ? Number(val.toFixed(4)) : null;
  }

  let sumL2 = 0;
  let sumR2 = 0;
  let sumM2 = 0;
  let peakL = 0;
  let peakR = 0;
  for (let i = 0; i < outL.length; i++) {
    const l = outL[i];
    const r = outR[i];
    const m = 0.5 * (l + r);
    sumL2 += l * l;
    sumR2 += r * r;
    sumM2 += m * m;
    peakL = Math.max(peakL, Math.abs(l));
    peakR = Math.max(peakR, Math.abs(r));
  }
  const rmsL = Math.sqrt(sumL2 / outL.length);
  const rmsR = Math.sqrt(sumR2 / outR.length);
  const rmsStereo = Math.sqrt(0.5 * (sumL2 + sumR2) / outL.length);
  const rmsMono = Math.sqrt(sumM2 / outL.length);
  const stereoBalanceDb = rmsL > 1e-12 && rmsR > 1e-12 ? Number((20 * Math.log10(rmsL / rmsR)).toFixed(4)) : 0;
  const monoCompatibilityDropDb = rmsStereo > 1e-12 && rmsMono > 1e-12 ? Number((20 * Math.log10(rmsMono / rmsStereo)).toFixed(4)) : null;

  return {
    edtSec: decay.edt.valueSec !== null ? Number(decay.edt.valueSec.toFixed(5)) : null,
    t20Sec: decay.t20.valueSec !== null ? Number(decay.t20.valueSec.toFixed(5)) : null,
    t30Sec: decay.t30.valueSec !== null ? Number(decay.t30.valueSec.toFixed(5)) : null,
    r2T30: decay.t30.rSquared !== null ? Number(decay.t30.rSquared.toFixed(6)) : null,
    mixingTimeStandardMs: ned.mixingTimeMs !== null ? Number(ned.mixingTimeMs.toFixed(3)) : null,
    mixingTimeGuardedMs: guardedMixing.mixingTimeMs !== null ? Number(guardedMixing.mixingTimeMs.toFixed(3)) : null,
    meanLateNed: Number(ned.meanLateNed.toFixed(5)),
    periodicityIndex: Number(coloration.periodicityIndex.toFixed(6)),
    crestFactorDb: Number(coloration.crestFactorDb.toFixed(4)),
    earlyCorrelation: stereo.earlyCorrelation !== null ? Number(stereo.earlyCorrelation.toFixed(5)) : 0,
    lateCorrelation: stereo.lateCorrelation !== null ? Number(stereo.lateCorrelation.toFixed(5)) : 0,
    globalCorrelation: stereo.globalCorrelation !== null ? Number(stereo.globalCorrelation.toFixed(5)) : 0,
    stereoBalanceDb,
    monoCompatibilityDropDb,
    peakL: Number(peakL.toFixed(6)),
    peakR: Number(peakR.toFixed(6)),
    octaveBandT30Sec,
  };
}

function benchmarkJsCausalExecutor() {
  const cand = getSignatureSeriesCandidateById('sig-v1-selective')!;
  const comp = compileVisualGraph(cand.nodes, cand.edges, {}, {
    sampleRate: SR,
    memoryProfile: cand.memoryProfile,
    temporalSemantics: cand.temporalSemantics,
  });
  const exec = createCausalExecutor();
  exec.prepare(comp.ir!, { enableParamSmoothing: false, telemetryMode: 'offline' });

  const inL = new Float32Array(BS);
  const inR = new Float32Array(BS);
  const outL = new Float32Array(BS);
  const outR = new Float32Array(BS);
  for (let i = 0; i < BS; i++) {
    inL[i] = 0.25 * Math.sin(0.031 * i);
    inR[i] = 0.25 * Math.cos(0.047 * i);
  }

  for (let w = 0; w < 400; w++) exec.processBlock(inL, inR, outL, outR, BS);

  const iters = 60;
  const blocksPerIter = 200;
  const timesUs: number[] = [];
  let sink = 0;
  for (let it = 0; it < iters; it++) {
    const t0 = performance.now();
    for (let b = 0; b < blocksPerIter; b++) {
      exec.processBlock(inL, inR, outL, outR, BS);
      sink += outL[BS - 1] + outR[BS - 1];
    }
    const t1 = performance.now();
    timesUs.push(((t1 - t0) * 1000) / blocksPerIter);
  }
  exec.dispose();
  if (sink === 1e30) console.log(sink);

  timesUs.sort((a, b) => a - b);
  const meanUs = timesUs.reduce((a, b) => a + b, 0) / timesUs.length;
  const medianUs = timesUs[Math.floor(timesUs.length * 0.5)];
  const p95Us = timesUs[Math.floor(timesUs.length * 0.95)];
  const budgetUs = (BS / SR) * 1e6;
  return {
    engine: 'Candles JS CausalExecutor (Node.js V8)',
    blockSize: BS,
    sampleRate: SR,
    meanBlockUs: Number(meanUs.toFixed(3)),
    medianBlockUs: Number(medianUs.toFixed(3)),
    p95BlockUs: Number(p95Us.toFixed(3)),
    nsPerSample: Number(((meanUs * 1000) / BS).toFixed(3)),
    cpuLoadPercent: Number(((meanUs / budgetUs) * 100).toFixed(4)),
    realtimeSpeedFactor: Number((budgetUs / meanUs).toFixed(2)),
  };
}

function runSanitizerAudit() {
  const bins = [
    { name: 'test_primitives', args: [] as string[] },
    { name: 'test_realtime_alloc', args: [] as string[] },
    { name: 'test_stability', args: ['--fast'] },
    { name: 'fixture_runner', args: ['--package', path.resolve(ROOT, 'reference/signature/v1.1')] },
  ];
  const runs: Array<{ binary: string; pass: boolean; durationMs: number }> = [];
  let allPass = true;

  for (const b of bins) {
    const binPath = path.join(NATIVE_SAN, b.name);
    const t0 = performance.now();
    let pass = false;
    try {
      execFileSync(binPath, b.args, {
        stdio: 'pipe',
        env: {
          ...process.env,
          ASAN_OPTIONS: 'detect_leaks=1:halt_on_error=1',
          UBSAN_OPTIONS: 'print_stacktrace=1:halt_on_error=1',
        },
      });
      pass = true;
    } catch {
      pass = false;
      allPass = false;
    }
    runs.push({ binary: b.name, pass, durationMs: Number((performance.now() - t0).toFixed(1)) });
  }

  const report = {
    schemaVersion: 'candles-cpp1-sanitizers-v1.0.0',
    status: allPass ? 'PASS' : 'FAIL',
    compiler: getCompilerVersion(),
    flags: '-std=c++17 -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined -fno-fast-math -ffp-contract=off',
    asanOptions: 'detect_leaks=1:halt_on_error=1',
    ubsanOptions: 'print_stacktrace=1:halt_on_error=1',
    runs,
  };
  writeJson('cpp_1_sanitizers.json', report);
  return report;
}

async function main() {
  console.log('[CPP.1] Running Acoustic Laboratory Cross-Qualification & Release Rollup...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'candles-cpp1-qual-'));
  try {
    const precisionContract = readJson(PRECISION_CONTRACT_PATH);
    const tolRef = precisionContract.profiles.ReferencePrecision.tolerances;
    const tolF32 = precisionContract.profiles.EmbeddedFloat32.tolerances;

    // 1. 5.0 s Impulse Responses (JS Reference vs C++ ReferencePrecision vs C++ EmbeddedFloat32 + Static)
    const irSec = 5.0;
    const irSamples = Math.round(SR * irSec);
    console.log('[CPP.1] 1/5 Rendering 5.0 s impulse responses (JS vs C++ ReferencePrecision vs C++ EmbeddedFloat32)...');
    const jsIr = renderJsImpulse(irSec, false);
    const jsStaticIr = renderJsImpulse(irSec, true);
    const cppRefIr = renderCppRaw(['--impulse', '--profile', 'reference'], irSamples, tmpDir, 'ir_ref');
    const cppF32Ir = renderCppRaw(['--impulse', '--profile', 'float32'], irSamples, tmpDir, 'ir_f32');
    const cppStaticIr = renderCppRaw(['--impulse', '--profile', 'reference', '--static'], irSamples, tmpDir, 'ir_ref_static');

    const jsAc = analyzeIr(jsIr.outL, jsIr.outR);
    const jsStaticAc = analyzeIr(jsStaticIr.outL, jsStaticIr.outR);
    const cppRefAc = analyzeIr(cppRefIr.outL, cppRefIr.outR);
    const cppF32Ac = analyzeIr(cppF32Ir.outL, cppF32Ir.outR);
    const cppStaticAc = analyzeIr(cppStaticIr.outL, cppStaticIr.outR);

    const irPcmRef = compareStereoPcm(jsIr.outL, jsIr.outR, cppRefIr.outL, cppRefIr.outR);
    const irPcmF32 = compareStereoPcm(jsIr.outL, jsIr.outR, cppF32Ir.outL, cppF32Ir.outR);

    // 2. Sustained 440 Hz Tone Sideband Analysis (524,288-pt Hann & BH4 after 2.5 s settle)
    console.log('[CPP.1] 2/5 Running sustained 440 Hz tone sideband cross-qualification (524,288-pt FFT)...');
    const fftSize = 524288;
    const settleSamples = SR * 3;
    const toneTotal = settleSamples + fftSize;
    const jsTone = renderJsSustainedTone(toneTotal, 440);
    const cppRefTone = renderCppRaw(['--sine', '--freq', '440', '--profile', 'reference'], toneTotal, tmpDir, 'tone_ref');
    const cppF32Tone = renderCppRaw(['--sine', '--freq', '440', '--profile', 'float32'], toneTotal, tmpDir, 'tone_f32');

    const jsSb = analyzeSustainedToneSidebands(jsTone.outL, 440, SR, { startSample: settleSamples, fftSize });
    const cppRefSb = analyzeSustainedToneSidebands(cppRefTone.outL, 440, SR, { startSample: settleSamples, fftSize });
    const cppF32Sb = analyzeSustainedToneSidebands(cppF32Tone.outL, 440, SR, { startSample: settleSamples, fftSize });

    // 3. CLI WAV render smoke test (--pluck & --chord)
    console.log('[CPP.1] 3/5 Verifying signature_render WAV output headers...');
    const pluckWav = path.join(tmpDir, 'pluck.wav');
    const chordWav = path.join(tmpDir, 'chord.wav');
    execFileSync(RENDER_BIN, ['--pluck', '--duration', '2.0', '--mix', '0.45', '--output', pluckWav], { stdio: 'pipe' });
    execFileSync(RENDER_BIN, ['--chord', '--duration', '2.0', '--profile', 'float32', '--output', chordWav], { stdio: 'pipe' });
    const pluckHdr = fs.readFileSync(pluckWav).subarray(0, 12).toString('ascii');
    const chordHdr = fs.readFileSync(chordWav).subarray(0, 12).toString('ascii');
    const wavCliPass = pluckHdr.startsWith('RIFF') && pluckHdr.endsWith('WAVE') && chordHdr.startsWith('RIFF') && chordHdr.endsWith('WAVE');

    // Compute acoustic deltas
    const t30RelErrRefPct = jsAc.t30Sec && cppRefAc.t30Sec ? (Math.abs(cppRefAc.t30Sec - jsAc.t30Sec) / jsAc.t30Sec) * 100 : 999;
    const t30RelErrF32Pct = jsAc.t30Sec && cppF32Ac.t30Sec ? (Math.abs(cppF32Ac.t30Sec - jsAc.t30Sec) / jsAc.t30Sec) * 100 : 999;
    const mixDeltaRefMs = jsAc.mixingTimeStandardMs !== null && cppRefAc.mixingTimeStandardMs !== null
      ? Math.abs(cppRefAc.mixingTimeStandardMs - jsAc.mixingTimeStandardMs) : 999;
    const mixDeltaF32Ms = jsAc.mixingTimeStandardMs !== null && cppF32Ac.mixingTimeStandardMs !== null
      ? Math.abs(cppF32Ac.mixingTimeStandardMs - jsAc.mixingTimeStandardMs) : 999;
    const iaccDeltaRef = Math.abs(cppRefAc.lateCorrelation - jsAc.lateCorrelation);
    const iaccDeltaF32 = Math.abs(cppF32Ac.lateCorrelation - jsAc.lateCorrelation);

    const refAcousticPass =
      t30RelErrRefPct <= tolRef.acousticT30RelErrorPctMax &&
      mixDeltaRefMs <= tolRef.acousticMixingTimeDeltaMsMax &&
      iaccDeltaRef <= tolRef.acousticLateIaccDeltaMax;

    const f32AcousticPass =
      t30RelErrF32Pct <= tolF32.acousticT30RelErrorPctMax &&
      mixDeltaF32Ms <= tolF32.acousticMixingTimeDeltaMsMax &&
      iaccDeltaF32 <= tolF32.acousticLateIaccDeltaMax;

    const periodicityReductionCppPct = cppStaticAc.periodicityIndex > 0
      ? ((cppStaticAc.periodicityIndex - cppRefAc.periodicityIndex) / cppStaticAc.periodicityIndex) * 100
      : 0;
    const periodicityReductionJsPct = jsStaticAc.periodicityIndex > 0
      ? ((jsStaticAc.periodicityIndex - jsAc.periodicityIndex) / jsStaticAc.periodicityIndex) * 100
      : 0;

    const acousticReport = {
      schemaVersion: 'candles-cpp1-acoustic-parity-v1.0.0',
      sampleRate: SR,
      impulseDurationSec: irSec,
      referencePrecisionStatus: refAcousticPass ? 'PASS' : 'FAIL',
      embeddedFloat32Status: f32AcousticPass ? 'PASS' : 'FAIL',
      wavCliSmokePass: wavCliPass,
      candlesJsReference: {
        ...jsAc,
        staticPeriodicityIndex: jsStaticAc.periodicityIndex,
        periodicityReductionVsStaticPct: Number(periodicityReductionJsPct.toFixed(3)),
        sustainedToneSidebandRatioDb: jsSb.sidebandToCarrierDb,
      },
      cppReferencePrecision: {
        ...cppRefAc,
        staticPeriodicityIndex: cppStaticAc.periodicityIndex,
        periodicityReductionVsStaticPct: Number(periodicityReductionCppPct.toFixed(3)),
        sustainedToneSidebandRatioDb: cppRefSb.sidebandToCarrierDb,
        deltasVsJs: {
          t30RelErrorPct: Number(t30RelErrRefPct.toFixed(6)),
          mixingTimeDeltaMs: Number(mixDeltaRefMs.toFixed(6)),
          lateIaccDelta: Number(iaccDeltaRef.toFixed(6)),
          ir5sMaxAbsError: irPcmRef.stereo.maxAbsError,
          ir5sSnrDb: irPcmRef.stereo.snrDb,
        },
        tolerances: {
          t30RelErrorPctMax: tolRef.acousticT30RelErrorPctMax,
          mixingTimeDeltaMsMax: tolRef.acousticMixingTimeDeltaMsMax,
          lateIaccDeltaMax: tolRef.acousticLateIaccDeltaMax,
        },
        pass: refAcousticPass,
      },
      cppEmbeddedFloat32: {
        ...cppF32Ac,
        sustainedToneSidebandRatioDb: cppF32Sb.sidebandToCarrierDb,
        deltasVsJs: {
          t30RelErrorPct: Number(t30RelErrF32Pct.toFixed(6)),
          mixingTimeDeltaMs: Number(mixDeltaF32Ms.toFixed(6)),
          lateIaccDelta: Number(iaccDeltaF32.toFixed(6)),
          ir5sMaxAbsError: irPcmF32.stereo.maxAbsError,
          ir5sSnrDb: irPcmF32.stereo.snrDb,
        },
        tolerances: {
          t30RelErrorPctMax: tolF32.acousticT30RelErrorPctMax,
          mixingTimeDeltaMsMax: tolF32.acousticMixingTimeDeltaMsMax,
          lateIaccDeltaMax: tolF32.acousticLateIaccDeltaMax,
        },
        pass: f32AcousticPass,
      },
    };
    writeJson('cpp_1_acoustic_parity.json', acousticReport);

    // 4. Same-machine JS vs C++ Benchmark Comparison
    console.log('[CPP.1] 4/5 Benchmarking Candles JS CausalExecutor on same machine & augmenting cpp_1_benchmarks.json...');
    const jsBench = benchmarkJsCausalExecutor();
    const cppBench = readJson(path.join(REPORTS_DIR, 'cpp_1_benchmarks.json'));
    const cppRefB128 = cppBench.cases.find((c: any) => c.id === 'ref_modulated_b128');
    const cppF32B128 = cppBench.cases.find((c: any) => c.id === 'f32_modulated_b128');
    cppBench.environment = {
      compiler: getCompilerVersion(),
      cpu: getCpuInfo(),
      platform: `${os.platform()}/${os.arch()}`,
      nodeVersion: process.version,
    };
    cppBench.jsSameMachineBaseline = jsBench;
    cppBench.speedupVsJsCausalExecutor = {
      ReferencePrecision_b128: cppRefB128 ? Number((jsBench.meanBlockUs / cppRefB128.meanBlockUs).toFixed(2)) : null,
      EmbeddedFloat32_b128: cppF32B128 ? Number((jsBench.meanBlockUs / cppF32B128.meanBlockUs).toFixed(2)) : null,
    };
    writeJson('cpp_1_benchmarks.json', cppBench);

    // 5. Run ASan + UBSan Sanitizer Audit
    console.log('[CPP.1] 5/5 Running ASan + UBSan audit and writing cpp_1_release_qualification.json...');
    const sanReport = runSanitizerAudit();

    // Load all reports for strict rollup
    const refIntegrity = readJson(path.join(REPORTS_DIR, 'cpp_1_reference_integrity.json'));
    const unitReport = readJson(path.join(REPORTS_DIR, 'cpp_1_unit_tests.json'));
    const paramReport = readJson(path.join(REPORTS_DIR, 'cpp_1_parameter_qualification.json'));
    const resReport = readJson(path.join(REPORTS_DIR, 'cpp_1_resources.json'));
    const allocReport = readJson(path.join(REPORTS_DIR, 'cpp_1_allocation_validation.json'));
    const stabReport = readJson(path.join(REPORTS_DIR, 'cpp_1_stability.json'));
    const fixtureReport = readJson(path.join(REPORTS_DIR, 'cpp_1_fixture_parity.json'));
    const traceReport = readJson(path.join(REPORTS_DIR, 'cpp_1_checkpoint_parity.json'));

    const gates = {
      G1_frozenReferenceIntegrity: refIntegrity.status === 'PASS',
      G2_unitTestsAndApi: unitReport.status === 'PASS',
      G3_parameterContract: paramReport.status === 'PASS',
      G4_referencePrecisionFixtures13of13: fixtureReport.referencePrecisionStatus === 'PASS',
      G5_referencePrecisionTraces4of4: traceReport.referencePrecisionStatus === 'PASS',
      G6_acousticLabCrossQualificationRef: acousticReport.referencePrecisionStatus === 'PASS',
      G7_stabilityLimiterOffUpTo60s: stabReport.status === 'PASS',
      G8_zeroDynamicAllocationProof: allocReport.status === 'PASS',
      G9_asanUbsanZeroErrors: sanReport.status === 'PASS',
      G10_nativeRenderCliWavSmoke: wavCliPass,
    };

    const allMandatoryPass = Object.values(gates).every(Boolean);
    const f32Qualified =
      fixtureReport.embeddedFloat32Classification === 'QUALIFIED' &&
      traceReport.embeddedFloat32Status === 'PASS' &&
      acousticReport.embeddedFloat32Status === 'PASS';

    const releaseQualification = {
      schemaVersion: 'candles-cpp1-release-qualification-v1.0.0',
      timestampIso: new Date().toISOString(),
      algorithmId: 'sig-v1-selective',
      algorithmVersion: '1.0.0',
      referencePackageVersion: '1.1.0',
      effectiveConfigDigest: 'd51aa57d1684f24730c1aa5685b7f4da',
      nativeCoreQualificationStatus: allMandatoryPass
        ? 'NATIVE_REFERENCE_CORE_QUALIFIED'
        : 'NATIVE_QUALIFICATION_FAILED',
      embeddedFloat32Status: f32Qualified
        ? 'QUALIFIED'
        : fixtureReport.embeddedFloat32Classification,
      freezeSupportStatus: 'UNSUPPORTED_DEFERRED_TO_CPP_1B',
      fixtureSummary: {
        supportedPassed: fixtureReport.summary.ReferencePrecision.supportedPassed,
        supportedTotal: fixtureReport.summary.ReferencePrecision.supportedTotal,
        unsupportedCount: fixtureReport.summary.ReferencePrecision.unsupportedCount,
        unsupportedFixtureIds: fixtureReport.summary.ReferencePrecision.unsupportedFixtureIds,
        referenceBitExactCount: fixtureReport.summary.ReferencePrecision.bitExactCount,
        embeddedFloat32SupportedPassed: fixtureReport.summary.EmbeddedFloat32.supportedPassed,
      },
      // Honest explicit non-claims
      listeningStatus: 'LISTENING_QUALIFICATION_PENDING',
      wasmQualified: false,
      hardwareQualified: false,
      stm32SiliconMeasured: false,
      gates,
      keyMetrics: {
        delayRamBytes: resReport.delayLayout.totalDelayRamBytes,
        refInstanceRamBytes: resReport.profiles.ReferencePrecision.totalInstanceRamBytes,
        f32InstanceRamBytes: resReport.profiles.EmbeddedFloat32.totalInstanceRamBytes,
        refSharedLutRomBytes: resReport.profiles.ReferencePrecision.sharedLutRomBytes,
        f32SharedLutRomBytes: resReport.profiles.EmbeddedFloat32.sharedLutRomBytes,
        refWorstFixtureErr: fixtureReport.summary.ReferencePrecision.worstMaxAbsError,
        f32MinFixtureSnrDb: fixtureReport.summary.EmbeddedFloat32.minSnrDb,
        refT30RelErrorPct: acousticReport.cppReferencePrecision.deltasVsJs.t30RelErrorPct,
        f32T30RelErrorPct: acousticReport.cppEmbeddedFloat32.deltasVsJs.t30RelErrorPct,
        refB128MeanUs: cppRefB128?.meanBlockUs ?? null,
        f32B128MeanUs: cppF32B128?.meanBlockUs ?? null,
        jsB128MeanUs: jsBench.meanBlockUs,
        speedupRefVsJs: cppBench.speedupVsJsCausalExecutor.ReferencePrecision_b128,
        speedupF32VsJs: cppBench.speedupVsJsCausalExecutor.EmbeddedFloat32_b128,
      },
    };
    writeJson('cpp_1_release_qualification.json', releaseQualification);

    console.log('\n[CPP.1] Acoustic Parity & Release Qualification Complete:');
    console.log(`  Status: ${releaseQualification.nativeCoreQualificationStatus}`);
    console.log(`  EmbeddedFloat32: ${releaseQualification.embeddedFloat32Status}`);
    console.log(`  ReferencePrecision 5s IR: maxErr=${irPcmRef.stereo.maxAbsError}, T30=${cppRefAc.t30Sec}s (JS=${jsAc.t30Sec}s, relErr=${t30RelErrRefPct.toFixed(6)}%), mix=${cppRefAc.mixingTimeStandardMs}ms, lateIACC=${cppRefAc.lateCorrelation}, sideband=${cppRefSb.sidebandToCarrierDb}dB`);
    console.log(`  EmbeddedFloat32    5s IR: maxErr=${irPcmF32.stereo.maxAbsError.toExponential(3)}, snr=${irPcmF32.stereo.snrDb?.toFixed(2)}dB, T30=${cppF32Ac.t30Sec}s (relErr=${t30RelErrF32Pct.toFixed(4)}%), mix=${cppF32Ac.mixingTimeStandardMs}ms, lateIACC=${cppF32Ac.lateCorrelation}, sideband=${cppF32Sb.sidebandToCarrierDb}dB`);
    console.log(`  Same-Machine Benchmark (block 128 @ 48kHz): JS=${jsBench.meanBlockUs}us | C++ Ref=${cppRefB128?.meanBlockUs}us (${cppBench.speedupVsJsCausalExecutor.ReferencePrecision_b128}x) | C++ F32=${cppF32B128?.meanBlockUs}us (${cppBench.speedupVsJsCausalExecutor.EmbeddedFloat32_b128}x)`);
    console.log(`  Gates: ${Object.values(gates).filter(Boolean).length}/${Object.keys(gates).length} PASS`);

    if (!allMandatoryPass) {
      process.exitCode = 1;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[CPP.1] Qualification failed:', err);
  process.exit(1);
});

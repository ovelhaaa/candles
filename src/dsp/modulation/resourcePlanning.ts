/**
 * Analytical Resource Planning & Embedded Portability Notes — Candles M3.4 (Part P: M3.4.74–M3.4.77)
 *
 * Pure TypeScript, zero React/DOM dependencies.
 * Strictly analytical RAM & arithmetic inventory — NEVER extrapolates JS benchmark milliseconds to MCU cycles!
 */

import { getInterpolatorSpec } from '../primitives/fractionalDelay';
import { SINE_LUT_SHARED_BYTES } from './oscillators';
import type { MemoryProfile } from '../memory/bufferPolicy';
import type {
  ModulationResourceBreakdown,
  ResolvedModulationPlan,
} from './types';

/**
 * Computes exact memory and arithmetic overhead for a ResolvedModulationPlan.
 */
export function estimateModulationResources(
  plan: ResolvedModulationPlan,
  memoryProfile: MemoryProfile = 'compact',
): ModulationResourceBreakdown {
  const n = plan.dimension;
  const activeN = plan.activeLineCount;
  const interpSpec = getInterpolatorSpec(plan.interpolation);

  let nominalDelaySamples = 0;
  let headroomSamples = 0;
  let guardSamples = 0;
  let totalCapSamples = 0;
  for (let i = 0; i < n; i++) {
    nominalDelaySamples += plan.nominalDelaysSamples[i];
    headroomSamples += plan.headroomSamplesPerLine[i];
    guardSamples += plan.guardSamplesPerLine[i];
    totalCapSamples += plan.capacitiesSamples[i];
  }

  // Mono Float32 delay storage = 4 bytes/sample
  const nominalDelayBytes = nominalDelaySamples * 4;
  const headroomBytes = headroomSamples * 4;
  const guardBytes = guardSamples * 4;
  const totalDelayBufferBytes = totalCapSamples * 4;

  // Modulator state per line (SoA arrays allocated when modulation enabled):
  //   - Sine / MultiRate: phase(f64) + phaseInc(f64) + depthCurr(f64) + depthTarget(f64) + instDelay(f64) = 5*8 = 40 B/line
  //   - SmoothRandom adds: startVal(f64) + targetVal(f64) + stepPos(f64) + stepInc(f64) + prngState(u32) = +36 B/line -> 76 B/line
  const perLineModStateBytes = plan.isStaticBitExact
    ? 0
    : plan.mode === 'smoothRandom'
      ? 76
      : 40;
  const modulatorStateBytes = perLineModStateBytes * n;
  const interpolatorStateBytes = plan.isStaticBitExact
    ? 0
    : interpSpec.stateFloatsPerLine * 8 * n;

  // Extra RAM relative to static compact integer baseline (nominal + 4 guard samples/line)
  const staticCompactDelayBytes = (nominalDelaySamples + n * 4) * 4;
  const extraDelayBytes = Math.max(0, totalDelayBufferBytes - staticCompactDelayBytes);
  const totalModulationOverheadBytes = extraDelayBytes + modulatorStateBytes + interpolatorStateBytes;

  // Per-sample arithmetic ops across active modulated lines (ZERO trig in steady loop!)
  let modAddSub = 0;
  let modMul = 0;
  if (!plan.isStaticBitExact && activeN > 0) {
    if (plan.mode === 'smoothRandom') {
      // smoothstep: t*t*(3 - 2*t) + start + s*(target - start) + stepPos += stepInc -> ~4 add/sub, 5 mul per active line
      modAddSub = activeN * 4;
      modMul = activeN * 5;
    } else {
      // LUT sine: scaled = p*4096, frac = scaled - idx, a + frac*(b-a), p += inc, m0 + q*depth -> ~4 add/sub, 3 mul per active line
      modAddSub = activeN * 4;
      modMul = activeN * 3;
    }
  }

  const interpAddSub = plan.isStaticBitExact ? 0 : activeN * interpSpec.flopsPerSample.addSub;
  const interpMul = plan.isStaticBitExact ? 0 : activeN * interpSpec.flopsPerSample.mul;
  const totalModulationFlops = modAddSub + modMul + interpAddSub + interpMul;

  const extraMacsPerSample = Math.ceil(totalModulationFlops * 0.65);

  const theoreticalMcuNotes: ModulationResourceBreakdown['theoreticalMcuNotes'] = [
    {
      target: 'STM32H743',
      clockMHz: 480,
      fpuKind: 'Cortex-M7 FPv5-DP (FP32 + FP64 hardware)',
      estimatedExtraMacsPerSample: extraMacsPerSample,
      analyticalNote: `Pure analytical op count: ~${totalModulationFlops} FLOPs/sample for ${activeN}/${n} active lines (${plan.interpolation}); hardware DP-FPU keeps LUT phase exact with zero trig. Not measured on silicon.`,
    },
    {
      target: 'ESP32-S3',
      clockMHz: 240,
      fpuKind: 'Xtensa LX7 single-precision FPU (FP32)',
      estimatedExtraMacsPerSample: extraMacsPerSample,
      analyticalNote: `Pure analytical op count: ~${totalModulationFlops} FLOPs/sample; use uint32 Q32 phase accumulator in C++ to avoid FP32 phase drift on LX7. Not measured on silicon.`,
    },
    {
      target: 'ESP32-P4',
      clockMHz: 400,
      fpuKind: 'RISC-V RV32IMAFC (FP32 + PIE SIMD)',
      estimatedExtraMacsPerSample: extraMacsPerSample,
      analyticalNote: `Pure analytical op count: ~${totalModulationFlops} FLOPs/sample; contiguous SoA delay & modulator arrays map cleanly to RISC-V vector/SIMD loads. Not measured on silicon.`,
    },
    {
      target: 'RP2350',
      clockMHz: 150,
      fpuKind: 'Dual Cortex-M33 FPv5-SP (FP32)',
      estimatedExtraMacsPerSample: extraMacsPerSample,
      analyticalNote: `Pure analytical op count: ~${totalModulationFlops} FLOPs/sample; total delay RAM ${(totalDelayBufferBytes / 1024).toFixed(2)} KiB fits easily in 520 KiB SRAM. Use uint32 Q32 phase accumulator in C++. Not measured on silicon.`,
    },
  ];

  // M3.5.0-H: Explicitly account for shared LUT RAM (32,776 B when sine LUT is active!),
  // coefficients, scratch, audio I/O buffers (128-sample stereo in+out), estimated stack, and peak transition RAM.
  const usesSineLut = !plan.isStaticBitExact && (plan.mode === 'sine' || plan.mode === 'multiRateSine');
  const sharedLutRamBytes = usesSineLut ? SINE_LUT_SHARED_BYTES : 0;
  const readOnlyTablesBytes = usesSineLut ? SINE_LUT_SHARED_BYTES : 0;
  // Per-line 2-section SOS absorption coefficients (10 f64/line) + matrix views + phase/depth targets
  const coefficientsBytes = n * 10 * 8 + n * n * 8 + n * 4 * 8;
  // Scratch vectors (rawDelayed, rView, aOutView, line telemetry accumulators)
  const scratchBytes = n * 6 * 8;
  // Reference 128-frame stereo Float32 I/O buffers (inL, inR, outL, outR = 4 * 128 * 4)
  const audioIoBuffersBytes = 4 * 128 * 4;
  // Conservative call-frame stack estimate for processBlock()
  const estimatedStackBytes = 1024;
  // Peak transition memory (during hot plan swap / double-buffered parameter update)
  const peakTransitionBytes = totalDelayBufferBytes + modulatorStateBytes + interpolatorStateBytes + coefficientsBytes * 2;

  return {
    dimension: n,
    memoryProfile,
    mode: plan.mode,
    interpolation: plan.interpolation,
    activeLineCount: activeN,
    nominalDelayBytes,
    headroomBytes,
    guardBytes,
    totalDelayBufferBytes,
    modulatorStateBytes,
    interpolatorStateBytes,
    totalModulationOverheadBytes,
    sharedLutRamBytes,
    readOnlyTablesBytes,
    coefficientsBytes,
    scratchBytes,
    audioIoBuffersBytes,
    estimatedStackBytes,
    peakTransitionBytes,
    opsPerSample: {
      modulatorAddSub: modAddSub,
      modulatorMul: modMul,
      interpolatorAddSub: interpAddSub,
      interpolatorMul: interpMul,
      transcendentalInAudioLoop: 0,
      totalModulationFlops,
    },
    theoreticalMcuNotes,
  };
}

/**
 * Absorption Resource Planning & Analytical MCU Estimates — Candles M3.3
 *
 * Strictly separates:
 *   1. Exact measured/allocated runtime state, coefficient, and scratch bytes in JS/TypedArrays
 *   2. Exact per-sample operation inventory (multiplies, add/subs, 0 transcendentals in audio loop)
 *   3. Explicitly labeled THEORETICAL analytical MCU notes (STM32H743, ESP32-S3, ESP32-P4, RP2350)
 *      — NEVER extrapolated from JavaScript/V8 benchmark wall-clock timings!
 */

import {
  AbsorptionFilterTopology,
  AbsorptionMode,
  AbsorptionResourceEstimate,
} from './types';

export function computeAbsorptionResourceEstimate(
  mode: AbsorptionMode,
  topology: AbsorptionFilterTopology,
  dimension: number,
): AbsorptionResourceEstimate {
  const n = Math.max(2, Math.min(8, Math.round(dimension)));

  let stateFloat64PerLine = 0;
  let coeffFloat64PerLine = 0;
  let mulPerLine = 0;
  let addSubPerLine = 0;

  if (mode === 'LEGACY_SCALAR_DAMPING') {
    stateFloat64PerLine = 1; // lpState
    coeffFloat64PerLine = 0; // shared scalar gain + damp
    mulPerLine = 3; // (1-d)*r + d*lp, * g
    addSubPerLine = 1;
  } else if (mode === 'BROADBAND_RT60') {
    stateFloat64PerLine = 0;
    coeffFloat64PerLine = 1; // g_i
    mulPerLine = 1; // r_i * g_i
    addSubPerLine = 0;
  } else if (mode === 'DUAL_BAND_RT60') {
    if (topology === 'biquadShelf') {
      stateFloat64PerLine = 2; // s1, s2 (DF2T)
      coeffFloat64PerLine = 5; // b0, b1, b2, a1, a2
      mulPerLine = 5;
      addSubPerLine = 4;
    } else if (topology === 'onePole') {
      stateFloat64PerLine = 1; // s1
      coeffFloat64PerLine = 2; // b0, a1
      mulPerLine = 2;
      addSubPerLine = 1;
    } else {
      // firstOrderShelf (exact DC/Nyquist)
      stateFloat64PerLine = 1; // s1
      coeffFloat64PerLine = 3; // b0, b1, a1
      mulPerLine = 3;
      addSubPerLine = 2;
    }
  } else {
    // THREE_BAND_RT60 (2 cascaded sections per line)
    if (topology === 'biquadShelf') {
      stateFloat64PerLine = 4; // 2x (s1, s2)
      coeffFloat64PerLine = 10; // 2x 5 coeffs
      mulPerLine = 10;
      addSubPerLine = 8;
    } else if (topology === 'onePole') {
      stateFloat64PerLine = 2; // 1st-order LF + 1-pole HF
      coeffFloat64PerLine = 5;
      mulPerLine = 5;
      addSubPerLine = 3;
    } else {
      // 2x firstOrderShelf
      stateFloat64PerLine = 2;
      coeffFloat64PerLine = 6;
      mulPerLine = 6;
      addSubPerLine = 4;
    }
  }

  const filterStateFloat64Count = n * stateFloat64PerLine;
  const filterCoeffFloat64Count = n * coeffFloat64PerLine;
  const scratchFloat64Count = n; // fVec[N] post-absorption vector
  const filterStateBytes = filterStateFloat64Count * 8;
  const filterCoeffBytes = filterCoeffFloat64Count * 8;
  const scratchBytes = scratchFloat64Count * 8;
  const totalAbsorptionOverheadBytes = filterStateBytes + filterCoeffBytes + scratchBytes;

  const mul = n * mulPerLine;
  const addSub = n * addSubPerLine;
  const totalFlopsPerSample = mul + addSub;

  const macsPerSample = Math.max(mul, addSub);

  return {
    mode,
    topology,
    dimension: n,
    filterStateFloat64Count,
    filterStateBytes,
    filterCoeffFloat64Count,
    filterCoeffBytes,
    scratchFloat64Count,
    scratchBytes,
    totalAbsorptionOverheadBytes,
    opsPerSampleAbsorption: {
      mul,
      addSub,
      transcendentalInAudioLoop: 0,
      totalFlopsPerSample,
    },
    theoreticalMcuNotes: [
      {
        target: 'STM32H743',
        clockMHz: 480,
        fpuKind: 'Cortex-M7 DP-FPU (Float64 & Float32 hardware FMA)',
        estimatedMacsPerSample: macsPerSample,
        analyticalNote: `Theoretical analytical op count only (NOT measured on silicon or extrapolated from JS): ${macsPerSample} absorption MACs/sample @ 48 kHz = ${(macsPerSample * 48000 / 1e6).toFixed(3)} MMAC/s (negligible vs 480 MHz DP-FPU; state+coeffs=${totalAbsorptionOverheadBytes} B in DTCM).`,
      },
      {
        target: 'ESP32-S3',
        clockMHz: 240,
        fpuKind: 'Xtensa LX7 SP-FPU + PIE SIMD (Float32 native, Float64 software)',
        estimatedMacsPerSample: macsPerSample,
        analyticalNote: `Theoretical analytical op count only (NOT extrapolated from JS): ${macsPerSample} absorption MACs/sample @ 48 kHz; recommend Float32 DF2T or fixed-point Q1.31 on LX7 (avoid software Float64 for RT60>15s without careful pole precision).`,
      },
      {
        target: 'ESP32-P4',
        clockMHz: 400,
        fpuKind: 'Dual RISC-V HP cores with SP-FPU & PIE SIMD',
        estimatedMacsPerSample: macsPerSample,
        analyticalNote: `Theoretical analytical op count only (NOT extrapolated from JS): ${macsPerSample} absorption MACs/sample @ 48 kHz = ${(macsPerSample * 48000 / 1e6).toFixed(3)} MMAC/s; state+coeffs=${totalAbsorptionOverheadBytes} B fits in L1 cache.`,
      },
      {
        target: 'RP2350',
        clockMHz: 150,
        fpuKind: 'Dual Cortex-M33 SP-FPU (Float32 hardware)',
        estimatedMacsPerSample: macsPerSample,
        analyticalNote: `Theoretical analytical op count only (NOT extrapolated from JS): ${macsPerSample} absorption MACs/sample @ 48 kHz = ${(macsPerSample * 48000 / 1e6).toFixed(3)} MMAC/s; compact N=4 1st-order shelf uses only ${totalAbsorptionOverheadBytes} B filter overhead.`,
      },
    ],
  };
}

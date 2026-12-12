# Candles M3.3 — Compact Reverb Candidates & Analytical MCU Planning

## 1. Compact Candidate Qualification Scope

> **Qualification Status**: `LISTENING_QUALIFICATION_PENDING`. All candidates below are qualified objectively on memory footprint, broadband/octave-band decay accuracy, mixing time, stereo decorrelation, and 30-second limiter-OFF numerical stability. Subjective listening qualification has not yet been performed.

> **Honesty Disclaimer on MCU Figures**: All embedded microcontroller notes below are strictly **analytical operation counts** (MACs/sample and byte counts from `reports/m3_3_resource_planning_mcu.json`). They are **never** measured on physical silicon and **never** extrapolated from Node.js/V8 JavaScript timings.

## 2. Under-32 KiB Delay-RAM Candidates (`reports/m3_3_compact_signature_candidates.json`)

| Candidate | $N$ / Matrix | Absorption Mode | Delay RAM | FDN Mono RAM | Total TypedArray RAM | Measured $T_{30}$ | 125 Hz / 1 kHz / 8 kHz | Mixing Time | Late IACC | $\sigma_2/\sigma_1$ |
| :--- | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Compact Signature Candidate** | 4 / Hadamard | `THREE_BAND_RT60` (1st-order) | **21,728 B (21.22 KiB)** | 13,736 B | 24,398 B | 2.030 s | 2.899 / 2.510 / 1.439 s | **27.5 ms** | **0.0505** | 0.283 |
| **Neutral Chamber** | 4 / Hadamard | `BROADBAND_RT60` | 22,312 B (21.79 KiB) | 16,408 B | 24,518 B | 1.800 s | 1.799 / 1.800 / 1.800 s | 125.0 ms | 0.1493 | 0.283 |
| **Warm Chamber** | 4 / Householder | `DUAL_BAND_RT60` (1st-order) | 22,832 B (22.30 KiB) | 16,944 B | 25,038 B | 1.568 s | 2.195 / 1.893 / 1.045 s | 122.5 ms | 0.0526 | 0.288 |
| **Tight Studio** | 4 / Hadamard | `DUAL_BAND_RT60` (1st-order) | **14,808 B (14.46 KiB)** | 10,424 B | 17,014 B | 0.471 s | 0.648 / 0.602 / 0.381 s | 65.0 ms | 0.0852 | 0.308 |

### Highlight: `Compact Signature Candidate` (`m33-compact-signature-candidate`)

- **Architecture**: 3-stage input diffuser bank + True Stereo FDN-4 (`hadamard`, mono delay storage) + 2-stage output diffuser bank + `THREE_BAND_RT60` (`firstOrderShelf`, target `T60 = 2.8 s`, `LF = 1.05x`, `HF = 0.48x`).
- **Objective Profile**: Achieves **`27.5 ms`** mixing time, **`0.05045`** late stereo IACC (excellent stereo decorrelation, non-rank-1-collapsed $\sigma_2/\sigma_1 = 0.28321$), smooth 7-band octave decay (`2.899 s` at 125 Hz down to `1.439 s` at 8 kHz), and **`21.22 KiB`** total delay RAM (**`24,398 B`** total TypedArray RAM in headless executor; **`27,374 B`** live in Chromium AudioWorklet with `0` faults).

## 3. Under-64 KiB Delay-RAM Candidates

| Candidate | $N$ / Matrix | Absorption Mode | Delay RAM | FDN Mono RAM | Total TypedArray RAM | Measured $T_{30}$ | 125 Hz / 1 kHz / 8 kHz | Mixing Time | Late IACC | $\sigma_2/\sigma_1$ |
| :--- | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Velvet Plate Study** | 8 / Hadamard | `DUAL_BAND_RT60` (1st-order) | **44,856 B (43.80 KiB)** | 32,768 B | 48,070 B | 2.065 s | 2.502 / 2.398 / 1.927 s | **15.0 ms** | **0.0400** | 0.278 |
| **Dark Ambient** | 8 / Householder | `THREE_BAND_RT60` (biquad) | **60,616 B (59.20 KiB)** | 48,384 B | 63,366 B | 6.057 s | 7.845 / 5.503 / 1.829 s | 55.0 ms | **0.0216** | 0.247 |

## 4. Analytical Resource Planning for Embedded Targets (`reports/m3_3_resource_planning_mcu.json`)

The table below lists exact analytical filter state/coefficient RAM and per-sample absorption arithmetic costs at $f_s = 48{,}000\text{ Hz}$ (strictly analytical counts; zero transcendentals in steady audio loop):

| Config ($N$, Mode, Topology) | Filter Overhead RAM | Mul / Sample | Add / Sample | Total FLOPs / Sample | MMAC/s @ 48 kHz (Absorption Only) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `N=4`, `BROADBAND_RT60` | `64 B` | `4` | `0` | `4` | `0.192 MMAC/s` |
| `N=4`, `DUAL_BAND_RT60`, `onePole` | `128 B` | `8` | `4` | `12` | `0.384 MMAC/s` |
| `N=4`, `DUAL_BAND_RT60`, `firstOrderShelf` | `160 B` | `12` | `8` | `20` | `0.576 MMAC/s` |
| `N=4`, `DUAL_BAND_RT60`, `biquadShelf` | `256 B` | `20` | `16` | `36` | `0.960 MMAC/s` |
| `N=4`, `THREE_BAND_RT60`, `firstOrderShelf` | `288 B` | `24` | `16` | `40` | `1.152 MMAC/s` |
| `N=4`, `THREE_BAND_RT60`, `biquadShelf` | `480 B` | `40` | `32` | `72` | `1.920 MMAC/s` |
| `N=8`, `DUAL_BAND_RT60`, `firstOrderShelf` | `320 B` | `24` | `16` | `40` | `1.152 MMAC/s` |
| `N=8`, `THREE_BAND_RT60`, `firstOrderShelf` | `576 B` | `48` | `32` | `80` | `2.304 MMAC/s` |
| `N=8`, `THREE_BAND_RT60`, `biquadShelf` | `960 B` | `80` | `64` | `144` | `3.840 MMAC/s` |

### Target Architecture Precision Notes (Analytical Only)

- **STM32H743 (480 MHz Cortex-M7, hardware DP-FPU)**: All N=4 and N=8 `firstOrderShelf` and `biquadShelf` filter states/coefficients (`64 B – 960 B`) fit easily inside DTCM with native Float64 FMA precision even at extreme $T_{60} > 15\text{ s}$.
- **ESP32-S3 (240 MHz Xtensa LX7, SP-FPU + PIE SIMD)**: Float32 is hardware-accelerated whereas Float64 is software-emulated; for future C++ export, prefer `firstOrderShelf` DF2T in Float32 (or Q1.31 fixed-point for $T_{60} > 15\text{ s}$) to maintain pole accuracy without software Float64 overhead.
- **ESP32-P4 (400 MHz Dual RISC-V HP, SP-FPU & PIE SIMD)**: All filter state + coefficient tables (`≤ 960 B`) fit cleanly inside L1 cache; `N=4` and `N=8` `firstOrderShelf` absorption represents `1.152 – 2.304 MMAC/s` analytically at 48 kHz.
- **RP2350 (150 MHz Dual Cortex-M33, SP-FPU)**: `Compact Signature Candidate` (`21.22 KiB` delay RAM + `288 B` absorption state/coeffs, `1.152 MMAC/s` absorption) fits comfortably within on-chip SRAM budgets on paper.

## 5. Measured Headless Node.js / V8 Performance (`reports/m3_3_performance_benchmarks.json`)

Measured strictly in Node.js `v22.23.5` (V8 JS, 3,000 blocks × 128 samples @ 48 kHz; quantum budget = `2.66667 ms`):

| Config | Mean Quantum (ms) | JS/V8 CPU Load (%) | Realtime Speedup | `O(1)` Energy Read (µs) |
| :--- | :---: | :---: | :---: | :---: |
| `N=4`, `LEGACY_SCALAR_DAMPING` | `0.04752` | `1.782%` | `56.1×` | `1.679 µs` |
| `N=4`, `BROADBAND_RT60` | `0.04858` | `1.822%` | `54.9×` | `1.141 µs` |
| `N=4`, `DUAL_BAND_RT60` (`firstOrderShelf`) | `0.05648` | `2.118%` | `47.2×` | `1.166 µs` |
| `N=4`, `THREE_BAND_RT60` (`firstOrderShelf`) | `0.05976` | `2.241%` | `44.6×` | `0.216 µs` |
| `N=4`, `THREE_BAND_RT60` (`biquadShelf`) | `0.05816` | `2.181%` | `45.9×` | `0.529 µs` |
| `N=8`, `LEGACY_SCALAR_DAMPING` | `0.06914` | `2.593%` | `38.6×` | `0.221 µs` |
| `N=8`, `DUAL_BAND_RT60` (`firstOrderShelf`) | `0.07219` | `2.707%` | `36.9×` | `0.211 µs` |
| `N=8`, `THREE_BAND_RT60` (`firstOrderShelf`) | `0.09016` | `3.381%` | `29.6×` | `0.700 µs` |
| `N=8`, `THREE_BAND_RT60` (`biquadShelf`) | `0.08690` | `3.259%` | `30.7×` | `0.211 µs` |

Overhead of full N=4 three-band absorption vs. M3.2 legacy scalar damping is only **`1.258×`** (`0.05976 ms` vs `0.04752 ms` per 128-sample quantum), while maintaining **`44.6×`** realtime headroom in V8.

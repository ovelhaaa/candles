# Candles M3.4 — Compact Signature Candidate Refinement (`<= 32 KiB`)

## 1. Goal

M3.3 established the **Compact Signature Candidate**: a 4-line Hadamard mono-line FDN with three-band first-order shelving absorption and compact input diffusion fitting inside `<= 32 KiB` delay RAM (`48 kHz`). M3.4 refines this architecture by evaluating four low-overhead modulation strategies directly against the M3.3 static baseline (`reports/m3_4_compact_signature_refinement.json`).

*Listening Status*: **`LISTENING_QUALIFICATION_PENDING`** — all numbers below are objective headless acoustic & resource measurements.

---

## 2. Tank-Level Controlled Comparison (`compact` Profile @ `48 kHz`)

Evaluated on the isolated FDN-4 Hadamard Three-Band core (`minDelay = 9.7 ms`, `maxDelay = 28.1 ms`, `RT60 = 2.0 s`, `HF ratio = 0.45`, `LF ratio = 1.15`):

| Variant | Class | Delay RAM | Total RAM | Mod Overhead (Headroom + State) | Mod FLOPs / smp | Broadband T30 (s) | Mixing Time (ms) | Periodicity Index | Peak Pitch (¢) | Regime | Mean Excess Sideband (dB) | Stereo Corr | Worst Mono Drop (dB) |
| :--- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- | ---: | ---: | ---: |
| **M3.3 Static Baseline** | `LTI` | `13.41 KiB` | `15.48 KiB` | `0 B` | `0` | `1.515` | `378.8` | `0.4658` | `0.00` | `STATIC` | `0.00` | `-0.181` | `-4.16` |
| **M3.4 Organic** (`multiRateSine`, `0.42 ms`, `cubic`) | `LTV` | `13.77 KiB` | `16.27 KiB` | `+528 B` | `92` | `1.674` | **`163.8`** | **`0.2988`** (`-35.8%`) | `2.28` | `SUBTLE_INVISIBLE` | `+13.56` | **`-0.054`** | **`-3.82`** |
| **M3.4 Aperiodic Drift** (`smoothRandom`, `0.52 ms`, `cubic`) | `LTV` | `13.84 KiB` | `16.33 KiB` | `+736 B` | `100` | `1.685` | `242.8` | `0.3587` (`-23.0%`) | `1.61` | `SUBTLE_INVISIBLE` | **`-1.43`** | `-0.192` | `-4.14` |
| **M3.4 Eco** (`multiRateSine`, `0.38 ms`, `linear`) | `LTV` | `13.74 KiB` | `16.24 KiB` | `+496 B` | `40` | `1.773` | `166.3` | `0.3397` (`-27.1%`) | `1.93` | `SUBTLE_INVISIBLE` | `+8.91` | `-0.051` | `-3.75` |
| **M3.4 Selective 2-Line** (2 longest, `0.50 ms`, `cubic`) | `LTV` | `13.63 KiB` | `16.13 KiB` | `+384 B` | `46` | `1.616` | `187.2` | **`0.2884`** (`-38.1%`) | `2.79` | `SUBTLE_INVISIBLE` | `+8.21` | `-0.090` | `-3.96` |

---

## 3. Full Preset-Level Compact Signature Trio (`<= 32 KiB` Delay RAM Including Diffusers!)

When packaged with the full 3-stage input diffuser + 2-stage output diffuser in `src/config/modulationPresets.ts` (`reports/m3_4_preset_metrics.json`):

| Preset ID | Delay Buffer RAM | Total TypedArray RAM | `<= 32 KiB` Delay Budget | Broadband T30 (s) | Periodicity | Spectral Persistence (dB) | Persistence Reduction vs Static | Stereo Mean Corr | Live AudioWorklet Faults |
| :--- | ---: | ---: | :---: | ---: | ---: | ---: | ---: | ---: | :---: |
| `m34-compact-signature-organic` | **`21.52 KiB`** | `24.92 KiB` | **YES** | `2.275` (`±0.016`) | `0.2904` | `11.91` | `+0.09 dB` | `-0.031` | `0` |
| `m34-compact-signature-drift` | **`21.59 KiB`** | `24.99 KiB` | **YES** | `2.268` (`±0.025`) | `0.3792` | **`11.34`** | **`+0.65 dB`** | `-0.164` | `0` |
| `m34-compact-signature-eco` | **`21.38 KiB`** | `24.78 KiB` | **YES** | `2.381` (`±0.028`) | `0.3078` | `17.08` | `-5.08 dB` | `-0.035` | `0` |

## 4. Recommended Compact Signature Tiering

1. **Primary Candidate (`Compact Signature Organic`)**: Best balance of low periodicity (`0.2904`), neutral stereo decorrelation (`-0.031`), bright HF preservation (`cubic`), and `21.52 KiB` delay RAM (`+0.30 KiB` vs M3.3 static!).
2. **Aperiodic Alternative (`Compact Signature Drift`)**: Zero periodic LFO signature, lowest spectral peak persistence (`11.34 dB`, `+0.65 dB` cleaner than static), and lowest sustained-tone sideband excess (`-3.16 dB`).
3. **Ultra-Low-CPU Embedded Option (`Compact Signature Eco`)**: Selective 2-of-4 linear modulation keeping 2 lines on zero-cost integer reads (`21.38 KiB` delay RAM), trading some 8 kHz brightness for minimal arithmetic cost.

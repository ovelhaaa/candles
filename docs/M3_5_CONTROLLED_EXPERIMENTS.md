# Candles M3.5 — Controlled Experiments Report

All M3.5 experiments enforce **strict controlled comparison regimes**, `limiter = OFF`, 48 kHz Compact memory profile, and identical measurement pipelines.

---

## 1. Experiment M3.5.0-E & M3.5.9 — Reference Parity & Mixing-Time Discrepancy Resolution

**Reports:** `reports/m3_5_signature_reference_comparison.json`, `reports/m3_5_diffusion_refinement.json`

### Root Cause of the Historical M3.3 (~27.5 ms) vs M3.4 (~560 ms) Discrepancy
Two separate factors caused the discrepancy between M3.3 and M3.4 reports:
1. **Topology Difference (`TANK_REFERENCE` vs `FULL_PRESET_REFERENCE`):** M3.4's `experiment-compact-signature.ts` evaluated a bare FDN-4 `TANK_REFERENCE` (0 input diffusers, 0 output diffusers, `rt60Sec = 2.0 s`), whereas M3.3's `m33-compact-signature-candidate` is a `FULL_PRESET_REFERENCE` (3-in `0.63` + FDN-4 + 2-out `0.56`, `rt60Sec = 2.8 s`).
2. **Metric Estimator Difference:** M3.3 used `analyzeEchoDensity` (`mixingTimeStandardMs`), whereas M3.4 LTV Lab used `evaluateGuardedMixingTime` (`mixingTimeGuardedMs`).

### Controlled Progression Table (Both Estimators Reported Side-by-Side)

| Stage / Configuration | Delay RAM | T30 (s) | Mixing Time Std (ms) | Mixing Time Guarded (ms) | Periodicity | Crest (dB) | Late Corr |
|---|---:|---:|---:|---:|---:|---:|---:|
| Bare FDN-4 `TANK_REFERENCE` (0-in, 0-out, Static) | 13,736 B (13.41 KiB) | 2.0674 | **400.0** | **382.5** | 0.4277 | 31.63 | -0.0967 |
| Stage B: 3-In + FDN-4 + 0-Out (Static) | 18,960 B (18.52 KiB) | 2.0466 | 67.5 | 67.5 | 0.3886 | 19.28 | +0.1437 |
| Stage B: Full M3.3 3-In + FDN-4 + 2-Out (`sig-v1-static`) | 21,728 B (21.22 KiB) | 2.0461 | 47.5 | **27.5** | 0.3870 | 17.94 | -0.0174 |
| Stage C: Full 3-In + FDN-4 + 2-Out + Selective 2-Line Cubic (`sig-v1-selective`) | 21,936 B (21.42 KiB) | 2.2257 | **27.5** | **27.5** | **0.1631** | 18.48 | **-0.0028** |

**Bit-Exact Parity Check:** `sig-v1-static` vs historical `m33-compact-signature-candidate` verified `delayRamIdentical = true`, `t30DiffSec = 0`, `mixingTimeStandardDiffMs = 0`, and `0.0` sample-for-sample waveform difference (`tests/m3_5/foundationIntegrity.test.ts`).

---

## 2. Regime A (Same Topology) — Diffusion Refinement Grid (`in ∈ {2,3,4} × out ∈ {0,1,2,3}`)

**Report:** `reports/m3_5_diffusion_refinement.json` (fixed `sig-v1-selective` FDN-4 tank):

| Stages (In / Out) | Delay RAM | Mix Std / Grd (ms) | Periodicity | Crest (dB) | Late Corr |
|---|---:|---|---:|---:|---:|
| 2-in / 0-out | 17,616 B (17.20 KiB) | 85.0 / 70.0 | 0.1675 | 24.87 | +0.0106 |
| 2-in / 2-out | 20,384 B (19.91 KiB) | 22.5 / 22.5 | 0.1694 | 19.14 | -0.0040 |
| 3-in / 0-out | 19,168 B (18.72 KiB) | 50.0 / 50.0 | 0.1623 | 21.03 | -0.0221 |
| **3-in / 2-out (Signature Reference)** | **21,936 B (21.42 KiB)** | **27.5 / 27.5** | **0.1631** | **18.48** | **-0.0028** |
| 3-in / 3-out | 23,144 B (22.60 KiB) | 30.0 / 30.0 | 0.1629 | 18.24 | +0.0092 |
| 4-in / 2-out | 23,520 B (22.97 KiB) | 22.5 / 22.5 | **0.1263** | 17.66 | +0.0053 |
| 4-in / 3-out | 24,728 B (24.15 KiB) | 22.5 / 22.5 | 0.1258 | 16.31 | +0.0087 |

*Key insight:* Removing output diffusion (`out = 0`) doubles mixing time (`50–85 ms`) and spikes crest factor (`21–24.9 dB`). Adding output diffusion (`1–2` stages) drops crest factor by ~2.5–5.7 dB and stabilizes mixing time to `22.5–27.5 ms`.

---

## 3. Regime A (Same Topology) — Selective Modulation Ablation (9 Variants)

**Report:** `reports/m3_5_selective_modulation.json` (identical 3-in + FDN-4 + 2-out topology):

| Variant | Delay RAM | Shared JS LUT | Mod FLOPs | T30 (s) | Mix Std (ms) | Periodicity | Max Pitch (cents) | Late Corr |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Static (0 lines) | 21,728 B | 0 B | 0 | 2.0461 | 47.5 | 0.3870 | 0.0000 | -0.0174 |
| 1 longest line (Cubic Sine) | 21,848 B | 32,776 B | 23 | 2.1792 | 60.0 | 0.3381 | 2.3977 | +0.0010 |
| **2 longest lines (Cubic Sine — `sig-v1-selective`)** | **21,936 B** | 32,776 B | **46** | **2.2257** | **27.5** | **0.1631** | **2.3977** | **-0.0028** |
| 2 shortest lines (Cubic Sine) | 21,936 B | 32,776 B | 46 | 2.2276 | 35.0 | 0.4385 | 2.2520 | -0.0572 |
| 1 short + 1 long (Cubic Sine) | 21,936 B | 32,776 B | 46 | 2.2254 | 37.5 | 0.4366 | 2.3977 | -0.0103 |
| All 4 lines (Cubic Multi-Rate Sine) | 22,096 B | 32,776 B | 92 | 2.2425 | 30.0 | 0.1731 | 2.2377 | -0.0098 |
| 2 longest lines (SmoothRandom Cubic) | 21,960 B | **0 B** | 50 | 2.1799 | 30.0 | 0.2155 | 2.0243 | -0.0345 |
| All 4 lines (SmoothRandom Cubic) | 22,144 B | **0 B** | 100 | 2.2413 | **22.5** | 0.2778 | 1.9464 | -0.0694 |
| 2 longest lines (Linear Sine — Eco) | 21,912 B | 32,776 B | **20** | 2.3170 | 35.0 | 0.1958 | 1.9280 | -0.0107 |

*Key insight:* **Which lines are modulated matters dramatically.** Modulating the 2 longest lines achieves `0.1631` periodicity, whereas modulating the 2 shortest lines at the exact same RAM and FLOPs worsens periodicity to `0.4385`!

---

## 4. Regime B (Equal Decay @ `RT60 = 3.0 s`) & Regime C (Equal Memory <= 16 KiB / <= 32 KiB)

**Reports:** `reports/m3_5_equal_decay.json`, `reports/m3_5_equal_memory.json`

### Equal Decay (`RT60 = 3.0 s`)
| Candidate | Delay RAM | T30 (s) | 1 kHz T30 (s) | Mix Std (ms) | Periodicity | Crest (dB) | Late Corr |
|---|---:|---:|---:|---:|---:|---:|---:|
| `sig-v1-selective` | 21.42 KiB | 2.3989 | 2.6819 | 27.5 | **0.1614** | 18.31 | -0.0026 |
| `velvet-v1-compact` | 25.59 KiB | 2.3807 | 2.7901 | 25.0 | 0.3047 | 15.89 | -0.0062 |
| `velvet-v1-standard` | 44.75 KiB | 2.4867 | 2.9654 | **20.0** | 0.2540 | **15.89** | +0.0108 |
| `horizon-v1-balanced` | 53.27 KiB | 2.3069 | 2.7696 | 57.5 | 0.2035 | 17.37 | +0.0438 |

### Equal Memory Tiers (`<= 16 KiB` @ 1.5 s, `<= 32 KiB` @ 2.0 s)
- **Tier `<= 16 KiB`:** `sig-micro-16k` (`12.81 KiB`, periodicity `0.1892`, lateCorr `-0.0162`) vs `sig-micro-8k-exp` (`6.83 KiB`, periodicity `0.3463`, lateCorr `+0.0272`). Both strictly within budget.
- **Tier `<= 32 KiB`:** `sig-v1-selective` (`21.42 KiB`) delivers the lowest periodicity (`0.1725`) and best late decorrelation (`-0.0035`) vs `sig-v1-static` (`0.3802`), `sig-v1-drift` (`0.2690`), `sig-v1-eco` (`0.1974`), and `velvet-v1-compact` (`25.59 KiB`, `0.2924`, lowest crest `16.82 dB`).

---

## 5. Experiment M3.5.0-H — Oscillator, Sine LUT Size & Q32 Phase Study

**Report:** `reports/m3_5_oscillator_comparison.json` (5 s duration @ 48 kHz, 0.42 Hz)

| Intervals | Precision | Phase Kind | Table Bytes | Max Amp Err vs `Math.sin` | Max Delay Err (smp) | Peak Pitch Err (cents) |
|---:|---|---|---:|---:|---:|---:|
| 128 | Float32 | `Q32_Uint32` | 516 B | 3.20e-4 | 0.00692 | 0.0558 |
| 256 | Float32 | `Q32_Uint32` | 1,028 B | 1.29e-4 | 0.00278 | 0.0289 |
| **512** | **Float32** | **`Q32_Uint32`** | **2,052 B (ROM)** | **1.03e-4** | **0.00222** | **0.0154** |
| 1024 | Float32 | `Q32_Uint32` | 4,100 B (ROM) | 1.00e-4 | 0.00216 | 0.0089 |
| 4096 | Float64 | `Float64` | 32,776 B (JS) | 2.94e-7 | 0.000006 | 0.0016 |

**C++ Recommendation:** A `512`-point `const float` LUT stored in Flash ROM (`2,052 B` Flash, `0 B` SRAM) driven by a `uint32_t` Q32 phase accumulator yields `< 0.016 cents` peak pitch error and `< 0.0023` samples delay position error—or SmoothRandom for `0 B` ROM/SRAM.

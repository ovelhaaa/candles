# Candles M1.3 — Consolidated Acoustic Validation Results

**Master Report:** `reports/m1_3_validation_report.json`  
**Preset Metrics:** `reports/m1_3_acoustic_metrics.json`, `reports/m1_3_preset_comparison.json`  
**Environment:** Node `v22.23.5`, `linux x64`, `runtimeVersion: candles-m1.3.0`, `temporalSemantics: legacy_jacobi_1sample`.  
**Repository Metadata Note:** The workspace snapshot does not contain a `.git` directory; commit SHAs are intentionally omitted rather than fabricated. All M1.1 and M1.2 historical reports under `/reports/` are preserved untouched.

---

## 1. Automated Verification Summary

- **TypeScript (`npm run lint`):** 0 errors.
- **Core Automated Test Suite (`npm test`):** **70 / 70** passed (M1.1 + M1.2 + M1.3 foundation consolidation, decay, stereo, density, spectral, and persistence suites).
- **Extended Acoustic & Controlled Experiments (`npm run test:analysis:extended`):** **4 / 4** passed.
- **Extended 30 s Dual-Channel Stability & Dynamic Stress (`npm run test:stability:extended`):** **2 / 2** passed.
- **Total Automated Tests:** **76 / 76** passing, **0** failed, **0** skipped.

---

## 2. Acoustic Characterization of All 9 Built-in Presets (48 kHz, Limiter OFF)

All 9 presets ran deterministically with **0 runtime faults**, **0 non-finite samples**, and **0 delay-buffer saturation hits**.

| Preset | Class | Capture (s) | EDT (s) | T20 (s) | T30 (s) | C80 (dB) | $T_s$ (ms) | Late NED | Mix Time (ms) | $\rho_{LR}$ |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Schroeder Reverb** | `LTI` | 4.0 | 0.8820 | 0.7151 | 0.7534 | +11.05 | 17.04 | 0.4697 | `N/A` | +1.00 |
| **Simple Echo** | `LTI` | 4.0 | 5.4087 | 4.3277 | 4.1727 | +2.50 | 168.77 | 0.0033 | `N/A` | +1.00 |
| **4×4 FDN Reverb** | `LTI` | 6.0 | 1.0310 | 1.0139 | 1.0366 | +2.99 | 69.71 | 0.9495 | 772.5 | +1.00 |
| **Simple Chorus** | `LTV` | 4.0 | 0.2509 | 0.2490 | 0.2423 | +22.00 | 14.31 | 0.0000 | `N/A` | +1.00 |
| **Early Reflections & Diffusion** | `LTI` | 4.0 | `N/A` | 0.2591 | 0.2228 | +32.01 | 2.23 | 0.0000 | `N/A` | +1.00 |
| **Shimmer Echo** | `LTV` | 4.0 | 7.3844 | 9.8317 | 6.5030 | -0.36 | 299.75 | 0.0077 | `N/A` | +1.00 |
| **Tape Echo** | `NONLINEAR` | 4.0 | `N/A` | 9.5843 | 9.1134 | +10.04 | 72.35 | 0.0859 | `N/A` | +1.00 |
| **Shimmer Reverb** | `LTV` | 6.0 | 2.8901 | 2.5431 | 2.5681 | +4.51 | 80.12 | 0.5550 | 1610.0 | +1.00 |
| **Giant Space (FDN-8)** | `NONLINEAR` | 6.0 | 3.1646 | 2.6790 | 2.7530 | -3.91 | 228.01 | 0.7056 | 1960.0 | +1.00 |

### Multi-Amplitude Probes (`scaledImpulse` 0.1 vs 1.0) on Non-LTI Presets
- **`Simple Chorus` (`LTV`):** Peak ratio `10.0000` (exact homogeneity), `T20 = 0.2490 s` at both amplitudes.
- **`Shimmer Echo` (`LTV`):** Peak ratio `10.0000`, `T20 = 9.8317 s` at both amplitudes.
- **`Shimmer Reverb` (`LTV`):** Peak ratio `10.0000`, `T20 = 2.5430 s` at both amplitudes.
- **`Tape Echo` (`NONLINEAR`):** Dry path keeps peak ratio `10.0000`, while internal `clamp` soft-clipper shifts tail decay (`T20 = 8.1991 s` at `0.1` vs `8.2054 s` at `1.0`).
- **`Giant Space (FDN-8)` (`NONLINEAR`):** Active output `clamp1` (`mode = 1, drive = 2.0`) compresses peak ratio from `10.0` down to **`6.4598`** (`0.13595` $\rightarrow$ `0.87824`) and shifts `T20` (`2.6542 s` $\rightarrow$ `2.6771 s`).

---

## 3. Architecture Comparison: Schroeder vs. 4×4 FDN vs. Giant Space FDN-8

| Metric | Schroeder Reverb | 4×4 FDN Reverb | Giant Space (FDN-8) |
| --- | --- | --- | --- |
| System Class | `LTI` | `LTI` | `NONLINEAR` (`clamp1`) |
| Broadband T20 / T30 (s) | `0.7151` / `0.7534` | `1.0139` / `1.0366` | `2.6790` / `2.7530` |
| 250 Hz / 1 kHz / 4 kHz T20 (s) | `0.855` / `0.877` / `0.802` | `1.096` / `1.100` / `1.083` | `2.898` / `2.860` / `2.842` |
| HF/LF Ratio (4 kHz / 250 Hz) | `0.9386` | `0.9876` | `0.9806` |
| C50 / C80 (dB) | `+8.57` / `+11.05` | `+0.50` / `+2.99` | `-4.01` / `-3.91` |
| Center Time $T_s$ (ms) | `17.04` | `69.71` | `228.01` |
| Mean Late NED / Peak NED | `0.4697` / `0.8379` | `0.9495` / `1.1104` | `0.7056` / `1.0351` |
| Mixing Time (ms) & Confidence | `N/A` (`unreached`) | `772.5` (`high`) | `1960.0` (`medium`) |
| Global Correlation / Width | `+1.00` / `0.00` | `+1.00` / `0.00` | `+1.00` / `0.00` |
| Offline 2×2 Render Time (ms) | `1092.72` | `1170.30` | `3570.84` |

---

## 4. Actionable Insights Uncovered by M1.3

1. **Dual-Mono Factory Presets:** All 9 presets exhibit $\rho_{LR} = +1.0$ (`stereoWidthIndex = 0.0`). Future stereo presets can use M1.3's Stereo tab and 2×2 transfer matrix to engineer genuine decorrelation.
2. **Undiffused Long-Delay FDN-8:** `Giant Space (FDN-8)` mixes slowly (`1960 ms`) despite 8 feedback lines because its delays are very long (`73–164 ms`) without input diffusion; adding 2–4 series all-pass diffusers (validated in Experiment C) immediately accelerates echo-density growth.
3. **Flat Spectral Decay in Undamped FDNs:** Both `4×4 FDN Reverb` (`HF/LF = 0.9876`) and `Giant Space (FDN-8)` (`HF/LF = 0.9806`) exhibit nearly flat spectral decay; adding per-line loop damping (validated in Experiment B) produces realistic natural high-frequency air absorption.
4. **Honest Nonlinear Attribution:** `Giant Space (FDN-8)`'s `clamp1` node introduces measurable amplitude compression (`6.46×` vs `10×` expected linear peak scaling); M1.3 flags this automatically rather than treating it as an LTI transfer function.

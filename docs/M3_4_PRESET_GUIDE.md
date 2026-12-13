# Candles M3.4 — Modulation Lab Preset Guide

## 1. Collection Policy & Historical Integrity

M3.4 adds **7 causal-only experimental LTV presets** in `src/config/modulationPresets.ts`, accessible under the **Mod Lab** tab in the Presets drawer (`PresetsPanel.tsx`). Loading any Mod Lab preset automatically activates `causal_topological_v1`.

All **31 prior presets** (`9 Classic`, `7 Diffusion Lab`, `7 Stereo FDN`, `8 Absorption Lab`) and **18 frozen golden baselines** (`9 legacy + 9 causal`) remain **100% untouched** and bit-exact verified.

*Listening Qualification Status*: Every M3.4 preset is explicitly tagged **`LISTENING_QUALIFICATION_PENDING`** until formal human auditioning is completed.

---

## 2. Preset Inventory & Measured Headless Metrics (`48 kHz`, `compact` Profile)

Data source: `reports/m3_4_preset_metrics.json` & `reports/m3_4_memory_footprint.json`.

| # | Preset ID | Name | Architecture & Modulation | Delay RAM | Total RAM | `<= 32K` | Broadband T30 (s) | Periodicity | Spectral Persistence (dB) | Stereo Corr | Worst Mono Drop (dB) |
| :-: | :--- | :--- | :--- | ---: | ---: | :---: | ---: | ---: | ---: | ---: | ---: |
| 1 | `m34-compact-signature-organic` | **Compact Signature Organic** | FDN-4 Hadamard + 3-in/2-out Diff + 3-band shelf · `multiRateSine` `0.35 ms @ 0.38 Hz`, `cubic` | `21.52 KiB` | `24.92 KiB` | **Yes** | `2.275` (`±0.016`) | `0.290` | `11.91` | `-0.031` | `-3.52` |
| 2 | `m34-compact-signature-drift` | **Compact Signature Drift** | FDN-4 Hadamard + 3-in/2-out Diff + 3-band shelf · `smoothRandom` (`smoothstep`) `0.45 ms @ 0.48 Hz`, `cubic` | `21.59 KiB` | `24.99 KiB` | **Yes** | `2.268` (`±0.025`) | `0.379` | `11.34` | `-0.164` | `-4.00` |
| 3 | `m34-compact-signature-eco` | **Compact Signature Eco** | FDN-4 Hadamard + 3-in/2-out Diff + 3-band shelf · selective 2-of-4 `linear` `0.35 ms @ 0.42 Hz` | `21.38 KiB` | `24.78 KiB` | **Yes** | `2.381` (`±0.028`) | `0.308` | `17.08` | `-0.035` | `-3.61` |
| 4 | `m34-living-velvet` | **Living Velvet** | FDN-4 Householder + 4-stage Input Diff + balanced 3-band (`2.4 s`) · `multiRateSine` `0.45 ms`, `cubic` | `26.14 KiB` | `29.09 KiB` | **Yes** | `1.984` (`±0.007`) | **`0.159`** | `10.78` | `-0.057` | `-3.59` |
| 5 | `m34-slow-bloom` | **Slow Bloom** | FDN-4 Hadamard Hall (`T60 = 4.2 s`, LF `1.15x`, HF `0.42x`) · slow `multiRateSine` `0.65 ms @ 0.28 Hz`, `cubic` | `36.41 KiB` | `39.36 KiB` | No | `3.140` (`±0.018`) | `0.219` | `11.24` | `-0.015` | `-3.34` |
| 6 | `m34-dark-drift` | **Dark Drift** | Dark warm ambient FDN-4 (`T60 = 3.6 s`, HF `0.28x`, LF `1.25x`) · `smoothRandom` (`cubicHermite`) `0.85 ms @ 0.34 Hz`, `cubic` | `28.96 KiB` | `31.91 KiB` | **Yes** | `3.065` (`±0.014`) | `0.238` | `17.18` | `-0.164` | `-4.23` |
| 7 | `m34-modulation-lab` | **Modulation Laboratory** | Bare FDN-4 Hadamard (`18.1 KiB` delay RAM) designed for clean A/B parameter inspection in Modulation Designer | `17.66 KiB` | `20.16 KiB` | **Yes** | `1.886` (`±0.002`) | `0.204` | **`8.24`** | `-0.033` | `-3.36` |

All 7 presets compiled cleanly, classified strictly as `LTV`, and produced `0` non-finite samples and `0` runtime faults. Live Chromium AudioWorklet playback was verified on `Compact Signature Organic`, `Compact Signature Drift`, and `Compact Signature Eco` (`faultCount = 0`).

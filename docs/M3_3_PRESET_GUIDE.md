# Candles M3.3 — Absorption Lab Preset Guide

## 1. Overview & Qualification Notice

Milestone M3.3 adds **8 experimental causal-only presets** (`src/config/absorptionPresets.ts`), accessible under **Presets & Projects → Absorb**.

- All 8 presets are explicitly tagged `experimental: true` and `listeningStatus: "LISTENING_QUALIFICATION_PENDING"`.
- Loading any Absorption Lab preset automatically activates `causal_topological_v1` so the full per-line loop absorption runtime runs cleanly.
- All **23 prior presets** (9 Classic, 7 Diffusion Lab, 7 Stereo FDN Lab) and **18 frozen baselines** remain 100% untouched and bit-exact (`reports/m3_3_regression_and_baselines.json`).
- All 8 presets pass **30-second continuous limiter-OFF** numerical stability stress with `0` non-finite samples and `0` runtime faults (`GUARANTEED_PASSIVE_SUFFICIENT`, `FREEZE_SUPPORTED`).

## 2. Measured Acoustic & Memory Qualification Table

Exact measured metrics from `reports/m3_3_absorption_lab_presets_report.json` ($f_s = 48{,}000\text{ Hz}$, causal offline executor):

| Preset Name (`id`) | $N$ / Matrix | Absorption Mode & Topology | Target $T_{60}$ / LF / HF | Delay RAM (KiB) | Total RAM (B) | Measured $T_{30}$ (s) | EDT (s) | Mixing Time (ms) | Late IACC | $\sigma_2/\sigma_1$ |
| :--- | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Neutral Chamber** (`m33-neutral-chamber`) | 4 / Hadamard | `BROADBAND_RT60` | `1.8 s` / `1.0×` / `1.0×` | `21.79` | 24,518 | `1.800` | `1.815` | `125.0` | `0.149` | `0.283` |
| **Warm Chamber** (`m33-warm-chamber`) | 4 / Householder | `DUAL_BAND_RT60` (`firstOrderShelf`) | `2.2 s` / `1.0×` / `0.45×` | `22.30` | 25,038 | `1.568` | `1.196` | `122.5` | `0.053` | `0.288` |
| **Velvet Plate Study** (`m33-velvet-plate-study`) | 8 / Hadamard | `DUAL_BAND_RT60` (`firstOrderShelf`) | `2.5 s` / `1.0×` / `0.72×` | `43.80` | 48,070 | `2.065` | `2.027` | `15.0` | `0.040` | `0.278` |
| **Dark Ambient** (`m33-dark-ambient`) | 8 / Householder | `THREE_BAND_RT60` (`biquadShelf`) | `6.5 s` / `1.25×` / `0.28×` | `59.20` | 63,366 | `6.060` | `2.523` | `55.0` | `0.022` | `0.247` |
| **Airy Hall** (`m33-airy-hall`) | 8 / Givens | `THREE_BAND_RT60` (`firstOrderShelf`) | `3.4 s` / `0.85×` / `0.78×` | `53.56` | 57,598 | `2.880` | `2.852` | `35.0` | `0.038` | `0.251` |
| **Tight Studio** (`m33-tight-studio`) | 4 / Hadamard | `DUAL_BAND_RT60` (`firstOrderShelf`) | `0.65 s` / `1.0×` / `0.55×` | `14.46` | 17,014 | `0.471` | `0.436` | `65.0` | `0.085` | `0.308` |
| **Endless Horizon** (`m33-endless-horizon`) | 8 / Hadamard | `THREE_BAND_RT60` (`firstOrderShelf`) | `14.0 s` / `0.90×` / `0.52×` | `66.12` | 70,454 | `9.926` | `8.400` | `47.5` | `0.121` | `0.257` |
| **Compact Signature Candidate** (`m33-compact-signature-candidate`) | 4 / Hadamard | `THREE_BAND_RT60` (`firstOrderShelf`) | `2.8 s` / `1.05×` / `0.48×` | `21.22` | 24,398 | `2.030` | `1.605` | `27.5` | `0.050` | `0.283` |

## 3. Measured Octave-Band Decay Profile ($T_{30}$ in seconds)

| Preset | 125 Hz | 250 Hz | 500 Hz | 1000 Hz | 2000 Hz | 4000 Hz | 8000 Hz |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Neutral Chamber** | 1.799 | 1.800 | 1.801 | 1.800 | 1.799 | 1.800 | 1.800 |
| **Warm Chamber** | 2.195 | 2.169 | 2.090 | 1.893 | 1.544 | 1.202 | 1.045 |
| **Velvet Plate Study** | 2.502 | 2.499 | 2.490 | 2.398 | 2.347 | 2.136 | 1.927 |
| **Dark Ambient** | 7.907 | 7.125 | 6.417 | 5.504 | 3.507 | 1.973 | 1.829 |
| **Airy Hall** | 3.020 | 3.183 | 3.300 | 3.325 | 3.243 | 3.037 | 2.809 |
| **Tight Studio** | 0.648 | 0.647 | 0.634 | 0.602 | 0.530 | 0.437 | 0.381 |
| **Endless Horizon**\* | 12.391* | 12.594* | 12.638* | 12.166* | 10.853 | 8.894 | 7.740 |
| **Compact Signature Candidate** | 2.899 | 2.834 | 2.726 | 2.510 | 2.131 | 1.687 | 1.439 |

*\*Note on Endless Horizon*: In the fixed 12-second report capture window, bands with $T_{60} > 12\text{ s}$ (125–1000 Hz) are honestly flagged `valid: false` (`WINDOW_TOO_SHORT` for full $-35\text{ dB}$ T30 regression) rather than extrapolated silently.

## 4. Preset Design Summaries

- **Neutral Chamber**: Reference flat-decay broadband chamber (`1.800 s` across every octave band from 125 Hz to 8 kHz) demonstrating ideal delay-proportional gain calibration under 32 KiB.
- **Warm Chamber**: Natural room warmth via 1st-order dual-band HF rolloff (`2.19 s` low down to `1.05 s` at 8 kHz) inside an N=4 Householder tank.
- **Velvet Plate Study**: High-density N=8 Hadamard tank with input/output diffusers (`15.0 ms` mixing time) and bright plate-like HF persistence (`0.72×`).
- **Dark Ambient**: Long atmospheric N=8 Householder cavern using 2nd-order `biquadShelf` three-band absorption (`7.91 s` bass bloom down to `1.83 s` at 8 kHz, ultra-low `0.022` IACC).
- **Airy Hall**: Clean low-end (`0.85×`) paired with extended upper-register air (`0.78×`) on an N=8 Givens orthogonal matrix (`35.0 ms` mixing time).
- **Tight Studio**: Fast studio booth (`0.65 s` LF, `0.38 s` at 8 kHz) using only `14.46 KiB` delay RAM.
- **Endless Horizon**: Extreme 14-second atmospheric pad tail verifying numerical passivity and zero-fault behavior on high-RT60 poles.
- **Compact Signature Candidate**: Flagship under-32 KiB embedded-scale candidate (`21.22 KiB` delay RAM, `27.5 ms` mixing time, `0.050` late IACC, full three-band calibrated tail).

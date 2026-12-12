# M3.2 — Stereo FDN Lab Preset Guide

Milestone M3.2 adds **7 experimental causal-only presets** inside a dedicated **Stereo FDN** collection (`src/config/stereoFdnPresets.ts`, accessible via the **Stereo FDN** tab in the Presets drawer). None of the 9 Classic presets or 7 Diffusion Lab presets were modified.

Loading any Stereo FDN preset automatically activates the causal engine (`causal_topological_v1`). All 7 presets currently carry **`listeningQualificationStatus: LISTENING_QUALIFICATION_PENDING`** — they are mathematically and acoustically qualified via objective metrics, awaiting formal human listening evaluation.

## Measured Qualification Matrix (`fs = 48000 Hz`, `reports/m3_2_presets_matrix.json`)

| # | Preset Name | $N$ | Matrix Family | Compact Delay RAM | Flexible Delay RAM | Target | T30 (s) | $t_{\text{mix}}$ (ms) | Mean Late NED | IACC Full / Late | Mono Drop (dB) | Rank-1 |
|---|---|---:|---|---:|---:|---:|---:|---:|---:|---|---:|---|
| 1 | **Compact Stereo Tank** | 4 | `hadamard` | 19,680 B | 24,728 B | $\le 32$ KiB | 0.729 | **65.0** | 0.9716 | 0.0915 / 0.1020 | -2.860 | No |
| 2 | **Wide Field** | 4 | `givens` | 19,808 B | 26,832 B | $\le 32$ KiB | 0.968 | 485.0 | 0.6280 | 0.5850 / 0.2844 | -1.014 | No |
| 3 | **Dense Eight** | 8 | `hadamard` | 37,920 B | 51,372 B | $\le 64$ KiB | 0.865 | 162.5 | 0.9516 | **0.0265 / 0.0628** | -2.912 | No |
| 4 | **Sparse Bloom** | 8 | `sparseOrthogonal` | 40,880 B | 55,368 B | $\le 64$ KiB | 1.199 | `N/A` | 0.5366 | 0.0841 / 0.2643 | -2.660 | No |
| 5 | **Velvet Chamber** | 4 | `householder` | 28,736 B | 35,556 B | $\le 64$ KiB | 0.920 | **77.5** | **0.9804** | 0.0321 / 0.1928 | -3.100 | No |
| 6 | **Deep Space** | 8 | `randomOrthogonal` | 71,488 B | 93,512 B | $\le 128$ KiB | **2.648** | 110.0 | **1.0035** | 0.1828 / 0.2133 | -3.887 | No |
| 7 | **Matrix Laboratory** | 4 | `householder` | 17,672 B | 23,944 B | $\le 32$ KiB | 0.906 | `N/A` | 0.4751 | 0.1576 / 0.3966 | -3.752 | No |

## Preset Descriptions & Design Intent

1. **Compact Stereo Tank** (`m32-compact-stereo-tank`): Flagship $\le 32$ KiB true-stereo reverb pairing a 3-stage compact input diffuser with a 4-line mono Hadamard FDN (`t_mix = 65.0 ms`, `IACC = 0.0915`, zero faults in live Chromium AudioWorklet).
2. **Wide Field** (`m32-wide-field`): Bare 4-line Givens rotation FDN designed to isolate stereo rotation angle and cross-channel panning under `< 32 KiB`.
3. **Dense Eight** (`m32-dense-eight`): 8-line mono FWHT Hadamard FDN under `64 KiB` (`37.9 KiB` Compact / `51.4 KiB` Flexible — saving `51.4 KiB` vs. stereo-duplicated FDN-8), achieving ultra-low `IACC Full = 0.0265` and `meanLateNed = 0.9516` with zero external diffusers.
4. **Sparse Bloom** (`m32-sparse-bloom`): 8-line butterfly sparse-orthogonal FDN illustrating gradual blooming echo buildup (`O(N)` scattering).
5. **Velvet Chamber** (`m32-velvet-chamber`): 4-stage prime-oriented input diffuser feeding a damped Householder FDN-4 mono tank (`t_mix = 77.5 ms`, `meanLateNed = 0.9804`).
6. **Deep Space** (`m32-deep-space`): Long-tail ambient 8-line seeded random-orthogonal FDN (`T30 = 2.648 s`, `meanLateNed = 1.0035`) with input diffusion and asymmetric independent extraction under `128 KiB`.
7. **Matrix Laboratory** (`m32-matrix-laboratory`): Minimal bare 4-line Householder FDN (`17,672 B` Compact) intended as an open sandbox for editing $A$, $B$, and $C$ live in the Matrix Inspector.

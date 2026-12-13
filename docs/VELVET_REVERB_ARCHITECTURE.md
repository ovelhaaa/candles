# Candles Velvet Reverb Architecture (`<= 32 KiB` & `<= 64 KiB`)

**Family:** Velvet (`velvet`) — Dense, Low-Coloration Studio Reverb  
**Primary Family Candidate:** `velvet-v1-standard` (`Velvet Standard`, FDN-8, `44.75 KiB` delay RAM)  
**Compact Counterpart:** `velvet-v1-compact` (`Velvet Compact`, FDN-4, `25.59 KiB` delay RAM)  
**Listening Status:** `LISTENING_QUALIFICATION_PENDING`

---

## 1. Design Philosophy

Velvet prioritizes immediate, silky echo density (`<= 20–25 ms` mixing time), low crest factor (`16.8–17.2 dB`), natural near-neutral high-frequency warmth, and minimal pitch deviation (`1.55–1.76 cents` peak, `LOW_ESTIMATED_PITCH_DEVIATION`) for vocals, acoustic instruments, and general studio mixing.

- **Velvet Standard (`velvet-v1-standard`):** 4-stage input diffuser + **FDN-8** mono-line tank (Hadamard-8 fast path, 8 prime-distributed delays, selective 4-longest-lines cubic modulation) + 2-stage output diffuser.
- **Velvet Compact (`velvet-v1-compact`):** 4-stage input diffuser + **FDN-4** Householder mono-line tank (2-longest-lines cubic modulation) + 2-stage output diffuser, constrained strictly under `32 KiB` delay RAM.

---

## 2. Controlled Family & Matrix Comparison (`reports/m3_5_velvet_candidates.json`)

Measured at 48 kHz, Compact profile, limiter OFF, `rt60Sec = 2.0 s`:

| Variant | FDN Dim & Matrix | Delay RAM | Instance RAM | Total FLOPs | T30 (s) | Mix Std / Grd (ms) | Periodicity | Crest (dB) | Late Corr | Mono Drop (dB) | Max Pitch (cents) |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|
| `velvet-v1-compact` | FDN-4 Householder | 26,200 B (25.59 KiB) | 28.99 KiB | 254 | 1.5681 | 42.5 / 25.0 | 0.2924 | **16.82** | -0.0084 | -2.997 | 1.5524 |
| `velvet_compact_hadamard` | FDN-4 Hadamard (ablation) | 26,200 B (25.59 KiB) | 28.99 KiB | 254 | 1.5947 | 22.5 / 22.5 | **0.1291** | 18.77 | +0.0050 | -2.918 | 1.5524 |
| **`velvet-v1-standard`** | **FDN-8 Hadamard** | **45,824 B (44.75 KiB)** | **49.11 KiB** | **404** | **1.6300** | **20.0 / 20.0** | 0.2446 | **17.00** | **+0.0091** | **-2.975** | **1.7632** |
| `velvet_standard_householder` | FDN-8 Householder (ablation) | 45,824 B (44.75 KiB) | 49.11 KiB | 396 | 1.6152 | 20.0 / 20.0 | **0.1435** | 17.18 | +0.0090 | -2.986 | 1.7632 |

---

## 3. Key Architectural Insights

1. **Fastest mixing time in the entire Signature Series:** `velvet-v1-standard` achieves **`20.0 ms`** on both standard and guarded echo-density metrics (Pareto-optimal on both Memory×Density and FLOPs×Density fronts), with a smooth `17.00 dB` crest factor and `+0.0091` late stereo correlation.
2. **Equal-Decay Comparison at `RT60 = 3.0 s` (`reports/m3_5_equal_decay.json`):**
   - `velvet-v1-standard`: `44.75 KiB`, mixing time `20.0 ms`, crest `15.89 dB`, 1 kHz T30 `2.9654 s`, HF/Mid `0.791`.
   - `sig-v1-selective`: `21.42 KiB`, mixing time `27.5 ms`, crest `18.31 dB`, 1 kHz T30 `2.6819 s`, HF/Mid `0.666`, periodicity `0.1614`.
3. **Important Matrix Discovery for Future Listening (Sessions 5 & 7):** In controlled ablations, FDN-4 Hadamard (`0.1291`) beat FDN-4 Householder (`0.2924`) on periodicity, while FDN-8 Householder (`0.1435`) beat FDN-8 Hadamard (`0.2446`) on periodicity at identical memory (`44.75 KiB`) and slightly lower FLOPs (`396` vs `404`). Both remain strictly `LOSSLESS_UNITARY` for Safe Freeze.
4. **Runtime & Stability:** `velvet-v1-standard` benchmarks at `0.3788 ms` mean block time at 48 kHz / 128 frames (**7.04x realtime factor**, `0` faults) and passed the 10-second synthetic chords + hot automation stress case (`stab_velvet_standard_sustained_chords`) with `0` faults / `0` recoveries.

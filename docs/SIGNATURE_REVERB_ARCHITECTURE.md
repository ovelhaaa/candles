# Candles Signature Reverb Architecture (`v1`)

**Family:** Signature (`signature`) — Primary Reference Compact Architecture (`<= 24 KiB` Delay RAM)  
**Primary Frozen Reference:** `sig-v1-selective` (`Signature Selective (Reference v1)`, v1.0.0)  
**Listening Status:** `LISTENING_QUALIFICATION_PENDING` | **C++ Prototype Status:** `CPP_PROTOTYPE_PENDING`

---

## 1. Signal Flow & Topology

All 6 Signature family candidates inherit the exact compiled topology of M3.3 `m33-compact-signature-candidate` (`FULL_PRESET_REFERENCE`):

```text
Stereo Input (L, R)
  -> Compact Input Diffuser (`in_diff`: 3-stage stereo Schroeder all-pass, g = 0.63, seed 3308)
  -> True Stereo FDN-4 (`fdn`: 4 mono Float32 delay lines, Hadamard 4x4 fast path,
     PRE_ABSORPTION_TAP stereo extraction C, stereo injection B,
     3-band cascaded 1st-order DF2T shelf absorption per line: RT60 = 2.8 s, LF = 1.05x, HF = 0.48x,
     crossovers 240 Hz / 3000 Hz)
  -> Compact Output Diffuser (`out_diff`: 2-stage stereo Schroeder all-pass, g = 0.56, seed 3309)
  -> Output Stage (`out`: masterGain = 0.9, limiter OFF in reference/analysis mode)
```

Exact delay lengths, buffer capacities, offsets, matrices, SOS coefficients, and processing steps are auto-synced from the compiler in `docs/COMPACT_SIGNATURE_DSP_SPEC.md` and `reference/signature/v1/effective-config.json`.

---

## 2. Six Signature Family Candidates (Measured at 48 kHz, Compact Profile)

| Candidate ID | Modulation Mode | Delay RAM | Instance RAM | Shared JS LUT | Mod FLOPs | Total FLOPs | T30 (s) | Mix Std / Grd (ms) | Periodicity | Late Corr | Max Pitch (cents) | Pareto |
|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---|
| **`sig-v1-selective`** | **2 longest lines, Cubic Sine (0.45 ms @ 0.42 Hz)** | **21,936 B (21.42 KiB)** | **24.82 KiB** | 32.01 KiB* | **46** | **230** | **2.2257** | **27.5 / 27.5** | **0.1631** | **-0.0028** | **2.3977** | **M + F** |
| `sig-v1-static` | Static LTI (bit-exact to M3.3) | 21,728 B (21.22 KiB) | 24.19 KiB | 0 B | 0 | 184 | 2.0461 | 47.5 / 27.5 | 0.3870 | -0.0174 | 0.0000 | — |
| `sig-v1-organic` | All 4 lines, Cubic Multi-Rate Sine (0.42 ms @ 0.42 Hz) | 22,096 B (21.58 KiB) | 24.98 KiB | 32.01 KiB* | 92 | 276 | 2.2425 | 30.0 / 30.0 | 0.1731 | -0.0098 | 2.2377 | — |
| `sig-v1-drift` | All 4 lines, SmoothRandom Cubic (0.50 ms @ 0.50 Hz) | 22,144 B (21.63 KiB) | 25.02 KiB | **0 B** | 100 | 284 | 2.2413 | 22.5 / 22.5 | 0.2778 | -0.0694 | 1.9464 | **M + F** |
| `sig-v1-selective-drift` | 2 longest lines, SmoothRandom Cubic (0.48 ms @ 0.48 Hz) | 21,960 B (21.45 KiB) | 24.84 KiB | **0 B** | 50 | 234 | 2.1799 | 30.0 / 30.0 | 0.2155 | -0.0345 | 2.0243 | — |
| `sig-v1-eco` | 2 longest lines, Linear Sine (0.36 ms @ 0.42 Hz) | 21,912 B (21.40 KiB) | 24.80 KiB | 32.01 KiB* | 20 | 204 | 2.3170 | 35.0 / 35.0 | 0.1958 | -0.0107 | 1.9280 | **M + F** |

*\*Note on Shared LUT: The JS/AudioWorklet runtime uses a single shared `Float64` 4096-point sine LUT (`32,776 B`). For C++/MCU targets, the frozen reference package recommends a `512`-point `const float` Flash ROM table (`2,052 B` Flash, `0 B` SRAM) with a `uint32_t` Q32 phase accumulator, or SmoothRandom (`0 B` ROM/SRAM).*

---

## 3. Why `sig-v1-selective` Was Frozen as Reference v1

Controlled same-topology ablation (`reports/m3_5_selective_modulation.json`) established five quantitative reasons:
1. **Lowest periodicity index in the entire Signature family (`0.1631` vs `0.3870` static — a 57.9% drop):** Modulating only the 2 longest FDN lines breaks long-period modal recirculation even more cleanly than modulating all 4 lines (`0.1731`) and dramatically outperforms modulating the 2 shortest lines (`0.4385`) or 1 short + 1 long (`0.4366`).
2. **Half the modulation arithmetic of 4-line modulation:** `46 FLOPs/sample` vs `92 FLOPs/sample` (`sig-v1-organic`), cutting modulation CPU cost by 50%.
3. **Negligible memory overhead:** `+208 B` delay RAM over `sig-v1-static` (`21,936 B` vs `21,728 B`), keeping total instance TypedArray RAM at `24.82 KiB` (`< 25 KiB`).
4. **Fast, unified echo density & near-zero stereo correlation:** Both standard NED and guarded mixing time converge at `27.5 ms`, with late stereo correlation `-0.0028` and mono compatibility drop `-3.014 dB` (ideal uncorrelated stereo sum).
5. **Strict technical stability & Float32 readiness:** Certified `LOSSLESS_UNITARY` Freeze (`sigma_max(A) <= 1.0`, `1e-6` eps), `LTV_EMPIRICALLY_QUALIFIED` across 10 s sustained noise, 12 s rapid automation, and 63 s Freeze hold/exit with `0` faults / `0` recoveries, and `119.86 dB` Float32 core SNR.

---

## 4. Absorption Profiles & Qualified Decay Range (`0.35 s .. 8.0 s`)

Measured across `sig-v1-selective` (`reports/m3_5_signature_candidates.json`):
- **Decay Range Sweep (`rt60Sec` target -> broadband T30 measured with warm HF 0.48x shelving):**
  - `0.35 s -> 0.2449 s` | `0.70 s -> 0.5183 s` | `1.20 s -> 0.9135 s` | `2.00 s -> 1.5565 s` | `3.00 s -> 2.3989 s` | `5.00 s -> 4.1264 s` | `8.00 s -> 6.6532 s`.
  - *(Note: Broadband T30 is naturally ~17–30% shorter than the nominal mid-band `rt60Sec` parameter when `hfDecayRatio = 0.48`, because high frequencies decay faster while 125–500 Hz bands track nominal `rt60Sec` closely — e.g., at `rt60Sec = 3.0 s`, 500 Hz T30 is `2.9311 s` and 1 kHz T30 is `2.6819 s`.)*
- **Three Voicing Profiles:**
  - **Neutral (`LF 1.00x, HF 0.80x`):** T30 `2.3595 s`, HF/Mid `0.840`, LF/Mid `1.043`, periodicity `0.1515`.
  - **Warm Default (`LF 1.05x, HF 0.48x`):** T30 `2.2257 s`, HF/Mid `0.664`, LF/Mid `1.163`, periodicity `0.1631`.
  - **Dark (`LF 1.20x, HF 0.30x`):** T30 `2.2713 s`, HF/Mid `0.498`, LF/Mid `1.398`, periodicity `0.1804`.

---

## 5. Safe Freeze Policy

`sig-v1-selective` uses `STATIC_SAFE_FREEZE`:
- Engaging Freeze smoothly ramps modulation depth to `0` while keeping absorption active.
- Once `max(modDepthCurr) < 1e-4` samples, lossless static integer feedback engages (`|H_i| = 1`, input injection muted) on the certified `LOSSLESS_UNITARY` Hadamard-4 matrix (`sigma_max_UB = 1.0`).
- Verified over a 60-second sustained hold + exit (`stab_sig_selective_60s_freeze`) with `0` faults and `0` recovery events.

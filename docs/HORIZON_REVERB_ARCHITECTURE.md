# Candles Horizon Atmospheric Architecture (`<= 64 KiB` Delay RAM)

**Family:** Horizon (`horizon`) — Long-Tail Atmospheric & Safe-Freeze FDN-8 Reverb  
**Primary Family Candidate:** `horizon-v1-balanced` (`Horizon Balanced`, 6 s nominal, `53.27 KiB` delay RAM)  
**Dark Counterpart:** `horizon-v1-dark` (`Horizon Dark`, 9 s nominal, `53.31 KiB` delay RAM)  
**Listening Status:** `LISTENING_QUALIFICATION_PENDING`

---

## 1. Design Philosophy

Horizon targets expansive ambient, cinematic, pad, and sustained-freeze spaces (`2 s .. 12 s` decay) with **zero shared sine LUT memory (`0 B` LUT)** by employing deterministic cubic-Hermite **SmoothRandom** modulation across the 4 longest lines of an FDN-8 Hadamard tank.

- **Topology:** 3-stage input diffuser + FDN-8 Hadamard mono-line tank (longer prime-distributed delays up to `53.27 KiB`) + 3-band 1st-order shelf absorption + 4-line SmoothRandom cubic modulation (`0 B` LUT, `1.27–1.45 cents` peak pitch deviation) + 2-stage output diffuser.
- **No Shimmer / Pitch Shifters:** Purely linear-dissipative + slow fractional-delay modulation for organic, non-periodic ambient tails without synthetic pitch artifacts.

---

## 2. Candidate Evaluation (`reports/m3_5_horizon_candidates.json`)

Measured at 48 kHz, Compact profile, limiter OFF:

| Variant | Target RT60 | Delay RAM | Instance RAM | Shared LUT | Total FLOPs | T30 (s) | Mix Std / Grd (ms) | Periodicity | Crest (dB) | Late Corr | Max Pitch (cents) |
|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|
| **`horizon-v1-balanced`** | 6.0 s (LF 1.02x, HF 0.56x) | **54,544 B (53.27 KiB)** | **57.17 KiB** | **0 B** | 388 | **4.6956** | 57.5 / 57.5 | 0.2139 | 15.80 | +0.0523 | 1.4544 |
| `horizon-v1-dark` | 9.0 s (LF 1.12x, HF 0.34x) | 54,592 B (53.31 KiB) | 57.22 KiB | **0 B** | 388 | **6.7671** | 57.5 / 57.5 | **0.1968** | 16.63 | +0.0970 | 1.2657 |
| `horizon_airy_6s` (ablation) | 6.0 s (LF 0.88x, HF 0.74x) | 54,544 B (53.27 KiB) | 57.17 KiB | **0 B** | 388 | **5.0001** | 57.5 / 57.5 | 0.2163 | 15.37 | +0.0511 | 1.4544 |

---

## 3. Decay Range Sweep (`2.0 s .. 12.0 s`)

| Target `rt60Sec` (Mid-Band) | Measured Broadband T30 (s) | Broadband Delta vs Mid Target* |
|---:|---:|---:|
| 2.0 s | 1.5195 s | -24.02% |
| 4.0 s | 3.0951 s | -22.62% |
| 6.0 s | 4.6956 s | -21.74% |
| 8.0 s | 6.3582 s | -20.52% |
| 12.0 s | 9.6418 s | -19.65% |

*\*As expected for `hfDecayRatio = 0.56`, broadband T30 tracks ~20–24% below the mid-band target while 125–500 Hz octave bands closely track nominal `rt60Sec` (e.g., at `3.0 s` equal-decay test, 500 Hz T30 = `2.8909 s`).*

---

## 4. Safe Freeze Qualification (10 s Drift Check + 60 s Stress Hold)

Horizon's Hadamard-8 matrix is certified `LOSSLESS_UNITARY` (`sigma_max_UB = 1.0`, `1e-6` eps) and uses `STATIC_SAFE_FREEZE`:
- **10-Second Hold & Exit Measurement (`reports/m3_5_horizon_candidates.json`):**
  - Build RMS: `2.178e-2`
  - Freeze Early RMS (0–2 s): `9.6757e-3`
  - Freeze Mid RMS (2–6 s): `9.6258e-3`
  - Freeze Late RMS (6–10 s): `9.6299e-3`
  - **Hold Drift (Late vs Mid):** **`+0.0037 dB`** (pass criterion `|drift| < 0.5 dB`!)
  - Exit Natural Decay RMS (3 s post-release): `3.4784e-3` (clean decay confirmed)
  - Peak during hold: `0.039235`, Faults: `0`, Recoveries: `0`, Passed: **`true`**.
- **60-Second Sustained Freeze Stress (`stab_horizon_balanced_60s_freeze`, `reports/m3_5_stability.json`):**
  - Total run `63 s` (1 s build -> 60 s Freeze hold -> 2 s release), limiter OFF, peak `0.447821`, **`0` faults**, **`0` recoveries**, **`PASS`**.
- **Runtime Performance:** `0.2910 ms` mean block time at 48 kHz / 128 frames (**9.16x realtime factor**); automated parameter updates add only `11.16%` overhead (`9.72x` realtime factor).

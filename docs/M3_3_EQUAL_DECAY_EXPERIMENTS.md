# Candles M3.3 — Equal-Decay & Equal-Memory Experiments

## 1. Experimental Protocol

To isolate the acoustic and resource impact of per-line absorption across constrained embedded-scale memory budgets, `scripts/experiment-equal-decay.ts` (`npm run experiment:equal-decay`) executes **20 controlled headless causal runs** across five delay-RAM budgets (`16, 32, 64, 128, 256` KiB) at $f_s = 48{,}000\text{ Hz}$ targeting a reference $T_{60,\text{mid}} = 2.0\text{ s}$:

- **16, 32, 64 KiB budgets**: True Stereo FDN-4 (`dimension = 4`)
- **128, 256 KiB budgets**: True Stereo FDN-8 (`dimension = 8`)
- **4 absorption modes compared at IDENTICAL delay buffer RAM per budget**:
  1. `LEGACY_SCALAR_DAMPING` (uniform scalar gain + 1-pole damping)
  2. `BROADBAND_RT60` (exact delay-proportional $g_i = 10^{-3 D_i / T_{60}}$)
  3. `DUAL_BAND_RT60` (`firstOrderShelf`, `HF ratio = 0.45 @ 2800 Hz`)
  4. `THREE_BAND_RT60` (`firstOrderShelf`, `LF ratio = 1.20 @ 250 Hz`, `HF ratio = 0.45 @ 2800 Hz`)

All raw results are stored in `reports/m3_3_equal_decay_experiments.json`.

## 2. Measured Results Across All 5 Memory Budgets

| Budget | $N$ | Mode | Delay RAM (B) | Filter Overhead (B) | Broadband $T_{30}$ (s) | 125 Hz (s) | 500 Hz (s) | 1 kHz (s) | 4 kHz (s) | 8 kHz (s) | Late IACC |
| :---: | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **16 KiB** | 4 | `LEGACY_SCALAR_DAMPING` | 12,328 | 64 | 1.861 | 2.122 | 2.164 | 2.024 | 1.315 | 0.840 | 0.228 |
| **16 KiB** | 4 | `BROADBAND_RT60` | 12,328 | 64 | **2.000** | **2.000** | **2.000** | **1.999** | **2.001** | **2.000** | 0.149 |
| **16 KiB** | 4 | `DUAL_BAND_RT60` | 12,328 | 160 | 1.470 | 1.995 | 1.932 | 1.794 | 1.173 | 0.977 | 0.168 |
| **16 KiB** | 4 | `THREE_BAND_RT60` | 12,328 | 288 | 1.578 | 2.292 | 2.001 | 1.814 | 1.174 | 0.977 | 0.168 |
| **32 KiB** | 4 | `LEGACY_SCALAR_DAMPING` | 24,680 | 64 | 1.866 | 2.127 | 2.148 | 2.090 | 1.596 | 1.110 | 0.198 |
| **32 KiB** | 4 | `BROADBAND_RT60` | 24,680 | 64 | **2.000** | **2.003** | **2.000** | **2.000** | **1.999** | **2.000** | 0.147 |
| **32 KiB** | 4 | `DUAL_BAND_RT60` | 24,680 | 160 | 1.450 | 1.998 | 1.934 | 1.794 | 1.172 | 0.975 | 0.164 |
| **32 KiB** | 4 | `THREE_BAND_RT60` | 24,680 | 288 | 1.555 | 2.289 | 2.002 | 1.813 | 1.173 | 0.975 | 0.164 |
| **64 KiB** | 4 | `LEGACY_SCALAR_DAMPING` | 49,120 | 64 | 1.869 | 2.207 | 2.150 | 2.105 | 1.804 | 1.406 | 0.251 |
| **64 KiB** | 4 | `BROADBAND_RT60` | 49,120 | 64 | **1.999** | **2.004** | **1.997** | **1.994** | **2.000** | **1.997** | 0.181 |
| **64 KiB** | 4 | `DUAL_BAND_RT60` | 49,120 | 160 | 1.423 | 1.999 | 1.929 | 1.786 | 1.171 | 0.973 | 0.216 |
| **64 KiB** | 4 | `THREE_BAND_RT60` | 49,120 | 288 | 1.520 | 2.291 | 1.998 | 1.806 | 1.171 | 0.973 | 0.216 |
| **128 KiB** | 8 | `LEGACY_SCALAR_DAMPING` | 97,040 | 128 | 1.736 | 2.001 | 1.995 | 1.959 | 1.668 | 1.297 | 0.228 |
| **128 KiB** | 8 | `BROADBAND_RT60` | 97,040 | 128 | **2.000** | **2.002** | **2.014** | **1.990** | **1.999** | **2.004** | 0.193 |
| **128 KiB** | 8 | `DUAL_BAND_RT60` | 97,040 | 320 | 1.442 | 1.997 | 1.946 | 1.785 | 1.173 | 0.976 | 0.211 |
| **128 KiB** | 8 | `THREE_BAND_RT60` | 97,040 | 576 | 1.544 | 2.287 | 2.015 | 1.804 | 1.174 | 0.976 | 0.211 |
| **256 KiB** | 8 | `LEGACY_SCALAR_DAMPING` | 188,256 | 128 | 1.706 | 1.939 | 1.952 | 1.933 | 1.761 | 1.504 | 0.068 |
| **256 KiB** | 8 | `BROADBAND_RT60` | 188,256 | 128 | **1.996** | **1.948** | **1.992** | **1.995** | **1.999** | **1.997** | 0.093 |
| **256 KiB** | 8 | `DUAL_BAND_RT60` | 188,256 | 320 | 1.400 | 1.943 | 1.920 | 1.783 | 1.171 | 0.982 | 0.033 |
| **256 KiB** | 8 | `THREE_BAND_RT60` | 188,256 | 576 | 1.500 | 2.219 | 1.987 | 1.802 | 1.172 | 0.982 | 0.034 |

## 3. Key Scientific Findings

1. **Delay-Budget Invariance of Per-Line Absorption**: Compare the 8 kHz decay time across `16 KiB` through `256 KiB`:
   - In **`LEGACY_SCALAR_DAMPING`**, changing the memory budget (and thus delay lengths) causes the 8 kHz decay time to drift dramatically from **`0.840 s` (16 KiB)** to **`1.504 s` (256 KiB)** — a **79% shift** purely from changing delay memory size!
   - In **`DUAL_BAND_RT60`** and **`THREE_BAND_RT60`**, the 8 kHz decay time stays locked at **`0.973 s – 0.982 s`** across all five memory budgets (**< 1% variation across a 16× memory span**), and 4 kHz stays locked at **`1.171 s – 1.174 s`**.
2. **Flat Broadband Uniformity**: `BROADBAND_RT60` achieves `1.996 s – 2.000 s` broadband $T_{30}$ (`≤ 0.22%` error) and flat octave-band decay across every budget, whereas `LEGACY_SCALAR_DAMPING` exhibits `-6.57%` to `-14.71%` broadband error and strong unwanted HF tilt.
3. **Negligible RAM Overhead**: Upgrading from `LEGACY_SCALAR_DAMPING` to full `THREE_BAND_RT60` adds only **`224 B`** of filter state/coefficients for N=4 (`288 B` vs `64 B`) and **`448 B`** for N=8 (`576 B` vs `128 B`) — **zero additional delay-line RAM**.
4. **Why Broadband $T_{30}$ Is Shorter Than $T_{60,\text{mid}}$ in Dual/Three-Band Modes**: For a white impulse excitation, high frequencies (above 2 kHz) carry most of the linear-frequency spectral bandwidth; because HF decays at `0.45×` (`~0.98 s`), the unweighted broadband Schroeder energy decays faster (`~1.45–1.55 s`) than the 500 Hz mid-band (`~2.00 s`), which is the exact expected physical behavior of a frequency-damped room.

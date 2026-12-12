# Candles M3.3 — Per-Line RT60 Calibration

## 1. Analytical Broadband Per-Line Gain

In `BROADBAND_RT60` mode (`src/dsp/absorption/broadband.ts`), each delay line $i \in \{0, \dots, N-1\}$ with effective delay $m_i$ samples at sample rate $f_s$ receives a pure scalar attenuation gain:

$$g_i = 10^{-\frac{3 m_i}{f_s \cdot T_{60,\text{target}}}}$$

This requires **0 filter states**, **$N$ multiplications per sample**, and **$0$ transcendentals** inside the steady audio loop.

### 1.1 Measured Broadband Validation (15 Cases: $N \in \{2, 4, 8\}$, $T_{60} \in \{0.5, 1, 2, 4, 8\}\text{ s}$)

From `reports/m3_3_broadband_rt60_validation.json` at $f_s = 48{,}000\text{ Hz}$:

- **Total cases tested**: `15` (all `CALIBRATED` with `0` refinement iterations needed — analytical closed-form already hits target!)
- **Mean absolute relative error**: **`0.04%`**
- **Maximum absolute relative error**: **`0.24%`**
- **Compact vs. Flexible effective delay diff**: **`0` samples**
- **Compact vs. Flexible gain diff**: **`0`**

| Dimension $N$ | Target $T_{60}$ (s) | Measured $T_{60}$ (s) | Relative Error (%) | Refinement Iterations | Status |
| :---: | :---: | :---: | :---: | :---: | :---: |
| 2 | 0.50 | 0.5012 | +0.24% | 0 | `CALIBRATED` |
| 2 | 1.00 | 1.0001 | +0.01% | 0 | `CALIBRATED` |
| 2 | 2.00 | 2.0003 | +0.02% | 0 | `CALIBRATED` |
| 2 | 4.00 | 4.0001 | 0.00% | 0 | `CALIBRATED` |
| 2 | 8.00 | 7.9999 | 0.00% | 0 | `CALIBRATED` |
| 4 | 0.50 | 0.5006 | +0.12% | 0 | `CALIBRATED` |
| 4 | 1.00 | 1.0000 | 0.00% | 0 | `CALIBRATED` |
| 4 | 2.00 | 2.0004 | +0.02% | 0 | `CALIBRATED` |
| 4 | 4.00 | 3.9997 | -0.01% | 0 | `CALIBRATED` |
| 4 | 8.00 | 8.0001 | 0.00% | 0 | `CALIBRATED` |
| 8 | 0.50 | 0.5000 | 0.00% | 0 | `CALIBRATED` |
| 8 | 1.00 | 0.9994 | -0.06% | 0 | `CALIBRATED` |
| 8 | 2.00 | 2.0006 | +0.03% | 0 | `CALIBRATED` |
| 8 | 4.00 | 4.0008 | +0.02% | 0 | `CALIBRATED` |
| 8 | 8.00 | 7.9992 | -0.01% | 0 | `CALIBRATED` |

## 2. Bounded Numerical Calibration Loop

For frequency-dependent absorption (`DUAL_BAND_RT60` and `THREE_BAND_RT60`), finite-order shelving filters and octave-band measurement filterbank transition widths introduce modest systematic bias between the analytical target curve $T_{60,\text{target}}(f)$ and the impulse-response-measured octave-band $T_{30}(f)$ (typically $3\text{--}14\%$ on steep spectral slopes before calibration).

`src/dsp/absorption/calibration.ts` implements a **bounded, deterministic, off-main-thread numerical calibration solver** (`calibrateAbsorption`):

1. **Initial Measurement**: Renders the stereo impulse response via the real headless `CausalExecutor`, computes multichannel energy-summed octave-band decay curves across `[125, 250, 500, 1000, 2000, 4000, 8000]` Hz, and evaluates RMS log-error:
   $$E_{\text{RMS}} = \sqrt{\frac{1}{|V|} \sum_{k \in V} \left( \ln \frac{T_{60,\text{meas}}(f_k)}{T_{60,\text{target}}(f_k)} \right)^2}$$
   over valid bands $V$.
2. **Early Exit**: If $E_{\text{RMS}} \le \tau_{\text{tol}}$ (default $0.05$, ~5% RMS), the analytical closed-form is already calibrated (`iterationCount = 0`).
3. **Bounded Multiplicative Refinement**: Up to `maxIterations` (default 6, strictly bounded), adjusts the internal design parameters (`rt60Sec`, `hfDecayRatio`, and `lfDecayRatio` in three-band mode) using damped geometric-ratio steps computed from band-weighted target/measured ratios, clamping every candidate strictly within passive bounds ($\max_i |H_i| < 1$) and verifying stability before rendering.
4. **Monotonic Best-State Tracking**: Retains the best verified passive configuration across iterations and stops early if improvement stagnates or tolerance is reached.

## 3. Explicit Calibration Status Taxonomy

Calibration never silently hides failures. Every calibration job returns one of five explicit statuses:

| Status | Meaning |
| :--- | :--- |
| `CALIBRATED` | Valid octave bands meet target tolerance under guaranteed passive bounds. |
| `CALIBRATED_WITH_LIMITATIONS` | Improved and stable, but one or more bands were excluded (`FILTER_LIMITED` / `WINDOW_TOO_SHORT`) or residual error exceeds tight tolerance. |
| `CONVERGENCE_BOUNDED` | Reached `maxIterations` with monotonic improvement; best valid passive candidate returned. |
| `NOT_CONVERGED_UNSTABLE` | Feedback matrix or target violated passivity/stability limits; calibration refused to apply unsafe parameters. |
| `INSUFFICIENT_MEASUREMENT_WINDOW` | Render duration was too short relative to target $T_{60}$ to obtain valid Schroeder decay slopes. |

## 4. Measured Calibration Benchmark Results

From `reports/m3_3_calibration_benchmark.json` (N=4 FDN, 48 kHz) and `reports/m3_3_dualband_absorption_validation.json` / `reports/m3_3_threeband_absorption_validation.json`:

| Scenario | Mode | Before RMS Log Err | After RMS Log Err | Before Max Band Err | After Max Band Err | Status | Elapsed (ms) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Broadband N=4 (`T60 = 2.0 s`) | `BROADBAND_RT60` | `0.00090` | `0.00090` | `0.18%` | `0.18%` | `CALIBRATED` | `760.0` |
| Dual-Band N=4 (`2.0 s, HF=0.45`) | `DUAL_BAND_RT60` | `0.03419` | `0.03419` | `5.56%` | `5.56%` | `CALIBRATED` | `454.6` |
| Dark Velvet (`2.8 s, HF=0.25 @ 1.8 kHz`) | `DUAL_BAND_RT60` | `0.09019` | `0.04651` | `13.73%` | `8.34%` | `CALIBRATED` | `1308.1` |
| Three-Band N=4 (`2.0 s, LF=1.25, HF=0.45`) | `THREE_BAND_RT60` | `0.03461` | `0.03461` | `5.51%` | `5.51%` | `CALIBRATED` | `529.8` |
| Tight LF + Dark HF (`1.8 s, LF=0.75, HF=0.35`) | `THREE_BAND_RT60` | `0.05995` | `0.03168` | `9.47%` | `5.16%` | `CALIBRATED` | `589.3` |
| Cathedral Bloom (`3.2 s, LF=1.35, HF=0.30`) | `THREE_BAND_RT60` | `0.06803` | `0.03014` | `10.18%` | `5.49%` | `CALIBRATED` | `1355.2` |

In steeper cases such as *Dark Velvet*, *Tight LF + Dark HF*, and *Cathedral Bloom*, the bounded calibration loop cuts RMS log-error by roughly **47% to 56%** in under **1.4 seconds** off the main UI thread.

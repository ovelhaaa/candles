# Candles M3.3 — Per-Line Absorption Filter Design & Topology Comparison

## 1. Supported Per-Line Filter Topologies

Candles implements three per-line absorption filter topologies in `src/dsp/absorption/shelving.ts` and `src/dsp/absorption/threeBand.ts`, all executed in Direct Form II Transposed (DF2T) second-order sections (`SosCoeffs`) for superior numerical conditioning on high-RT60 poles near the unit circle:

### 1.1 `firstOrderShelf` — Exact First-Order Bilinear Shelf (Default Recommended)

Given target DC gain $G_0$, Nyquist gain $G_\pi$, and transition frequency $\omega_c = 2\pi f_c / f_s$ (with prewarped tangent $K = \tan(\omega_c / 2)$), the exact first-order bilinear shelf achieves:

- $|H(e^{j0})| = G_0$
- $|H(e^{j\pi})| = G_\pi$
- $|H(e^{j\omega_c})| = \sqrt{G_0 G_\pi}$ (exact geometric midpoint at crossover)
- Strictly monotonic magnitude response between DC and Nyquist (zero overshoot/ripple!)

Normalized transfer function ($b_2 = a_2 = 0$):

$$H(z) = \frac{b_0 + b_1 z^{-1}}{1 + a_1 z^{-1}}$$

For `THREE_BAND_RT60`, two exact first-order shelves (LF shelf at $f_{\text{LF}}$ and HF shelf at $f_{\text{HF}}$) are cascaded in series per delay line, keeping the per-line response strictly monotonic within each transition band and preserving strict passivity $\max_\omega |H_i(e^{j\omega})| \le \max(G_{\text{LF},i}, G_{\text{mid},i}, G_{\text{HF},i}) < 1$.

### 1.2 `biquadShelf` — Second-Order RBJ / Butterworth Shelf

A 2nd-order shelving filter ($S = 1$, $Q = 1/\sqrt{2}$ maximally flat Butterworth slope) provides steeper transition between bands when strong separation between LF, mid, and HF decay times is desired (for example, `Dark Ambient` with `LF = 1.25x` and `HF = 0.28x`).

$$H(z) = \frac{b_0 + b_1 z^{-1} + b_2 z^{-2}}{1 + a_1 z^{-1} + a_2 z^{-2}}$$

Because a 2nd-order shelf has twice the slope of a 1st-order shelf, its pole radius sits slightly closer to the unit circle and its arithmetic cost is higher (`72` vs. `40` FLOPs/sample for N=4 three-band), while still remaining strictly passive when designed with $S \le 1$.

### 1.3 `onePole` — Jot First-Order One-Pole Lowpass Absorption

Classical Schroeder/Jot one-pole damping with DC gain $g_i$ and real pole $p_i \in [0, 1)$:

$$H_i(z) = g_i \frac{1 - p_i}{1 - p_i z^{-1}}$$

where $p_i$ is matched to achieve the target Nyquist attenuation ratio. While `onePole` is ultra-compact (`12` FLOPs/sample for N=4 dual-band), its single degree of freedom couples transition frequency and Nyquist attenuation—making it unsuitable for independent crossover placement (`f_HF`) without large mid-band error.

## 2. Quantitative Topology Comparison (`THREE_BAND_RT60`)

Measured directly from `reports/m3_3_filter_topology_comparison.json` on an N=4 Hadamard FDN at $f_s = 48{,}000\text{ Hz}$ targeting `rt60Sec = 2.2 s`, `lfDecayRatio = 1.25`, `hfDecayRatio = 0.45`, `lfCrossoverHz = 250 Hz`, `hfCrossoverHz = 3200 Hz` (analytical closed-form, prior to numerical calibration):

| Metric | `firstOrderShelf` | `biquadShelf` | `onePole` |
| :--- | :---: | :---: | :---: |
| **All Lines Strictly Passive** | `true` | `true` | `true` |
| **Max Pole Radius** | `0.968208` | `0.977272` | `0.968208` |
| **Max $|H_i(f)|$ Across All Freqs** | `0.966101` | `0.966101` | `0.966101` |
| **Sufficient Bound $\sigma_{\max}(A)\max|H_i|$** | `0.966101` | `0.966101` | `0.966101` |
| **Stability Class** | `GUARANTEED_PASSIVE_SUFFICIENT` | `GUARANTEED_PASSIVE_SUFFICIENT` | `GUARANTEED_PASSIVE_SUFFICIENT` |
| **Ops/Sample (N=4)** | `24 mul + 16 add = 40 FLOPs` | `40 mul + 32 add = 72 FLOPs` | `20 mul + 12 add = 32 FLOPs` |
| **Transcendentals in Steady Loop** | `0` | `0` | `0` |
| **Absorption RAM Overhead (N=4)** | `288 B` | `480 B` | `256 B` |
| **Analytical RMS Log Error** | **`0.03735`** | `0.04763` | `0.23317` |
| **Analytical Max Band Rel Error** | **`5.47%`** | `8.43%` | `53.25%` |
| **Measured 125 Hz (Target 2.6268 s)** | 2.5241 s (-3.91%) | 2.6055 s (-0.81%) | 2.5296 s (-3.70%) |
| **Measured 2000 Hz (Target 1.7640 s)** | 1.6675 s (-5.47%) | 1.9127 s (+8.43%) | 2.1450 s (+21.60%) |
| **Measured 8000 Hz (Target 1.1055 s)** | 1.0765 s (-2.62%) | 1.0186 s (-7.86%) | 1.6942 s (+53.25%) |

## 3. Engineering Guidance

- **Use `firstOrderShelf` by default**: Best analytical match to the smooth continuous target curve (`0.03735` RMS log error, `5.47%` max band error before any numerical calibration), lowest pole radius (`0.968208`), strictly monotonic response, and compact footprint (`40` FLOPs/sample, `288 B` overhead for N=4 three-band).
- **Use `biquadShelf` for steeper spectral separation**: Excellent band-edge accuracy in LF (`-0.81%` at 125 Hz, `-0.66%` at 250 Hz) when sharper low/high shelf knees are desired (e.g., `Dark Ambient`).
- **Use `onePole` strictly for ultra-minimal dual-band lowpass reference studies**: Not recommended when independent crossover frequency control is required (`53.25%` error at 8 kHz against a shelf target).

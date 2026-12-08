# Echo Density & Mixing Time Analysis — Candles M1.3

**Primary Implementation:** `src/dsp/analysis/density/echoDensity.ts`  
**Validation Reports:** `reports/m1_3_reference_fixtures.json`, `reports/m1_3_preset_comparison.json`, `reports/m1_3_experiments.json`  
**Primary Reference:** J. S. Abel and P. Huang, "A Simple, Robust Measure of Reverberation Echo Density," *Proc. 121st Audio Engineering Society Convention*, Paper 6985, Oct. 2006.

---

## 1. Mathematical Definition

Given impulse response $h[n]$ and a normalized Hann window $w[m]$ ($\sum_m w[m] = 1$, default duration `20 ms`, hop `2.5 ms`) centered at frame index $n$:

$$\sigma(n) = \sqrt{\sum_m w[m]\,h[n+m]^2}$$

$$\eta(n) = \frac{1}{\operatorname{erfc}(1/\sqrt{2})} \sum_m w[m]\,\mathbf{1}\!\left(|h[n+m]| > \sigma(n)\right)$$

where $\operatorname{erfc}(1/\sqrt{2}) = P(|Z| > 1) \approx 0.3173105078629141$ for $Z \sim \mathcal{N}(0, 1)$.

### Uncapped Estimation Policy
In finite windows, sub-Gaussian or phase-aligned sinusoidal/modal frames can naturally produce $\eta(n) > 1.0$. Candles **never** artificially clamps $\eta(n)$ at `1.0`, preserving true statistical behavior and allowing diagnosis of non-Gaussian modal ringing.

### Mixing Time Definition
Candles defines estimated mixing time $t_{\text{mix}}$ explicitly as the earliest post-onset frame where $\eta(n) \ge \tau_{\text{mix}}$ (default `0.90`) and stays $\ge \tau_{\text{mix}}$ continuously for at least $T_{\text{persist}}$ (default `20 ms`). Confidence is classified as:
- **`high`:** Post-mixing stability $\ge 80\%$ of active frames above $0.85 \tau_{\text{mix}}$ and `meanLateNed >= 0.85`.
- **`medium`:** Post-mixing stability $\ge 55\%$.
- **`low`:** Threshold crossed briefly but density dropped later.
- **`unreached`:** Threshold never persistently reached (`mixingTimeMs = null`).

---

## 2. Analytical Fixture Results (`reports/m1_3_reference_fixtures.json`)

| Fixture (48 kHz) | Mean Late NED | Peak NED | Mixing Time (ms) | Notes |
| --- | --- | --- | --- | --- |
| Sparse periodic impulse train (`15 ms` spacing) | `0.0044` | `0.0131` | `null` (`unreached`) | Correctly identifies sparse discrete echoes |
| Stationary Gaussian noise (`seed = 2026`, `25 ms` window) | `1.0019` | `1.1043` | `0.00` | Converges to `1.00`; `peakNed = 1.1043` proves uncapped behavior |

---

## 3. Reverb Architecture Findings (`reports/m1_3_preset_comparison.json`)

| Preset | Mean Late NED | Peak NED | Mixing Time (ms) | Confidence | Structural Explanation |
| --- | --- | --- | --- | --- | --- |
| **Schroeder Reverb** | `0.4697` | `0.8379` | `null` | `unreached` | 3 parallel combs + 2 short all-pass diffusers (`5.0 ms`, `1.7 ms`) do not reach full Gaussian echo density before decay completes. |
| **4×4 FDN Reverb** | `0.9495` | `1.1104` | `772.50` | `high` | 4 mutually prime moderate delays (`29–48 ms`) coupled via `4×4` Hadamard matrix build dense Gaussian-like tail reliably. |
| **Giant Space (FDN-8)** | `0.7056` | `1.0351` | `1960.00` | `medium` | Despite 8 delay lines, its very long delays (`73.1–163.7 ms`, mean `118.8 ms`) and lack of input all-pass diffusion delay full echo-density buildup until nearly 2 seconds. |

These quantitative findings demonstrate why echo density and mixing time are essential complements to RT60: an FDN-8 with long undiffused delay lines can have a much longer RT60 (`2.68 s`) yet mix significantly later (`1960 ms`) than a compact FDN-4 (`772.5 ms`).

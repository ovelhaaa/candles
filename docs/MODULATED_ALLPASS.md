# Modulated All-Pass (`modAllpass`)

## 1. Motivation & Time-Varying (LTV) Classification

Static LTI all-pass networks preserve unit steady-state magnitude but retain fixed resonant pole locations that can impart subtle metallic ringing on sustained tones or inside feedback loops. `modAllpass` introduces gentle sinusoidal delay-length modulation (Dattorro, 1997) with stereo quadrature LFOs:
$$M_L[n] = M_0 + \Delta M \sin(\phi[n]), \qquad M_R[n] = M_0 + \Delta M \sin(\phi[n] + \theta_{\text{stereo}}),$$
where $\theta_{\text{stereo}} = \pi/2$ by default (`stereoPhaseDeg = 90`), creating continuous stereo phase decorrelation and breaking stationary comb periodicity.

### Conservative System Classification
`src/dsp/analysis/diagnostics/systemClassifier.ts` inspects `modAllpass` parameters statically:
- `modDepthMs > 0` and `modRateHz > 0` $\implies$ classified **`LTV`** (Linear Time-Varying). Static LTI magnitude-ripple checks are suppressed (`null`), and analysis banners explicitly state that impulse metrics depend on initial phase and excitation.
- `modDepthMs == 0` $\implies$ classified **`LTI`** (reduces to a static fractional-delay all-pass).

---

## 2. Interpolation Modes, Excursion Headroom & Stability

- **Interpolation modes**: Supports both `linear` and `cubic` (4-point Hermite/Lagrange) fractional delay reads (`src/dsp/diffusion/modAllpass.ts`).
- **Passive dispersion behavior**: On broadband unit impulses, fractional interpolation applies mild high-frequency attenuation near Nyquist (`energyConservationRatio ≈ 0.59` in `independentMod` 6×5 stereo matrix, strictly passive `<= 1.0`). Under 30-second continuous noise/impulse excitation with Output Limiter OFF (`tests/diffusion/stability.test.ts`), `modAllpass` and the `Organic Diffusion` preset remain strictly finite and bounded with zero NaN/Inf/denormal faults.
- **Excursion headroom**: Buffer allocation reserves explicit headroom for both base delay and maximum modulation excursion plus interpolation guard samples:
  $$L_{\text{buf}} = \lceil (d_{\max} + \Delta d_{\max})\,f_s / 1000 \rceil + 8.$$
- **Zero-allocation real-time safety**: Live parameter updates via `CandlesCausalExecutor.updateParameter(..., { allowSynchronousResize: false })` **never** reallocate delay buffers on the audio thread. If a live delay/depth change exceeds allocated capacity, the executor rejects the update cleanly with `policyAction: 'BUFFER_RESIZE_REQUIRED'` (verified in `tests/diffusion/stability.test.ts`).

---

## 3. Measured LTV Phase-Sensitivity Sweep (48 kHz)

Because an LTV filter is not shift-invariant, its impulse response varies with initial LFO phase. From `reports/m3_1_diffusion_experiments.json` (`modulatedLtvPhaseSweep`, 48 kHz):

| Initial LFO Phase | Min Delay (samples) | Max Delay (samples) | Impulse Energy | Crest Factor (dB) | Periodicity Index | Peak NED |
|---:|---:|---:|---:|---:|---:|---:|
| $0^\circ$ | 561.60 | 597.60 | 0.8410 | 41.204 | 0.3559 | 0.0393 |
| $90^\circ$ | 545.26 | 597.60 | 0.7827 | 41.516 | 0.1002 | 0.0393 |
| $180^\circ$ | 525.60 | 561.60 | 0.9139 | 40.843 | 0.1023 | 0.0328 |
| $270^\circ$ | 525.60 | 577.94 | 0.8134 | 41.349 | 0.1216 | 0.0379 |

---

## 4. Equal-Memory Trade-Off (Honest Infeasibility)

In `reports/m3_1_equal_memory_experiments.json`, the 3-stage modulated benchmark (`Modulated 3-Stage LTV`) requires excursion headroom across 3 stereo stages plus flexible headroom margins, totaling:
- `28,992 B` (28.31 KiB) at 8 KiB budget $\implies$ **`INFEASIBLE`**
- `30,792 B` (30.07 KiB) at 16 KiB budget $\implies$ **`INFEASIBLE`**
- `41,360 B` (40.39 KiB) at 32 KiB budget $\implies$ **`INFEASIBLE`**
- `68,000 B` (66.41 KiB) at 64 KiB budget $\implies$ **`INFEASIBLE`**
- `107,248 B` (81.82% utilization) at 128 KiB budget $\implies$ **`FEASIBLE`**

Candles explicitly flags these tight-budget configurations as `INFEASIBLE` rather than silently shrinking modulation depth or delay length.

---

## 5. Preset Performance (`Organic Diffusion`)

From `reports/m3_1_presets_matrix.json` and `reports/m3_1_benchmarks.json` (48 kHz, block size 128, Node.js V8 host CPU — not extrapolatable to embedded MCUs):

- System class: `LTV`, `0` faults, `T30 = 0.722 s`, `lateIacc = 0.0880`, `monoSumDropDb = -2.736 dB`.
- Delay RAM: `67,256 B` (`flexible`) / `34,712 B` (`compact`).
- Median 128-sample block time at 48 kHz: `0.13473 ms` (`rtfMedian = 0.05052`, 17 instructions).

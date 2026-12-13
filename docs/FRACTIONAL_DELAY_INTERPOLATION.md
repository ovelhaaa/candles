# Candles M3.4 — Fractional Delay Interpolation Library

## 1. Strict Causality & Circular Buffer Indexing Contract

All fractional delay readers reside in `src/dsp/primitives/fractionalDelay.ts` and operate directly on contiguous mono `Float32Array` sub-slices `[offset .. offset + cap - 1]` using a single-write / pre-write read convention:

- `ptr` is the **next write index** (`0 <= ptr < cap`).
- Sample written $k$ samples ago ($1 \le k \le \text{cap} - 1$) sits at index `(ptr - k + cap) % cap`.
- `buf[offset + ptr]` holds the oldest slot ($k = \text{cap}$) and is **never** read for any causal delay $d < \text{cap}$.
- Every read executes strictly **before** the current sample is written to `buf[offset + ptr]`.

| Interpolator | Index | Min Causal Delay | Stencil | Guard Margin | Stateful | FLOPs / sample / line | Static $\|H(\omega)\| \le 1$ Proven | LTV Production Status |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `integer` | 0 | `1.0` smp | `[d0]` | `2` smp | No | `1` | Yes (`1.0`) | Static reference only |
| `linear` | 1 | `1.0` smp | `[d0, d0+1]` | `3` smp | No | `3` | Yes (`1.0`) | Production Eco (HF droop) |
| `cubic` (Catmull-Rom) | 2 | `2.0` smp | `[d0-1, d0, d0+1, d0+2]` | `5` smp | No | `16` | Verified (`<= 1.0` on grid) | **Production Default** |
| `allpassExperimental` | 3 | `1.18` smp | `[dInt]` + 1st-order IIR | `4` smp | Yes (`xPrev, yPrev`) | `3` | Yes (LTI only) | `ALLPASS_FRACTIONAL_DELAY_EXPERIMENTAL` |

For `cubic` Catmull-Rom, enforcing $d \ge 2.0$ guarantees $d_0 = \lfloor d \rfloor \ge 2$, so the future-most stencil tap $d_0 - 1 \ge 1$ never touches `buf[ptr]` (zero-delay feedback is structurally impossible).

---

## 2. Static Frequency Response Comparison (`48 kHz`)

Measured across fractional offsets $\alpha \in [0, 0.95]$ (`reports/m3_4_interpolation_comparison.json`):

| Interpolator | Worst-Case Peak $\|H\|$ | Worst-Case Atten @ 8 kHz | Worst-Case Atten @ 12 kHz | Worst-Case Atten @ 16 kHz | Worst-Case Group Delay Err (< 10 kHz) |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `integer` | `1.000000` | `0.0000 dB` | `0.0000 dB` | `0.0000 dB` | `0.50000 smp` |
| `linear` | `1.000000` | `-1.2494 dB` | `-3.0103 dB` | `-6.0206 dB` | `0.09623 smp` |
| `cubic` (Catmull-Rom) | `1.000000` | `-0.2263 dB` | `-1.0721 dB` | `-3.2545 dB` | `0.09623 smp` |
| `allpassExperimental` (1st-order Thiran) | `1.000000` | `0.0000 dB` | `0.0000 dB` | `0.0000 dB` | `0.19247 smp` |

---

## 3. Cumulative Impact Inside a Modulated FDN-4 Feedback Tank

Because an FDN recirculates audio through the delay interpolator tens to hundreds of times per second, per-pass high-frequency attenuation accumulates exponentially into shorter HF RT60. Tested on a broadband `2.20 s` FDN-4 Hadamard tank (`modDepthMs = 0.45 ms`, `modRateHz = 0.50 Hz`, `reports/m3_4_interpolation_comparison.json`):

| Interpolator | Broadband T30 (s) | 8 kHz T30 (s) | 8 kHz RT60 Delta vs Static | Spectral Persistence (dB) | Non-Finite |
| :--- | ---: | ---: | ---: | ---: | :---: |
| Static Reference (`0 ms`) | `2.198` | `2.208` | `0.00%` | `8.92` | `0` |
| `integer` (stepped) | `2.198` | `2.208` | `+0.44%` | `8.71` | `0` |
| `linear` (2-pt) | `1.937` | `1.119` | **`-49.09%`** | `12.76` | `0` |
| `cubic` (Catmull-Rom 4-pt) | `2.071` | `1.842` | **`-16.23%`** | `8.38` | `0` |
| `allpassExperimental` (Thiran) | `2.213` | `2.205` | `+0.29%` | `8.28` | `0` |

**Critical Policy**: Linear interpolation causes nearly a 50% collapse in 8 kHz RT60 inside a short-delay FDN-4. Cubic Catmull-Rom cuts this loss by more than 3× while remaining stateless, smooth, and strictly bounded. Candles **never** compensates interpolation HF loss by injecting expansive loop gains $> 1$.

---

## 4. Experimental 1st-Order Thiran All-Pass Study (`ALLPASS_FRACTIONAL_DELAY_EXPERIMENTAL`)

The 1st-order Thiran all-pass splits $d = d_{\text{int}} + \delta$ with $\delta \in [0.18, 1.18)$ so pole $\eta = (1-\delta)/(1+\delta) \in (-0.0826, 0.6949]$, executing:

$$y[n] = \eta \cdot (x[n - d_{\text{int}}] - y[n-1]) + x[n - d_{\text{int}} - 1]$$

Measured in `reports/m3_4_allpass_fractional_delay_study.json`:
- **Static LTI Magnitude Deviation**: `0.000000 dB` (exact unit magnitude when stationary).
- **Discontinuous Delay Jump (`12.15 -> 12.85` smp on 1 kHz sine)**: Max sample delta `0.13423` (Thiran) vs `0.13067` (Cubic).
- **Aggressive LTV Modulation Energy Ratio (`3 kHz` sine, `3.0 smp @ 6 Hz`)**:
  - `thiranOutOverInEnergyRatio = 1.000260` (**$> 1.0$ — empirically non-passive under rapid LTV modulation!**)
  - `cubicOutOverInEnergyRatio = 0.999540` ($< 1.0$).
- **Freeze Policy Enforcement**: Attempting to enable lossless Freeze on a modulated Thiran FDN is strictly rejected (`applied: false`, `policyAction: REJECTED`, `MODULATED_FREEZE_REJECTED`).

Consequently, `allpassExperimental` is strictly opt-in, carries an explicit amber warning banner in the UI, is excluded from all production presets, and cannot enter lossless Freeze while modulated.

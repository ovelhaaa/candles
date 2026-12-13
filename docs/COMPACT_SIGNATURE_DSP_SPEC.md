# Candles M3.4 — Compact Signature DSP Specification (v1.1 — Modulated)

## 1. Architectural Overview

The **Compact Signature** algorithm is a true-stereo causal reverberator engineered to fit within `<= 32 KiB` of delay RAM at `48 kHz` (`Float32` storage) while delivering dense early diffusion, calibrated three-band frequency-dependent decay, and smooth, pitch-safe time-varying tail modulation.

```
Stereo In (L, R)
  │
  ▼
[3-Stage Stereo Input DiffuserBank]  (all-pass stages, g = 0.62, ~4.5 KiB)
  │
  ▼
[4-Line True Stereo FDN (`stereoFdn`)]
  ├── Injection B: Dual-Column Orthogonal 4×2
  ├── Delay Storage: 4× Mono Float32 circular buffers (~13.8 KiB incl. headroom & guard)
  │     Nominal lengths m_0: [467, 661, 947, 1327] samples @ 48 kHz (9.73–27.65 ms)
  ├── Fractional Delay Reader: 4-pt Causal Catmull-Rom Cubic (d >= 2.0 smp)
  │     Modulator: 4096-pt LUT Multi-Rate Sine (Organic) OR C1 Smoothstep Random (Drift)
  │     Excursion: 0.35–0.45 ms @ 0.38–0.48 Hz, Quadrature / Independent Seeded
  │     Analytical Peak Pitch: 1.61–2.28 cents (SUBTLE_INVISIBLE)
  ├── Per-Line Absorption H_i(z): 3-Band First-Order Shelving (LF 240 Hz, HF 3200 Hz)
  │     Calibrated strictly from nominal m_0 (immune to headroom/buffer size!)
  ├── Post-Absorption Extraction Tap (`POST_ABSORPTION_TAP`): Orthogonal C (2×4)
  └── Feedback Matrix A: Fast Walsh-Hadamard 4×4 (8 add/sub + 4×0.5 scale, sigma_max = 1.0)
  │
  ▼
[2-Stage Stereo Output DiffuserBank]  (all-pass stages, g = 0.55, ~3.2 KiB)
  │
  ▼
Stereo Out (L, R)
```

---

## 2. Exact Memory Budget Breakdown (`48 kHz`, `Float32` Delay Storage)

| Subsystem | Delay Buffer RAM | State / Aux RAM | Notes |
| :--- | ---: | ---: | :--- |
| Input Diffuser (3 stages stereo) + Output Diffuser (2 stages stereo) | `~7.75 KiB` | `~0.46 KiB` | Compact prime-oriented all-pass chain |
| FDN-4 Tank Nominal Delays (`3,402` mono samples) | `13.29 KiB` | — | Mono internal storage (50% savings vs stereo lines) |
| FDN-4 Modulation Headroom + Cubic Guard (`~124` samples) | `0.48 KiB` | `0.16–0.30 KiB` | Exact `2 * ceil(a_i) + 5` guard per line |
| 3-Band First-Order Shelves + Matrix / Smoother / Telemetry | — | `~2.7 KiB` | Float64 filter & phase states |
| **Total Headless CausalExecutor Footprint (`Compact Signature Organic`)** | **`21.52 KiB`** | **`3.40 KiB`** | **Total TypedArray RAM: `24.92 KiB` (`<= 32 KiB` target)** |

---

## 3. Exact Per-Sample Arithmetic Budget (FDN-4 Tank Core)

| Stage | Operations per Stereo Sample | Transcendentals |
| :--- | :--- | :---: |
| Fast Walsh-Hadamard `4×4` + `B`/`C` I/O | `~20` add/sub, `~12` mul | `0` |
| 3-Band First-Order Shelf Absorption (4 lines) | `~24` add/sub, `~28` mul | `0` |
| Multi-Rate LUT Sine Modulator (4 lines) | `16` add/sub, `12` mul | `0` |
| Catmull-Rom Cubic Interpolator (4 lines) | `36` add/sub, `28` mul | `0` |
| **Total Modulation Addition (4/4 lines)** | **`92 FLOPs/sample`** (`46` for selective 2-line) | **`0`** |

---

## 4. Safety, Causality & Freeze Invariants

1. **Strict Causality**: Every delay tap enforces $d_i[n] \ge 2.0$ samples (`cubic`) or $d_i[n] \ge 1.0$ (`linear`), reading strictly before writing to `buf[ptr]`.
2. **Passivity**: $\sigma_{\max}(A) = 1.0$ (exact orthogonal Hadamard), $|H_i(e^{j\omega})| \le 1.0$ verified analytically via exact SOS peak formula (`M3.4.0-A`), zero expansive compensation gains.
3. **Freeze Policy**: `STATIC_SAFE_FREEZE` — engaging Freeze smoothly ramps modulation depth to `0` and locks static integer reads before applying unity loop gain.
4. **Precision Policy**: `Float32` circular delay buffers (`163.26 dB` cubic interpolation SNR vs Float64) + `Float64` (or `uint32_t` Q32 on FP32 MCUs) phase accumulators and shelf states.
5. **Qualification Status**: Headless DSP, 60 s limiter-OFF stress, and Chromium AudioWorklet verified (`0` faults); human listening remains `LISTENING_QUALIFICATION_PENDING`.

# Candles M3.4 — Deterministic Modulation Generators & Oscillator Qualification

## 1. Zero-Trigonometry Audio-Loop Architecture

Calling `Math.sin` / `Math.cos` per delay line per sample inside an audio worklet or embedded MCU loop introduces unnecessary CPU cost and cross-platform transcendental discrepancies. Candles M3.4 implements a **4096-point linearly interpolated Sine LUT** (`src/dsp/modulation/oscillators.ts`) driven by a **Float64 normalized phase accumulator** $p \in [0, 1)$:

- `trigonometricCallsInAudioLoop = 0` across all runtime modes (`none`, `sine`, `multiRateSine`, `smoothRandom`).
- Table size: `4097` Float64 entries (`32.01 KiB` shared read-only static table — zero per-instance duplication; in C++ MCU targets, a 1024-pt or 2048-pt `const float` table in flash costs `4–8 KiB` ROM and `0 B` RAM).
- Wrap-free phase advance: `p += inc; if (p >= 1.0) p -= 1.0;` avoids unbounded angle growth.

---

## 2. Long-Duration Oscillator Drift Qualification (60 Seconds = 2,880,000 Samples @ 48 kHz)

We qualified three oscillator implementations across 5 rates (`0.05, 0.35, 0.67, 1.5, 4.0 Hz`) over `2,880,000` samples (`reports/m3_4_oscillator_qualification.json`):

| Rate (Hz) | LUT 4096 Max Err vs `Math.sin` | LUT Final Amp Err | LUT Phase Drift (rad) | Coupled-Form Float64 Final Radius Err | Coupled-Form Float32 Peak (200k smp) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| `0.05` | `2.941e-7` | `1.45e-13` | `2.41e-10` | `1.40e-14` | `0.965934` |
| `0.35` | `2.941e-7` | `5.02e-9` | `2.60e-10` | `6.33e-15` | `1.000000` |
| `0.67` | `2.941e-7` | `1.31e-8` | `3.76e-10` | `1.29e-5` | `1.000003` |
| `1.50` | `2.941e-7` | `2.16e-13` | `2.85e-10` | `2.44e-15` | `1.000001` |
| `4.00` | `2.940e-7` | `1.08e-13` | `1.41e-10` | `7.33e-15` | `1.000000` |

### Engineering Conclusions
1. **LUT 4096 + Float64 Phase (Production Default)**: Maximum error vs IEEE-754 `Math.sin` is strictly `< 3.0e-7` (`-130.6 dB`), with essentially zero amplitude drift and `< 4e-10 rad` phase drift over 60 seconds.
2. **Coupled-Form Float32 (Rejected for Runtime)**: At low frequencies (`0.05 Hz`, small $\Delta\theta$), Float32 quantization loses precision in $\cos(\Delta\theta) \approx 1$, causing measurable amplitude shrinkage (`0.9659` after only `200k` samples) or slight growth (`1.000003`) without periodic renormalization. It is retained strictly as an analytical benchmark reference.
3. **Embedded MCU Portability**: On single-precision FP32 MCUs (ESP32-S3, RP2350), a `uint32_t` Q32 phase accumulator with a flash LUT provides exact zero-drift phase wrapping identical in spirit to our Float64 phase accumulator.

---

## 3. Phase Distribution & Multi-Rate Dispersion

To prevent coherent stereo pumping or synchronized pitch swoops across FDN lines, `src/dsp/modulation/phaseDistribution.ts` provides deterministic per-line phase and rate generators:

- **Phase Modes (`MODULATION_PHASE_MODE_NAMES`)**:
  - `quadrature`: Balanced $90^\circ$ spacing (`[0, 0.25, 0.5, 0.75]` for $N=4$), minimizing net sum of delay excursions $\sum_i \Delta m_i(t) \approx 0$.
  - `uniformSpread`: Uniform $i/N$ phase offset across all lines.
  - `alternating`: Opposing `0` / `0.5` phase pairs (`[0, 0.5, 0, 0.5]`).
  - `independentSeeded`: Deterministic Mulberry32-derived initial phases from `modSeed`.
  - `rateSpread`: Golden-ratio / staggered offsets paired with dispersed rates.
  - `custom`: Explicit per-line initial phase vector.
- **Multi-Rate Dispersion (`multiRateSine`)**: Spreads per-line rates asymmetrically around `modRateHz` using incommensurate ratios scaled by `modRateSpread` $\in [0, 0.85]$ so delay lines never re-align periodically over short listening windows.

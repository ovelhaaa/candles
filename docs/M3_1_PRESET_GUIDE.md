# M3.1 — Diffusion Lab Experimental Preset Guide

## 1. Strict Separation from Historical Presets

The seven M3.1 presets live in a dedicated module (`/src/config/diffusionPresets.ts`, collection `diffusion_lab_m3_1`) and are exposed in their own **`Diffusion Lab`** tab inside the Presets & Projects drawer (`data-testid="presets-tab-diffusion-lab"`).

- `/src/config/presets.ts` (the 9 classic presets) is **completely untouched**, preserving `9/9 bit_exact` parity on both Legacy (`m1_3_1`) and Causal (`m2_3_causal`) frozen baselines.
- Every Diffusion Lab preset is tagged `experimental: true`, `temporalSemantics: 'causal_topological_v1'`, and `listeningQualificationStatus: 'LISTENING_QUALIFICATION_PENDING'`.
- Loading any Diffusion Lab preset automatically activates the `causal_topological_v1` AudioWorklet engine.

---

## 2. Measured Qualification Matrix (48 kHz, Limiter OFF)

All metrics below are directly measured by `scripts/generate-m3-1-reports.ts` (`reports/m3_1_presets_matrix.json`) and verified stable over 30 seconds continuous limiter-OFF excitation in `tests/diffusion/stability.test.ts`:

| Preset | Class | Faults | $T_{30}$ (s) | Guarded Mix (ms) | NED 100 ms | Mean Late NED | Late IACC | Mono Drop (dB) | Delay RAM (Flex) | Delay RAM (Compact) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Diffusion Reference** | LTI | 0 | 0.326 | N/A | 0.3847 | 0.6404 | 1.0000 | 0.000 | 14,112 B | 14,112 B |
| **Dense Compact** | LTI | 0 | 0.247 | **22.5** | 0.8931 | 1.0039 | 0.0894 | -2.973 | 13,384 B | 13,384 B |
| **Nested Atmosphere** | LTI | 0 | 3.248 | 257.5 | 0.0570 | 0.8694 | 0.7459 | -0.306 | 60,360 B | 41,928 B |
| **Organic Diffusion** | LTV | 0 | 0.722 | N/A | 0.2581 | 0.7742 | 0.0880 | -2.736 | 67,256 B | 34,712 B |
| **Stereo Bloom** | LTI | 0 | 0.382 | **22.5** | 0.8474 | 0.9974 | **0.0488** | -2.884 | 30,888 B | 30,888 B |
| **FDN-4 Diffusion Lab** | LTI | 0 | 1.254 | **60.0** | 0.8767 | 0.9983 | 0.0822 | -2.899 | 161,616 B | 87,888 B |
| **Memory-Constrained Reverb** | LTI | 0 | **2.844** | **65.0** | 0.5588 | **0.9912** | 0.0961 | -1.752 | **51,448 B** | **33,016 B** |

*(Block scratch overhead for 128-sample processing is `5,120 B` across all presets.)*

---

## 3. Preset Descriptions & Design Intent

1. **Diffusion Reference** (`m31-diffusion-reference`): Clean 4-stage prime-oriented `diffuserBank` LTI reference baseline (`periodicityIndex = 0.00017`, exact flat all-pass response).
2. **Dense Compact** (`m31-dense-compact`): 6-stage prime-oriented stereo diffuser achieving `22.5 ms` guarded mixing time and `meanLateNed = 1.0039` in just `13.07 KiB` (`<= 32 KiB` target).
3. **Nested Atmosphere** (`m31-nested-atmosphere`): Gardner-inspired 2-level + 3-level strictly causal `nestedAllpass` chain feeding a damped stereo feedback tank (`T30 = 3.25 s`).
4. **Organic Diffusion** (`m31-organic-diffusion`): Quadrature-modulated `modAllpass` LTV diffusion chain suppressing stationary metallic resonance (`lateIacc = 0.0880`).
5. **Stereo Bloom** (`m31-stereo-bloom`): Two decorrelated `diffuserBank` cascades interleaved with orthogonal `stereoRotate` Givens stages (`22.5 ms` mixing time, `lateIacc = 0.0488`, mono-safe `-2.88 dB`).
6. **FDN-4 Diffusion Lab** (`m31-fdn4-diffusion-lab`): 4x4 Hadamard FDN with prime delays `[31.3, 38.9, 46.7, 55.7] ms`, 4-stage causal input `diffuserBank`, and 2-level nested stereo output bloom (`60.0 ms` guarded mixing time, `meanLateNed = 0.9983`).
7. **Memory-Constrained Reverb** (`m31-memory-constrained-reverb`): Full reverberant tail (`T30 = 2.844 s`, `65.0 ms` guarded mixing time, `meanLateNed = 0.9912`) engineered to stay strictly **`<= 64 KiB` (`65,536 B`)** at `48 kHz`:
   - `flexible` delay RAM: **`51,448 B` (`50.24 KiB`)**; total typed arrays **`52,887 B` (`51.65 KiB`)**; including 128-sample scratch: **`58,007 B` (`56.65 KiB`)** — still strictly under 64 KiB.
   - `compact` delay RAM: **`33,016 B` (`32.24 KiB`)**.
   - Verified live in headless Chromium AudioWorklet (`reports/m3_1_browser_qualification.json`: `ACTIVE`, `observedPeak = 0.515667`, `0` faults).

---

## 4. Subjective Listening Status

All seven presets carry status **`LISTENING_QUALIFICATION_PENDING`** until human blind A/B listening sessions are completed per `/docs/M3_1_LISTENING_GUIDE.md`.

# CANDLES — M3.4 Results & Release Qualification

**Milestone:** M3.4 — Advanced Modulation & Fractional Delay Design  
**Overall Qualification Status:** `PASS` (9 / 9 automated qualification gates passed)  
**Listening Qualification Status:** `LISTENING_QUALIFICATION_PENDING` (human auditioning not yet conducted; see `docs/M3_4_LISTENING_GUIDE.md`)  
**Provenance:** `gitMetadataAvailable: false`, `commitSha: "unavailable_no_git_in_sandbox"`, `branch: null`, `sampleRate: 48000 Hz`

---

## 1. Executive Summary

Milestone M3.4 delivers a strictly causal, memory-bounded, zero-allocation linear time-varying (LTV) modulation and fractional-delay subsystem for Candles, resolves all seven M3.3 audit findings (`M3.4.0-A` through `M3.4.0-G`), refines the `< 32 KiB` Compact Signature architecture with time-varying modal decorrelation, integrates a Web Worker–backed **Modulation Designer** into the UI, and preserves 100% bit-exact parity across all 31 prior presets and all 18 frozen golden baselines.

### Release Qualification Gates (`reports/m3_4_release_qualification.json`)

| Gate | Status | Evidence |
| --- | --- | --- |
| `m3_3_audit_fixes_a_to_g` | **PASS** | 7 / 7 audit checks verified (`reports/m3_4_m3_3_audit_fixes.json`) |
| `static_zero_ram_bit_exact_parity` | **PASS** | `15,853 B` static === `15,853 B` `modDepthMs=0`, `0 B` delta (`reports/m3_4_memory_footprint.json`) |
| `prior_31_presets_preserved` | **PASS** | 9 Classic + 7 Diffusion + 7 Stereo FDN + 8 Absorption presets untouched |
| `new_7_mod_lab_presets_causal_ltv` | **PASS** | 7 / 7 compiled as `causal_topological_v1` & classified `LTV` (`reports/m3_4_preset_metrics.json`) |
| `legacy_golden_baselines_9_of_9` | **PASS** | 9 / 9 legacy golden baselines bit-exact |
| `causal_golden_baselines_9_of_9` | **PASS** | 9 / 9 causal golden baselines bit-exact |
| `limiter_off_stability_stress_up_to_60s` | **PASS** | 6 / 6 limiter-OFF stress tests up to 60 s, `0` non-finite samples (`reports/m3_4_stability_stress.json`) |
| `all_19_reports_present` | **PASS** | 19 / 19 structured JSON reports generated under `reports/m3_4_*.json` |
| `live_browser_chromium_qualification` | **PASS** | Minified Vite production build verified on `/` and `/candles/` (`reports/m3_4_browser_qualification.json`) |

---

## 2. M3.3 Audit Remediation (`M3.4.0-A..G`)

All seven audit items were closed and verified in `reports/m3_4_m3_3_audit_fixes.json`:

- **A — Exact SOS Peak & Expansive Matrix Guard:** Replaced coarse gain estimates with exact SOS peak evaluation and matrix singular-value upper bound (`sigma_max_UB = 1.1200` on an expansive 4×4 matrix flagged `isGuaranteedPassive: false`).
- **B — O(1) Runtime Parameter Guard:** Out-of-bounds parameter updates (`rt60Sec = 20.0`, bound `1.11560 >= 1.0`) are rejected cleanly (`policyAction: REJECTED`) with `0` allocations during audio processing.
- **C — Explicit Extraction Tap Semantics:** Post-absorption extraction tap explicitly exposed as `extractionTapPosition: "POST_ABSORPTION_TAP"`.
- **D — Distributed Energy Flow Resynchronization:** Multi-line FDN energy flow resynchronization verified across all 4 delay lines.
- **E — Band-Retention Calibration:** Multi-band RT60 calibration verified as `CALIBRATED` with `lostBandsHz: []` across `[125..8000 Hz]`.
- **F — Adaptive Capture Partial Flags:** Explicit `mixingPartial` and `colorationPartial` diagnostic flags surfaced when capture windows are shorter than full convergence.
- **G — Zero-Byte Static Parity:** Disabling modulation (`modDepthMs = 0`) allocates `0` extra bytes and executes bit-identically to the M3.3 static FDN path.

---

## 3. Core Technical Findings (Measured)

### 3.1 Fractional Delay Interpolation & Thiran All-Pass Study
From `reports/m3_4_interpolation_comparison.json` and `reports/m3_4_allpass_fractional_delay_study.json`:

| Interpolator | Static Worst-Case @ 8 / 12 / 16 kHz | Modulated FDN-4 8 kHz T30 vs Static (`2.208 s`) | Aggressive LTV Energy Ratio (`3 kHz`, `3 smp @ 6 Hz`) | Freeze Policy |
| --- | --- | --- | --- | --- |
| `linear` | `-1.2494` / `-3.0103` / `-6.0206 dB` | `1.119 s` (`-49.09%`) | Passive (`< 1.0`) | `STATIC_SAFE_FREEZE` |
| `cubic` (Catmull-Rom, `d >= 2.0`) | `-0.2263` / `-1.0721` / `-3.2545 dB` | `1.842 s` (`-16.23%`) | `0.99954 < 1.0` | `STATIC_SAFE_FREEZE` |
| `allpassExperimental` (Thiran 1st-order) | `0.0000` / `0.0000` / `0.0000 dB` | `2.205 s` (`+0.29%`) | **`1.00026 > 1.0` (non-passive!)** | **`MODULATED_FREEZE_REJECTED`** |

**Conclusion:** Causal Catmull-Rom `cubic` interpolation is the recommended default for modulated FDNs: it prevents the severe `-49.09%` high-frequency decay collapse of `linear` while avoiding the empirically demonstrated time-varying energy injection (`1.00026 > 1.0`) of modulated Thiran all-pass filters. `allpassExperimental` remains strictly opt-in and tagged `ALLPASS_FRACTIONAL_DELAY_EXPERIMENTAL`.

### 3.2 Zero-Trig Oscillator & Deterministic SmoothRandom
From `reports/m3_4_oscillator_qualification.json` and `reports/m3_4_smooth_random_comparison.json`:

- **4096-pt Sine LUT + Float64 Phase Accumulator (60 s / `2,880,000` samples @ 48 kHz, `0.05–4.0 Hz`):**
  - Max absolute error vs. `Math.sin`: `2.94e-7`
  - Final amplitude error: `<= 1.31e-8`
  - Phase drift: `< 3.8e-10 rad`
  - Trigonometric calls in audio loop: **`0`**
  - By contrast, a Float32 coupled-form resonator drifted to amplitude `0.965934` at `0.05 Hz` over `200,000` samples and was rejected.
- **Deterministic SmoothRandom (zero `Math.random()`):**
  - Strictly bounded in `[-1, 1]` with deterministic seed replay.
  - Energy above `10 Hz` (zipper-noise suppression): `-46.81 dB` (`cubicHermite`), `-46.52 dB` (`raisedCosine`), `-46.48 dB` (`smoothstep`), vs. `-45.34 dB` (`linear`).

### 3.3 Delay-Length Collision & Perturbation Study
From `reports/m3_4_delay_length_experiments.json`:

- Pathological harmonic delays `[500, 1000, 1500, 2000]` exhibit `echoCollisionIndex = 0.6667` and `coprimePairRatio = 0.0`, whereas prime-distributed lengths `[467, 631, 919, 1361]` achieve `0.0000` collision and `1.0` coprime ratio.
- Among equal-memory FDN-4 vectors, `baseline-m33` `[467, 661, 947, 1327]` ranked highest overall (`score = 0.5340`, modulated periodicity `0.2712`), followed closely by `sqrt-prime-dispersion` `[509, 743, 947, 1201]` (`score = 0.5317`, lowest modulated periodicity `0.2349`).

### 3.4 Compact Signature Refinement (`<= 32 KiB` Delay RAM)
Tank-core comparison (`reports/m3_4_compact_signature_refinement.json`, FDN-4 Hadamard mono-line):

| Variant | Delay RAM | Total RAM | Mod Overhead | FLOPs/smp | Periodicity | Peak Pitch | Pitch Regime | Mean Excess Sideband |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `m33_static_baseline` (LTI) | `13.41 KiB` | `15.48 KiB` | `0 B` | `0` | `0.4658` | `0.00 ¢` | `STATIC` | `0.00 dB` |
| `m34_compact_organic` (Cubic · Sine) | `13.77 KiB` | `16.27 KiB` | `+528 B` | `92` | **`0.2988` (-35.8%)** | `2.28 ¢` | `SUBTLE_INVISIBLE` | `+13.56 dB` |
| `m34_compact_drift` (Cubic · SmoothRandom) | `13.84 KiB` | `16.33 KiB` | `+736 B` | `100` | `0.3587` (-23.0%) | `1.61 ¢` | `SUBTLE_INVISIBLE` | **`-1.43 dB`** |
| `m34_compact_eco` (Linear · Sine) | `13.74 KiB` | `16.24 KiB` | `+496 B` | `40` | `0.3397` (-27.1%) | `1.93 ¢` | `SUBTLE_INVISIBLE` | `+8.91 dB` |
| `m34_compact_selective_2line` (Cubic · 2 lines) | `13.63 KiB` | `16.13 KiB` | `+384 B` | `46` | **`0.2884` (-38.1%)** | `2.79 ¢` | `SUBTLE_INVISIBLE` | `+8.21 dB` |

Full end-to-end M3.4 **Mod Lab** presets (`reports/m3_4_preset_metrics.json`, all `LISTENING_QUALIFICATION_PENDING`, `0` non-finite samples):

| Preset ID | Delay RAM | Total RAM | Broadband T30 | Mixing Time | Periodicity | Persistence | Stereo Corr | Worst Mono Drop |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `m34-compact-signature-organic` | `21.52 KiB` | `24.92 KiB` | `2.275 ± 0.016 s` | `167.1 ms` | `0.290` | `11.91 dB` | `-0.031` | `-3.52 dB` |
| `m34-compact-signature-drift` | `21.59 KiB` | `24.99 KiB` | `2.268 ± 0.025 s` | `240.0 ms` | `0.379` | `11.34 dB` | `-0.164` | `-4.00 dB` |
| `m34-compact-signature-eco` | `21.38 KiB` | `24.78 KiB` | `2.381 ± 0.028 s` | `162.9 ms` | `0.308` | `17.08 dB` | `-0.035` | `-3.61 dB` |
| `m34-living-velvet` | `26.14 KiB` | `29.09 KiB` | `1.984 ± 0.007 s` | `200.0 ms` | `0.159` | `10.78 dB` | `-0.057` | `-3.59 dB` |
| `m34-slow-bloom` | `36.41 KiB` | `39.36 KiB` | `3.140 ± 0.018 s` | `246.7 ms` | `0.219` | `11.24 dB` | `-0.015` | `-3.34 dB` |
| `m34-dark-drift` | `28.96 KiB` | `31.91 KiB` | `3.065 ± 0.014 s` | `318.8 ms` | `0.238` | `17.18 dB` | `-0.164` | `-4.23 dB` |
| `m34-modulation-lab` | `17.66 KiB` | `20.16 KiB` | `1.886 ± 0.002 s` | `162.9 ms` | `0.204` | `8.24 dB` | `-0.033` | `-3.36 dB` |

---

## 4. Performance, Float32 Precision & Stability

### Host V8 Benchmark (`reports/m3_4_performance_benchmark.json`)
Measured over `4.0 s` stereo (`192,000` frames @ `48 kHz`, 128-sample blocks, `0` allocations, `0` trig calls in audio loop). *Note: These are host Node.js/V8 measurements and are never extrapolated to embedded MCU cycle counts.*

| Configuration | Wall Time | Realtime Factor | ns / Stereo Sample | Analytical Mod FLOPs/smp |
| --- | --- | --- | --- | --- |
| `fdn4_static` | `106.24 ms` | `37.65×` | `553.3 ns` | `0` |
| `fdn4_mod_linear_sine` | `217.06 ms` | `18.43×` | `1130.5 ns` | `40` |
| `fdn4_mod_cubic_sine` | `171.39 ms` | `23.34×` | `892.7 ns` | `92` |
| `fdn4_mod_cubic_smooth` | `166.35 ms` | `24.05×` | `866.4 ns` | `100` |
| `fdn4_mod_allpass_exp` | `193.97 ms` | `20.62×` | `1010.2 ns` | `40` |
| `fdn8_static` | `181.63 ms` | `22.02×` | `946.0 ns` | `0` |
| `fdn8_mod_cubic_sine` | `291.49 ms` | `13.72×` | `1518.2 ns` | `184` |
| `fdn8_mod_cubic_smooth` | `265.01 ms` | `15.09×` | `1380.3 ns` | `200` |

### Float32 Precision & Limiter-OFF Stress
- **Float32 Precision Audit (`reports/m3_4_float32_precision_audit.json`):** Float32 delay buffer storage with cubic interpolation matches Float64 reference with `rmsError = 6.87e-9` (`163.26 dB` SNR), `0` subnormals, and `0` non-finite samples.
- **Limiter-OFF Stability Stress (`reports/m3_4_stability_stress.json`):** 6 / 6 stress scenarios (5 s impulse, 15 s noise, 30 s antiphase, 60 s sine, 30 s FDN-8 noise, 15 s creative 2.2 ms @ 1.2 Hz) passed with `0` non-finite samples and bounded output energy.

---

## 5. Verification, Tests & Live Chromium Qualification

- **Modulation Test Suite (`npm run test:modulation`):** 15 / 15 tests passing across 5 suites under `tests/modulation/`.
- **Full Regression Suite:** `test:absorption`, `test:fdn`, `test:diffusion`, `test:compiler`, `test:executor`, `test:integration`, and `npm test` all exit `0` with zero regressions.
- **Live Chromium Verification (`reports/m3_4_browser_qualification.json`):** Verified on the minified Vite production build across both `/` and `/candles/` base paths (`m31BrowserOk`, `m32BrowserOk`, `m33BrowserOk`, `m34BrowserOk` all `true`):
  - All 7 Mod Lab presets render with explicit `LISTENING_QUALIFICATION_PENDING` status.
  - 3 live AudioWorklet audio sessions verified with `0` audio faults.
  - `Modulation Designer` tab verified for `THEORETICAL PREVIEW` trajectory SVG, `ALLPASS_FRACTIONAL_DELAY_EXPERIMENTAL` warning banner, Web Worker LTV Analysis (`3484.9 ms`), Web Worker 12-point Pareto sweep (`13022.9 ms`, 5 Pareto-optimal solutions), and explicit Apply-to-Canvas action.
  - Visual screenshots captured and inspected in `reports/screenshots/m3-4-*.png`.

---

## 6. Known Limitations & Next Steps

1. **Human Listening Qualification Pending:** All M3.4 presets carry `LISTENING_QUALIFICATION_PENDING` until the blind/A-B protocol in `docs/M3_4_LISTENING_GUIDE.md` is executed by human listeners.
2. **No Git Metadata in Sandbox:** Because `.git` is absent in the build sandbox, provenance records `gitMetadataAvailable: false` and `commitSha: "unavailable_no_git_in_sandbox"`. CI runs in the GitHub repository will populate real commit SHAs automatically.
3. **Next Milestones:** See `docs/M3_5_COMPACT_REVERB_ARCHITECTURES_PLAN.md` for ultra-compact (`<= 32 KiB` and `<= 16 KiB`) topology exploration and `docs/COMPACT_SIGNATURE_CPP_PROTOTYPE_PLAN.md` for the zero-allocation C++17/C++20 embedded prototype plan.

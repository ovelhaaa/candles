# Candles M3.5 — Compact Reverb Architectures & Reference DSP Qualification Results

**Milestone:** M3.5 — Compact Reverb Architectures & Reference DSP Qualification  
**Technical Qualification Status:** `PASS` (all 10 technical gates verified — zero hardcoded PASS fallbacks)  
**Human Listening Qualification Status:** `LISTENING_QUALIFICATION_PENDING` (8 controlled sessions prepared & verified fault-free; human listening not performed in automated environment)  
**C++ Prototype Status:** `CPP_PROTOTYPE_PENDING`  
**Git Provenance:** `unavailable_no_git_in_sandbox` (no `.git` directory in build sandbox; explicitly recorded rather than fabricated)

---

## 1. Executive Summary

Milestone M3.5 transitions Candles from building acoustic instrumentation to authoring, qualifying, and freezing complete, low-memory algorithmic reverberator families ready for human listening qualification and future C++ / embedded porting.

Key verified outcomes:
- **Phase A Foundation Integrity Fixes (`M3.5.0-A..I`):** 9/9 verified `PASS` in `reports/m3_5_foundation_fixes.json`. Eliminated the M3.4 hardcoded `? 'PASS' : 'PASS'` gate fallback, auto-generated `docs/COMPACT_SIGNATURE_DSP_SPEC.md` directly from compiled Graph IR (`PRE_ABSORPTION_TAP`), separated LTI proofs from LTV empirical qualification, tightened Freeze eligibility to `1e-6` (`LOSSLESS_UNITARY` vs `CONTRACTIVE_DISSIPATIVE`), separated `TANK_REFERENCE` from `FULL_PRESET_REFERENCE`, enforced limiter-OFF zero-recovery stability, replaced subjective pitch labels with `LOW_ESTIMATED_PITCH_DEVIATION`, explicitly accounted for the `32,776 B` shared JS Float64 sine LUT, and hashed all 38 historical presets.
- **Candles Signature Series (`signature_series_m3_5`):** 12 new causal-only candidates across 4 families (**Signature** [6], **Signature Micro** [2], **Velvet** [2], **Horizon** [2]), bringing total platform presets to **50** without touching any of the 38 historical presets.
- **Primary Frozen Reference Candidate (`sig-v1-selective@1.0.0`):** Exact M3.3 Compact Signature topology (3-stage input diffuser + FDN-4 Hadamard mono-line + 3-band 1st-order shelf + 2-stage output diffuser) with selective cubic modulation on the 2 longest delay lines (`0.45 ms @ 0.42 Hz`). Delay RAM is **`21,936 B` (`21.42 KiB`)** (+208 B over static), periodicity index drops **-57.9%** (`0.3870 -> 0.1631`), both standard and guarded mixing time converge to **`27.5 ms`**, late stereo correlation is **`-0.0028`**, and Float32 core parity achieves **`119.86 dB` SNR** (`maxAbsError = 4.7684e-7`).
- **Frozen Reference DSP Package (`reference/signature/v1/`):** Complete self-contained package (`effectiveConfigDigest = bb0f1a9a3a8724065bc307e5884b57d9`) with 14 golden fixtures (`F01..F14`), internal FDN state checkpoints on `F04`, Float32 parity checks, and automated round-trip validation (`PASS`).
- **Zero Regression Across History:** **9/9** frozen legacy baselines (`m1_3_1`) bit-exact, **9/9** frozen causal baselines (`m2_3_causal`) bit-exact, **38/38** historical presets canonically hashed and untouched, and all unit/integration test suites (`test:m3-5`, `test:modulation`, `test:absorption`, `test:fdn`, `test:diffusion`) passed with 0 failures.
- **Live Chromium Production Qualification:** Passed across M2.3, M3.1, M3.2, M3.3, M3.4, and M3.5 on minified Vite production build serving both `/` and `/candles/` (`reports/m3_5_browser_qualification.json`).

---

## 2. Master Technical Gate Matrix (`reports/m3_5_release_qualification.json`)

| Gate | Status | Verified Detail |
|---|---|---|
| `foundation_integrity_m3_5_0_a_to_i` | `PASS` | All 9 Phase-A integrity fixes verified against live runtime & negative gate tests |
| `legacy_golden_baselines_9_of_9` | `PASS` | 9/9 bit-exact (`reports/baselines/m1_3_1`), 0 failures |
| `causal_golden_baselines_9_of_9` | `PASS` | 9/9 bit-exact (`reports/baselines/m2_3_causal`), 0 failures |
| `historical_38_presets_canonical_hashes` | `PASS` | 38/38 historical presets hashed and untouched |
| `reference_dsp_package_and_14_fixtures` | `PASS` | Round-trip `passed=true`, 14/14 fixtures, Float32 `maxAbsError = 4.7684e-7` |
| `parameter_extremes_and_blocksize_independence` | `PASS` | Block sizes `1, 16, 32, 64, 128, 256` bit-exact (`0` diff); 10/10 extremes passed |
| `extended_stability_limiter_off_zero_recovery` | `PASS` | 7/7 extended dynamic + 60 s freeze stress cases passed (`0` faults, `0` recoveries) |
| `memory_budgets_micro_signature_velvet_horizon` | `PASS` | Micro <=16K & <=8K, Signature <=24K, Velvet <=32K & <=64K, Horizon Freeze verified |
| `multi_rate_multi_block_benchmarks` | `PASS` | 44.1 / 48 / 96 kHz x 32..256 frames all realtime factor > 1.0x with 0 faults |
| `chromium_browser_qualification` | `PASS` | Live Chromium AudioWorklet + Musical Controls + Listening Tab verified on `/` and `/candles/` |
| `human_listening_qualification` | `BLOCKED` (`PENDING`) | `LISTENING_QUALIFICATION_PENDING` — 8 controlled sessions prepared; awaits human evaluation |

---

## 3. Extended Limiter-OFF Stability Summary (`reports/m3_5_stability.json`)

All runs strictly enforced `limiter = OFF`, zero non-finite tolerance, and **zero recovery event tolerance**:

| Case ID | Duration | Peak Amp | Faults | Recoveries | Result |
|---|---:|---:|---:|---:|---|
| `stab_sig_selective_sustained_noise` | 10 s | 0.942845 | 0 | 0 | `PASS` |
| `stab_sig_selective_rapid_automation` | 12 s | 0.931231 | 0 | 0 | `PASS` |
| `stab_sig_selective_60s_freeze` | 63 s | 0.699985 | 0 | 0 | `PASS` |
| `stab_micro_16k_antiphase_multitone` | 10 s | 1.102812 | 0 | 0 | `PASS` |
| `stab_velvet_standard_sustained_chords` | 10 s | 0.614853 | 0 | 0 | `PASS` |
| `stab_horizon_balanced_60s_freeze` | 63 s | 0.447821 | 0 | 0 | `PASS` |
| `stab_horizon_dark_12s_sustained` | 12 s | 0.697068 | 0 | 0 | `PASS` |

---

## 4. Live Browser Qualification (`reports/m3_5_browser_qualification.json`)

Verified in headless Playwright Chromium against the minified production bundle on both `/` and `/candles/`:
- **Signature Series Tab:** 12/12 candidates listed across 4 families; live Causal AudioWorklet checks passed with `0` faults on `sig-v1-selective` (`28,185 B`), `sig-micro-16k` (`18,349 B`), `velvet-v1-standard` (`57,569 B`), and `horizon-v1-balanced` (`67,325 B`).
- **Musical Controls Drawer:** Musical/Advanced toggle verified; Mix crossfade law (`Linear` / `Equal-Power`), hot runtime sliders, Safe Freeze button, separate Pre-Delay budget preview, and clean switch back to Advanced mode all passed.
- **Listening Qualification Tab:** Displays `LISTENING_QUALIFICATION_PENDING`, loads all 8 Priority Sessions, renders Session 1 with limiter-free RMS matching (`+0.79 dB`, `0/0` faults), supports Blind A/B/X (`Slot X` + `Reveal A/B/X`), and exposes Reference DSP Package JSON export.

---

## 5. Artifact Inventory (21 JSON Reports + Frozen Reference Package)

- `reports/m3_5_foundation_fixes.json`
- `reports/m3_5_signature_reference_comparison.json`
- `reports/m3_5_diffusion_refinement.json`
- `reports/m3_5_selective_modulation.json`
- `reports/m3_5_equal_decay.json`
- `reports/m3_5_equal_memory.json`
- `reports/m3_5_signature_candidates.json`
- `reports/m3_5_micro_candidates.json`
- `reports/m3_5_velvet_candidates.json`
- `reports/m3_5_horizon_candidates.json`
- `reports/m3_5_pareto_analysis.json`
- `reports/m3_5_oscillator_comparison.json`
- `reports/m3_5_resource_inventory.json`
- `reports/m3_5_benchmarks.json`
- `reports/m3_5_parameter_qualification.json`
- `reports/m3_5_stability.json`
- `reports/m3_5_regressions.json`
- `reports/m3_5_listening_qualification.json`
- `reports/m3_5_reference_package_validation.json`
- `reports/m3_5_browser_qualification.json`
- `reports/m3_5_release_qualification.json`
- `reference/signature/v1/` (10 core manifests/specs + 14 golden fixtures `F01..F14` + `float32-parity.json` + `README.md`)

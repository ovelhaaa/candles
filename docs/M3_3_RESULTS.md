# Candles M3.3 — Executive Qualification Results

## 1. Qualification Summary & Provenance

- **Milestone**: M3.3 — Frequency-Dependent Absorption & RT60 Calibration
- **Reference Baseline**: `ac849b750b71bde86a4e65b31a44eba5d0730d21` (M3.2)
- **Overall Automated Status**: **`PASS`** (`headlessStatus: PASS`, `browserStatus: PASS`, **`17 / 17`** M3.3 JSON reports generated and passing)
- **Listening Qualification Status**: **`LISTENING_QUALIFICATION_PENDING`** (automated verification does not fabricate subjective listening tests)
- **Sandbox Git Provenance Note**: `.git` metadata is unavailable in this execution sandbox (`gitMetadataAvailable: false`, `commitSha: "unavailable_no_git_in_sandbox"`). Real commit SHA and run ID are injected automatically by GitHub Actions CI via `scripts/consolidate-ci-reports.mjs`.

## 2. Automated Verification Matrix

### 2.1 Test Suites & Zero-Regression Checks

| Verification Suite | Command | Result |
| :--- | :--- | :---: |
| TypeScript Static Typecheck | `npm run lint` (`tsc --noEmit`) | **PASS (0 errors)** |
| M3.3 Absorption Unit/Runtime/Calibration/Stability/Regression | `npm run test:absorption` | **29 / 29 PASS** |
| M3.2 True Stereo FDN Suite | `npm run test:fdn` | **53 / 53 PASS** |
| M3.1 Diffusion Suite | `npm run test:diffusion` | **23 / 23 PASS** |
| M2.2 Causal Executor Suite | `npm run test:executor` | **32 / 32 PASS** |
| M2.1 Graph Compiler Suite | `npm run test:compiler` | **PASS** |
| Legacy Golden Baseline (9 Classic Presets) | `npm run baseline:verify` | **9 / 9 BIT-EXACT PASS** |
| Causal Frozen Baseline (9 Classic Presets) | `npm run baseline:verify:causal` | **9 / 9 BIT-EXACT PASS** |
| Historical Presets Untouched (`Classic + Diffusion + FDN`) | `m3_3_regression_and_baselines.json` | **23 / 23 UNTOUCHED** |
| Production Build + Chromium Browser Qualification (`/` & `/candles/`) | `npm run test:browser:causal` | **PASS (M2.3 + M3.1 + M3.2 + M3.3)** |

### 2.2 Preliminary M3.2 Integrity Fixes (`M3.3.0-A` through `M3.3.0-H`)

All 8 preliminary integrity fixes verified `PASS` in `reports/m3_3_preliminary_fixes_audit.json`:
- `M3.3.0-A`: Verbatim `customDelaysMs` & `sizeScale` preservation.
- `M3.3.0-B`: Strict invalid delay/matrix rejection without silent fallback.
- `M3.3.0-C`: Full-length 2×2 stereo analysis without silent truncation.
- `M3.3.0-D`: Explicit Schroeder decay status taxonomy.
- `M3.3.0-E`: Strict CI report consolidation freshness & provenance guard.
- `M3.3.0-F`: Safe Freeze eligibility policy rejecting expansive matrices in runtime.
- `M3.3.0-G`: `O(1)` incremental `stereoFdn` Energy Flow with periodic exact resync (`≤ 1.679 µs` read time).
- `M3.3.0-H`: Off-main-thread Web Worker calibration with hard `worker.terminate()` cancellation.

## 3. Complete 17-Report Artifact Ledger (`reports/m3_3_*.json`)

| # | Report File | Status | Key Measured Highlights |
| :-: | :--- | :---: | :--- |
| 1 | `m3_3_preliminary_fixes_audit.json` | `PASS` | 8 / 8 preliminary M3.2 integrity fixes verified. |
| 2 | `m3_3_delay_integrity_audit.json` | `PASS` | Effective delay $m_i$ vs. capacity $C_i$ invariance: Compact = Flexible gains & coeffs bit-exact (`diff = 0`). |
| 3 | `m3_3_broadband_rt60_validation.json` | `PASS` | 15 cases ($N \in \{2,4,8\}$, $0.5\text{--}8\text{ s}$): **`0.04%`** mean abs error, **`0.24%`** max abs error, `0` iters needed. |
| 4 | `m3_3_dualband_absorption_validation.json` | `PASS` | 4/4 cases `CALIBRATED`; Dark Velvet RMS log error cut from `0.09019` to `0.04651`. |
| 5 | `m3_3_threeband_absorption_validation.json` | `PASS` | 4/4 cases `CALIBRATED`; Cathedral Bloom RMS log error cut from `0.06803` to `0.03014`. |
| 6 | `m3_3_filter_topology_comparison.json` | `PASS` | `firstOrderShelf`: `0.03735` RMS log err (`40` FLOPs, `288 B`) vs. `biquadShelf`: `0.04763` (`72` FLOPs, `480 B`) vs. `onePole`: `0.23317`. |
| 7 | `m3_3_octave_filterbank_qualification.json` | `PASS` | 21/21 synthetic noise fixture bands passed (`1.34%` mean abs error, `7.62%` max at 125 Hz / 0.6 s). |
| 8 | `m3_3_calibration_benchmark.json` | `PASS` | N=4 broadband (`760.0 ms`), dual-band (`454.6 ms`), three-band (`529.8 ms`) all `CALIBRATED`. |
| 9 | `m3_3_stability_and_freeze_audit.json` | `PASS` | Orthogonal/Non-Normal/Expansive policies verified; `0.05 s` & `60 s` extreme RT60 passive; 8/8 presets pass 30s limiter-OFF (`0` faults). |
| 10 | `m3_3_equal_decay_experiments.json` | `PASS` | 20 runs across 16–256 KiB; per-line 8 kHz decay locked within `< 1%` across 16× memory span vs. `79%` legacy drift. |
| 11 | `m3_3_compact_signature_candidates.json` | `PASS` | `Compact Signature Candidate`: **`21.22 KiB`** delay RAM, **`2.030 s`** $T_{30}$, **`27.5 ms`** mixing time, **`0.0505`** late IACC. |
| 12 | `m3_3_performance_benchmarks.json` | `PASS` | Node/V8 N=4: Legacy `0.04752 ms/q` vs. 3-band shelf `0.05976 ms/q` (`1.258×`, `44.6×` realtime); `0` transcendentals in steady loop. |
| 13 | `m3_3_resource_planning_mcu.json` | `PASS` | Strictly analytical op counts & byte budgets for STM32H743, ESP32-S3, ESP32-P4, RP2350 (zero JS extrapolation). |
| 14 | `m3_3_absorption_lab_presets_report.json` | `PASS` | 8/8 experimental Absorption Lab presets qualified (`LISTENING_QUALIFICATION_PENDING`). |
| 15 | `m3_3_regression_and_baselines.json` | `PASS` | 23/23 prior presets untouched; 18/18 frozen legacy + causal baselines bit-exact. |
| 16 | `m3_3_browser_qualification.json` | `PASS` | Minified Vite build verified on `/` & `/candles/`; 8 presets listed; live AudioWorklet verified (`0` faults); Worker calibration verified (`770.5 ms`); 3 screenshots visually inspected. |
| 17 | `m3_3_release_qualification_summary.json` | `PASS` | Consolidated master gate: `overallStatus: "PASS"`, `17` reports green. |

## 4. Visual Evidence (Chromium Production Build)

All three M3.3 screenshots were captured on the minified production build and visually inspected:
- `reports/screenshots/m3-3-presets-lab.png` — Presets drawer with `Absorb` tab listing all 8 experimental presets and explicit `LISTENING_QUALIFICATION_PENDING` badge.
- `reports/screenshots/m3-3-absorption-tab.png` — `True Stereo FDN & Absorption Lab` drawer showing Musical/Advanced view, Loop Absorption vs. Post-EQ callout, and log-frequency SVG $T_{60}(f)$ curve.
- `reports/screenshots/m3-3-calibration-results.png` — Stability Inspector (`GUARANTEED_PASSIVE_SUFFICIENT`, `FREEZE_SUPPORTED`), per-line table, and live Web Worker calibration table (`CALIBRATED`, 7/7 bands `VALID`).

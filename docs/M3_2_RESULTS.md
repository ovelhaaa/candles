# M3.2 — Final Qualification Results Summary

**Milestone:** CANDLES M3.2 — True Stereo FDN & Matrix Design  
**Overall Automated Qualification Status:** **`PASS`** (`reports/m3_2_validation_report.json` — `16 / 16` gates `PASS`, `0` failed, `0` not-run, `0` indeterminate)  
**Listening Qualification Status:** **`LISTENING_QUALIFICATION_PENDING`**  
**Historical Baselines Preserved:** **`18 / 18` bit-exact** (`9 / 9` legacy M1.3.1 + `9 / 9` causal M2.3, untouched)

## 1. Part A — Preliminary M3.1 Hardening (`M3.2.0-A` through `M3.2.0-I`)

All 9 Part A fixes verified dynamically in `reports/m3_2_foundation_fixes.json` (`9 / 9 PASS`):
- **`M3.2.0-A`**: Replaced inline CommonJS `require("node:fs")` in `.github/workflows/ci.yml` with pure ESM `scripts/consolidate-ci-reports.mjs`, verified under Node ESM with exit code `0` (`M2_3: PASS`, `M3_1: PASS`, `M3_2: PASS`).
- **`M3.2.0-B`**: M2.3 transition report cleanly separates 2.2x overlap fade vs. 1.4x tight-budget rejection (`schemaVersion: 2`, `status: PASS`).
- **`M3.2.0-C`**: M3.1 foundation fixes (`reports/m3_1_foundation_fixes.json`) dynamically execute live `DualEngineProcessorCore` probes (`schemaVersion: 2`, `overallStatus: PASS`).
- **`M3.2.0-D`**: Full-IR FFT spectral coloration eliminates silent 16,384-sample truncation (`coverageRatio = 1.0`, `isTruncated = false`, `dftSize = 65536` on 48k IRs).
- **`M3.2.0-E`**: `UNKNOWN` system class is preserved honestly without LTI coercion (`magnitudeRippleDb = null`).
- **`M3.2.0-F`**: Guarded mixing time emits `null` NED on silent signals and Pareto selection excludes invalid candidates from dominating valid ones.
- **`M3.2.0-G`**: Safeguarded bounded numerical T30 calibration (`src/dsp/analysis/calibration.ts`) converges within tolerance (`1.325%` error in 8 iterations) or reports non-convergence honestly.
- **`M3.2.0-H`**: Dedicated `LabExperimentWorker` (`src/workers/labExperimentWorker.ts` + `labExperimentClient.ts`) executes equal-memory and parameter sweeps off the main thread in both Diffusion Designer and FDN Designer with cancellation and stale-result guards.
- **`M3.2.0-I`**: Standardized `processingLoad` and `realTimeSpeedFactor` metrics across both `m3_1_benchmarks.json` and `m3_2_benchmarks.json`.

## 2. Automated Test Suite Summary

| Suite | Command | Passed | Failed |
|---|---|---:|---:|
| Core DSP & Analysis | `npm test` | 95 | 0 |
| Graph Compiler & Causality (34 primitives) | `npm run test:compiler` | 24 | 0 |
| Causal Executor | `npm run test:executor` | 32 | 0 |
| Runtime Integration & M3.1 Fixes | `npm run test:integration` | 33 | 0 |
| Diffusion & M3.2.0-H Multi-Excitation Stability | `npm run test:diffusion` | 23 | 0 |
| Temporal Fixtures & Baseline Determinism | `npm run test:baseline` | 6 | 0 |
| True Stereo FDN & Matrix Suites (8 files) | `npm run test:fdn` | 53 | 0 |
| **Total Automated Tests** | | **266** | **0** |

Frozen baseline verification:
- `npm run baseline:verify`: **9/9 `bit_exact`** (`maxDiff = 0`, `rmsErr = 0`, `faults = 0`)
- `npm run baseline:verify:causal`: **9/9 `bit_exact`** (`0` hash mismatches, `0` failures)

## 3. Core M3.2 Scientific & Engineering Results

- **Mono Delay-Line Invariant**: Exact `4 · Σ c_i` Float32 single-channel buffer storage (`bufferR.length === 0`) — exact **50.0%** FDN delay RAM savings vs. stereo-duplicated buffers (`19,680 B` Compact for `Compact Stereo Tank`; `37,920 B` Compact / `51,372 B` Flexible for `Dense Eight`).
- **Mathematical Parity**:
  - Lossless orthogonal energy conservation (`N = 2, 4, 8` over 16,001 samples): **`maxAbsoluteDrift = 1.0e-7`**.
  - Closed-form $2 \times 2$ LTI transfer matrix $T(e^{j\omega})$ vs. Causal Executor FFT: **`maxAbsComplexError = 3.5534e-8`**.
  - Orthogonality across all 9 orthogonal feedback families ($N = 2, 4, 8$): **`||A^T A - I||_F <= 6.34e-16`**.
  - Rank-1 bottleneck detection: `100%` frequency collapse detected (`mean σ2/σ1 = 0`) vs. full-rank `mean σ2/σ1 = 0.32841`.
- **Stability**: **42 / 42** multi-excitation stress scenarios across all 7 Stereo FDN Lab presets passed with `0` faults and `0` non-finite outputs (limiter OFF).
- **Real Chromium Browser Qualification (`reports/m3_2_browser_qualification.json`)**:
  - Verified on minified Vite production build at both `/` and `/candles/` (`0` page errors, `0` console errors, `0` 404s).
  - TopBar at `1440px`: **`topBarOverlapCount = 0`**.
  - FDN Designer: `nonMutatingOnGenerate = true`, verbatim custom edit (`||A^T A - I||_F = 1.89`) preserved without silent normalization, explicit **Project to Orthogonal** reduced error to **`2.88e-16`**, Energy Flow rendered 4 mono lines, Equal-Memory & Sweep confirmed **`WEB WORKER`** execution.
  - Live `AudioWorklet` (`causal_topological_v1`, `ACTIVE`, `faultCount = 0`): `Compact Stereo Tank` (`peak = 0.764054`, `24,265 B`), `Dense Eight` (`peak = 0.511142`, `48,273 B`).

## 4. Scope Boundaries & Honest Limitations

- Frequency-dependent multiband RT60 absorption filters ($H_i(z)$ shelving/graphic bands) are intentionally scoped to **M3.3**; M3.2 uses single-pole broadband damping + scalar loop gain.
- All headless benchmarks measure Node.js V8 execution (`processingLoad`, `realTimeSpeedFactor`) and **cannot** be extrapolated linearly to C++/MCU hardware cycles.
- Human listening qualification remains `LISTENING_QUALIFICATION_PENDING`.

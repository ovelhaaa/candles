# Candles M2.3 — Qualification Results & Release Summary

**Milestone**: M2.3 — Runtime Integration, Explicit Migration & Acoustic Qualification  
**Consolidated Report**: `reports/m2_3_validation_report.json`  
**Overall Qualification Status**: **`PASS`** (`11 / 11` gates passed)  
**Git Metadata Note**: `gitMetadataAvailable: false` (workspace does not contain a `.git` directory; reported honestly in all generated reports).

---

## 1. Automated Test Suite Results (190 / 190 PASS, 0 Failures)

| Suite Command | Passed | Failed | Scope |
| :--- | ---: | ---: | :--- |
| `npm test` | **95** | 0 | Core DSP math, primitives, routing, macros, interpolation, memory policy, stability, legacy temporal contracts |
| `npm run test:compiler` | **24** | 0 | Graph IR v2, direct feedthrough, state splitting, Tarjan SCC, algebraic cycle detection, deterministic scheduling |
| `npm run test:executor` | **32** | 0 | Causal topological executor, 29 primitives, smoothing independence, numerical references, offline rendering |
| `npm run test:integration` | **26** | 0 | M2.3 foundation fixes, preflight memory, parameter policy, multi-output telemetry, Worklet protocol, atomic swaps, parity, snapshots, migration |
| `npm run test:baseline` | **6** | 0 | Legacy golden temporal fixtures & deterministic preset captures |
| `npm run test:analysis:extended` | **4** | 0 | Extended acoustic metrics, STFT, stereo transfer matrix, A/B comparison |
| `npm run test:stability:extended` | **2** | 0 | Legacy extended stability verification |
| `npm run test:executor:stability:extended` | **1** | 0 | Causal 30s extended executor stability |
| **Total** | **190** | **0** | **100% pass rate** |

---

## 2. Baseline & Build Qualification

- **TypeScript Check (`npm run lint`)**: **PASS** (`0` errors).
- **Production Bundle (`npm run build`, Vite 6.4.6)**: **PASS** (`8.65s`), bundling `compilerWorker`, `dualEngineWorklet`, and `analysisWorker` as static ES modules (zero `eval`, zero `SharedArrayBuffer`).
- **Legacy Golden Baseline (`npm run baseline:verify`)**: **PASS — `9/9 bit_exact`** (`maxDiff = 0`, `rmsErr = 0`, `wavSha = EXACT`, `faults = 0`). Zero legacy regression.
- **Frozen Causal Baseline (`npm run baseline:verify:causal`)**: **PASS — `9/9 bit_exact`** (`0` numeric-match, `0` failures).
- **Headless vs Worklet Core Parity (`reports/m2_3_parity_report.json`)**: **PASS — `9/9 bit_exact`** (`maxSampleAbsDiff = 0`) on both Causal and Legacy, plus `15/15` isolated primitive parity checks passed.

---

## 3. Consolidated M2.3 Validation Gates (`reports/m2_3_validation_report.json`)

| Gate | Status | Backing Artifact |
| :--- | :--- | :--- |
| `foundationFixes` (`M2.3.0-A`..`F`) | **PASS** | `reports/m2_3_foundation_fixes_report.json` |
| `mathematicalAndCoreParity` | **PASS** | `reports/m2_3_parity_report.json` |
| `workletProtocolAndTransitions` | **PASS** | `reports/m2_3_worklet_protocol_report.json`, `reports/m2_3_transitions_report.json` |
| `causalFrozenBaseline` | **PASS** | `reports/baselines/m2_3_causal/manifest.json`, `reports/m2_3_causal_baseline_report.json` |
| `causalSnapshotsReproducibility` | **PASS** | `reports/m2_3_snapshots_reproducibility.json` |
| `projectMigration` | **PASS** | `reports/m2_3_project_migration_report.json` |
| `presetsMatrix9of9` | **PASS** | `reports/m2_3_presets_matrix.json` |
| `acousticInvestigations` (`Shimmer` & `FDN-4`) | **PASS** | `reports/m2_3_shimmer_investigation.json`, `reports/m2_3_fdn_density_investigation.json` |
| `extendedMultiExcitationStability` (`90` runs, 15s–60s) | **PASS** | `reports/m2_3_stability_report.json` |
| `realBrowserQualification` (`/` & `/candles/`) | **PASS** | `reports/m1_3_1_browser_verification.json`, `reports/m2_3_browser_parity.json` |
| `realBrowserBenchmarks` | **PASS** | `reports/m2_3_browser_benchmarks.json` |

---

## 4. Documented Caveats & Scope Boundaries

1. **Browser Worklet Clock Availability**: Headless Chromium did not expose `performance.now()` inside `AudioWorkletGlobalScope`; `clockAvailable` is honestly reported as `false` and quantum durations as `null` rather than estimated or fabricated.
2. **Scope Discipline**: No M3 reverb primitives, no C++/WASM backends, no silent project migration, no auto-insertion of delays on algebraic cycles, and no edits to the 9 factory presets in `src/config/presets.ts`.

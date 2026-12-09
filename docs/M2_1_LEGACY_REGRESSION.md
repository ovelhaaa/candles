# CANDLES — M2.1 Legacy Regression & Golden Baseline Qualification

**Milestone:** M2.1  
**Evidence Sources:** `reports/m2_1_legacy_regression.json`, `reports/m2_1_baseline_verify_snapshot.json`, `reports/m1_3_1_browser_verification.json`  
**Frozen Reference Baseline:** `reports/baselines/m1_3_1/` *(strictly read-only; zero files modified)*

---

## 1. Non-Destructive Baseline Protocol (`M2.1.0-B`)

To eliminate any risk of silent baseline drift during M2.1 development, baseline tooling was split into two strictly separated scripts:

- `npm run baseline:verify` (`scripts/baseline-verify.ts`): Strictly **read-only** verifier against `reports/baselines/m1_3_1/`. Verifies on-disk SHA-256 integrity of every frozen Float32 WAV, re-renders all 9 presets in `legacy_jacobi_1sample` using the exact manifest protocol (`48 kHz`, `blockSize = 128`, `limiter = off`, `memoryProfile = flexible`), computes sample-by-sample waveform diff (`maxSampleAbsDiff`, `rmsErrorCombined`), checks graph signatures and zero runtime faults, and refuses to write outputs inside the frozen baseline directory.
- `npm run baseline:generate` (`scripts/baseline-generate.ts`): Explicitly **refuses** to overwrite `reports/baselines/m1_3_1/` (only allows writing to a new versioned target directory).

---

## 2. Bit-Exact Verification Results (9 / 9 Factory Presets)

All 9 presets verified **`bit_exact`** against the frozen M1.3.1 Golden Acoustic Baseline (`overallStatus: "PASS"`):

| Preset ID | Preset Name | Classification | WAV SHA-256 Match | `maxSampleAbsDiff` | `rmsErrorCombined` | Runtime Faults |
|---|---|---|---|---:|---:|---:|
| `schroeder` | Schroeder Reverb | `bit_exact` | EXACT | `0` | `0` | `0` |
| `simple-delay` | Simple Echo | `bit_exact` | EXACT | `0` | `0` | `0` |
| `fdn-reverb` | 4x4 FDN Reverb | `bit_exact` | EXACT | `0` | `0` | `0` |
| `chorus` | Simple Chorus | `bit_exact` | EXACT | `0` | `0` | `0` |
| `early-reflections-diffusion` | Early Reflections & Diffusion | `bit_exact` | EXACT | `0` | `0` | `0` |
| `shimmer-echo` | Shimmer Echo | `bit_exact` | EXACT | `0` | `0` | `0` |
| `tape-echo` | Tape Echo | `bit_exact` | EXACT | `0` | `0` | `0` |
| `shimmer-reverb` | Shimmer Reverb | `bit_exact` | EXACT | `0` | `0` | `0` |
| `giant-space-fdn8` | Giant Space (FDN-8) | `bit_exact` | EXACT | `0` | `0` | `0` |

- `allFrozenFilesIntact`: `true`
- `allGraphSignaturesMatch`: `true`
- `allZeroFaults`: `true`
- `worstMaxSampleAbsDiff`: `0`
- `worstRmsError`: `0`

---

## 3. Snapshot Semantics Isolation & Legacy Test Suite Retention (`M2.1.0-C`)

- **Snapshot Compatibility Guard (`src/dsp/analysis/comparison/snapshots.ts`):** `validateSnapshotCompatibility()` explicitly rejects comparisons across differing or unknown `temporalSemantics` (e.g., comparing `legacy_jacobi_1sample` vs `causal_topological_v1`) and returns `verdict: 'indeterminate'` with `null` delta summaries when `comparableMetricCount === 0`.
- **Full Legacy + Extended Suites Pass:**
  - `npm test`: **95 / 95 PASS** (DSP math, routing, state, memory policy, analysis, snapshots, project persistence)
  - `npm run test:baseline`: **6 / 6 PASS** (frozen Golden Acoustic Baseline + all 8 M2 temporal reference fixtures)
  - `npm run test:analysis:extended`: **4 / 4 PASS** (all 9 presets + Controlled Experiments A/B/C)
  - `npm run test:stability:extended`: **2 / 2 PASS** (30-second limiter-OFF decay on all 9 presets + modulation/bypass/reset sweeps)
  - `npm run test:browser`: **PASS** (Playwright headless Chromium on minified `dist/` serving both `/` and `/candles/`, active AudioWorklet across Tape Echo / 4x4 FDN / Shimmer Reverb, all 6 Analysis Lab tabs, Project import/export, and the new M2.1 Compiler Inspector drawer).

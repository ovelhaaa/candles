# M3.1 — Consolidated Qualification Results

## 1. Executive Summary

Milestone **M3.1 (Advanced Diffusion & Echo Density Design)** completed all Part A foundation & CI fixes, implemented a pure-TypeScript diffusion mathematics library and four specialized causal-only DSP primitives (`diffuserBank`, `nestedAllpass`, `modAllpass`, `stereoRotate`), delivered the interactive non-destructive **Diffusion Designer** and **7-preset Diffusion Lab**, and passed every automated test, golden baseline, controlled experiment, benchmark, and real Chromium browser qualification gate.

- **Overall Automated Status**: **`PASS`** (`reports/m3_1_validation_report.json`: `failedGates: []`, `notRunGates: []`).
- **Subjective Listening Status**: **`LISTENING_QUALIFICATION_PENDING`** (human blind A/B evaluation required per `/docs/M3_1_LISTENING_GUIDE.md`).
- **Historical Baselines Untouched**: **`true`** (`/src/config/presets.ts` and frozen baselines under `reports/baselines/` were not modified).
- **Git Metadata Honesty Note**: This build workspace contains no `.git` directory; all reports dynamically record `gitMetadataAvailable: false`, `commitSha: null`, `branch: null` rather than fabricating commit hashes.

---

## 2. Part A Foundation & CI Fixes (`M3.1.0-A`–`M3.1.0-G`)

Verified in `tests/integration/m31FoundationFixes.test.ts`, `tests/integration/workletProtocolAndSwap.test.ts`, and `reports/m3_1_foundation_fixes.json`:

| Fix ID | Summary | Status |
|---|---|---|
| `M3.1.0-A` | Honest M2.3 validation reporting with explicit `failedGates` / `notRunGates` attribution | PASS |
| `M3.1.0-B` | Honest dual-engine resident memory accounting including old + new plan overlap during swaps | PASS |
| `M3.1.0-C` | Strict 5-state `fade_out_swap_fade_in` worklet transition machine | PASS |
| `M3.1.0-D` | Strict `planRevision` / `graphRevision` / `engineType` parameter update confirmation | PASS |
| `M3.1.0-E` | Arbitrary AudioWorklet block-size support via internal sub-block chunking | PASS |
| `M3.1.0-F` | Honest nullable `prepareTimeMs` & `UNVERIFIED_HASH_MISMATCH` causal baseline status | PASS |
| `M3.1.0-G` | `public/favicon.svg` served with HTTP `200` on both `/` and `/candles/` (zero 404s) | PASS |

---

## 3. Automated Test & Golden Baseline Gates (212 / 212 PASS)

| Suite / Gate | Command | Result |
|---|---|---|
| Core DSP, Policy, Analysis, Stability | `npm test` | **95 / 95 PASS** |
| Graph IR & Causality Compiler | `npm run test:compiler` | **24 / 24 PASS** |
| Causal Execution Engine | `npm run test:executor` | **32 / 32 PASS** |
| Dual-Engine Protocol & Part A Fixes | `npm run test:integration` | **33 / 33 PASS** |
| Golden Baseline Suite | `npm run test:baseline` | **6 / 6 PASS** |
| M3.1 Diffusion (7 suites) | `npm run test:diffusion` | **22 / 22 PASS** |
| **Total Automated Tests** | — | **212 / 212 PASS (0 fail)** |
| Legacy Golden Baseline (`m1_3_1`) | `npm run baseline:verify` | **9 / 9 `bit_exact`** |
| Causal Golden Baseline (`m2_3_causal`) | `npm run baseline:verify:causal` | **9 / 9 `bit-exact`** |

---

## 4. Real Chromium Browser Qualification (`reports/m3_1_browser_qualification.json`)

Executed against the minified Vite production bundle (`dist/`) on both `/` and `/candles/`:

- **Overall Browser Status**: **`PASS`** (`elapsedMs: 47,114 ms`, zero page errors, zero console errors, zero failed HTTP requests).
- **Favicon Checks**: `GET /favicon.svg` $\to$ `200`, `GET /candles/favicon.svg` $\to$ `200`.
- **Diffusion Designer UI**:
  - `nonMutatingOnGenerate: true`
  - `equalMemoryTabRendered: true`
  - `boundedSweepAndParetoRendered: true`
  - `explicitInsertIntoGraphOk: true` (cleanly undoable via Undo)
- **Diffusion Lab Live Causal AudioWorklet**:
  - `listedPresetCount: 7`
  - `Memory-Constrained Reverb`: `causal_topological_v1`, `ACTIVE`, `observedPeak = 0.515667`, `faultCount = 0`, `memoryBytes = 48,711 B` (`<= 64 KiB`)
  - `FDN-4 Diffusion Lab`: `causal_topological_v1`, `ACTIVE`, `observedPeak = 0.564945`, `faultCount = 0`, `memoryBytes = 150,481 B`
- **All M1.3.1 / M2.1 / M2.3 Browser Gates**: **`PASS`** (`historicalM23BrowserGateOk: true`).

---

## 5. Headless Performance Benchmarks (`reports/m3_1_benchmarks.json`)

> **Benchmark Environment Disclaimer**: Measured in headless **Node.js v22.23.5 (V8, linux x64)** on host CPU. **Do NOT extrapolate these JavaScript timings to embedded MCUs, native C++, or WASM targets.**

### Specialized Primitive vs Expanded Macro (48 kHz, Block Size 128)

| Comparison | Specialized Median | Expanded Median | Speedup | Delay RAM (Spec vs Exp) | RAM Reduction |
|---|---:|---:|---:|---:|---:|
| `diffuserBank` (6-stage) | 0.02996 ms | 0.16758 ms | **5.593×** | 19,744 B vs 62,160 B | **68.24%** |
| `nestedAllpass` (2-level) | 0.02398 ms | 0.69429 ms | **28.953×** | 7,096 B vs 34,424 B | **79.39%** |

### Diffusion Lab Presets (48 kHz, Block Size 128, `blockBudget = 2.6667 ms`)

| Preset | Instructions | Delay RAM (Flex) | Median Block (ms) | p95 Block (ms) | Median RTF |
|---|---:|---:|---:|---:|---:|
| Diffusion Reference | 5 | 14,112 B | 0.02647 | 0.03085 | 0.00993 |
| Dense Compact | 7 | 13,384 B | 0.03934 | 0.04457 | 0.01475 |
| Nested Atmosphere | 20 | 60,360 B | 0.09111 | 0.12679 | 0.03416 |
| Organic Diffusion | 17 | 67,256 B | 0.13473 | 0.23027 | 0.05052 |
| Stereo Bloom | 11 | 30,888 B | 0.07094 | 0.12679 | 0.02660 |
| FDN-4 Diffusion Lab | 34 | 161,616 B | 0.18709 | 0.29882 | 0.07016 |
| Memory-Constrained Reverb | 20 | 51,448 B | 0.09808 | 0.19717 | 0.03678 |

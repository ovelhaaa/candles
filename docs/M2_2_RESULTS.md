# CANDLES — Milestone M2.2 Qualification Results

**Milestone:** M2.2 — Causal Execution Engine & IR Qualification  
**Reference Baseline Commit:** `d0fd48b99a2217cc250809fec6e155f670ede208` *(Note: `.git` is not present in the build container; `gitMetadataAvailable: false` is recorded honestly in `reports/m2_2_consolidated_qualification.json`.)*  
**Versions:** Graph IR Schema `v2` | Compiler `candles-compiler-m2.2.0` | Executor `candles-causal-executor-m2.2.0`  
**Overall Qualification Status:** **PASS**

---

## 1. Executive Summary of Deliverables

1. **M2.1 Audit Gaps Resolved (`M2.2.0-A`–`M2.2.0-F`):**
   - Upgraded Graph IR to **Schema v2** preserving full exact 4×4/8×8 matrix coefficients, compiled zero-`eval` math ASTs, per-phase parameter/CV bindings, explicit `conservativeCausality` + `causalityAssumptions`, explicit `StateSlot.fields`, unknown-parameter `invalid_update` rejection, and deep untrusted-IR validation (`validateGraphIR` / `validateGraphIRForExecution`).
   - Upgraded `.github/workflows/ci.yml` with executor test suites, 30 s causal stability tests, `if: always()` artifact uploads, and a post-browser `consolidate-reports` job.
2. **Shared Pure DSP Primitives (`src/dsp/primitives/`):**
   - Extracted `numericalPolicy.ts`, `safeMathExpr.ts`, `interpolation.ts`, `matrices.ts`, and `filters.ts` without mutating legacy `src/dsp/runtime/reverbKernel.js`.
3. **Headless IR-Driven Causal Execution Engine (`src/dsp/executor/`):**
   - Flat TypedArray storage, dense integer-indexed topological bytecode (`InstructionOpcode`), single-step-per-sample parameter smoothing, explicit runtime fault detection/recovery, state transfer across recompiles, and optional per-sample `diagnosticMode` schedule verifier.
4. **Opt-In Offline Analysis API (`src/dsp/analysis/`):**
   - Added `temporalSemantics?: 'legacy_jacobi_1sample' | 'causal_topological_v1'` and `conservativeCausality?: boolean` to `AnalysisConfig`, keeping `'legacy_jacobi_1sample'` as the default for AudioWorklet and the UI Analysis Panel.

---

## 2. Verification & Evidence Summary

| Verification Gate | Command | Measured Result |
|---|---|---|
| TypeScript Typecheck | `npm run lint` | **PASS** (0 errors) |
| Production Vite Build | `npm run build` | **PASS** |
| Core DSP / Analysis / Persistence Tests | `npm test` | **PASS** (95/95) |
| Graph Compiler Suite (IR v2) | `npm run test:compiler` | **PASS** (24/24) |
| Causal Execution Engine Suite (8 sub-suites) | `npm run test:executor` | **PASS** (32/32) |
| Extended Causal Stability (15s & 30s Limiter OFF) | `npm run test:executor:stability:extended` | **PASS** (1/1 — 9/9 presets, 0 faults) |
| Golden Baseline & Temporal Reference Tests | `npm run test:baseline` | **PASS** |
| Read-Only Legacy Golden Baseline (`m1_3_1`) | `npm run baseline:verify` | **PASS** (**9/9 `bit_exact`**, `maxSampleAbsDiff = 0`) |
| Extended Legacy Acoustic Experiments | `npm run test:analysis:extended` | **PASS** |
| Extended Legacy 30s Stability | `npm run test:stability:extended` | **PASS** |
| 13 M2.2 Qualification JSON Reports | `npm run report:m2-2` | **PASS** (all 11 sub-report gates `PASS`) |
| Head-to-Head Executor Benchmarks (7 topologies) | `npm run benchmark:executor` | **1.222×** geometric mean speedup vs legacy; min **7.82× RT** headroom @ 48 kHz |

---

## 3. Release Boundary & Honesty Disclosures

- **Live AudioWorklet Unchanged:** Real-time browser audio playback continues to run `legacy_jacobi_1sample` via `reverbKernel.js`. Causal AudioWorklet integration is explicitly scoped to Milestone M2.3.
- **UI Analysis Panel Unchanged:** Default UI analysis continues to run `legacy_jacobi_1sample`.
- **Frozen Baselines Untouched:** `reports/baselines/m1_3_1/` was never modified; provisional causal hashes live separately in `reports/baselines/m2_2_causal/manifest.json`.
- **Headless Qualification Only:** V8 headless benchmarks and TypedArray byte counts do not substitute for live browser AudioWorklet jitter or embedded MCU qualification.

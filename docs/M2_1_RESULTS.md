# CANDLES — M2.1 Validation Results & Benchmarks

**Milestone:** M2.1 — Graph IR, Dependency Analysis & Causality Compiler  
**Master Report:** `reports/m2_1_validation_report.json` (`overallStatus: "PASS"`)  
**Compiler Version:** `candles-compiler-m2.1.0` | **IR Schema Version:** `1`  
**Reference Baseline Commit:** `68881027fb92218738a96383a347abc030dca75b` *(Note: no `.git` directory exists in the workspace container; recorded honestly in all JSON reports as `gitMetadataAvailable: false`.)*

---

## 1. Master Qualification Gate Summary

| Gate / Suite | Command | Observed Result | Evidence Artifact |
|---|---|---|---|
| TypeScript Typecheck | `npm run lint` (`tsc --noEmit`) | **PASS** (0 errors) | CLI output |
| Production Bundle | `npm run build` (`vite build`) | **PASS** (`dist/` built cleanly) | `dist/` |
| Compiler Unit & Generative Tests | `npm run test:compiler` | **PASS (24 / 24)** | `tests/compiler/*.test.ts` |
| Core DSP & Analysis Suite | `npm test` | **PASS (95 / 95)** | `tests/**/*.test.ts` |
| Frozen Baseline & M2 Fixtures | `npm run test:baseline` | **PASS (6 / 6)** | `tests/baseline/*.test.ts` |
| Extended Acoustic Experiments | `npm run test:analysis:extended` | **PASS (4 / 4)** | `tests/analysis/analysisExtended.test.ts` |
| Extended 30s Stability Suite | `npm run test:stability:extended` | **PASS (2 / 2)** | `tests/stability/stabilityExtended.test.ts` |
| Read-Only Golden Baseline Verify | `npm run baseline:verify` | **PASS (9 / 9 `bit_exact`, `maxDiff=0`)** | `reports/m2_1_legacy_regression.json` |
| Primitive Temporal Contracts | `npm run report:m2-1` | **PASS (29 / 29 primitives, 7 state-split)** | `reports/m2_1_primitive_contracts.json` |
| Algebraic Cycle Validation | `npm run report:m2-1` | **PASS (8 / 8 cases)** | `reports/m2_1_cycle_validation.json` |
| Preset Compilation & Round-Trip | `npm run report:m2-1` | **PASS (9 / 9 causal, 0 legacy-only)** | `reports/m2_1_preset_compilation.json` |
| Playwright Browser Qualification | `npm run test:browser` | **PASS** (`/` & `/candles/`, 0 errors, Compiler Inspector PASS) | `reports/m1_3_1_browser_verification.json` |

**Total Automated Tests Executed & Passed:** **131 / 131** (zero skipped, zero failed).

---

## 2. Compiler Performance Benchmarks (`reports/m2_1_compiler_benchmarks.json`)

Measured in headless Node.js (`v22.23.5`, `linux/x64`, 4 vCPU) via `performance.now()` with separated JIT warm-up iterations. Measures **compile-only Graph IR construction** (lowering, dependency graph, iterative Tarjan SCC, Kahn schedule + 6-invariant verifier, resource planning, and SHA-256 canonical serialization). Does **not** measure real-time audio execution.

| Topology | DSP Nodes | Edges | IR Ops | Deps | Compiled? | Warmup / Measured | Mean (ms) | Median (ms) | P95 (ms) |
|---|---:|---:|---:|---:|---|---|---:|---:|---:|
| `small_schroeder_preset` | 8 | 10 | 24 | 48 | Yes | 10 / 50 | 4.214 | 3.805 | 6.573 |
| `medium_fdn4_preset` | 9 | 17 | 29 | 62 | Yes | 10 / 50 | 5.518 | 5.155 | 8.232 |
| `fdn8_reverb_network` | 20 | 37 | 64 | 162 | Yes | 10 / 40 | 12.477 | 12.058 | 15.384 |
| `cv_modulated_12_stages` | 26 | 37 | 75 | 134 | Yes | 10 / 40 | 12.856 | 12.348 | 16.039 |
| `macro_expanded_8x_diffuser` | 18 | 17 | 59 | 130 | Yes | 10 / 40 | 10.073 | 9.802 | 11.859 |
| `algebraic_cyclic_20_nodes` | 22 | 23 | 44 | 45 | Blocked (expected) | 10 / 40 | 6.111 | 5.950 | 7.297 |
| `large_deep_chain_150_nodes` | 152 | 151 | 415 | 751 | Yes | 5 / 25 | 64.625 | 64.068 | 75.684 |
| `large_deep_chain_400_nodes` | 402 | 401 | 1,103 | 2,002 | Yes | 3 / 15 | 168.091 | 163.417 | 193.935 |

### Phase Breakdown Insight
Across all topologies, core graph algorithms (lowering, dependency graph, iterative Tarjan SCC, Kahn scheduling + verification, resource planning) remain sub-millisecond on typical reverb presets (~1.0 ms combined for `fdn4`) and scale linearly without recursion overflow up to 402 nodes (~50 ms combined). The largest share of total compile time is pure-TS SHA-256 canonical hashing (`canonicalSerialization` + multi-signature digesting), which is completely off the audio thread and keeps the compiler 100% browser/Node portable.

---

## 3. Generated Evidence Artifacts

All 9 M2.1 JSON reports and 9 canonical preset IR files were generated via `npm run report:m2-1`:
- `reports/m2_1_validation_report.json`
- `reports/m2_1_primitive_contracts.json`
- `reports/m2_1_dependency_analysis.json`
- `reports/m2_1_cycle_validation.json`
- `reports/m2_1_schedule_validation.json`
- `reports/m2_1_resource_planning.json`
- `reports/m2_1_preset_compilation.json`
- `reports/m2_1_compiler_benchmarks.json`
- `reports/m2_1_legacy_regression.json`
- `reports/ir_examples/*.ir.json` (9 preset IRs)
- `reports/screenshots/m2-1-compiler-inspector.png` & `reports/screenshots/m2-1-compiler-cycle.png`

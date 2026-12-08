# Candles M1.1 — Validation Results & Acceptance Checklist

**Report Source**: `reports/m1_1_validation_report.json`  
**Environment**: Node.js `v22.23.5`, `linux` (`x64`, 4 CPUs)  
**Sample Rates Validated**: `44100 Hz`, `48000 Hz`, `96000 Hz`  
**Git Status**: Sandbox container has no `.git` repository (`commit: unavailable`).

---

## 1. Executive Summary of Measured Results

| Verification Domain | Result | Evidence |
|---|---|---|
| TypeScript (`npm run lint`) | **PASS** | `tsc --noEmit` exit `0` |
| Production Build (`npm run build`) | **PASS** | `vite build` exit `0` |
| Headless DSP Test Suite (`npm test`) | **29 / 29 PASS** | `0` failed, `0` skipped (`9.51 s`) |
| Stereo Routing Matrix (`L=0.25, R=-0.75, limiter=0`) | **8 / 8 PASS** | `maxError = 0` on all 8 canonical routes |
| Matrix Math & Runtime Validation | **5 / 5 PASS** | `max|A^T A - I| = 0`, `energyRatio = 1.000000`, `maxRuntimeError = 2.384e-8` |
| Built-in Presets (44.1 / 48 / 96 kHz) | **9 / 9 PASS** | `0` errors, `0` warnings, `0` runtime faults, finite non-zero IRs |
| Factory Macros | **4 / 4 PASS** | `0` errors, `0` warnings, finite non-zero output |
| State Lifecycle & Orphan GC | **PASS** | Verified create, reuse, `UPDATE_PARAMS`, destroy, `audioFiles` GC, reset |
| Worklet VM Bit-Exact Parity | **PASS** | `WORKLET_CODE` in Node VM matches direct `ReverbDspKernel` bit-for-bit |

---

## 2. Stereo Routing Verification (`L = 0.25`, `R = -0.75`, `limiter = 0`)

| Source | Target | Expected (L, R) | Actual (L, R) | Max Error | Status |
|---|---|---:|---:|---:|---|
| `both` | `both` | `(0.25, -0.75)` | `(0.25, -0.75)` | `0` | PASS |
| `l` | `l` | `(0.25, 0)` | `(0.25, 0)` | `0` | PASS |
| `r` | `r` | `(0, -0.75)` | `(0, -0.75)` | `0` | PASS |
| `l` | `r` | `(0, 0.25)` | `(0, 0.25)` | `0` | PASS |
| `r` | `l` | `(-0.75, 0)` | `(-0.75, 0)` | `0` | PASS |
| `l` | `both` | `(0.25, 0.25)` | `(0.25, 0.25)` | `0` | PASS |
| `r` | `both` | `(-0.75, -0.75)` | `(-0.75, -0.75)` | `0` | PASS |
| `mono_sum` | `both` | `(-0.25, -0.25)` | `(-0.25, -0.25)` | `0` | PASS |

---

## 3. Orthogonal & Reference Matrix Verification (`decay = 1.0`)

| Matrix | Size | `max\|A^T A - I\|` | Energy Ratio L | Energy Ratio R | Max Runtime Error | Status |
|---|---:|---:|---:|---:|---:|---|
| Identity 4x4 | 4 | `0` | `1.000000` | `1.000000` | `2.384e-8` | PASS |
| Zero 4x4 | 4 | N/A | `0.000000` | `0.000000` | `0` | PASS |
| Permutation 4x4 | 4 | `0` | `1.000000` | `1.000000` | `2.384e-8` | PASS |
| Hadamard 4x4 (normalized) | 4 | `0` | `1.000000` | `1.000000` | `2.384e-8` | PASS |
| Householder 8x8 (normalized) | 8 | `0` | `1.000000` | `1.000000` | `2.384e-8` | PASS |

---

## 4. Built-in Presets Verification (48 kHz Impulse Response, 1.0 s)

| Preset | Nodes | Edges | Errors | Warnings | Faults | Peak Amp | Energy (L) | Buffer (MB) | Per-Block (µs) | RTF (48 kHz) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Schroeder Reverb | 8 | 10 | 0 | 0 | 0 | `0.761594` | `0.890903` | `3.662` | `714.67` | `3.73x` |
| Simple Echo | 4 | 4 | 0 | 0 | 0 | `0.761594` | `1.032863` | `0.732` | `385.11` | `6.92x` |
| 4x4 FDN Reverb | 9 | 17 | 0 | 0 | 0 | `0.761594` | `3.075581` | `2.930` | `1118.75` | `2.38x` |
| Simple Chorus | 5 | 5 | 0 | 0 | 0 | `0.604368` | `0.821108` | `0.732` | `428.21` | `6.23x` |
| Early Reflections & Diffusion | 7 | 7 | 0 | 0 | 0 | `0.604368` | `0.406012` | `2.197` | `708.14` | `3.77x` |
| Shimmer Echo | 6 | 7 | 0 | 0 | 0 | `0.664037` | `0.440945` | `1.465` | `759.54` | `3.51x` |
| Tape Echo | 8 | 9 | 0 | 0 | 0 | `0.761594` | `0.705177` | `0.732` | `856.66` | `3.11x` |
| Shimmer Reverb | 9 | 16 | 0 | 0 | 0 | `1.000000` | `143.91032` | `2.930` | `1333.58` | `2.00x` |
| Giant Space (FDN-8) | 15 | 32 | 0 | 0 | 0 | `0.705534` | `10.95014` | `5.859` | `2226.31` | `1.20x` |

---

## 5. Acceptance Criteria Checklist

- [x] Full technical inventory & coverage table of all 29 existing DSP primitives (`docs/M1_1_RUNTIME_FOUNDATION.md`)
- [x] Zero new DSP node types introduced; existing UI, visual editor, presets, macros, analysis, and audio playback preserved
- [x] Unified, typed, serializable `DspGraph` contract (`schemaVersion: 1`) shared across real-time AudioWorklet, offline IR analyzer, and Node.js tests
- [x] Unambiguous stereo channel routing (`both`, `l`, `r`, `mono_sum` -> `both`, `l`, `r`, fan-in, fan-out, order-independence) numerically validated
- [x] Centralized port resolution + backward-compatible legacy handle/parameter migration
- [x] Explicit DSP state lifecycle (create, reuse, `UPDATE_PARAMS`, reinit, orphan & `audioFile` GC, preset reset)
- [x] Visual vs parametric vs structural change separation (`TopBar` / `AudioEngine.syncVisualGraph`)
- [x] Category-aware bypass semantics with internal state freeze and algebraic loop detection on bypassed causal delays
- [x] Structural graph validator (`ERROR` / `WARNING` / `INFO`), causality vs stability distinction, and last-valid-graph preservation on errors
- [x] Empirical characterization of legacy Jacobi 1-sample-per-hop temporal semantics
- [x] Headless Node.js DSP test suite across `44.1 / 48 / 96 kHz` and variable block sizes (`32 / 64 / 128 / 256`) + VM worklet parity
- [x] Matrix validation (Identity, Zero, Permutation, Hadamard 4x4, Householder 8x8)
- [x] Safe sandboxed math expression parser/evaluator (removed `new Function()`) + numerical fault protection
- [x] All 9 presets & 4 factory macros audited, confirmed bugs fixed (including Tape Echo 2-input bug and Schroeder all-pass unity energy bug), and verified
- [x] C++ exporters (`cppGenerator.ts` & `exportCpp.ts`) audited and annotated with honest experimental disclaimers
- [x] Efficiency & memory diagnostic completed + per-sample heap allocations eliminated in runtime kernel
- [x] CI workflow (`.github/workflows/ci.yml`) + reproducible validation report (`reports/m1_1_validation_report.json`)
- [x] All 6 required documentation files created in `docs/`
- [ ] Dedicated git branch & PR creation — *not executable inside this sandbox workspace because `.git` does not exist; ready for branch commit once synced to GitHub.*

---

## 6. Known Limitations (Honest Scope Boundaries)

1. **Legacy Jacobi 1-Sample-Per-Hop Semantics**: Preserved intentionally in M1.1; parallel branches of unequal hop count remain misaligned by 1 sample per hop difference until the M2 Causal Graph Compiler.
2. **Experimental C++ Exporters**: `cppGenerator.ts` and `exportCpp.ts` are legacy scaffolds and are not bit-equivalent to the runtime.
3. **High-Sample-Rate Headroom on `Giant Space (FDN-8)`**: At `96 kHz`, `Giant Space (FDN-8)` measures `2254.86 µs/block` against a `1333.33 µs` real-time budget (`0.59x` RTF) and allocates `12.288 MB` of circular delay buffers in JS/Node; buffer tightening and coefficient caching are queued for M1.2.

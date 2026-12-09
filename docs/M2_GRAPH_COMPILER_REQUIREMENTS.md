# M2 Graph Compiler Requirements — Qualified Status (M2.1 Complete -> M2.2 Handoff)

**Status:** **M2.1 Graph IR, Dependency Analysis & Causality Compiler Implemented (Compile-Only)** — Causal Execution Engine deferred to M2.2; AudioWorklet & Acoustic Migration deferred to M2.3.  
**Baseline Foundation:** M1.1 (DSP Contract) + M1.2 (Mathematical Stability & Memory Policy) + M1.3 (Acoustic Validation) + M1.3.1 (Acoustic Integrity & Golden Baseline) + **M2.1 (`candles-compiler-m2.1.0`, IR Schema v1)**

---

## 1. Verified Limitations of `legacy_jacobi_1sample`

Candles M1.1–M2.1 intentionally preserve `legacy_jacobi_1sample` for live AudioWorklet playback and offline acoustic analysis so all presets, snapshots, and the M1.3.1 Golden Acoustic Baseline (`reports/baselines/m1_3_1/`) remain **9/9 `bit_exact`** (`maxSampleAbsDiff = 0`, verified via `npm run baseline:verify`). As quantified by the M1.3.1-N temporal reference fixtures (`reports/m1_3_1_m2_reference_manifest.json` and `tests/baseline/m2TemporalFixtures.test.ts`), Jacobi 1-sample hop execution exhibits three structural limitations that M2 solves across M2.1–M2.3:

1. **Path-Dependent Hop Misalignment:** Every directed edge adds 1 sample of latency, splitting parallel feedforward paths of unequal hop count (e.g., 1-hop vs 3-hop paths split a single impulse by 2 samples, causing unintended comb filtering when mixed).
2. **Coupled Loop Latency:** Explicit feedback loops accumulate $H$ samples of implicit hop latency ($D_{\text{eff}} = D + H$), coupling pitch/resonance tuning to node count.
3. **Interpreted Object Overhead:** Sample-by-sample interpretation over JS node objects limits throughput and prevents direct lowering to WASM/C++/MCU targets.

---

## 2. Refined Direct Feedthrough Model — Implemented in M2.1

As implemented in `src/dsp/compiler/contract/primitiveContracts.ts` (all 29 primitives audited in `docs/PRIMITIVE_TEMPORAL_CONTRACTS.md` and `docs/DIRECT_FEEDTHROUGH_ANALYSIS.md`), direct feedthrough is resolved dynamically per port, parameter value, bypass flag, mix/gain, CV modulation, and state split:

| Condition | Direct Feedthrough? | M2.1 Implementation Status |
|---|---|---|
| **Any bypassed audio processor** (`bypassed: true`) | **Yes (100% pass-through)** | **Implemented & verified:** forces `supportsStateSplit = false`, emits `BYPASS_INVALIDATES_CAUSALITY` + `ALGEBRAIC_CYCLE` if closing a loop. |
| **Schroeder `allpass`** ($y[n] = -g x[n] + d[n]$) | **Parameter-dependent** | **Implemented & verified:** instantaneous iff $g \neq 0$ or `param-gain` CV-modulated; pure $z^{-D}$ when statically $g = 0$. |
| **`delay` / `comb` / `modDelay` / `multitap` / `earlyReflections`** | **Port- & parameter-dependent** | **Implemented & verified:** audio input is $z^{-D}$ ($D \ge 1$) via `READ_STATE`/`WRITE_STATE`; read-pointer CV ports (`in-2`, `param-delayMs`, etc.) are instantaneous on `READ_STATE`. |
| **Dry/Wet mix primitive** (`pitchShift`) | **Mix-dependent** | **Implemented & verified:** instantaneous iff `mix < 1` or `param-mix` CV-modulated; pure $z^{-D}$ when statically `mix === 1`. |
| **Filters & matrices** (`lpf`, `hpf`, `biquad`, `svf`, `dcBlocker`, `shelf`, `fdn4`, `fdn8`) | **Always instantaneous** | **Implemented & verified:** lowered as `ROUTE_SIGNAL` -> `COMPUTE` with per-port output slots for `fdn4`/`fdn8`. |
| **`math` / `gain` / `mixer` / `pan` / `midSide` / `stereoWidth` / `envelope`** | **Port- & expression-dependent** | **Implemented & verified:** `math` parses AST variable references (`a`..`d`); conservative fallback if unparseable. |

---

## 3. SCC vs. Instantaneous Dependency Graph — Implemented in M2.1

Implemented in `src/dsp/compiler/analysis/dependencyGraph.ts`, `stronglyConnectedComponents.ts`, `algebraicCycles.ts`, and `scheduling/topologicalSort.ts` (documented in `docs/ALGEBRAIC_CYCLE_DETECTION.md` and `docs/CAUSAL_SCHEDULING_SPECIFICATION.md`):

1. **State Split:** All 7 delay-bearing primitives lower to explicit `READ_STATE` and `WRITE_STATE` operations linked by `state_read_before_write` (within-sample) and `previous_state` ($z^{-1}$, cross-sample).
2. **Instantaneous Subgraph ($G_{\text{inst}}$):** Contains only `instantaneous_signal`, `instantaneous_param`, and `state_read_before_write`.
3. **Iterative Tarjan SCC + Deterministic Kahn Sort + 6-Invariant Verifier:** Detects mixed-SCC instantaneous subcycles without false negatives (verified on 8 canonical cases + 50 seeded random graphs vs an independent 3-color DFS oracle) and produces permutation-invariant schedules verified on all 9 built-in presets (`9/9 PASS`).

---

## 4. Explicit, Non-Silent Temporal Semantics Migration

- **M2.1 Delivered:** `TEMPORAL_SEMANTICS_REGISTRY` (`legacy_jacobi_1sample` executable, `causal_topological_v1` compile-only), strict `validateSnapshotCompatibility()` guarding cross-semantics comparisons, non-mutating compiler diagnostics (`LEGACY_ONLY_GRAPH`), and compile-only Graph Compiler Inspector drawer (`CompilerInspectorPanel.tsx`).
- **M2.3 Target:** Explicit user-confirmed migration workflow from `legacy_jacobi_1sample` to `causal_topological_v1` backed by side-by-side A/B acoustic diffs against `reports/baselines/m1_3_1/`.

---

## 5. Staged M2 Qualification Roadmap

1. **M2.1 (COMPLETE — Graph IR & Causality Compiler):** Pure-TS Graph IR v1 lowering, 29 primitive contracts, $G_{\text{inst}}$ cycle analysis, deterministic Kahn scheduler + 6-invariant verifier, honest resource planner, SHA-256 canonical serialization, compile-only Inspector drawer, 131 passing tests, 9/9 `bit_exact` legacy verification, and Playwright qualification.
2. **M2.2 (NEXT — JS Causal Execution Engine):** See `docs/M2_2_CAUSAL_EXECUTION_PLAN.md`. Flat typed-array zero-allocation executor of `CompiledGraphIR`, qualified against all 8 M1.3.1-N temporal fixtures and analytical reference DSP models (`< -100 dB` RMS error).
3. **M2.3 (FOLLOWING — Integration & Acoustic Regression):** AudioWorklet + offline Analysis Lab integration, explicit project migration UI, Golden Acoustic Baseline A/B shift documentation, Chromium qualification, and real-time throughput benchmarks.
4. **Post-M2.3 (Native / WASM / MCU Backends):** Lower the exact validated Graph IR v1 (see conceptual layout in `docs/GRAPH_IR_SERIALIZATION.md`) to C++20/WASM/MCU only after M2.2 and M2.3 pass.

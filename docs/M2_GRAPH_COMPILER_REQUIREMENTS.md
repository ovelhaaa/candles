# M2 Graph Compiler Requirements — Handoff from M1.3

**Status:** Requirements & Architecture Handoff Document (No M2 implementation included in M1.3)  
**Baseline Foundation:** M1.1 (DSP Contract) + M1.2 (Mathematical Stability & Memory Policy) + M1.3 (Acoustic Validation & Project Reproducibility)

---

## 1. Why M2 Is Needed (Verified Limitations of `legacy_jacobi_1sample`)

Candles M1.1–M1.3 intentionally preserved `legacy_jacobi_1sample` execution semantics to keep all presets and regression baselines stable while establishing mathematical correctness and acoustic measurement. As documented in M1.1–M1.3, Jacobi 1-sample hop execution introduces three known limitations that M2 must resolve:

1. **Path-Dependent Hop Misalignment:** Every node boundary adds 1 sample of latency, so parallel dry/wet branches of different node depths misalign by $k$ samples (causing unintended comb-filtering when summed in a mixer).
2. **Implicit Loop Delays:** External feedback loops receive $H$ samples of implicit hop latency ($D_{\text{eff}} = D + H$), coupling loop tuning to topological hop count.
3. **Dynamic Allocation / Interpretation Overhead:** Executing a normalized graph directly via JS object lookup per sample limits throughput compared to a compiled flat schedule or lowered C++/WASM/MCU target.

---

## 2. Hard Requirements for the M2 Graph Compiler

### 2.1 Explicit Temporal Semantics Versioning
- Keep `legacy_jacobi_1sample` intact as an explicit, selectable compatibility mode so every saved `CandlesProject` v1 (`metadata.temporalSemantics = 'legacy_jacobi_1sample'`) continues to reproduce bit-identically.
- Introduce a new explicit semantics tag (e.g., `causal_topological_v1`) where acyclic paths execute in topological order with **zero** implicit hop latency, and feedback cycles require at least one explicit causal unit-delay or non-bypassed delay primitive (`delay`, `modDelay`, `comb`, `multitap`, `fdn4` feedback boundary).

### 2.2 Algebraic Loop Detection & Scheduling
- Reject zero-delay algebraic loops (including cycles broken only by `allpass` with $g \neq 0$, which has a direct $-g\,x[n]$ feedthrough path, or bypassed delay nodes) during compilation with explicit `ERROR` diagnostics pointing to the cycle edges.
- Emit a deterministic flat execution schedule (Graph IR) with statically resolved buffer indices, channel routing plans, and matrix fast-path opcodes (preserving M1.3.0's strict `===` exactness rule).

### 2.3 Preservation of M1.2 & M1.3 Guarantees
The M2 compiler and any generated backend (JS/AudioWorklet, C++, WASM, MCU) MUST preserve:
1. **Single Normative Policy Parity:** All post-CV parameter bounds (`PARAMETER_POLICIES`), smoothing constants, and circular-buffer safety margins (`bufferPolicy.ts`).
2. **Zero In-Loop Allocations:** Strictly zero heap allocations or buffer reallocations inside `processBlock()`; out-of-loop safe resize + throttled `BUFFER_LIMIT_HIT` diagnostics.
3. **Acoustic Regression Equivalence:** Use M1.3's acoustic analysis core (`runAcousticAnalysis`) as an automated acceptance gate comparing `legacy_jacobi_1sample` vs `causal_topological_v1` across all 9 presets (expected predictable dry/wet alignment improvement with zero stability regressions, verified via A/B snapshot deltas).
4. **C++ / WASM / MCU Export Parity:** Lower the same Graph IR into C++ (replacing the current preliminary template generator in `src/utils/cppGenerator.ts`) and verify bit-level or `< -100 dB` RMS parity against the headless JS/WASM reference kernel.

---

## 3. Recommended M2 Verification Pipeline

1. **IR Determinism Tests:** Identical normalized graphs (regardless of UI coordinates or node array order) produce identical Graph IR hashes.
2. **Causality & Cycle Tests:** Extend M1.1's `tests/graph/validation.test.ts` causality cases directly against the M2 scheduler.
3. **Acoustic A/B Gate:** Run M1.3's `reports/m1_3_acoustic_metrics.json` & `reports/m1_3_experiments.json` suite against compiled graphs to verify RT60, octave-band decay, NED, and stereo transfer matrix invariants automatically in CI.

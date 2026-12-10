# CANDLES — Executor Parameter Lifecycle & Mutability Contract

**Milestone:** M2.2  
**Evidence Report:** `reports/m2_2_parameter_lifecycle.json`  
**Source:** `src/dsp/compiler/contract/parameterMutability.ts`, `src/dsp/executor/runtime/causalExecutor.ts`

---

## 1. Parameter Update Classification (`ParameterUpdateAction`)

Every runtime call to `executor.updateParameter(nodeId, paramName, nextValue)` classifies the edit deterministically before mutating any state:

| Action | Applied? | Meaning |
|---|---|---|
| `hot_update_only` | `true` | Value clamped via M1.2 `PARAMETER_POLICIES` and written directly (or smoothly ramped) into `paramTarget[idx]` with zero recompilation or buffer allocation. |
| `buffer_resize_required` | `true` (outside hot loop) | Requested delay time exceeds current circular buffer capacity under `flexible` profile; executor resizes the buffer cleanly outside `processBlock()`, chronologically preserving existing delay history. |
| `recompile_required_causality_change` | `false` | Under exact causality mode (`conservativeCausality: false`), the new value invalidates a recorded `CausalityAssumption` (e.g., changing `allpass.gain` from `0` to `0.5` introduces direct feedthrough, or reducing `multitap.t1` below 1 sample). Caller must recompile the graph and optionally call `transferCompatibleStateFrom()`. |
| `recompile_required_structural` | `false` | Parameter alters compiled structural bindings (e.g., expression AST rewrite or matrix dimension mismatch). |
| `invalid_update` | `false` | Unknown `nodeId`, unknown `paramName` (`M2.2.0-D`), non-finite scalar, or invalid value kind. Rejected safely without mutating runtime state. |

---

## 2. Exact vs Conservative Causality Trade-Off (`M2.2.0-C`)

- **Exact Mode (`conservativeCausality: false`, default):** Analyzes actual parameter values to minimize false-positive cycle rejections and records every conditional assumption in `GraphIR.causalityAssumptions`. Updating `allpass.gain` from `0 -> 0.5` returns `recompile_required_causality_change` (`applied: false`) so an algebraic cycle can never be introduced silently at runtime.
- **Conservative Mode (`conservativeCausality: true`):** Assumes worst-case direct feedthrough for conditional primitives at compile time. Graphs with conditional feedback loops are rejected up front, while valid graphs permit hot parameter updates (`allpass.gain: 0 -> 0.5` returns `hot_update_only`, `applied: true`) without requiring recompilation.

---

## 3. Single-Step-Per-Sample Exponential Parameter Smoothing

When `enableParamSmoothing: true`:
- Each smoothable parameter uses the exact time constant defined in `SMOOTHING_MS_BY_NODE_TYPE` (`src/dsp/primitives/numericalPolicy.ts`), e.g., `fdn4.decay = 8 ms` ($\alpha = 1 - e^{-1 / (0.008 \cdot f_s)}$).
- Smoothers advance in a single pass at the top of each sample **before** instruction execution—never inside individual `READ_STATE` / `COMPUTE` / `WRITE_STATE` operations or per-channel matrix rows.
- **Verified proof (`m2_2_parameter_lifecycle.json`):** Updating `fdn4.decay` from `0.2 -> 0.8` @ `48 kHz` produces sample 0 = `0.20156047` (exact analytical `0.20156047`, `absDiff = 0`), converging monotonically without zipper discontinuities or double-stepping.
- Under `diagnosticMode: true`, `doubleSmoothingViolations` is continuously asserted to remain `0`.

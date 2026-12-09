# CANDLES — M2.2 Causal Execution Engine Plan

**Status:** Forward Engineering Plan (Handoff from Completed M2.1)  
**Prerequisite Completed:** M2.1 Graph IR (`CompiledGraphIR` v1), 29 Primitive Temporal Contracts, Dependency Analysis, Algebraic Cycle Detector, Deterministic Kahn Scheduler + 6-Invariant Verifier, Resource Planner, and Canonical Serialization.

---

## 1. Objective of Milestone M2.2

Implement the **Causal Execution Engine** (`causal_topological_v1`) that executes validated `CompiledGraphIR` artifacts sample-by-sample in deterministic JavaScript/TypeScript — first offline and in unit/reference math validation — without yet replacing the user-facing default `legacy_jacobi_1sample` playback mode (which is integrated and acoustically qualified in M2.3).

---

## 2. Planned M2.2 Architecture

1. **Flat Typed-Array Execution Context (`src/dsp/executor/causalRuntime.ts`):**
   - Pre-allocates all `signalSlots` (`Float32Array` L/R), `parameterSlots` (current + smoothed values via M1.2 `PARAMETER_POLICIES`), `stateSlots` (contiguous typed arrays), and `bufferSlots` (circular `Float32Array` delay lines sized via `bufferPolicy.ts`).
   - Enforces **zero heap allocations inside `processSample()` and `processBlock()`**.
2. **Compiled Operation Dispatch:**
   - Translates `schedule.orderedOpIds` into a flat instruction tape (`READ_STATE`, `ROUTE_SIGNAL`, `COMPUTE`, `WRITE_STATE`) indexed by integer slot offsets (no string lookups or Map/Object traversal in the hot loop).
   - Preserves exact mathematical equations of all 29 primitives from `public/dsp/reverbKernel.js` while obeying explicit `READ_STATE` -> `COMPUTE` -> `WRITE_STATE` causality.
3. **Parameter & Bypass Lifecycle Parity:**
   - Consumes `classifyParameterUpdateImpact()` from M2.1:
     - `runtime_mutable`: updates parameter slot in place without halting audio.
     - `conditional`: triggers buffer resize outside `processBlock()` or recompiles IR if direct feedthrough changes (e.g., `allpass.gain` crossing 0, `pitchShift.mix` crossing 1, or `bypassed` toggle).
     - `structural`: compiles new IR off-thread and crossfades/swaps atomically.
   - Refuses to execute any `CompiledGraphIR` whose `schedule === null` or whose `integrityHashSha256` / `verifyExecutionSchedule()` fails.

---

## 3. Mandatory M2.2 Qualification Gates

1. **M1.3.1-N Temporal Reference Fixtures (`tests/baseline/m2TemporalFixtures.test.ts`):**
   - Parallel 1-hop vs 3-hop feedforward chains align to exact sample 0 (zero comb splitting).
   - Nominal delay arrival equals exact $D$ samples (eliminating Jacobi $+H$ hop latency).
   - Feedback loop period equals exact delay $D$ samples without hop coupling.
   - Mixed-SCC instantaneous subcycles and bypassed-delay loops are refused prior to execution.
2. **Mathematical Reference Models:**
   - Analytical impulse response comparison (`< -100 dB` RMS error) for biquad/SVF filters, Schroeder allpass ($H(z) = \frac{-g + z^{-D}}{1 - g z^{-D}}$), feedback comb, Hadamard `fdn4`/`fdn8`, and parallel dry/wet paths.
3. **Zero-Fault Numerical Stability:**
   - 30-second limiter-OFF decay verification on all 9 factory presets under `causal_topological_v1`, plus CV modulation, bypass, and panic/reset recovery tests.
4. **Legacy Preservation:**
   - `npm run baseline:verify` continues to verify **9 / 9 `bit_exact`** for `legacy_jacobi_1sample` throughout M2.2.

---

## 4. Deferred to M2.3 & Beyond

- **M2.3 (Integration & Acoustic Regression):** AudioWorklet integration, offline Analysis Lab engine selection (`legacy_jacobi_1sample` vs `causal_topological_v1`), explicit user migration UI with A/B acoustic diff reports against `reports/baselines/m1_3_1/`, Chromium qualification, and real-time throughput benchmarks.
- **Post-M2.3 (Native Backends):** C++20 / WebAssembly / MCU code generation directly from validated `CompiledGraphIR` v1 artifacts.

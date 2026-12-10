# CANDLES — Milestone M2.3 Integration & Migration Plan

**Target Milestone:** M2.3 — AudioWorklet Integration, Explicit Project Migration & Browser Qualification  
**Predecessor:** M2.2 (`candles-compiler-m2.2.0`, `candles-causal-executor-m2.2.0`, Graph IR Schema v2)

---

## 1. Objectives for M2.3

Milestone M2.2 qualified `CandlesCausalExecutor` in headless and offline environments without altering live playback or legacy baselines. Milestone M2.3 will integrate causal execution into the full interactive application cleanly and non-destructively:

1. **AudioWorklet Dual-Engine Runtime:**
   - Bundle `CandlesCausalExecutor` into the `AudioWorkletProcessor` alongside legacy `ReverbDspKernel` behind an explicit engine selector (`legacy_jacobi_1sample` vs `causal_topological_v1`).
   - Transmit compiled `GraphIR` Schema v2 payloads (with `validateGraphIRForExecution()` verification inside the Worklet) over `MessagePort`, using `transferCompatibleStateFrom()` on hot recompiles to prevent audio clicks/tail drops.
   - Route hot parameter edits through `executor.updateParameter()` and handle `recompile_required_causality_change` / `buffer_resize_required` cleanly from the main thread.
2. **Analysis Panel UI & Side-by-Side Legacy/Causal A/B Mode:**
   - Expose `temporalSemantics` (`Legacy Jacobi` vs `Causal Topological v1`) and `conservativeCausality` in the Acoustic Analysis Panel and Web Worker (`analysisWorker.ts`).
   - Support direct A/B comparison snapshots between legacy and causal renders of the same graph, visually highlighting onset shift ($\Delta$ samples), T20/T30 deltas, and IR compilation signatures.
3. **Explicit Legacy Project Compatibility & Migration:**
   - Versioned project files saved prior to M2.3 default to `temporalSemantics: 'legacy_jacobi_1sample'` so existing patches sound bit-identical on load.
   - Provide an explicit, opt-in **"Upgrade to Causal Topological v1"** action that compiles the graph, surfaces any newly detected `ALGEBRAIC_CYCLE` diagnostics with node/edge highlighting, and allows instant A/B preview before committing.
4. **Promoted Frozen Causal Baseline & Browser Qualification:**
   - Promote provisional `reports/baselines/m2_2_causal/manifest.json` to a full frozen M2.3 causal baseline after Chromium/WebKit/Firefox AudioWorklet verification and acoustic sign-off (especially on `shimmer-echo` and `shimmer-reverb` pitch-shift loop tuning).
   - Measure real browser AudioWorklet callback timing (`128`-sample render quantum jitter, underrun count, parameter automation latency) and update CI browser qualification gates.
5. **C++ Codegen Readiness Validation:**
   - Validate that `GraphIR` Schema v2 (`StateSlot.fields`, `ParameterSlot.value`, flat `PreparedInstruction` opcodes) maps 1:1 to a zero-allocation C++20 `processBlock()` backend in M3 without further IR schema breaks.

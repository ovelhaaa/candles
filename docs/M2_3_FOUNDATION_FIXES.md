# Candles M2.3.0 — Foundation Fixes & Pre-Integration Qualification

Before integrating the causal executor into the real-time AudioWorklet, Milestone M2.3 resolved six foundational technical debts identified in the M2.2 audit (`M2.3.0-A` through `M2.3.0-F`). All fixes are covered by automated tests in `tests/integration/` and verified in `reports/m2_3_foundation_fixes_report.json` and `reports/m2_3_parity_report.json`.

---

## M2.3.0-A — Causality-Safe State Transfer (`src/dsp/executor/runtime/causalExecutor.ts`)

### Problem
In M2.2, `CandlesCausalExecutor.transferCompatibleStateFrom()` could carry over smoothed parameter values (`smoothedParams`) across plan transitions even when the parameter crossed a causality / direct-feedthrough boundary (for example, `allpass.gain` changing `0.7 -> 0` where zero-feedthrough was assumed by the new causal schedule, `pitchShift.mix` changing `0.5 -> 1.0`, `mixer.gain1..4` changing `1 -> 0`, or `fdn4/fdn8.decay` changing `0.8 -> 0`). Carrying the old nonzero smoothed value into sample 0 would violate the compiled causal contract during the smoothing transient.

### Fix
`transferCompatibleStateFrom()` now inspects every node and parameter slot against explicit causality-boundary rules:
- **Sample-rate mismatch** forces a complete global reset (`compatible = false`).
- **Causality-boundary parameters** (`allpass.gain === 0`, `pitchShift.mix === 1`, `mixer.gain1..4 === 0`, `fdn4/fdn8.decay === 0`, `delay/modDelay.delayMs <= 0`, or toggled `bypassed` state) reset their smoothed parameter immediately to the target value rather than inheriting a stale non-zero smoothed state.
- **CV modulation wiring changes** (both param-level `cvSlot >= 0` and node-level `in-2` modulation port edges in `ir.routingDescriptors`) invalidate incompatible parameter smoothing cleanly.
- **`audioFile` assets and playback cursors** survive compatible structural swaps without re-transferring large PCM buffers.

### Evidence (`reports/m2_3_foundation_fixes_report.json`, `tests/integration/stateTransfer.test.ts` — 7/7 PASS)
- `allpass.gain` `0.7 -> 0`: sample 0 direct feedthrough = `0` (`resetParams: ["gain"]`).
- `pitchShift.mix` `0.5 -> 1.0`, `mixer.gain1` `1 -> 0`, `fdn4.decay` `0.8 -> 0`, sample-rate mismatch, bypass/CV wiring toggles, and `audioFile` asset preservation all pass.

---

## M2.3.0-B — Preflight Memory Validation Before Allocation (`src/dsp/executor/memory/preflightValidator.ts`)

### Problem
Allocating large delay ring buffers before checking memory limits risks Worklet OOM crashes or silent partial allocation when a user enters extreme delay values or oversized graphs.

### Fix
Added `preflightValidateIrMemory(ir, options)` which computes exact typed-array byte requirements (state slots, delay ring buffers, scratch buffers, parameter tables, and optional concurrent dual-plan crossfade overhead) **before** allocating any `Float32Array`. Both `CandlesCausalExecutor` construction (`strictPreflight: true`) and `DualEngineProcessorCore.handlePreparePlan()` execute preflight validation first and return structured `PLAN_REJECTED` diagnostics (`MEMORY_BUDGET_EXCEEDED` / `BUFFER_ALLOCATION_LIMIT`) while preserving the active audio plan.

### Evidence (`reports/m2_3_foundation_fixes_report.json`, `tests/integration/memoryPreflight.test.ts` — 5/5 PASS)
- Over-budget candidate (`136,582 B` against `1,024 B` configured budget) rejected **before allocation** with violation: `"Required executor typed-array memory (136582 B) exceeds configured budget (1024 B)."`
- Over-budget candidate during live Worklet playback leaves active causal audio uninterrupted.

---

## M2.3.0-C — Parameter Policy & Non-Allocating Worklet Hot Path (`src/dsp/executor/runtime/parameterPolicy.ts`)

### Problem
Delay-time parameter changes exceeding pre-allocated buffer capacity or crossing direct-feedthrough boundaries cannot safely resize typed arrays inside `AudioWorkletProcessor.process()`.

### Fix
- Added explicit `evaluateCausalParameterPolicy()` classifying every runtime parameter update as `HOT_SAFE`, `CAUSALITY_RECOMPILE_REQUIRED`, or `BUFFER_RESIZE_REQUIRED`.
- Enforced `allowSynchronousResize: false` in the real-time Worklet hot path (`DualEngineProcessorCore`): `updateParameter()` never allocates or resizes ring buffers on the audio thread. Instead, the Worklet emits `PARAMETERS_REJECTED` (`requiresRecompile` / `requiresBufferResize`), prompting `AudioEngine` to recompile off the audio thread in the Compiler Worker and perform an atomic state-preserving swap.

### Evidence (`reports/m2_3_foundation_fixes_report.json`, `tests/integration/parametersAndTelemetry.test.ts` — 3/3 PASS)
- Delay increase beyond allocated ring buffer returns `policyAction: "BUFFER_RESIZE_REQUIRED"` and `bufferResized: false` (zero hot-path allocations).

---

## M2.3.0-D — Complete Multi-Output FDN4 & FDN8 Telemetry (`src/dsp/executor/runtime/causalExecutor.ts`)

### Problem
In M2.2, telemetry capture on multi-output matrix nodes (`fdn4`, `fdn8`) only inspected the primary output channel, hiding peaks or instability on outputs `out-2` through `out-8`.

### Fix
In diagnostic telemetry mode, `CandlesCausalExecutor` records per-output peak telemetry across all 4 outputs of `fdn4` and all 8 outputs of `fdn8`.

### Evidence (`reports/m2_3_foundation_fixes_report.json`)
- `fdn8` diagnostic run (`4096` samples) records all `8` output ports (`out-1` peak `0.513`, `out-2`..`out-8` peaks `0.171`).

---

## M2.3.0-E — Isolated Primitive & Headless-vs-Worklet Core Parity (`reports/m2_3_parity_report.json`)

### Fix
Built a comprehensive parity test harness (`tests/integration/parityLegacyCausal.test.ts`) verifying:
1. **15 isolated primitives** (`delay_cubic`, `delay_linear`, `lpf`, `hpf`, `damping`, `biquad_lowpass`, `allpass`, `comb`, `clamp_tanh`, `tremolo`, `chorus`, `phaser`, `pitchShift`, `fdn4_out1`, `fdn8_out1`) comparing `ReverbDspKernel` (hop-aligned by 2 samples) against `CandlesCausalExecutor`:
   - All 11 LTI/static primitives achieve `maxAbsDiff = 0` (`< 1e-6` tolerance).
   - All 4 LTV modulated primitives match to the exact analytical 1-sample oscillator hop phase offset (`tremolo`: `6.87e-5`, `phaser`: `3.51e-5`, `chorus`: `1.68e-3`, `pitchShift`: `2.31e-2`).
2. **Headless `CandlesCausalExecutor` vs `DualEngineProcessorCore` (AudioWorklet core)**: **9/9 factory presets achieve `maxSampleAbsDiff = 0` (`bit_exact`)** on both Causal and Legacy engines.

---

## M2.3.0-F — Honest Consolidated CI Reporting (`.github/workflows/ci.yml`, `scripts/generate-m2-3-reports.ts`)

### Fix
Replaced optimistic summary flags with an explicit gate-by-gate `overallStatus` aggregator across all 11 qualification gates (`foundationFixes`, `mathematicalAndCoreParity`, `workletProtocolAndTransitions`, `causalFrozenBaseline`, `causalSnapshotsReproducibility`, `projectMigration`, `presetsMatrix9of9`, `acousticInvestigations`, `extendedMultiExcitationStability`, `realBrowserQualification`, `realBrowserBenchmarks`). Any single failing or missing gate forces `overallStatus: "FAIL"` and non-zero CI exit.

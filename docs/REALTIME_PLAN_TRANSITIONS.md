# Real-Time Plan Transitions & Atomic Swaps — Candles M2.3

Every structural graph modification, engine switch, or buffer-resize recompile in Candles M2.3 is applied strictly at an AudioWorklet render-quantum boundary (`128` samples) using one of three explicit transition strategies (`TransitionStrategy`), verified in `tests/integration/workletProtocolAndSwap.test.ts` and `reports/m2_3_transitions_report.json`.

---

## Supported Transition Strategies

### 1. `state_preserving_swap` (Default for Compatible Causal Edits)
- **Mechanism**: At the quantum boundary, `next.executor.transferCompatibleStateFrom(activeCausal)` copies compatible delay ring buffers, filter states, LFO/oscillator phases, smoothed parameter states (subject to M2.3.0-A causality-boundary reset rules), and `audioFile` playback cursors into the newly prepared executor, then disposes the old executor and swaps references atomically.
- **When Used**: Structural graph edits, node additions/removals, bypass toggles, or delay buffer resizes under `causal_topological_v1` where preserving reverb tails is desirable.
- **Causality Safety**: Parameters crossing direct-feedthrough boundaries (e.g., `allpass.gain -> 0`, `pitchShift.mix -> 1`, `mixer.gain -> 0`, `fdn.decay -> 0`) reset immediately so zero-feedthrough invariants hold on sample 0 of the new plan.

### 2. `linear_crossfade`
- **Mechanism**: Retains the outgoing causal executor (`outgoingCausal`) alongside the newly activated `activeCausal` for a short equal-duration linear crossfade window (`CROSSFADE_SAMPLES = 256` samples, ~5.33 ms at 48 kHz). During each sample `k` of the crossfade:
  ```
  alpha = k / N
  out = (1 - alpha) * out_old + alpha * out_new
  ```
  After sample `N`, `outgoingCausal.dispose()` releases the outgoing typed arrays.
- **Memory Accounting**: Preflight validation checks whether `activeBytes + candidateBytes <= memoryBudgetBytes` before allowing concurrent dual-plan execution.
- **Measured Result (`reports/m2_3_transitions_report.json`)**: `crossfadeMaxSampleStep = 0` on steady-state equivalent plans (click-free continuity verified).

### 3. `fade_out_swap_fade_in` (Engine Switches & Memory-Constrained Fallback)
- **Mechanism**: Smoothly fades the outgoing plan to zero over `FADE_OUT_IN_SAMPLES = 128` samples, disposes the outgoing executor to free memory before activating the incoming plan, and fades the incoming plan in over `128` samples.
- **Automatic Memory-Constrained Fallback**: If `linear_crossfade` is requested but `activeBytes + candidateBytes > memoryBudgetBytes` (while `candidateBytes <= memoryBudgetBytes`), `DualEngineProcessorCore` **automatically downgrades** to `fade_out_swap_fade_in` and reports `actualTransitionStrategy: "fade_out_swap_fade_in"` in `PLAN_ACTIVATED` (`reports/m2_3_transitions_report.json`: `memoryConstrainedFallbackActualStrategy: "fade_out_swap_fade_in"`).
- **Engine Switches**: Switching between `legacy_jacobi_1sample` and `causal_topological_v1` avoids arbitrary state aliasing across incompatible temporal semantics by performing clean fade-in/out activation while retaining `audioFile` assets.

---

## Transactional Candidate Preparation & Rejection Guarantees

1. **Failure Never Touches Active Plan**: If `PREPARE_PLAN` fails preflight validation, sample-rate check, or executor construction, `activeCausal` / `legacyKernel` is never modified or disposed.
2. **Last-Valid-Plan Preservation on Algebraic Cycles**: Verified both headlessly (`tests/integration/workletProtocolAndSwap.test.ts`) and in real Chromium (`reports/m1_3_1_browser_verification.json`):
   - Active `4x4 FDN Reverb` plan at revision `17` remains active (`activePlanRevOnCycle: 17`, `runtimeStateOnCycle: "REJECTED"`, `activeDiffersFromEditing: true`) when bypassing delay `d1` creates a zero-delay algebraic feedback cycle.
   - Exciting the Worklet during the rejected state still produces real continuous audio (`retainedPeak: 0.739046`, `0` faults).
   - Un-bypassing `d1` automatically compiles the restored valid graph and transitions smoothly back to `ACTIVE` (`activeDiffersFromEditing: false`).

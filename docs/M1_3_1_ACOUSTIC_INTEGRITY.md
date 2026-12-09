# M1.3.1 — Acoustic Integrity & Scientific Methodology

**Milestone:** M1.3.1 — Acoustic Integrity & Release Qualification  
**Runtime Version:** `candles-m1.3.1` (`acousticMetricsVersion: 'm1.3.1'`)  
**Temporal Semantics:** `legacy_jacobi_1sample` (unchanged; zero DSP primitive math regressions)

---

## 1. Purpose

Milestone M1.3.1 resolves scientific, mathematical, and operational integrity gaps identified after M1.3 so that Candles' acoustic validation laboratory can serve as a trustworthy measurement instrument before introducing the future M2 causal Graph Compiler.

No new DSP modules, no new reverb presets, no subjective preset tuning, and no M2 Graph Compiler implementation are included in this milestone.

---

## 2. Stereo Transfer Matrix & Superposition Integrity (M1.3.1-A)

In `stereo-matrix` mode, `renderNormalizedGraphOffline` now executes three deterministic zero-state passes:

1. **Simultaneous dual-channel pass** (`L + R` excited simultaneously) — produces the primary response `(channelL, channelR)`.
2. **Left-only pass** — produces `(hLL, hRL)`.
3. **Right-only pass** — produces `(hLR, hRR)`.

### Key Scientific Guarantees
- **No false linear superposition on nonlinear/LTV/unknown systems:** Primary `(channelL, channelR)` ALWAYS reflects the genuine simultaneous dual-channel response (`primaryResponseMethod: 'simultaneous_capture'`).
- **Superposition discrepancy quantification:** Computes `superpositionDifferencePeak = max |y_sim - (y_L + y_R)|` and relative error `superpositionDifferenceRel`, exposing coupled stereo nonlinearities (e.g., stereo-linked output limiter, mono-summed clipping, dynamic CV).
- **Honest labeling:** `StereoTransferMatrix.interpretation` distinguishes `lti_transfer_matrix` from `ltv_channel_captures`, `nonlinear_channel_captures`, and `unknown_channel_captures`.
- **Aggregated diagnostics:** Per-pass `StereoRenderPassSummary`, `runtimeFaults`, `nonFiniteDetected`, `recoveryCount`, `bufferLimitEvents`, and node `telemetry` are aggregated across all 3 passes (never silently discarding faults from passes 2 or 3).

---

## 3. Conservative System Classification (M1.3.1-D)

`classifyDspSystem` combines static graph analysis with optional empirical falsification probes:

- **Universal CV inspection (outside per-node `switch`):** Every active node reachable from `audioOut` is checked for control-voltage inputs (`param-*` and `modDelay.in-2`). Audio-derived CV (from `audioIn` directly or via `envelope`/`clamp`/audio nodes) is strictly classified as `NONLINEAR`. Independent time-varying CV (e.g., active `lfo`) classifies as `LTV`.
- **Reachability & bypass discipline:** Bypassed or disconnected nodes are ignored and recorded in `bypassedOrDisconnectedIgnored` rather than causing false downgrades.
- **Affine & autonomous sources:** Non-zero `knob` or `math` constant offsets (`H(0) != 0`), active `audioFile`, or `lfo` summed directly into the audio path are classified as `NONLINEAR` (`hasAffineOffset` / `hasAutonomousSources`).
- **AST-based `math` inspection:** Parses expressions via recursive-descent AST to distinguish pure linear combinations (`LTI`), independent TV multipliers (`LTV`), affine offsets or nonlinear operators (`NONLINEAR`), and unprovable expressions (`UNKNOWN`).
- **Conservative empirical probe merge:** Empirical probes (determinism, zero-input $H(0)=0$, homogeneity, additivity, time-shift) may ONLY falsify/downgrade (`LTI -> LTV/NONLINEAR`, `LTV -> NONLINEAR`, `UNKNOWN -> LTV/NONLINEAR`). Passing finite probes **NEVER** promotes `UNKNOWN -> LTI`.

---

## 4. Qualified Adaptive Capture (M1.3.1-E)

Early stopping in `adaptiveCapture` requires ALL of the following simultaneously:
1. Excitation has fully ended (`t >= excitationEndSec`).
2. Observation exceeds the conservative static feedforward delay lower bound (`t >= effectiveMinObservationSec`).
3. Both output window energy AND live internal DSP delay/filter state energy (`kernel.getInternalBufferEnergy()`) have decayed below the residual energy threshold.

Early stopping is cleanly disabled with explicit `AdaptiveCaptureDiagnostics.earlyStopDisabledReason` for continuous excitations, autonomous sources, affine offsets, or dynamically modulated delay topologies where residual arrival times cannot be safely bounded.

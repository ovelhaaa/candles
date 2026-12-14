# Signature Selective — Frozen Musical Parameter & Automation Contract (`v1.1.0`)

## 1. Scope & Native Core Partition

To keep the initial C++17 prototype (**CPP.1**) minimal, deterministic, and strictly real-time safe (zero dynamic allocation inside `processBlock`), the 12 platform musical controls are formally partitioned into **Core CPP.1 Real-Time Controls** and **Optional / Structural Controls** (`reference/signature/v1.1/parameter-contract.json`, `reports/m3_5_2_automation_qualification.json`):

### 1.1 Core CPP.1 Real-Time Controls (6 Hot-Mutable Controls)

| Control | Range | Default | Internal Target | Smoothing & Update Semantics |
| --- | --- | ---: | --- | --- |
| `mix` | `[0.0, 1.0]` | `1.0` | `dryMix` / `wetMix` | Linear `(1-m, m)` or equal-power; `1.0` = strict wet-only reference |
| `decay` | `[0.35, 12.0] s` | `2.8 s` | `stereoFdn.rt60Sec` | Exponential smoothing $\tau = 12.0\text{ ms}$; SOS recompute every **32 samples** (plus convergence tick) |
| `damping` | `[0.0, 1.0]` | `0.56` | `hfDecayRatio = 0.88 - 0.68 * damping` | True in-loop HF absorption (`0.48` at default); smoothed $\tau = 12.0\text{ ms}$, stride **32** |
| `bassDecay` | `[0.50, 1.35] ×` | `1.05 ×` | `stereoFdn.lfDecayRatio` | True in-loop LF shelving ratio; smoothed $\tau = 12.0\text{ ms}$, stride **32** |
| `modAmount` | `[0.0, 1.0]` | `0.50` | `stereoFdn.modDepthMs` | Clamped to pre-allocated active-line headroom (`<= 0.479 ms` @ 48 kHz); smoothed $\tau = 10.0\text{ ms}$ |
| `modRate` | `[0.05, 2.0] Hz` | `0.42 Hz` | `stereoFdn.modRateHz` | Updates `phaseInc[i]` continuously with **zero phase reset** |

> **Verified Smoothing Constants (Audit Fix)**: Earlier M3.5 prose listed `15.0 ms / stride 16`, whereas the compiled executor (`src/dsp/executor/preparation/preparePlan.ts`) executes **`absorptionSmoothTauMs = 12.0 ms`**, **`absorptionUpdateStrideSamples = 32`**, and **`modulationDepthSmoothTauMs = 10.0 ms`**. All v1.1 package JSONs and `docs/COMPACT_SIGNATURE_DSP_SPEC.md` now match the exact runtime code.

### 1.2 Secondary, Optional & Structural Controls

| Control | Classification | Native Implementation Contract |
| --- | --- | --- |
| `diffusion` | `OPTIONAL_REALTIME_SMOOTHED` | Scales `in_diff`/`out_diff` all-pass gains within `[0.0, 0.72]` without changing stage count/delays |
| `stereoWidth` | `OPTIONAL_POST_MATRIX_GAIN` | Post-FDN M/S width wrapper (`[0.0, 1.5]`), strictly outside FDN core |
| `tone` | `OPTIONAL_POST_OUTPUT_TILT` | Post-reverb output spectral tilt, independent of in-loop absorption |
| `size` | `RECOMPILE_OR_REPREPARE_REQUIRED` | Mutates delay lengths & buffer capacities; **rejected** in real-time audio callback, requires `prepare()` |
| `preDelay` | `SEPARATE_OPTIONAL_MODULE` | External stereo delay line (`100 ms @ 48 kHz = 38.4 KiB` Float32), accounted outside the `21.42 KiB` tank RAM budget |
| `freeze` | `OPTIONAL_OUTSIDE_INITIAL_CPP1_CORE` | Qualified via `STATIC_SAFE_FREEZE` (`F13`); recommended as optional feature flag in **CPP.1b** to minimize initial core state machine |

---

## 2. M3.5 Rapid Automation Forensic Analysis & Fix

### Historical Finding
In M3.5 (`reports/m3_5_stability.json`, scenario `stab_sig_selective_rapid_automation`), **32 of 48** rapid automation updates succeeded and **16 of 48** were rejected.

### Exact Root Cause
- Every single one of the 16 rejected updates was a `modDepthMs` update (`0.05 ms` or `0.45 ms`).
- In `sig-v1-selective` (`modLineMask = 0b1100`, `compact` profile), inactive static lines `0` and `1` allocate only `2` samples of headroom, while active modulated lines `2` and `3` allocate `24` samples of headroom (`0.50 ms` @ 48 kHz).
- `src/dsp/executor/preparation/preparePlan.ts` previously computed `minAllocatedHeadroomSamples` across **all 4 lines** instead of active modulated lines, collapsing the runtime envelope to `2 - 1 = 1 sample (0.0208 ms)` and falsely rejecting every valid `modDepthMs` update (including `F11_modulation_automation`).

### Remediation & Post-Fix Qualification (`reports/m3_5_2_automation_qualification.json`)
- `preparePlan.ts` now computes `minAllocatedHeadroomSamples` and `minCausalMarginSamples` across active modulated lines (`modLineActive[i] === 1`), falling back to all lines only when modulation is static.
- **Post-fix rapid automation (`auto_rapid_48_m35_repro`)**: **48 / 48 accepted**, `0` non-finite samples, `0` faults, `0` recoveries.
- **Explicit Out-of-Envelope Rejections (`auto_legitimate_rejections`)**:
  - `modDepthMs = 0.75 ms` (36.0 samples > 24-sample active headroom) $\rightarrow$ rejected cleanly with `BUFFER_RESIZE_REQUIRED`, preserving prior state.
  - Structural/unregistered `delayScale = 1.25` $\rightarrow$ rejected cleanly with `REJECTED`.
  - Subsequent valid `modDepthMs = 0.45 ms` $\rightarrow$ accepted (`HOT_UPDATE`).
- **Expansive Matrix Freeze Guard (`expansiveMatrixFreezeRejection`)**: On a custom expansive matrix ($\sigma_{\max}(A) = 1.12 > 1.0$, initially stabilized via `rt60Sec = 0.4 s`), requesting `freeze = 1` is cleanly rejected (`applied: false`, `policyAction: "REJECTED"`, reason: `FREEZE_REJECTED`).
- **All 10 automation transition suites PASS**: short$\leftrightarrow$long decay, HF damping sweep, LF bass sweep, modulation `0 -> 0.45 ms -> 0` fast-path return, phase-continuous rate sweep, legitimate rejections, mid-tail `reset()`, and `STATIC_SAFE_FREEZE` enter/sustain/exit.

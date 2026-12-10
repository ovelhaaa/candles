# CANDLES — Executor Numerical & Stability Policy

**Milestone:** M2.2  
**Evidence Report:** `reports/m2_2_stability_report.json` (`overallStatus: PASS`)  
**Source:** `src/dsp/primitives/numericalPolicy.ts`, `src/dsp/executor/runtime/causalExecutor.ts`

---

## 1. Mixed-Precision Execution Policy

To preserve analytical numerical stability in recursive filters and feedback matrix accumulation while keeping delay-line memory compact:

| Domain | Storage / Math Precision | Rationale |
|---|---|---|
| Delay-line buffers (`bufferL`, `bufferR`) | `Float32Array` (32-bit IEEE-754) | Matches M1.2 buffer policy and keeps multi-line reverb memory bounded (`13.67 KiB`–`544.38 KiB` across presets). |
| Signal slots (`sig[]`) | `Float64Array` (64-bit IEEE-754) | Eliminates rounding accumulation across fan-in routing and multi-stage cascades. |
| Filter & recursive scalar states (`z1`, `z2`, integrators, accumulators) | `Float64Array` (64-bit IEEE-754) | Prevents coefficient quantization drift and low-frequency biquad/1-pole limit cycles. |
| Matrix multiplication (`fdn4`, `fdn8`) | `Float64Array` coefficients & accumulation | Preserves exact `1e-7` coefficient differences and orthogonality invariants. |
| External audio I/O buffers | `Float32Array` or `Float64Array` | Supports both standard WebAudio 32-bit buffers and double-precision offline verification. |

---

## 2. Denormal Flush, Overflow Guard & Explicit Fault Policy

- **Denormal Flush (`1e-24`):** Recursive filter states and delay writes below `|x| < 1e-24` are flushed cleanly to `0` to avoid x86/ARM subnormal slowdowns and infinite floating-point tail decay.
- **Explicit Fault Recording (Never Silently Masked):**
  - `NON_FINITE_INPUT`: Non-finite audio inputs (`NaN` / `±Infinity`) passed to `processSample()` / `processBlock()` are clamped to `0` for downstream safety **and** explicitly recorded in `diagnostics.faults` (`faultCount > 0`).
  - `NON_FINITE_OUTPUT` / `NUMERICAL_OVERFLOW`: Any node output exceeding `|y| > 1e6` or producing `NaN`/`Infinity` triggers explicit fault logging, increments `overflowCount`/`nonFiniteCount`/`recoveryCount`, zeroes the offending node's state via `recoverNodeState()`, and outputs `0` so downstream nodes stay finite.
  - `MISSING_AUDIO_ASSET`: Executing an `audioFile` node without a loaded PCM clip explicitly logs `MISSING_AUDIO_ASSET` and tracks the node ID in `missingAudioAssetNodeIds`.
  - `bufferLimitEvents`: Delay times clamped to buffer capacity emit structured `RuntimeBufferLimitEvent` diagnostics.

---

## 3. Extended Limiter-OFF Stability Qualification (1s, 5s, 15s, 30s @ 48 kHz)

All **9/9** factory presets executed cleanly for **30 seconds (1,440,000 samples)** with the `audioOut` limiter forced **OFF** (`limiterMode: 'off'`), achieving **0 faults**, **0 non-finite samples**, and bounded peak amplitudes (`0.700`–`1.000`):

| Preset | 1s Peak | 30s Peak | 30s RMS | 30s Internal Buffer Energy | Faults | Status |
|---|---:|---:|---:|---:|---:|---|
| Schroeder Reverb | 1.0000 | 1.0000 | 0.000954 | 0 | 0 | PASS |
| Simple Echo | 1.0000 | 1.0000 | 0.001042 | 0 | 0 | PASS |
| 4×4 FDN Reverb | 1.0000 | 1.0000 | 0.001614 | 0 | 0 | PASS |
| Simple Chorus | 0.7000 | 0.7000 | 0.000850 | 0 | 0 | PASS |
| Early Reflections & Diffusion | 0.7000 | 0.7000 | 0.000605 | 0 | 0 | PASS |
| Shimmer Echo | 0.8000 | 0.8000 | 0.001015 | 0 | 0 | PASS |
| Tape Echo | 1.0000 | 1.0000 | 0.000874 | 0 | 0 | PASS |
| Shimmer Reverb | 0.8000 | 0.8000 | 0.000853 | 0 | 0 | PASS |
| Giant Space (FDN-8) | 0.8782 | 0.8782 | 0.002951 | 0 | 0 | PASS |

Deliberate NaN input injection and unstable FDN4 (`decay = 2.0`) fault-injection tests confirmed explicit fault detection (`NON_FINITE_INPUT` / `NUMERICAL_OVERFLOW`) and finite state recovery.

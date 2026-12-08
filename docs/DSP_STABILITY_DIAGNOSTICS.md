# DSP Stability Diagnostics, Matrix Analysis & Fault Recovery (`DSP_STABILITY_DIAGNOSTICS.md`)

## 1. Guiding Principle

> **Never hide instability behind saturation.**

All M1.2 stability diagnostics and automated test suites evaluate feedback networks with `audioOut.limiter = 0` (disabled) so that energy divergence, amplifying routing, or numerical blowup are exposed directly rather than masked by `Math.tanh()`.

---

## 2. Matrix Spectral & Orthogonality Analysis (`src/dsp/diagnostics/matrixAnalysis.ts`)

`analyzeMatrix(matrix, decay)` characterizes any $N \times N$ FDN or mixing matrix:
- **Finite & dimension validation**: Rejects ragged or non-finite entries.
- **Orthogonality error**: $\epsilon_\perp = \max_{i,j} |(A^T A - I)_{i,j}|$, classifying `isOrthogonal` when $\epsilon_\perp \le 10^{-4}$.
- **Frobenius norm**: $\|A\|_F = \sqrt{\sum_{i,j} A_{i,j}^2}$.
- **Largest singular value (spectral norm)**: $\sigma_{\max}(A) = \sqrt{\lambda_{\max}(A^T A)}$ computed via multi-start deterministic power iteration.
- **Effective loop norm & amplifying detection**: Computes $\rho_{\text{eff}} = \sigma_{\max}(A) \cdot |\text{decay}|$ and flags `potentiallyAmplifying = true` when $\rho_{\text{eff}} > 1.001$.
- **Exact structure classification**: Detects `zero`, `identity`, `permutation`, `hadamard4`, `householder8`, or `generic` for zero-approximation runtime dispatch.

### Measured Matrix Diagnostics Across Built-In FDN Presets (`reports/m1_2_validation_report.json`)

| Preset | Node (`type`) | Detected Structure | $\sigma_{\max}(A)$ | `decay` | Effective Loop Norm | Orthogonal | Potentially Amplifying |
|---|---|---|---:|---:|---:|:---:|:---:|
| `fdn-reverb` | `fdn` (`fdn4`) | `hadamard4` | `1.000000` | `0.80` | `0.800000` | `true` | `false` |
| `shimmer-reverb` | `fdn` (`fdn4`) | `hadamard4` | `1.000000` | `0.85` | `0.850000` | `true` | `false` |
| `giant-space-fdn8` | `fdn8` (`fdn8`) | `householder8` | `1.000000` | `0.75` | `0.750000` | `true` | `false` |

*Explicit limitation documented in every diagnostic note*: Local orthogonality ($A^T A = I$) does **not** guarantee global closed-loop stability if external routing sums outputs coherently (as proved in `M1_2_SHIMMER_INVESTIGATION.md`), or if active elements (positive gain, unattenuated filters, or amplifying pitch/waveshapers) push closed-loop gain above unity.

---

## 3. Windowed Energy Trajectory Classifier (`src/dsp/diagnostics/energyMonitor.ts`)

`classifyEnergyTrajectory(windowEnergies, excitationEndWindow, hadNonFiniteFault, continuousInput)` distinguishes legitimate musical tails from true instability:

| Classification | `isUnstable` | Detection Criteria |
|---|:---:|---|
| `silent` | `false` | Peak window energy $< 10^{-14}$ (-140 dB). |
| `decaying` | `false` | Post-excitation energy decays cleanly (`endToPostRatio <= 0.25`). |
| `long-stable-tail` | `false` | Monotonically decaying long reverb tail (`0.25 < endToPostRatio < 0.92`). |
| `transient-growth-then-decay` | `false` | Initial diffusion swell peaking after excitation, followed by clear decay (`endToPeakRatio < 0.85`). |
| `continuous-driven` | `false` | Bounded energy under continuous external excitation. |
| `sustained-oscillation-or-freeze` | `false` | Flat post-excitation energy (`0.92 <= endToPostRatio <= 1.08` over $\ge 4$ windows). |
| `diverging` | **`true`** | $\ge 3$ consecutive post-excitation growth windows AND net gain $> 2\times$, OR net gain $> 10\times$. |
| `non-finite-fault` | **`true`** | Any `NaN`/`Infinity` sample or numerical overflow fault event. |

---

## 4. Telemetry Modes & Localized Fault Recovery

`ReverbDspKernel` supports three telemetry modes:
- **`normal` (default real-time)**: Zero per-node telemetry overhead in the sample loop; only guards against non-finite outputs and extreme numerical overflow (`|x| > 1e6`).
- **`diagnostic` / `offline`**: Tracks per-node `peak`, `rms`, windowed energy history, `excessiveAmplitudeCount`, `nonFiniteCount`, and `recoveryCount`, readable via `getTelemetrySnapshot()` and resettable via `resetTelemetry()`.

When a node emits `NaN`, `±Infinity`, or overflows $|x| > 10^6$:
1. The kernel records a structured `RUNTIME_FAULT` (`NON_FINITE_OUTPUT` or `NUMERICAL_OVERFLOW`) with `nodeId` and `sampleIndex`, emitting it over the worklet message port.
2. Only the offending node's internal state (outputs, filter registers, and delay buffers if poisoned) is localized-zeroed so the audio thread recovers gracefully without crashing the AudioWorklet or polluting unrelated nodes.

### Canary Verification (`tests/stability/stability.test.ts`)
- All 9 built-in presets pass 4s impulse & noise-burst stability with `limiter = 0` (`classification: "decaying"`, `0` faults).
- Extended 15s–30s runs (`tests/stability/stabilityExtended.test.ts`) verify `schroeder`, `fdn-reverb`, `giant-space-fdn8`, and `shimmer-reverb` remain finite, decaying, and fault-free with `limiter = 0`.
- **Stability Canary**: An intentionally unstable FDN (`decay = 1.2`, `limiter = 0`) is explicitly tested and **asserted to fail stability** (`classification === 'diverging'`, `isUnstable === true`), proving the detector cannot silently pass an unstable network.

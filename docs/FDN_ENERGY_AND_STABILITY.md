# FDN Energy Conservation, Stability & Multi-Excitation Stress

## 1. Lossless Orthogonal Energy Conservation Proof (`reports/m3_2_energy_validation.json`)

When $g_i = 1.0$, $d_i = 0.0$, $A^\top A = I_N$ (Hadamard), and $\|B_{:,0}\|_2 = 1.0$, injecting a unit impulse on the left input ($x_L[0] = 1, x_R[0] = 0$) injects exact energy $E_{\text{in}} = \|B_{:,0}\|_2^2 = 1.0$ into the $N$ mono delay lines.

Running `CandlesCausalExecutor` across **16,001 samples** (with silent input after $n=0$) and sampling total active unread-sample stored buffer energy every 4,000 samples yields:

| Dimension ($N$) | Expected Injected Energy | Checkpoints (4k, 8k, 12k, 16k samples) | Max Absolute Drift | Faults | Status |
|---:|---:|---|---:|---:|---|
| `N = 2` | `1.0000000` | `0.9999999, 0.9999999, 0.9999999, 1.0000000` | **`1.0e-7`** | 0 | PASS |
| `N = 4` | `1.0000000` | `1.0000001, 1.0000001, 1.0000001, 1.0000001` | **`1.0e-7`** | 0 | PASS |
| `N = 8` | `1.0000000` | `0.9999999, 0.9999999, 0.9999999, 0.9999999` | **`1.0e-7`** | 0 | PASS |

This confirms zero energy leak, zero stale guard-slot double counting, and Float32 machine-precision energy preservation across all supported FDN dimensions.

## 2. Passive Damping vs. Expansive Matrix Diagnostics

- **Passive damped decay (`tests/fdn/energy.test.ts`)**: With $|g| < 1$ and $d > 0$ (`N = 8`, `sparseOrthogonal` butterfly, `g = 0.85`, `d = 0.20`), stored internal energy decreases strictly monotonically across every 100 ms horizon.
- **Expansive non-orthogonal control (`reports/m3_2_energy_validation.json`)**: An intentionally expansive matrix ($\sigma_{\max} = 1.293393$, $\|A^\top A - I\|_F = 0.8376$) is **never** silently normalized; `analyzeSquareMatrix` explicitly emits both:
  1. `Expansive feedback matrix detected (σ_max≈1.2934, ρ(A)≈1.2195 > 1): lossless or near-unity loop gains may diverge unless compensated by sufficient per-line attenuation.`
  2. `Matrix is not orthogonal (||AᵀA - I||_F = 8.376e-1). Use explicit Normalize or Project-to-Orthogonal if lossless feedback mixing is desired.`
- **Runtime numerical guard**: If an intentionally unstable custom matrix overflows (`|s| > OVERFLOW_LIMIT` or non-finite), `CandlesCausalExecutor` increments `lineFaults[i]` and `faultCount`, records a structured fault diagnostic, and recovers the node state cleanly to `0` without crashing the audio thread.

## 3. Stability Scope Disclaimer

Orthogonality of $A$ ($A^\top A = I_N$) is **not** a universal stability certificate for arbitrary DSP graphs:
- Stability of the closed-loop FDN depends jointly on $A$ **and** every per-line filter $H_i(z)$ (gain, damping, future M3.3 multiband absorption shelves), plus any external feedback loops wrapping the `stereoFdn` node.
- For passive LTI per-line filters satisfying $\sup_\omega |H_i(e^{j\omega})| < 1$ and orthogonal $A$, the loop is strictly contractive and BIBO-stable.

## 4. Multi-Excitation Stability Stress (`reports/m3_2_stability_report.json`)

All **7 Stereo FDN Lab presets** were stressed across **6 independent excitation & control scenarios each** (**42 / 42 scenarios PASS**, zero faults, zero NaN/Inf, zero unrecovered overflows, limiter OFF):
1. Unit stereo impulse + long decay tail
2. Asymmetric left-only impulse (`x_L = 1, x_R = 0`)
3. Anti-phase impulse (`x_L = 1, x_R = -1`)
4. High-level broadband noise burst followed by silence (checking passive decay)
5. Sustained 1 kHz / 440 Hz stereo sine excitation
6. Dynamic live parameter sweep (`feedbackGain` & `damping` modulation)

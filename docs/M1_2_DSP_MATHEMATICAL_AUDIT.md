# M1.2 — DSP Mathematical Audit

## 1. Scope & Methodology

This audit covers every DSP primitive executed in the unified Candles kernel (`src/dsp/runtime/reverbKernel.js`), comparing each implementation against analytical digital signal processing equations and validating each with automated headless mathematical reference tests (`tests/dsp/mathReference.test.ts`, `tests/interpolation/interpolation.test.ts`, `tests/stability/stability.test.ts`).

Scope constraints enforced throughout M1.2:
- Preserve the M1.1 versioned `DspGraph` contract and single shared kernel between AudioWorklet and headless tests.
- Preserve legacy Jacobi 1-sample-per-hop temporal semantics (deferred to M2 Graph Compiler).
- Never mask mathematical instability behind output saturation (`audioOut.limiter = 0` during all stability tests).

---

## 2. Primitive-by-Primitive Mathematical Audit

| Primitive | Mathematical Model & Verification Result | M1.2 Findings & Corrections |
|---|---|---|
| `delay` | Circular delay line $y[n] = x[n - D]$ with fractional read (`linear` or `cubic` Catmull-Rom) and internal feedback $w[n] = x[n] + g \cdot y[n]$. | **Fixed**: Read-before-write cubic boundary guard prevents reading stale `writePtr` slot; smart buffer sizing replaces fixed 2s allocation; post-CV delay & feedback clamping (`|fb| <= 0.9995`). |
| `modDelay` | Modulated circular delay line with LFO/CV delay offset $D[n] = \text{clamp}(D_0 + \Delta D[n], 1, N_{\text{safe}})$. | **Fixed**: Boundary-guarded interpolation under sustained multi-wrap modulation; explicit modulation headroom in buffer policy; Tape Echo preset double-feedback bug resolved (see Section 3). |
| `comb` | Lowpass-damped feedback comb filter: $s[n] = (1 - d) y[n] + d \cdot s[n-1]$, $w[n] = x[n] + g \cdot s[n]$. | **Verified (empirical + analytical)**: Exact echo spacing & geometric decay $g^{k-1}$ (`|err| < 1e-4` at 50th echo / -60 dB), and HF comb harmonic attenuation under $d > 0$ (500 Hz 1st harmonic vs 10 kHz 20th harmonic). |
| `allpass` | Canonical Schroeder all-pass ($H(z) = \frac{-g + z^{-D}}{1 - g z^{-D}}$): $v[n] = x[n] + g \cdot v[n - D]$, $y[n] = -g \cdot v[n] + v[n - D]$. | **Verified**: Flat magnitude response ($|H(e^{j\omega})| = 1.000 \pm 0.005$ across 100 Hz – 15 kHz) and energy conservation ($\sum y[n]^2 = \sum x[n]^2$, error $< 10^{-4}$ for tested finite-energy stimuli). Post-CV $|g| \le 0.995$. |
| `lpf` / `hpf` / `damping` | One-pole IIR filters (`rc = 1 / (2π f_c)`): LPF $\alpha = T_s / (rc + T_s)$, $y[n] = y[n-1] + \alpha (x[n] - y[n-1])$; HPF $\alpha = rc / (rc + T_s)$, $y[n] = \alpha (y[n-1] + x[n] - x[n-1])$. | **Verified**: LPF DC gain = 1.0, $\approx -3\text{ dB}$ at $f_c$, monotonic HF rolloff; HPF DC $\to 0$, HF $\to 1.0$, $\approx -3\text{ dB}$ at $f_c$. Coefficients cached until $f_c$ changes. |
| `biquad` | Robert Bristow-Johnson (RBJ) Audio EQ Cookbook Direct Form I across all 7 modes (`LP`, `HP`, `BP`, `Notch`, `Peak`, `LowShelf`, `HighShelf`). | **Verified**: All 7 modes match analytical frequency response; frequency clamped to $[10\text{ Hz}, \min(20000, 0.485 f_s)]$, $Q \in [0.05, 30]$, gain $\in [-36, +36]\text{ dB}$; coefficients cached when params/CV unchanged. |
| `multitap` | Multi-tap delay line with fractional delay interpolation per tap and independent tap gains. | **Upgraded**: Replaced integer `Math.floor()` tap indexing with fractional linear interpolation (`readLinear`) to eliminate sample-quantization pitch/comb artifacts across sample rates. |
| `pitchShift` | Dual-read-head delay-line granular pitch shifter with triangular crossfade envelope ($w_1[n] + w_2[n] = 1, w_i \ge 0$). | **Upgraded (with LTV caveat)**: Enforced minimum read delay `minDelay = 1.0` sample (preventing 0-delay write-slot collisions), upgraded to fractional linear interpolation, initialized `phase = 0.25`. Note: convex window unity sum ($w_1 + w_2 = 1$) bounds instantaneous amplitude ($|y[n]| \le \max(|s_1|, |s_2|)$) rather than guaranteeing global $L^2$ energy conservation for arbitrary time-varying signals; stability inside feedback loops must still be verified with loop gain & damping (e.g., Shimmer investigation). Updated causality metadata (`hasDirectFeedthrough: mix < 1`, `hasCausalDelay: mix >= 1`). |
| `clamp` | 3-mode dynamics/waveshaper: Mode 0 hard clip, Mode 1 soft clip ($\tanh$), Mode 2 4:1 feed-forward stereo-linked compressor. | **Fixed critical math bug in Mode 2**: Previously computed gain reduction with an inverted sign / missing threshold scaling; corrected to true 4:1 above-threshold compression `targetDb = threshDb + (dbEnv - threshDb) / 4.0`, `gainDb = targetDb - dbEnv <= 0`, verified analytically at $+12\text{ dB}$ over threshold $\to +3\text{ dB}$ output ($\text{gain} = -9\text{ dB}$). |
| `fdn4` / `fdn8` / `matrix` | $N \times N$ stereo feedback mixing matrices scaled by `decay`. | **Audited & Hardened (M1.2 + M1.3.0)**: Added spectral norm $\sigma_{\max}(A)$, orthogonality error $\|A^T A - I\|_\infty$, and amplifying detection (`src/dsp/diagnostics/matrixAnalysis.ts`). Note that matrix orthogonality ($\sigma_{\max}(A) = 1$) is a local property of the mixing matrix alone and does **not** by itself prove whole-network stability when external gains, filters, interpolators, or LTV pitch shifting are present. Runtime fast paths (`zero`, `identity`, `permutation`, `hadamard4`, `householder8`) require **exact coefficient equality (`===`)** and are algebraically equivalent to generic multiplication (within standard IEEE-754 floating-point reassociation rounding, not necessarily bit-identical for arbitrary inputs). |
| `lfo` / `envelope` / `noise` / `math` / `mixer` / `split` / `merge` / `audioOut` | Control generators, safe AST math evaluator, channel routing, output stage. | **Hardened**: Post-CV parameter validation on all nodes; `envelope` cached attack/release coefficients; overflow guard (`|x| > 1e6`) + non-finite localized recovery without hiding instability. Finite test suites provide reproducible empirical evidence across tested configurations, not universal mathematical proof for arbitrary user graphs. |

---

## 3. Preset-Level Stability Findings

### 3.1 Shimmer Reverb (Primary M1.2.1 Finding)
Algebraic and empirical investigation proved that the pre-M1.2 `shimmer-reverb` preset had an amplifying broadcast-sum feedback loop with coherent gain $1.40 > 1.0$ (and complete cancellation of the pitch branch inside feedback), which diverged to `Infinity` within 30s when `audioOut.limiter = 0`. Full proof and verification are documented in `docs/M1_2_SHIMMER_INVESTIGATION.md`.

### 3.2 Tape Echo Double-Feedback Bug (Discovered During M1.2 Stability Testing)
When testing all 9 built-in presets with `limiter = 0`, `tape-echo` failed global decay verification because:
1. Its topology routes an **external feedback loop**: `mix (gain2) -> lpf -> delay (modDelay) -> clamp (soft-clip, drive = 1.5) -> mix.in-2`.
2. In `src/config/presets.ts`, the `delay` (`modDelay`) node omitted an explicit `feedback` override, silently inheriting `NODE_TYPES.modDelay.params.feedback.value = 0.5`!
3. The combined small-signal DC loop gain was therefore:
   $$G_{\text{loop}} = g_{\text{internal}} + g_{\text{external}} \cdot d_{\text{clamp}} = 0.5 + 0.8 \times 1.5 = 1.70 > 1.0$$
   causing `Tape Echo` to lock into permanent self-oscillation at a saturated square-like steady state (`~0.246`) instead of decaying!
4. **Fix**: Explicitly set `delay.feedback = 0.0` (since feedback is external through `lpf` and `clamp`) and `mix.gain2 = 0.55`, yielding small-signal loop gain $0.0 + 0.55 \times 1.5 = 0.825 < 1.0$. Transients still experience warm tape saturation from `clamp (drive = 1.5, threshold = 0.5)`, while the echo tail decays cleanly (`classification = "decaying"`, `endToPeakRatio = 0` over 4s, `faultCount = 0`).

---

## 4. Verification Summary

- `tests/dsp/mathReference.test.ts`: **9/9 PASS** covering Schroeder all-pass, damped comb, LPF/HPF/damping, all 7 biquad modes, fractional multitap, pitchShift stability/octave shift, clamp 4:1 compressor, post-CV safety clamping, and UI smoothing vs unsmoothed audio-rate CV.
- `tests/stability/stability.test.ts` & `tests/stability/stabilityExtended.test.ts`: **5/5 PASS** confirming all 9 built-in presets decay stably with `limiter = 0` (up to 30s extended runs) and that the intentionally unstable amplifying FDN canary (`decay = 1.2`) is reliably detected as `diverging`.

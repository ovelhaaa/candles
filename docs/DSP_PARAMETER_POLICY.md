# DSP Parameter Validation & Smoothing Policy (`DSP_PARAMETER_POLICY.md`)

## 1. Design Philosophy: Safety Without Killing Creativity

Parameter handling in Candles (`src/dsp/params/parameterPolicy.ts` and `src/dsp/runtime/reverbKernel.js`) draws a strict line between:
- **Hard numerical/stability guards** (non-negotiable): prevent `NaN`/`Infinity`, divide-by-zero, Nyquist aliasing blowup in IIR filters, negative delay lengths, or out-of-bounds circular buffer access—enforced **after** combining base parameter values with live CV modulation signals.
- **Creative ranges** (preserved): high feedback up to `±0.9999`, negative polarity feedback, high-Q resonant biquads (`Q` up to `30`), extreme pitch shifts (`±24` semitones), driven tape/soft-clip waveshaping (`drive` up to `20`), and custom FDN matrices remain fully accessible.

---

## 2. Post-CV Runtime Validation Bounds

Every modulated or UI-edited parameter is validated after CV summation via `clampSafeParam`:

| Parameter Category | Enforced Post-CV Bounds | Rationale |
|---|---|---|
| Filter cutoff / frequency (`lpf`, `hpf`, `biquad`) | `[10 Hz, 0.49 * sampleRate]` | Prevents $f_c \le 0$ and pole instability / frequency warping singularities at Nyquist ($f_s / 2$). |
| Biquad resonance (`Q`) | `[0.1, 30.0]` | Prevents divide-by-zero ($\alpha = \sin\omega_0 / (2Q)$) while preserving sharp creative resonance. |
| Biquad gain (`gainDb`) | `[-24 dB, +24 dB]` | Prevents extreme shelf/peak exponential overflow (`10^(gain/40)`). |
| Delay times (`delayMs`, `tap*Time`) | `[0.02 ms, maxBufferDelayMs]` (clamped to `[1, N - 1]` samples in circular read) | Prevents negative/zero read-before-write collisions and circular buffer overrun. |
| Delay / Comb feedback (`feedback`) | `[-0.9999, +0.9999]` | Prevents single-node pole escape outside unit circle while allowing near-infinite freeze tails. |
| Schroeder All-pass gain (`gain`, `g`) | `[-0.999, +0.999]` | Guarantees pole radius $|g| < 1$ for BIBO stability of the all-pass recurrence. |
| One-pole damping (`damping`) | `[0.0, 0.9999]` | Prevents inverted or non-contractive feedback lowpass coefficients. |
| FDN decay (`decay`) | `[-1.5, +1.5]` (diagnostic warning when $\sigma_{\max}(A)\cdot |\text{decay}| > 1.0$) | Allows intentional experimental/canary amplification when explicitly requested while protecting against NaN/overflow. |
| Pitch shift (`semitones`, `windowMs`, `mix`) | `semitones ∈ [-24, +24]`, `windowMs ∈ [5, 250]`, `mix ∈ [0, 1]` | Keeps read-head speed bounded (`0.25x` to `4.0x`) and crossfade strictly convex. |
| Dynamics / Clamp (`threshold`, `drive`) | `threshold ∈ [0.001, 4.0]`, `drive ∈ [0.05, 20.0]` | Prevents `log10(0)` in 4:1 compressor and extreme gain explosions. |
| Non-finite inputs (`NaN`, `±Infinity`) | Replaced immediately with finite safe fallback | Prevents poison propagation across feedback networks. |

---

## 3. UI Parameter Smoothing vs. Audio-Rate CV

To eliminate zipper noise and clicks during interactive slider drags **without** smearing fast audio-rate modulation (FM, LFO chorus/vibrato, envelope-driven ducking):

1. **UI Parameter Smoothing (`enableParamSmoothing = true` by default)**:
   - Applies a one-pole exponential ramp (`tau = 15 ms` for gains/cutoffs/feedback, `tau = 20 ms` for delay times) **only** to scalar parameter targets updated via `updateParameters()`.
   - **Immediate snap on initialization and reset**: Newly created nodes (`setGraph`) and full resets (`resetAllStates`) snap smoothed values directly to targets so offline impulse responses and preset loads start at exact parameter values with zero warm-up drift.
   - **Deterministic test mode**: `ReverbDspKernel({ enableParamSmoothing: false })` disables smoothing cleanly when exact step-response unit tests are needed.
2. **Unsmoothed Audio-Rate CV**:
   - CV signals arriving on modulation ports (`in-2`, `mod`, `cv-*`) are added **after** the smoothed base parameter and clamped sample-by-sample, preserving full audio-rate bandwidth.

Verified in `tests/dsp/mathReference.test.ts` (Test 8 & Test 9: post-CV safety bounds and UI smoothing vs. unsmoothed audio-rate CV).

# DSP Parameter Validation & Smoothing Policy (`DSP_PARAMETER_POLICY.md`)

## 1. Normative Single Source of Truth

The normative parameter bounds and smoothing constants live in `src/dsp/params/parameterPolicy.ts` and are mirrored inside the self-contained AudioWorklet factory `src/dsp/runtime/reverbKernel.js` (`RUNTIME_POLICY_CONSTANTS`). Strict automated parity between `parameterPolicy.ts`, `bufferPolicy.ts`, `interpolators.ts`, and `reverbKernel.js` is verified in `tests/dsp/foundationConsolidation.test.ts`.

Parameter handling draws a strict line between:
- **Hard numerical/stability guards** (non-negotiable): prevent `NaN`/`Infinity`, divide-by-zero, Nyquist aliasing blowup in IIR filters, negative delay lengths, or out-of-bounds circular buffer access—enforced **after** combining base parameter values with live CV modulation signals.
- **Creative ranges** (preserved): high feedback up to `±0.9995`, negative polarity feedback, high-Q resonant biquads (`Q` up to `30`), extreme pitch shifts (`±36` semitones post-CV / `±24` nominal UI), driven tape/soft-clip waveshaping (`drive` up to `50` post-CV), and custom FDN matrices remain fully accessible.

---

## 2. Post-CV Runtime Validation Bounds (Normative Table)

Every modulated or UI-edited parameter is validated after CV summation:

| Parameter Category | Nominal UI Range | Enforced Post-CV Safe Bounds | Rationale |
|---|---|---|---|
| Filter cutoff / frequency (`lpf`, `hpf`, `damping`, `biquad`) | `[20 Hz, 20000 Hz]` | `[10 Hz, min(20000, 0.485 * sampleRate)]` | Prevents $f_c \le 0$ and pole instability / frequency warping singularities near Nyquist ($f_s / 2$). |
| Biquad resonance (`q`) | `[0.1, 10.0]` | `[0.05, 30.0]` | Prevents divide-by-zero ($\alpha = \sin\omega_0 / (2Q)$) while preserving sharp creative resonance under CV. |
| Biquad gain (`gain`) | `[-24 dB, +24 dB]` | `[-36 dB, +36 dB]` | Prevents extreme shelf/peak exponential overflow (`10^(gain/40)`). |
| Delay times (`delayMs`, `t1..t4`) | Primitive-dependent (`0.1..2000 ms` delay, `0.1..500 ms` multitap) | `[1, bufferCapacity - 1]` samples (`[0, bufferCapacity - 1]` for write-before-read `multitap`) | Prevents read-before-write collisions and circular buffer overrun; saturation events are tracked by throttled `BUFFER_LIMIT_HIT` diagnostics. |
| Delay / Comb feedback (`feedback`) | `[-0.99, +0.99]` | `[-0.9995, +0.9995]` | Prevents single-node pole escape outside unit circle while allowing very long decay tails. |
| Schroeder All-pass gain (`gain`) | `[-0.95, +0.95]` | `[-0.995, +0.995]` | Guarantees pole radius $|g| < 1$ for BIBO stability of the canonical all-pass recurrence. |
| One-pole damping (`damping`) | `[0.0, 0.99]` | `[0.0, 0.999]` | Prevents inverted or non-contractive feedback lowpass coefficients. |
| FDN decay (`decay`) | `[0.0, 1.0]` | `[-1.5, +1.5]` (diagnostic warning when $\sigma_{\max}(A)\cdot |\text{decay}| > 1.0$) | Allows intentional experimental/canary amplification when explicitly requested while protecting against NaN/overflow. |
| Pitch shift (`semitones`, `windowMs`, `mix`) | `semitones ∈ [-24, +24]`, `windowMs ∈ [10, 200]`, `mix ∈ [0, 1]` | `semitones ∈ [-36, +36]`, `windowMs ∈ [2, 200]`, `mix ∈ [0, 1]` | Keeps read-head speed bounded and triangular crossfade weights convex ($w_1 + w_2 = 1$). |
| Dynamics / Clamp (`threshold`, `drive`) | `threshold ∈ [0.05, 2.0]`, `drive ∈ [0.1, 10.0]` | `threshold ∈ [1e-4, 10.0]`, `drive ∈ [0, 50.0]` | Prevents `log10(0)` in 4:1 compressor and extreme gain explosions. |
| Chorus (`rate`, `depth`, `mix`) | `rate ∈ [0.1, 10]`, `depth ∈ [0, 10]`, `mix ∈ [0, 1]` | `rate ∈ [0, 40]`, `depth ∈ [0, 19.5]`, `mix ∈ [0, 1]` | Keeps chorus read pointer strictly causal (`20 ms - depth >= 0.5 ms`). |
| Phaser (`rate`, `depth`, `feedback`, `mix`) | `feedback ∈ [-0.9, 0.9]` | `rate ∈ [0, 40]`, `depth ∈ [0, 1]`, `feedback ∈ [-0.98, 0.98]`, `mix ∈ [0, 1]` | Keeps all-pass sweep frequency below Nyquist and feedback bounded. |
| Mixer / Output gains | `[-2, 2]` / `[0, 2]` | `mixer: [-4, 4]`, `audioOut: [0, 4]` | Prevents extreme CV summing overflow while allowing boost/phase inversion. |
| Non-finite inputs (`NaN`, `±Infinity`) | — | Replaced immediately with finite safe fallback; node state recovered on overflow (`> 1e6`) | Prevents poison propagation across feedback networks. |

---

## 3. UI Parameter Smoothing vs. Audio-Rate CV

To eliminate zipper noise and clicks during interactive slider drags **without** smearing fast audio-rate modulation (FM, LFO chorus/vibrato, envelope-driven ducking):

1. **UI Parameter Smoothing (`enableParamSmoothing = true` by default)**:
   - Applies a one-pole exponential ramp (`tau = 15 ms` for gains/cutoffs/feedback, `tau = 20 ms` for delay times) **only** to scalar parameter targets updated via `updateParameters()`.
   - **Immediate snap on initialization and reset**: Newly created nodes (`setGraph`) and full resets (`resetAllStates`) snap smoothed values directly to targets so offline impulse responses and preset loads start at exact parameter values with zero warm-up drift.
   - **Deterministic test / offline analysis mode**: `ReverbDspKernel({ enableParamSmoothing: false })` disables smoothing cleanly when exact step/impulse responses are measured.
2. **Unsmoothed Audio-Rate CV**:
   - CV signals arriving on modulation ports (`in-2`, `mod`, `param-*`) are added **after** the smoothed base parameter and clamped sample-by-sample, preserving full audio-rate bandwidth.

Verified in `tests/dsp/mathReference.test.ts` and `tests/dsp/foundationConsolidation.test.ts`.

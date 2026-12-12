# Candles M3.4 — Modulated Delay & Time-Varying FDN Design Plan

## 1. Motivation & Context

Milestones M3.1–M3.3 established a mathematically verified, strictly LTI True Stereo FDN architecture with mono delay storage, orthogonal feedback matrices, and calibrated frequency-dependent per-line loop absorption $H_i(z)$. On static impulse responses and broadband signals, an LTI FDN produces mathematically clean exponential decay; however, on sustained harmonic tones (strings, pads, vocals) and compact delay budgets (`≤ 32 KiB`), purely time-invariant poles can still exhibit subtle metallic coloration or static standing-wave resonances.

Milestone **M3.4** will introduce **controlled, bounded, low-artifact time-varying modulation** inside FDN delay lines and allpass diffusers while preserving:
- Bit-exact backward compatibility with all static LTI presets (M1–M3.3) when modulation depth is `0`.
- Zero audio-thread allocations and bounded worst-case delay headroom in `Compact` vs. `Flexible` memory profiles.
- Deterministic, seed-reproducible LFO phase initialization for repeatable testing and regression checks.

## 2. Fractional Delay Interpolation Architecture

To modulate delay lengths continuously without zipper noise or pitch-quantization clicks, M3.4 will add selectable fractional-delay read kernels inside `CausalExecutor` (without affecting the zero-cost integer read fast path when `modDepthMs === 0`):

1. **Linear Interpolation** (`1` multiply + `2` adds): Ultra-low cost, acceptable for very small excursion (`< 0.3 ms`) or when coupled with high-frequency loop damping (`DUAL_BAND_RT60` / `THREE_BAND_RT60`), though introduces slight HF rolloff at half-sample offsets.
2. **Thiran 1st-Order Allpass Fractional Delay** (`2` multiplies + `2` adds, `1` state per line): Flat magnitude response (`|H(e^{j\omega})| = 1`, zero HF loss!), preserving M3.3 calibrated $T_{60}(f)$ strictly across all octave bands! Requires careful pole-switching / fractional-range restriction ($\delta \in [0.5, 1.5]$) to avoid switching transients during integer-sample wraparound.
3. **Cubic Hermite / Lagrange 4-Point Interpolation** (`~10` FLOPs, stateless): Smooth continuous derivatives across integer wraparound boundaries with far lower HF attenuation than linear interpolation, ideal for deeper chorus-style modulation.

## 3. LFO Topology & Pitch-Drift Control

Unconstrained modulation inside a long-RT60 feedback loop causes cumulative Doppler pitch drift ("seasick" detuning on sustained piano/guitar). M3.4 will enforce strict acoustic guardrails:

- **Quadrature / Golden-Ratio Incommensurate LFO Phases & Rates**: Spreads modulation across the $N$ lines so mean loop delay $\frac{1}{N} \sum_i m_i[n]$ stays nearly constant, suppressing global pitch wobble.
- **Zero-Mean Smooth LFO Waveforms**: Pure sine / triangle-filtered LFOs with deterministic phase seed and zero transcendental calls in the steady loop (using a coupled-form / magic-circle 2-state phasor oscillator: `2` multiplies + `2` adds per line per sample!).
- **Depth & Rate Bounds Coupled to $T_{60}$**: Expose perceptual *Chorus / Shimmer* depth controls alongside an explicit pitch-deviation readout in **cents** ($\Delta p_{\text{cents}} \approx 1200 \log_2(1 + 2\pi f_{\text{mod}} A_{\text{mod}})$) so designers can keep pitch deviation below perceptual thresholds (`< 3–5 cents`) for natural acoustic spaces.

## 4. Buffer Headroom & Effective-Delay Invariance

Extending the M3.3 `m_i` vs. `C_i` invariant (`M3.3.0-A`):

- **Nominal Effective Delay $m_{i,0}$**: Continues to govern all M3.3 per-line absorption filter coefficients $H_i(z)$ cleanly.
- **Modulation Guard Headroom**: Buffer capacity $C_i$ reserves explicit `ceil(maxModDepthSamples) + interpGuardSamples` bytes at plan-preparation time so `readIndex` can never collide with `writeIndex` or exceed ring bounds, even under `Compact` memory budgets (`≤ 32 KiB`).

## 5. LTV Acoustic Analysis & Qualification Strategy

Because a modulated FDN is **Linear Time-Varying (LTV)** rather than LTI, classical single-impulse transfer-matrix analysis $T(z)$ does not capture time-varying spreading:

1. **Ensemble Time-Varying Impulse Response (TVIR)**: Capture multiple impulses triggered at distinct LFO phase offsets $\phi_0 \in \{0, \pi/2, \pi, 3\pi/2\}$ and verify consistent octave-band $T_{30}(f)$ stability across phases.
2. **Sustained Sine-Tone Sideband / Pitch-Deviation Analyzer**: Measure instantaneous frequency deviation (cents) and spectral sideband spread to quantify pitch-drift safety objectively.
3. **Passivity Verification Under Modulation**: Verify that time-varying interpolation (especially Thiran allpass transitions) maintains zero energy growth over 30-second limiter-OFF continuous runs and Safe Freeze transitions.
4. **Zero-Regression Gate**: Confirm `modDepthMs = 0` routes to the exact integer-delay M3.3 path with bit-exact parity across all 18 frozen baselines and all M3.3 Absorption Lab presets.

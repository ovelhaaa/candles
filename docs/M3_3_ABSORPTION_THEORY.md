# Candles M3.3 — Frequency-Dependent Loop Absorption Theory

## 1. Purpose & Acoustic Motivation

In a Feedback Delay Network (FDN) with $N$ mono delay lines of integer lengths $m_1, \dots, m_N$ (in samples at sample rate $f_s$, corresponding to loop durations $D_i = m_i / f_s$), a lossless orthogonal feedback matrix $A \in \mathbb{R}^{N \times N}$ ($A^T A = I$) preserves total stored energy indefinitely. To produce a physically realistic reverberation tail with controllable decay time $T_{60}(f)$, energy must be dissipated inside every delay loop in strict proportion to each line's effective propagation time $D_i$.

Milestone M3.3 implements mathematically calibrated per-line absorption filters $H_i(z)$ inside `stereoFdn` (in `src/dsp/absorption/` and `src/dsp/executor/runtime/causalExecutor.ts`) grounded in the foundational literature:

- **Schroeder (1965)** — Backward energy integration of impulse responses for deterministic decay curve estimation.
- **Jot & Chaigne (1991); Jot (1991, 1992)** — Exact per-line delay-proportional absorption $g_i(f) = 10^{-3 D_i / T_{60}(f)}$ for homogeneous modal decay in lossless FDN prototypes.
- **Schlecht & Habets (2017, 2020)** — Exact multi-band and shelving absorption filter design, lossless/unilossless FDN stability bounds, and matrix-coupled loop analysis.
- **Välimäki, Parker, Savioja, Smith & Abel (2012, 2016)** — Reverberation engineering, perceptual density vs. coloration trade-offs, and practical low-order absorption topologies.

## 2. True Stereo FDN Transfer Matrix with Per-Line Absorption

A Candles `stereoFdn` operates on $N \in \{2, 4, 8\}$ **mono** internal delay lines (preserving the 50% delay RAM reduction established in M3.2) coupled to stereo I/O through:

- Injection matrix $B \in \mathbb{R}^{N \times 2}$
- Feedback matrix $A \in \mathbb{R}^{N \times N}$
- Extraction matrix $C \in \mathbb{R}^{2 \times N}$
- Direct matrix $D_{\text{dir}} \in \mathbb{R}^{2 \times 2}$

With per-line absorption filter transfer matrix $\Gamma(z) = \operatorname{diag}(H_1(z), \dots, H_N(z))$ and delay operator $\Delta(z) = \operatorname{diag}(z^{-m_1}, \dots, z^{-m_N})$, the $2 \times 2$ LTI stereo transfer matrix (implemented in `src/dsp/fdn/analysis/transferMatrix.ts`) is:

$$T(z) = D_{\text{dir}} + w \cdot C \left( I - \Gamma(z)\, A\, \Delta(z) \right)^{-1} \Gamma(z)\, \Delta(z)\, B$$

where $w$ is the wet mix gain. In the causal time-domain runtime (`CausalExecutor`), each sample step computes:

1. Delay read: $d_i[n] = \text{ring}_i[n - m_i]$
2. Per-line loop absorption: $y_i[n] = (h_i * d_i)[n]$
3. Stereo extraction: $y_{\text{stereo}}[n] = C\, y[n]$
4. Orthogonal/general feedback mixing and injection: $x_{\text{in}}[n] = B\, u[n] + A\, y[n]$
5. Delay write: $\text{ring}_i[n] = x_{\text{in}, i}[n]$

When `absorptionMode = LEGACY_SCALAR_DAMPING` (`0`), the executor bypasses the M3.3 filter bank and runs the exact M3.2 scalar feedback/one-pole damping code path, preserving 100% bit-exact parity across all 23 historical presets and 18 frozen baselines.

## 3. Exact Delay-Proportional Attenuation Law

For an orthogonal feedback matrix $A$ ($\|A\|_2 = 1$), all system poles share a uniform exponential decay rate $\alpha(f) = \frac{3 \ln 10}{T_{60}(f)}$ (in nepers/second, i.e., $-60\text{ dB}$ over $T_{60}(f)$ seconds) if and only if each delay line's magnitude response satisfies:

$$|H_i(e^{j\omega})| = 10^{-\frac{3 m_i}{f_s\, T_{60}(\omega)}} = 10^{-\frac{3 D_i}{T_{60}(\omega)}}$$

Equivalently, in decibels per round trip on line $i$:

$$G_{i,\text{dB}}(\omega) = 20 \log_{10} |H_i(e^{j\omega})| = -\frac{60\, D_i}{T_{60}(\omega)}$$

Key consequence: **longer delay lines require proportionally deeper per-pass attenuation**, because signal energy circulates through them less frequently per second. Using a single uniform scalar gain across heterogeneous delay lengths causes short lines to decay faster than long lines, producing multi-slope decay curves and audible ringing on the longest modes.

## 4. Effective Delay $m_i$ vs. Allocated Buffer Capacity $C_i$ Invariance

A critical architectural invariant enforced across Candles M3.3 (`M3.3.0-A` and `reports/m3_3_delay_integrity_audit.json`) is the strict separation between:

- **Effective delay length $m_i$**: The acoustic round-trip delay in samples derived from the user's delay lengths (`customDelaysMs`, or distribution-generated lengths) multiplied by `sizeScale`.
- **Allocated circular buffer capacity $C_i$**: The physical ring-buffer length determined by the memory profile (`Compact` adds minimal safety guard samples; `Flexible` adds headroom for live `sizeScale` modulation without reallocation).

**Invariant**: All absorption gains and filter coefficients $H_i(z)$ MUST be computed exclusively from $m_i$ (`effectiveDelaySamples`), NEVER from $C_i$ (`bufferCapacitySamples`).

Verified in `reports/m3_3_delay_integrity_audit.json` at $f_s = 48{,}000\text{ Hz}$ for custom delays `[17.3, 23.9, 31.7, 43.1]` ms:

| Line | Requested (ms) | Effective $m_i$ (Compact / Flexible) | Capacity $C_i$ (Compact / Flexible) | Broadband $g_i$ (Compact = Flexible) |
| :--- | :---: | :---: | :---: | :---: |
| L0 | 17.3 | 830 / 830 | 838 / 1137 | `0.9514487867683546` |
| L1 | 23.9 | 1147 / 1147 | 1155 / 1565 | `0.9335341471003571` |
| L2 | 31.7 | 1522 / 1522 | 1530 / 2071 | `0.9127767794511000` |
| L3 | 43.1 | 2069 / 2069 | 2077 / 2810 | `0.8833235143908112` |

Both broadband gains and cascaded filter coefficients (`s1B0`, `s2B0`, etc.) are bit-exact (`diff = 0`) between `Compact` and `Flexible` profiles.

## 5. Internal Loop Absorption vs. Post-Output Tone EQ

Candles draws an explicit mathematical and UI distinction between **Internal Loop Absorption** and **Post-Output Tone EQ**:

- **Internal Loop Absorption $H_i(z)$** acts recursively inside each delay loop. Its attenuation compounds exponentially with every recirculation pass ($|H_i(f)|^{t / D_i}$), directly shaping the frequency-dependent decay time $T_{60}(f)$. A $-1\text{ dB}$ shelf at 4 kHz inside a 25 ms loop compounds to $-40\text{ dB}$ after 1 second of tail evolution, making high frequencies decay naturally faster while leaving the initial onset bright and natural.
- **Post-Output Tone EQ** acts once outside the feedback loop on the final wet output. It scales the static spectral envelope of the wet signal uniformly at all times $t$, without changing the decay slope $T_{60}(f)$ of any frequency band.

All M3.3 calibration routines, stability audits, and Absorption Lab presets shape reverberation decay strictly via internal loop absorption $H_i(z)$.

## 6. Coherent Dissipation-Rate Parameter Smoothing

When a user modulates `rt60Sec`, `hfDecayRatio`, `lfDecayRatio`, or crossover frequencies in real time, linearly interpolating raw IIR filter coefficients $(b_0, b_1, b_2, a_1, a_2)$ directly can transiently push poles outside the unit circle or create gain spikes. Instead, `CausalExecutor` smooths the underlying bounded physical parameters (with smoothing time constant independent of block size) and triggers bounded coefficient updates only when smoothed parameters move beyond a numerical deadband—achieving **zero transcendentals (`Math.pow`, `Math.tan`, `Math.cos`, `Math.sin`, `Math.exp`) in the steady-state per-sample audio loop**.

## 7. References

1. M. R. Schroeder, *"New Method of Measuring Reverberation Time,"* J. Acoust. Soc. Am., vol. 37, no. 3, pp. 409–412, 1965.
2. J.-M. Jot and A. Chaigne, *"Digital Delay Networks for Designing Artificial Reverberators,"* Proc. 90th AES Convention, Paris, 1991.
3. J.-M. Jot, *"An Analysis/Synthesis Approach to Real-Time Artificial Reverberation,"* Proc. IEEE ICASSP, 1992.
4. S. J. Schlecht and E. A. P. Habets, *"Accurate Reverberation Time Control in Feedback Delay Networks,"* Proc. DAFx-17, Edinburgh, 2017.
5. S. J. Schlecht and E. A. P. Habets, *"Scattering in Feedback Delay Networks,"* IEEE/ACM Trans. Audio, Speech, and Language Processing, vol. 28, pp. 1915–1924, 2020.
6. V. Välimäki, J. D. Parker, L. Savioja, J. O. Smith, and J. S. Abel, *"Fifty Years of Artificial Reverberation,"* IEEE Trans. Audio, Speech, and Language Processing, vol. 20, no. 5, pp. 1421–1448, 2012.

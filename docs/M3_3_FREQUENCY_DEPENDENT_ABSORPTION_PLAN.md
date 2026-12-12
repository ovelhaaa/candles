# M3.3 Plan — Frequency-Dependent Absorption & Multiband RT60 Calibration

## 1. Motivation

Milestone M3.2 established a mathematically rigorous **True Stereo FDN** foundation with single-channel mono delay lines, 10 orthogonal/diagnostic feedback matrix families, rectangular $B/C$, and a $2 \times 2$ stereo acoustic laboratory. Currently, each per-line filter $H_i(z)$ implements a broadband scalar gain $g_i$ and a single first-order low-pass damping pole:

$$
H_i(z) = \frac{g_i (1 - d_i)}{1 - d_i z^{-1}}
$$

While clean and strictly passive for $|g_i| < 1$ and $d_i \in [0, 1)$, a 1-pole filter couples decay time across frequencies with limited spectral shaping: it cannot independently specify low-frequency warmth (`63–250 Hz`), mid-band presence (`500 Hz–2 kHz`), and air-absorption high-frequency roll-off (`4–16 kHz`) strictly proportional to each delay length $m_i$.

## 2. Core M3.3 Mathematical Formulation (Jot / Schlecht Proportional Attenuation)

To achieve homogeneous, coloration-free multiband reverberation decay where every delay line decays at the same target $\text{RT}_{60}(\omega)$ across frequency (Jot & Chaigne 1991; Schlecht & Habets 2017):

$$
\left|H_i\!\left(e^{j\omega}\right)\right|_{\text{target}} = 10^{-\frac{3\, m_i}{f_s\, \text{RT}_{60}(\omega)}}
$$

Because $m_i$ differs across mono delay lines $i = 0, \dots, N-1$, each line requires its own delay-proportional absorption filter $H_i(z)$ whose log-magnitude scales linearly with $m_i$.

## 3. Proposed M3.3 Deliverables

1. **Per-Line Absorption Filter Library (Causal, Zero-Alloc, Passive-Bounded)**:
   - **Mode 1 (`onePole` — M3.2 baseline)**: preserved for backward compatibility.
   - **Mode 2 (`twoBandShelf` — Jot Low/High Shelving Biquad)**: exact closed-form first-order shelving filter matching independent `T60_DC`, `T60_Nyquist`, and crossover frequency $f_c$ per delay line $m_i$.
   - **Mode 3 (`threeBandBiquad` — Low / Mid / High)**: cascaded low-shelf + high-shelf absorption filter with explicit target $\text{RT}_{60}$ at Low, Mid, and High bands.
   - **Mode 4 (`graphicEq10Band` — Experimental, Schlecht/Välimäki style)**: optional multi-band absorption for research presets.
2. **Closed-Form Passivity & Stability Verification**:
   - Analytical upper bound $\max_{i,\omega} |H_i(e^{j\omega})| \cdot \sigma_{\max}(A) < 1$ verified during plan preparation and exposed in the FDN Designer stability panel.
   - Exact update of `evaluateLtiTransferMatrix` to substitute arbitrary $H_i(e^{j\omega})$ into $Q(z) = \operatorname{diag}(H_i(z) z^{-m_i})$, maintaining `< 1e-6` parity with CausalExecutor FFT.
3. **Octave-Band RT60 Calibration & Error Diagnostics**:
   - Extend the safeguarded numerical calibration framework (`src/dsp/analysis/calibration.ts`) to measure octave-band `T20`/`T30` (`125, 250, 500, 1000, 2000, 4000, 8000 Hz`) against target $\text{RT}_{60}(\omega)$ curves and report per-band relative error honestly.
4. **FDN Designer Absorption Curve Tab**:
   - Interactive target vs. achieved octave-band $\text{RT}_{60}(f)$ plot (measured from actual impulse responses, never fabricated from analytical approximations alone).
5. **Zero-Regression Preservation**:
   - Preserve all 18 historical frozen references (`bit_exact`), all 9 Classic presets, 7 Diffusion Lab presets, and 7 M3.2 Stereo FDN Lab presets.

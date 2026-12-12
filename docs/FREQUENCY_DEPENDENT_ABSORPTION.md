# Candles M3.3 — Frequency-Dependent Absorption & Octave-Band Qualification

## 1. Continuous Target Decay Curve $T_{60}(f)$

In `src/dsp/absorption/decayCurve.ts`, Candles defines a smooth, physically monotonic target reverberation time curve $T_{60}(f)$ parameterized in terms of musical decay ratios relative to the mid-band reference $T_{60,\text{mid}}$:

- **Broadband (`BROADBAND_RT60`)**: $T_{60}(f) = T_{60,\text{mid}}$ across all frequencies.
- **Dual-Band (`DUAL_BAND_RT60`)**: Smooth transition from $T_{60,\text{DC}} = T_{60,\text{mid}}$ to $T_{60,\text{HF}} = r_{\text{HF}} \cdot T_{60,\text{mid}}$ around crossover frequency $f_{\text{HF}}$:
  $$T_{60}(f) = \left[ \frac{1}{T_{60,\text{mid}}} + \left( \frac{1}{T_{60,\text{HF}}} - \frac{1}{T_{60,\text{mid}}} \right) \frac{(f / f_{\text{HF}})^2}{1 + (f / f_{\text{HF}})^2} \right]^{-1}$$
- **Three-Band (`THREE_BAND_RT60`)**: Independently shapes low-frequency decay ($T_{60,\text{LF}} = r_{\text{LF}} \cdot T_{60,\text{mid}}$ below $f_{\text{LF}}$), mid-band reference $T_{60,\text{mid}}$, and high-frequency decay ($T_{60,\text{HF}} = r_{\text{HF}} \cdot T_{60,\text{mid}}$ above $f_{\text{HF}}$) by combining LF and HF dissipation-rate transitions in inverse-RT60 (dissipation rate $\gamma(f) = 1 / T_{60}(f)$) space, guaranteeing strictly positive decay times and clean additive log-gain shelving composition.

Crossover placement enforces $f_{\text{LF}} < f_{\text{HF}}$ with safe frequency clamping below Nyquist ($f_s / 2$).

## 2. Multichannel Energy-Summed Octave-Band Measurement

To evaluate reverberation decay accurately on True Stereo FDNs (`src/dsp/absorption/octaveDecay.ts`), Candles measures decay across 7 ANSI/IEC octave bands centered at `125, 250, 500, 1000, 2000, 4000, 8000` Hz:

1. Each channel of the captured stereo impulse response $(h_L[n], h_R[n])$ is filtered with a zero-phase (or forward-backward / matched-order) bandpass octave filterbank (`order = 4` Butterworth IIR sections).
2. Band-limited instantaneous stereo energy is summed across both channels before backward Schroeder integration:
   $$E_k[n] = \sum_{m=n}^{L-1} \left( h_{L,k}[m]^2 + h_{R,k}[m]^2 \right)$$
   Summing stereo energy eliminates single-channel comb-null variance and provides an unbiased decay estimate of the coupled 2×2 system.
3. Linear regression on $10 \log_{10}(E_k[n] / E_k[0])$ over $[-5, -35]\text{ dB}$ yields $T_{30}$ (with fallback/diagnostic reporting for $T_{20}$ and EDT).
4. **Explicit Validity Taxonomy (`M3.3.0-D`)**: Every band explicitly reports `VALID`, `FILTER_LIMITED` (when filterbank intrinsic decay time approaches target $T_{60}$), `WINDOW_TOO_SHORT` (insufficient capture length for $-35\text{ dB}$ decay), `LOW_SNR` / `LOW_R2`, or `NON_MONOTONIC`. Invalid bands are never silently averaged into calibration error.

## 3. Synthetic Octave Filterbank Qualification

Before trusting the octave analyzer on FDN impulse responses, Candles qualifies the filterbank against ground-truth synthetic exponentially decaying white-noise signals ($e^{-t / \tau} \cdot w[n]$) at $T_{60} \in \{0.6, 1.5, 3.0\}\text{ s}$ across all 7 octave bands (`21` fixture bands total).

Measured results from `reports/m3_3_octave_filterbank_qualification.json` ($f_s = 48{,}000\text{ Hz}$):

- **Fixture bands passed**: **`21 / 21`** (`100%`)
- **Mean absolute relative error**: **`1.34%`**
- **Maximum absolute relative error**: **`7.62%`** (at 125 Hz, $T_{60} = 0.6\text{ s}$, where narrow absolute bandwidth $\Delta f \approx 88\text{ Hz}$ imposes the sharpest filter-impulse floor)

| Target $T_{60}$ (s) | 125 Hz | 250 Hz | 500 Hz | 1 kHz | 2 kHz | 4 kHz | 8 kHz |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **0.60 s** | 0.6457s (+7.62%) | 0.6087s (+1.45%) | 0.6146s (+2.43%) | 0.6136s (+2.27%) | 0.5990s (-0.17%) | 0.6004s (+0.07%) | 0.6044s (+0.73%) |
| **1.50 s** | 1.5572s (+3.81%) | 1.5257s (+1.71%) | 1.4783s (-1.45%) | 1.4885s (-0.77%) | 1.5015s (+0.10%) | 1.4871s (-0.86%) | 1.5040s (+0.27%) |
| **3.00 s** | 2.9502s (-1.66%) | 3.0286s (+0.95%) | 3.0293s (+0.98%) | 2.9963s (-0.12%) | 2.9959s (-0.14%) | 2.9889s (-0.37%) | 2.9968s (-0.11%) |

## 4. Dual-Band & Three-Band FDN Validation Results

### 4.1 Dual-Band Validation (`reports/m3_3_dualband_absorption_validation.json`)

| Case | Target Parameters | RMS Log Error (After) | Max Band Err (After) | 125 Hz (s) | 1 kHz (s) | 4 kHz (s) | 8 kHz (s) | Status |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Warm Chamber | `2.0s, HF=0.45 @ 2.8k` | `0.03473` | `5.81%` | 1.9958 | 1.7450 | 1.1211 | 0.9600 | `CALIBRATED` |
| Dark Velvet | `2.8s, HF=0.25 @ 1.8k` | `0.04651` | `8.34%` | 2.8343 | 1.8507 | 0.8687 | 0.7711 | `CALIBRATED` |
| Bright Airy | `1.8s, HF=0.80 @ 4.5k` | `0.00694` | `1.25%` | 1.8222 | 1.7741 | 1.6182 | 1.5099 | `CALIBRATED` |
| Tight Studio | `0.8s, HF=0.50 @ 3.5k` | `0.03367` | `4.70%` | 0.8271 | 0.7320 | 0.5164 | 0.4336 | `CALIBRATED` |

### 4.2 Three-Band Validation (`reports/m3_3_threeband_absorption_validation.json`)

| Case | Target Parameters | RMS Log Error (After) | Max Band Err (After) | 125 Hz (s) | 500 Hz (s) | 2 kHz (s) | 8 kHz (s) | Status |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Concert Hall Warm LF + Damped HF | `2.2s, LF=1.25@250, HF=0.45@3.2k` | `0.03735` | `5.47%` | 2.5241 | 2.2196 | 1.6675 | 1.0765 | `CALIBRATED` |
| Tight LF Control + Dark HF | `1.8s, LF=0.75@220, HF=0.35@2.6k` | `0.03168` | `5.16%` | 1.5074 | 1.6562 | 1.1516 | 0.7009 | `CALIBRATED` |
| Cathedral Bloom | `3.2s, LF=1.35@280, HF=0.30@2.4k` | `0.03014` | `5.49%` | 4.1355 | 3.2750 | 1.8571 | 1.0674 | `CALIBRATED` |
| Airy Plate | `2.0s, LF=0.85@240, HF=0.75@4.5k` | `0.01059` | `2.01%` | 1.7950 | 1.9301 | 1.8817 | 1.5930 | `CALIBRATED` |

All 8 dual-band and three-band cases achieve `CALIBRATED` status with all 7 octave bands strictly `VALID`.

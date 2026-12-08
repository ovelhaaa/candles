# Acoustic Metrics Specification — Candles M1.3

**Reference Implementation:** `src/dsp/analysis/*`  
**Important Scope Notice:** Candles implements mathematically explicit DSP acoustic characterization metrics inspired by room-acoustics literature (Schroeder 1965; ISO 3382 concepts; Abel & Huang 2006). Candles does **not** claim formal ISO 3382 measurement certification, IEC 61260 Class 1/2 filter-bank certification, or physical binaural room measurement equivalence.

---

## 1. System Classification (`LTI` / `LTV` / `NONLINEAR` / `UNKNOWN`)

Before interpreting impulse-response metrics, `classifyDspSystemStatic()` walks reverse reachability from `audioOut` ignoring bypassed and disconnected nodes:
- **`LTI`:** All active upstream nodes are static linear operators (e.g., `delay`, `allpass`, `comb`, `lpf`, `hpf`, `damping`, `biquad`, `fdn4`, `fdn8`, `mixer`, `multitap`, static `knob` CV, `audioOut` with `limiter = 0`).
- **`LTV`:** Linear operators with time-varying state/modulation (`lfo`, `chorus`, `phaser`, `tremolo`, `pitchShift`, modulated `modDelay`, LFO CV edges).
- **`NONLINEAR`:** Active amplitude-dependent operators (`audioOut` with `limiter = 1`, `clamp`, `envelope`, nonlinear `math` ASTs such as `tanh`, `abs`, `a * b`).
- **`UNKNOWN`:** Active custom expressions or dynamic CV chains whose linearity cannot be statically certified.

Optional empirical probes (`runEmpiricalSystemProbes()`) directly verify determinism (repeatability), homogeneity ($f(0.25x) \approx 0.25f(x)$), additivity ($f(x_1 + x_2) \approx f(x_1) + f(x_2)$), and time-shift invariance ($f(S_k x) \approx S_k f(x)$), conservatively downgrading optimistic static classifications whenever empirical tests fail.

---

## 2. Schroeder Energy Decay Curve (EDC) & Reverberation Times

Given discrete response $h[n]$ ($n = 0, \dots, N-1$) at sample rate $f_s$ and detected direct onset index $n_0$ (first sample reaching $\ge 10\%$ of peak amplitude):

$$E[n] = \sum_{k=n}^{N-1} h[k]^2 \quad (\text{computed in IEEE-754 Float64})$$

$$L_{\text{EDC}}[n] = 10 \log_{10}\!\left(\frac{E[n]}{E[n_0]}\right) \quad [\text{dB}]$$

Ordinary Least Squares (OLS) linear regression $L(t) \approx m t + b$ is fitted over full-resolution samples within each window (never over decimated plotting points):
- **`EDT`:** $[0, -10]\text{ dB}$, extrapolated to $-60\text{ dB}$ via $\text{RT} = -60 / m$.
- **`T20`:** $[-5, -25]\text{ dB}$, extrapolated via $\text{RT} = -60 / m$.
- **`T30`:** $[-5, -35]\text{ dB}$, extrapolated via $\text{RT} = -60 / m$.

Each metric reports `valueSec`, `slopeDbPerSecond`, `rSquared`, `residualErrorDb`, `sampleCount`, `timeRangeSec`, `valid`, and explicit `warnings`. Invalid, silent, pure-Dirac, truncated, non-decaying, or diverging signals return `valueSec: null` (`N/A` in UI) — **never** `0.00 s`.

---

## 3. Clarity & Temporal Energy Metrics

Relative to direct onset $n_0$ ($t = (n - n_0)/f_s$):
- **Speech Clarity (`C50`):** $10\log_{10}\!\left(\frac{\sum_{t \le 50\text{ms}} h^2}{\sum_{t > 50\text{ms}} h^2}\right)$ [dB]
- **Music Clarity (`C80`):** $10\log_{10}\!\left(\frac{\sum_{t \le 80\text{ms}} h^2}{\sum_{t > 80\text{ms}} h^2}\right)$ [dB]
- **Definition (`D50`):** $\frac{\sum_{t \le 50\text{ms}} h^2}{\sum_{t \ge 0} h^2} \in [0, 1]$
- **Center Time (`Ts`):** $\frac{\sum_{n \ge n_0} t_n\,h[n]^2}{\sum_{n \ge n_0} h[n]^2} \times 1000$ [ms]
- **Temporal Bands:** Energy fraction and dB relative to total across `[0–20 ms]`, `[20–50 ms]`, `[50–80 ms]`, `[80–200 ms]`, and `[> 200 ms]`.

---

## 4. Octave-Band Reverberation Time

Eight nominal octave bands centered at $f_c \in \{63, 125, 250, 500, 1000, 2000, 4000, 8000\}\text{ Hz}$ with edges $f_c / \sqrt{2}$ and $f_c \sqrt{2}$ (guarded below Nyquist). Each band is filtered by a **4th-order bandpass filter** implemented as two cascaded 2nd-order Butterworth bandpass biquad sections (Float64 state). Because narrow low-frequency bandpass filters exhibit intrinsic ringing ($\tau_{\text{filter}} \propto 1/B$), each band records `filterRingingGuardMs` and flags short decays approaching the filter's own impulse response duration.

---

## 5. Normalized Echo Density (NED) & Mixing Time

Following Abel & Huang (2006), using a normalized Hann window $w[m]$ ($\sum w[m] = 1$, default 20 ms) centered at sample $n$:

$$\sigma(n) = \sqrt{\sum_m w[m]\,h[n+m]^2}, \qquad \eta(n) = \frac{1}{\operatorname{erfc}(1/\sqrt{2})}\sum_m w[m]\,\mathbf{1}\!\left(|h[n+m]| > \sigma(n)\right)$$

where $\operatorname{erfc}(1/\sqrt{2}) \approx 0.3173105078629141$. Values are **never** artificially clamped at `1.0`. Mixing time $t_{\text{mix}}$ is reported as the earliest post-onset time where $\eta(n) \ge 0.90$ persistently for $\ge 20\text{ ms}$ (both thresholds configurable), accompanied by a `high | medium | low | unreached` confidence classification.

---

## 6. Electrical Stereo Correlation, Mid/Side & 2x2 Transfer Matrix

- **Electrical Interchannel Correlation:** Zero-lag Pearson correlation $\rho_{LR}$ over global, early ($0\text{–}80\text{ ms}$), late ($> 80\text{ ms}$), and sliding windows, plus maximum normalized cross-correlation over $\pm 1\text{ ms}$ lag. Explicitly labeled as **electrical interchannel correlation**, distinct from physical binaural IACC (which requires HRTF/dummy-head acoustic measurement).
- **Energy-Preserving Mid/Side:** $M[n] = (L[n] + R[n])/\sqrt{2}$, $S[n] = (L[n] - R[n])/\sqrt{2}$, satisfying the exact Parseval identity $E_M + E_S = E_L + E_R$. Stereo Width Index $= E_S / (E_M + E_S) \in [0, 1]$.
- **2x2 Transfer Matrix (`stereo-matrix` mode):** Two deterministic passes (excite L only $\rightarrow (h_{LL}, h_{RL})$, excite R only $\rightarrow (h_{LR}, h_{RR})$), measuring crosstalk $10\log_{10}(E_{RL}/E_{LL})$, $10\log_{10}(E_{LR}/E_{RR})$, and stereo symmetry.

---

## 7. Spectral & Time-Frequency Analysis

- **FFT Magnitude Spectrum:** Pure-TypeScript iterative Radix-2 FFT (`src/dsp/analysis/spectral/fft.ts`) zero-padded to power-of-two size (up to 65,536 points). Explicitly labeled **`Transfer Function Magnitude`** only for `LTI` systems excited by an impulse, and **`Excitation Response Spectrum`** for `LTV`, `NONLINEAR`, or non-impulse stimuli.
- **STFT Spectrogram:** Hann-windowed short-time Fourier transform (default `fftSize = 2048`, `hopSize = 512`) producing time-frequency magnitude frames in dB.

---

## 8. Verified References

1. M. R. Schroeder, "New Method of Measuring Reverberation Time," *Journal of the Acoustical Society of America*, vol. 37, no. 3, pp. 409–412, 1965.
2. J. S. Abel and P. Huang, "A Simple, Robust Measure of Reverberation Echo Density," *Proc. 121st AES Convention*, Paper 6985, Oct. 2006.
3. J.-M. Jot and A. Chaigne, "Digital Delay Networks for Designing Artificial Reverberators," *Proc. 90th AES Convention*, Preprint 3030, Feb. 1991.
4. R. Bristow-Johnson, *Cookbook Formulae for Audio EQ Biquad Filter Coefficients*, Audio EQ Cookbook.
5. W. G. Gardner, "Reverberation Algorithms," in *Applications of Digital Signal Processing to Audio and Acoustics*, Kluwer, 1998.

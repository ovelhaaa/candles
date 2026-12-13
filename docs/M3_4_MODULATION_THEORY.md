# Candles M3.4 — Modulation Theory & LTV Acoustics

## 1. Purpose and Physical Motivation

Static Feedback Delay Networks (FDNs) are Linear Time-Invariant (LTI) systems. When delay RAM is constrained (such as Candles' `<= 32 KiB` Compact Signature target at 48 kHz), a 4-line FDN has relatively short loop lengths (`9.7–28.1 ms`, total delay `~3,400 samples`), producing sparse low-order modal spacing that can exhibit audible metallic ringing or periodic flutter in long tails.

Time-varying internal delay modulation converts the FDN from an LTI system into a **Linear Time-Varying (LTV)** system:

$$m_i[n] = m_{i,0} + a_i \cdot q_i[n], \qquad q_i[n] \in [-1, 1]$$

where $m_{i,0}$ is the fixed nominal delay (in samples) preserved for absorption calibration, $a_i \ge 0$ is the peak excursion amplitude in samples, and $q_i[n]$ is a band-limited, deterministic modulation waveform.

Modulation disrupts stationary constructive interference across round trips, breaking up coherent modal peaks and dispersing late-tail periodicity without enlarging the delay line RAM footprint beyond a small headroom margin (`2 * ceil(a_i)` samples per line).

---

## 2. Exact Doppler Pitch Deviation Relation

For a single modulated delay line with instantaneous delay $m(t)$ (in seconds), the instantaneous fractional delay velocity is the dimensionless derivative:

$$v(t) = \frac{dm}{dt} = \frac{dm[n]}{dn} \quad \text{(samples / sample)}$$

Reading a signal from a moving tap produces an instantaneous frequency scaling factor $1 - v(t)$ (downward pitch shift when delay lengthens, $v > 0$; upward pitch shift when delay shortens, $v < 0$). The exact peak pitch deviation in cents is:

$$\Delta_{\text{cents}}^{+} = +1200 \log_2(1 + v_{\max}), \qquad \Delta_{\text{cents}}^{-} = 1200 \log_2(1 - v_{\max})$$

For a sinusoidal modulator $a_i \sin(2\pi f_i t + \phi_i)$ with depth $D_{\text{sec}}$ (seconds) and rate $f_i$ (Hz):

$$v_{\max} = 2\pi f_i D_{\text{sec}}, \qquad v_{\text{rms}} = \frac{v_{\max}}{\sqrt{2}}$$

For a smooth-random segment modulator with update rate $r_i$ (Hz) and curve maximum slope $S_{\max}$ (`1.5` for C1 smoothstep, $\pi/2 \approx 1.5708$ for raised cosine, `1.875` for C2 quintic Hermite, `1.0` for linear):

$$v_{\max} \le 2 \cdot D_{\text{sec}} \cdot r_i \cdot S_{\max}$$

---

## 3. Analytical Perceptual Regimes & Empirical Sideband Measurements

Candles classifies analytical single-line peak pitch deviation into five diagnostic regimes (`src/dsp/modulation/pitchAnalysis.ts`), while explicitly noting that analytical thresholds never replace human listening (`LISTENING_QUALIFICATION_PENDING`):

| Regime | Peak Pitch Range (cents) | Typical Musical Role |
| :--- | :--- | :--- |
| `STATIC` | `0` | Reference LTI tank (zero sidebands) |
| `SUBTLE_INVISIBLE` | `(0, 3.5]` | Modal de-correlation with minimal audible pitch motion |
| `ORGANIC_WARM` | `(3.5, 9.0]` | Lush studio tail movement |
| `NOTICEABLE_MOTION` | `(9.0, 22.0]` | Audible chorus-like shimmer/drift |
| `CREATIVE_CHORUS` | `> 22.0` | Explicit pitch-warble / detuned chorus effect |

Measured across sustained tones (`220, 440, 1000, 2000 Hz`) on the FDN-4 Hadamard Compact Signature architecture at 48 kHz (`reports/m3_4_pitch_sideband_analysis.json`):

| Configuration | Analytical Peak Pitch (cents) | Analytical Regime | Mean Excess Sideband vs Static (dB) | Max Excess Sideband (dB) |
| :--- | ---: | :--- | ---: | ---: |
| Static (`0 ms`) | `0.0000` | `STATIC` | `0.00` | `0.00` |
| Subtle (`0.25 ms @ 0.35 Hz`, multiRateSine) | `1.1096` | `SUBTLE_INVISIBLE` | `+6.14` | `+20.61` |
| Organic Sine (`0.45 ms @ 0.45 Hz`, multiRateSine) | `2.5691` | `SUBTLE_INVISIBLE` | `+14.54` | `+24.33` |
| Organic Drift (`0.55 ms @ 0.55 Hz`, smoothRandom) | `1.8320` | `SUBTLE_INVISIBLE` | `-0.38` | `+15.74` |
| Lush (`0.95 ms @ 0.65 Hz`, multiRateSine) | `7.8461` | `ORGANIC_WARM` | `+20.37` | `+28.45` |
| Creative Chorus (`1.80 ms @ 0.90 Hz`, multiRateSine) | `20.6603` | `NOTICEABLE_MOTION` | `+25.77` | `+45.30` |

Notice how `smoothRandom` at `0.55 ms @ 0.55 Hz` yields lower analytical peak pitch (`1.83 cents`) and far lower narrowband sideband concentration than periodic `multiRateSine` at `0.45 ms @ 0.45 Hz` (`2.57 cents`), because its modulation energy is continuously spread aperiodically across low frequencies rather than concentrated into discrete Bessel-function FM sideband lines.

---

## 4. Ensemble LTV Measurement Methodology

Because an LTV impulse response $h(n, \tau)$ depends on the instantaneous modulator phase $\phi_0$ at excitation time $\tau$, a single impulse capture is no longer a complete system description. Candles' LTV Acoustic Lab (`src/dsp/modulation/ltvLab.ts`) therefore evaluates modulated topologies using:

1. **Multi-Phase / Multi-Seed Ensemble IR Capture**: Renders $K$ independent realizations spanning uniformly offset initial phases/seeds and aggregates valid-only statistics (`mean`, `median`, `min`, `max`, `std` — never zero-filling invalid Schroeder regressions).
2. **Short-Time Spectral Peak Persistence**: Measures resonant peak prominence across overlapping late-tail STFT frames compared directly against the exact static reference.
3. **Sustained-Tone Sideband Battery**: Injects steady sinusoids (`220–2000 Hz`), discards warmup transients, and measures sideband energy around the carrier relative to the identical static FDN.
4. **Windowed Stereo Motion & Mono Compatibility**: Tracks sliding-window L/R correlation $\rho(t)$, L/R level balance drift, and worst-case mono downmix drop (dB).
5. **Strict LTI vs LTV System Classification**: `classifyDspSystem()` automatically marks any graph with active `stereoFdn` modulation or `modAllpass` modulation as `LTV`, while returning `LTI` whenever `modulationEnabled = false` or `modDepthMs = 0`.

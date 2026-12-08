# Stereo Spatial & Transfer Matrix Analysis — Candles M1.3

**Primary Implementation:** `src/dsp/analysis/stereo/stereoAnalysis.ts`, `src/dsp/analysis/render/offlineRenderer.ts`  
**Validation Suite & Reports:** `tests/analysis/stereo.test.ts`, `reports/m1_3_reference_fixtures.json`, `reports/m1_3_acoustic_metrics.json`

---

## 1. Explicit Scope: Electrical Correlation vs. Physical Binaural IACC

Candles operates on two-channel electrical signals $(L[n], R[n])$ produced by DSP topologies. All correlation metrics computed by `analyzeStereoResponse()` are **electrical interchannel correlations**. They are explicitly distinguished from physical binaural **Interaural Cross-Correlation (IACC)** as defined in room acoustics (ISO 3382), which requires acoustic propagation through a head-and-torso simulator or HRTF binaural rendering. Every `StereoMetrics` object and the `Stereo` tab in `AnalysisPanel` display this disclaimer verbatim.

---

## 2. Metrics Implemented

1. **Zero-Lag Pearson Interchannel Correlation ($\rho_{LR}$):**
   $$\rho_{LR} = \frac{\sum_n L[n]\,R[n]}{\sqrt{\left(\sum_n L[n]^2\right)\left(\sum_n R[n]^2\right)}}$$
   Evaluated across:
   - **Global** (entire post-onset response)
   - **Early** (`0–80 ms` post-onset)
   - **Late** (`> 80 ms` post-onset)
   - **Time-windowed curve** (`50 ms` Hann-windowed frames across the tail)
2. **Maximum Normalized Cross-Correlation ($\pm 1\text{ ms}$ lag):** Scans integer sample lags $\tau \in [-\lfloor 0.001 f_s \rfloor, +\lfloor 0.001 f_s \rfloor]$ to detect interchannel time delays (ITD-like electrical shifts) that reduce zero-lag correlation without true decorrelation.
3. **Energy-Preserving Mid/Side Decomposition:**
   $$M[n] = \frac{L[n] + R[n]}{\sqrt{2}}, \qquad S[n] = \frac{L[n] - R[n]}{\sqrt{2}}$$
   This orthogonal transformation preserves total energy exactly ($E_M + E_S = E_L + E_R$).
   - **Side-to-Mid Ratio:** $10 \log_{10}(E_S / E_M)$ [dB]
   - **Stereo Width Index:** $E_S / (E_M + E_S) \in [0, 1]$ (`0` = dual-mono, `0.5` = uncorrelated equal-energy stereo, `1.0` = phase-inverted pure Side)
   - **L/R Energy Balance:** $10 \log_{10}(E_R / E_L)$ [dB]
4. **Full 2×2 Stereo Transfer Matrix (`channelMode: 'stereo-matrix'`):**
   Two deterministic offline passes isolate each input channel:
   - Pass 1 (excite L only): produces $(h_{LL}, h_{RL})$
   - Pass 2 (excite R only): produces $(h_{LR}, h_{RR})$
   Reports direct energies ($E_{LL}, E_{RR}$), crosstalk ratios ($10\log_{10}(E_{RL}/E_{LL})$ and $10\log_{10}(E_{LR}/E_{RR})$), and stereo symmetry (`isSymmetric`, `symmetryDiffDb`).

---

## 3. Analytical Fixture Verification (`reports/m1_3_reference_fixtures.json`)

| Reference Signal (48 kHz, 1.0 s) | Global $\rho_{LR}$ | Stereo Width Index | Parseval Energy Rel. Error |
| --- | --- | --- | --- |
| Identical Dual-Mono ($L = R$) | `+1.000000` | `0.000000` | — |
| Phase-Inverted ($L = -R$) | `-1.000000` | `1.000000` | — |
| Independent Decorrelated Gaussian ($L \perp R$) | `-0.0012` | `0.5006` | `1.58e-14` |

Additionally, `tests/analysis/stereo.test.ts` confirms exact zero crosstalk ($E_{LR} = E_{RL} = 0$, symmetric) on isolated stereo delay graphs and exact non-zero $E_{RL}$ asymmetry detection on explicit L$\rightarrow$R cross-routed graphs.

---

## 4. Finding Across the 9 Built-in Presets

Running full `stereo-matrix` characterization across all 9 built-in presets (`reports/m1_3_acoustic_metrics.json`) revealed that **all 9 existing factory presets currently produce dual-mono responses** ($\rho_{LR} = +1.0000$, `stereoWidthIndex = 0.0000`, `crosstalk = -120 dB`) because their delay lines, comb filters, and FDN outputs are identically parameterized on L and R with symmetric `'both' -> 'both'` edges. This is a concrete, actionable finding enabled by M1.3 stereo analysis for future true-stereo reverb design (distinct L/R output tap signs, asymmetric FDN output extraction, or stereo-routed modulators).

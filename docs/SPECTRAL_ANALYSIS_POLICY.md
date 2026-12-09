# Spectral Analysis & Multichannel STFT Spectrogram Policy

**Milestone:** M1.3.1 (M1.3.1-B & M1.3.1-C)  
**Implementation:** `src/dsp/analysis/spectral/fft.ts`, `src/dsp/analysis/spectral/spectralAnalysis.ts`

---

## 1. Elimination of Silent 65,536-Sample FFT Truncation (M1.3.1-B)

Prior to M1.3.1, global FFT analysis silently capped inputs to 65,536 samples (`1.365 s` @ 48 kHz, `0.683 s` @ 96 kHz), silently omitting late echoes and long reverb tails from magnitude spectra.

M1.3.1 replaces that silent cap with three explicit coverage modes (`AnalysisConfig.spectralMode`):

| Mode | Default? | Behavior | Truncation Honesty |
|---|---|---|---|
| `full` | **Yes** | Analyzes the entire captured signal zero-padded to the next power of 2 up to `maxGlobalFftSize` (default $2^{20} = 1{,}048{,}576$ samples, $\approx 21.8\text{ s}$ at 48 kHz). Uses rectangular window for full-IR impulse captures (`unitImpulse`/`scaledImpulse`) and Hann window for prolonged/continuous excitations. | `isTruncated = false` when full signal fits; if signal exceeds `maxGlobalFftSize`, explicitly sets `isTruncated = true`, computes exact `coverageRatio < 1`, and emits warnings. |
| `region` | No | Analyzes explicit time interval `[spectralRegion.startSec, spectralRegion.endSec]` with Hann windowing. | `isTruncated = true` whenever region covers less than 100% of original capture; reports exact `regionStartSec`, `regionEndSec`, and `coverageRatio`. |
| `preview` | No | Fast bounded preview (default 65,536 samples) intended only for quick inspection. | Explicitly sets `mode = 'preview'`, `isTruncated = true` whenever capture exceeds preview length, and warns clearly. |

### Zero-Padding Honesty
`SpectralCoverage.resolutionNote` explicitly documents that zero-padding to the next power of 2 interpolates frequency bin spacing ($\Delta f = f_s / N_{\text{FFT}}$) without increasing physical spectral resolution beyond the analyzed signal duration $T_{\text{analyzed}}$.

---

## 2. Multichannel STFT Spectrogram (M1.3.1-C)

A naive mono sum $(L + R)/2$ completely cancels anti-phase stereo content ($L = -R$). Candles M1.3.1 supports five explicit STFT channel representations (`AnalysisConfig.spectrogramChannel` and live selector in the Frequency tab):

1. **`combinedEnergy` (Default):**
   $$P_{\text{combined}}[k] = |X_L[k]|^2 + |X_R[k]|^2$$
   Displayed in dB as $10 \log_{10}(P_{\text{combined}}[k] \cdot g^2)$. Phase-invariant total stereo power: completely immune to $L = -R$ cancellation and obeys orthogonal Parseval conservation $P_{\text{combined}}[k] = P_M[k] + P_S[k] = P_L[k] + P_R[k]$.
2. **`left`:** Left channel $L$ only.
3. **`right`:** Right channel $R$ only.
4. **`mid`:** Orthogonal energy-preserving Mid channel $M = (L + R)/\sqrt{2}$.
5. **`side`:** Orthogonal energy-preserving Side channel $S = (L - R)/\sqrt{2}$.

All STFT modes apply Hann windowing with coherent single-sided sinusoid gain normalization $2 / \sum w[n]$ and record exact conventions in `StftSpectrogramData.normalizationNote`.

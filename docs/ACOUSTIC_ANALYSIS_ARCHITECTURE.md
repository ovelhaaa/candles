# Acoustic Analysis Architecture — Candles M1.3

**Runtime Version:** `candles-m1.3.0`  
**Primary Modules:** `src/dsp/analysis/*`, `src/audio/AudioEngine.ts`, `src/components/AnalysisPanel.tsx`

---

## 1. Architectural Principles

1. **Single Shared DSP Kernel:** Offline acoustic characterization executes directly on `ReverbDspKernel` (`src/dsp/runtime/reverbKernel.js`), the exact same sample-by-sample DSP engine used by the live AudioWorklet and headless regression tests. No DSP primitives are re-implemented in the analysis layer.
2. **Isolation from Live Playback:** Offline analysis instantiates a fresh, deterministic `ReverbDspKernel` configured with `telemetryMode: 'offline'` and `enableParamSmoothing: false`, leaving live real-time audio state untouched.
3. **Non-Blocking Browser Execution:** In the UI, acoustic analysis runs inside a dedicated Vite Web Worker (`src/dsp/analysis/render/analysisWorker.ts`) orchestrated by `src/dsp/analysis/render/analysisClient.ts` with concurrency limited to 1 active job, cooperative cancellation, progress reporting, and stale-response rejection via monotonic job IDs.
4. **Full Provenance & Reproducibility:** Every `AnalysisResult` and `AnalysisSnapshot` records timestamp, `runtimeVersion`, `temporalSemantics` (`legacy_jacobi_1sample`), deterministic 64-bit FNV-1a `graphSignature` (independent of visual coordinates), excitation configuration, sample rate, capture duration, channel mode, limiter mode, memory profile, and wall-clock compute time.

---

## 2. Module Map (`src/dsp/analysis/`)

| Submodule | Responsibility |
| --- | --- |
| `types.ts` | Versioned interfaces for `AnalysisConfig`, `AnalysisResult`, `AnalysisSnapshot`, `ABComparisonResult`, `SystemClassification`, `SchroederEdcResult`, `OctaveBandAnalysis`, `EchoDensityResult`, `StereoMetrics`, and `SpectralResult`. |
| `excitations/excitations.ts` | Deterministic excitation generator library (`unitImpulse`, `scaledImpulse`, `sine`, `toneBurst`, `whiteNoise`, `noiseBurstSilence`, `pinkNoise`, `logSineSweep`, `multitone`) using Mulberry32 seeded PRNG and raised-cosine fade envelopes. |
| `diagnostics/systemClassifier.ts` | Conservative static reachability-aware `LTI` / `LTV` / `NONLINEAR` / `UNKNOWN` classifier plus optional empirical probes (repeatability, homogeneity, additivity, time-shift invariance). |
| `render/offlineRenderer.ts` | Deterministic single-pass, adaptive-duration, and 2x2 stereo transfer matrix (`hLL, hLR, hRL, hRR`) offline renderer with `limiterMode: 'off' | 'on' | 'preset'` applied to a cloned normalized graph. |
| `render/analysisWorker.ts` & `analysisClient.ts` | Dedicated Web Worker transport with progress messages, abort cancellation, stale-job dropping, and clean error reporting. |
| `decay/schroeder.ts` | Full-resolution `Float64` Schroeder backward integration, OLS `EDT`/`T20`/`T30`, $R^2$ goodness-of-fit, truncation diagnostics, and clarity/energy ratios (`C50`, `C80`, `D50`, `Ts`, temporal bands). |
| `decay/octaveBands.ts` | 4th-order cascaded second-order sections (2x Butterworth biquad bandpass) across 8 octave bands (`63 Hz`–`8 kHz`) with filter-ringing guard windows. |
| `density/echoDensity.ts` | Uncapped Abel & Huang (2006) Normalized Echo Density (`NED`) and configurable persistence-based mixing time estimator. |
| `stereo/stereoAnalysis.ts` | Electrical interchannel Pearson correlation (global, early, late, windowed, max cross-correlation lag), energy-preserving Mid/Side decomposition, and 2x2 transfer matrix crosstalk & symmetry metrics. |
| `spectral/fft.ts` & `spectralAnalysis.ts` | Pure-TypeScript iterative Radix-2 FFT/IFFT, log-spaced spectrum decimation, Hann-windowed STFT spectrogram, and explicit LTI vs excitation-response labeling. |
| `comparison/snapshots.ts` & `abCompare.ts` | Deterministic DSP graph signatures, lightweight serializable snapshots, compatibility checking, and structured A/B deltas. |
| `export/exporters.ts` | JSON report, CSV curves, and stereo WAV (**IEEE Float32** default + **PCM16**) exporters. |

---

## 3. Data Flow

```
Visual Graph (React Flow nodes, edges, macros)
        │
        ▼
normalizeDspGraph()   ──► Validation & canonical DspGraph (M1.1 contract)
        │
        ▼
applyLimiterModeToGraph(clonedGraph, 'off' | 'on' | 'preset')
        │
        ▼
Deterministic Offline Renderer (ReverbDspKernel, Float32 stereo or 2x2 matrix)
        │
        ├──► System Classifier (Static Reachability + Optional Empirical Probes)
        ├──► Schroeder Decay & Clarity (Float64 EDC, EDT/T20/T30, C50/C80/D50/Ts)
        ├──► 4th-Order SOS Octave-Band RT60 (63 Hz – 8 kHz)
        ├──► Abel & Huang Normalized Echo Density & Mixing Time
        ├──► Stereo Correlation, M/S Energy & 2x2 Transfer Matrix Analysis
        └──► Radix-2 FFT Magnitude Spectrum & Hann STFT Spectrogram
        │
        ▼
AnalysisResult ──► AnalysisSnapshot ──► A/B Compare / JSON / CSV / WAV Export
```

---

## 4. Compatibility with Legacy `AudioEngine.analyzeIR()`

`AudioEngine.analyzeIR()` in `src/audio/AudioEngine.ts` delegates directly to `runAcousticAnalysis()`, preserving the M1.2 return contract (`irL`, `irR`, `rt60`, `edt`, `t20`, `t30`, `edcDb`) while exposing the full M1.3 `analysis` payload alongside it.

# Candles M3.3 — Absorption & RT60 Calibration Designer Guide

## 1. Architectural Integration

The **Absorption & Calibration** lab (`src/components/AbsorptionCalibrationTab.tsx`) is integrated directly as a first-class tab inside the **True Stereo FDN & Absorption Lab** drawer (`FdnDesignerPanel.tsx`), sharing live FDN dimension ($N \in \{2, 4, 8\}$), feedback matrix family ($A$), injection/extraction matrices ($B, C$), and effective delay lengths ($m_i$) without duplicating designer state or mutating the active canvas prematurely.

## 2. Core UX Principles & Controls

### 2.1 Loop Absorption vs. Post-Output Tone EQ Clarity

At the top of the panel, an explicit architectural callout reminds the designer that **Loop Absorption $H_i(z)$** acts recursively inside each mono delay line (computed strictly from effective delay $m_i$, never buffer capacity $C_i$) to shape frequency-dependent decay $T_{60}(f)$, distinguishing it clearly from any post-output Tone EQ.

### 2.2 Musical vs. Advanced View Toggle

- **Musical View**: Exposes perceptual controls—Decay Profile Library selector, RT60 Mid (s), Size Scale, HF Decay Ratio, and LF Decay Ratio—keeping the workspace clean for rapid acoustic sculpting.
- **Advanced View**: Unlocks explicit **Absorption Mode** (`LEGACY_SCALAR_DAMPING`, `BROADBAND_RT60`, `DUAL_BAND_RT60`, `THREE_BAND_RT60`), **Filter Topology** (`firstOrderShelf`, `biquadShelf`, `onePole`), and independent **LF Crossover (Hz)** / **HF Crossover (Hz)** frequency controls.

### 2.3 Curated Decay Profile Library

Includes quick-start decay profiles (*Neutral Broadband 2s*, *Warm Chamber*, *Concert Hall*, *Dark Ambient*, *Airy Bright Plate*, *Tight Studio*) that populate draft absorption parameters cleanly without altering the live canvas graph.

### 2.4 Audition Modes

Supports three non-destructive offline IR audition buttons directly inside the designer:
- **Stereo Wet** — Raw stereo wet tail audition.
- **Level-Matched** — RMS-normalized comparison for fair brightness/decay evaluation without loudness bias.
- **Mono Sum** — Downmix check to detect phase cancellations or comb coloration.

## 3. Analytical Plots & Stability Inspector

1. **Target vs. Measured $T_{60}(f)$ Curve (Log-Frequency SVG)**: Plots the smooth continuous target $T_{60}(f)$ dashed curve from 63 Hz to 16 kHz, overlaid with measured octave-band points color-coded by validity status (`VALID` green vs. `FILTER_LIMITED` / `WINDOW_TOO_SHORT` amber).
2. **Per-Line Filter Response $|H_i(e^{j\omega})|$ (dB) + Line Table**: Visualizes every individual line's attenuation curve alongside a table showing effective delay $m_i$, buffer capacity $C_i$, delay in ms, DC gain, Nyquist gain, max gain, and max pole radius.
3. **Stability Inspector & Freeze Eligibility Card**: Live display of $\sigma_{\max}(A)$, $\sigma_{\max}(A)\cdot\max|H_i|$, $\sup_f \|A\cdot H(f)\|_2$, Stability Class badge, Freeze Policy badge (`FREEZE_SUPPORTED` / `FREEZE_REQUIRES_ATTENUATION` / `FREEZE_REJECTED`), Absorption RAM overhead in bytes, FLOPs/sample (`0 transcendentals in steady loop`), and total FDN mono delay RAM.

## 4. Off-Main-Thread Worker Calibration & Explicit Apply Gate (`M3.3.0-H`)

Clicking **Calibrate (Worker)** dispatches an `ABSORPTION_CALIBRATE` job to `src/workers/labExperimentWorker.ts` via `src/workers/labExperimentClient.ts`:

- **Zero Main-Thread Blocking**: All offline causal IR renders, octave-band Schroeder regressions, and bounded calibration iterations run off the UI thread.
- **Hard Termination Cancellation**: Clicking Cancel invokes `worker.terminate()` immediately, guaranteeing responsive cancellation even during long multi-second IR renders, and respawns a fresh worker for subsequent jobs.
- **Strict Non-Mutating Draft Discipline**: Running **Evaluate Design**, **Measure Only**, or **Calibrate (Worker)** NEVER modifies nodes on the React Flow canvas. Changes are committed to the active graph ONLY when the user explicitly clicks **Apply Calibrated** or **Push to Canvas**.
- **JSON Export**: Clicking **JSON** exports the complete calibration specification, before/after octave band measurements, stability audit, and provenance metadata.

## 5. Browser Verification Summary

Verified end-to-end on the minified Vite production build in Chromium (`reports/m3_3_browser_qualification.json`):
- Visually inspected via `reports/screenshots/m3-3-absorption-tab.png` and `reports/screenshots/m3-3-calibration-results.png`.
- Confirmed `rt60PlotVisible: true`, `perLinePlotVisible: true`, `stabilityCardVisible: true`, `advancedModeSelectorVisible: true`, `advancedTopologySelectorVisible: true`, `calibrationNonMutatingUntilApply: true`, `workerCalibrationRendered: true`, and `calibrationApplyBtnVisible: true`.
- Measured live Web Worker calibration in Chromium completed in `770.5 ms` (`CALIBRATED`, all 7 octave bands `125 Hz .. 8000 Hz` `VALID`, RMS log error `0.0211`).

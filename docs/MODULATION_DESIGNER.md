# Candles M3.4 — Modulation Designer UI & Worker Workflow

## 1. Integrated Lab Location

The **Modulation Designer** is integrated directly as the **`Modulation`** tab inside the **True Stereo FDN, Absorption & Modulation Lab** (`src/components/FdnDesignerPanel.tsx` -> `src/components/ModulationDesignerTab.tsx`), alongside `Designer`, `Absorption`, `Matrices`, `Energy Flow`, and `Sweeps`. All six tabs fit on one crisp single-line navigation bar with zero text wrapping or overflow.

## 2. Musical vs. Advanced Control Views

- **Musical View (Default)**:
  - Four one-click musical character presets: **Static** (`0 ms · LTI`), **Subtle** (`0.35 ms · Sine`), **Organic** (`0.65 ms · Drift`), and **Creative** (`1.80 ms · Chorus`).
  - Direct sliders for **Depth (ms)**, **Rate (Hz)**, **Rate Spread (%)**, and **Interpolator** selector (`cubic`, `linear`, `integer`, `allpassExperimental`).
- **Advanced View**:
  - Full control over **Generator Mode** (`none`, `sine`, `multiRateSine`, `smoothRandom`), **Phase Distribution** (`quadrature`, `uniformSpread`, `alternating`, `independentSeeded`, `rateSpread`), **Smooth Curve** (`smoothstep`, `raisedCosine`, `cubicHermite`, `linear`), **Deterministic Seed**, **Safety Policy**, and **Selective Per-Line Modulation** toggles/depths.
- **Experimental Opt-In Guard**: Selecting `allpassExperimental` immediately displays an amber `ALLPASS_FRACTIONAL_DELAY_EXPERIMENTAL` warning banner explaining that 1st-order Thiran all-pass is stateful, not proven LTV passive, and automatically rejects Freeze (`MODULATED_FREEZE_REJECTED`).

## 3. Trajectory Preview, Pitch Regime & Resource Cards

- **Delay Excursion Trajectories (`THEORETICAL PREVIEW`)**: Live SVG plot rendering $\Delta m_i(t)$ (ms) for every delay line over a 4-second window, explicitly badged `THEORETICAL PREVIEW` so deterministic offline preview trajectories are never confused with captured runtime telemetry. Displays $\Sigma \Delta m$ RMS, maximum pairwise line correlation $\max |r_{ij}|$, and a per-line table (`m_i (smp)`, `Cap`, `Rate`, `Depth`, `Peak Vel`, `Peak Pitch ¢`).
- **Pitch Regime, Freeze Safety & Analytical Resource Budget**: Real-time readouts for peak Doppler pitch shift (cents + regime classification), total delay RAM + headroom bytes, modulation overhead (+bytes, +FLOPs/sample, `0 trig`), and active Freeze policy (`STATIC_SAFE_FREEZE` or `MODULATED_FREEZE_REJECTED`).

## 4. Off-Main-Thread Web Worker LTV Lab & A/B Audition

- **Static vs. Modulated A/B Audition**: Instant stereo audition buttons (`Static` vs `Modulated`) render deterministic offline impulse/test clips without mutating the active canvas.
- **Run LTV Analysis (`MODULATION_ANALYZE`)**: Executes in the dedicated Web Worker (`src/workers/labExperimentWorker.ts`), returning 4-phase ensemble T30 (static vs modulated), spectral peak persistence delta (dB), frame-to-frame spectral correlation, windowed stereo motion ($\sigma(\text{IACC})$, worst mono drop), and sustained-tone sideband table across `220, 440, 1000, 2000 Hz` — plus one-click JSON export.
- **Run Sweep (`MODULATION_SWEEP`, 12 pts)**: Evaluates 12 bounded `(mode, depth, rate, interpolator)` candidates off-main-thread with hard worker cancellation (`Cancel`) and highlights the 3-objective **PARETO** front (minimizing spectral persistence, peak pitch shift, and T30 drift). Clicking `Load` updates the designer draft; only explicit **Apply to Canvas** mutates the graph!

## 5. Browser Verification Evidence

Live headless Chromium qualification (`npm run test:browser:causal`, `reports/m3_4_browser_qualification.json`) verified all controls, `THEORETICAL PREVIEW` badge, `ALLPASS_FRACTIONAL_DELAY_EXPERIMENTAL` banner, real Web Worker execution (`3,484.9 ms` LTV analysis, `13,022.9 ms` 12-point sweep with 5 Pareto-optimal rows), and explicit canvas application on both `/` and `/candles/`:
- `reports/screenshots/m3-4-mod-presets.png`
- `reports/screenshots/m3-4-mod-designer.png`
- `reports/screenshots/m3-4-mod-sweep.png`

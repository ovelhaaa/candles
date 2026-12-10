# Diffusion Designer & Echo Density Lab

## 1. Purpose & Non-Destructive Sandbox Philosophy

The **Diffusion Designer** (`src/components/DiffusionDesignerPanel.tsx`, engine in `src/dsp/diffusion/diffusionDesigner.ts`) is an interactive causal diffusion laboratory accessible from the TopBar (`Diffusion` button, `data-testid="topbar-diffusion-button"`).

Its core UX invariant is **non-destructive candidate isolation**: generating candidates, changing delay distributions, running Equal-Memory comparisons, or sweeping parameter spaces **never mutates the user's active graph or live audio patch** until an explicit insert action is clicked (verified in `tests/diffusion/designer.test.ts` and `reports/m3_1_browser_qualification.json`).

---

## 2. Five Supported Topology Families

1. **`cascade`** — Specialized `diffuserBank` (1–8 stages, Strategies A–F, coefficient patterns, LTI).
2. **`nested`** — Specialized `nestedAllpass` (2-level or 3-level strictly causal Gardner topology, LTI).
3. **`modulated`** — Specialized `modAllpass` cascade with quadrature stereo LFOs (LTV when `modDepthMs > 0`).
4. **`stereoCascade`** — Decorrelated stereo `diffuserBank` interleaved with orthogonal `stereoRotate` stages (LTI).
5. **`fdnDiffuser`** — Causal FDN-4 testbed with configurable input/output diffusion for echo-density investigation (LTI).

---

## 3. Three Laboratory Views

### 3.1 Generator & Metrics Tab
- Configures topology family, stage count, delay distribution strategy, min/max delay (ms), coefficient pattern, base gain $g$, stereo spread, modulation parameters, and target sample rate (`44.1 / 48 / 96 kHz`).
- Displays live causal metrics:
  - **Guarded Mixing Time** (explicitly reports `N/A` and invalidation reason if threshold not reached).
  - **NED Profile** (`50 ms / 100 ms / Late` + Peak NED).
  - **Coloration & Crest Factor** (autocorrelation periodicity index, crest factor dB, system class `LTI`/`LTV`, LTI flatness).
  - **Stereo & IACC** (`lateIacc`, mono-sum drop dB).
  - **Exact Causal Plan Memory Breakdown**: `Delay RAM`, `Scalar State`, `Signals+Params`, `Scratch (128)`, and `Total Resident`.

### 3.2 Equal-Memory Lab Tab
- Runs deterministic causal evaluations across fixed delay-RAM budgets (`8 / 16 / 32 / 64 / 128 KiB`).
- Reports **Delay RAM** separately from **Non-Delay Overhead** (scalar state, signals, params, scratch block).
- Marks topologies whose physical minimum allocation exceeds the budget honestly as **`INFEASIBLE`** instead of silently altering parameters.
- Any feasible candidate can be loaded directly into the Generator tab via `Load`.

### 3.3 Bounded Parameter Sweep & Pareto Tab
- Runs a bounded, asynchronous, **cancellable** sweep (`AbortController`, selectable `12 / 18 / 24 / 36` max points) with live progress bar.
- Computes the multi-objective **Pareto front** (`FRONT` vs `dom`) across mixing time, NED, coloration periodicity, delay RAM, and operation cost.
- Supports one-click **JSON** and **CSV** export of full sweep datasets (`exportSweepToJson`, `exportSweepToCsv`).

---

## 4. Seven Explicit Actions

| Action | Behavior | Mutates Main Graph? |
|---|---|---|
| **Generate** | Compiles & evaluates isolated causal candidate IR + memory breakdown. | No |
| **Analyze** | Re-runs full candidate acoustic evaluation. | No |
| **Audition** | Plays peak-normalized (`-3 dBFS`) candidate impulse response via isolated Web Audio buffer playback. | No |
| **Compare A/B** | Saves reproducible causal v2 snapshot and opens the Acoustic Analysis Panel for A/B comparison. | No |
| **Save Snapshot** | Stores reproducible causal v2 snapshot (`compiledIR` + `normalizedGraph`) into Acoustic Lab history. | No |
| **Insert into Graph** | Explicitly inserts generated diffusion subgraph into the canvas, switches engine to `causal_topological_v1`, and pushes an Undo checkpoint (`Ctrl+Z` reverts cleanly). | **Yes (explicit + undoable)** |
| **Save as Macro** | Packages the generated diffusion subgraph into a reusable custom macro definition. | Adds to macro library |

# True Stereo FDN & Matrix Designer Guide

## 1. Opening & Non-Mutating Workflow

Click **FDN Lab** (`data-testid="topbar-fdn-button"`) in the TopBar to open the **True Stereo FDN & Matrix Designer** slide-over drawer.

- Generating, inspecting, editing matrices, auditioning, running equal-memory comparisons, or executing parameter sweeps operates in an isolated candidate sandbox and **never mutates the active main graph** until you explicitly click **Insert**, **Macro**, or **Snapshot**.
- Verified in real headless Chromium (`reports/m3_2_browser_qualification.json`): `nonMutatingOnGenerate: true`, `topBarZeroOverlap1440px: true` (`0` overlapping controls at `1440px`).

## 2. The Four Tabs

### Tab 1 — Designer & Stereo Lab
- Configure dimension $N \in \{2, 4, 8\}$ (mono lines), feedback matrix family (10 families + 4 sparse sub-modes), rectangular injection $B$ (6 families), extraction $C$ (7 families), $B/C$ coupling (5 modes), delay distribution strategy, min/max delay (ms), feedback gain, damping, optional 3-stage input / 2-stage output `diffuserBank`, and `Compact` vs `Flexible` memory profile.
- Displays 4 key telemetry cards: **Mono FDN Delay RAM** (with explicit savings vs. stereo-duplicated), **2×2 Transfer Rank** (`FULL-RANK STEREO` vs `RANK-1 COLLAPSED` with mean $\sigma_2/\sigma_1$), **Decay T30 / Mixing Time**, and **IACC / Mono Drop / Fast Path**.
- Renders the full **True Stereo 2×2 Lab Early vs. Late Window Table** (`0–50 ms`, `50–100 ms`, `100–300 ms`, `300–1000 ms`, `adaptive_late`), explicitly distinguishing `VALID` windows from `BELOW_ENERGY_FLOOR` (`N/A`) windows.
- Actions: **Generate & Analyze**, **Audition** (renders a 1.5 s true-stereo impulse via Web Audio), **Compare A/B** (saves snapshot and opens Acoustic Lab), **Snapshot**, **Insert** (undoable insertion + automatic `causal_topological_v1` activation), **Macro**, and **JSON** export.

### Tab 2 — Matrix Inspector
- Interactive diverging color heatmaps for Feedback Matrix $A$ ($N \times N$), Injection Matrix $B$ ($N \times 2$), and Extraction Matrix $C$ ($2 \times N$).
- Live structural diagnostics banner: $\|A^\top A - I\|_F$, $\sigma_{\max}(A)$, $\rho(A)$, Rank & Connected Components, and $B/C$ orthonormality errors.
- Toggle **Edit Coefficients Verbatim** to modify any cell of $A$, $B$, or $C$ directly; edits are preserved verbatim without silent normalization.
- Explicit opt-in buttons:
  - **Normalize ($\sigma_{\max}$)** — scales $A \leftarrow A / \sigma_{\max}(A)$
  - **Project to Orthogonal** — nearest orthogonal matrix via Newton-Schulz polar decomposition (verified reducing `1.89` orthogonality error to `2.88e-16`)
  - **Orthonormalize B/C** — explicit Gram-Schmidt orthonormalization of $B$ columns and $C$ rows
  - **Restore Family** — resets custom overrides to parametric family defaults

### Tab 3 — Energy Flow
- Inspects per-line mono delay-line telemetry (`L0..L{N-1}`): delay (ms & samples), mono buffer size, peak amplitude, RMS, accumulated energy bar, active unread stored energy, and fault count.
- Explicitly contrasts total mono delay RAM against stereo-duplicated equivalent RAM.

### Tab 4 — Equal-Memory & Sweeps (Dedicated Web Worker)
- Both **Equal-Memory FDN Lab (16–256 KiB)** and **Bounded FDN Parameter Sweep & Pareto Front** execute off the main UI thread inside `LabExperimentWorker` (`src/workers/labExperimentWorker.ts`), confirmed in real Chromium with the `WEB WORKER` badge (`reports/m3_2_browser_qualification.json`).
- Supports immediate **Cancel** (terminating the worker and ignoring stale replies via monotonic `requestId`), budget selector tabs (`16 / 32 / 64 / 128 / 256 KiB`), explicit `FEASIBLE` / `INFEASIBLE` status labeling, Pareto-front badges, one-click **Load** into the designer, and **Export CSV / Export JSON**.

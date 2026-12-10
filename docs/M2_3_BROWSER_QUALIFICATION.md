# Real Browser Production Qualification — Candles M2.3

Milestone M2.3 qualifies the **actual minified Vite production build (`dist/`)** in real headless Chromium (`playwright` Node.js API, `scripts/verify-browser.mjs`) across both root (`/`) and GitHub Pages sub-path (`/candles/`) deployments.

- **Reports**:
  - `reports/m1_3_1_browser_verification.json`
  - `reports/m2_3_browser_parity.json`
  - `reports/m2_3_browser_benchmarks.json`
- **Overall Status**: **`PASS`** (`0` page errors, `0` console errors, `0` missing static assets, `0` failed requests on both `/` and `/candles/`).

---

## Environments & Deployment Paths Verified

| Check | Result | Details |
| :--- | :--- | :--- |
| Public Root `/` | **PASS** | `window.__candlesRuntime` hidden (`publicBridgeHidden: true`), `0` errors |
| GitHub Pages Sub-path `/candles/` | **PASS** | `dualEngineWorklet` (Causal v1) + `compilerWorker` + `analysisWorker` all loaded & active, `0` failed requests |
| Restricted `localStorage` (`SecurityError`) | **PASS** | App boots cleanly with `0` page errors |

---

## Dual-Engine Real-Time AudioWorklet Qualification (Chromium @ 44.1 kHz, 128-sample quanta)

| Preset | Active Engine | Runtime State | Observed Audio Peak | Worklet Faults |
| :--- | :--- | :--- | ---: | ---: |
| `Tape Echo` | `causal_topological_v1` | `ACTIVE` | `0.739046` | `0` |
| `4x4 FDN Reverb` | `causal_topological_v1` | `ACTIVE` | `0.768946` | `0` |
| `Shimmer Reverb` | `causal_topological_v1` | `ACTIVE` | `0.640310` | `0` |
| `Giant Space (FDN-8)` | `causal_topological_v1` | `ACTIVE` | `0.744610` | `0` |

### Real-Time Structural Safety & Recovery Verified in Chromium
1. **Causal Hot Parameter Coalescing**: Changing `fdn.decay` (`0.8 -> 0.73`) in `causal_topological_v1` used the coalesced fast path (`causalHotParamOk: true`) with zero structural recompilation.
2. **Algebraic Cycle Rejection & Last-Valid-Plan Retention**: Bypassing delay `d1` inside `4x4 FDN Reverb` immediately transitioned UI state to `REJECTED · ACTIVE≠EDIT` while **preserving active causal plan revision `17`**. Exciting the engine during the rejected state produced continuous real audio (`retainedPeak: 0.739046`, `0` faults). Un-bypassing `d1` automatically recovered to `ACTIVE` (`activeDiffersFromEditing: false`).
3. **Compiler Inspector & Performance Monitor**: Both opened cleanly, displayed live dual-engine state, highlighted algebraic cycles on canvas (`2` nodes tagged), and passed all tab checks.

---

## Real Browser AudioWorklet Benchmarks (`reports/m2_3_browser_benchmarks.json`)

| Preset | Sample Rate | Quantum Budget | Quanta Processed | Worker Compile Time | Plan Memory | `clockAvailable` | Avg / Max Quantum |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- | :--- |
| `Tape Echo` | 44.1 kHz | 2.902 ms | 2,649 | 12.0 ms | 212,660 B | `false` | `null` / `null` |
| `4x4 FDN Reverb` | 44.1 kHz | 2.902 ms | 3,087 | 18.5 ms | 125,606 B | `false` | `null` / `null` |
| `Shimmer Reverb` | 44.1 kHz | 2.902 ms | 3,486 | 26.7 ms | 157,199 B | `false` | `null` / `null` |
| `Giant Space (FDN-8)` | 44.1 kHz | 2.902 ms | 3,889 | 38.8 ms | 512,590 B | `false` | `null` / `null` |

> **Scientific Honesty Disclosure**: In this headless Chromium build (`/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell`), `performance.now()` is **not exposed** inside `AudioWorkletGlobalScope`. Candles detects this honestly (`clockAvailable: false`), reports `avgQuantumDurationMs: null`, `maxQuantumDurationMs: null`, and `quantumBudgetFraction: null`, and displays `"Worklet high-resolution clock unavailable in this browser AudioWorkletGlobalScope"` in the Performance Monitor UI — never fabricating timing or CPU percentages.

---

## End-to-End Acoustic Lab, Snapshots & Migration Checks

- **Acoustic Lab**: Cancel in-flight 30s run (`true`), spectral coverage `FULL 100% • FFT 65536`, all 5 STFT channel modes, all 6 tabs, 2×2 Stereo Transfer Matrix, Output Limiter ON (`NONLINEAR` + `CAVEATS` badge), Direct Legacy × Causal card + Audible A/B controls, Causal v2 snapshot with `compiledIR` + isolated exact re-run (`sig: exact`).
- **Project Persistence & Migration**: Invalid JSON rejected atomically (`true`), pre-M2.3 project without `executionConfig` loaded strictly as `legacy_jacobi_1sample` (`true`), explicit Upgrade to Causal modal upgraded cleanly (`true`).
- **Visual Screenshots Inspected**:
  - `reports/screenshots/m2-3-causal-active.png`
  - `reports/screenshots/m2-3-cycle-retained.png`
  - `reports/screenshots/m2-3-perf-monitor.png`
  - `reports/screenshots/m2-3-legacy-vs-causal.png`
  - `reports/screenshots/m2-3-migration-modal.png`
  - `reports/screenshots/m2-1-compiler-inspector.png`

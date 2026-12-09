# Candles — Milestone M1.3.1 Results: Acoustic Integrity & Release Qualification

## 1. Executive Summary

Milestone **M1.3.1 — Acoustic Integrity & Release Qualification** hardens the scientific, mathematical, operational, and CI-qualification integrity of the Candles acoustic validation laboratory prior to **M2 (Graph Compiler & Causal Scheduler)**.

No DSP primitive mathematics, factory preset topologies, or `legacy_jacobi_1sample` execution semantics were altered, and no M2 compiler/scheduler features were prematurely implemented. All historical M1.1, M1.2, and M1.3 reports remain preserved untouched.

### Qualification Verdict

- **Automated Test Suites**: **107 / 107 passed** (`0` failed, `0` skipped) across core (`95`), M2 baseline/temporal fixtures (`6`), extended acoustic (`4`), and extended 30s stability (`2`).
- **TypeScript & Production Build**: `tsc --noEmit` (`0` errors) and `vite build` (clean minified bundle + dedicated `analysisWorker` chunk).
- **Real Browser Qualification (Playwright Chromium)**: **`ok: true`** on minified `dist/` served at both `/` and `/candles/`, with `0` console errors, `0` uncaught page errors, and `0` missing static assets.
- **Golden Acoustic Baseline**: Captured and hashed (`SHA-256` Float32 WAVs + full JSON manifest) for all 9 factory presets (`48 kHz`, `5.0 s`, full-IR `262,144`-pt FFT, 3-pass simultaneous `stereo-matrix`) plus 4 complementary rate/mode captures.
- **Work Packages Qualified**: **15 / 15 (`M1.3.1-A` through `M1.3.1-O`)**.

> **Honest Git Environment Note:** The workspace snapshot does not contain a `.git` directory; all reports therefore record `gitRepositoryPresent: false` and `headCommit: null`, citing reference baseline commit `a9a7729e43ac70633ea41ea349a89883fea5550b` from the milestone specification rather than fabricating a commit hash.

---

## 2. Work Package Qualification Matrix (`M1.3.1-A` – `M1.3.1-O`)

| ID | Priority | Scope | Verification Evidence | Status |
| --- | --- | --- | --- | --- |
| **M1.3.1-A** | P0 | Stereo matrix integrity: 3-pass real simultaneous dual-channel + L-only + R-only capture, superposition discrepancy detection, honest labels, aggregated per-pass telemetry | `integrity.test.ts` (asymmetric LTI `diff < 1e-6`; nonlinear mono-sum clamp `peakL=0.5`, `superpositionDiff=0.5`; stereo-coupled limiter `diff > 0.05`); `reports/m1_3_1_acoustic_integrity.json` | **Qualified** |
| **M1.3.1-B** | P0 | Eliminated silent 65,536-sample FFT truncation: `full` default up to $2^{20}$, `region`, `preview`, full `SpectralCoverage` metadata, zero-padding honesty | `spectralIntegrity.test.ts` + `reports/m1_3_1_spectral_validation.json` (late echo at sample 80,000 detected with `13.979 dB` ripple across 44.1/48/96 kHz at `100%` coverage vs `49.5%`/`45.5%`/`34.1%` in explicit `preview`) | **Qualified** |
| **M1.3.1-C** | P1 | Multichannel STFT spectrogram: `combinedEnergy` default ($P_L + P_R$), `left`, `right`, `mid`, `side` | `spectralIntegrity.test.ts` + `reports/m1_3_1_spectral_validation.json` (1 kHz out-of-phase $L=-R$: `combinedEnergy = +2.384 dB`, `side = +2.384 dB`, `mid = -120 dB`); all 5 modes exercised in browser UI | **Qualified** |
| **M1.3.1-D** | P1 | Conservative system classifier: universal CV checks outside `switch`, audio-derived CV $\to$ `NONLINEAR`, affine/autonomous $H(0)\ne 0$, AST-based `math` inspection, zero-input empirical probe, strict non-promotion (`UNKNOWN` never auto-promoted to `LTI`) | `classification.test.ts` (all bypassed/disconnected, `pitchShift`, audio-CV, affine `knob`/`math`, autonomous `lfo`, and unknown-operator non-promotion tests pass) | **Qualified** |
| **M1.3.1-E** | P1 | Qualified adaptive capture: excitation-end + static delay lower bound + live `kernel.getInternalBufferEnergy()`, automatic disable for continuous/autonomous/affine/modulated-delay topologies | `adaptiveCapture.test.ts` (all 9 topologies pass; 1.5s sparse echo holds `0.5079` internal delay energy and does not stop early during silent gaps) | **Qualified** |
| **M1.3.1-F** | P1 | Decay metric integrity & fault propagation: `DecayOriginMetadata`, interrupted vs continuous excitations, internal-buffer truncation audit, `measurementValidity` (`valid` / `valid_with_caveats` / `invalid`) across all sections, snapshots, and JSON/WAV exports | `integrity.test.ts` + `reports/m1_3_1_acoustic_integrity.json` (continuous white noise sets `measurementValidity='invalid'`, `t20=null`, propagated to JSON & WAV warnings; internal buffer residual >0.5% flags truncation) | **Qualified** |
| **M1.3.1-G** | P0 | Centralized `AnalysisConfig` validator & 512 MB conservative combined working-set memory cap shared across UI, Worker, client, persistence, and headless API | `m1_3_1_persistenceIntegrity.test.ts` + `reports/m1_3_1_persistence_validation.json` (rejects invalid sample rates, non-pow2 blockSize/FFT, NaN/Infinity, reversed regions/adaptive bounds, reserved keys, and >512 MB RAM budgets) | **Qualified** |
| **M1.3.1-H** | P0 | Macro expansion DoS guardrails: memoized $O(V+E)$ pre-expansion DAG cost projection + incremental budgets + atomic full `normalizeDspGraph()` validation + deep reserved-key (`__proto__`/`constructor`/`prototype`) rejection | `m1_3_1_persistenceIntegrity.test.ts` + `reports/m1_3_1_persistence_validation.json` (14-level exponential macro DAG bomb projected & rejected in `0.596 ms` before allocation; active project preserved atomically) | **Qualified** |
| **M1.3.1-I** | P1 | Reproducible versioned v2 snapshots (`kind: 'reproducible' | 'summary'`), parameterized `computeDspGraphSignature(graph, temporalSemantics)`, immutable `normalizedGraph`, isolated `rerunReproducibleSnapshot()` | `m1_3_1_persistenceIntegrity.test.ts` (`exactGraphSignatureMatch: true`, `maxMetricAbsDiff: 0`, `abCompatible: true`; legacy v1 snapshots preserved honestly as `summary`); verified in Chromium UI (`Re-run` button) | **Qualified** |
| **M1.3.1-J** | P1 | A/B comparison compatibility audit across sampleRate, excitation, limiterMode, channelMode, memoryProfile, spectralMode, temporalSemantics, and validity (`exploratoryOnly`, guarded `%` deltas) | `m1_3_1_persistenceIntegrity.test.ts` + Chromium A/B UI (`exploratoryWarningVisible: true`) | **Qualified** |
| **M1.3.1-K** | P0 | Replaced broken `@playwright/cli` CI step with versioned `playwright` (`^1.65.2`) devDependency + deterministic Playwright JS API harness (`scripts/verify-browser.mjs`) serving `dist/` at `/` and `/candles/`; updated `.github/workflows/ci.yml` while keeping `deploy.yml` intact | `npm run test:browser` (`ok: true`, `23.4 s`, `0` errors, 4 rendered UI screenshots visually inspected) | **Qualified** |
| **M1.3.1-L** | P1 | Web Worker pre-spawn config validation, clean terminate/respawn cancellation, genuine cooperative chunked async fallback yielding every 16 blocks with mid-run `AbortSignal` cancellation & 15s cap | `integrity.test.ts` (mid-run cancellation + 15s cap enforced) + Chromium `cancelTriggered: true` | **Qualified** |
| **M1.3.1-M** | P1 | Golden Acoustic Baseline in `reports/baselines/m1_3_1/` for all 9 presets @ 48 kHz + Float32 WAVs & SHA-256 + 4 complementary captures + M1.3 comparison | `reports/baselines/m1_3_1/manifest.json`, `docs/M1_3_1_GOLDEN_BASELINE.md`, `reports/m1_3_1_baseline_comparison.json` | **Qualified** |
| **M1.3.1-N** | P1 | 8 deterministic M2 temporal reference fixtures locking `legacy_jacobi_1sample` behavior vs future causal M2 expectations (zero M2 implementation) | `tests/baseline/m2TemporalFixtures.test.ts` (`6/6` passed) + `reports/m1_3_1_m2_reference_manifest.json` | **Qualified** |
| **M1.3.1-O** | P1 | Refined M2 compiler specification with SCC/instantaneous-subgraph rules, parameter-dependent feedthrough, explicit legacy migration policy, and M1.3.1 baseline contract | `docs/M2_GRAPH_COMPILER_REQUIREMENTS.md` | **Qualified** |

---

## 3. Automated Test Execution Summary

| Command | Scope | Tests | Passed | Failed | Skipped |
| --- | --- | ---: | ---: | ---: | ---: |
| `npm test` | Core DSP, Graph, Presets, Regression, Interpolation, Memory, Stability, Analysis (M1.3 + M1.3.1 Integrity/Spectral/Classification/Adaptive), Persistence | 95 | 95 | 0 | 0 |
| `npm run test:baseline` | M1.3.1-N M2 Temporal Reference Fixtures (8 topologies) & M1.3.1-M 9-Preset Determinism | 6 | 6 | 0 | 0 |
| `npm run test:analysis:extended` | Extended 9-preset acoustic characterization & 3 controlled acoustic experiments (A/B/C) | 4 | 4 | 0 | 0 |
| `npm run test:stability:extended` | 30-second limiter-OFF stereo stability & dynamic stress sweeps | 2 | 2 | 0 | 0 |
| **Total Automated Node/TSX Suites** | **All suites** | **107** | **107** | **0** | **0** |

---

## 4. Real Browser Qualification (`reports/m1_3_1_browser_verification.json`)

Executed against the minified Vite production build (`dist/`) via `npm run test:browser` (`scripts/verify-browser.mjs`, Playwright Node API, headless Chromium):

- **Public Root (`/`)**: `publicBridgeHidden: true` (`window.__candlesRuntime` strictly gated behind `?testBridge=1`), `0` page errors, `0` console errors.
- **GitHub Pages Subpath (`/candles/`)**: `workerAnalysisOk: true` (dedicated module Web Worker resolves and completes analysis cleanly under subpath deployment), `0` failed HTTP requests, `0` page/console errors.
- **Restricted Storage (`localStorage` throwing `SecurityError`)**: `resilient: true`, `0` uncaught errors.
- **AudioWorklet & Editor Flows**: Web Audio `AudioContext` (`running`, `44,100 Hz`) + AudioWorklet initialized cleanly; verified non-zero audio peaks on `Tape Echo` (`0.739`), `4x4 FDN Reverb` (`0.769`), and `Shimmer Reverb` (`0.640`); verified parameter fast-path update, structural edit, bypass toggle, macro creation, and Panic/Restart recovery with `0` runtime faults.
- **Acoustic Validation Lab UI**:
  - Mid-run analysis cancellation verified (`cancelTriggered: true`).
  - Full-IR coverage badge verified (`FULL 100% • FFT 262144`).
  - All 5 STFT spectrogram modes (`combinedEnergy`, `left`, `right`, `mid`, `side`) switched cleanly.
  - Stereo 2x2 matrix view, `NONLINEAR` badge, `measurementValidity` badge, and A/B `exploratoryOnly` warning banner verified.
  - v2 Reproducible snapshots saved (`count: 2`, `allV2Reproducible: true`) and isolated `Re-run` executed without mutating the active editor canvas (`snapshotRerunOk: true`).
- **Project Persistence**: Save, atomic rejection of malformed/malicious JSON import without corrupting current graph, and valid project round-trip reload all passed.
- **Visual Inspection**: All 4 captured screenshots (`reports/screenshots/m1-3-1-overview.png`, `m1-3-1-frequency.png`, `m1-3-1-compare.png`, `m1-3-1-projects.png`) were directly inspected for legibility, contrast, spacing, badge clarity, and absence of clipping or overlap.

---

## 5. Artifacts & Documentation Inventory

### New & Updated Documentation (`/docs/`)
- `docs/M1_3_1_ACOUSTIC_INTEGRITY.md`
- `docs/ACOUSTIC_MEASUREMENT_VALIDITY.md`
- `docs/SPECTRAL_ANALYSIS_POLICY.md`
- `docs/ANALYSIS_CONFIG_VALIDATION.md`
- `docs/ANALYSIS_SNAPSHOT_FORMAT.md`
- `docs/M1_3_1_BROWSER_QUALIFICATION.md`
- `docs/M1_3_1_GOLDEN_BASELINE.md`
- `docs/M1_3_1_RESULTS.md`
- `docs/M2_GRAPH_COMPILER_REQUIREMENTS.md` (updated for M1.3.1-O)

### Generated Qualification Reports (`/reports/`)
- `reports/m1_3_1_validation_report.json`
- `reports/m1_3_1_acoustic_integrity.json`
- `reports/m1_3_1_spectral_validation.json`
- `reports/m1_3_1_persistence_validation.json`
- `reports/m1_3_1_baseline_comparison.json`
- `reports/m1_3_1_m2_reference_manifest.json`
- `reports/m1_3_1_browser_verification.json`
- `reports/baselines/m1_3_1/manifest.json`, `complementary_rates_and_modes.json`, and 9 Float32 WAV files in `reports/baselines/m1_3_1/presets/`
- `reports/screenshots/m1-3-1-{overview,frequency,compare,projects}.png`

### Historical Reports Preserved Untouched
- M1.1: `reports/m1_1_validation_report.json`
- M1.2: `reports/m1_2_{baseline,shimmer_investigation,memory_report,benchmark_comparison,validation_report}.json`
- M1.3: `reports/m1_3_{foundation_fixes,reference_fixtures,acoustic_metrics,preset_comparison,experiments,validation_report}.json`

---

## 6. Explicit Scientific Limitations

1. **No Metrological Certification**: Candles' Schroeder decay metrics (EDT/T20/T30), octave filterbank (4th-order RBJ SOS), and electrical stereo cross-correlation are software DSP validation diagnostics — **not** ISO 3382, IEC 61260, or binaural IACC certifications.
2. **Empirical Probes Falsify, Never Prove**: Finite-window empirical LTI probes can detect counterexamples (`H(0) != 0`, homogeneity, additivity, time-shift failures), but passing them never constitutes a universal mathematical proof of LTI behavior; static `UNKNOWN` classifications are never auto-promoted.
3. **Legacy Temporal Semantics Still Active**: All measurements in M1.3.1 intentionally reflect `legacy_jacobi_1sample` (1-sample per-edge hop delay). Causal scheduling and zero-delay loop rejection are deferred cleanly to **M2**, which now has an explicit Golden Baseline and 8 temporal reference fixtures to quantify every change.

# Acoustic Investigations & Extended Stability — Candles M2.3

During M2.2 qualification, two acoustic divergences between `legacy_jacobi_1sample` and `causal_topological_v1` required formal scientific investigation before freezing the M2.3 causal baseline:
1. Energy and T30 shifts on `Shimmer Echo` and `Shimmer Reverb` (`M2.3.19`).
2. Echo density (NED) and mixing-time shift (`772.5 ms -> 1337.5 ms`) on `4x4 FDN Reverb` (`M2.3.20`).

Milestone M2.3 executed controlled causal experiments (`scripts/run-m2-3-investigations.ts`) alongside 90-run extended multi-excitation stability stress testing (`M2.3.21`) and system classification audits (`M2.3.22`).

---

## 1. Shimmer Investigation (`M2.3.19` — `reports/m2_3_shimmer_investigation.json`)

- **Classification**: **`explained_by_evidence`** (no executor primitive defect).
- **Controlled Experiment**: Constructed hop-delay-matched causal control graphs inserting explicit 1-sample delays matching the exact implicit edge hops of `legacy_jacobi_1sample`.

### Measured Results (48 kHz, Limiter OFF)

| Case | Legacy Energy | Causal Energy | Hop-Matched Causal Energy | Max Sample Diff (Hop-Matched vs Legacy) | Legacy T30 | Causal T30 | Hop-Matched T30 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Isolated `pitchShift` (`+12 st`, `50 ms`) | `0.000000` | `1.250003` | `0.000000` | `0` | — | — | — |
| `Shimmer Echo` (5s / 15s / 30s) | `1.336047` | `1.483395` (`+11.029%`) | `1.336047` (`0%`) | `0` | `6.5030 s` | `5.9340 s` (`-8.75%`) | `6.5030 s` |
| `Shimmer Reverb` (5s / 15s / 30s) | `0.991127` | `1.047139` (`+5.651%`) | `0.991127` (`0%`) | `1e-8` | `2.5681 s` | `2.3816 s` (`-7.26%`) | `2.5681 s` |

### Parameter Sweep & Physical Explanation
- Across 9 `(windowMs ∈ {20, 50, 100}, semitones ∈ {0, 7, 12})` feedback sweeps:
  - At `0 semitones` (time-invariant pitch ratio `1.0`), Legacy and Causal energy match to `0%` (`0.694444` vs `0.694444`).
  - At `+7` and `+12 semitones` (linear time-varying granular read-head crossfade), hop-matched causal matches Legacy to **`maxSampleDiff = 0`** across all 9 sweeps, while un-hopped causal differs (`-65.7%` to `+256.2%`) purely because removing implicit Jacobi edge hops shifts the unit impulse arrival sample relative to the dual-read-head Hann crossfade window phase and shortens each feedback round-trip by exact removed edge hops.
- Amplitude linearity check (`amp = 0.25` vs `amp = 1.0`): `energy / amp^2 = 2.342764` identically, confirming pure LTV behavior (`systemClass: "LTV"`), not nonlinearity.
- Extended 15s and 30s captures show `truncated: false`, `faultCount: 0`, and constant energy (`1.483395` and `1.047139`), confirming bounded decay.

---

## 2. FDN-4 Echo Density & Mixing Time Investigation (`M2.3.20` — `reports/m2_3_fdn_density_investigation.json`)

- **Classification**: **`explained_by_evidence`** (no executor defect).
- **Controlled Experiment**: Compared `4x4 FDN Reverb` under Legacy, Causal, Hop-Delay-Matched Causal, and `+0.05 ms`-Perturbed Causal across a 27-point `(threshold ∈ {0.85, 0.90, 0.95} × windowMs ∈ {10, 20, 40} × persistenceMs ∈ {10, 20, 40})` sensitivity matrix.

### Measured Results (48 kHz, Default `threshold=0.90, window=20ms, persistence=20ms`)

| Variant | Mixing Time | Mean Late NED | Max Sample Diff vs Legacy |
| :--- | ---: | ---: | ---: |
| `legacy_jacobi_1sample` | `772.5 ms` | `0.9495` | `0` (ref) |
| `causal_topological_v1` (Hop-Matched) | **`772.5 ms`** | **`0.9495`** | **`1e-8`** |
| `causal_topological_v1` (Exact Nominal) | `1337.5 ms` | `0.8372` | — |
| `causal_topological_v1` (`+0.05 ms` Perturbed) | `1052.5 ms` | — | — |

### Physical Explanation
- Hop-matched causal recovers the **exact** Legacy NED curve (`0.0130` at `0 ms` through `0.8453` at `570 ms`) and **identical** mixing time (`772.5 ms`) across all 27 sensitivity cells (`maxSampleDiff = 1e-8`).
- In `4x4 FDN Reverb`, removing implicit 1-sample-per-hop Jacobi latency shortens all four feedback paths by exact hop counts, slightly altering discrete echo coincidence alignments near the `NED = 0.90` crossing threshold (even a `+0.05 ms` micro-perturbation shifts mixing time from `1337.5 ms` to `1052.5 ms`). T30 remains nearly identical (`1.0366 s` Legacy vs `1.0348 s` Causal, energy delta `-0.002%`).

---

## 3. Extended Multi-Excitation Stability (`M2.3.21` — `reports/m2_3_stability_report.json`)

- **Scope**: All **9 factory presets** × **10 stimuli** (`silence`, `unitImpulse`, `repeatedImpulses`, `whiteNoise`, `pinkNoise`, `sine`, `multitone`, `step`, `dcOffset`, `highAmplitudeImpulse`) across **15s / 30s / 60s** at **48 kHz** under `causal_topological_v1` with **Output Limiter OFF**.
- **Result**: **`90 / 90` runs `PASS_EMPIRICALLY_BOUNDED`**, **`totalFaults: 0`**, **`totalNonFinite: 0`**, **`overallStatus: "PASS"`**.
- **Scientific Caveat**: Empirical finite-horizon runs establish boundedness on tested excitations and do not replace a formal global Lyapunov proof for arbitrary user-constructed feedback graphs.

---

## 4. Honest System Classification (`M2.3.22`)

Audited `src/dsp/analysis/metrics/systemClassifier.ts` and verified in `tests/integration/snapshotsAndMigration.test.ts`:
- `Schroeder Reverb`, `Simple Echo`, `4x4 FDN Reverb`, `Early Reflections & Diffusion` -> **`LTI`**
- `Simple Chorus`, `Shimmer Echo`, `Shimmer Reverb` -> **`LTV`** (never misclassified as LTI)
- `Tape Echo`, `Giant Space (FDN-8)` -> **`NONLINEAR`** (contains `clamp` / saturation; never misclassified as LTI)

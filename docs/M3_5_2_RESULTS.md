# Candles — M3.5.2 Results: Reference DSP Freeze & Native Port Qualification

## 1. Executive Summary & Honest Classification

Milestone **M3.5.2** audits and fixes every technical defect discovered after M3.5 / M3.5.1, upgrades the frozen reference specification of **`Signature Selective` (`sig-v1-selective@1.0.0`)** to self-contained binary package **`reference/signature/v1.1/`** (`packageFormatVersion: 1.1.0`), verifies it independently in two separate OS processes, and delivers all 8 qualification reports with **10/10 technical gates PASS**.

| Classification Field | Measured Status |
| --- | --- |
| Target Algorithm | `sig-v1-selective` (`1.0.0`), digest `d51aa57d1684f24730c1aa5685b7f4da` |
| Reference Package | `reference/signature/v1.1/` (`packageFormatVersion: 1.1.0`, 59 SHA-256 files) |
| **`portReadinessStatus`** | **`NATIVE_PORT_READY`** *(maximum allowed status for M3.5.2)* |
| `humanListeningStatus` | `LISTENING_QUALIFICATION_PENDING` |
| `cppPrototypeStatus` | `CPP_PROTOTYPE_PENDING` |
| `wasmPortStatus` | `WASM_PORT_PENDING` |
| `hardwarePortStatus` | `HARDWARE_PORT_PENDING` |
| `siliconMeasured` | `false` *(no MCU hardware measured yet)* |
| Provenance Note | `gitMetadataAvailable: false` (`commitSha: unavailable_no_git_in_sandbox`; no `.git` directory exists in the execution sandbox) |

---

## 2. Qualification Gate Matrix (`reports/m3_5_2_native_port_readiness.json`)

| Gate | Status | Evidence Artifact |
| --- | :---: | --- |
| `packageIntegrityTwoProcess` | **PASS** | `reports/m3_5_2_package_integrity.json` (59 files SHA-256 verified, preset-free loader) |
| `packageCorruption12Cases` | **PASS** | `reports/m3_5_2_package_integrity.json` (12/12 controlled corruptions detected) |
| `pcmFixtureValidation14` | **PASS** | `reports/m3_5_2_pcm_fixture_validation.json` (14/14 binary Float32 LE planar PCM, 5.653 MiB) |
| `executorTraceValidation` | **PASS** | `reports/m3_5_2_executor_trace_validation.json` (5/5 traces, 72 checkpoints, 0 perturbation, block-size invariant) |
| `automationQualification48` | **PASS** | `reports/m3_5_2_automation_qualification.json` (48/48 rapid updates accepted + legitimate rejections + Freeze guard) |
| `internalEnergyStability11` | **PASS** | `reports/m3_5_2_internal_energy_stability.json` (11/11 limiter-OFF stress scenarios + Freeze + evidence binding) |
| `correctedSidebandsHighRes` | **PASS** | `reports/m3_5_2_corrected_sidebands.json` (524,288-pt FFT, `df = 0.0916 Hz`, Hann & BH4) |
| `measuredDecayMatching` | **PASS** | `reports/m3_5_2_measured_decay_matching.json` (4 calibrated `MEASURED_DECAY_MATCHED` pairs + LTV seed ensemble) |
| `legacyBaselines9` | **PASS** | 9/9 frozen M1.3.1 legacy baselines verified bit-exact (`0` regressions) |
| `causalBaselines9` | **PASS** | 9/9 frozen M2.3 causal baselines verified bit-exact (`0` failures) |

---

## 3. Audit & Remediation of M3.5 / M3.5.1 Findings

1. **Legacy Baseline Gate Validator (`src/dsp/qualification/gateValidator.ts`)**: Added `regressionCount` support alongside `failedCount`/`failureCount` so M1.3.1 baseline verification reports validate accurately without false schema failures.
2. **Selective Modulation Headroom Bug (`src/dsp/executor/preparation/preparePlan.ts`)**: Fixed the root cause of M3.5's 16/48 rejected automation updates. `preparePlan.ts` previously took `min` headroom across ALL 4 lines (including inactive static lines 0–1 with 2-sample headroom), capping `modDepthMs` at `0.0208 ms`. Computing headroom across active modulated lines (`modLineActive[i] === 1`, 24-sample headroom = `0.50 ms`) restored **48/48 accepted rapid updates** while preserving `BUFFER_RESIZE_REQUIRED` rejection for out-of-envelope requests (`0.75 ms`).
3. **Smoothing Spec Discrepancy Fixed (`src/dsp/reference/signatureReference.ts`)**: Corrected documented smoothing constants from `15.0 ms / stride 16` to match the compiled executor (`absorptionSmoothTauMs = 12.0 ms`, `absorptionUpdateStrideSamples = 32`, `modulationDepthSmoothTauMs = 10.0 ms`).
4. **Hardcoded Stability Claim Removed**: Eliminated hardcoded `empiricallyStressQualified: true` in both `signatureReference.ts` and `scripts/m35-eval-helpers.ts`. LTV classification now requires `StabilityQualificationEvidence` strictly bound to `effectiveConfigDigest + executorVersion + sampleRate`; mutated configs revert to `STATIC_CONSERVATIVE_BOUND` (verified in `m3_5_2_internal_energy_stability.json`).
5. **Inverted Sideband Analysis Arguments Fixed (`src/dsp/modulation/pitchAnalysis.ts`, `scripts/m35-eval-helpers.ts`)**: Added strict `RangeError` guard (`0 < toneFreqHz < sampleRate / 2`), fixed inverted `(tOutL, sampleRate, 440)` call, and explicitly invalidated historical M3.5 `sidebandToCarrierDb` numbers.
6. **Nominal vs Measured Equal-Decay Labeling (`scripts/experiment-signature-controlled.ts`)**: Tagged historical M3.5 equal-decay comparisons explicitly as `SAME_NOMINAL_DECAY` and introduced true closed-loop `MEASURED_DECAY_MATCHED` comparisons in M3.5.2.

---

## 4. Two-Process Reference Package v1.1 & Binary PCM Fixtures

- **Non-Destructive Freeze**: `reference/signature/v1/` remains untouched; `reference/signature/v1.1/` holds 59 SHA-256 tracked files (`5,927,936 bytes` / `5.653 MiB` of integral planar Float32 LE `.f32` audio across `F01..F14`).
- **Process 1 (`npm run reference:signature:v1.1`)**: Exports `reference/signature/v1.1/`, binds `qualification/stability-evidence.json` to `reports/m3_5_2_internal_energy_stability.json`, and syncs `docs/COMPACT_SIGNATURE_DSP_SPEC.md`.
- **Process 2 (`npm run reference:verify`)**: Loads strictly from disk (`importsSignaturePresets: false`), verifies all 59 SHA-256 digests, cross-checks all 4 matrices `A/B/C/D`, recompiles `graph.json`, reproduces all 14 `.out.f32` streams bit-exact (`maxAbsError === 0`, `rmsError === 0`), reproduces all 72 real executor trace checkpoints (`traceMaxAbsDiff === 0`), and detects **12/12 controlled corruptions**.
- **Float32 Core Parity Margin**: `F04` SNR = **`119.86 dB`** (`maxAbsError = 1.639e-7`); `F06` SNR = **`119.50 dB`** (`maxAbsError = 4.768e-7`), exceeding the `EmbeddedFloat32` `75 dB` gate by > 44 dB.

---

## 5. Real Executor Reference Trace Mode (`reports/m3_5_2_executor_trace_validation.json`)

- Implemented opt-in `enableReferenceTrace()` / `getReferenceTraceSnapshots()` / `getDetailedInternalEnergy()` directly inside `CausalExecutor`.
- Verified across `F04` (25 checkpoints), `F10` (13), `F11` (13), `F12` (9), and `F13` (12):
  - **Zero perturbation**: `zeroPerturbationMaxAbsDiff === 0` (bit-exact ON vs OFF).
  - **Block-size invariance**: `blockSize = 16`, `64`, and `128` produce identical traces.
  - **Determinism**: Identical across independent runs and across `reset()`.
- Auxiliary standalone helper `computeInternalFdnCheckpoints()` is explicitly marked `AUXILIARY_STANDALONE_FDN_MODEL` (non-authoritative) and cross-checked transparently against real executor traces.

---

## 6. Limiter-OFF Internal Energy & Stability Battery (`reports/m3_5_2_internal_energy_stability.json`)

All **11/11 limiter-OFF stress scenarios** passed with `0` non-finite samples, `0` overflows, `0` faults, and `0` recoveries, tracking exact `NOMINAL_DELAY_WINDOW_M_I` FDN tank energy and DF2T filter state energy:

| Scenario | Duration | Peak Out | Max Tank Energy | Max Filter Energy | Status |
| --- | ---: | ---: | ---: | ---: | :---: |
| `E01_impulse` (Center impulse) | 5.0 s | 0.0860 | 0.1547 | 0.000000 | PASS |
| `E02_noise_burst` (200 ms burst + tail) | 5.0 s | 0.8321 | 106.6346 | 0.000026 | PASS |
| `E03_continuous_noise` (Broadband) | 10.0 s | 0.8379 | 102.5591 | 0.000169 | PASS |
| `E04_noise_then_silence` (1 s + 4 s decay) | 5.0 s | 0.7914 | 122.5017 | 0.000130 | PASS |
| `E05_sustained_sine` (440 Hz resonant) | 6.0 s | 2.3483 | 3390.5253 | 0.011393 | PASS |
| `E06_multitone` (5-tone chord) | 6.0 s | 0.7719 | 180.4508 | 0.000548 | PASS |
| `E07_stereo_indep` (330/495 Hz) | 6.0 s | 0.9051 | 575.0685 | 0.001225 | PASS |
| `E08_antiphase_noise` (Anti-phase stereo) | 6.0 s | 0.9687 | 128.7608 | 0.000137 | PASS |
| `E09_rapid_automation` (48 updates) | 4.0 s | 0.7154 | 107.9221 | 0.000964 | PASS |
| `E10_freeze_cycle` (`STATIC_SAFE_FREEZE` + 3 s sustain + exit) | 5.5 s | 0.8386 | 71.5799 | 0.000042 | PASS (`0.000 dB` sustain drift) |
| `E11_mid_reset` (Mid-stream reset recovery) | 2.0 s | 0.7935 | 161.4308 | 0.000026 | PASS |

- **Evidence Non-Inheritance Verified**: Exact config binds to `LTV_EMPIRICALLY_QUALIFIED`; mutated config (`modDepthMs` altered) is denied inheritance and classified `STATIC_CONSERVATIVE_BOUND`.
- **Freeze Recommendation**: `STATIC_SAFE_FREEZE` (`LOSSLESS_UNITARY`) is fully qualified (`0.000 dB` drift), and custom expansive matrices ($\sigma_{\max} = 1.12$) cleanly reject Freeze (`FREEZE_REJECTED`). For minimal initial C++ complexity, Freeze is recommended as an optional **CPP.1b** module outside the initial 6-control core.

---

## 7. Corrected High-Resolution Sideband Analysis (`reports/m3_5_2_corrected_sidebands.json`)

Re-measured using `524,288`-pt FFT (`df = 0.09155 Hz`, 13 s capture after 2 s settle) under both **Hann** (`resolvedOffsetMinHz = 0.275 Hz`) and **4-term Blackman-Harris** (`resolvedOffsetMinHz = 0.458 Hz`):

| Candidate | Carrier | Hann Sideband/Carrier (dB) | Hann Spread (cents) | BH4 Sideband/Carrier (dB) | Unresolved in BH4? |
| --- | ---: | ---: | ---: | ---: | --- |
| `sig-v1-static` | 440 Hz | `-56.995` | `0.002` | `-105.926` | No (LTI static) |
| `sig-v1-static` | 1000 Hz | `-35.523` | `0.009` | `-87.854` | No (LTI static) |
| `sig-v1-selective` | 440 Hz | `+10.981` | `13.223` | `+9.385` | Yes (`0.382 Hz` line) |
| `sig-v1-selective` | 1000 Hz | `+9.774` | `7.617` | `+9.796` | Yes (`0.382 Hz` line) |
| `sig-v1-organic` | 440 Hz | `+11.557` | `11.650` | `+9.488` | Yes (`0.348, 0.382 Hz`) |
| `sig-v1-organic` | 1000 Hz | `+14.845` | `9.095` | `+13.827` | Yes (`0.348, 0.382 Hz`) |
| `sig-micro-16k` | 440 Hz | `+2.152` | `6.517` | `+0.850` | Yes (`0.382 Hz` line) |
| `sig-micro-16k` | 1000 Hz | `+7.253` | `8.422` | `+6.388` | Yes (`0.382 Hz` line) |
| `velvet-v1-standard` | 440 Hz | `-5.508` | `1.328` | `-7.089` | Yes (all 4 rates < `0.458 Hz`) |
| `velvet-v1-standard` | 1000 Hz | `+8.832` | `5.110` | `+6.962` | Yes (all 4 rates < `0.458 Hz`) |

Key observation: At `1000 Hz` under fully resolved Hann analysis, `sig-v1-selective` (`+9.774 dB`, `7.62 cents`) produces **5.07 dB less sideband energy** than 4-line modulated `sig-v1-organic` (`+14.845 dB`, `9.09 cents`), confirming selective 2-line modulation reduces tonal dispersion while preserving decorrelation.

---

## 8. Calibrated `MEASURED_DECAY_MATCHED` Comparisons (`reports/m3_5_2_measured_decay_matching.json`)

All 4 comparative pairs converged within strict tolerances (`broadband T30 <= 4%`, `LF/HF T30 <= 10%`), complemented by 3-seed LTV ensemble checks:

| Pair (`A` vs calibrated `B`) | `A` T30 / `B` Cal T30 | BB / LF / HF Err (%) | `A` vs `B` `t_mix` (ms) | `A` vs `B` Late IACC | `A` vs `B` Delay RAM | Status |
| --- | --- | --- | --- | --- | --- | :---: |
| `sig-v1-static` vs `sig-v1-selective` | `2.046 s` vs `2.090 s` | `2.12 / 3.17 / 2.78` | `47.5` vs **`27.5`** | `-0.017` vs `-0.003` | `21.22` vs `21.42 KiB` | PASS |
| `sig-v1-selective` vs `sig-v1-organic` | `2.226 s` vs `2.243 s` | `0.76 / 0.25 / 0.15` | **`27.5`** vs `30.0` | `-0.003` vs `-0.010` | `21.42` vs `21.58 KiB` | PASS |
| `sig-v1-selective` vs `sig-micro-16k` | `2.226 s` vs `2.235 s` | `0.42 / 2.43 / 2.37` | **`27.5`** vs `70.0` | `-0.003` vs `-0.014` | `21.42` vs `12.81 KiB` | PASS |
| `sig-v1-selective` vs `velvet-v1-standard` | `2.226 s` vs `2.255 s` | `1.30 / 2.58 / 3.01` | `27.5` vs `20.0` | `-0.003` vs `+0.016` | **`21.42`** vs `44.75 KiB` | PASS |

**Re-evaluated Candidate Decision**: `sig-v1-selective@1.0.0` remains the provisional technical reference candidate (`PROVISIONAL_TECHNICAL_REFERENCE_PENDING_HUMAN_LISTENING`) — halving delay RAM relative to `velvet-v1-standard` (`21.42 KiB` vs `44.75 KiB`), cutting mixing time by `42%` over `sig-v1-static` (`27.5 ms` vs `47.5 ms`) and `61%` over `sig-micro-16k` (`27.5 ms` vs `70.0 ms`), and keeping 1000 Hz tonal sidebands `5.1 dB` below `sig-v1-organic`. Final musical endorsement remains explicitly gated on human listening sessions (`LISTENING_QUALIFICATION_PENDING`).

---

## 9. Documentation & CI Deliverables

- `docs/COMPACT_SIGNATURE_DSP_SPEC.md` (auto-generated & synced from compiled `v1.1` plan)
- `docs/REFERENCE_DSP_PACKAGE.md`
- `docs/REFERENCE_FIXTURE_FORMAT.md`
- `docs/EXECUTOR_TRACE_FORMAT.md`
- `docs/SIGNATURE_PARAMETER_CONTRACT.md`
- `docs/SIGNATURE_NUMERICAL_PARITY.md`
- `docs/SIGNATURE_CPP_PROTOTYPE_PLAN.md`
- `docs/M3_5_2_RESULTS.md`
- CI pipeline (`/.github/workflows/ci.yml` & `/scripts/consolidate-ci-reports.mjs`) updated with explicit separation of fast verification (`test:m3-5-2`), two-process Reference Package v1.1 export & independent disk verification (`reference:signature:v1.1` $\rightarrow$ `reference:verify`), extended M3.5.2 qualification (`qualify:m3-5-2`), and real Chromium browser qualification.

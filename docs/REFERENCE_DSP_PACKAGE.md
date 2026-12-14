# Candles Reference DSP Package (`reference/signature/v1.1/`)

## 1. Purpose & Non-Destructive Versioning

The Candles Reference DSP Package freezes the complete, self-contained, executable specification of **`Signature Selective` (`sig-v1-selective`, algorithm version `1.0.0`)** for independent native porting (C++17, WebAssembly, and embedded STM32H743).

- **Historical Preservation (`reference/signature/v1/`)**: The M3.5 v1 package remains completely untouched for historical traceability.
- **Frozen Native-Port Package (`reference/signature/v1.1/`)**: Upgrades package format to **`1.1.0`** without altering the algorithm semantics (`algorithmVersion: "1.0.0"`, canonical effective config digest `d51aa57d1684f24730c1aa5685b7f4da`).
- **Two-Process Independence**: Export (`npm run reference:signature:v1.1`) and verification (`npm run reference:verify`) run in separate OS processes. The verifier (`src/dsp/reference/packageLoader.ts`) has **zero imports** from `src/config/signatureSeriesPresets.ts` or `SignatureSeriesCandidate`; it loads and recompiles exclusively from `reference/signature/v1.1/` on disk.

---

## 2. Directory & File Inventory (59 SHA-256 Tracked Files)

Every artifact in `reference/signature/v1.1/` (except `manifest.json` itself) is listed in `manifest.json` with its exact byte length and FIPS 180-4 SHA-256 hex digest:

```text
reference/signature/v1.1/
├── manifest.json                         # Package metadata, provenance, and 59 SHA-256 file entries
├── graph.json                            # Visual graph nodes & edges (source of independent recompilation)
├── effective-config.json                 # Exact compiled plan parameters, delays, absorption, modulation, smoothing
├── matrices.json                         # Full A (4×4), B (4×2), C (2×4), D (2×2) row-major matrices & bounds
├── delay-layout.json                     # Input/output diffuser & FDN delay lengths, guards, headrooms, capacities
├── absorption.json                       # Three-band first-order shelf DF2T SOS coefficients & pole radii
├── modulation.json                       # Selective mask, per-line rates/phases/seeds, LUT sine & Catmull-Rom specs
├── parameter-contract.json               # Musical controls, core CPP.1 subset, smoothing tau/stride, rejection bounds
├── precision-contract.json               # ReferencePrecision vs EmbeddedFloat32 parity tolerances & silence policy
├── resource-budget.json                  # Exact TypedArray RAM breakdown (delay, instance, shared LUT, MCU budget)
├── fixture-index.json                    # Ordered manifest of 14 binary PCM fixtures (13 fast + 1 extended)
├── qualification/
│   └── stability-evidence.json           # Evidence-bound LTV qualification & Float32 core parity checks
├── fixtures/
│   ├── F01_silence.{in.f32,out.f32,meta.json}
│   ├── F02_left_impulse.{in.f32,out.f32,meta.json}
│   ├── F03_right_impulse.{in.f32,out.f32,meta.json}
│   ├── F04_center_impulse.{in.f32,out.f32,meta.json}
│   ├── F05_antiphase_impulse.{in.f32,out.f32,meta.json}
│   ├── F06_noise_burst.{in.f32,out.f32,meta.json}
│   ├── F07_multitone.{in.f32,out.f32,meta.json}
│   ├── F08_sustained_sine.{in.f32,out.f32,meta.json}
│   ├── F09_stereo_independent.{in.f32,out.f32,meta.json}
│   ├── F10_decay_automation.{in.f32,out.f32,meta.json}
│   ├── F11_modulation_automation.{in.f32,out.f32,meta.json}
│   ├── F12_reset_reproducibility.{in.f32,out.f32,meta.json}
│   ├── F13_freeze_transition.{in.f32,out.f32,meta.json}
│   └── F14_long_stress.{in.f32,out.f32,meta.json}
└── traces/
    ├── F04_center_impulse.trace.json     # 25 real CausalExecutor checkpoints
    ├── F10_decay_automation.trace.json   # 13 real CausalExecutor checkpoints
    ├── F11_modulation_automation.trace.json # 13 real CausalExecutor checkpoints
    ├── F12_reset_reproducibility.trace.json # 9 real CausalExecutor checkpoints
    └── F13_freeze_transition.trace.json  # 12 real CausalExecutor checkpoints
```

Total binary PCM footprint across all 14 fixtures (28 `.f32` files): **5,927,936 bytes (5.653 MiB)**.

---

## 3. Independent Loader & Verification Protocol

`verifyReferencePackageFromDisk()` (`src/dsp/reference/packageLoader.ts`) performs seven independent checks in Process 2:

1. **Manifest Integrity**: Verifies `manifest.json` schema, required files, byte sizes, and SHA-256 digests of all 59 tracked files.
2. **Cross-File Consistency**: Validates exact agreement across `effective-config.json`, `matrices.json` (all four matrices `A`, `B`, `C`, `D`), `delay-layout.json`, `absorption.json`, `modulation.json`, `fixture-index.json`, and `qualification/stability-evidence.json`.
3. **Independent Graph Recompilation**: Recompiles `graph.json` through `compileVisualGraph()` + `prepareCausalPlan()` and confirms the compiled `effectiveConfigDigest` (`d51aa57d1684f24730c1aa5685b7f4da`) matches the frozen package.
4. **Integral Binary PCM Reproduction (14/14)**: Loads every `fixtures/Fxx.in.f32`, executes the recompiled `CausalExecutor` (applying every event from `fixtures/Fxx.meta.json`), and verifies bit-exact Float32 parity (`maxAbsError === 0`, `rmsError === 0`, SHA-256 match) against `fixtures/Fxx.out.f32`.
5. **Event Timeline Verification**: Confirms every scheduled parameter update / reset / freeze event yields its exact expected runtime `policyAction` (`HOT_UPDATE`, `RESET_APPLIED`, `BUFFER_RESIZE_REQUIRED`, etc.).
6. **Real Executor Trace Verification (5/5)**: Enables `CausalExecutor` Reference Trace Mode on `F04`, `F10`, `F11`, `F12`, and `F13`, confirming exact parity (`traceMaxAbsDiff === 0`) against all 72 exported checkpoints.
7. **Stability Evidence Binding**: Verifies `qualification/stability-evidence.json` is bound to exact `effectiveConfigDigest + executorVersion + sampleRate` and rejects inherited claims for mutated configurations.

---

## 4. Controlled Corruption Suite (12/12 Detected)

`runPackageCorruptionSuite()` mutates an in-memory clone of the package (even re-signing `manifest.json` in cases C01–C10 and C12 to prove structural/DSP validation catches tampering beyond manifest hashing):

| Case | Tampered Target | Detection Result |
| --- | --- | :---: |
| `C01_corrupt_input_pcm_sample` | Flip 1 Float32 sample in `F04` input PCM | Detected |
| `C02_corrupt_output_pcm_sample` | Flip 1 Float32 sample in `F04` output PCM | Detected |
| `C03_corrupt_matrix_B` | Perturb 1 entry of injection matrix `B` in `matrices.json` | Detected |
| `C04_corrupt_matrix_D` | Perturb 1 entry of feedthrough matrix `D` in `matrices.json` | Detected |
| `C05_corrupt_delay_length` | Alter line 0 `nominalDelaySamples` in `delay-layout.json` | Detected |
| `C06_corrupt_absorption_coeff` | Alter line 0 `sec1.b0` in `absorption.json` | Detected |
| `C07_corrupt_initial_phase` | Alter active line 2 `initialPhaseNorm` in `modulation.json` | Detected |
| `C08_corrupt_modulation_seed` | Alter line 2 `seed` in `modulation.json` | Detected |
| `C09_corrupt_automation_event` | Alter `requestedValue` of `F10` automation event | Detected |
| `C10_corrupt_trace_checkpoint` | Alter 1 FDN `readSample` in `F04.trace.json` | Detected |
| `C11_corrupt_manifest_sha256` | Corrupt SHA-256 digest of `graph.json` in `manifest.json` | Detected |
| `C12_duplicate_fixture_id` | Duplicate `F01_silence` in `fixture-index.json` | Detected |

---

## 5. Commands

```bash
# Process 1: Export reference/signature/v1.1/ and sync docs/COMPACT_SIGNATURE_DSP_SPEC.md
npm run reference:signature:v1.1

# Process 2: Independently load from disk, verify all 59 files / 14 fixtures / 5 traces, and run 12 corruption cases
npm run reference:verify
```

Verification output is written to `reports/m3_5_2_package_integrity.json`.

# Frozen Causal Acoustic Baseline — Candles M2.3

Milestone M2.3 promotes the provisional M2.2 causal baseline into an official, frozen regression baseline stored at:

- **Frozen Causal Baseline**: `reports/baselines/m2_3_causal/manifest.json`
- **Historical Legacy Baseline (Preserved Untouched)**: `reports/baselines/m1_3_1/manifest.json`
- **Historical Provisional M2.2 Baseline (Preserved Untouched)**: `reports/baselines/m2_2_causal/manifest.json`

---

## Verification Commands & Current Status

| Command | Baseline | Result |
| :--- | :--- | :--- |
| `npm run baseline:verify` | `reports/baselines/m1_3_1/manifest.json` (`legacy_jacobi_1sample`) | **PASS — `9/9 bit_exact`**, `maxDiff = 0`, `rmsErr = 0`, `wavSha = EXACT`, `faults = 0` |
| `npm run baseline:verify:causal` | `reports/baselines/m2_3_causal/manifest.json` (`causal_topological_v1`) | **PASS — `9/9 bit_exact`**, `0` numeric-match, `0` failures |

To regenerate intentionally after an approved mathematical change: `npm run baseline:generate:causal`.

---

## Frozen Causal Baseline Signatures & Legacy × Causal Comparison Matrix (48 kHz, 3s Impulse, Limiter OFF)

| Preset | System Class | Compilation Signature (SHA-256 prefix) | Legacy T30 | Causal T30 | Onset Δ (Causal − Legacy) | Energy Δ | RMS Match Gain |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| `Schroeder Reverb` | `LTI` | `19fd3c56247d` | `0.7534 s` | `0.7534 s` | `-1 smp (-0.0208 ms)` | `0.000%` | `0.000 dB` |
| `Simple Echo` | `LTI` | `8cc1bac921ac` | `4.1397 s` | `4.1391 s` | `-2 smp (-0.0417 ms)` | `0.000%` | `0.000 dB` |
| `4x4 FDN Reverb` | `LTI` | `262553ac7792` | `1.0366 s` | `1.0348 s` | `-2 smp (-0.0417 ms)` | `-0.002%` | `0.000 dB` |
| `Simple Chorus` | `LTV` | `fabc11a6aa65` | `0.2423 s` | `0.2423 s` | `-2 smp (-0.0417 ms)` | `0.000%` | `0.000 dB` |
| `Early Reflections & Diffusion` | `LTI` | `3f0f28d11d34` | `0.2228 s` | `0.2226 s` | `-2 smp (-0.0417 ms)` | `0.000%` | `0.000 dB` |
| `Shimmer Echo` | `LTV` | `47785f5d6449` | `6.5030 s` | `5.9340 s` | `-2 smp (-0.0417 ms)` | `+11.029%` | `-0.454 dB` |
| `Tape Echo` | `NONLINEAR` | `4f0fa5925ac2` | `8.2326 s` | `8.2309 s` | `-2 smp (-0.0417 ms)` | `0.000%` | `0.000 dB` |
| `Shimmer Reverb` | `LTV` | `0cb2bf91a29a` | `2.5680 s` | `2.3815 s` | `-2 smp (-0.0417 ms)` | `+5.651%` | `-0.239 dB` |
| `Giant Space (FDN-8)` | `NONLINEAR` | `ccae5b26a94a` | `2.7521 s` | `2.7501 s` | `-6 smp (-0.1250 ms)` | `+0.046%` | `-0.002 dB` |

---

## Frozen Causal Baseline Metadata

- **Compiler Version**: `candles-compiler-m2.2.0`
- **Executor Version**: `candles-causal-executor-m2.2.0`
- **IR Schema Version**: `2`
- **Baseline Verifier Script**: `scripts/baseline-causal.ts`
- **CI Enforcement**: Both `npm run baseline:verify` (legacy) and `npm run baseline:verify:causal` (causal) run as mandatory blocking gates in `.github/workflows/ci.yml`.

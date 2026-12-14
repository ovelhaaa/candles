# Signature Selective C++17 Reference Parity Report

Authoritative Frozen Package: `reference/signature/v1.1/` (`packageFormatVersion: 1.1.0`, `effectiveConfigDigest: d51aa57d1684f24730c1aa5685b7f4da`).  
Comparison Policy: Zero auto-time-alignment, exact 0-sample onset tolerance, L / R / Stereo evaluated, no normalization hiding gain differences, SHA-256 verification of all frozen input/output binaries.

## 1. Binary PCM Fixture Parity (`reports/cpp_1_fixture_parity.json`)

- **`ReferencePrecision`**: **13/13 supported fixtures PASS (13/13 SHA-256 bit-exact)**, **1 fixture unsupported (`F13_freeze_transition`)**.
- **`EmbeddedFloat32`**: **13/13 supported fixtures PASS**, **1 fixture unsupported (`F13_freeze_transition`)**.

| Fixture | Samples | `ReferencePrecision` Max Err / SNR / Bit-Exact | `EmbeddedFloat32` Max Err / SNR | Status |
|---|---:|---|---|---|
| `F01_silence` | 8,192 | `0.000e+00` / `null` / **BIT-EXACT** | `0.000e+00` / `null` | PASS / PASS |
| `F02_left_impulse` | 16,384 | `0.000e+00` / `300.00 dB` / **BIT-EXACT** | `4.217e-06` / `78.52 dB` | PASS / PASS |
| `F03_right_impulse` | 16,384 | `0.000e+00` / `300.00 dB` / **BIT-EXACT** | `4.552e-06` / `78.69 dB` | PASS / PASS |
| `F04_center_impulse` | 24,000 | `0.000e+00` / `300.00 dB` / **BIT-EXACT** | `6.231e-06` / `77.52 dB` | PASS / PASS |
| `F05_antiphase_impulse` | 16,384 | `0.000e+00` / `300.00 dB` / **BIT-EXACT** | `6.686e-06` / `78.61 dB` | PASS / PASS |
| `F06_noise_burst` | 24,000 | `0.000e+00` / `300.00 dB` / **BIT-EXACT** | `7.330e-05` / `76.90 dB` | PASS / PASS |
| `F07_multitone` | 24,000 | `0.000e+00` / `300.00 dB` / **BIT-EXACT** | `4.609e-05` / `78.86 dB` | PASS / PASS |
| `F08_sustained_sine` | 24,000 | `0.000e+00` / `300.00 dB` / **BIT-EXACT** | `1.124e-05` / `96.37 dB` | PASS / PASS |
| `F09_stereo_independent` | 24,000 | `0.000e+00` / `300.00 dB` / **BIT-EXACT** | `2.466e-05` / `94.76 dB` | PASS / PASS |
| `F10_decay_automation` | 24,000 | `0.000e+00` / `300.00 dB` / **BIT-EXACT** | `7.965e-05` / `77.17 dB` | PASS / PASS |
| `F11_modulation_automation` | 24,000 | `0.000e+00` / `300.00 dB` / **BIT-EXACT** | `5.722e-06` / `106.34 dB` | PASS / PASS |
| `F12_reset_reproducibility` | 16,384 | `0.000e+00` / `300.00 dB` / **BIT-EXACT** | `6.231e-06` / `81.87 dB` | PASS / PASS |
| `F13_freeze_transition` | 32,768 | Explicitly rejected (`UpdateStatus::Unsupported`) | Explicitly rejected (`UpdateStatus::Unsupported`) | **UNSUPPORTED_DEFERRED_TO_CPP_1B** |
| `F14_long_stress` | 96,000 | `0.000e+00` / `300.00 dB` / **BIT-EXACT** | `9.705e-04` / `61.47 dB` | PASS / PASS |

## 2. Real `CausalExecutor` Trace Checkpoint Parity (`reports/cpp_1_checkpoint_parity.json`)

- `ReferencePrecision`: **4/4 supported traces PASS** (`F04`, `F10`, `F11`, `F12`), `0` pointer mismatches, `maxOverallDiff = 2.60e-08` (tolerance `1e-06`).
- `EmbeddedFloat32`: **4/4 supported traces PASS**, `0` pointer mismatches, `maxOverallDiff = 1.25e-04` (tolerance `1e-03`).

## 3. Candles Acoustic Laboratory Cross-Qualification (5.0 s IR & 524,288-pt 440 Hz Tone, `reports/cpp_1_acoustic_parity.json`)

| Metric | Candles JS Reference | C++ `ReferencePrecision` | C++ `EmbeddedFloat32` |
|---|---:|---:|---:|
| 5 s IR PCM Max Abs Error vs JS | — | `0.000000` (bit-exact) | `6.231e-06` (`77.12 dB` SNR) |
| EDT (s) | `1.48062` | `1.48062` | `1.48062` |
| T20 (s) | `2.02311` | `2.02311` | `2.02313` |
| T30 Broadband (s) | `2.22566` | `2.22566` (`0.000000%` err) | `2.22567` (`0.000449%` err) |
| Mixing Time Standard / Guarded (ms) | `27.5` / `27.5` | `27.5` / `27.5` (`0.000 ms`) | `27.5` / `27.5` (`0.000 ms`) |
| Mean Late NED | `1.01368` | `1.01368` | `1.01366` |
| Periodicity Index (Reduction vs Static) | `0.16313` (`57.85%`) | `0.16313` (`57.85%`) | `0.16314` (`57.85%`) |
| Late IACC | `-0.00276` | `-0.00276` (`0.00000`) | `-0.00276` (`0.00000`) |
| Mono Compatibility Drop (dB) | `-3.0139` | `-3.0139` | `-3.0139` |
| Octave T30: 125 / 500 / 1k / 4k / 8k Hz (s) | `2.9098 / 2.7359 / 2.5021 / 1.6619 / 1.3304` | `2.9098 / 2.7359 / 2.5021 / 1.6619 / 1.3304` | `2.9098 / 2.7359 / 2.5021 / 1.6619 / 1.3304` |
| Sustained 440 Hz Sideband Ratio (dB) | `8.529` | `8.529` | `8.529` |

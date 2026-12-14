# CANDLES — CPP.1 Results: Signature Selective Portable C++17 DSP Core

## Executive Qualification Status

| Dimension | Status / Measured Result |
|---|---|
| Algorithm | `sig-v1-selective` v`1.0.0` (Package `1.1.0`, Digest `d51aa57d1684f24730c1aa5685b7f4da`) |
| Native Core Status | **`NATIVE_REFERENCE_CORE_QUALIFIED`** (10/10 mandatory gates PASS) |
| `ReferencePrecision` Parity | **13/13 supported fixtures PASS (13/13 SHA-256 bit-exact)**, 1 fixture unsupported (`F13_freeze_transition`), **4/4 real executor traces PASS** (`maxTraceDiff = 2.60e-8`) |
| `EmbeddedFloat32` Status | **`QUALIFIED`** — 13/13 supported fixtures PASS (`61.47–106.34 dB` SNR), 4/4 traces PASS (`maxTraceDiff = 1.25e-4`), 5 s IR acoustic T30 error `0.0004%` |
| Freeze Policy | **`UNSUPPORTED_DEFERRED_TO_CPP_1B`** — returns `UpdateStatus::Unsupported`, preserves prior state bit-exact |
| Stability (Limiter OFF) | **22/22 PASS** (11 `ReferencePrecision` + 11 `EmbeddedFloat32`, up to 60 s continuous broadband, 0 NaN/Inf, 0 overflow) |
| Real-Time Zero-Allocation | **PASS** — 0 heap allocations in `prepare`, `reset`, `setParameters`, `setRawParameter`, `processSample`, `processBlock`, `processSampleTraced` (live detector self-test verified) |
| Sanitizers (ASan + UBSan) | **PASS** — 0 memory errors, 0 leaks, 0 UB across unit, realtime, stability, and fixture runner |
| Delay RAM / Total Instance RAM | Delay RAM: `21,936 B` (`21.42 KiB`); `ReferencePrecision`: `23,536 B` (`22.98 KiB`) + `32,776 B` shared ROM LUT; `EmbeddedFloat32`: `23,104 B` (`22.56 KiB`) + `16,388 B` shared ROM LUT |
| Performance (48 kHz, block 128) | JS `CausalExecutor`: `247.65 µs` (`10.77x RT`) \| C++ `ReferencePrecision`: **`27.21 µs`** (`98.0x RT`, **9.10x** faster) \| C++ `EmbeddedFloat32`: **`19.26 µs`** (`138.5x RT`, **12.86x** faster) |
| Human Listening Qualification | **`LISTENING_QUALIFICATION_PENDING`** (not claimed complete) |
| WASM / Hardware Silicon | `wasmQualified: false`, `hardwareQualified: false`, `stm32SiliconMeasured: false` |

## Gate Rollup (`reports/cpp_1_release_qualification.json`)

| Gate | Description | Result | Evidence |
|---|---|---|---|
| G1 | Frozen Reference v1.1 Integrity (Read-Only + Temp Export Diff) | **PASS** | `reports/cpp_1_reference_integrity.json` (59/59 files untouched & exact) |
| G2 | C++17 Unit Tests & Core API Guards | **PASS** | `reports/cpp_1_unit_tests.json` (16/16 PASS) |
| G3 | Reconciled Parameter Contract & Freeze Rejection | **PASS** | `reports/cpp_1_parameter_qualification.json` |
| G4 | `ReferencePrecision` Frozen v1.1 PCM Fixtures | **PASS** | `reports/cpp_1_fixture_parity.json` (13/13 bit-exact, F13 unsupported) |
| G5 | `ReferencePrecision` Real Executor Trace Checkpoints | **PASS** | `reports/cpp_1_checkpoint_parity.json` (4/4 traces, 0 ptr mismatches) |
| G6 | Candles Acoustic Laboratory Cross-Qualification (5 s IR & 440 Hz Sidebands) | **PASS** | `reports/cpp_1_acoustic_parity.json` (`0.000000%` T30 delta, `0.000 ms` mix delta) |
| G7 | Limiter-OFF Extended Stability (5 s / 15 s / 30 s / 60 s) | **PASS** | `reports/cpp_1_stability.json` (22/22 PASS) |
| G8 | Real-Time Zero Dynamic Allocation Proof | **PASS** | `reports/cpp_1_allocation_validation.json` (0 allocs) |
| G9 | ASan + UBSan Clean Execution | **PASS** | `reports/cpp_1_sanitizers.json` (4/4 binaries clean) |
| G10 | Standalone `signature_render` WAV & Planar PCM CLI | **PASS** | Valid RIFF/WAVE Float32 stereo & planar PCM verified |

## Key Engineering Finding Reconciled in CPP.1

1. **Exact `IO_OUTPUT` Gain Parity**: During first-pass trace verification against `reference/signature/v1.1/traces/F04_center_impulse.trace.json`, the C++ core matched every internal diffuser stage, FDN delay read, oscillator phase, and written Float32 sample to `0.0` / `5.55e-17` while showing an exact `20.00 dB` (`0.9` vs `1.0`) output scale difference. Auditing `CausalExecutor` confirmed `IO_OUTPUT` executes at unity gain (`1.0`) because `graph.json` metadata `masterGain = 0.9` is not bound to `pGain`. Setting `kReferenceMasterGain = 1.0` yielded **13/13 SHA-256 bit-exact PCM parity** across every supported frozen fixture.
2. **Q32 Phase Accumulator for `EmbeddedFloat32`**: Pure Float32 phase accumulation suffered cumulative rounding drift against `phaseInc ≈ 8e-6`. Adopting a standard embedded `uint32_t` Q32 phase accumulator + Float32 4097-entry LUT (explicitly permitted in `precision-contract.json` without any Float64 arithmetic) eliminated phase drift completely and qualified `EmbeddedFloat32` on **13/13 supported fixtures**, **4/4 traces**, and **0.0004% T30 acoustic error**.
3. **Musical Default Reconciliation**: `damping` default resolved to exact `10/17 ≈ 0.5882352941176471` (`hfDecayRatio = 0.48`), `modAmount = 1.0` maps to nominal `0.45 ms` active-line excursion (safely inside `0.50 ms` / 24-sample headroom), and qualified musical `decay` range is enforced at `[0.35, 8.0] s`.

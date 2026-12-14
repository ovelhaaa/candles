# Signature Selective — Numerical Parity & Precision Contract (`v1.1.0`)

## 1. Two-Tier Precision Contract (`reference/signature/v1.1/precision-contract.json`)

The Candles reference executor (`CausalExecutor`) stores delay buffers in `Float32Array` (`Math.fround`) while computing SOS absorption, modulation phase/LUT, and Hadamard accumulation in IEEE-754 `float64`. Native ports target two explicit numerical tiers:

| Metric | Tier 1: `ReferencePrecision` (`float64` internal + `float32` delay RAM) | Tier 2: `EmbeddedFloat32` (pure `float32` arithmetic + `float32` delay RAM / STM32H743) |
| --- | --- | --- |
| Target Platforms | C++17 Desktop / Host Reference, WASM (`double` core) | Embedded Cortex-M7 (`float` FPU + Q32 phase + Flash LUT) |
| Sample Count Parity | Exact (`cand.length === ref.length`) | Exact (`cand.length === ref.length`) |
| Onset Sample Index Parity | **Exact (`delta === 0`) — ZERO auto-alignment** | **Exact (`delta === 0`) — ZERO auto-alignment** |
| Non-Finite / NaN / Inf | Strictly `0` | Strictly `0` |
| Max Absolute Sample Error (`maxAbsError`) | `<= 1.0e-5` (bit-exact `0` for JS round-trip) | `<= 1.0e-4` |
| Combined RMS Error (`rmsError`) | `<= 2.0e-6` | `<= 2.0e-5` |
| Signal-to-Noise Ratio (`snrDb`) | `>= 100.0 dB` | `>= 75.0 dB` |
| Waveform Correlation (`correlation`) | `>= 0.999999` | `>= 0.99999` |
| Stereo Energy Deviation (`energyDeviationDb`) | `<= 0.005 dB` | `<= 0.05 dB` |

### Measured Float32 FDN Core Parity (Verified in `stability-evidence.json`)

| Fixture | Measured `maxAbsError` | Measured `rmsError` | Measured `snrDb` | Measured `correlation` | Energy Deviation | Onset Exact | Tier 2 Status |
| --- | ---: | ---: | ---: | ---: | ---: | :---: | :---: |
| `F04_center_impulse_fdn_core` | `1.6391e-7` | `7.4246e-9` | `119.86 dB` | `1.000000` | `0.000002 dB` | YES | PASS |
| `F06_seeded_noise_fdn_core` | `4.7684e-7` | `6.2017e-8` | `119.50 dB` | `1.000000` | `0.000001 dB` | YES | PASS |

Both impulse and broadband noise runs exceed the `EmbeddedFloat32` SNR requirement (`>= 75 dB`) by **> 44 dB of margin** (`~119.5 dB`).

---

## 2. Independent PCM Comparator Policy (`src/dsp/reference/pcmComparator.ts`)

`compareStereoPcm(refL, refR, candL, candR)` enforces strict scientific hygiene for native port qualification:

1. **Zero Auto-Alignment**: The comparator NEVER searches for lag/delay offsets to "help" a misaligned implementation pass. A 1-sample delay error fails immediately (`onsetParityExact: false` and large sample error).
2. **Per-Channel & Combined Stereo Reporting**: Reports `left`, `right`, and `stereo` combined metrics (`maxAbsError`, `rmsError`, `relativeRmsError`, `snrDb`, `correlation`, `energyRef`, `energyCand`, `energyDeviationDb`, `onsetSampleIndexRef`, `onsetSampleIndexCand`, `onsetDeltaSamples`, `allFiniteRef`, `allFiniteCand`, `exactBitParityFloat32`).
3. **Explicit Silence / Near-Zero Policy**: When `energyRef <= 1e-24` (e.g., `F01_silence`), ratio-based metrics (`relativeRmsError`, `snrDb`, `correlation`, `energyDeviationDb`) return explicit `null` with `isNearZeroReference: true` rather than fabricating `Infinity`, `NaN`, or misleading `1.0` correlations. Validation for silence fixtures checks `allFiniteCand === true` and `maxAbsError <= threshold` directly.
4. **Independent Acoustic Metric Parity (`compareAcousticMetrics`)**: Complements waveform checks on long tails by comparing `broadbandT30Sec`, `lfT30Sec`, `midT30Sec`, `hfT30Sec`, `mixingTimeMs`, `lateNedMean`, and `lateIacc` between reference and candidate renders.

---

## 3. Recommended Acoustic Tolerances for Native Qualification (CPP.1 / WASM / STM32)

| Acoustic Metric | `ReferencePrecision` Limit | `EmbeddedFloat32` Limit |
| --- | ---: | ---: |
| Broadband `T30` relative error | `<= 0.5%` | `<= 2.0%` |
| Octave-band `LF / MID / HF T30` relative error | `<= 1.0%` | `<= 3.0%` |
| Mixing Time (`t_mix`) delta | `<= 2.5 ms` (1 window step) | `<= 5.0 ms` |
| Late NED mean delta | `<= 0.005` | `<= 0.015` |
| Late IACC delta | `<= 0.005` | `<= 0.015` |

# Candles M3.5 — Frozen Reference DSP Package (`sig-v1-selective@1.0.0`)

- **Package Directory**: `reference/signature/v1/`
- **Package ID**: `sig-v1-selective@1.0.0`
- **Generator / Verifier Command**: `npm run reference:signature`
- **Auto-Generated DSP Spec**: `docs/COMPACT_SIGNATURE_DSP_SPEC.md`
- **Round-Trip Verification**: **PASS** (`passed: true`)

---

## 1. Purpose of the Reference DSP Package

`reference/signature/v1/` is the **normative, language-agnostic DSP specification and golden test vector bundle** for the primary M3.5 compact reverb candidate (`Signature Selective`, `sig-v1-selective`). Any future C++, Rust, WASM, or microcontroller implementation can be verified numerically against these exact manifests, parameters, matrices, filter coefficients, and 14 stereo I/O test fixtures without reverse-engineering TypeScript source code.

---

## 2. Package Inventory & Cryptographic Digests

All artifacts inside `reference/signature/v1/` are content-addressed in `reference/signature/v1/manifest.json`:

| Artifact / Section | Digest (`manifest.json`) | Contents |
| :--- | :--- | :--- |
| **Graph Definition** | `51874c58096a1c9b1d03cd6af73b5fe6` | Canonical node/edge graph for `sig-v1-selective` |
| **Compiled Graph IR v2** | `40153c6063cf3bf844b74dcabc2679a8` | Topological execution schedule, buffer allocations, causal feedback markers |
| **Effective Config** | `bb0f1a9a3a8724065bc307e5884b57d9` | Exact resolved sample-rate parameters, `PRE_ABSORPTION_TAP` tap point, integer delay lengths, smoothing constants |
| **FDN Matrices (`A, B, C, D`)** | `beedbcd98449342c826042ba261e0299` | Exact 4×4 Hadamard feedback matrix `A`, stereo input `B`, stereo output `C`, and dry/wet routing |
| **Absorption Filters** | `aaed2a476116489bf40a246437214d2c` | Per-line 3-band first-order shelving DF2T biquad/SOS coefficients calibrated for 48 kHz broadband & band RT60 |
| **Modulation Config** | `e55c7b2c7e2fd16c7cd4494d186bbfdb` | Selective 2-line sine modulation (`lines 2 & 3` active, `lines 0 & 1` static), rates, depths, cubic Hermite interpolation, initial phases |
| **Golden Fixtures (`F01..F14`)** | `0dfe6f706e121a663a50c421dfdb7f10` | Deterministic stereo inputs, Float64 reference outputs, Float32 parity metrics, and internal FDN checkpoints |

---

## 3. Golden Test Fixtures (`F01..F14`)

The fixture suite covers LTI/LTV impulse verification, internal tap inspection, numerical edge cases, real-time control updates, Safe Freeze transitions, and block-size invariance:

| Fixture ID | Test Scenario | What It Verifies |
| :--- | :--- | :--- |
| **`F01`** | Left-channel unit impulse (`L=1, R=0`) | Stereo cross-feed, input diffusion polarity, early L/R tap alignment |
| **`F02`** | Right-channel unit impulse (`L=0, R=1`) | Right-channel symmetry and orthogonal stereo spreading |
| **`F03`** | Center mono impulse (`L=0.5, R=0.5`) | Mono-in to stereo-out decorrelation and mixing build-up |
| **`F04`** | Center impulse + **Internal FDN Checkpoints** | Sample-accurate checkpoints inside `stereoFdn` (delay read, `PRE_ABSORPTION_TAP`, post-absorption, post-Hadamard mix) to pinpoint divergence between ports |
| **`F05`** | Anti-phase stereo impulse (`L=+0.5, R=-0.5`) | Difference-channel handling and absence of accidental mono cancellation |
| **`F06`** | Seeded deterministic white noise burst | Sustained broadband energy, shelf calibration, and Float32 quantization noise floor |
| **`F07`** | `440 Hz` pure sine tone | Pitch modulation excursion, cubic interpolation smoothness, and harmonic cleanliness |
| **`F08`** | Multi-tone harmonic complex | Intermodulation cleanliness across low/mid/high shelf crossover bands |
| **`F09`** | Modulation depth / rate sweep | Smooth parameter ramping without clicks or fractional-delay read-pointer glitches |
| **`F10`** | Hot RT60 / Damping runtime update | Real-time recalibration stability with zero NaN/Inf or energy spikes |
| **`F11`** | Safe Freeze (`Enter -> Hold -> Exit`) | Lossless orthogonal matrix preservation (`FREEZE_ELIGIBLE`), steady energy hold, click-free release |
| **`F12`** | Full state `reset()` parity | Bit-exact repeatability after running non-zero audio and invoking `reset()` |
| **`F13`** | Block-size invariance (`32 / 64 / 128 / 256`) | Sample-exact equivalence regardless of host audio callback buffer size |
| **`F14`** | Wet/Dry mix & bypass parity | Exact verification of mix law (`Linear` / `Equal-Power`) and dry pass-through alignment |

---

## 4. Float32 vs Float64 Precision Parity

Because embedded MCUs (Cortex-M33, Xtensa LX7, RISC-V, Cortex-M7 in FP32 mode) typically process delay buffers and filters in IEEE-754 **Float32**, `reference/signature/v1/` validates Float32 execution directly against the Float64 reference:

| Benchmark Fixture | Measured SNR (Float32 vs Float64) | Max Absolute Sample Error | Status |
| :--- | ---: | ---: | :--- |
| **`F04` (Impulse + Internal Checkpoints)** | **`119.86 dB`** | `1.6391 × 10⁻⁷` | **PASS** |
| **`F06` (Seeded Broadband Noise Burst)** | **`119.50 dB`** | `4.7684 × 10⁻⁷` | **PASS** |

### Recommended Porting Tolerances

When validating an external C++ / Rust / embedded implementation against `reference/signature/v1/`:
- **Float64 Reference Port**: Target `maxAbsError <= 1e-12` (accounting only for FMA contraction differences).
- **Float32 Hardware Port**: Target `SNR >= 100 dB` and `maxAbsError <= 1e-5` on `F01–F08`, `F12–F14`, and exact zero-divergence on `F04` internal checkpoints within Float32 ULP bounds.
- **Always validate `F04` checkpoints first**: If output deviates, comparing pre-absorption, post-absorption, and post-matrix taps immediately isolates whether the discrepancy lies in delay-line indexing, cubic interpolation, shelf filter state, or Hadamard sign convention.

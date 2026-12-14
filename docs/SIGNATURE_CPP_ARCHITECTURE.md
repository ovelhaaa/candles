# Signature Selective C++17 DSP Architecture

## Module Topology

The portable DSP core lives under `native/include/candles/` and `native/src/SignatureSelective.cpp` with zero external dependencies (standard C++17 `<algorithm>`, `<array>`, `<cmath>`, `<cstddef>`, `<cstdint>`, `<cstring>`, `<type_traits>` only).

```text
native/
├── generated/
│   └── SignatureSelectiveV1Config.hpp      # Auto-generated from reference/signature/v1.1/
├── include/candles/
│   ├── dsp/
│   │   ├── RingBuffer.hpp                  # Non-owning Float32 circular delay buffer
│   │   ├── Allpass.hpp                     # Stereo Schroeder diffuser bank (3-stage / 2-stage)
│   │   ├── FractionalDelay.hpp             # Catmull-Rom 4-point cubic interpolator
│   │   ├── FirstOrderShelf.hpp             # 3-band cascaded 1st-order bilinear shelf (DF2T)
│   │   ├── Hadamard.hpp                    # O(N log N) N=4 orthonormal butterfly + B/C matrices
│   │   ├── SineOscillator.hpp              # 4097-LUT read-before-advance (Float64 & Q32 uint32)
│   │   └── ParameterSmoother.hpp           # One-pole exponential coefficient helper
│   └── signature/
│       ├── PrecisionTraits.hpp             # ReferencePrecision & EmbeddedFloat32 policies
│       ├── SignatureConfig.hpp             # Sample rate, block size, smoothing & diagnostic flags
│       ├── SignatureParameters.hpp         # Musical/internal contract & Freeze rejection
│       ├── SignatureResources.hpp          # MemoryRequirement, ResourceReport, DiagnosticsSnapshot
│       ├── SignatureTrace.hpp              # Zero-alloc CausalExecutor-compatible trace struct
│       └── SignatureSelective.hpp          # Templated headless core + explicit instantiations
└── src/
    └── SignatureSelective.cpp              # Explicit static library compilation unit
```

## Exact Per-Sample Causal Execution Order

Matches `Candles CausalExecutor` (`candles-causal-executor-m2.2.0`) sample-for-sample:

1. **Input Diffuser (`in_diff`)**: 3 stereo Schroeder allpass stages (`L: [101, 191, 349]`, `R: [102, 192, 353]`, gains `[+0.63, -0.63, +0.63]`), Float32 delay storage, `Scalar` internal arithmetic.
2. **FDN-4 `READ_STATE` (strictly causal — before writing current input)**:
   - Optional absorption & modulation depth smoothing step when `enableParamSmoothing == true`.
   - Lines 0 & 1 (`delays = [467, 661]`): static exact integer delay reads.
   - Lines 2 & 3 (`delays = [947, 1327]`, `modLineMask = 0b1100`): read-before-advance 4097-entry LUT sine oscillator -> instantaneous delay clamped to `[2.0, cap - 3]` -> 4-point Catmull-Rom cubic interpolation (or exact integer read in `staticMode` / `depth == 0`).
   - **Stereo Extraction (`PRE_ABSORPTION_TAP`)**: 2×4 matrix `C` applied directly to `rawDelayed[0..3]`.
3. **FDN-4 `WRITE_STATE`**:
   - Per-line 3-band absorption: cascaded DF2T 1st-order low-shelf (`240 Hz`) + high-shelf (`3000 Hz`).
   - Feedback mixing: orthonormal `N=4` Hadamard fast butterfly (`0.5 * H4`).
   - Stereo injection: 4×2 matrix `B` applied to `(diffInL, diffInR)`, summed with Hadamard output, guarded against NaN/Inf and `|s| > 10000`, quantized to Float32, written to mono delay lines.
4. **Output Diffuser (`out_diff`)**: 2 stereo Schroeder allpass stages (`L: [83, 251]`, `R: [86, 256]`, gains `[+0.56, -0.56]`).
5. **Output Mix & Gain Stage**: Direct wet output (`od * masterGain`, `1.0` in reference mode) or linear/equal-power dry/wet blend when `mix < 1.0`.

## Dual-Precision Single-Source Design

Both `ReferencePrecision` and `EmbeddedFloat32` instantiate the exact same `SignatureSelective<Precision>` class template:
- `ReferencePrecision`: `Scalar = double`, `PhaseScalar = double`, `kSineLutF64`. Compiled with `-fno-fast-math -ffp-contract=off` for bit-exact IEEE-754 determinism.
- `EmbeddedFloat32`: `Scalar = float`, `PhaseScalar = std::uint32_t` (Q32 fixed-point phase), `kSineLutF32`. Eliminates all Float64 arithmetic in the real-time audio loop while keeping zero phase drift.

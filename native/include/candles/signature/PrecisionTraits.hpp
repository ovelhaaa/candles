#pragma once

#include <cstddef>

#include "SignatureSelectiveV1Config.hpp"

namespace candles::signature {

/// Primary ReferencePrecision profile:
/// Float32 circular delay RAM + Float64 DF2T filter states/coeffs, oscillator phase,
/// 4097-entry LUT, Hadamard matrix, and accumulators (matches Candles CausalExecutor).
struct ReferencePrecision {
    using Scalar = double;
    using PhaseScalar = double;
    using DelaySample = float;

    static constexpr const char* kProfileName = "ReferencePrecision";
    static constexpr bool kIsReferencePrecision = true;
    static constexpr std::size_t kLutBytes = generated::SignatureSelectiveV1Config::kSineLutF64Bytes;

    static inline const Scalar* sineLut() noexcept {
        return generated::SignatureSelectiveV1Config::kSineLutF64.data();
    }
};

/// Secondary EmbeddedFloat32 profile (MCU / Cortex-M7 single-precision FPU target):
/// Float32 circular delay RAM + Float32 DF2T filter states/coeffs, uint32_t Q32 phase,
/// Float32 4097-entry LUT, and Float32 Hadamard/accumulators using the exact same DSP core.
struct EmbeddedFloat32 {
    using Scalar = float;
    using PhaseScalar = std::uint32_t;
    using DelaySample = float;

    static constexpr const char* kProfileName = "EmbeddedFloat32";
    static constexpr bool kIsReferencePrecision = false;
    static constexpr std::size_t kLutBytes = generated::SignatureSelectiveV1Config::kSineLutF32Bytes;

    static inline const Scalar* sineLut() noexcept {
        return generated::SignatureSelectiveV1Config::kSineLutF32.data();
    }
};

} // namespace candles::signature

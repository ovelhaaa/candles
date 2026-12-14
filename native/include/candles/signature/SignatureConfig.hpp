#pragma once

#include <cstdint>

#include "SignatureSelectiveV1Config.hpp"

namespace candles::signature {

enum class MixLaw : std::uint8_t {
    Linear = 0u,
    EqualPower = 1u
};

enum class PrepareStatus : std::uint8_t {
    Ok = 0u,
    NullMemory = 1u,
    InsufficientMemory = 2u,
    MisalignedMemory = 3u,
    InvalidSampleRate = 4u,
    UnsupportedSampleRate = 5u,
    InvalidBlockSize = 6u
};

inline const char* toString(PrepareStatus status) noexcept {
    switch (status) {
        case PrepareStatus::Ok: return "OK";
        case PrepareStatus::NullMemory: return "NULL_MEMORY";
        case PrepareStatus::InsufficientMemory: return "INSUFFICIENT_MEMORY";
        case PrepareStatus::MisalignedMemory: return "MISALIGNED_MEMORY";
        case PrepareStatus::InvalidSampleRate: return "INVALID_SAMPLE_RATE";
        case PrepareStatus::UnsupportedSampleRate: return "UNSUPPORTED_SAMPLE_RATE";
        case PrepareStatus::InvalidBlockSize: return "INVALID_BLOCK_SIZE";
    }
    return "UNKNOWN";
}

struct SignatureConfig {
    double sampleRate = generated::SignatureSelectiveV1Config::kSampleRate;
    std::uint32_t maxBlockSize = generated::SignatureSelectiveV1Config::kReferenceBlockSize;
    /// false matches frozen reference fixtures F01..F14; true enables 12 ms / 10 ms real-time smoothing.
    bool enableParamSmoothing = false;
    /// Opt-in runtime peak/overflow/energy tracking (zero hot-loop overhead when false).
    bool enableDiagnostics = false;
    /// Safety guard preventing non-finite propagation or divergence > 10000.0 inside feedback loop.
    bool enableOverflowGuard = true;
    /// Static mode disables selective modulation (for controlled static vs modulated evaluation).
    bool staticMode = false;
    /// Reference output stage gain (0.9 in reference/signature/v1.1/effective-config.json).
    double masterGain = generated::SignatureSelectiveV1Config::kReferenceMasterGain;
    /// Dry/wet mixing curve for musical mix parameter.
    MixLaw mixLaw = MixLaw::Linear;
};

} // namespace candles::signature

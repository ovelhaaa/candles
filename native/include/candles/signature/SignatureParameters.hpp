#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

#include "SignatureSelectiveV1Config.hpp"
#include "candles/signature/SignatureConfig.hpp"

namespace candles::signature {

enum class UpdateStatus : std::uint8_t {
    Ok = 0u,
    Clamped = 1u,
    Invalid = 2u,
    Unsupported = 3u,
    NotPrepared = 4u
};

inline const char* toString(UpdateStatus status) noexcept {
    switch (status) {
        case UpdateStatus::Ok: return "OK";
        case UpdateStatus::Clamped: return "CLAMPED";
        case UpdateStatus::Invalid: return "INVALID";
        case UpdateStatus::Unsupported: return "UNSUPPORTED";
        case UpdateStatus::NotPrepared: return "NOT_PREPARED";
    }
    return "UNKNOWN";
}

enum class RawParameterId : std::uint8_t {
    Rt60Sec = 0u,
    HfDecayRatio = 1u,
    LfDecayRatio = 2u,
    LfCrossoverHz = 3u,
    HfCrossoverHz = 4u,
    ModDepthMs = 5u,
    ModRateHz = 6u,
    Mix = 7u,
    DryMix = 8u,
    WetMix = 9u,
    Freeze = 10u
};

/// Musical control set resolved from reference/signature/v1.1/effective-config.json.
/// Default values map losslessly to the exact frozen reference state.
struct SignatureParameters {
    double decaySec = generated::SignatureSelectiveV1Config::kDefaultRt60Sec;           // [0.35, 8.0] s qualified
    double damping = generated::SignatureSelectiveV1Config::kDefaultMusicalDamping;    // [0.0, 1.0], exact 10/17 -> hfDecayRatio=0.48
    double bassDecay = generated::SignatureSelectiveV1Config::kDefaultMusicalBassDecay;// [0.5, 1.35] -> lfDecayRatio
    double modAmount = generated::SignatureSelectiveV1Config::kDefaultMusicalModAmount;// [0.0, 1.0] -> 0..0.45 ms active lines
    double modRateHz = generated::SignatureSelectiveV1Config::kDefaultMusicalModRateHz;// [0.05, 2.0] Hz
    double mix = generated::SignatureSelectiveV1Config::kDefaultMusicalMix;            // [0.0, 1.0], 1.0 = wet-only reference
    bool freeze = false;                                                               // Explicitly unsupported in CPP.1 (deferred to CPP.1b)
};

/// Internal DSP parameter state corresponding directly to effective-config.json.
struct InternalDspParameters {
    double rt60Sec = generated::SignatureSelectiveV1Config::kDefaultRt60Sec;
    double hfDecayRatio = generated::SignatureSelectiveV1Config::kDefaultHfDecayRatio;
    double lfDecayRatio = generated::SignatureSelectiveV1Config::kDefaultLfDecayRatio;
    double lfCrossoverHz = generated::SignatureSelectiveV1Config::kLfCrossoverHz;
    double hfCrossoverHz = generated::SignatureSelectiveV1Config::kHfCrossoverHz;
    double modDepthMs = generated::SignatureSelectiveV1Config::kDefaultModDepthMs;
    double modRateHz = generated::SignatureSelectiveV1Config::kDefaultModRateHz;
    double dryMix = generated::SignatureSelectiveV1Config::kDefaultDryMix;
    double wetMix = generated::SignatureSelectiveV1Config::kDefaultWetMix;
};

struct MappedParametersResult {
    UpdateStatus status = UpdateStatus::Ok;
    SignatureParameters effectiveMusical{};
    InternalDspParameters internal{};
    bool clampedDecay = false;
    bool clampedDamping = false;
    bool clampedBassDecay = false;
    bool clampedModAmount = false;
    bool clampedModRate = false;
    bool clampedMix = false;
};

inline SignatureParameters defaultMusicalParameters() noexcept {
    return SignatureParameters{};
}

inline InternalDspParameters defaultInternalParameters() noexcept {
    return InternalDspParameters{};
}

/// Pure deterministic mapping from musical controls to internal DSP parameters.
/// Validates all fields before clamping; rejects freeze (Unsupported) and NaN/Inf (Invalid).
inline MappedParametersResult mapMusicalToInternal(
    const SignatureParameters& params,
    MixLaw mixLaw = MixLaw::Linear) noexcept {
    using Cfg = generated::SignatureSelectiveV1Config;
    MappedParametersResult out{};

    if (params.freeze) {
        out.status = UpdateStatus::Unsupported;
        return out;
    }

    if (!std::isfinite(params.decaySec) ||
        !std::isfinite(params.damping) ||
        !std::isfinite(params.bassDecay) ||
        !std::isfinite(params.modAmount) ||
        !std::isfinite(params.modRateHz) ||
        !std::isfinite(params.mix)) {
        out.status = UpdateStatus::Invalid;
        return out;
    }

    auto clampTrack = [](double v, double lo, double hi, bool& flag) noexcept -> double {
        if (v < lo) {
            flag = true;
            return lo;
        }
        if (v > hi) {
            flag = true;
            return hi;
        }
        return v;
    };

    out.effectiveMusical.decaySec = clampTrack(
        params.decaySec, Cfg::kQualifiedDecayMinSec, Cfg::kQualifiedDecayMaxSec, out.clampedDecay);
    out.effectiveMusical.damping = clampTrack(
        params.damping, Cfg::kDampingMin, Cfg::kDampingMax, out.clampedDamping);
    out.effectiveMusical.bassDecay = clampTrack(
        params.bassDecay, Cfg::kBassDecayMin, Cfg::kBassDecayMax, out.clampedBassDecay);
    out.effectiveMusical.modAmount = clampTrack(
        params.modAmount, Cfg::kModAmountMin, Cfg::kModAmountMax, out.clampedModAmount);
    out.effectiveMusical.modRateHz = clampTrack(
        params.modRateHz, Cfg::kModRateMinHz, Cfg::kModRateMaxHz, out.clampedModRate);
    out.effectiveMusical.mix = clampTrack(
        params.mix, 0.0, 1.0, out.clampedMix);
    out.effectiveMusical.freeze = false;

    const bool anyClamped =
        out.clampedDecay || out.clampedDamping || out.clampedBassDecay ||
        out.clampedModAmount || out.clampedModRate || out.clampedMix;
    out.status = anyClamped ? UpdateStatus::Clamped : UpdateStatus::Ok;

    out.internal.rt60Sec = out.effectiveMusical.decaySec;
    out.internal.hfDecayRatio = Cfg::kDampingHfIntercept - Cfg::kDampingHfSlope * out.effectiveMusical.damping;
    out.internal.lfDecayRatio = out.effectiveMusical.bassDecay;
    out.internal.lfCrossoverHz = Cfg::kLfCrossoverHz;
    out.internal.hfCrossoverHz = Cfg::kHfCrossoverHz;
    out.internal.modDepthMs = std::min(
        out.effectiveMusical.modAmount * Cfg::kDefaultModDepthMs,
        Cfg::kMaxHotModDepthMs);
    out.internal.modRateHz = out.effectiveMusical.modRateHz;

    const double m = out.effectiveMusical.mix;
    if (mixLaw == MixLaw::EqualPower) {
        constexpr double kHalfPi = 1.57079632679489661923;
        out.internal.dryMix = (m >= 1.0) ? 0.0 : ((m <= 0.0) ? 1.0 : std::cos(m * kHalfPi));
        out.internal.wetMix = (m >= 1.0) ? 1.0 : ((m <= 0.0) ? 0.0 : std::sin(m * kHalfPi));
    } else {
        out.internal.dryMix = 1.0 - m;
        out.internal.wetMix = m;
    }

    return out;
}

/// Inverse mapping from internal DSP parameters to musical controls.
inline SignatureParameters mapInternalToMusical(const InternalDspParameters& internal) noexcept {
    using Cfg = generated::SignatureSelectiveV1Config;
    SignatureParameters p{};
    p.decaySec = std::clamp(internal.rt60Sec, Cfg::kQualifiedDecayMinSec, Cfg::kQualifiedDecayMaxSec);
    p.damping = std::clamp(
        (Cfg::kDampingHfIntercept - internal.hfDecayRatio) / Cfg::kDampingHfSlope,
        Cfg::kDampingMin,
        Cfg::kDampingMax);
    p.bassDecay = std::clamp(internal.lfDecayRatio, Cfg::kBassDecayMin, Cfg::kBassDecayMax);
    p.modAmount = std::clamp(
        internal.modDepthMs / Cfg::kDefaultModDepthMs,
        Cfg::kModAmountMin,
        Cfg::kModAmountMax);
    p.modRateHz = std::clamp(internal.modRateHz, Cfg::kModRateMinHz, Cfg::kModRateMaxHz);
    p.mix = std::clamp(internal.wetMix, 0.0, 1.0);
    p.freeze = false;
    return p;
}

} // namespace candles::signature

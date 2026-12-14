#pragma once

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <type_traits>

namespace candles::dsp {

/// Deterministic 4097-entry linearly interpolated LUT sine oscillator.
/// Exact read-before-advance semantics matching src/dsp/modulation/oscillators.ts & causalExecutor.ts.
///
/// Supports two phase representations:
///   - Floating-point (`double` in ReferencePrecision): bit-exact parity with JS Float64 phase.
///   - Unsigned 32-bit Q32 (`std::uint32_t` in EmbeddedFloat32): zero Float64 arithmetic on Cortex-M7
///     with exact 2^-32 phase resolution and natural wrap-around without cumulative rounding drift.
template <typename Scalar, typename PhaseScalar>
class SineLutOscillator {
public:
    static constexpr std::size_t kLutSize = 4096u;
    static constexpr std::size_t kLutLength = 4097u;
    static constexpr bool kIsQ32Phase = std::is_same_v<PhaseScalar, std::uint32_t>;

    SineLutOscillator() noexcept = default;

    void configure(const Scalar* lut, double initialPhaseNorm, double phaseIncNorm) noexcept {
        lut_ = lut;
        if constexpr (kIsQ32Phase) {
            initialPhase_ = normToQ32(initialPhaseNorm);
            phase_ = initialPhase_;
            phaseInc_ = normToQ32(phaseIncNorm);
        } else {
            initialPhase_ = wrapUnitFloat(static_cast<PhaseScalar>(initialPhaseNorm));
            phase_ = initialPhase_;
            phaseInc_ = static_cast<PhaseScalar>(phaseIncNorm);
        }
    }

    void reset() noexcept {
        phase_ = initialPhase_;
    }

    void setPhaseInc(double phaseIncNorm) noexcept {
        if constexpr (kIsQ32Phase) {
            phaseInc_ = normToQ32(phaseIncNorm);
        } else {
            phaseInc_ = static_cast<PhaseScalar>(phaseIncNorm);
        }
    }

    double phase() const noexcept {
        if constexpr (kIsQ32Phase) {
            return static_cast<double>(phase_) * (1.0 / 4294967296.0);
        } else {
            return static_cast<double>(phase_);
        }
    }

    double phaseInc() const noexcept {
        if constexpr (kIsQ32Phase) {
            return static_cast<double>(phaseInc_) * (1.0 / 4294967296.0);
        } else {
            return static_cast<double>(phaseInc_);
        }
    }

    /// Read LUT at current phase, then advance phase continuously without discontinuity.
    inline Scalar tick() noexcept {
        if constexpr (kIsQ32Phase) {
            // Top 12 bits -> LUT index [0..4095], remaining 20 bits -> linear interpolation fraction
            const std::uint32_t p = phase_;
            const std::size_t idx = static_cast<std::size_t>(p >> 20u);
            const Scalar frac = static_cast<Scalar>(p & 0xFFFFFu) * static_cast<Scalar>(1.0f / 1048576.0f);
            const Scalar a = lut_[idx];
            const Scalar b = lut_[idx + 1u];
            const Scalar out = a + frac * (b - a);
            phase_ = static_cast<std::uint32_t>(p + phaseInc_);
            return out;
        } else {
            const PhaseScalar p = wrapUnitFloat(phase_);
            const PhaseScalar scaled = p * static_cast<PhaseScalar>(kLutSize);
            std::size_t idx = static_cast<std::size_t>(scaled);
            if (idx >= kLutSize) {
                idx = kLutSize - 1u;
            }
            const Scalar frac = static_cast<Scalar>(scaled - static_cast<PhaseScalar>(idx));
            const Scalar a = lut_[idx];
            const Scalar b = lut_[idx + 1u];
            const Scalar out = a + frac * (b - a);

            PhaseScalar next = phase_ + phaseInc_;
            if (next >= static_cast<PhaseScalar>(1.0)) {
                next -= std::floor(next);
            } else if (next < static_cast<PhaseScalar>(0.0)) {
                next -= std::floor(next);
            }
            phase_ = next;
            return out;
        }
    }

private:
    static inline std::uint32_t normToQ32(double norm) noexcept {
        double p = norm - std::floor(norm);
        if (p < 0.0) p += 1.0;
        if (p >= 1.0) p = 0.0;
        return static_cast<std::uint32_t>(std::llround(p * 4294967296.0) & 0xFFFFFFFFLL);
    }

    static inline PhaseScalar wrapUnitFloat(PhaseScalar phase) noexcept {
        PhaseScalar p = phase - std::floor(phase);
        if (p < static_cast<PhaseScalar>(0.0)) {
            p += static_cast<PhaseScalar>(1.0);
        }
        if (p >= static_cast<PhaseScalar>(1.0)) {
            p = static_cast<PhaseScalar>(0.0);
        }
        return p;
    }

    const Scalar* lut_ = nullptr;
    PhaseScalar initialPhase_{};
    PhaseScalar phase_{};
    PhaseScalar phaseInc_{};
};

} // namespace candles::dsp

#pragma once

#include <array>
#include <cstddef>
#include <cstdint>

#include "candles/dsp/RingBuffer.hpp"

namespace candles::dsp {

struct AllpassStageTrace {
    std::uint32_t delayLenL = 0u;
    std::uint32_t delayLenR = 0u;
    std::uint32_t ptrLBefore = 0u;
    std::uint32_t ptrRBefore = 0u;
    std::uint32_t ptrLAfter = 0u;
    std::uint32_t ptrRAfter = 0u;
    double gain = 0.0;
    double delayedL = 0.0;
    double delayedR = 0.0;
    double writtenL = 0.0;
    double writtenR = 0.0;
    double outL = 0.0;
    double outR = 0.0;
};

/// Stereo cascaded Schroeder Allpass diffuser bank (exact CausalExecutor parity).
/// Per-stage equation (L and R independently):
///   d = Scalar(buf[ptr])
///   v = s + g * d
///   s = d - g * v
///   buf[ptr] = float(v)
///   ptr = (ptr + 1 >= len) ? 0 : ptr + 1
template <std::size_t NumStages, typename Scalar>
class StereoDiffuserBank {
public:
    StereoDiffuserBank() noexcept = default;

    void configure(
        float* storageL,
        float* storageR,
        const std::array<std::uint32_t, NumStages>& stageOffsets,
        const std::array<std::uint32_t, NumStages>& delaysL,
        const std::array<std::uint32_t, NumStages>& delaysR,
        const std::array<double, NumStages>& stageGains) noexcept {
        for (std::size_t k = 0u; k < NumStages; ++k) {
            linesL_[k].attach(storageL + stageOffsets[k], delaysL[k]);
            linesR_[k].attach(storageR + stageOffsets[k], delaysR[k]);
            gains_[k] = static_cast<Scalar>(stageGains[k]);
            delaysL_[k] = delaysL[k];
            delaysR_[k] = delaysR[k];
        }
    }

    void reset() noexcept {
        for (std::size_t k = 0u; k < NumStages; ++k) {
            linesL_[k].reset();
            linesR_[k].reset();
        }
    }

    void setStageGains(const std::array<Scalar, NumStages>& gains) noexcept {
        gains_ = gains;
    }

    const std::array<Scalar, NumStages>& stageGains() const noexcept {
        return gains_;
    }

    inline void processSample(Scalar inL, Scalar inR, Scalar& outL, Scalar& outR) noexcept {
        Scalar sL = inL;
        Scalar sR = inR;
        for (std::size_t k = 0u; k < NumStages; ++k) {
            const Scalar gk = gains_[k];

            const Scalar dL = static_cast<Scalar>(linesL_[k].readAtWritePtr());
            const Scalar vL = sL + gk * dL;
            sL = dL - gk * vL;
            linesL_[k].writeAndAdvance(static_cast<float>(vL));

            const Scalar dR = static_cast<Scalar>(linesR_[k].readAtWritePtr());
            const Scalar vR = sR + gk * dR;
            sR = dR - gk * vR;
            linesR_[k].writeAndAdvance(static_cast<float>(vR));
        }
        outL = sL;
        outR = sR;
    }

    inline void processSampleTraced(
        Scalar inL,
        Scalar inR,
        Scalar& outL,
        Scalar& outR,
        std::array<AllpassStageTrace, NumStages>& traces) noexcept {
        Scalar sL = inL;
        Scalar sR = inR;
        for (std::size_t k = 0u; k < NumStages; ++k) {
            const Scalar gk = gains_[k];
            auto& tr = traces[k];
            tr.delayLenL = delaysL_[k];
            tr.delayLenR = delaysR_[k];
            tr.gain = static_cast<double>(gk);
            tr.ptrLBefore = linesL_[k].writePtr();
            tr.ptrRBefore = linesR_[k].writePtr();

            const Scalar dL = static_cast<Scalar>(linesL_[k].readAtWritePtr());
            const Scalar vL = sL + gk * dL;
            sL = dL - gk * vL;
            const float vL32 = static_cast<float>(vL);
            linesL_[k].writeAndAdvance(vL32);

            const Scalar dR = static_cast<Scalar>(linesR_[k].readAtWritePtr());
            const Scalar vR = sR + gk * dR;
            sR = dR - gk * vR;
            const float vR32 = static_cast<float>(vR);
            linesR_[k].writeAndAdvance(vR32);

            tr.ptrLAfter = linesL_[k].writePtr();
            tr.ptrRAfter = linesR_[k].writePtr();
            tr.delayedL = static_cast<double>(dL);
            tr.delayedR = static_cast<double>(dR);
            tr.writtenL = static_cast<double>(vL32);
            tr.writtenR = static_cast<double>(vR32);
            tr.outL = static_cast<double>(sL);
            tr.outR = static_cast<double>(sR);
        }
        outL = sL;
        outR = sR;
    }

    double storedEnergy() const noexcept {
        double acc = 0.0;
        for (std::size_t k = 0u; k < NumStages; ++k) {
            acc += linesL_[k].storedEnergy();
            acc += linesR_[k].storedEnergy();
        }
        return acc;
    }

private:
    std::array<RingBufferF32, NumStages> linesL_{};
    std::array<RingBufferF32, NumStages> linesR_{};
    std::array<Scalar, NumStages> gains_{};
    std::array<std::uint32_t, NumStages> delaysL_{};
    std::array<std::uint32_t, NumStages> delaysR_{};
};

} // namespace candles::dsp

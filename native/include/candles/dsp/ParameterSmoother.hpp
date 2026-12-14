#pragma once

#include <cmath>

namespace candles::dsp {

/// One-pole exponential smoothing coefficient matching src/dsp/primitives/numericalPolicy.ts.
/// alpha = 1 - exp(-1 / max(1, tauMs * 0.001 * sampleRate))
template <typename Scalar>
inline Scalar computeSmoothingCoeff(double tauMs, double sampleRate) noexcept {
    if (tauMs <= 0.0 || sampleRate <= 0.0) {
        return static_cast<Scalar>(1.0);
    }
    const double tauSamples = (tauMs * 0.001 * sampleRate > 1.0)
        ? (tauMs * 0.001 * sampleRate)
        : 1.0;
    return static_cast<Scalar>(1.0 - std::exp(-1.0 / tauSamples));
}

} // namespace candles::dsp

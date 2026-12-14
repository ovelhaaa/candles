#pragma once

#include <cmath>
#include <cstdint>

namespace candles::dsp {

/// Catmull-Rom 4-point cubic fractional delay reader on a Float32 circular buffer.
/// Matches Candles CausalExecutor / fractionalDelay.ts verbatim:
///   d0 = floor(delaySamples); frac = delaySamples - d0
///   If frac == 0: exact integer read at (writePtr - d0) mod cap
///   Else:
///     i0  = wrap(writePtr - d0)      -> y0  = x[n - d0]
///     iM1 = wrap(i0 + 1)             -> yM1 = x[n - d0 + 1]
///     i1  = wrap(i0 - 1)             -> y1  = x[n - d0 - 1]
///     i2  = wrap(i1 - 1)             -> y2  = x[n - d0 - 2]
///     c0 = y0
///     c1 = 0.5 * (y1 - yM1)
///     c2 = yM1 - 2.5 * y0 + 2.0 * y1 - 0.5 * y2
///     c3 = 0.5 * (y2 - yM1) + 1.5 * (y0 - y1)
///     out = ((c3 * frac + c2) * frac + c1) * frac + c0
template <typename Scalar>
inline Scalar readDelayCubic(
    const float* buf,
    std::uint32_t cap,
    std::uint32_t writePtr,
    Scalar delaySamples,
    std::uint32_t* outIntDelay = nullptr,
    Scalar* outFrac = nullptr) noexcept {
    const std::int32_t d0 = static_cast<std::int32_t>(std::floor(delaySamples));
    const Scalar frac = delaySamples - static_cast<Scalar>(d0);

    if (outIntDelay != nullptr) {
        *outIntDelay = static_cast<std::uint32_t>(d0);
    }
    if (outFrac != nullptr) {
        *outFrac = frac;
    }

    const std::int32_t icap = static_cast<std::int32_t>(cap);
    std::int32_t i0 = static_cast<std::int32_t>(writePtr) - d0;
    if (i0 < 0) {
        i0 += icap;
    }

    if (frac == static_cast<Scalar>(0.0)) {
        return static_cast<Scalar>(buf[static_cast<std::size_t>(i0)]);
    }

    const std::int32_t iM1 = (i0 + 1 >= icap) ? 0 : (i0 + 1);
    const std::int32_t i1 = (i0 - 1 < 0) ? (icap - 1) : (i0 - 1);
    const std::int32_t i2 = (i1 - 1 < 0) ? (icap - 1) : (i1 - 1);

    const Scalar yM1 = static_cast<Scalar>(buf[static_cast<std::size_t>(iM1)]);
    const Scalar y0 = static_cast<Scalar>(buf[static_cast<std::size_t>(i0)]);
    const Scalar y1 = static_cast<Scalar>(buf[static_cast<std::size_t>(i1)]);
    const Scalar y2 = static_cast<Scalar>(buf[static_cast<std::size_t>(i2)]);

    const Scalar half = static_cast<Scalar>(0.5);
    const Scalar c0 = y0;
    const Scalar c1 = half * (y1 - yM1);
    const Scalar c2 = yM1 - static_cast<Scalar>(2.5) * y0 + static_cast<Scalar>(2.0) * y1 - half * y2;
    const Scalar c3 = half * (y2 - yM1) + static_cast<Scalar>(1.5) * (y0 - y1);

    return ((c3 * frac + c2) * frac + c1) * frac + c0;
}

} // namespace candles::dsp

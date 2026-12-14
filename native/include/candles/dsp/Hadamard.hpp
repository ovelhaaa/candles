#pragma once

#include <array>

namespace candles::dsp {

/// Exact orthonormal N=4 Hadamard fast path (O(N log N) butterfly).
/// Matches src/dsp/fdn/matrix/feedbackMatrices.ts:applyMatrixFastPath N=4 verbatim:
///   a0 = f0 + f1; a1 = f0 - f1; a2 = f2 + f3; a3 = f2 - f3;
///   out[0] = (a0 + a2) * 0.5;
///   out[1] = (a1 + a3) * 0.5;
///   out[2] = (a0 - a2) * 0.5;
///   out[3] = (a1 - a3) * 0.5;
template <typename Scalar>
inline void applyHadamard4(
    const std::array<Scalar, 4>& in,
    std::array<Scalar, 4>& out) noexcept {
    const Scalar half = static_cast<Scalar>(0.5);
    const Scalar a0 = in[0] + in[1];
    const Scalar a1 = in[0] - in[1];
    const Scalar a2 = in[2] + in[3];
    const Scalar a3 = in[2] - in[3];
    out[0] = (a0 + a2) * half;
    out[1] = (a1 + a3) * half;
    out[2] = (a0 - a2) * half;
    out[3] = (a1 - a3) * half;
}

/// Stereo-to-FDN injection matrix B (4x2, row-major).
template <typename Scalar>
inline Scalar injectStereoLine(
    const std::array<Scalar, 8>& matB,
    std::size_t lineIndex,
    Scalar inL,
    Scalar inR) noexcept {
    return matB[lineIndex * 2u] * inL + matB[lineIndex * 2u + 1u] * inR;
}

/// FDN-to-stereo extraction matrix C (2x4, row-major) at PRE_ABSORPTION_TAP.
template <typename Scalar>
inline void extractStereo4(
    const std::array<Scalar, 8>& matC,
    const std::array<Scalar, 4>& tap,
    Scalar& outL,
    Scalar& outR) noexcept {
    Scalar accL = static_cast<Scalar>(0.0);
    Scalar accR = static_cast<Scalar>(0.0);
    for (std::size_t i = 0u; i < 4u; ++i) {
        accL += matC[i] * tap[i];
        accR += matC[4u + i] * tap[i];
    }
    outL = accL;
    outR = accR;
}

} // namespace candles::dsp

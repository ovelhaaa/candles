#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace candles::dsp {

constexpr double kPi = 3.141592653589793238462643383279502884;
constexpr double kThreeLn10 = 6.907755278982137; // 3.0 * ln(10.0)

template <typename Scalar>
struct SosCoeffs {
    Scalar b0 = static_cast<Scalar>(1.0);
    Scalar b1 = static_cast<Scalar>(0.0);
    Scalar b2 = static_cast<Scalar>(0.0);
    Scalar a1 = static_cast<Scalar>(0.0);
    Scalar a2 = static_cast<Scalar>(0.0);
};

template <typename Scalar>
struct BiquadDf2tState {
    Scalar z1 = static_cast<Scalar>(0.0);
    Scalar z2 = static_cast<Scalar>(0.0);

    void reset() noexcept {
        z1 = static_cast<Scalar>(0.0);
        z2 = static_cast<Scalar>(0.0);
    }

    double stateEnergy() const noexcept {
        const double d1 = static_cast<double>(z1);
        const double d2 = static_cast<double>(z2);
        return d1 * d1 + d2 * d2;
    }
};

/// Transposed Direct Form II second-order section step (exact CausalExecutor parity).
template <typename Scalar>
inline Scalar processDf2t(
    Scalar x,
    const SosCoeffs<Scalar>& c,
    BiquadDf2tState<Scalar>& st) noexcept {
    const Scalar y = c.b0 * x + st.z1;
    st.z1 = c.b1 * x - c.a1 * y + st.z2;
    st.z2 = c.b2 * x - c.a2 * y;
    return y;
}

/// Exact per-line broadband gain: g = 10^(-3 * m / (sr * rt60))
/// Matches src/dsp/absorption/broadband.ts:computePerLineBroadbandGain verbatim.
template <typename Scalar>
inline Scalar computePerLineBroadbandGain(
    std::uint32_t delaySamples,
    double sampleRate,
    double rt60Sec) noexcept {
    const double safeRt60 = std::clamp(rt60Sec, 0.02, 1000.0);
    const double delaySec = static_cast<double>(delaySamples) / sampleRate;
    const double g = std::exp((-kThreeLn10 * delaySec) / safeRt60);
    return static_cast<Scalar>(std::clamp(g, 1e-7, 0.9999999));
}

/// Exact first-order bilinear shelving filter matching src/dsp/absorption/shelving.ts:designFirstOrderShelf.
/// Guarantees |H(0)| = gDc, |H(pi)| = gNyq, |H(fc)| = sqrt(gDc * gNyq), and |a1| < 1 (strictly stable).
template <typename Scalar>
inline SosCoeffs<Scalar> designFirstOrderShelf(
    double gDc,
    double gNyq,
    double fcHz,
    double sampleRate) noexcept {
    const double gd = std::clamp(gDc, 1e-7, 10.0);
    const double gn = std::clamp(gNyq, 1e-7, 10.0);
    const double fc = std::clamp(fcHz, 20.0, sampleRate * 0.48);

    const double maxG = (gd > gn) ? gd : gn;
    if (std::abs(gd - gn) <= 1e-12 * maxG) {
        return SosCoeffs<Scalar>{
            static_cast<Scalar>(gd),
            static_cast<Scalar>(0.0),
            static_cast<Scalar>(0.0),
            static_cast<Scalar>(0.0),
            static_cast<Scalar>(0.0)
        };
    }

    const double K = std::tan((kPi * fc) / sampleRate);
    const double u = K * std::sqrt(gn / gd);
    const double invDen = 1.0 / (u + 1.0);

    const double b0 = (gd * u + gn) * invDen;
    const double b1 = (gd * u - gn) * invDen;
    const double a1 = (u - 1.0) * invDen;

    return SosCoeffs<Scalar>{
        static_cast<Scalar>(b0),
        static_cast<Scalar>(b1),
        static_cast<Scalar>(0.0),
        static_cast<Scalar>(a1),
        static_cast<Scalar>(0.0)
    };
}

/// Design cascaded three-band first-order shelf pair (sec1: LF->Mid, sec2: 1.0->HF/Mid)
/// for a single FDN line of length delaySamples.
/// Matches src/dsp/executor/preparation/preparePlan.ts & causalExecutor.ts:recomputeAbsorptionCoeffs.
template <typename Scalar>
inline void designThreeBandFirstOrderCascade(
    std::uint32_t delaySamples,
    double sampleRate,
    double rt60Sec,
    double lfDecayRatio,
    double hfDecayRatio,
    double lfCrossoverHz,
    double hfCrossoverHz,
    SosCoeffs<Scalar>& outSec1,
    SosCoeffs<Scalar>& outSec2) noexcept {
    const double tMid = std::clamp(rt60Sec, 0.05, 60.0);
    const double tHf = std::clamp(tMid * std::clamp(hfDecayRatio, 0.05, 2.0), 0.03, 60.0);
    const double tLf = std::clamp(tMid * std::clamp(lfDecayRatio, 0.1, 2.5), 0.05, 60.0);
    const double fcHf = std::clamp(hfCrossoverHz, 500.0, sampleRate * 0.45);
    const double fcLf = std::clamp(lfCrossoverHz, 40.0, fcHf * 0.55);

    const double gMid = computePerLineBroadbandGain<double>(delaySamples, sampleRate, tMid);
    const double gHf = computePerLineBroadbandGain<double>(delaySamples, sampleRate, tHf);
    const double gLf = computePerLineBroadbandGain<double>(delaySamples, sampleRate, tLf);

    outSec1 = designFirstOrderShelf<Scalar>(gLf, gMid, fcLf, sampleRate);
    outSec2 = designFirstOrderShelf<Scalar>(1.0, gHf / gMid, fcHf, sampleRate);
}

} // namespace candles::dsp

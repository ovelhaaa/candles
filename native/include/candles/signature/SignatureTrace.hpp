#pragma once

#include <array>
#include <cstdint>

#include "candles/dsp/Allpass.hpp"

namespace candles::signature {

struct FdnLineTrace {
    std::uint32_t lineIndex = 0u;
    std::uint32_t nominalDelaySamples = 0u;
    std::uint32_t capacitySamples = 0u;
    double instantDelaySamples = 0.0;
    std::uint32_t intDelayD0 = 0u;
    double fracMu = 0.0;
    bool modActive = false;
    double modDepthTargetSamples = 0.0;
    double modDepthCurrSamplesBefore = 0.0;
    double modDepthCurrSamplesAfter = 0.0;
    double modPhaseBefore = 0.0;
    double modPhaseAfter = 0.0;
    double modPhaseInc = 0.0;
    double modOscOutput = 0.0;
    std::uint32_t writePtrBefore = 0u;
    std::uint32_t writePtrAfter = 0u;
    double readSample = 0.0;
    double absorbedSample = 0.0;
    double s1Z1Before = 0.0;
    double s1Z2Before = 0.0;
    double s2Z1Before = 0.0;
    double s2Z2Before = 0.0;
    double s1Z1After = 0.0;
    double s1Z2After = 0.0;
    double s2Z1After = 0.0;
    double s2Z2After = 0.0;
    double matrixOutSample = 0.0;
    double injectionSample = 0.0;
    double writtenSampleFloat64 = 0.0;
    double writtenSampleFloat32 = 0.0;
    double storedEnergyBefore = 0.0;
    double storedEnergyAfter = 0.0;
};

/// Zero-allocation deterministic sample trace matching reference/signature/v1.1/traces/*.trace.json.
struct TraceSnapshot {
    std::uint64_t sampleIndex = 0u;
    std::uint64_t samplesProcessedSinceReset = 0u;
    std::uint64_t resetCount = 0u;
    double inputL = 0.0;
    double inputR = 0.0;
    double outputL = 0.0;
    double outputR = 0.0;

    // Input diffuser (3 stages)
    double inDiffInputL = 0.0;
    double inDiffInputR = 0.0;
    double inDiffOutputL = 0.0;
    double inDiffOutputR = 0.0;
    std::array<dsp::AllpassStageTrace, 3> inDiffStages{};

    // Output diffuser (2 stages)
    double outDiffInputL = 0.0;
    double outDiffInputR = 0.0;
    double outDiffOutputL = 0.0;
    double outDiffOutputR = 0.0;
    std::array<dsp::AllpassStageTrace, 2> outDiffStages{};

    // FDN-4
    bool absSmoothingActiveBefore = false;
    bool absSmoothingActiveAfter = false;
    double smoothRt60SecAfter = 0.0;
    double smoothHfRatioAfter = 0.0;
    double smoothLfRatioAfter = 0.0;
    double fdnInputL = 0.0;
    double fdnInputR = 0.0;
    double preMixWetL = 0.0;
    double preMixWetR = 0.0;
    double fdnOutputL = 0.0;
    double fdnOutputR = 0.0;
    double totalStoredEnergyBefore = 0.0;
    double totalStoredEnergyAfter = 0.0;
    double filterStateEnergyBefore = 0.0;
    double filterStateEnergyAfter = 0.0;
    std::array<FdnLineTrace, 4> fdnLines{};
};

} // namespace candles::signature

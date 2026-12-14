#pragma once

#include <cstddef>
#include <cstdint>

namespace candles::signature {

struct MemoryRequirement {
    std::size_t bytes = 0u;
    std::size_t alignment = 64u;
    std::size_t delayRamBytes = 0u;
    std::size_t inDiffDelayBytes = 0u;
    std::size_t fdnDelayBytes = 0u;
    std::size_t outDiffDelayBytes = 0u;
    std::size_t totalDelaySamples = 0u;
};

struct ResourceReport {
    const char* algorithmId = "";
    const char* algorithmVersion = "";
    const char* effectiveConfigDigest = "";
    const char* precisionProfile = "";

    std::size_t delayRamBytes = 0u;
    std::size_t inDiffDelayBytes = 0u;
    std::size_t fdnDelayBytes = 0u;
    std::size_t outDiffDelayBytes = 0u;

    std::size_t instanceStateBytes = 0u;
    std::size_t totalInstanceRamBytes = 0u;
    std::size_t sharedLutRomBytes = 0u;

    std::size_t fdnLineCount = 4u;
    std::size_t inDiffStages = 3u;
    std::size_t outDiffStages = 2u;
    std::size_t activeModulatedLines = 2u;

    bool requiresDynamicAllocation = false;
    bool isRealTimeSafe = true;
};

struct DiagnosticsSnapshot {
    std::uint64_t samplesProcessedTotal = 0u;
    std::uint64_t samplesProcessedSinceReset = 0u;
    std::uint64_t resetCount = 0u;
    std::uint64_t nonFiniteCount = 0u;
    std::uint64_t overflowCount = 0u;
    double peakAbsL = 0.0;
    double peakAbsR = 0.0;
    double fdnStoredEnergy = 0.0;
    double fdnFilterStateEnergy = 0.0;
    double diffuserStoredEnergy = 0.0;
    bool staticModeActive = false;
};

} // namespace candles::signature

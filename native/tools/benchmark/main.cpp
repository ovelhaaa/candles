#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <numeric>
#include <string>
#include <vector>

#include "candles/signature/SignatureSelective.hpp"

using namespace candles::signature;

namespace {

volatile float gSink = 0.0f;

struct BenchResult {
    std::string id;
    std::string profile;
    std::size_t blockSize = 128u;
    bool staticMode = false;
    bool automation = false;
    bool diagnostics = false;
    std::size_t blocksPerIteration = 0u;
    std::size_t iterations = 0u;
    double meanBlockUs = 0.0;
    double medianBlockUs = 0.0;
    double p95BlockUs = 0.0;
    double p99BlockUs = 0.0;
    double maxBlockUs = 0.0;
    double nsPerSample = 0.0;
    double cpuLoadPercent = 0.0;
    double realtimeSpeedFactor = 0.0;
};

template <typename Precision>
BenchResult runCase(
    const std::string& id,
    std::size_t blockSize,
    bool staticMode,
    bool automation,
    bool diagnostics) {
    constexpr double kSr = 48000.0;
    constexpr std::size_t kWarmupBlocks = 400u;
    constexpr std::size_t kBlocksPerIter = 200u;
    constexpr std::size_t kIters = 60u;

    const auto req = SignatureSelective<Precision>::requiredMemory();
    alignas(64) std::vector<std::uint8_t> arena(req.bytes, 0u);

    SignatureSelective<Precision> rev;
    SignatureConfig cfg{};
    cfg.sampleRate = kSr;
    cfg.maxBlockSize = static_cast<std::uint32_t>(blockSize);
    cfg.enableParamSmoothing = automation;
    cfg.enableDiagnostics = diagnostics;
    cfg.staticMode = staticMode;
    rev.prepare(cfg, arena.data(), arena.size());

    std::vector<float> inL(blockSize), inR(blockSize), outL(blockSize), outR(blockSize);
    for (std::size_t i = 0; i < blockSize; ++i) {
        inL[i] = 0.25f * std::sin(0.031f * static_cast<float>(i));
        inR[i] = 0.25f * std::cos(0.047f * static_cast<float>(i));
    }

    // Warm-up
    for (std::size_t b = 0; b < kWarmupBlocks; ++b) {
        rev.processBlock(inL.data(), inR.data(), outL.data(), outR.data(), blockSize);
    }

    std::vector<double> perBlockUs;
    perBlockUs.reserve(kIters);
    float accSink = 0.0f;

    for (std::size_t it = 0; it < kIters; ++it) {
        const auto t0 = std::chrono::steady_clock::now();
        for (std::size_t b = 0; b < kBlocksPerIter; ++b) {
            if (automation && ((b & 7u) == 0u)) {
                SignatureParameters p = defaultMusicalParameters();
                p.decaySec = 1.5 + 3.0 * static_cast<double>(b % 16u) / 15.0;
                p.modRateHz = 0.2 + 0.05 * static_cast<double>(b % 16u);
                rev.setParameters(p);
            }
            rev.processBlock(inL.data(), inR.data(), outL.data(), outR.data(), blockSize);
            accSink += outL[blockSize - 1u] + outR[blockSize - 1u];
        }
        const auto t1 = std::chrono::steady_clock::now();
        const double totalUs = std::chrono::duration<double, std::micro>(t1 - t0).count();
        perBlockUs.push_back(totalUs / static_cast<double>(kBlocksPerIter));
    }
    gSink = accSink;

    std::sort(perBlockUs.begin(), perBlockUs.end());
    auto pct = [&](double p) {
        const std::size_t idx = std::min(perBlockUs.size() - 1u, static_cast<std::size_t>(std::floor(p * static_cast<double>(perBlockUs.size()))));
        return perBlockUs[idx];
    };

    const double meanUs = std::accumulate(perBlockUs.begin(), perBlockUs.end(), 0.0) / static_cast<double>(perBlockUs.size());
    const double blockBudgetUs = (static_cast<double>(blockSize) / kSr) * 1e6;

    BenchResult r{};
    r.id = id;
    r.profile = Precision::kProfileName;
    r.blockSize = blockSize;
    r.staticMode = staticMode;
    r.automation = automation;
    r.diagnostics = diagnostics;
    r.blocksPerIteration = kBlocksPerIter;
    r.iterations = kIters;
    r.meanBlockUs = meanUs;
    r.medianBlockUs = pct(0.50);
    r.p95BlockUs = pct(0.95);
    r.p99BlockUs = pct(0.99);
    r.maxBlockUs = perBlockUs.back();
    r.nsPerSample = (meanUs * 1000.0) / static_cast<double>(blockSize);
    r.cpuLoadPercent = (meanUs / blockBudgetUs) * 100.0;
    r.realtimeSpeedFactor = blockBudgetUs / std::max(1e-9, meanUs);
    return r;
}

} // namespace

int main(int argc, char** argv) {
    std::string reportDir;
    for (int i = 1; i < argc; ++i) {
        if (std::string(argv[i]) == "--report-dir" && i + 1 < argc) {
            reportDir = argv[++i];
        }
    }

    std::vector<BenchResult> results;
    results.push_back(runCase<ReferencePrecision>("ref_modulated_b64", 64u, false, false, false));
    results.push_back(runCase<ReferencePrecision>("ref_modulated_b128", 128u, false, false, false));
    results.push_back(runCase<ReferencePrecision>("ref_modulated_b256", 256u, false, false, false));
    results.push_back(runCase<ReferencePrecision>("ref_static_b128", 128u, true, false, false));
    results.push_back(runCase<ReferencePrecision>("ref_automation_b128", 128u, false, true, false));
    results.push_back(runCase<ReferencePrecision>("ref_diagnostics_on_b128", 128u, false, false, true));

    results.push_back(runCase<EmbeddedFloat32>("f32_modulated_b64", 64u, false, false, false));
    results.push_back(runCase<EmbeddedFloat32>("f32_modulated_b128", 128u, false, false, false));
    results.push_back(runCase<EmbeddedFloat32>("f32_modulated_b256", 256u, false, false, false));
    results.push_back(runCase<EmbeddedFloat32>("f32_static_b128", 128u, true, false, false));
    results.push_back(runCase<EmbeddedFloat32>("f32_automation_b128", 128u, false, true, false));

    std::cout << "\n=== Signature Selective C++17 Native Benchmarks (48 kHz) ===\n";
    for (const auto& r : results) {
        std::cout << "  " << std::setw(26) << std::left << r.id
                  << " mean=" << std::fixed << std::setprecision(2) << std::setw(6) << r.meanBlockUs << "us"
                  << " p95=" << std::setw(6) << r.p95BlockUs << "us"
                  << " ns/smp=" << std::setw(6) << r.nsPerSample
                  << " load=" << std::setprecision(3) << r.cpuLoadPercent << "%"
                  << " (" << std::setprecision(1) << r.realtimeSpeedFactor << "x RT)\n";
    }

    if (!reportDir.empty()) {
        std::ofstream f(reportDir + "/cpp_1_benchmarks.json");
        f << std::fixed << std::setprecision(4);
        f << "{\n";
        f << "  \"schemaVersion\": \"candles-cpp1-benchmarks-v1.0.0\",\n";
        f << "  \"sampleRate\": 48000,\n";
        f << "  \"compilerFlags\": \"-std=c++17 -O3 -DNDEBUG -fno-fast-math -ffp-contract=off\",\n";
        f << "  \"cases\": [\n";
        for (std::size_t i = 0; i < results.size(); ++i) {
            const auto& r = results[i];
            f << "    {\n";
            f << "      \"id\": \"" << r.id << "\",\n";
            f << "      \"profile\": \"" << r.profile << "\",\n";
            f << "      \"blockSize\": " << r.blockSize << ",\n";
            f << "      \"staticMode\": " << (r.staticMode ? "true" : "false") << ",\n";
            f << "      \"automation\": " << (r.automation ? "true" : "false") << ",\n";
            f << "      \"diagnostics\": " << (r.diagnostics ? "true" : "false") << ",\n";
            f << "      \"meanBlockUs\": " << r.meanBlockUs << ",\n";
            f << "      \"medianBlockUs\": " << r.medianBlockUs << ",\n";
            f << "      \"p95BlockUs\": " << r.p95BlockUs << ",\n";
            f << "      \"p99BlockUs\": " << r.p99BlockUs << ",\n";
            f << "      \"maxBlockUs\": " << r.maxBlockUs << ",\n";
            f << "      \"nsPerSample\": " << r.nsPerSample << ",\n";
            f << "      \"cpuLoadPercent\": " << r.cpuLoadPercent << ",\n";
            f << "      \"realtimeSpeedFactor\": " << r.realtimeSpeedFactor << "\n";
            f << "    }" << (i + 1 < results.size() ? "," : "") << "\n";
        }
        f << "  ]\n}\n";
    }

    return 0;
}

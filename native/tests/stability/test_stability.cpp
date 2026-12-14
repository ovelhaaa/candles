#include <algorithm>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

#include "candles/signature/SignatureSelective.hpp"

using namespace candles::signature;

namespace {

struct XorShift32 {
    std::uint32_t state = 0x12345678u;
    float nextBipolar() noexcept {
        std::uint32_t x = state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        state = x;
        return (static_cast<float>(x) / 2147483648.0f) - 1.0f;
    }
};

struct ScenarioResult {
    std::string id;
    std::string profile;
    double durationSec = 0.0;
    std::uint64_t totalSamples = 0u;
    bool limiterEnabled = false;
    double peakAbsL = 0.0;
    double peakAbsR = 0.0;
    double rmsDbL = -160.0;
    double rmsDbR = -160.0;
    double finalFdnEnergy = 0.0;
    double maxBlockStepDelta = 0.0;
    std::uint64_t nonFiniteCount = 0u;
    std::uint64_t overflowCount = 0u;
    bool pass = false;
    std::string detail;
};

template <typename Precision, typename InputGen, typename BlockHook>
ScenarioResult runScenario(
    const std::string& id,
    double durationSec,
    bool enableSmoothing,
    const SignatureParameters& initParams,
    InputGen&& inputGen,
    BlockHook&& blockHook,
    double maxAllowedPeak,
    double maxAllowedFinalEnergy = 1e9) {
    constexpr double kSr = 48000.0;
    constexpr std::size_t kBlock = 128u;
    const std::uint64_t totalSamples = static_cast<std::uint64_t>(std::llround(durationSec * kSr));

    const auto req = SignatureSelective<Precision>::requiredMemory();
    alignas(64) std::vector<std::uint8_t> arena(req.bytes, 0u);

    SignatureSelective<Precision> rev;
    SignatureConfig cfg{};
    cfg.sampleRate = kSr;
    cfg.maxBlockSize = kBlock;
    cfg.enableParamSmoothing = enableSmoothing;
    cfg.enableDiagnostics = true;
    cfg.enableOverflowGuard = true;
    rev.prepare(cfg, arena.data(), arena.size());
    rev.setParameters(initParams);

    std::vector<float> inL(kBlock), inR(kBlock), outL(kBlock), outR(kBlock);
    double sumSqL = 0.0, sumSqR = 0.0;
    double peakL = 0.0, peakR = 0.0;
    double maxStep = 0.0;
    float prevL = 0.0f, prevR = 0.0f;
    std::uint64_t outNonFinite = 0u;

    std::uint64_t pos = 0u;
    while (pos < totalSamples) {
        const std::size_t n = static_cast<std::size_t>(std::min<std::uint64_t>(kBlock, totalSamples - pos));
        blockHook(rev, pos);
        for (std::size_t i = 0; i < n; ++i) {
            inputGen(pos + i, inL[i], inR[i]);
        }
        rev.processBlock(inL.data(), inR.data(), outL.data(), outR.data(), n);
        for (std::size_t i = 0; i < n; ++i) {
            const float yL = outL[i];
            const float yR = outR[i];
            if (!std::isfinite(yL) || !std::isfinite(yR)) {
                ++outNonFinite;
            } else {
                const double aL = std::abs(static_cast<double>(yL));
                const double aR = std::abs(static_cast<double>(yR));
                if (aL > peakL) peakL = aL;
                if (aR > peakR) peakR = aR;
                sumSqL += static_cast<double>(yL) * static_cast<double>(yL);
                sumSqR += static_cast<double>(yR) * static_cast<double>(yR);
                if (pos + i > 0u) {
                    maxStep = std::max(maxStep, static_cast<double>(std::abs(yL - prevL)));
                    maxStep = std::max(maxStep, static_cast<double>(std::abs(yR - prevR)));
                }
                prevL = yL;
                prevR = yR;
            }
        }
        pos += n;
    }

    const auto diag = rev.diagnostics();
    ScenarioResult r{};
    r.id = id;
    r.profile = Precision::kProfileName;
    r.durationSec = durationSec;
    r.totalSamples = totalSamples;
    r.limiterEnabled = false;
    r.peakAbsL = peakL;
    r.peakAbsR = peakR;
    const double rmsL = std::sqrt(sumSqL / static_cast<double>(totalSamples));
    const double rmsR = std::sqrt(sumSqR / static_cast<double>(totalSamples));
    r.rmsDbL = (rmsL > 1e-12) ? (20.0 * std::log10(rmsL)) : -240.0;
    r.rmsDbR = (rmsR > 1e-12) ? (20.0 * std::log10(rmsR)) : -240.0;
    r.finalFdnEnergy = diag.fdnStoredEnergy;
    r.maxBlockStepDelta = maxStep;
    r.nonFiniteCount = diag.nonFiniteCount + outNonFinite;
    r.overflowCount = diag.overflowCount;

    const bool bounded = (peakL <= maxAllowedPeak) && (peakR <= maxAllowedPeak) && (r.finalFdnEnergy <= maxAllowedFinalEnergy);
    r.pass = (r.nonFiniteCount == 0u) && (r.overflowCount == 0u) && bounded;

    std::ostringstream oss;
    oss << std::fixed << std::setprecision(6)
        << "peak=(" << peakL << "," << peakR << ") finalE=" << std::scientific << std::setprecision(3) << r.finalFdnEnergy
        << " nonFinite=" << r.nonFiniteCount << " overflow=" << r.overflowCount;
    r.detail = oss.str();
    return r;
}

template <typename Precision>
void runAllForProfile(std::vector<ScenarioResult>& out, bool fastSanitizerMode) {
    const double scale = fastSanitizerMode ? 0.25 : 1.0; // Keep full 60s in Release/Debug; 15s cap under ASan if requested
    auto noopHook = [](SignatureSelective<Precision>&, std::uint64_t) {};

    // S01: 5s Silence
    out.push_back(runScenario<Precision>(
        "S01_silence_5s", 5.0 * scale, false, defaultMusicalParameters(),
        [](std::uint64_t, float& l, float& r) { l = 0.0f; r = 0.0f; },
        noopHook, 0.0, 0.0));

    // S02: 15s Unit Impulse (verifies natural decay towards zero)
    out.push_back(runScenario<Precision>(
        "S02_impulse_decay_15s", 15.0 * scale, false, defaultMusicalParameters(),
        [](std::uint64_t n, float& l, float& r) { l = (n == 0u) ? 1.0f : 0.0f; r = (n == 0u) ? 1.0f : 0.0f; },
        noopHook, 2.0, fastSanitizerMode ? 1e-1 : 1e-6));

    // S03: 30s Continuous Noise (-12 dBFS)
    XorShift32 rng3{103u};
    out.push_back(runScenario<Precision>(
        "S03_continuous_noise_30s", 30.0 * scale, false, defaultMusicalParameters(),
        [&](std::uint64_t, float& l, float& r) { l = 0.25f * rng3.nextBipolar(); r = 0.25f * rng3.nextBipolar(); },
        noopHook, 8.0));

    // S04: 30s High-level Sine Burst + Tail
    out.push_back(runScenario<Precision>(
        "S04_sine_burst_30s", 30.0 * scale, false, defaultMusicalParameters(),
        [](std::uint64_t n, float& l, float& r) {
            if (n < 48000u * 3u) {
                const float s = 0.5f * std::sin(2.0f * 3.14159265f * 440.0f * static_cast<float>(n) / 48000.0f);
                l = s; r = s * 0.8f;
            } else { l = 0.0f; r = 0.0f; }
        },
        noopHook, 12.0));

    // S05: 60s Long-Run Broadband Excitation (Limiter OFF)
    XorShift32 rng5{105u};
    out.push_back(runScenario<Precision>(
        "S05_long_run_broadband_60s", 60.0 * scale, false, defaultMusicalParameters(),
        [&](std::uint64_t, float& l, float& r) { l = 0.2f * rng5.nextBipolar(); r = 0.2f * rng5.nextBipolar(); },
        noopHook, 8.0));

    // S06: 15s Max Qualified Decay Envelope (8.0s, damping=0, bass=1.35, modAmount=1.0, modRate=2.0Hz)
    SignatureParameters pMax = defaultMusicalParameters();
    pMax.decaySec = 8.0;
    pMax.damping = 0.0;
    pMax.bassDecay = 1.35;
    pMax.modAmount = 1.0;
    pMax.modRateHz = 2.0;
    XorShift32 rng6{106u};
    out.push_back(runScenario<Precision>(
        "S06_max_qualified_envelope_15s", 15.0 * scale, false, pMax,
        [&](std::uint64_t n, float& l, float& r) {
            const float g = (n < 48000u * 5u) ? 0.15f : 0.0f;
            l = g * rng6.nextBipolar(); r = g * rng6.nextBipolar();
        },
        noopHook, 15.0));

    // S07: 15s Min Qualified Decay Envelope (0.35s, damping=1.0, bass=0.5, modAmount=0)
    SignatureParameters pMin = defaultMusicalParameters();
    pMin.decaySec = 0.35;
    pMin.damping = 1.0;
    pMin.bassDecay = 0.5;
    pMin.modAmount = 0.0;
    XorShift32 rng7{107u};
    out.push_back(runScenario<Precision>(
        "S07_min_qualified_envelope_15s", 15.0 * scale, false, pMin,
        [&](std::uint64_t, float& l, float& r) { l = 0.25f * rng7.nextBipolar(); r = 0.25f * rng7.nextBipolar(); },
        noopHook, 5.0));

    // S08: 15s Continuous Smooth Automation (all musical controls sweeping every 128-sample block)
    XorShift32 rng8{108u};
    out.push_back(runScenario<Precision>(
        "S08_smooth_automation_15s", 15.0 * scale, true, defaultMusicalParameters(),
        [&](std::uint64_t, float& l, float& r) { l = 0.18f * rng8.nextBipolar(); r = 0.18f * rng8.nextBipolar(); },
        [](SignatureSelective<Precision>& rev, std::uint64_t pos) {
            const double t = static_cast<double>(pos) / 48000.0;
            SignatureParameters p = defaultMusicalParameters();
            p.decaySec = 0.35 + 7.65 * (0.5 + 0.5 * std::sin(2.0 * 3.14159265 * 0.23 * t));
            p.damping = 0.5 + 0.5 * std::cos(2.0 * 3.14159265 * 0.31 * t);
            p.bassDecay = 0.5 + 0.85 * (0.5 + 0.5 * std::sin(2.0 * 3.14159265 * 0.17 * t));
            p.modAmount = 0.5 + 0.5 * std::sin(2.0 * 3.14159265 * 0.41 * t);
            p.modRateHz = 0.05 + 1.95 * (0.5 + 0.5 * std::cos(2.0 * 3.14159265 * 0.29 * t));
            p.mix = 0.25 + 0.75 * (0.5 + 0.5 * std::sin(2.0 * 3.14159265 * 0.19 * t));
            rev.setParameters(p);
        },
        15.0));

    // S09: 15s Worst-Case Step-Jump Automation (smoothing OFF)
    XorShift32 rng9{109u};
    out.push_back(runScenario<Precision>(
        "S09_step_jump_automation_15s", 15.0 * scale, false, defaultMusicalParameters(),
        [&](std::uint64_t, float& l, float& r) { l = 0.18f * rng9.nextBipolar(); r = 0.18f * rng9.nextBipolar(); },
        [](SignatureSelective<Precision>& rev, std::uint64_t pos) {
            if ((pos % 4096u) == 0u) {
                const bool hi = ((pos / 4096u) % 2u) == 0u;
                SignatureParameters p = defaultMusicalParameters();
                p.decaySec = hi ? 8.0 : 0.35;
                p.damping = hi ? 0.05 : 0.95;
                p.bassDecay = hi ? 1.35 : 0.5;
                p.modAmount = hi ? 1.0 : 0.0;
                p.modRateHz = hi ? 2.0 : 0.05;
                rev.setParameters(p);
            }
        },
        15.0));

    // S10: 15s Mid-Stream Resets + Repeated Freeze Rejections
    XorShift32 rng10{110u};
    out.push_back(runScenario<Precision>(
        "S10_resets_and_freeze_reject_15s", 15.0 * scale, true, defaultMusicalParameters(),
        [&](std::uint64_t, float& l, float& r) { l = 0.2f * rng10.nextBipolar(); r = 0.2f * rng10.nextBipolar(); },
        [](SignatureSelective<Precision>& rev, std::uint64_t pos) {
            if (pos > 0u && (pos % 96000u) == 0u) {
                rev.reset();
            }
            if ((pos % 16384u) == 0u) {
                SignatureParameters frz = defaultMusicalParameters();
                frz.freeze = true;
                (void)rev.setParameters(frz);
            }
        },
        8.0));

    // S11: 15s Subnormal / Denormal Decay Tail Stress
    out.push_back(runScenario<Precision>(
        "S11_subnormal_tail_15s", 15.0 * scale, false, defaultMusicalParameters(),
        [](std::uint64_t n, float& l, float& r) {
            if (n < 128u) { l = 1e-20f; r = -1e-20f; }
            else { l = 0.0f; r = 0.0f; }
        },
        noopHook, 1e-18));
}

} // namespace

int main(int argc, char** argv) {
    std::string reportDir;
    bool fastSanitizer = false;
    for (int i = 1; i < argc; ++i) {
        const std::string arg = argv[i];
        if (arg == "--report-dir" && i + 1 < argc) {
            reportDir = argv[++i];
        } else if (arg == "--fast") {
            fastSanitizer = true;
        }
    }

    std::vector<ScenarioResult> results;
    runAllForProfile<ReferencePrecision>(results, fastSanitizer);
    runAllForProfile<EmbeddedFloat32>(results, fastSanitizer);

    int passed = 0;
    for (const auto& r : results) {
        if (r.pass) ++passed;
        std::cout << (r.pass ? "[PASS] " : "[FAIL] ") << r.profile << "::" << r.id
                  << " (" << r.durationSec << "s, limiter=OFF) — " << r.detail << "\n";
    }
    const int total = static_cast<int>(results.size());
    const bool allPass = (passed == total);
    std::cout << "\n[STABILITY] Summary: " << passed << "/" << total << " passed (" << (allPass ? "PASS" : "FAIL") << ")\n";

    if (!reportDir.empty()) {
        std::ofstream f(reportDir + "/cpp_1_stability.json");
        f << std::setprecision(9);
        f << "{\n";
        f << "  \"schemaVersion\": \"candles-cpp1-stability-v1.0.0\",\n";
        f << "  \"status\": \"" << (allPass ? "PASS" : "FAIL") << "\",\n";
        f << "  \"limiterEnabled\": false,\n";
        f << "  \"passed\": " << passed << ",\n";
        f << "  \"total\": " << total << ",\n";
        f << "  \"scenarios\": [\n";
        for (std::size_t i = 0; i < results.size(); ++i) {
            const auto& r = results[i];
            f << "    {\n";
            f << "      \"id\": \"" << r.id << "\",\n";
            f << "      \"profile\": \"" << r.profile << "\",\n";
            f << "      \"durationSec\": " << r.durationSec << ",\n";
            f << "      \"totalSamples\": " << r.totalSamples << ",\n";
            f << "      \"limiterEnabled\": false,\n";
            f << "      \"peakAbsL\": " << r.peakAbsL << ",\n";
            f << "      \"peakAbsR\": " << r.peakAbsR << ",\n";
            f << "      \"rmsDbL\": " << r.rmsDbL << ",\n";
            f << "      \"rmsDbR\": " << r.rmsDbR << ",\n";
            f << "      \"finalFdnEnergy\": " << r.finalFdnEnergy << ",\n";
            f << "      \"maxStepDelta\": " << r.maxBlockStepDelta << ",\n";
            f << "      \"nonFiniteCount\": " << r.nonFiniteCount << ",\n";
            f << "      \"overflowCount\": " << r.overflowCount << ",\n";
            f << "      \"pass\": " << (r.pass ? "true" : "false") << "\n";
            f << "    }" << (i + 1 < results.size() ? "," : "") << "\n";
        }
        f << "  ]\n}\n";
    }

    return allPass ? 0 : 1;
}

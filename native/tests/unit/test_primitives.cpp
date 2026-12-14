#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <sstream>
#include <string>
#include <vector>

#include "candles/signature/SignatureSelective.hpp"

using namespace candles::signature;
using namespace candles::dsp;

namespace {

struct TestCaseResult {
    std::string id;
    std::string group;
    bool pass = false;
    std::string detail;
};

std::vector<TestCaseResult> gResults;

void record(const std::string& id, const std::string& group, bool pass, const std::string& detail) {
    gResults.push_back({id, group, pass, detail});
    std::cout << (pass ? "[PASS] " : "[FAIL] ") << group << "::" << id << " — " << detail << "\n";
}

std::string jsonEscape(const std::string& s) {
    std::ostringstream oss;
    for (char c : s) {
        if (c == '\\') oss << "\\\\";
        else if (c == '"') oss << "\\\"";
        else if (c == '\n') oss << "\\n";
        else oss << c;
    }
    return oss.str();
}

void testRingBuffer() {
    std::array<float, 16> storage{};
    RingBufferF32 rb;
    rb.attach(storage.data(), 16u);
    rb.reset();

    bool ok = true;
    for (int n = 0; n < 100; ++n) {
        const float expected = (n >= 7) ? static_cast<float>(n - 7) : 0.0f;
        const float actual = rb.readInt(7u);
        if (actual != expected) {
            ok = false;
        }
        rb.writeAndAdvance(static_cast<float>(n));
    }
    record("ring_buffer_exact_delay", "primitives", ok, "Exact 7-sample integer delay over 100 wraps");
}

void testDiffuserBankEnergy() {
    using Cfg = generated::SignatureSelectiveV1Config;
    std::vector<float> bufL(Cfg::kInDiffCapacityPerChannel, 0.0f);
    std::vector<float> bufR(Cfg::kInDiffCapacityPerChannel, 0.0f);
    StereoDiffuserBank<3, double> bank;
    bank.configure(bufL.data(), bufR.data(), Cfg::kInDiffStageOffsets, Cfg::kInDiffDelaysL, Cfg::kInDiffDelaysR, Cfg::kInDiffStageGains);
    bank.reset();

    double energyL = 0.0;
    double energyR = 0.0;
    for (int n = 0; n < 48000; ++n) {
        const double inL = (n == 0) ? 1.0 : 0.0;
        const double inR = (n == 0) ? 1.0 : 0.0;
        double oL = 0.0, oR = 0.0;
        bank.processSample(inL, inR, oL, oR);
        energyL += oL * oL;
        energyR += oR * oR;
    }
    const double errL = std::abs(energyL - 1.0);
    const double errR = std::abs(energyR - 1.0);
    const bool ok = (errL < 1e-5) && (errR < 1e-5);
    std::ostringstream oss;
    oss << std::setprecision(9) << "energyL=" << energyL << " energyR=" << energyR << " maxErr=" << std::max(errL, errR);
    record("allpass_diffuser_unit_energy", "primitives", ok, oss.str());
}

void testCatmullRomCubic() {
    std::array<float, 32> buf{};
    // Fill with quadratic polynomial f(t) = 0.01*t^2 - 0.1*t + 1.0
    // At writePtr = 20, sample at delay d corresponds to t = 20 - d.
    for (std::uint32_t i = 0; i < 32; ++i) {
        const double t = static_cast<double>(i);
        buf[i] = static_cast<float>(0.01 * t * t - 0.1 * t + 1.0);
    }

    // Integer read exactness
    const double exactInt = readDelayCubic<double>(buf.data(), 32u, 20u, 5.0);
    const double errInt = std::abs(exactInt - static_cast<double>(buf[15]));

    // Midpoint polynomial accuracy (Catmull-Rom reproduces quadratics exactly!)
    const double d = 5.37;
    const double tEval = 20.0 - d;
    const double expected = 0.01 * tEval * tEval - 0.1 * tEval + 1.0;
    const double actual = readDelayCubic<double>(buf.data(), 32u, 20u, d);
    const double errPoly = std::abs(actual - expected);

    // Wrap-around check (writePtr = 2, delay = 5.5 -> wraps across 0/31)
    const double wrapRead = readDelayCubic<double>(buf.data(), 32u, 2u, 5.5);
    const bool ok = (errInt == 0.0) && (errPoly < 1e-5) && std::isfinite(wrapRead);
    std::ostringstream oss;
    oss << "errInt=" << errInt << " errQuad=" << errPoly << " wrapFinite=" << (std::isfinite(wrapRead) ? "true" : "false");
    record("catmull_rom_cubic_exactness", "primitives", ok, oss.str());
}

void testFirstOrderShelfResponse() {
    const double sr = 48000.0;
    const double gDc = 0.96;
    const double gNyq = 0.80;
    const double fc = 3000.0;
    const auto c = designFirstOrderShelf<double>(gDc, gNyq, fc, sr);

    auto magAtHz = [&](double hz) {
        const double w = 2.0 * kPi * hz / sr;
        const double cw = std::cos(w);
        const double sw = std::sin(w);
        // H(e^jw) = (b0 + b1*e^-jw) / (1 + a1*e^-jw)
        const double numRe = c.b0 + c.b1 * cw;
        const double numIm = -c.b1 * sw;
        const double denRe = 1.0 + c.a1 * cw;
        const double denIm = -c.a1 * sw;
        return std::hypot(numRe, numIm) / std::hypot(denRe, denIm);
    };

    const double errDc = std::abs(magAtHz(0.0) - gDc);
    const double errNyq = std::abs(magAtHz(sr * 0.5) - gNyq);
    const double errFc = std::abs(magAtHz(fc) - std::sqrt(gDc * gNyq));
    const bool poleStable = std::abs(c.a1) < 1.0;

    // Also verify match against frozen effective-config.json initial sec1/sec2 (rounded to 12 decimals in JSON)
    using Cfg = generated::SignatureSelectiveV1Config;
    double maxFrozenDiff = 0.0;
    for (std::size_t i = 0u; i < 4u; ++i) {
        SosCoeffs<double> s1{}, s2{};
        designThreeBandFirstOrderCascade<double>(
            Cfg::kFdnNominalDelays[i], Cfg::kSampleRate,
            Cfg::kDefaultRt60Sec, Cfg::kDefaultLfDecayRatio, Cfg::kDefaultHfDecayRatio,
            Cfg::kLfCrossoverHz, Cfg::kHfCrossoverHz, s1, s2);
        maxFrozenDiff = std::max(maxFrozenDiff, std::abs(s1.b0 - Cfg::kInitialSec1[i].b0));
        maxFrozenDiff = std::max(maxFrozenDiff, std::abs(s1.b1 - Cfg::kInitialSec1[i].b1));
        maxFrozenDiff = std::max(maxFrozenDiff, std::abs(s1.a1 - Cfg::kInitialSec1[i].a1));
        maxFrozenDiff = std::max(maxFrozenDiff, std::abs(s2.b0 - Cfg::kInitialSec2[i].b0));
        maxFrozenDiff = std::max(maxFrozenDiff, std::abs(s2.b1 - Cfg::kInitialSec2[i].b1));
        maxFrozenDiff = std::max(maxFrozenDiff, std::abs(s2.a1 - Cfg::kInitialSec2[i].a1));
    }

    const bool ok = poleStable && errDc < 1e-12 && errNyq < 1e-12 && errFc < 1e-12 && maxFrozenDiff < 1e-11;
    std::ostringstream oss;
    oss << "errDc=" << errDc << " errNyq=" << errNyq << " errFc=" << errFc << " maxFrozenCoeffDiff=" << maxFrozenDiff;
    record("first_order_shelf_and_frozen_coeffs", "primitives", ok, oss.str());
}

void testHadamardOrthogonality() {
    const std::array<double, 4> x = {0.73, -1.21, 0.44, 0.91};
    std::array<double, 4> y{};
    std::array<double, 4> z{};
    applyHadamard4<double>(x, y);
    applyHadamard4<double>(y, z);

    double normX = 0.0, normY = 0.0, invErr = 0.0;
    for (std::size_t i = 0; i < 4; ++i) {
        normX += x[i] * x[i];
        normY += y[i] * y[i];
        invErr = std::max(invErr, std::abs(z[i] - x[i]));
    }
    const double normErr = std::abs(normY - normX);
    const bool ok = normErr < 1e-14 && invErr < 1e-14;
    std::ostringstream oss;
    oss << "normErr=" << normErr << " involutionErr=" << invErr;
    record("hadamard4_orthonormal_involution", "primitives", ok, oss.str());
}

void testSineLutOscillator() {
    using Cfg = generated::SignatureSelectiveV1Config;
    SineLutOscillator<double, double> osc;
    osc.configure(Cfg::kSineLutF64.data(), 0.75, 0.489492 / 48000.0);

    const double q0 = osc.tick();
    const double p1 = osc.phase();
    const double errQ0 = std::abs(q0 - (-1.0));
    const double errP1 = std::abs(p1 - (0.75 + 0.489492 / 48000.0));

    // Rate update must NOT reset phase
    osc.setPhaseInc(1.25 / 48000.0);
    const double pAfterRateUpdate = osc.phase();
    const bool phaseContinuous = (pAfterRateUpdate == p1);

    // Advance past 1.0 wrap
    double maxSinErr = 0.0;
    for (int i = 0; i < 20000; ++i) {
        const double pBefore = osc.phase();
        const double v = osc.tick();
        const double ref = std::sin(2.0 * kPi * pBefore);
        maxSinErr = std::max(maxSinErr, std::abs(v - ref));
    }
    const bool ok = (errQ0 < 1e-15) && (errP1 < 1e-15) && phaseContinuous && (maxSinErr < 1e-6);
    std::ostringstream oss;
    oss << "errQ0=" << errQ0 << " phaseContinuous=" << (phaseContinuous ? "true" : "false") << " maxSinErr=" << maxSinErr;
    record("sine_lut_read_before_advance_and_continuity", "primitives", ok, oss.str());
}

void testPrepareValidation() {
    SignatureSelectiveReference rev;
    const auto req = SignatureSelectiveReference::requiredMemory();
    alignas(64) std::vector<std::uint8_t> mem(req.bytes, 0u);

    SignatureConfig cfg{};
    bool ok = true;
    ok &= (rev.prepare(cfg, nullptr, req.bytes) == PrepareStatus::NullMemory);
    ok &= (rev.prepare(cfg, mem.data(), req.bytes - 1u) == PrepareStatus::InsufficientMemory);
    ok &= (rev.prepare(cfg, mem.data() + 1u, req.bytes - 1u) == PrepareStatus::InsufficientMemory);
    std::vector<std::uint8_t> extra(req.bytes + 8u, 0u);
    ok &= (rev.prepare(cfg, extra.data() + 1u, req.bytes) == PrepareStatus::MisalignedMemory);

    SignatureConfig badSr = cfg;
    badSr.sampleRate = 44100.0;
    ok &= (rev.prepare(badSr, mem.data(), req.bytes) == PrepareStatus::UnsupportedSampleRate);
    badSr.sampleRate = 0.0;
    ok &= (rev.prepare(badSr, mem.data(), req.bytes) == PrepareStatus::InvalidSampleRate);

    SignatureConfig badBlk = cfg;
    badBlk.maxBlockSize = 0u;
    ok &= (rev.prepare(badBlk, mem.data(), req.bytes) == PrepareStatus::InvalidBlockSize);

    ok &= (rev.prepare(cfg, mem.data(), req.bytes) == PrepareStatus::Ok);
    ok &= rev.isPrepared();
    record("prepare_validation_guards", "core_api", ok, "All invalid prepare() contracts cleanly rejected; valid arena accepted");
}

template <typename Precision>
void testBlockSizeInvarianceAndReset(const std::string& tag) {
    const auto req = SignatureSelective<Precision>::requiredMemory();
    alignas(64) std::vector<std::uint8_t> memRef(req.bytes);
    alignas(64) std::vector<std::uint8_t> memTest(req.bytes);

    constexpr std::size_t N = 4096u;
    std::vector<float> inL(N, 0.0f), inR(N, 0.0f);
    inL[0] = 1.0f;
    inR[0] = 0.5f;
    for (std::size_t n = 100; n < 300; ++n) {
        inL[n] = 0.25f * std::sin(0.05f * static_cast<float>(n));
        inR[n] = -0.2f * std::cos(0.037f * static_cast<float>(n));
    }

    SignatureSelective<Precision> ref;
    SignatureConfig cfg{};
    ref.prepare(cfg, memRef.data(), memRef.size());
    std::vector<float> refL(N), refR(N);
    for (std::size_t n = 0; n < N; ++n) {
        ref.processSample(inL[n], inR[n], refL[n], refR[n]);
    }

    const std::array<std::size_t, 7> blockSizes = {1u, 16u, 32u, 64u, 128u, 256u, 512u};
    bool blockBitExact = true;
    for (std::size_t bs : blockSizes) {
        SignatureSelective<Precision> dut;
        dut.prepare(cfg, memTest.data(), memTest.size());
        std::vector<float> outL(N), outR(N);
        std::size_t pos = 0;
        while (pos < N) {
            const std::size_t chunk = std::min(bs, N - pos);
            dut.processBlock(inL.data() + pos, inR.data() + pos, outL.data() + pos, outR.data() + pos, chunk);
            pos += chunk;
        }
        for (std::size_t n = 0; n < N; ++n) {
            if (outL[n] != refL[n] || outR[n] != refR[n]) {
                blockBitExact = false;
            }
        }
    }

    // Reset reproducibility after dirty processing
    SignatureSelective<Precision> resetDut;
    resetDut.prepare(cfg, memTest.data(), memTest.size());
    std::vector<float> scratchL(N), scratchR(N), afterL(N), afterR(N);
    resetDut.processBlock(inL.data(), inR.data(), scratchL.data(), scratchR.data(), N);
    resetDut.reset();
    resetDut.processBlock(inL.data(), inR.data(), afterL.data(), afterR.data(), N);

    bool resetBitExact = true;
    for (std::size_t n = 0; n < N; ++n) {
        if (afterL[n] != refL[n] || afterR[n] != refR[n]) {
            resetBitExact = false;
        }
    }

    record("block_size_invariance_" + tag, "core_api", blockBitExact, "Bit-exact across block sizes 1,16,32,64,128,256,512");
    record("reset_reproducibility_" + tag, "core_api", resetBitExact, "Bit-exact state & phase restoration after reset()");
}

struct ParamQualSummary {
    bool defaultRoundTripExact = false;
    bool clampingValid = false;
    bool nanRejectionPreservesState = false;
    bool freezeRejectionPreservesState = false;
    bool smoothTransitionClickFree = false;
    double smoothMaxStepDelta = 0.0;
};

ParamQualSummary testParameterContract() {
    ParamQualSummary sum{};
    const auto req = SignatureSelectiveReference::requiredMemory();
    alignas(64) std::vector<std::uint8_t> memA(req.bytes);
    alignas(64) std::vector<std::uint8_t> memB(req.bytes);

    SignatureSelectiveReference revA, revB;
    SignatureConfig cfg{};
    revA.prepare(cfg, memA.data(), memA.size());
    revB.prepare(cfg, memB.data(), memB.size());

    // 1. Default musical parameters MUST reproduce exact frozen effective-config.json internal state
    const SignatureParameters def = defaultMusicalParameters();
    const auto mapped = mapMusicalToInternal(def, MixLaw::Linear);
    const bool exactInternal =
        mapped.status == UpdateStatus::Ok &&
        std::abs(mapped.internal.rt60Sec - 2.8) < 1e-15 &&
        std::abs(mapped.internal.hfDecayRatio - 0.48) < 1e-15 &&
        std::abs(mapped.internal.lfDecayRatio - 1.05) < 1e-15 &&
        std::abs(mapped.internal.modDepthMs - 0.45) < 1e-15 &&
        std::abs(mapped.internal.modRateHz - 0.42) < 1e-15 &&
        std::abs(mapped.internal.dryMix - 0.0) < 1e-15 &&
        std::abs(mapped.internal.wetMix - 1.0) < 1e-15;

    // Verify calling setParameters(defaultMusicalParameters()) produces bit-exact output vs untouched instance
    const UpdateStatus defStatus = revA.setParameters(def);
    bool defBitExact = (defStatus == UpdateStatus::Ok);
    for (int n = 0; n < 2048; ++n) {
        const float x = (n == 0) ? 1.0f : 0.0f;
        float aL = 0, aR = 0, bL = 0, bR = 0;
        revA.processSample(x, x, aL, aR);
        revB.processSample(x, x, bL, bR);
        if (aL != bL || aR != bR) defBitExact = false;
    }
    sum.defaultRoundTripExact = exactInternal && defBitExact;
    record("default_musical_to_frozen_exact", "parameters", sum.defaultRoundTripExact,
        "defaultMusicalParameters() -> exact rt60=2.8, hf=0.48, lf=1.05, depth=0.45ms, rate=0.42Hz, bit-exact audio");

    // 2. Clamping verification (including qualified decay ceiling 8.0 s)
    SignatureParameters oob = def;
    oob.decaySec = 12.0; // Exceeds qualified 8.0s ceiling
    oob.damping = 1.5;
    oob.bassDecay = 0.1;
    oob.modAmount = 2.0;
    oob.modRateHz = 5.0;
    oob.mix = -0.2;
    const UpdateStatus clampSt = revA.setParameters(oob);
    const auto eff = revA.musicalParameters();
    sum.clampingValid =
        (clampSt == UpdateStatus::Clamped) &&
        eff.decaySec == 8.0 &&
        eff.damping == 1.0 &&
        eff.bassDecay == 0.5 &&
        eff.modAmount == 1.0 &&
        eff.modRateHz == 2.0 &&
        eff.mix == 0.0;
    record("musical_parameter_clamping", "parameters", sum.clampingValid,
        "Out-of-range values clamped to qualified envelope [0.35..8.0s], damping [0..1], bass [0.5..1.35], modRate [0.05..2.0Hz]");

    // 3. NaN/Inf rejection preserves prior state atomically
    const auto beforeNan = revA.internalParameters();
    SignatureParameters bad = def;
    bad.decaySec = std::numeric_limits<double>::quiet_NaN();
    const UpdateStatus nanSt = revA.setParameters(bad);
    const auto afterNan = revA.internalParameters();
    sum.nanRejectionPreservesState =
        (nanSt == UpdateStatus::Invalid) &&
        (beforeNan.rt60Sec == afterNan.rt60Sec) &&
        (beforeNan.hfDecayRatio == afterNan.hfDecayRatio);
    record("nan_rejection_preserves_state", "parameters", sum.nanRejectionPreservesState,
        "NaN parameter returns INVALID without mutating prior DSP state");

    // 4. Freeze rejection returns UNSUPPORTED and preserves prior state & audio bit-exact
    revA.reset();
    revB.reset();
    revA.setParameters(def);
    revB.setParameters(def);
    for (int n = 0; n < 1024; ++n) {
        const float x = (n == 0) ? 1.0f : 0.0f;
        float aL = 0, aR = 0, bL = 0, bR = 0;
        revA.processSample(x, x, aL, aR);
        revB.processSample(x, x, bL, bR);
    }
    SignatureParameters frz = def;
    frz.decaySec = 5.5; // Should NOT be applied because freeze=true rejects atomically
    frz.freeze = true;
    const UpdateStatus frzMusical = revA.setParameters(frz);
    const UpdateStatus frzRaw = revA.setRawParameter(RawParameterId::Freeze, 1.0);
    bool freezeStateUntouched = (frzMusical == UpdateStatus::Unsupported) && (frzRaw == UpdateStatus::Unsupported);
    for (int n = 0; n < 2048; ++n) {
        float aL = 0, aR = 0, bL = 0, bR = 0;
        revA.processSample(0.0f, 0.0f, aL, aR);
        revB.processSample(0.0f, 0.0f, bL, bR);
        if (aL != bL || aR != bR) freezeStateUntouched = false;
    }
    sum.freezeRejectionPreservesState = freezeStateUntouched;
    record("freeze_unsupported_preserves_state", "parameters", sum.freezeRejectionPreservesState,
        "Freeze returns UNSUPPORTED (musical & raw) and preserves prior state bit-exact");

    // 5. Real-time smoothing mode (enableParamSmoothing=true) click-free transition
    SignatureConfig smoothCfg{};
    smoothCfg.enableParamSmoothing = true;
    revA.prepare(smoothCfg, memA.data(), memA.size());
    float prevL = 0.0f, prevR = 0.0f;
    double maxStep = 0.0;
    for (int n = 0; n < 9600; ++n) {
        if (n == 2048) {
            SignatureParameters p = defaultMusicalParameters();
            p.decaySec = 6.5;
            p.damping = 0.15;
            p.modAmount = 0.25;
            p.modRateHz = 1.1;
            revA.setParameters(p);
        }
        const float x = (n < 512) ? (0.25f * std::sin(2.0f * 3.14159265f * 440.0f * static_cast<float>(n) / 48000.0f)) : 0.0f;
        float oL = 0.0f, oR = 0.0f;
        revA.processSample(x, x, oL, oR);
        if (n >= 2048) {
            maxStep = std::max(maxStep, static_cast<double>(std::abs(oL - prevL)));
            maxStep = std::max(maxStep, static_cast<double>(std::abs(oR - prevR)));
        }
        prevL = oL;
        prevR = oR;
    }
    sum.smoothMaxStepDelta = maxStep;
    sum.smoothTransitionClickFree = std::isfinite(maxStep) && maxStep < 0.25;
    std::ostringstream oss;
    oss << "maxStepDelta=" << maxStep;
    record("smooth_realtime_transition_click_free", "parameters", sum.smoothTransitionClickFree, oss.str());

    return sum;
}

} // namespace

int main(int argc, char** argv) {
    std::string reportDir;
    for (int i = 1; i < argc; ++i) {
        if (std::string(argv[i]) == "--report-dir" && i + 1 < argc) {
            reportDir = argv[++i];
        }
    }

    testRingBuffer();
    testDiffuserBankEnergy();
    testCatmullRomCubic();
    testFirstOrderShelfResponse();
    testHadamardOrthogonality();
    testSineLutOscillator();
    testPrepareValidation();
    testBlockSizeInvarianceAndReset<ReferencePrecision>("ReferencePrecision");
    testBlockSizeInvarianceAndReset<EmbeddedFloat32>("EmbeddedFloat32");
    const auto paramSummary = testParameterContract();

    int passed = 0;
    for (const auto& r : gResults) {
        if (r.pass) ++passed;
    }
    const int total = static_cast<int>(gResults.size());
    const bool allPass = (passed == total);

    std::cout << "\n[UNIT] Summary: " << passed << "/" << total << " passed (" << (allPass ? "PASS" : "FAIL") << ")\n";

    if (!reportDir.empty()) {
        // 1. cpp_1_unit_tests.json
        {
            std::ofstream f(reportDir + "/cpp_1_unit_tests.json");
            f << "{\n";
            f << "  \"schemaVersion\": \"candles-cpp1-unit-tests-v1.0.0\",\n";
            f << "  \"status\": \"" << (allPass ? "PASS" : "FAIL") << "\",\n";
            f << "  \"passed\": " << passed << ",\n";
            f << "  \"total\": " << total << ",\n";
            f << "  \"tests\": [\n";
            for (std::size_t i = 0; i < gResults.size(); ++i) {
                const auto& r = gResults[i];
                f << "    {\"id\": \"" << jsonEscape(r.id) << "\", \"group\": \"" << jsonEscape(r.group)
                  << "\", \"pass\": " << (r.pass ? "true" : "false")
                  << ", \"detail\": \"" << jsonEscape(r.detail) << "\"}"
                  << (i + 1 < gResults.size() ? "," : "") << "\n";
            }
            f << "  ]\n}\n";
        }

        // 2. cpp_1_parameter_qualification.json
        {
            const bool paramPass =
                paramSummary.defaultRoundTripExact &&
                paramSummary.clampingValid &&
                paramSummary.nanRejectionPreservesState &&
                paramSummary.freezeRejectionPreservesState &&
                paramSummary.smoothTransitionClickFree;
            std::ofstream f(reportDir + "/cpp_1_parameter_qualification.json");
            f << std::setprecision(12);
            f << "{\n";
            f << "  \"schemaVersion\": \"candles-cpp1-parameter-qualification-v1.0.0\",\n";
            f << "  \"status\": \"" << (paramPass ? "PASS" : "FAIL") << "\",\n";
            f << "  \"reconciledDefaults\": {\n";
            f << "    \"decaySec\": " << generated::SignatureSelectiveV1Config::kDefaultRt60Sec << ",\n";
            f << "    \"qualifiedDecayRangeSec\": [" << generated::SignatureSelectiveV1Config::kQualifiedDecayMinSec
              << ", " << generated::SignatureSelectiveV1Config::kQualifiedDecayMaxSec << "],\n";
            f << "    \"damping\": " << generated::SignatureSelectiveV1Config::kDefaultMusicalDamping << ",\n";
            f << "    \"mappedHfDecayRatio\": " << generated::SignatureSelectiveV1Config::kDefaultHfDecayRatio << ",\n";
            f << "    \"bassDecay\": " << generated::SignatureSelectiveV1Config::kDefaultMusicalBassDecay << ",\n";
            f << "    \"modAmount\": " << generated::SignatureSelectiveV1Config::kDefaultMusicalModAmount << ",\n";
            f << "    \"mappedModDepthMs\": " << generated::SignatureSelectiveV1Config::kDefaultModDepthMs << ",\n";
            f << "    \"modRateHz\": " << generated::SignatureSelectiveV1Config::kDefaultMusicalModRateHz << ",\n";
            f << "    \"mix\": " << generated::SignatureSelectiveV1Config::kDefaultMusicalMix << ",\n";
            f << "    \"freezePolicy\": \"UNSUPPORTED_DEFERRED_TO_CPP_1B\"\n";
            f << "  },\n";
            f << "  \"checks\": {\n";
            f << "    \"defaultRoundTripExact\": " << (paramSummary.defaultRoundTripExact ? "true" : "false") << ",\n";
            f << "    \"clampingValid\": " << (paramSummary.clampingValid ? "true" : "false") << ",\n";
            f << "    \"nanRejectionPreservesState\": " << (paramSummary.nanRejectionPreservesState ? "true" : "false") << ",\n";
            f << "    \"freezeRejectionPreservesState\": " << (paramSummary.freezeRejectionPreservesState ? "true" : "false") << ",\n";
            f << "    \"smoothTransitionClickFree\": " << (paramSummary.smoothTransitionClickFree ? "true" : "false") << ",\n";
            f << "    \"smoothMaxStepDelta\": " << paramSummary.smoothMaxStepDelta << "\n";
            f << "  }\n}\n";
        }

        // 3. cpp_1_resources.json
        {
            SignatureSelectiveReference ref;
            SignatureSelectiveFloat32 f32;
            const auto repRef = ref.resourceReport();
            const auto repF32 = f32.resourceReport();
            std::ofstream f(reportDir + "/cpp_1_resources.json");
            f << "{\n";
            f << "  \"schemaVersion\": \"candles-cpp1-resources-v1.0.0\",\n";
            f << "  \"algorithmId\": \"" << repRef.algorithmId << "\",\n";
            f << "  \"algorithmVersion\": \"" << repRef.algorithmVersion << "\",\n";
            f << "  \"effectiveConfigDigest\": \"" << repRef.effectiveConfigDigest << "\",\n";
            f << "  \"delayLayout\": {\n";
            f << "    \"inDiffDelayBytes\": " << repRef.inDiffDelayBytes << ",\n";
            f << "    \"fdnDelayBytes\": " << repRef.fdnDelayBytes << ",\n";
            f << "    \"outDiffDelayBytes\": " << repRef.outDiffDelayBytes << ",\n";
            f << "    \"totalDelayRamBytes\": " << repRef.delayRamBytes << ",\n";
            f << "    \"totalDelayRamKiB\": " << std::fixed << std::setprecision(4) << (static_cast<double>(repRef.delayRamBytes) / 1024.0) << "\n";
            f << "  },\n";
            f << "  \"profiles\": {\n";
            f << "    \"ReferencePrecision\": {\n";
            f << "      \"delayRamBytes\": " << repRef.delayRamBytes << ",\n";
            f << "      \"instanceStateBytes\": " << repRef.instanceStateBytes << ",\n";
            f << "      \"totalInstanceRamBytes\": " << repRef.totalInstanceRamBytes << ",\n";
            f << "      \"totalInstanceRamKiB\": " << (static_cast<double>(repRef.totalInstanceRamBytes) / 1024.0) << ",\n";
            f << "      \"sharedLutRomBytes\": " << repRef.sharedLutRomBytes << ",\n";
            f << "      \"sharedLutRomKiB\": " << (static_cast<double>(repRef.sharedLutRomBytes) / 1024.0) << ",\n";
            f << "      \"requiresDynamicAllocation\": false,\n";
            f << "      \"isRealTimeSafe\": true\n";
            f << "    },\n";
            f << "    \"EmbeddedFloat32\": {\n";
            f << "      \"delayRamBytes\": " << repF32.delayRamBytes << ",\n";
            f << "      \"instanceStateBytes\": " << repF32.instanceStateBytes << ",\n";
            f << "      \"totalInstanceRamBytes\": " << repF32.totalInstanceRamBytes << ",\n";
            f << "      \"totalInstanceRamKiB\": " << (static_cast<double>(repF32.totalInstanceRamBytes) / 1024.0) << ",\n";
            f << "      \"sharedLutRomBytes\": " << repF32.sharedLutRomBytes << ",\n";
            f << "      \"sharedLutRomKiB\": " << (static_cast<double>(repF32.sharedLutRomBytes) / 1024.0) << ",\n";
            f << "      \"requiresDynamicAllocation\": false,\n";
            f << "      \"isRealTimeSafe\": true\n";
            f << "    }\n";
            f << "  }\n}\n";
        }
    }

    return allPass ? 0 : 1;
}

#include <atomic>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <new>
#include <string>
#include <vector>

#include "candles/signature/SignatureSelective.hpp"

namespace {

std::atomic<bool> gTrackAllocations{false};
std::atomic<std::uint64_t> gAllocCount{0u};
std::atomic<std::uint64_t> gAllocBytes{0u};

void* trackedAlloc(std::size_t size) {
    if (gTrackAllocations.load(std::memory_order_relaxed)) {
        gAllocCount.fetch_add(1u, std::memory_order_relaxed);
        gAllocBytes.fetch_add(size, std::memory_order_relaxed);
    }
    void* p = std::malloc(size == 0u ? 1u : size);
    if (!p) throw std::bad_alloc();
    return p;
}

} // namespace

void* operator new(std::size_t size) { return trackedAlloc(size); }
void* operator new[](std::size_t size) { return trackedAlloc(size); }
void operator delete(void* p) noexcept { std::free(p); }
void operator delete[](void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }
void operator delete[](void* p, std::size_t) noexcept { std::free(p); }

using namespace candles::signature;

template <typename Precision>
struct ProfileAllocAudit {
    std::uint64_t prepareAllocs = 0u;
    std::uint64_t resetAllocs = 0u;
    std::uint64_t paramUpdateAllocs = 0u;
    std::uint64_t processSampleAllocs = 0u;
    std::uint64_t processBlockAllocs = 0u;
    std::uint64_t traceAllocs = 0u;
    std::uint64_t totalAllocs = 0u;
    bool pass = false;
};

template <typename Precision>
ProfileAllocAudit<Precision> runProfileAudit() {
    ProfileAllocAudit<Precision> res{};

    const auto req = SignatureSelective<Precision>::requiredMemory();
    std::vector<std::uint8_t> arena(req.bytes + 64u, 0u);
    std::uintptr_t raw = reinterpret_cast<std::uintptr_t>(arena.data());
    std::uintptr_t aligned = (raw + 63u) & ~std::uintptr_t(63u);
    void* mem = reinterpret_cast<void*>(aligned);

    std::vector<float> inL(512u, 0.0f), inR(512u, 0.0f);
    std::vector<float> outL(512u, 0.0f), outR(512u, 0.0f);
    inL[0] = 1.0f;
    inR[0] = -0.5f;

    SignatureSelective<Precision> rev;
    SignatureConfig cfg{};
    cfg.enableParamSmoothing = true;
    cfg.enableDiagnostics = true;

    auto measurePhase = [&](auto&& fn) -> std::uint64_t {
        gAllocCount.store(0u, std::memory_order_seq_cst);
        gAllocBytes.store(0u, std::memory_order_seq_cst);
        gTrackAllocations.store(true, std::memory_order_seq_cst);
        fn();
        gTrackAllocations.store(false, std::memory_order_seq_cst);
        return gAllocCount.load(std::memory_order_seq_cst);
    };

    res.prepareAllocs = measurePhase([&]() {
        (void)rev.prepare(cfg, mem, req.bytes);
    });

    res.resetAllocs = measurePhase([&]() {
        rev.reset();
    });

    res.paramUpdateAllocs = measurePhase([&]() {
        SignatureParameters p = defaultMusicalParameters();
        p.decaySec = 4.2;
        p.damping = 0.4;
        p.bassDecay = 1.15;
        p.modAmount = 0.7;
        p.modRateHz = 0.85;
        p.mix = 0.65;
        (void)rev.setParameters(p);
        p.freeze = true;
        (void)rev.setParameters(p);
        (void)rev.setRawParameter(RawParameterId::Rt60Sec, 3.1);
        (void)rev.setRawParameter(RawParameterId::ModDepthMs, 0.35);
        (void)rev.setRawParameter(RawParameterId::ModRateHz, 0.55);
        (void)rev.setRawParameter(RawParameterId::Freeze, 1.0);
    });

    res.processSampleAllocs = measurePhase([&]() {
        float yL = 0.0f, yR = 0.0f;
        for (int n = 0; n < 10000; ++n) {
            rev.processSample(n == 0 ? 1.0f : 0.0f, n == 0 ? 1.0f : 0.0f, yL, yR);
        }
    });

    res.processBlockAllocs = measurePhase([&]() {
        const std::size_t sizes[] = {1u, 16u, 32u, 64u, 128u, 256u, 512u};
        for (std::size_t bs : sizes) {
            for (int iter = 0; iter < 16; ++iter) {
                rev.processBlock(inL.data(), inR.data(), outL.data(), outR.data(), bs);
            }
        }
    });

    res.traceAllocs = measurePhase([&]() {
        TraceSnapshot snap{};
        float yL = 0.0f, yR = 0.0f;
        for (int n = 0; n < 64; ++n) {
            rev.processSampleTraced(0.1f, -0.1f, yL, yR, snap);
        }
        (void)rev.resourceReport();
        (void)rev.diagnostics();
    });

    res.totalAllocs =
        res.prepareAllocs + res.resetAllocs + res.paramUpdateAllocs +
        res.processSampleAllocs + res.processBlockAllocs + res.traceAllocs;
    res.pass = (res.totalAllocs == 0u);
    return res;
}

int main(int argc, char** argv) {
    std::string reportDir;
    for (int i = 1; i < argc; ++i) {
        if (std::string(argv[i]) == "--report-dir" && i + 1 < argc) {
            reportDir = argv[++i];
        }
    }

    // Self-test the allocation hook so we prove the detector is live and not bypassed
    gAllocCount.store(0u, std::memory_order_seq_cst);
    gTrackAllocations.store(true, std::memory_order_seq_cst);
    volatile int* canary = new int(42);
    gTrackAllocations.store(false, std::memory_order_seq_cst);
    delete canary;
    const bool hookSelfTestPass = (gAllocCount.load(std::memory_order_seq_cst) >= 1u);

    const auto refAudit = runProfileAudit<ReferencePrecision>();
    const auto f32Audit = runProfileAudit<EmbeddedFloat32>();
    const bool allPass = hookSelfTestPass && refAudit.pass && f32Audit.pass;

    std::cout << "[REALTIME] Allocation detector self-test: " << (hookSelfTestPass ? "PASS" : "FAIL") << "\n";
    std::cout << "[REALTIME] ReferencePrecision total allocations in audio/control paths: "
              << refAudit.totalAllocs << " (" << (refAudit.pass ? "PASS" : "FAIL") << ")\n";
    std::cout << "[REALTIME] EmbeddedFloat32 total allocations in audio/control paths: "
              << f32Audit.totalAllocs << " (" << (f32Audit.pass ? "PASS" : "FAIL") << ")\n";

    if (!reportDir.empty()) {
        std::ofstream f(reportDir + "/cpp_1_allocation_validation.json");
        f << "{\n";
        f << "  \"schemaVersion\": \"candles-cpp1-allocation-validation-v1.0.0\",\n";
        f << "  \"status\": \"" << (allPass ? "PASS" : "FAIL") << "\",\n";
        f << "  \"hookSelfTestPass\": " << (hookSelfTestPass ? "true" : "false") << ",\n";
        f << "  \"profiles\": {\n";
        f << "    \"ReferencePrecision\": {\n";
        f << "      \"prepareAllocs\": " << refAudit.prepareAllocs << ",\n";
        f << "      \"resetAllocs\": " << refAudit.resetAllocs << ",\n";
        f << "      \"paramUpdateAllocs\": " << refAudit.paramUpdateAllocs << ",\n";
        f << "      \"processSampleAllocs\": " << refAudit.processSampleAllocs << ",\n";
        f << "      \"processBlockAllocs\": " << refAudit.processBlockAllocs << ",\n";
        f << "      \"traceAllocs\": " << refAudit.traceAllocs << ",\n";
        f << "      \"totalAllocs\": " << refAudit.totalAllocs << ",\n";
        f << "      \"pass\": " << (refAudit.pass ? "true" : "false") << "\n";
        f << "    },\n";
        f << "    \"EmbeddedFloat32\": {\n";
        f << "      \"prepareAllocs\": " << f32Audit.prepareAllocs << ",\n";
        f << "      \"resetAllocs\": " << f32Audit.resetAllocs << ",\n";
        f << "      \"paramUpdateAllocs\": " << f32Audit.paramUpdateAllocs << ",\n";
        f << "      \"processSampleAllocs\": " << f32Audit.processSampleAllocs << ",\n";
        f << "      \"processBlockAllocs\": " << f32Audit.processBlockAllocs << ",\n";
        f << "      \"traceAllocs\": " << f32Audit.traceAllocs << ",\n";
        f << "      \"totalAllocs\": " << f32Audit.totalAllocs << ",\n";
        f << "      \"pass\": " << (f32Audit.pass ? "true" : "false") << "\n";
        f << "    }\n";
        f << "  }\n}\n";
    }

    return allPass ? 0 : 1;
}

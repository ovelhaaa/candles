#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <map>
#include <sstream>
#include <stdexcept>
#include <string>
#include <unordered_set>
#include <vector>

#include "candles/signature/SignatureSelective.hpp"

using namespace candles::signature;

namespace {

// ============================================================================
// Self-contained FIPS 180-4 SHA-256
// ============================================================================
class Sha256 {
public:
    Sha256() { reset(); }

    void reset() {
        h_[0] = 0x6a09e667u; h_[1] = 0xbb67ae85u; h_[2] = 0x3c6ef372u; h_[3] = 0xa54ff53au;
        h_[4] = 0x510e527fu; h_[5] = 0x9b05688cu; h_[6] = 0x1f83d9abu; h_[7] = 0x5be0cd19u;
        totalBytes_ = 0u;
        bufLen_ = 0u;
    }

    void update(const std::uint8_t* data, std::size_t len) {
        totalBytes_ += len;
        std::size_t i = 0u;
        if (bufLen_ > 0u) {
            while (i < len && bufLen_ < 64u) {
                buf_[bufLen_++] = data[i++];
            }
            if (bufLen_ == 64u) {
                compress(buf_.data());
                bufLen_ = 0u;
            }
        }
        while (i + 64u <= len) {
            compress(data + i);
            i += 64u;
        }
        while (i < len) {
            buf_[bufLen_++] = data[i++];
        }
    }

    std::string finalHex() {
        const std::uint64_t totalBits = totalBytes_ * 8u;
        std::uint8_t pad = 0x80u;
        update(&pad, 1u);
        std::uint8_t zero = 0x00u;
        while (bufLen_ != 56u) {
            update(&zero, 1u);
        }
        std::uint8_t lenBytes[8];
        for (int i = 0; i < 8; ++i) {
            lenBytes[i] = static_cast<std::uint8_t>((totalBits >> (56 - 8 * i)) & 0xffu);
        }
        update(lenBytes, 8u);

        std::ostringstream oss;
        oss << std::hex << std::setfill('0');
        for (std::uint32_t w : h_) {
            oss << std::setw(8) << w;
        }
        return oss.str();
    }

    static std::string hashBytes(const void* data, std::size_t len) {
        Sha256 s;
        s.update(static_cast<const std::uint8_t*>(data), len);
        return s.finalHex();
    }

private:
    static inline std::uint32_t rotr(std::uint32_t x, std::uint32_t n) {
        return (x >> n) | (x << (32u - n));
    }

    void compress(const std::uint8_t block[64]) {
        static constexpr std::uint32_t k[64] = {
            0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
            0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
            0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
            0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
            0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
            0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
            0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
            0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
        };
        std::uint32_t w[64];
        for (int i = 0; i < 16; ++i) {
            w[i] = (static_cast<std::uint32_t>(block[i * 4]) << 24) |
                   (static_cast<std::uint32_t>(block[i * 4 + 1]) << 16) |
                   (static_cast<std::uint32_t>(block[i * 4 + 2]) << 8) |
                   static_cast<std::uint32_t>(block[i * 4 + 3]);
        }
        for (int i = 16; i < 64; ++i) {
            const std::uint32_t s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >> 3);
            const std::uint32_t s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16] + s0 + w[i - 7] + s1;
        }
        std::uint32_t a = h_[0], b = h_[1], c = h_[2], d = h_[3];
        std::uint32_t e = h_[4], f = h_[5], g = h_[6], h = h_[7];
        for (int i = 0; i < 64; ++i) {
            const std::uint32_t S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const std::uint32_t ch = (e & f) ^ ((~e) & g);
            const std::uint32_t temp1 = h + S1 + ch + k[i] + w[i];
            const std::uint32_t S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const std::uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
            const std::uint32_t temp2 = S0 + maj;
            h = g; g = f; f = e; e = d + temp1;
            d = c; c = b; b = a; a = temp1 + temp2;
        }
        h_[0] += a; h_[1] += b; h_[2] += c; h_[3] += d;
        h_[4] += e; h_[5] += f; h_[6] += g; h_[7] += h;
    }

    std::uint32_t h_[8]{};
    std::array<std::uint8_t, 64> buf_{};
    std::size_t bufLen_ = 0u;
    std::uint64_t totalBytes_ = 0u;
};

// ============================================================================
// Self-contained minimal JSON parser
// ============================================================================
struct JsonValue {
    enum class Type { Null, Bool, Number, String, Array, Object };
    Type type = Type::Null;
    bool b = false;
    double num = 0.0;
    std::string str;
    std::vector<JsonValue> arr;
    std::map<std::string, JsonValue> obj;

    bool isNull() const { return type == Type::Null; }
    const JsonValue& at(const std::string& key) const {
        auto it = obj.find(key);
        if (it == obj.end()) throw std::runtime_error("Missing JSON key: " + key);
        return it->second;
    }
    bool has(const std::string& key) const {
        return type == Type::Object && obj.find(key) != obj.end();
    }
};

class JsonParser {
public:
    explicit JsonParser(const std::string& src) : s_(src) {}

    JsonValue parse() {
        skipWs();
        JsonValue v = parseValue();
        skipWs();
        return v;
    }

private:
    void skipWs() {
        while (pos_ < s_.size() && std::isspace(static_cast<unsigned char>(s_[pos_]))) ++pos_;
    }

    JsonValue parseValue() {
        skipWs();
        if (pos_ >= s_.size()) throw std::runtime_error("Unexpected EOF in JSON");
        const char c = s_[pos_];
        if (c == '{') return parseObject();
        if (c == '[') return parseArray();
        if (c == '"') {
            JsonValue v; v.type = JsonValue::Type::String; v.str = parseString(); return v;
        }
        if (c == 't') {
            pos_ += 4; JsonValue v; v.type = JsonValue::Type::Bool; v.b = true; return v;
        }
        if (c == 'f') {
            pos_ += 5; JsonValue v; v.type = JsonValue::Type::Bool; v.b = false; return v;
        }
        if (c == 'n') {
            pos_ += 4; JsonValue v; v.type = JsonValue::Type::Null; return v;
        }
        return parseNumber();
    }

    std::string parseString() {
        ++pos_; // skip '"'
        std::string out;
        while (pos_ < s_.size()) {
            char c = s_[pos_++];
            if (c == '"') return out;
            if (c == '\\' && pos_ < s_.size()) {
                char e = s_[pos_++];
                if (e == '"') out.push_back('"');
                else if (e == '\\') out.push_back('\\');
                else if (e == '/') out.push_back('/');
                else if (e == 'n') out.push_back('\n');
                else if (e == 'r') out.push_back('\r');
                else if (e == 't') out.push_back('\t');
                else if (e == 'u' && pos_ + 4 <= s_.size()) { pos_ += 4; out.push_back('?'); }
                else out.push_back(e);
            } else {
                out.push_back(c);
            }
        }
        throw std::runtime_error("Unterminated string in JSON");
    }

    JsonValue parseNumber() {
        const std::size_t start = pos_;
        if (s_[pos_] == '-') ++pos_;
        while (pos_ < s_.size() && (std::isdigit(static_cast<unsigned char>(s_[pos_])) ||
               s_[pos_] == '.' || s_[pos_] == 'e' || s_[pos_] == 'E' ||
               s_[pos_] == '+' || s_[pos_] == '-')) {
            ++pos_;
        }
        JsonValue v;
        v.type = JsonValue::Type::Number;
        v.num = std::stod(s_.substr(start, pos_ - start));
        return v;
    }

    JsonValue parseArray() {
        ++pos_; // skip '['
        JsonValue v; v.type = JsonValue::Type::Array;
        skipWs();
        if (pos_ < s_.size() && s_[pos_] == ']') { ++pos_; return v; }
        while (pos_ < s_.size()) {
            v.arr.push_back(parseValue());
            skipWs();
            if (pos_ < s_.size() && s_[pos_] == ',') { ++pos_; continue; }
            if (pos_ < s_.size() && s_[pos_] == ']') { ++pos_; return v; }
            throw std::runtime_error("Expected ',' or ']' in JSON array");
        }
        throw std::runtime_error("Unterminated JSON array");
    }

    JsonValue parseObject() {
        ++pos_; // skip '{'
        JsonValue v; v.type = JsonValue::Type::Object;
        skipWs();
        if (pos_ < s_.size() && s_[pos_] == '}') { ++pos_; return v; }
        while (pos_ < s_.size()) {
            skipWs();
            std::string key = parseString();
            skipWs();
            if (pos_ >= s_.size() || s_[pos_] != ':') throw std::runtime_error("Expected ':' in JSON object");
            ++pos_;
            v.obj[key] = parseValue();
            skipWs();
            if (pos_ < s_.size() && s_[pos_] == ',') { ++pos_; continue; }
            if (pos_ < s_.size() && s_[pos_] == '}') { ++pos_; return v; }
            throw std::runtime_error("Expected ',' or '}' in JSON object");
        }
        throw std::runtime_error("Unterminated JSON object");
    }

    const std::string& s_;
    std::size_t pos_ = 0u;
};

std::string readTextFile(const std::string& path) {
    std::ifstream f(path);
    if (!f) throw std::runtime_error("Cannot open text file: " + path);
    std::ostringstream oss;
    oss << f.rdbuf();
    return oss.str();
}

std::vector<std::uint8_t> readBinaryFile(const std::string& path) {
    std::ifstream f(path, std::ios::binary | std::ios::ate);
    if (!f) throw std::runtime_error("Cannot open binary file: " + path);
    const std::streamsize sz = f.tellg();
    f.seekg(0, std::ios::beg);
    std::vector<std::uint8_t> buf(static_cast<std::size_t>(sz));
    if (sz > 0 && !f.read(reinterpret_cast<char*>(buf.data()), sz)) {
        throw std::runtime_error("Failed reading binary file: " + path);
    }
    return buf;
}

void unpackPlanarF32Le(
    const std::vector<std::uint8_t>& bytes,
    std::size_t numSamples,
    std::vector<float>& chL,
    std::vector<float>& chR) {
    if (bytes.size() != numSamples * 2u * sizeof(float)) {
        throw std::runtime_error("Planar Float32 LE byte length mismatch");
    }
    chL.resize(numSamples);
    chR.resize(numSamples);
    std::memcpy(chL.data(), bytes.data(), numSamples * sizeof(float));
    std::memcpy(chR.data(), bytes.data() + numSamples * sizeof(float), numSamples * sizeof(float));
}

struct ChannelMetrics {
    double maxAbsError = 0.0;
    double rmsError = 0.0;
    double refRms = 0.0;
    bool hasSnr = false;
    double snrDb = 0.0;
    bool hasCorr = false;
    double correlation = 0.0;
    int onsetRef = -1;
    int onsetActual = -1;
};

ChannelMetrics compareChannel(const std::vector<float>& ref, const std::vector<float>& act) {
    const std::size_t N = ref.size();
    double sumRef2 = 0.0, sumAct2 = 0.0, sumErr2 = 0.0, sumDot = 0.0;
    double maxErr = 0.0;
    int onsetRef = -1, onsetAct = -1;

    for (std::size_t i = 0; i < N; ++i) {
        const double r = static_cast<double>(ref[i]);
        const double a = static_cast<double>(act[i]);
        const double e = a - r;
        const double ae = std::abs(e);
        if (ae > maxErr) maxErr = ae;
        sumRef2 += r * r;
        sumAct2 += a * a;
        sumErr2 += e * e;
        sumDot += r * a;
        if (onsetRef < 0 && std::abs(r) > 1e-6) onsetRef = static_cast<int>(i);
        if (onsetAct < 0 && std::abs(a) > 1e-6) onsetAct = static_cast<int>(i);
    }

    ChannelMetrics m{};
    m.maxAbsError = maxErr;
    m.rmsError = std::sqrt(sumErr2 / static_cast<double>(N));
    m.refRms = std::sqrt(sumRef2 / static_cast<double>(N));
    m.onsetRef = onsetRef;
    m.onsetActual = onsetAct;

    if (m.refRms >= 1e-10) {
        m.hasSnr = true;
        if (sumErr2 <= 1e-30) {
            m.snrDb = 300.0;
        } else {
            m.snrDb = 10.0 * std::log10(sumRef2 / sumErr2);
        }
        const double denom = std::sqrt(sumRef2 * sumAct2);
        if (denom > 1e-24) {
            m.hasCorr = true;
            m.correlation = sumDot / denom;
        }
    }
    return m;
}

struct ProfileTolerances {
    double silenceMaxAbsError = 0.0;
    double staticShortMaxAbsError = 0.0;
    double staticShortMinSnrDb = 0.0;
    double modulatedMaxAbsError = 0.0;
    double modulatedRmsError = 0.0;
    double modulatedMinSnrDb = 0.0;
    double automationMaxAbsError = 0.0;
    double automationMinSnrDb = 0.0;
    double longStressMaxAbsError = 0.0;
    double longStressMinSnrDb = 0.0;
    double traceStateMaxAbsError = 0.0;
};

ProfileTolerances loadTolerances(const JsonValue& contract, const std::string& profileName) {
    const auto& t = contract.at("profiles").at(profileName).at("tolerances");
    ProfileTolerances pt{};
    pt.silenceMaxAbsError = t.at("silenceMaxAbsError").num;
    pt.staticShortMaxAbsError = t.at("staticShortFixturesMaxAbsError").num;
    pt.staticShortMinSnrDb = t.at("staticShortFixturesMinSnrDb").num;
    pt.modulatedMaxAbsError = t.at("modulatedFixturesMaxAbsError").num;
    pt.modulatedRmsError = t.at("modulatedFixturesRmsError").num;
    pt.modulatedMinSnrDb = t.at("modulatedFixturesMinSnrDb").num;
    pt.automationMaxAbsError = t.at("automationAndFreezeMaxAbsError").num;
    pt.automationMinSnrDb = t.at("automationAndFreezeMinSnrDb").num;
    pt.longStressMaxAbsError = t.at("longStressMaxAbsError").num;
    pt.longStressMinSnrDb = t.at("longStressMinSnrDb").num;
    pt.traceStateMaxAbsError = t.at("traceStateMaxAbsError").num;
    return pt;
}

struct FixtureEvent {
    std::string eventType;
    std::uint64_t sampleIndexApplied = 0u;
    std::string parameter;
    double requestedValue = 0.0;
};

struct FixtureReport {
    std::string id;
    std::string profile;
    std::string status; // PASS | FAIL | UNSUPPORTED_DEFERRED_TO_CPP_1B
    std::size_t totalSamples = 0u;
    bool inputShaVerified = false;
    bool refOutputShaVerified = false;
    bool bitExact = false;
    std::string actualOutputSha256;
    ChannelMetrics left{};
    ChannelMetrics right{};
    ChannelMetrics stereo{};
    int onsetDeltaSamples = 0;
    std::string toleranceCategory;
    std::string note;
};

struct TraceReport {
    std::string fixtureId;
    std::string profile;
    std::string status; // PASS | FAIL | UNSUPPORTED_DEFERRED_TO_CPP_1B
    std::size_t checkpointCount = 0u;
    double maxOutputDiff = 0.0;
    double maxDiffuserDiff = 0.0;
    double maxFdnReadDiff = 0.0;
    double maxFdnAbsorbedDiff = 0.0;
    double maxFdnFilterStateDiff = 0.0;
    double maxFdnPhaseDiff = 0.0;
    double maxFdnDelayDiff = 0.0;
    double maxFdnWrittenDiff = 0.0;
    double maxOverallDiff = 0.0;
    std::uint64_t pointerMismatchCount = 0u;
    double tolerance = 0.0;
};

template <typename Precision>
void runSuiteForProfile(
    const std::string& packageDir,
    const JsonValue& fixtureIndex,
    const ProfileTolerances& tol,
    std::vector<FixtureReport>& fixtureReports,
    std::vector<TraceReport>& traceReports) {
    const std::string profileName = Precision::kProfileName;
    const auto req = SignatureSelective<Precision>::requiredMemory();
    alignas(64) std::vector<std::uint8_t> arena(req.bytes, 0u);

    for (const auto& entry : fixtureIndex.at("fixtures").arr) {
        const std::string id = entry.at("id").str;
        const std::size_t totalSamples = static_cast<std::size_t>(entry.at("totalSamples").num);
        const std::string metaPath = packageDir + "/" + entry.at("metaFile").str;
        const std::string inPath = packageDir + "/" + entry.at("inputPcmFile").str;
        const std::string outPath = packageDir + "/" + entry.at("outputPcmFile").str;
        const std::string expectedInSha = entry.at("inputPcmSha256").str;
        const std::string expectedOutSha = entry.at("outputPcmSha256").str;
        const bool hasTrace = !entry.at("traceFile").isNull();
        const std::string tracePath = hasTrace ? (packageDir + "/" + entry.at("traceFile").str) : "";

        const auto inBytes = readBinaryFile(inPath);
        const auto refOutBytes = readBinaryFile(outPath);
        const std::string actualInSha = Sha256::hashBytes(inBytes.data(), inBytes.size());
        const std::string actualRefOutSha = Sha256::hashBytes(refOutBytes.data(), refOutBytes.size());

        // Handle F13_freeze_transition honestly as UNSUPPORTED_DEFERRED_TO_CPP_1B
        if (id == "F13_freeze_transition") {
            SignatureSelective<Precision> rev;
            SignatureConfig cfg{};
            rev.prepare(cfg, arena.data(), arena.size());
            const UpdateStatus freezeSt = rev.setRawParameter(RawParameterId::Freeze, 1.0);
            FixtureReport fr{};
            fr.id = id;
            fr.profile = profileName;
            fr.totalSamples = totalSamples;
            fr.inputShaVerified = (actualInSha == expectedInSha);
            fr.refOutputShaVerified = (actualRefOutSha == expectedOutSha);
            fr.toleranceCategory = "freeze_unsupported";
            if (freezeSt == UpdateStatus::Unsupported) {
                fr.status = "UNSUPPORTED_DEFERRED_TO_CPP_1B";
                fr.note = "Freeze explicitly rejected (UpdateStatus::Unsupported) and deferred to CPP.1b; NOT counted as pass.";
            } else {
                fr.status = "FAIL";
                fr.note = "Freeze did not return UpdateStatus::Unsupported!";
            }
            fixtureReports.push_back(fr);

            if (hasTrace) {
                TraceReport tr{};
                tr.fixtureId = id;
                tr.profile = profileName;
                tr.status = "UNSUPPORTED_DEFERRED_TO_CPP_1B";
                tr.tolerance = tol.traceStateMaxAbsError;
                traceReports.push_back(tr);
            }
            continue;
        }

        const JsonValue meta = JsonParser(readTextFile(metaPath)).parse();
        std::vector<FixtureEvent> events;
        if (meta.has("events") && meta.at("events").type == JsonValue::Type::Array) {
            for (const auto& ev : meta.at("events").arr) {
                FixtureEvent fe{};
                fe.eventType = ev.at("eventType").str;
                fe.sampleIndexApplied = static_cast<std::uint64_t>(ev.at("sampleIndexApplied").num);
                if (!ev.at("parameter").isNull()) fe.parameter = ev.at("parameter").str;
                if (!ev.at("requestedValue").isNull()) fe.requestedValue = ev.at("requestedValue").num;
                events.push_back(fe);
            }
        }

        std::vector<float> inL, inR, refL, refR;
        unpackPlanarF32Le(inBytes, totalSamples, inL, inR);
        unpackPlanarF32Le(refOutBytes, totalSamples, refL, refR);

        // Load trace checkpoints if present
        JsonValue traceJson;
        std::unordered_set<std::uint64_t> checkpointSet;
        std::map<std::uint64_t, TraceSnapshot> capturedTraces;
        if (hasTrace) {
            traceJson = JsonParser(readTextFile(tracePath)).parse();
            for (const auto& cp : traceJson.at("checkpointSamples").arr) {
                checkpointSet.insert(static_cast<std::uint64_t>(cp.num));
            }
        }

        // Run C++ core block-by-block (128 samples, exact block-boundary event application)
        SignatureSelective<Precision> rev;
        SignatureConfig cfg{};
        cfg.sampleRate = 48000.0;
        cfg.maxBlockSize = 128u;
        cfg.enableParamSmoothing = false; // Exact parity with frozen reference fixtures
        cfg.enableDiagnostics = false;
        cfg.enableOverflowGuard = true;
        rev.prepare(cfg, arena.data(), arena.size());

        std::vector<float> outL(totalSamples, 0.0f);
        std::vector<float> outR(totalSamples, 0.0f);
        constexpr std::size_t kBlock = 128u;
        std::size_t evIdx = 0u;

        for (std::size_t blockStart = 0u; blockStart < totalSamples; blockStart += kBlock) {
            const std::size_t blockEnd = std::min(totalSamples, blockStart + kBlock);

            // Apply block-boundary events strictly BEFORE processBlock
            while (evIdx < events.size() && events[evIdx].sampleIndexApplied == blockStart) {
                const auto& ev = events[evIdx];
                if (ev.eventType == "reset") {
                    rev.reset();
                } else if (ev.eventType == "param_update") {
                    if (ev.parameter == "rt60Sec") (void)rev.setRawParameter(RawParameterId::Rt60Sec, ev.requestedValue);
                    else if (ev.parameter == "hfDecayRatio") (void)rev.setRawParameter(RawParameterId::HfDecayRatio, ev.requestedValue);
                    else if (ev.parameter == "lfDecayRatio") (void)rev.setRawParameter(RawParameterId::LfDecayRatio, ev.requestedValue);
                    else if (ev.parameter == "modRateHz") (void)rev.setRawParameter(RawParameterId::ModRateHz, ev.requestedValue);
                    else if (ev.parameter == "modDepthMs") (void)rev.setRawParameter(RawParameterId::ModDepthMs, ev.requestedValue);
                    else if (ev.parameter == "mix") (void)rev.setRawParameter(RawParameterId::Mix, ev.requestedValue);
                }
                ++evIdx;
            }

            // Check if any sample in this block needs a trace checkpoint
            bool blockHasCheckpoint = false;
            if (hasTrace) {
                for (std::size_t s = blockStart; s < blockEnd; ++s) {
                    if (checkpointSet.count(s) > 0u) {
                        blockHasCheckpoint = true;
                        break;
                    }
                }
            }

            if (!blockHasCheckpoint) {
                rev.processBlock(
                    inL.data() + blockStart,
                    inR.data() + blockStart,
                    outL.data() + blockStart,
                    outR.data() + blockStart,
                    blockEnd - blockStart);
            } else {
                for (std::size_t s = blockStart; s < blockEnd; ++s) {
                    if (checkpointSet.count(s) > 0u) {
                        TraceSnapshot snap{};
                        rev.processSampleTraced(inL[s], inR[s], outL[s], outR[s], snap);
                        capturedTraces[s] = snap;
                    } else {
                        rev.processSample(inL[s], inR[s], outL[s], outR[s]);
                    }
                }
            }
        }

        // Pack planar output bytes to check SHA-256 bit-exactness
        std::vector<std::uint8_t> actOutBytes(totalSamples * 2u * sizeof(float));
        std::memcpy(actOutBytes.data(), outL.data(), totalSamples * sizeof(float));
        std::memcpy(actOutBytes.data() + totalSamples * sizeof(float), outR.data(), totalSamples * sizeof(float));
        const std::string actualOutSha = Sha256::hashBytes(actOutBytes.data(), actOutBytes.size());

        // Compare L, R, and stereo (concatenated) strictly without auto-alignment
        std::vector<float> refStereo(totalSamples * 2u), actStereo(totalSamples * 2u);
        std::copy(refL.begin(), refL.end(), refStereo.begin());
        std::copy(refR.begin(), refR.end(), refStereo.begin() + static_cast<std::ptrdiff_t>(totalSamples));
        std::copy(outL.begin(), outL.end(), actStereo.begin());
        std::copy(outR.begin(), outR.end(), actStereo.begin() + static_cast<std::ptrdiff_t>(totalSamples));

        FixtureReport fr{};
        fr.id = id;
        fr.profile = profileName;
        fr.totalSamples = totalSamples;
        fr.inputShaVerified = (actualInSha == expectedInSha);
        fr.refOutputShaVerified = (actualRefOutSha == expectedOutSha);
        fr.actualOutputSha256 = actualOutSha;
        fr.bitExact = (actualOutSha == expectedOutSha);
        fr.left = compareChannel(refL, outL);
        fr.right = compareChannel(refR, outR);
        fr.stereo = compareChannel(refStereo, actStereo);

        const int refOnset = (fr.left.onsetRef >= 0 && fr.right.onsetRef >= 0)
            ? std::min(fr.left.onsetRef, fr.right.onsetRef)
            : std::max(fr.left.onsetRef, fr.right.onsetRef);
        const int actOnset = (fr.left.onsetActual >= 0 && fr.right.onsetActual >= 0)
            ? std::min(fr.left.onsetActual, fr.right.onsetActual)
            : std::max(fr.left.onsetActual, fr.right.onsetActual);
        fr.onsetDeltaSamples = (refOnset < 0 && actOnset < 0) ? 0 : std::abs(actOnset - refOnset);

        bool pass = fr.inputShaVerified && fr.refOutputShaVerified && (fr.onsetDeltaSamples == 0);
        if (id == "F01_silence") {
            fr.toleranceCategory = "silence";
            pass = pass && (fr.stereo.maxAbsError <= tol.silenceMaxAbsError);
        } else if (id == "F10_decay_automation" || id == "F11_modulation_automation") {
            fr.toleranceCategory = "automation";
            pass = pass &&
                (fr.stereo.maxAbsError <= tol.automationMaxAbsError) &&
                (fr.stereo.hasSnr && fr.stereo.snrDb >= tol.automationMinSnrDb);
        } else if (id == "F14_long_stress") {
            fr.toleranceCategory = "long_stress";
            pass = pass &&
                (fr.stereo.maxAbsError <= tol.longStressMaxAbsError) &&
                (fr.stereo.hasSnr && fr.stereo.snrDb >= tol.longStressMinSnrDb);
        } else {
            fr.toleranceCategory = "modulated";
            pass = pass &&
                (fr.stereo.maxAbsError <= tol.modulatedMaxAbsError) &&
                (fr.stereo.rmsError <= tol.modulatedRmsError) &&
                (fr.stereo.hasSnr && fr.stereo.snrDb >= tol.modulatedMinSnrDb);
        }
        fr.status = pass ? "PASS" : "FAIL";
        fixtureReports.push_back(fr);

        // Trace checkpoint comparison
        if (hasTrace) {
            TraceReport tr{};
            tr.fixtureId = id;
            tr.profile = profileName;
            tr.tolerance = tol.traceStateMaxAbsError;

            const auto& snaps = traceJson.at("snapshots").arr;
            tr.checkpointCount = snaps.size();
            for (const auto& s : snaps) {
                const std::uint64_t idx = static_cast<std::uint64_t>(s.at("sampleIndex").num);
                const auto& act = capturedTraces.at(idx);

                tr.maxOutputDiff = std::max(tr.maxOutputDiff, std::abs(act.outputL - s.at("outputL").num));
                tr.maxOutputDiff = std::max(tr.maxOutputDiff, std::abs(act.outputR - s.at("outputR").num));

                const auto& diffs = s.at("diffusers").arr;
                // in_diff
                tr.maxDiffuserDiff = std::max(tr.maxDiffuserDiff, std::abs(act.inDiffOutputL - diffs[0].at("outputL").num));
                tr.maxDiffuserDiff = std::max(tr.maxDiffuserDiff, std::abs(act.inDiffOutputR - diffs[0].at("outputR").num));
                for (std::size_t k = 0; k < 3; ++k) {
                    const auto& st = diffs[0].at("stages").arr[k];
                    if (act.inDiffStages[k].ptrLAfter != static_cast<std::uint32_t>(st.at("ptrLAfter").num)) ++tr.pointerMismatchCount;
                    if (act.inDiffStages[k].ptrRAfter != static_cast<std::uint32_t>(st.at("ptrRAfter").num)) ++tr.pointerMismatchCount;
                    tr.maxDiffuserDiff = std::max(tr.maxDiffuserDiff, std::abs(act.inDiffStages[k].writtenL - st.at("writtenL").num));
                    tr.maxDiffuserDiff = std::max(tr.maxDiffuserDiff, std::abs(act.inDiffStages[k].writtenR - st.at("writtenR").num));
                }
                // out_diff
                tr.maxDiffuserDiff = std::max(tr.maxDiffuserDiff, std::abs(act.outDiffOutputL - diffs[1].at("outputL").num));
                tr.maxDiffuserDiff = std::max(tr.maxDiffuserDiff, std::abs(act.outDiffOutputR - diffs[1].at("outputR").num));
                for (std::size_t k = 0; k < 2; ++k) {
                    const auto& st = diffs[1].at("stages").arr[k];
                    if (act.outDiffStages[k].ptrLAfter != static_cast<std::uint32_t>(st.at("ptrLAfter").num)) ++tr.pointerMismatchCount;
                    if (act.outDiffStages[k].ptrRAfter != static_cast<std::uint32_t>(st.at("ptrRAfter").num)) ++tr.pointerMismatchCount;
                }

                // FDN 4 lines
                const auto& fdn = s.at("fdns").arr[0];
                const auto& lines = fdn.at("lines").arr;
                for (std::size_t i = 0; i < 4; ++i) {
                    const auto& rl = lines[i];
                    const auto& al = act.fdnLines[i];
                    if (al.writePtrBefore != static_cast<std::uint32_t>(rl.at("writePtrBefore").num)) ++tr.pointerMismatchCount;
                    if (al.writePtrAfter != static_cast<std::uint32_t>(rl.at("writePtrAfter").num)) ++tr.pointerMismatchCount;
                    tr.maxFdnDelayDiff = std::max(tr.maxFdnDelayDiff, std::abs(al.instantDelaySamples - rl.at("instantDelaySamples").num));
                    tr.maxFdnPhaseDiff = std::max(tr.maxFdnPhaseDiff, std::abs(al.modPhaseAfter - rl.at("modPhaseAfter").num));
                    tr.maxFdnReadDiff = std::max(tr.maxFdnReadDiff, std::abs(al.readSample - rl.at("readSample").num));
                    tr.maxFdnAbsorbedDiff = std::max(tr.maxFdnAbsorbedDiff, std::abs(al.absorbedSample - rl.at("absorbedSample").num));
                    tr.maxFdnFilterStateDiff = std::max(tr.maxFdnFilterStateDiff, std::abs(al.s1Z1After - rl.at("s1Z1After").num));
                    tr.maxFdnFilterStateDiff = std::max(tr.maxFdnFilterStateDiff, std::abs(al.s2Z1After - rl.at("s2Z1After").num));
                    tr.maxFdnWrittenDiff = std::max(tr.maxFdnWrittenDiff, std::abs(al.writtenSampleFloat32 - rl.at("writtenSampleFloat32").num));
                }
            }
            tr.maxOverallDiff = std::max({
                tr.maxOutputDiff, tr.maxDiffuserDiff, tr.maxFdnReadDiff,
                tr.maxFdnAbsorbedDiff, tr.maxFdnFilterStateDiff,
                tr.maxFdnPhaseDiff, tr.maxFdnDelayDiff, tr.maxFdnWrittenDiff
            });
            const bool tracePass = (tr.pointerMismatchCount == 0u) && (tr.maxOverallDiff <= tol.traceStateMaxAbsError);
            tr.status = tracePass ? "PASS" : "FAIL";
            traceReports.push_back(tr);
        }
    }
}

void writeChannelJson(std::ostream& os, const ChannelMetrics& m) {
    os << "{ \"maxAbsError\": " << m.maxAbsError
       << ", \"rmsError\": " << m.rmsError
       << ", \"refRms\": " << m.refRms
       << ", \"snrDb\": ";
    if (m.hasSnr) os << m.snrDb; else os << "null";
    os << ", \"correlation\": ";
    if (m.hasCorr) os << m.correlation; else os << "null";
    os << ", \"onsetRef\": " << m.onsetRef
       << ", \"onsetActual\": " << m.onsetActual << " }";
}

} // namespace

int main(int argc, char** argv) {
    std::string packageDir = "../reference/signature/v1.1";
    std::string reportDir;
    for (int i = 1; i < argc; ++i) {
        const std::string arg = argv[i];
        if (arg == "--package" && i + 1 < argc) packageDir = argv[++i];
        else if (arg == "--report-dir" && i + 1 < argc) reportDir = argv[++i];
    }

    try {
        const JsonValue fixtureIndex = JsonParser(readTextFile(packageDir + "/fixture-index.json")).parse();
        const JsonValue precisionContract = JsonParser(readTextFile(packageDir + "/precision-contract.json")).parse();

        const auto tolRef = loadTolerances(precisionContract, "ReferencePrecision");
        const auto tolF32 = loadTolerances(precisionContract, "EmbeddedFloat32");

        std::vector<FixtureReport> refFixtures, f32Fixtures;
        std::vector<TraceReport> refTraces, f32Traces;

        runSuiteForProfile<ReferencePrecision>(packageDir, fixtureIndex, tolRef, refFixtures, refTraces);
        runSuiteForProfile<EmbeddedFloat32>(packageDir, fixtureIndex, tolF32, f32Fixtures, f32Traces);

        auto summarize = [](const std::vector<FixtureReport>& list, const std::vector<TraceReport>& traces) {
            int supPass = 0, supTotal = 0, unsup = 0, bitExactCount = 0;
            double worstErr = 0.0, minSnr = 999.0;
            for (const auto& f : list) {
                if (f.status == "UNSUPPORTED_DEFERRED_TO_CPP_1B") {
                    ++unsup;
                } else {
                    ++supTotal;
                    if (f.status == "PASS") ++supPass;
                    if (f.bitExact) ++bitExactCount;
                    worstErr = std::max(worstErr, f.stereo.maxAbsError);
                    if (f.stereo.hasSnr) minSnr = std::min(minSnr, f.stereo.snrDb);
                }
            }
            int trPass = 0, trSup = 0;
            double worstTrace = 0.0;
            for (const auto& t : traces) {
                if (t.status == "UNSUPPORTED_DEFERRED_TO_CPP_1B") continue;
                ++trSup;
                if (t.status == "PASS") ++trPass;
                worstTrace = std::max(worstTrace, t.maxOverallDiff);
            }
            return std::tuple<int, int, int, int, double, double, int, int, double>{
                supPass, supTotal, unsup, bitExactCount, worstErr, minSnr, trPass, trSup, worstTrace
            };
        };

        const auto [refPass, refSup, refUnsup, refBitExact, refWorstErr, refMinSnr, refTrPass, refTrSup, refWorstTr] =
            summarize(refFixtures, refTraces);
        const auto [f32Pass, f32Sup, f32Unsup, f32BitExact, f32WorstErr, f32MinSnr, f32TrPass, f32TrSup, f32WorstTr] =
            summarize(f32Fixtures, f32Traces);

        std::cout << "\n=== ReferencePrecision Fixture Parity ===\n";
        for (const auto& f : refFixtures) {
            std::cout << "  [" << f.status << "] " << std::setw(28) << std::left << f.id
                      << " maxErr=" << std::scientific << std::setprecision(3) << f.stereo.maxAbsError
                      << " rmsErr=" << f.stereo.rmsError;
            if (f.stereo.hasSnr) std::cout << " snr=" << std::fixed << std::setprecision(2) << f.stereo.snrDb << "dB";
            else std::cout << " snr=null";
            std::cout << " onsetDelta=" << f.onsetDeltaSamples
                      << " bitExact=" << (f.bitExact ? "YES" : "no") << "\n";
        }
        std::cout << "ReferencePrecision Summary: " << refPass << "/" << refSup
                  << " supported fixtures passed, " << refUnsup << " fixture unsupported (F13), "
                  << refBitExact << "/" << refSup << " bit-exact, traces " << refTrPass << "/" << refTrSup
                  << " (maxTraceDiff=" << std::scientific << refWorstTr << ")\n";

        std::cout << "\n=== EmbeddedFloat32 Fixture Parity ===\n";
        for (const auto& f : f32Fixtures) {
            std::cout << "  [" << f.status << "] " << std::setw(28) << std::left << f.id
                      << " maxErr=" << std::scientific << std::setprecision(3) << f.stereo.maxAbsError
                      << " rmsErr=" << f.stereo.rmsError;
            if (f.stereo.hasSnr) std::cout << " snr=" << std::fixed << std::setprecision(2) << f.stereo.snrDb << "dB";
            else std::cout << " snr=null";
            std::cout << " onsetDelta=" << f.onsetDeltaSamples << "\n";
        }
        std::cout << "EmbeddedFloat32 Summary: " << f32Pass << "/" << f32Sup
                  << " supported fixtures passed, " << f32Unsup << " fixture unsupported (F13), "
                  << "traces " << f32TrPass << "/" << f32TrSup
                  << " (maxTraceDiff=" << std::scientific << f32WorstTr << ")\n";

        const bool refQualified = (refPass == refSup) && (refTrPass == refTrSup) && (refUnsup == 1);
        const std::string f32Classification =
            (f32Pass == f32Sup && f32TrPass == f32TrSup) ? "QUALIFIED"
            : (f32Pass > 0 ? "PARTIALLY_QUALIFIED" : "IMPLEMENTED");

        if (!reportDir.empty()) {
            // Write cpp_1_fixture_parity.json
            {
                std::ofstream f(reportDir + "/cpp_1_fixture_parity.json");
                f << std::setprecision(10);
                f << "{\n";
                f << "  \"schemaVersion\": \"candles-cpp1-fixture-parity-v1.0.0\",\n";
                f << "  \"packageDirectory\": \"" << packageDir << "\",\n";
                f << "  \"algorithmId\": \"sig-v1-selective\",\n";
                f << "  \"algorithmVersion\": \"1.0.0\",\n";
                f << "  \"effectiveConfigDigest\": \"d51aa57d1684f24730c1aa5685b7f4da\",\n";
                f << "  \"noAutoTimeAlignment\": true,\n";
                f << "  \"freezePolicy\": \"UNSUPPORTED_DEFERRED_TO_CPP_1B\",\n";
                f << "  \"referencePrecisionStatus\": \"" << (refQualified ? "PASS" : "FAIL") << "\",\n";
                f << "  \"embeddedFloat32Classification\": \"" << f32Classification << "\",\n";
                f << "  \"summary\": {\n";
                f << "    \"ReferencePrecision\": {\n";
                f << "      \"supportedPassed\": " << refPass << ",\n";
                f << "      \"supportedTotal\": " << refSup << ",\n";
                f << "      \"unsupportedCount\": " << refUnsup << ",\n";
                f << "      \"unsupportedFixtureIds\": [\"F13_freeze_transition\"],\n";
                f << "      \"bitExactCount\": " << refBitExact << ",\n";
                f << "      \"worstMaxAbsError\": " << refWorstErr << ",\n";
                f << "      \"minSnrDb\": " << refMinSnr << "\n";
                f << "    },\n";
                f << "    \"EmbeddedFloat32\": {\n";
                f << "      \"supportedPassed\": " << f32Pass << ",\n";
                f << "      \"supportedTotal\": " << f32Sup << ",\n";
                f << "      \"unsupportedCount\": " << f32Unsup << ",\n";
                f << "      \"unsupportedFixtureIds\": [\"F13_freeze_transition\"],\n";
                f << "      \"bitExactCount\": " << f32BitExact << ",\n";
                f << "      \"worstMaxAbsError\": " << f32WorstErr << ",\n";
                f << "      \"minSnrDb\": " << f32MinSnr << ",\n";
                f << "      \"classification\": \"" << f32Classification << "\"\n";
                f << "    }\n";
                f << "  },\n";
                auto writeFixtureArray = [&](const std::string& key, const std::vector<FixtureReport>& arr, bool trailingComma) {
                    f << "  \"" << key << "\": [\n";
                    for (std::size_t i = 0; i < arr.size(); ++i) {
                        const auto& r = arr[i];
                        f << "    {\n";
                        f << "      \"id\": \"" << r.id << "\",\n";
                        f << "      \"status\": \"" << r.status << "\",\n";
                        f << "      \"toleranceCategory\": \"" << r.toleranceCategory << "\",\n";
                        f << "      \"totalSamples\": " << r.totalSamples << ",\n";
                        f << "      \"inputShaVerified\": " << (r.inputShaVerified ? "true" : "false") << ",\n";
                        f << "      \"refOutputShaVerified\": " << (r.refOutputShaVerified ? "true" : "false") << ",\n";
                        f << "      \"bitExact\": " << (r.bitExact ? "true" : "false") << ",\n";
                        f << "      \"onsetDeltaSamples\": " << r.onsetDeltaSamples << ",\n";
                        f << "      \"left\": "; writeChannelJson(f, r.left); f << ",\n";
                        f << "      \"right\": "; writeChannelJson(f, r.right); f << ",\n";
                        f << "      \"stereo\": "; writeChannelJson(f, r.stereo); f << ",\n";
                        f << "      \"note\": \"" << r.note << "\"\n";
                        f << "    }" << (i + 1 < arr.size() ? "," : "") << "\n";
                    }
                    f << "  ]" << (trailingComma ? "," : "") << "\n";
                };
                writeFixtureArray("referencePrecisionFixtures", refFixtures, true);
                writeFixtureArray("embeddedFloat32Fixtures", f32Fixtures, false);
                f << "}\n";
            }

            // Write cpp_1_checkpoint_parity.json
            {
                std::ofstream f(reportDir + "/cpp_1_checkpoint_parity.json");
                f << std::setprecision(10);
                f << "{\n";
                f << "  \"schemaVersion\": \"candles-cpp1-checkpoint-parity-v1.0.0\",\n";
                f << "  \"referencePrecisionStatus\": \"" << (refTrPass == refTrSup ? "PASS" : "FAIL") << "\",\n";
                f << "  \"embeddedFloat32Status\": \"" << (f32TrPass == f32TrSup ? "PASS" : "PARTIAL") << "\",\n";
                auto writeTraces = [&](const std::string& key, const std::vector<TraceReport>& arr, bool trailingComma) {
                    f << "  \"" << key << "\": [\n";
                    for (std::size_t i = 0; i < arr.size(); ++i) {
                        const auto& t = arr[i];
                        f << "    {\n";
                        f << "      \"fixtureId\": \"" << t.fixtureId << "\",\n";
                        f << "      \"status\": \"" << t.status << "\",\n";
                        f << "      \"checkpointCount\": " << t.checkpointCount << ",\n";
                        f << "      \"tolerance\": " << t.tolerance << ",\n";
                        f << "      \"pointerMismatchCount\": " << t.pointerMismatchCount << ",\n";
                        f << "      \"maxOutputDiff\": " << t.maxOutputDiff << ",\n";
                        f << "      \"maxDiffuserDiff\": " << t.maxDiffuserDiff << ",\n";
                        f << "      \"maxFdnReadDiff\": " << t.maxFdnReadDiff << ",\n";
                        f << "      \"maxFdnAbsorbedDiff\": " << t.maxFdnAbsorbedDiff << ",\n";
                        f << "      \"maxFdnFilterStateDiff\": " << t.maxFdnFilterStateDiff << ",\n";
                        f << "      \"maxFdnPhaseDiff\": " << t.maxFdnPhaseDiff << ",\n";
                        f << "      \"maxFdnDelayDiff\": " << t.maxFdnDelayDiff << ",\n";
                        f << "      \"maxFdnWrittenDiff\": " << t.maxFdnWrittenDiff << ",\n";
                        f << "      \"maxOverallDiff\": " << t.maxOverallDiff << "\n";
                        f << "    }" << (i + 1 < arr.size() ? "," : "") << "\n";
                    }
                    f << "  ]" << (trailingComma ? "," : "") << "\n";
                };
                writeTraces("referencePrecisionTraces", refTraces, true);
                writeTraces("embeddedFloat32Traces", f32Traces, false);
                f << "}\n";
            }
        }

        // Primary CPP.1 gate: ReferencePrecision must pass 13/13 supported fixtures + 4/4 supported traces
        return refQualified ? 0 : 1;
    } catch (const std::exception& ex) {
        std::cerr << "[ERROR] fixture_runner: " << ex.what() << "\n";
        return 2;
    }
}

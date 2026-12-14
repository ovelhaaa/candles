#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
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
    std::uint32_t s = 0xCAFEBABEu;
    float nextBipolar() {
        std::uint32_t x = s;
        x ^= x << 13; x ^= x >> 17; x ^= x << 5;
        s = x;
        return (static_cast<float>(x) / 2147483648.0f) - 1.0f;
    }
};

void writeLe16(std::ofstream& f, std::uint16_t v) {
    char b[2] = { static_cast<char>(v & 0xffu), static_cast<char>((v >> 8) & 0xffu) };
    f.write(b, 2);
}

void writeLe32(std::ofstream& f, std::uint32_t v) {
    char b[4] = {
        static_cast<char>(v & 0xffu),
        static_cast<char>((v >> 8) & 0xffu),
        static_cast<char>((v >> 16) & 0xffu),
        static_cast<char>((v >> 24) & 0xffu)
    };
    f.write(b, 4);
}

bool writeWavFloat32Stereo(
    const std::string& path,
    const std::vector<float>& L,
    const std::vector<float>& R,
    std::uint32_t sampleRate) {
    std::ofstream f(path, std::ios::binary);
    if (!f) return false;
    const std::uint32_t numFrames = static_cast<std::uint32_t>(L.size());
    const std::uint16_t channels = 2u;
    const std::uint16_t bitsPerSample = 32u;
    const std::uint32_t dataBytes = numFrames * channels * 4u;

    f.write("RIFF", 4);
    writeLe32(f, 36u + dataBytes);
    f.write("WAVE", 4);
    f.write("fmt ", 4);
    writeLe32(f, 16u);
    writeLe16(f, 3u); // IEEE float
    writeLe16(f, channels);
    writeLe32(f, sampleRate);
    writeLe32(f, sampleRate * channels * 4u);
    writeLe16(f, channels * 4u);
    writeLe16(f, bitsPerSample);
    f.write("data", 4);
    writeLe32(f, dataBytes);

    std::vector<float> interleaved(static_cast<std::size_t>(numFrames) * 2u);
    for (std::uint32_t i = 0; i < numFrames; ++i) {
        interleaved[i * 2u] = L[i];
        interleaved[i * 2u + 1u] = R[i];
    }
    f.write(reinterpret_cast<const char*>(interleaved.data()), static_cast<std::streamsize>(dataBytes));
    return f.good();
}

bool writePlanarF32Le(
    const std::string& path,
    const std::vector<float>& L,
    const std::vector<float>& R) {
    std::ofstream f(path, std::ios::binary);
    if (!f) return false;
    f.write(reinterpret_cast<const char*>(L.data()), static_cast<std::streamsize>(L.size() * sizeof(float)));
    f.write(reinterpret_cast<const char*>(R.data()), static_cast<std::streamsize>(R.size() * sizeof(float)));
    return f.good();
}

bool readWavSimple(
    const std::string& path,
    std::vector<float>& L,
    std::vector<float>& R,
    std::uint32_t& outSampleRate) {
    std::ifstream f(path, std::ios::binary);
    if (!f) return false;
    char riff[12];
    if (!f.read(riff, 12) || std::memcmp(riff, "RIFF", 4) != 0 || std::memcmp(riff + 8, "WAVE", 4) != 0) {
        return false;
    }
    std::uint16_t audioFmt = 0u, channels = 0u, bits = 0u;
    std::uint32_t sr = 0u;
    std::vector<std::uint8_t> data;
    while (f) {
        char id[4];
        std::uint32_t sz = 0u;
        if (!f.read(id, 4) || !f.read(reinterpret_cast<char*>(&sz), 4)) break;
        if (std::memcmp(id, "fmt ", 4) == 0 && sz >= 16u) {
            std::vector<std::uint8_t> fmt(sz);
            f.read(reinterpret_cast<char*>(fmt.data()), static_cast<std::streamsize>(sz));
            std::memcpy(&audioFmt, fmt.data() + 0, 2);
            std::memcpy(&channels, fmt.data() + 2, 2);
            std::memcpy(&sr, fmt.data() + 4, 4);
            std::memcpy(&bits, fmt.data() + 14, 2);
        } else if (std::memcmp(id, "data", 4) == 0) {
            data.resize(sz);
            f.read(reinterpret_cast<char*>(data.data()), static_cast<std::streamsize>(sz));
        } else {
            f.seekg(static_cast<std::streamoff>(sz), std::ios::cur);
        }
    }
    if (data.empty() || channels == 0u || channels > 2u) return false;
    outSampleRate = sr;
    const std::size_t bytesPerSample = bits / 8u;
    const std::size_t numFrames = data.size() / (channels * bytesPerSample);
    L.resize(numFrames);
    R.resize(numFrames);
    for (std::size_t i = 0; i < numFrames; ++i) {
        float ch[2] = {0.0f, 0.0f};
        for (std::uint16_t c = 0; c < channels; ++c) {
            const std::size_t off = (i * channels + c) * bytesPerSample;
            if (audioFmt == 3u && bits == 32u) {
                std::memcpy(&ch[c], data.data() + off, 4);
            } else if (audioFmt == 1u && bits == 16u) {
                std::int16_t v = 0;
                std::memcpy(&v, data.data() + off, 2);
                ch[c] = static_cast<float>(v) / 32768.0f;
            } else if (audioFmt == 1u && bits == 24u) {
                std::int32_t v = (static_cast<std::int32_t>(data[off]) |
                                 (static_cast<std::int32_t>(data[off + 1]) << 8) |
                                 (static_cast<std::int32_t>(data[off + 2]) << 16));
                if (v & 0x800000) v |= ~0xffffff;
                ch[c] = static_cast<float>(v) / 8388608.0f;
            }
        }
        L[i] = ch[0];
        R[i] = (channels == 2u) ? ch[1] : ch[0];
    }
    return true;
}

void generateStimulus(
    const std::string& kind,
    std::size_t numSamples,
    double freqHz,
    std::vector<float>& inL,
    std::vector<float>& inR) {
    constexpr double kSr = 48000.0;
    constexpr double kTwoPi = 6.28318530717958647692;
    inL.assign(numSamples, 0.0f);
    inR.assign(numSamples, 0.0f);

    if (kind == "impulse") {
        if (numSamples > 0) { inL[0] = 1.0f; inR[0] = 1.0f; }
    } else if (kind == "left-impulse") {
        if (numSamples > 0) { inL[0] = 1.0f; inR[0] = 0.0f; }
    } else if (kind == "right-impulse") {
        if (numSamples > 0) { inL[0] = 0.0f; inR[0] = 1.0f; }
    } else if (kind == "sine") {
        for (std::size_t n = 0; n < numSamples; ++n) {
            const float s = 0.25f * static_cast<float>(std::sin(kTwoPi * freqHz * static_cast<double>(n) / kSr));
            inL[n] = s;
            inR[n] = s;
        }
    } else if (kind == "noise") {
        XorShift32 rng{};
        const std::size_t burst = std::min<std::size_t>(numSamples, 4800u);
        for (std::size_t n = 0; n < burst; ++n) {
            const float env = std::sin(3.14159265f * static_cast<float>(n) / static_cast<float>(burst));
            inL[n] = 0.35f * env * rng.nextBipolar();
            inR[n] = 0.35f * env * rng.nextBipolar();
        }
    } else if (kind == "multitone") {
        const double freqs[] = {125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0};
        const std::size_t dur = std::min<std::size_t>(numSamples, 24000u);
        for (std::size_t n = 0; n < dur; ++n) {
            double s = 0.0;
            for (double f : freqs) s += std::sin(kTwoPi * f * static_cast<double>(n) / kSr);
            const float v = static_cast<float>((0.3 / 7.0) * s);
            inL[n] = v;
            inR[n] = v;
        }
    } else if (kind == "pluck") {
        const std::size_t dur = std::min<std::size_t>(numSamples, 24000u);
        for (std::size_t n = 0; n < dur; ++n) {
            const double t = static_cast<double>(n) / kSr;
            const double env = std::exp(-9.0 * t);
            const double s = env * (0.6 * std::sin(kTwoPi * 220.0 * t) +
                                    0.3 * std::sin(kTwoPi * 440.0 * t) +
                                    0.15 * std::sin(kTwoPi * 660.0 * t) +
                                    0.08 * std::sin(kTwoPi * 1100.0 * t));
            inL[n] = static_cast<float>(s * 0.7);
            inR[n] = static_cast<float>(s * 0.55);
        }
    } else if (kind == "chord") {
        const double freqs[] = {261.63, 329.63, 392.00, 493.88}; // Cmaj7
        const std::size_t dur = std::min<std::size_t>(numSamples, 48000u);
        for (std::size_t n = 0; n < dur; ++n) {
            const double t = static_cast<double>(n) / kSr;
            const double attack = std::min(1.0, t / 0.04);
            const double decay = std::exp(-2.8 * t);
            double sL = 0.0, sR = 0.0;
            for (std::size_t k = 0; k < 4; ++k) {
                const double w = std::sin(kTwoPi * freqs[k] * t);
                sL += w * ((k % 2 == 0) ? 0.25 : 0.15);
                sR += w * ((k % 2 == 1) ? 0.25 : 0.15);
            }
            inL[n] = static_cast<float>(attack * decay * sL);
            inR[n] = static_cast<float>(attack * decay * sR);
        }
    }
}

template <typename Precision>
int renderWithProfile(
    const SignatureConfig& cfg,
    const SignatureParameters& params,
    std::size_t blockSize,
    const std::vector<float>& inL,
    const std::vector<float>& inR,
    std::vector<float>& outL,
    std::vector<float>& outR) {
    const auto req = SignatureSelective<Precision>::requiredMemory(cfg);
    alignas(64) std::vector<std::uint8_t> arena(req.bytes, 0u);

    SignatureSelective<Precision> rev;
    const PrepareStatus ps = rev.prepare(cfg, arena.data(), arena.size());
    if (ps != PrepareStatus::Ok) {
        std::cerr << "[ERROR] prepare failed: " << toString(ps) << "\n";
        return 1;
    }
    const UpdateStatus us = rev.setParameters(params);
    if (us == UpdateStatus::Invalid || us == UpdateStatus::Unsupported) {
        std::cerr << "[ERROR] setParameters rejected: " << toString(us) << "\n";
        return 1;
    }

    const std::size_t N = inL.size();
    outL.assign(N, 0.0f);
    outR.assign(N, 0.0f);
    std::size_t pos = 0u;
    while (pos < N) {
        const std::size_t chunk = std::min(blockSize, N - pos);
        rev.processBlock(inL.data() + pos, inR.data() + pos, outL.data() + pos, outR.data() + pos, chunk);
        pos += chunk;
    }

    double peakL = 0.0, peakR = 0.0, sumSqL = 0.0, sumSqR = 0.0;
    for (std::size_t i = 0; i < N; ++i) {
        peakL = std::max(peakL, static_cast<double>(std::abs(outL[i])));
        peakR = std::max(peakR, static_cast<double>(std::abs(outR[i])));
        sumSqL += static_cast<double>(outL[i]) * static_cast<double>(outL[i]);
        sumSqR += static_cast<double>(outR[i]) * static_cast<double>(outR[i]);
    }
    const double rmsL = std::sqrt(sumSqL / static_cast<double>(N));
    const double rmsR = std::sqrt(sumSqR / static_cast<double>(N));
    std::cout << "[RENDER] profile=" << Precision::kProfileName
              << " samples=" << N << " blockSize=" << blockSize
              << " peak=(" << std::fixed << std::setprecision(5) << peakL << ", " << peakR << ")"
              << " rms=(" << rmsL << ", " << rmsR << ")\n";
    return 0;
}

void printHelp() {
    std::cout << "signature_render — Candles Signature Selective v1.0.0 Native Renderer\n"
              << "Usage:\n"
              << "  signature_render [--impulse|--left-impulse|--right-impulse|--noise|--multitone|--pluck|--chord|--sine]\n"
              << "                   [--input <in.wav>] [--output <out.wav>] [--raw-pcm <out.f32le.bin>]\n"
              << "                   [--profile reference|float32] [--duration <sec>] [--samples <n>]\n"
              << "                   [--freq <hz>] [--block-size <n>] [--static] [--smooth]\n"
              << "                   [--decay <sec>] [--damping <0..1>] [--bass-decay <0.5..1.35>]\n"
              << "                   [--mod-amount <0..1>] [--mod-rate <hz>] [--mix <0..1>] [--master-gain <g>]\n";
}

} // namespace

int main(int argc, char** argv) {
    std::string stimulus = "impulse";
    std::string inputWav;
    std::string outputWav;
    std::string rawPcmPath;
    std::string profile = "reference";
    double durationSec = 5.0;
    std::size_t explicitSamples = 0u;
    double freqHz = 440.0;
    std::size_t blockSize = 128u;

    SignatureConfig cfg{};
    SignatureParameters params = defaultMusicalParameters();

    for (int i = 1; i < argc; ++i) {
        const std::string a = argv[i];
        if (a == "--help" || a == "-h") { printHelp(); return 0; }
        else if (a == "--impulse") stimulus = "impulse";
        else if (a == "--left-impulse") stimulus = "left-impulse";
        else if (a == "--right-impulse") stimulus = "right-impulse";
        else if (a == "--noise") stimulus = "noise";
        else if (a == "--multitone") stimulus = "multitone";
        else if (a == "--pluck") stimulus = "pluck";
        else if (a == "--chord") stimulus = "chord";
        else if (a == "--sine") stimulus = "sine";
        else if (a == "--static") cfg.staticMode = true;
        else if (a == "--smooth") cfg.enableParamSmoothing = true;
        else if (a == "--input" && i + 1 < argc) inputWav = argv[++i];
        else if (a == "--output" && i + 1 < argc) outputWav = argv[++i];
        else if (a == "--raw-pcm" && i + 1 < argc) rawPcmPath = argv[++i];
        else if (a == "--profile" && i + 1 < argc) profile = argv[++i];
        else if (a == "--duration" && i + 1 < argc) durationSec = std::stod(argv[++i]);
        else if (a == "--samples" && i + 1 < argc) explicitSamples = static_cast<std::size_t>(std::stoull(argv[++i]));
        else if (a == "--freq" && i + 1 < argc) freqHz = std::stod(argv[++i]);
        else if (a == "--block-size" && i + 1 < argc) blockSize = static_cast<std::size_t>(std::stoull(argv[++i]));
        else if (a == "--decay" && i + 1 < argc) params.decaySec = std::stod(argv[++i]);
        else if (a == "--damping" && i + 1 < argc) params.damping = std::stod(argv[++i]);
        else if (a == "--bass-decay" && i + 1 < argc) params.bassDecay = std::stod(argv[++i]);
        else if (a == "--mod-amount" && i + 1 < argc) params.modAmount = std::stod(argv[++i]);
        else if (a == "--mod-rate" && i + 1 < argc) params.modRateHz = std::stod(argv[++i]);
        else if (a == "--mix" && i + 1 < argc) params.mix = std::stod(argv[++i]);
        else if (a == "--master-gain" && i + 1 < argc) cfg.masterGain = std::stod(argv[++i]);
    }

    std::vector<float> inL, inR;
    if (!inputWav.empty()) {
        std::uint32_t sr = 0u;
        if (!readWavSimple(inputWav, inL, inR, sr)) {
            std::cerr << "[ERROR] Failed to read WAV file: " << inputWav << "\n";
            return 1;
        }
        if (sr != 48000u) {
            std::cerr << "[ERROR] Input WAV must be 48000 Hz (got " << sr << " Hz)\n";
            return 1;
        }
        const std::size_t tailSamples = static_cast<std::size_t>(std::llround(durationSec * 48000.0));
        if (inL.size() < tailSamples) {
            inL.resize(tailSamples, 0.0f);
            inR.resize(tailSamples, 0.0f);
        }
    } else {
        const std::size_t numSamples = (explicitSamples > 0u)
            ? explicitSamples
            : static_cast<std::size_t>(std::llround(durationSec * 48000.0));
        generateStimulus(stimulus, numSamples, freqHz, inL, inR);
    }

    cfg.maxBlockSize = static_cast<std::uint32_t>(blockSize);
    std::vector<float> outL, outR;
    int rc = 0;
    if (profile == "float32") {
        rc = renderWithProfile<EmbeddedFloat32>(cfg, params, blockSize, inL, inR, outL, outR);
    } else {
        rc = renderWithProfile<ReferencePrecision>(cfg, params, blockSize, inL, inR, outL, outR);
    }
    if (rc != 0) return rc;

    if (!outputWav.empty()) {
        if (!writeWavFloat32Stereo(outputWav, outL, outR, 48000u)) {
            std::cerr << "[ERROR] Failed to write WAV: " << outputWav << "\n";
            return 1;
        }
    }
    if (!rawPcmPath.empty()) {
        if (!writePlanarF32Le(rawPcmPath, outL, outR)) {
            std::cerr << "[ERROR] Failed to write raw PCM: " << rawPcmPath << "\n";
            return 1;
        }
    }
    return 0;
}

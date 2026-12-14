#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>

#include "SignatureSelectiveV1Config.hpp"
#include "candles/dsp/Allpass.hpp"
#include "candles/dsp/FirstOrderShelf.hpp"
#include "candles/dsp/FractionalDelay.hpp"
#include "candles/dsp/Hadamard.hpp"
#include "candles/dsp/ParameterSmoother.hpp"
#include "candles/dsp/RingBuffer.hpp"
#include "candles/dsp/SineOscillator.hpp"
#include "candles/signature/PrecisionTraits.hpp"
#include "candles/signature/SignatureConfig.hpp"
#include "candles/signature/SignatureParameters.hpp"
#include "candles/signature/SignatureResources.hpp"
#include "candles/signature/SignatureTrace.hpp"

namespace candles::signature {

/// Portable, headless, zero-allocation C++17 implementation of Candles Signature Selective v1.0.0
/// (Algorithm ID: sig-v1-selective, Reference Package v1.1.0, Digest: d51aa57d1684f24730c1aa5685b7f4da).
///
/// Templated on PrecisionTraits:
///   - ReferencePrecision: Float32 delay RAM + Float64 states/coeffs/oscillators/accumulators.
///   - EmbeddedFloat32:    Float32 delay RAM + Float32 states/coeffs/oscillators/accumulators.
///
/// Real-Time Contract:
///   - Zero heap allocations in prepare(), reset(), setParameters(), setRawParameter(),
///     processSample(), and processBlock().
///   - Caller owns the contiguous delay-RAM arena sized via requiredMemory().
///   - No virtual dispatch, no exceptions, no locks, no I/O, no external dependencies.
template <typename Precision = ReferencePrecision>
class SignatureSelective {
public:
    using Scalar = typename Precision::Scalar;
    using PhaseScalar = typename Precision::PhaseScalar;
    using Cfg = generated::SignatureSelectiveV1Config;

    static constexpr std::size_t kInDiffStages = Cfg::kInDiffStages;
    static constexpr std::size_t kOutDiffStages = Cfg::kOutDiffStages;
    static constexpr std::size_t kFdnDimension = Cfg::kFdnDimension;

    SignatureSelective() noexcept = default;

    /// Query exact contiguous delay-RAM arena requirement (21,936 bytes = 5,484 Float32 samples).
    static constexpr MemoryRequirement requiredMemory(const SignatureConfig& /*config*/ = {}) noexcept {
        MemoryRequirement req{};
        req.bytes = Cfg::kTotalDelayRamBytes;
        req.alignment = 64u;
        req.delayRamBytes = Cfg::kTotalDelayRamBytes;
        req.inDiffDelayBytes = Cfg::kInDiffStereoDelayBytes;
        req.fdnDelayBytes = Cfg::kFdnMonoDelayBytes;
        req.outDiffDelayBytes = Cfg::kOutDiffStereoDelayBytes;
        req.totalDelaySamples = Cfg::kTotalDelaySamplesFloat32;
        return req;
    }

    /// Initialize instance against a caller-owned memory arena. Performs zero dynamic allocations.
    PrepareStatus prepare(
        const SignatureConfig& config,
        void* externalMemory,
        std::size_t memoryBytes) noexcept {
        prepared_ = false;

        if (!std::isfinite(config.sampleRate) || config.sampleRate <= 0.0) {
            return PrepareStatus::InvalidSampleRate;
        }
        if (std::abs(config.sampleRate - Cfg::kSampleRate) > 1e-6) {
            return PrepareStatus::UnsupportedSampleRate;
        }
        if (config.maxBlockSize == 0u) {
            return PrepareStatus::InvalidBlockSize;
        }
        if (externalMemory == nullptr) {
            return PrepareStatus::NullMemory;
        }
        const MemoryRequirement req = requiredMemory(config);
        if (memoryBytes < req.bytes) {
            return PrepareStatus::InsufficientMemory;
        }
        const std::uintptr_t addr = reinterpret_cast<std::uintptr_t>(externalMemory);
        if ((addr % alignof(float)) != 0u) {
            return PrepareStatus::MisalignedMemory;
        }

        config_ = config;
        arena_ = static_cast<float*>(externalMemory);
        arenaBytes_ = req.bytes;
        std::memset(arena_, 0, arenaBytes_);

        // Exact contiguous Float32 delay layout matching reference/signature/v1.1/delay-layout.json:
        //   [in_diff L: 653][in_diff R: 653][fdn mono: 3486][out_diff L: 346][out_diff R: 346]
        float* ptr = arena_;
        float* inDiffL = ptr;
        ptr += Cfg::kInDiffCapacityPerChannel;
        float* inDiffR = ptr;
        ptr += Cfg::kInDiffCapacityPerChannel;
        float* fdnMono = ptr;
        ptr += Cfg::kFdnTotalCapacitySamples;
        float* outDiffL = ptr;
        ptr += Cfg::kOutDiffCapacityPerChannel;
        float* outDiffR = ptr;
        // ptr + Cfg::kOutDiffCapacityPerChannel == arena_ + 5484

        inDiff_.configure(
            inDiffL,
            inDiffR,
            Cfg::kInDiffStageOffsets,
            Cfg::kInDiffDelaysL,
            Cfg::kInDiffDelaysR,
            Cfg::kInDiffStageGains);

        outDiff_.configure(
            outDiffL,
            outDiffR,
            Cfg::kOutDiffStageOffsets,
            Cfg::kOutDiffDelaysL,
            Cfg::kOutDiffDelaysR,
            Cfg::kOutDiffStageGains);

        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            fdnLines_[i].attach(fdnMono + Cfg::kFdnOffsets[i], Cfg::kFdnCapacities[i]);
            nominalDelays_[i] = Cfg::kFdnNominalDelays[i];
            capacities_[i] = Cfg::kFdnCapacities[i];
            modActive_[i] = Cfg::kModLines[i].active;
            modRateMultipliers_[i] = Cfg::kModLines[i].rateMultiplier;
            modMinCausal_[i] = static_cast<Scalar>(Cfg::kMinCausalCubicDelaySamples);
            modMaxDelay_[i] = static_cast<Scalar>(static_cast<double>(Cfg::kFdnCapacities[i] - 3u));
        }

        for (std::size_t i = 0u; i < 8u; ++i) {
            matB_[i] = static_cast<Scalar>(Cfg::kMatrixB[i]);
            matC_[i] = static_cast<Scalar>(Cfg::kMatrixC[i]);
        }

        masterGain_ = static_cast<Scalar>(config_.masterGain);
        staticMode_ = config_.staticMode;

        // Precompute exact smoothing alphas
        absSmoothAlpha_ = dsp::computeSmoothingCoeff<Scalar>(Cfg::kAbsorptionSmoothTauMs, config_.sampleRate);
        modDepthSmoothAlpha_ = dsp::computeSmoothingCoeff<Scalar>(Cfg::kModDepthSmoothTauMs, config_.sampleRate);

        // Initialize default internal/musical parameters to exact frozen reference state
        internalParams_ = defaultInternalParameters();
        musicalParams_ = defaultMusicalParameters();
        outDryMix_ = static_cast<Scalar>(0.0);
        outWetMix_ = static_cast<Scalar>(1.0);
        fdnDryMix_ = static_cast<Scalar>(Cfg::kDefaultDryMix);
        fdnWetMix_ = static_cast<Scalar>(Cfg::kDefaultWetMix);

        snapAbsorptionSmoothersToTarget();
        recomputeAbsorptionCoeffsFromSmooth();
        configureOscillatorsFromInternal();

        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            const Scalar dSamples = modActive_[i]
                ? static_cast<Scalar>(Cfg::kModLines[i].depthSamples)
                : static_cast<Scalar>(0.0);
            modDepthTargetSamples_[i] = dSamples;
            modDepthCurrSamples_[i] = dSamples;
        }

        samplesProcessedTotal_ = 0u;
        samplesProcessedSinceReset_ = 0u;
        resetCount_ = 0u;
        nonFiniteCount_ = 0u;
        overflowCount_ = 0u;
        peakAbsL_ = 0.0;
        peakAbsR_ = 0.0;

        prepared_ = true;
        return PrepareStatus::Ok;
    }

    bool isPrepared() const noexcept { return prepared_; }

    /// Deterministically zero all delay buffers and filter states, reset write pointers,
    /// and restore initial oscillator phases (exact CausalExecutor.reset() parity).
    void reset() noexcept {
        if (!prepared_) {
            return;
        }
        inDiff_.reset();
        outDiff_.reset();
        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            fdnLines_[i].reset();
            sec1State_[i].reset();
            sec2State_[i].reset();
            osc_[i].reset();
            modDepthCurrSamples_[i] = modDepthTargetSamples_[i];
        }
        snapAbsorptionSmoothersToTarget();
        recomputeAbsorptionCoeffsFromSmooth();

        samplesProcessedSinceReset_ = 0u;
        ++resetCount_;
        peakAbsL_ = 0.0;
        peakAbsR_ = 0.0;
    }

    /// Enable or disable modulation fast-path (for static vs modulated experiments).
    void setStaticMode(bool enabled) noexcept {
        staticMode_ = enabled;
    }

    bool isStaticMode() const noexcept {
        return staticMode_;
    }

    /// Musical control API. Validates atomically before applying; rejects Freeze cleanly
    /// with UpdateStatus::Unsupported without mutating any internal state.
    UpdateStatus setParameters(const SignatureParameters& params) noexcept {
        if (!prepared_) {
            return UpdateStatus::NotPrepared;
        }
        const MappedParametersResult mapped = mapMusicalToInternal(params, config_.mixLaw);
        if (mapped.status == UpdateStatus::Unsupported || mapped.status == UpdateStatus::Invalid) {
            return mapped.status;
        }

        musicalParams_ = mapped.effectiveMusical;
        const bool absorptionChanged =
            (mapped.internal.rt60Sec != internalParams_.rt60Sec) ||
            (mapped.internal.hfDecayRatio != internalParams_.hfDecayRatio) ||
            (mapped.internal.lfDecayRatio != internalParams_.lfDecayRatio);

        internalParams_.rt60Sec = mapped.internal.rt60Sec;
        internalParams_.hfDecayRatio = mapped.internal.hfDecayRatio;
        internalParams_.lfDecayRatio = mapped.internal.lfDecayRatio;
        internalParams_.modDepthMs = mapped.internal.modDepthMs;
        internalParams_.modRateHz = mapped.internal.modRateHz;
        internalParams_.dryMix = mapped.internal.dryMix;
        internalParams_.wetMix = mapped.internal.wetMix;

        outDryMix_ = static_cast<Scalar>(mapped.internal.dryMix);
        outWetMix_ = static_cast<Scalar>(mapped.internal.wetMix);

        if (absorptionChanged) {
            applyAbsorptionTargetUpdate();
        }
        applyModRateUpdate(internalParams_.modRateHz);
        applyModDepthUpdate(internalParams_.modDepthMs);

        return mapped.status;
    }

    /// Low-level DSP parameter API for exact fixture automation and laboratory sweeps.
    UpdateStatus setRawParameter(RawParameterId id, double value) noexcept {
        if (!prepared_) {
            return UpdateStatus::NotPrepared;
        }
        if (!std::isfinite(value)) {
            return UpdateStatus::Invalid;
        }

        switch (id) {
            case RawParameterId::Freeze:
                if (value > 0.5) {
                    return UpdateStatus::Unsupported;
                }
                return UpdateStatus::Ok;

            case RawParameterId::Rt60Sec: {
                const double clamped = std::clamp(value, Cfg::kRuntimeDecayMinSec, Cfg::kRuntimeDecayMaxSec);
                const bool wasClamped = (clamped != value);
                internalParams_.rt60Sec = clamped;
                musicalParams_ = mapInternalToMusical(internalParams_);
                applyAbsorptionTargetUpdate();
                return wasClamped ? UpdateStatus::Clamped : UpdateStatus::Ok;
            }

            case RawParameterId::HfDecayRatio: {
                const double clamped = std::clamp(value, 0.05, 2.0);
                const bool wasClamped = (clamped != value);
                internalParams_.hfDecayRatio = clamped;
                musicalParams_ = mapInternalToMusical(internalParams_);
                applyAbsorptionTargetUpdate();
                return wasClamped ? UpdateStatus::Clamped : UpdateStatus::Ok;
            }

            case RawParameterId::LfDecayRatio: {
                const double clamped = std::clamp(value, 0.1, 2.5);
                const bool wasClamped = (clamped != value);
                internalParams_.lfDecayRatio = clamped;
                musicalParams_ = mapInternalToMusical(internalParams_);
                applyAbsorptionTargetUpdate();
                return wasClamped ? UpdateStatus::Clamped : UpdateStatus::Ok;
            }

            case RawParameterId::LfCrossoverHz: {
                const double maxLf = internalParams_.hfCrossoverHz * 0.55;
                const double clamped = std::clamp(value, 40.0, maxLf);
                const bool wasClamped = (clamped != value);
                internalParams_.lfCrossoverHz = clamped;
                applyAbsorptionTargetUpdate();
                return wasClamped ? UpdateStatus::Clamped : UpdateStatus::Ok;
            }

            case RawParameterId::HfCrossoverHz: {
                const double clamped = std::clamp(value, 500.0, config_.sampleRate * 0.45);
                const bool wasClamped = (clamped != value);
                internalParams_.hfCrossoverHz = clamped;
                applyAbsorptionTargetUpdate();
                return wasClamped ? UpdateStatus::Clamped : UpdateStatus::Ok;
            }

            case RawParameterId::ModDepthMs: {
                const double clamped = std::clamp(value, 0.0, Cfg::kMaxHotModDepthMs);
                const bool wasClamped = (clamped != value);
                internalParams_.modDepthMs = clamped;
                musicalParams_ = mapInternalToMusical(internalParams_);
                applyModDepthUpdate(clamped);
                return wasClamped ? UpdateStatus::Clamped : UpdateStatus::Ok;
            }

            case RawParameterId::ModRateHz: {
                const double clamped = std::clamp(value, 0.0, 20.0);
                const bool wasClamped = (clamped != value);
                internalParams_.modRateHz = clamped;
                musicalParams_ = mapInternalToMusical(internalParams_);
                applyModRateUpdate(clamped);
                return wasClamped ? UpdateStatus::Clamped : UpdateStatus::Ok;
            }

            case RawParameterId::Mix: {
                const double clamped = std::clamp(value, 0.0, 1.0);
                const bool wasClamped = (clamped != value);
                SignatureParameters p = musicalParams_;
                p.mix = clamped;
                const auto mapped = mapMusicalToInternal(p, config_.mixLaw);
                internalParams_.dryMix = mapped.internal.dryMix;
                internalParams_.wetMix = mapped.internal.wetMix;
                outDryMix_ = static_cast<Scalar>(mapped.internal.dryMix);
                outWetMix_ = static_cast<Scalar>(mapped.internal.wetMix);
                musicalParams_.mix = clamped;
                return wasClamped ? UpdateStatus::Clamped : UpdateStatus::Ok;
            }

            case RawParameterId::DryMix: {
                const double clamped = std::clamp(value, 0.0, 1.0);
                const bool wasClamped = (clamped != value);
                internalParams_.dryMix = clamped;
                outDryMix_ = static_cast<Scalar>(clamped);
                return wasClamped ? UpdateStatus::Clamped : UpdateStatus::Ok;
            }

            case RawParameterId::WetMix: {
                const double clamped = std::clamp(value, 0.0, 1.0);
                const bool wasClamped = (clamped != value);
                internalParams_.wetMix = clamped;
                outWetMix_ = static_cast<Scalar>(clamped);
                return wasClamped ? UpdateStatus::Clamped : UpdateStatus::Ok;
            }
        }
        return UpdateStatus::Invalid;
    }

    const SignatureParameters& musicalParameters() const noexcept { return musicalParams_; }
    const InternalDspParameters& internalParameters() const noexcept { return internalParams_; }
    const SignatureConfig& config() const noexcept { return config_; }

    /// Process one stereo sample pair. Zero dynamic allocation, zero locks, zero I/O.
    inline void processSample(float inL, float inR, float& outL, float& outR) noexcept {
        if (!prepared_) {
            outL = 0.0f;
            outR = 0.0f;
            return;
        }

        const Scalar xL = static_cast<Scalar>(inL);
        const Scalar xR = static_cast<Scalar>(inR);

        // 1. Input Diffuser (3 stereo Schroeder allpass stages)
        Scalar diffInL = static_cast<Scalar>(0.0);
        Scalar diffInR = static_cast<Scalar>(0.0);
        inDiff_.processSample(xL, xR, diffInL, diffInR);

        // 2. FDN READ_STATE (strictly causal: read delay state BEFORE writing current input)
        if (absSmoothingActive_) {
            stepAbsorptionSmoother();
        }

        std::array<Scalar, kFdnDimension> rawDelayed{};
        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            if (!staticMode_ && modActive_[i]) {
                if (modDepthCurrSamples_[i] != modDepthTargetSamples_[i]) {
                    const Scalar alpha = config_.enableParamSmoothing ? modDepthSmoothAlpha_ : static_cast<Scalar>(1.0);
                    modDepthCurrSamples_[i] += alpha * (modDepthTargetSamples_[i] - modDepthCurrSamples_[i]);
                    if (std::abs(modDepthTargetSamples_[i] - modDepthCurrSamples_[i]) < static_cast<Scalar>(1e-5)) {
                        modDepthCurrSamples_[i] = modDepthTargetSamples_[i];
                    }
                }
                const Scalar currD = modDepthCurrSamples_[i];
                if (currD > static_cast<Scalar>(0.0)) {
                    const Scalar q = osc_[i].tick();
                    const Scalar m0 = static_cast<Scalar>(nominalDelays_[i]);
                    Scalar dInst = m0 + q * currD;
                    if (dInst < modMinCausal_[i]) {
                        dInst = modMinCausal_[i];
                    } else if (dInst > modMaxDelay_[i]) {
                        dInst = modMaxDelay_[i];
                    }
                    rawDelayed[i] = dsp::readDelayCubic<Scalar>(
                        fdnLines_[i].data(),
                        capacities_[i],
                        fdnLines_[i].writePtr(),
                        dInst);
                    continue;
                }
            }
            rawDelayed[i] = static_cast<Scalar>(fdnLines_[i].readInt(nominalDelays_[i]));
        }

        // PRE_ABSORPTION_TAP stereo extraction C (2x4)
        Scalar preMixWetL = static_cast<Scalar>(0.0);
        Scalar preMixWetR = static_cast<Scalar>(0.0);
        dsp::extractStereo4<Scalar>(matC_, rawDelayed, preMixWetL, preMixWetR);

        const Scalar fdnOutL = fdnWetMix_ * preMixWetL + fdnDryMix_ * diffInL;
        const Scalar fdnOutR = fdnWetMix_ * preMixWetR + fdnDryMix_ * diffInR;

        // 3. FDN WRITE_STATE (3-band 1st-order shelf cascade -> Hadamard-4 -> B injection -> Float32 write)
        std::array<Scalar, kFdnDimension> absorbed{};
        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            const Scalar y1 = dsp::processDf2t<Scalar>(rawDelayed[i], sec1_[i], sec1State_[i]);
            absorbed[i] = dsp::processDf2t<Scalar>(y1, sec2_[i], sec2State_[i]);
        }

        std::array<Scalar, kFdnDimension> matrixOut{};
        dsp::applyHadamard4<Scalar>(absorbed, matrixOut);

        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            const Scalar inj = dsp::injectStereoLine<Scalar>(matB_, i, diffInL, diffInR);
            Scalar s = inj + matrixOut[i];
            if (config_.enableOverflowGuard) {
                if (!std::isfinite(s)) {
                    ++nonFiniteCount_;
                    s = static_cast<Scalar>(0.0);
                } else if (std::abs(s) > static_cast<Scalar>(Cfg::kOverflowLimit)) {
                    ++overflowCount_;
                    s = (s > static_cast<Scalar>(0.0))
                        ? static_cast<Scalar>(Cfg::kOverflowLimit)
                        : static_cast<Scalar>(-Cfg::kOverflowLimit);
                }
            }
            fdnLines_[i].writeAndAdvance(static_cast<float>(s));
        }

        // 4. Output Diffuser (2 stereo Schroeder allpass stages)
        Scalar odL = static_cast<Scalar>(0.0);
        Scalar odR = static_cast<Scalar>(0.0);
        outDiff_.processSample(fdnOutL, fdnOutR, odL, odR);

        // 5. Output Mix & Reference Master Gain (0.9)
        Scalar yL = static_cast<Scalar>(0.0);
        Scalar yR = static_cast<Scalar>(0.0);
        if (outDryMix_ == static_cast<Scalar>(0.0) && outWetMix_ == static_cast<Scalar>(1.0)) {
            yL = odL * masterGain_;
            yR = odR * masterGain_;
        } else {
            yL = (outDryMix_ * xL + outWetMix_ * odL) * masterGain_;
            yR = (outDryMix_ * xR + outWetMix_ * odR) * masterGain_;
        }

        outL = static_cast<float>(yL);
        outR = static_cast<float>(yR);

        ++samplesProcessedTotal_;
        ++samplesProcessedSinceReset_;

        if (config_.enableDiagnostics) {
            const double aL = std::abs(static_cast<double>(outL));
            const double aR = std::abs(static_cast<double>(outR));
            if (aL > peakAbsL_) peakAbsL_ = aL;
            if (aR > peakAbsR_) peakAbsR_ = aR;
        }
    }

    /// Process a planar stereo block of arbitrary numSamples (supports in-place or out-of-place).
    void processBlock(
        const float* inL,
        const float* inR,
        float* outL,
        float* outR,
        std::size_t numSamples) noexcept {
        if (!prepared_ || numSamples == 0u || inL == nullptr || inR == nullptr || outL == nullptr || outR == nullptr) {
            return;
        }
        for (std::size_t n = 0u; n < numSamples; ++n) {
            processSample(inL[n], inR[n], outL[n], outR[n]);
        }
    }

    /// Process one stereo sample while capturing an exact CausalExecutor-compatible trace snapshot.
    /// Zero dynamic allocation; intended for trace verification & debugging.
    void processSampleTraced(
        float inL,
        float inR,
        float& outL,
        float& outR,
        TraceSnapshot& trace) noexcept {
        if (!prepared_) {
            outL = 0.0f;
            outR = 0.0f;
            return;
        }

        trace.sampleIndex = samplesProcessedTotal_;
        trace.samplesProcessedSinceReset = samplesProcessedSinceReset_;
        trace.resetCount = resetCount_;
        trace.inputL = static_cast<double>(inL);
        trace.inputR = static_cast<double>(inR);

        const Scalar xL = static_cast<Scalar>(inL);
        const Scalar xR = static_cast<Scalar>(inR);

        // 1. Input Diffuser
        trace.inDiffInputL = static_cast<double>(xL);
        trace.inDiffInputR = static_cast<double>(xR);
        Scalar diffInL = static_cast<Scalar>(0.0);
        Scalar diffInR = static_cast<Scalar>(0.0);
        inDiff_.processSampleTraced(xL, xR, diffInL, diffInR, trace.inDiffStages);
        trace.inDiffOutputL = static_cast<double>(diffInL);
        trace.inDiffOutputR = static_cast<double>(diffInR);

        // Capture FDN BEFORE state
        trace.absSmoothingActiveBefore = absSmoothingActive_;
        trace.fdnInputL = static_cast<double>(diffInL);
        trace.fdnInputR = static_cast<double>(diffInR);
        double totalStoredBefore = 0.0;
        double filterEnergyBefore = 0.0;
        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            auto& lt = trace.fdnLines[i];
            lt.lineIndex = static_cast<std::uint32_t>(i);
            lt.nominalDelaySamples = nominalDelays_[i];
            lt.capacitySamples = capacities_[i];
            lt.modActive = (!staticMode_ && modActive_[i]);
            lt.modDepthTargetSamples = static_cast<double>(modDepthTargetSamples_[i]);
            lt.modDepthCurrSamplesBefore = static_cast<double>(modDepthCurrSamples_[i]);
            lt.modPhaseBefore = static_cast<double>(osc_[i].phase());
            lt.modPhaseInc = static_cast<double>(osc_[i].phaseInc());
            lt.modOscOutput = 0.0;
            lt.writePtrBefore = fdnLines_[i].writePtr();
            lt.s1Z1Before = static_cast<double>(sec1State_[i].z1);
            lt.s1Z2Before = static_cast<double>(sec1State_[i].z2);
            lt.s2Z1Before = static_cast<double>(sec2State_[i].z1);
            lt.s2Z2Before = static_cast<double>(sec2State_[i].z2);
            lt.storedEnergyBefore = fdnLines_[i].storedEnergy();
            totalStoredBefore += lt.storedEnergyBefore;
            filterEnergyBefore += sec1State_[i].stateEnergy() + sec2State_[i].stateEnergy();
        }
        trace.totalStoredEnergyBefore = totalStoredBefore;
        trace.filterStateEnergyBefore = filterEnergyBefore;

        // 2. FDN READ_STATE
        if (absSmoothingActive_) {
            stepAbsorptionSmoother();
        }

        std::array<Scalar, kFdnDimension> rawDelayed{};
        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            auto& lt = trace.fdnLines[i];
            if (!staticMode_ && modActive_[i]) {
                if (modDepthCurrSamples_[i] != modDepthTargetSamples_[i]) {
                    const Scalar alpha = config_.enableParamSmoothing ? modDepthSmoothAlpha_ : static_cast<Scalar>(1.0);
                    modDepthCurrSamples_[i] += alpha * (modDepthTargetSamples_[i] - modDepthCurrSamples_[i]);
                    if (std::abs(modDepthTargetSamples_[i] - modDepthCurrSamples_[i]) < static_cast<Scalar>(1e-5)) {
                        modDepthCurrSamples_[i] = modDepthTargetSamples_[i];
                    }
                }
                const Scalar currD = modDepthCurrSamples_[i];
                if (currD > static_cast<Scalar>(0.0)) {
                    const Scalar q = osc_[i].tick();
                    lt.modOscOutput = static_cast<double>(q);
                    const Scalar m0 = static_cast<Scalar>(nominalDelays_[i]);
                    Scalar dInst = m0 + q * currD;
                    if (dInst < modMinCausal_[i]) dInst = modMinCausal_[i];
                    else if (dInst > modMaxDelay_[i]) dInst = modMaxDelay_[i];
                    std::uint32_t d0 = 0u;
                    Scalar frac = static_cast<Scalar>(0.0);
                    rawDelayed[i] = dsp::readDelayCubic<Scalar>(
                        fdnLines_[i].data(),
                        capacities_[i],
                        fdnLines_[i].writePtr(),
                        dInst,
                        &d0,
                        &frac);
                    lt.instantDelaySamples = static_cast<double>(dInst);
                    lt.intDelayD0 = d0;
                    lt.fracMu = static_cast<double>(frac);
                    lt.readSample = static_cast<double>(rawDelayed[i]);
                    continue;
                }
            }
            rawDelayed[i] = static_cast<Scalar>(fdnLines_[i].readInt(nominalDelays_[i]));
            lt.instantDelaySamples = static_cast<double>(nominalDelays_[i]);
            lt.intDelayD0 = nominalDelays_[i];
            lt.fracMu = 0.0;
            lt.readSample = static_cast<double>(rawDelayed[i]);
        }

        Scalar preMixWetL = static_cast<Scalar>(0.0);
        Scalar preMixWetR = static_cast<Scalar>(0.0);
        dsp::extractStereo4<Scalar>(matC_, rawDelayed, preMixWetL, preMixWetR);
        trace.preMixWetL = static_cast<double>(preMixWetL);
        trace.preMixWetR = static_cast<double>(preMixWetR);

        const Scalar fdnOutL = fdnWetMix_ * preMixWetL + fdnDryMix_ * diffInL;
        const Scalar fdnOutR = fdnWetMix_ * preMixWetR + fdnDryMix_ * diffInR;
        trace.fdnOutputL = static_cast<double>(fdnOutL);
        trace.fdnOutputR = static_cast<double>(fdnOutR);

        // 3. FDN WRITE_STATE
        std::array<Scalar, kFdnDimension> absorbed{};
        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            const Scalar y1 = dsp::processDf2t<Scalar>(rawDelayed[i], sec1_[i], sec1State_[i]);
            absorbed[i] = dsp::processDf2t<Scalar>(y1, sec2_[i], sec2State_[i]);
            trace.fdnLines[i].absorbedSample = static_cast<double>(absorbed[i]);
        }

        std::array<Scalar, kFdnDimension> matrixOut{};
        dsp::applyHadamard4<Scalar>(absorbed, matrixOut);

        double totalStoredAfter = 0.0;
        double filterEnergyAfter = 0.0;
        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            auto& lt = trace.fdnLines[i];
            const Scalar inj = dsp::injectStereoLine<Scalar>(matB_, i, diffInL, diffInR);
            Scalar s = inj + matrixOut[i];
            if (config_.enableOverflowGuard) {
                if (!std::isfinite(s)) {
                    ++nonFiniteCount_;
                    s = static_cast<Scalar>(0.0);
                } else if (std::abs(s) > static_cast<Scalar>(Cfg::kOverflowLimit)) {
                    ++overflowCount_;
                    s = (s > static_cast<Scalar>(0.0))
                        ? static_cast<Scalar>(Cfg::kOverflowLimit)
                        : static_cast<Scalar>(-Cfg::kOverflowLimit);
                }
            }
            const float s32 = static_cast<float>(s);
            fdnLines_[i].writeAndAdvance(s32);

            lt.matrixOutSample = static_cast<double>(matrixOut[i]);
            lt.injectionSample = static_cast<double>(inj);
            lt.writtenSampleFloat64 = static_cast<double>(s);
            lt.writtenSampleFloat32 = static_cast<double>(s32);
            lt.writePtrAfter = fdnLines_[i].writePtr();
            lt.modDepthCurrSamplesAfter = static_cast<double>(modDepthCurrSamples_[i]);
            lt.modPhaseAfter = static_cast<double>(osc_[i].phase());
            lt.s1Z1After = static_cast<double>(sec1State_[i].z1);
            lt.s1Z2After = static_cast<double>(sec1State_[i].z2);
            lt.s2Z1After = static_cast<double>(sec2State_[i].z1);
            lt.s2Z2After = static_cast<double>(sec2State_[i].z2);
            lt.storedEnergyAfter = fdnLines_[i].storedEnergy();
            totalStoredAfter += lt.storedEnergyAfter;
            filterEnergyAfter += sec1State_[i].stateEnergy() + sec2State_[i].stateEnergy();
        }

        trace.absSmoothingActiveAfter = absSmoothingActive_;
        trace.smoothRt60SecAfter = (smoothGammaMid_ > 0.0) ? (1.0 / smoothGammaMid_) : internalParams_.rt60Sec;
        trace.smoothHfRatioAfter = smoothHfRatio_;
        trace.smoothLfRatioAfter = smoothLfRatio_;
        trace.totalStoredEnergyAfter = totalStoredAfter;
        trace.filterStateEnergyAfter = filterEnergyAfter;

        // 4. Output Diffuser
        trace.outDiffInputL = static_cast<double>(fdnOutL);
        trace.outDiffInputR = static_cast<double>(fdnOutR);
        Scalar odL = static_cast<Scalar>(0.0);
        Scalar odR = static_cast<Scalar>(0.0);
        outDiff_.processSampleTraced(fdnOutL, fdnOutR, odL, odR, trace.outDiffStages);
        trace.outDiffOutputL = static_cast<double>(odL);
        trace.outDiffOutputR = static_cast<double>(odR);

        // 5. Output stage
        Scalar yL = (outDryMix_ == static_cast<Scalar>(0.0) && outWetMix_ == static_cast<Scalar>(1.0))
            ? (odL * masterGain_)
            : ((outDryMix_ * xL + outWetMix_ * odL) * masterGain_);
        Scalar yR = (outDryMix_ == static_cast<Scalar>(0.0) && outWetMix_ == static_cast<Scalar>(1.0))
            ? (odR * masterGain_)
            : ((outDryMix_ * xR + outWetMix_ * odR) * masterGain_);

        outL = static_cast<float>(yL);
        outR = static_cast<float>(yR);
        trace.outputL = static_cast<double>(outL);
        trace.outputR = static_cast<double>(outR);

        ++samplesProcessedTotal_;
        ++samplesProcessedSinceReset_;
    }

    ResourceReport resourceReport() const noexcept {
        ResourceReport rep{};
        rep.algorithmId = Cfg::kAlgorithmId;
        rep.algorithmVersion = Cfg::kAlgorithmVersion;
        rep.effectiveConfigDigest = Cfg::kEffectiveConfigDigest;
        rep.precisionProfile = Precision::kProfileName;
        rep.delayRamBytes = Cfg::kTotalDelayRamBytes;
        rep.inDiffDelayBytes = Cfg::kInDiffStereoDelayBytes;
        rep.fdnDelayBytes = Cfg::kFdnMonoDelayBytes;
        rep.outDiffDelayBytes = Cfg::kOutDiffStereoDelayBytes;
        rep.instanceStateBytes = sizeof(SignatureSelective<Precision>);
        rep.totalInstanceRamBytes = rep.delayRamBytes + rep.instanceStateBytes;
        rep.sharedLutRomBytes = Precision::kLutBytes;
        rep.fdnLineCount = kFdnDimension;
        rep.inDiffStages = kInDiffStages;
        rep.outDiffStages = kOutDiffStages;
        rep.activeModulatedLines = Cfg::kModActiveLineCount;
        rep.requiresDynamicAllocation = false;
        rep.isRealTimeSafe = true;
        return rep;
    }

    DiagnosticsSnapshot diagnostics() const noexcept {
        DiagnosticsSnapshot d{};
        d.samplesProcessedTotal = samplesProcessedTotal_;
        d.samplesProcessedSinceReset = samplesProcessedSinceReset_;
        d.resetCount = resetCount_;
        d.nonFiniteCount = nonFiniteCount_;
        d.overflowCount = overflowCount_;
        d.peakAbsL = peakAbsL_;
        d.peakAbsR = peakAbsR_;
        d.staticModeActive = staticMode_;
        if (prepared_) {
            double fdnE = 0.0;
            double filtE = 0.0;
            for (std::size_t i = 0u; i < kFdnDimension; ++i) {
                fdnE += fdnLines_[i].storedEnergy();
                filtE += sec1State_[i].stateEnergy() + sec2State_[i].stateEnergy();
            }
            d.fdnStoredEnergy = fdnE;
            d.fdnFilterStateEnergy = filtE;
            d.diffuserStoredEnergy = inDiff_.storedEnergy() + outDiff_.storedEnergy();
        }
        return d;
    }

private:
    void loadInitialFrozenCoeffs() noexcept {
        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            sec1_[i] = dsp::SosCoeffs<Scalar>{
                static_cast<Scalar>(Cfg::kInitialSec1[i].b0),
                static_cast<Scalar>(Cfg::kInitialSec1[i].b1),
                static_cast<Scalar>(Cfg::kInitialSec1[i].b2),
                static_cast<Scalar>(Cfg::kInitialSec1[i].a1),
                static_cast<Scalar>(Cfg::kInitialSec1[i].a2)
            };
            sec2_[i] = dsp::SosCoeffs<Scalar>{
                static_cast<Scalar>(Cfg::kInitialSec2[i].b0),
                static_cast<Scalar>(Cfg::kInitialSec2[i].b1),
                static_cast<Scalar>(Cfg::kInitialSec2[i].b2),
                static_cast<Scalar>(Cfg::kInitialSec2[i].a1),
                static_cast<Scalar>(Cfg::kInitialSec2[i].a2)
            };
            sec1State_[i].reset();
            sec2State_[i].reset();
        }
    }

    void configureOscillatorsFromInternal() noexcept {
        const Scalar* lut = Precision::sineLut();
        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            const double lineRateHz = internalParams_.modRateHz * modRateMultipliers_[i];
            osc_[i].configure(
                lut,
                Cfg::kModLines[i].initialPhaseNorm,
                lineRateHz / config_.sampleRate);
        }
    }

    void snapAbsorptionSmoothersToTarget() noexcept {
        targetGammaMid_ = 1.0 / internalParams_.rt60Sec;
        targetHfRatio_ = internalParams_.hfDecayRatio;
        targetLfRatio_ = internalParams_.lfDecayRatio;
        targetLfHz_ = internalParams_.lfCrossoverHz;
        targetHfHz_ = internalParams_.hfCrossoverHz;

        smoothGammaMid_ = targetGammaMid_;
        smoothHfRatio_ = targetHfRatio_;
        smoothLfRatio_ = targetLfRatio_;
        smoothLfHz_ = targetLfHz_;
        smoothHfHz_ = targetHfHz_;

        absSmoothingActive_ = false;
        absUpdateCountdown_ = Cfg::kAbsorptionUpdateStrideSamples;
    }

    void applyAbsorptionTargetUpdate() noexcept {
        targetGammaMid_ = 1.0 / internalParams_.rt60Sec;
        targetHfRatio_ = internalParams_.hfDecayRatio;
        targetLfRatio_ = internalParams_.lfDecayRatio;
        targetLfHz_ = internalParams_.lfCrossoverHz;
        targetHfHz_ = internalParams_.hfCrossoverHz;

        if (!config_.enableParamSmoothing) {
            snapAbsorptionSmoothersToTarget();
            recomputeAbsorptionCoeffsFromSmooth();
        } else {
            absSmoothingActive_ = true;
            absUpdateCountdown_ = 1u;
        }
    }

    void stepAbsorptionSmoother() noexcept {
        const double alpha = static_cast<double>(absSmoothAlpha_);
        smoothGammaMid_ += alpha * (targetGammaMid_ - smoothGammaMid_);
        smoothHfRatio_ += alpha * (targetHfRatio_ - smoothHfRatio_);
        smoothLfRatio_ += alpha * (targetLfRatio_ - smoothLfRatio_);
        smoothLfHz_ += alpha * (targetLfHz_ - smoothLfHz_);
        smoothHfHz_ += alpha * (targetHfHz_ - smoothHfHz_);

        const bool converged =
            std::abs(targetGammaMid_ - smoothGammaMid_) < 1e-6 &&
            std::abs(targetHfRatio_ - smoothHfRatio_) < 1e-6 &&
            std::abs(targetLfRatio_ - smoothLfRatio_) < 1e-6 &&
            std::abs(targetLfHz_ - smoothLfHz_) < 1e-3 &&
            std::abs(targetHfHz_ - smoothHfHz_) < 1e-3;

        if (absUpdateCountdown_ > 0u) {
            --absUpdateCountdown_;
        }
        if (converged || absUpdateCountdown_ == 0u) {
            if (converged) {
                smoothGammaMid_ = targetGammaMid_;
                smoothHfRatio_ = targetHfRatio_;
                smoothLfRatio_ = targetLfRatio_;
                smoothLfHz_ = targetLfHz_;
                smoothHfHz_ = targetHfHz_;
                absSmoothingActive_ = false;
            }
            absUpdateCountdown_ = Cfg::kAbsorptionUpdateStrideSamples;
            recomputeAbsorptionCoeffsFromSmooth();
        }
    }

    void recomputeAbsorptionCoeffsFromSmooth() noexcept {
        const double rt60 = std::clamp(1.0 / std::max(1e-6, smoothGammaMid_), 0.05, 60.0);
        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            dsp::designThreeBandFirstOrderCascade<Scalar>(
                nominalDelays_[i],
                config_.sampleRate,
                rt60,
                smoothLfRatio_,
                smoothHfRatio_,
                smoothLfHz_,
                smoothHfHz_,
                sec1_[i],
                sec2_[i]);
        }
    }

    void applyModRateUpdate(double baseRateHz) noexcept {
        // Phase-continuous update: updates phase increments without touching current phase.
        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            const double lineRateHz = baseRateHz * modRateMultipliers_[i];
            osc_[i].setPhaseInc(lineRateHz / config_.sampleRate);
        }
    }

    void applyModDepthUpdate(double depthMs) noexcept {
        const double depthSamples = std::min(
            depthMs * (config_.sampleRate * 0.001),
            static_cast<double>(Cfg::kMinActiveHeadroomSamples));
        for (std::size_t i = 0u; i < kFdnDimension; ++i) {
            const Scalar targ = modActive_[i]
                ? static_cast<Scalar>(depthSamples)
                : static_cast<Scalar>(0.0);
            modDepthTargetSamples_[i] = targ;
            if (!config_.enableParamSmoothing) {
                modDepthCurrSamples_[i] = targ;
            }
        }
    }

    bool prepared_ = false;
    SignatureConfig config_{};
    float* arena_ = nullptr;
    std::size_t arenaBytes_ = 0u;

    dsp::StereoDiffuserBank<kInDiffStages, Scalar> inDiff_{};
    dsp::StereoDiffuserBank<kOutDiffStages, Scalar> outDiff_{};

    std::array<dsp::RingBufferF32, kFdnDimension> fdnLines_{};
    std::array<std::uint32_t, kFdnDimension> nominalDelays_{};
    std::array<std::uint32_t, kFdnDimension> capacities_{};

    std::array<Scalar, 8> matB_{};
    std::array<Scalar, 8> matC_{};

    std::array<dsp::SosCoeffs<Scalar>, kFdnDimension> sec1_{};
    std::array<dsp::SosCoeffs<Scalar>, kFdnDimension> sec2_{};
    std::array<dsp::BiquadDf2tState<Scalar>, kFdnDimension> sec1State_{};
    std::array<dsp::BiquadDf2tState<Scalar>, kFdnDimension> sec2State_{};

    std::array<bool, kFdnDimension> modActive_{};
    std::array<double, kFdnDimension> modRateMultipliers_{};
    std::array<Scalar, kFdnDimension> modMinCausal_{};
    std::array<Scalar, kFdnDimension> modMaxDelay_{};
    std::array<Scalar, kFdnDimension> modDepthTargetSamples_{};
    std::array<Scalar, kFdnDimension> modDepthCurrSamples_{};
    std::array<dsp::SineLutOscillator<Scalar, PhaseScalar>, kFdnDimension> osc_{};

    Scalar masterGain_ = static_cast<Scalar>(0.9);
    Scalar fdnDryMix_ = static_cast<Scalar>(0.0);
    Scalar fdnWetMix_ = static_cast<Scalar>(1.0);
    Scalar outDryMix_ = static_cast<Scalar>(0.0);
    Scalar outWetMix_ = static_cast<Scalar>(1.0);
    bool staticMode_ = false;

    // Smoothing state
    Scalar absSmoothAlpha_ = static_cast<Scalar>(1.0);
    Scalar modDepthSmoothAlpha_ = static_cast<Scalar>(1.0);
    bool absSmoothingActive_ = false;
    std::uint32_t absUpdateCountdown_ = 32u;
    double targetGammaMid_ = 1.0 / 2.8;
    double targetHfRatio_ = 0.48;
    double targetLfRatio_ = 1.05;
    double targetLfHz_ = 240.0;
    double targetHfHz_ = 3000.0;
    double smoothGammaMid_ = 1.0 / 2.8;
    double smoothHfRatio_ = 0.48;
    double smoothLfRatio_ = 1.05;
    double smoothLfHz_ = 240.0;
    double smoothHfHz_ = 3000.0;

    SignatureParameters musicalParams_{};
    InternalDspParameters internalParams_{};

    // Counters & diagnostics
    std::uint64_t samplesProcessedTotal_ = 0u;
    std::uint64_t samplesProcessedSinceReset_ = 0u;
    std::uint64_t resetCount_ = 0u;
    std::uint64_t nonFiniteCount_ = 0u;
    std::uint64_t overflowCount_ = 0u;
    double peakAbsL_ = 0.0;
    double peakAbsR_ = 0.0;
};

using SignatureSelectiveReference = SignatureSelective<ReferencePrecision>;
using SignatureSelectiveFloat32 = SignatureSelective<EmbeddedFloat32>;

extern template class SignatureSelective<ReferencePrecision>;
extern template class SignatureSelective<EmbeddedFloat32>;

} // namespace candles::signature

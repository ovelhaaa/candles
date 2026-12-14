#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>

namespace candles::dsp {

/// Non-owning fixed-capacity Float32 circular delay buffer.
/// Zero dynamic allocation; explicit wrap-around without modulo division.
class RingBufferF32 {
public:
    RingBufferF32() noexcept = default;

    void attach(float* storage, std::uint32_t capacity) noexcept {
        data_ = storage;
        capacity_ = capacity;
        writePtr_ = 0u;
    }

    void reset() noexcept {
        if (data_ != nullptr && capacity_ > 0u) {
            std::memset(data_, 0, static_cast<std::size_t>(capacity_) * sizeof(float));
        }
        writePtr_ = 0u;
    }

    float* data() noexcept { return data_; }
    const float* data() const noexcept { return data_; }
    std::uint32_t capacity() const noexcept { return capacity_; }
    std::uint32_t writePtr() const noexcept { return writePtr_; }

    /// Exact integer delay read relative to current writePtr_ (1 <= delay <= capacity_).
    /// Matches CausalExecutor: rIdx = p - d; if (rIdx < 0) rIdx += cap;
    float readInt(std::uint32_t delaySamples) const noexcept {
        const std::int32_t p = static_cast<std::int32_t>(writePtr_);
        const std::int32_t d = static_cast<std::int32_t>(delaySamples);
        std::int32_t idx = p - d;
        if (idx < 0) {
            idx += static_cast<std::int32_t>(capacity_);
        }
        return data_[static_cast<std::size_t>(idx)];
    }

    /// Read at current write pointer (for exact capacity-length allpass lines where delay == capacity).
    float readAtWritePtr() const noexcept {
        return data_[writePtr_];
    }

    /// Write sample at current write pointer and advance circularly.
    void writeAndAdvance(float sample) noexcept {
        data_[writePtr_] = sample;
        std::uint32_t next = writePtr_ + 1u;
        if (next >= capacity_) {
            next = 0u;
        }
        writePtr_ = next;
    }

    /// Compute sum of squares of all stored samples in double precision (diagnostic use only).
    double storedEnergy() const noexcept {
        if (data_ == nullptr || capacity_ == 0u) {
            return 0.0;
        }
        double acc = 0.0;
        for (std::uint32_t i = 0u; i < capacity_; ++i) {
            const double v = static_cast<double>(data_[i]);
            acc += v * v;
        }
        return acc;
    }

private:
    float* data_ = nullptr;
    std::uint32_t capacity_ = 0u;
    std::uint32_t writePtr_ = 0u;
};

} // namespace candles::dsp

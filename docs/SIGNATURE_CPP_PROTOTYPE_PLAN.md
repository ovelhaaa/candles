# Candles M3.5 — Signature C++ & Embedded Prototype Plan

- **Status**: **`CPP_PROTOTYPE_PENDING`** (Non-normative planning blueprint for Milestone M4+; **no C++ runtime, WASM compiler, or MCU firmware is included in M3.5**).
- **Normative DSP Input**: `reference/signature/v1/` (`sig-v1-selective@1.0.0`, effective config digest `bb0f1a9a3a8724065bc307e5884b57d9`).
- **Primary Hardware Target**: `STM32H743` (ARM Cortex-M7 @ `480 MHz`, DP-FPU, `128 KiB` DTCM). Secondary targets: `RP2350`, `ESP32-S3`, `ESP32-P4`.
- **Silicon Measurement Disclaimer**: **`siliconMeasured: false`** — All cycle and memory estimates in this plan await hardware profiling in M4+.

---

## 1. Architecture Goals for the M4 C++ Prototype

1. **Zero Heap Allocations in Audio Callback**: Every delay ring, filter state, and parameter smoother lives inside a fixed, statically allocatable struct or caller-provided contiguous arena (`alignas(32)` for Cortex-M7 D-cache / DTCM placement).
2. **Bit-Verified Parity Against `reference/signature/v1/`**: Before flashing to hardware, a host-side C++17 test harness (`ctest` / Catch2) must ingest all 14 golden fixtures (`F01..F14`) and verify:
   - `F04` internal checkpoints match (`PRE_ABSORPTION_TAP`, post-absorption, post-Hadamard).
   - Float32 mode achieves `SNR >= 100 dB` (matching Candles' measured `119.86 dB` on `F04` and `119.50 dB` on `F06`).
   - Block-size invariance holds across `32 / 64 / 128 / 256` frames (`F13`).
   - Safe Freeze (`F11`) and `reset()` (`F12`) pass without NaN/Inf or energy drift.
3. **Header-Only / Dependency-Free Core**: Standard C++17 (`<cstdint>`, `<cmath>`, `<cstring>`), no STL containers in the DSP core, clean `-fno-exceptions -fno-rtti` compatibility.

---

## 2. Proposed C++17 Public API

```cpp
namespace candles::signature_v1 {

enum class MixLaw : uint8_t { Linear = 0, EqualPower = 1 };

struct Params {
    float rt60Seconds;     // Broadband target decay (e.g. 0.4 .. 12.0 s)
    float dampingHz;       // HF crossover / shelf damping
    float lowToneRatio;    // LF RT60 ratio relative to mid
    float modDepth;        // Selective 2-line modulation depth scale (0..1)
    float modRateHz;       // Base LFO rate scale
    float stereoWidth;     // Stereo output spread (0..1)
    float mix;             // Dry/wet blend (0..1)
    MixLaw mixLaw;         // Linear or EqualPower
    bool freeze;           // Safe Freeze latch (FREEZE_ELIGIBLE)
};

class SignatureReverb {
public:
    static constexpr size_t kDelayArenaBytes48k = 21936; // 21.42 KiB Float32

    bool prepare(float sampleRate, float* delayArena, size_t arenaBytes) noexcept;
    void reset() noexcept;
    void setParams(const Params& next) noexcept;
    void process(const float* inL, const float* inR,
                 float* outL, float* outR,
                 size_t numFrames) noexcept;
};

} // namespace candles::signature_v1
```

---

## 3. Memory Layout & Fixed-Resource Design

| Component | C++ Embedded Representation | Placement | Size (@ 48 kHz) |
| :--- | :--- | :--- | ---: |
| **Delay Arena (FDN-4 + Diffusers)** | Contiguous `float` SoA arena, power-of-two or masked ring lengths matching `effectiveConfig` | DTCM / Internal SRAM | `21,936 B` (`21.42 KiB`) |
| **Instance Control & Filter States** | Plain POD struct (4× DF2T 3-band shelf states, smoother states, 2× Q32 LFO phase) | DTCM / Internal SRAM | `~3.4 KiB` |
| **Sine Oscillator LUT** | `static constexpr float kSineLut[513]` (512-pt + wrap guard, `uint32_t` Q32 phase) | **Flash ROM** (`.rodata`) | `2,052 B` Flash / `0 B` SRAM |
| **Optional Stereo Pre-Delay** | Separate `PreDelayStereo` object (`50 ms` = `19.2 KiB`, `100 ms` = `38.4 KiB`) | AXI SRAM or DTCM | External to tank |

### Numerical Precision Options
- **Default (`Float32` everywhere)**: Uses Float32 delay buffers and Float32 DF2T first-order shelf states (`SNR ~119.5 dB` verified on `F04`/`F06`).
- **Optional `double` Shelf State (`CANDLES_DOUBLE_FILTER_STATE`)**: On Cortex-M7 (`STM32H743`), the native hardware DP-FPU allows running the 4 per-line shelf accumulators in `double` for virtually zero latency penalty if extreme low-frequency (`< 80 Hz`) shelf precision is needed at `96 kHz`.

---

## 4. Phased M4 Bring-Up Checklist

1. **Phase 4.1 — Host C++ Reference Harness**: Implement `SignatureReverb` in C++17, load JSON/binary fixtures from `reference/signature/v1/`, and pass all 14 fixtures (`F01..F14`) in CI.
2. **Phase 4.2 — Desktop Audio Plugin / Standalone Testbench**: Wrap `SignatureReverb` in a minimal real-time host for direct hardware-vs-browser blind listening verification.
3. **Phase 4.3 — `STM32H743` Silicon Profiling**: Place `SignatureReverb` in `128 KiB` DTCM, measure true DWT cycle counter ticks per 32/64/128-frame I2S/SAI DMA callback (`48 kHz` and `96 kHz`), verify zero underruns under continuous potentiometer/MIDI automation, and flip `siliconMeasured: true` in M4 reports.
4. **Phase 4.4 — Secondary Port (`RP2350` / `ESP32-S3`)**: Profile `Signature Micro 16K` and `Signature Selective` on FP32-only MCUs using Flash-resident `kSineLut[513]`.

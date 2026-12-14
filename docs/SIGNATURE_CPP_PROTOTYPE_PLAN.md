# Signature Selective — Native C++17, WASM & STM32H743 Prototype Plan (`M3.5.2`)

> **Honest Implementation Status**: `portReadinessStatus = NATIVE_PORT_READY`, `cppPrototypeStatus = CPP_PROTOTYPE_PENDING`, `wasmPortStatus = WASM_PORT_PENDING`, `hardwarePortStatus = HARDWARE_PORT_PENDING`, `humanListeningStatus = LISTENING_QUALIFICATION_PENDING`, `siliconMeasured = false`. This document is the frozen engineering plan for the subsequent native porting milestones (**CPP.1**, **CPP.2**, **CPP.3**); no C++, WASM, or MCU binaries have been built in M3.5.2.

---

## 1. CPP.1 — Portable C++17 Reference Core & Verification Harness

### 1.1 Scope
- Implement `SignatureSelectiveV1` in header/source C++17 (`-std=c++17`, zero external dependencies, zero heap allocations inside `processSample`/`processBlock`).
- Support two compile-time precision traits (`Precision = double` for `ReferencePrecision`, `Precision = float` for `EmbeddedFloat32`) while always storing delay RAM in contiguous `float` buffers (`21,936 bytes` total delay RAM).
- Implement the **6 Core Real-Time Controls** first (`mix`, `decay`, `damping`, `bassDecay`, `modAmount`, `modRate`). Defer `STATIC_SAFE_FREEZE` to **CPP.1b** (feature-flagged) and keep `preDelay` / `stereoWidth` / `tone` as thin external wrappers.

### 1.2 Proposed C++17 Public API

```cpp
#pragma once
#include <cstdint>
#include <cstddef>

namespace candles::signature_v1 {

struct PrepareConfig {
  double sampleRate = 48000.0;
  uint32_t maxBlockSize = 128;
};

struct CoreParams {
  float mix = 1.0f;         // [0.0, 1.0], 1.0 = wet-only reference
  float decaySec = 2.8f;    // [0.35, 12.0] -> stereoFdn.rt60Sec
  float damping = 0.56f;    // [0.0, 1.0] -> hfDecayRatio = 0.88 - 0.68 * damping
  float bassDecay = 1.05f;  // [0.50, 1.35] -> stereoFdn.lfDecayRatio
  float modAmount = 0.50f;  // [0.0, 1.0] -> modDepthMs clamped to active headroom (<= 0.479 ms)
  float modRateHz = 0.42f;  // [0.05, 2.0] -> phase-continuous rate update
};

enum class ParamUpdateStatus : uint8_t {
  HotUpdate = 0,
  BufferResizeRequired = 1,
  Rejected = 2,
};

struct ResourceInfo {
  uint32_t delayRamBytes;      // 21936 B (5224 in_diff + 2768 out_diff + 13944 FDN)
  uint32_t instanceRamBytes;   // ~25417 B (delay + filter/modulator states)
  uint32_t sharedLutBytes;     // 32776 B (Float64 4097-entry) or 16388 B (Float32 Flash LUT)
  bool usesDynamicAllocInAudio; // always false
};

template <typename InternalScalar = double>
class SignatureSelectiveCore {
public:
  void prepare(const PrepareConfig& cfg) noexcept;
  void reset() noexcept;

  ParamUpdateStatus setCoreParams(const CoreParams& params) noexcept;
  ParamUpdateStatus updateRawFdnParam(const char* name, double value) noexcept;

  void processSample(float inL, float inR, float& outL, float& outR) noexcept;
  void processBlock(const float* inL, const float* inR,
                    float* outL, float* outR, uint32_t numFrames) noexcept;

  ResourceInfo resourceInfo() const noexcept;
};

} // namespace candles::signature_v1
```

### 1.3 Build, Sanitizer & Automated Parity Harness (`CMakeLists.txt`)
- Build presets: `Debug-ASan-UBSan` (`-fsanitize=address,undefined -fno-omit-frame-pointer`), `Debug-TSan`, and `Release` (`-O3`).
- Standalone C++ test runner consumes `reference/signature/v1.1/` directly:
  1. Verifies SHA-256 of `fixture-index.json` and all `.f32` files.
  2. Executes all **14 fixtures (`F01..F14`)** including scheduled event timelines (`F10..F13`).
  3. Checks `F04`–`F13` internal checkpoints against `traces/*.trace.json`.
  4. Enforces `ReferencePrecision` tolerances (`double` build: `maxAbsError <= 1e-5`, `snrDb >= 100 dB`, exact onset `delta === 0`) and `EmbeddedFloat32` tolerances (`float` build: `maxAbsError <= 1e-4`, `snrDb >= 75 dB`, exact onset `delta === 0`).
  5. Benchmarks wall-clock CPU time and verifies zero heap allocations via overridden global `operator new` during `processBlock`.
- **Gate to reach `NATIVE_QUALIFIED`**: All 14 fixtures + 5 traces pass under ASan/UBSan + Release in both precision tiers.

---

## 2. CPP.2 — WebAssembly (`AudioWorklet`) Qualification

- Compile the exact `SignatureSelectiveCore<float>` / `SignatureSelectiveCore<double>` source via Emscripten (`-O3 -msimd128 -sALLOW_MEMORY_GROWTH=0 -sSTANDALONE_WASM`) into a deterministic WASM module loaded inside a dedicated AudioWorklet.
- Run headless Chromium verification comparing WASM output against `reference/signature/v1.1/` fixtures (`F01..F14`) and measuring real browser frame timing / block budget margin.
- **Gate to reach `WASM_QUALIFIED`**: Full 14-fixture parity + Chromium real-time AudioWorklet benchmark passing with zero underruns.

---

## 3. CPP.3 — Embedded MCU Port (`STM32H743`, Cortex-M7 @ 480 MHz)

### 3.1 Analytical Resource Envelope (Not Yet Silicon-Measured: `siliconMeasured: false`)
- **Delay RAM (DTCM / AXI SRAM)**: `21,936 bytes` (`21.42 KiB`, contiguous `float[5484]`):
  - `in_diff` (3 stereo stages): `5,224 B`
  - `out_diff` (2 stereo stages): `2,768 B`
  - `stereoFdn` (4 mono lines `[477, 671, 979, 1359]`): `13,944 B`
- **State / Working RAM**: `~3.4 KiB` (total instance RAM `~24.82 KiB`, leaving > 95% of STM32H743 128 KiB DTCM free).
- **Shared Sine LUT (Flash / Read-Only)**: 4097-entry `const float` table = **`16,388 bytes` (`16.00 KiB`) in Flash** (zero RAM cost).
- **Phase Accumulator**: `uint32_t` Q32 fixed-point phase wrap (`phase += phaseIncQ32`, top 12 bits = LUT index `0..4095`, next 20 bits = linear interpolation fraction) for branchless wraparound and zero long-term float32 phase drift.
- **Per-Sample Arithmetic**: 5 stereo all-pass stages + 2 active Catmull-Rom reads + 4 cascaded first-order DF2T shelving sections (8 first-order stages) + 4-point Hadamard butterfly + `B`/`C` projections (`~150–180 FLOPs/sample`, single-precision Cortex-M7 FPU).

### 3.2 Hardware Qualification Requirements (`HARDWARE_QUALIFIED`)
- Only after flashing real STM32H743 hardware and measuring:
  1. DWT cycle counter (`CYCCNT`) min/mean/p99/max cycles per 64-frame and 128-frame audio block at 48 kHz.
  2. Real `.map` static RAM / DTCM / Flash usage matching analytical budget.
  3. Bit-captured hardware output passing `EmbeddedFloat32` parity against `reference/signature/v1.1/fixtures/`.
  4. Setting `siliconMeasured: true` strictly backed by recorded hardware telemetry logs.

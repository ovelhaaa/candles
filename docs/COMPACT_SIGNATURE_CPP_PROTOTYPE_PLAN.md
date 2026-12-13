# Compact Signature — C++17/C++20 Embedded Prototype Plan

**Status:** Engineering Specification & Porting Blueprint (Pre-Implementation)  
**Reference Algorithm:** Candles M3.4 Compact Signature (`m34-compact-signature-organic` & `m34-compact-signature-drift`, plus selective 2-line cubic variant)  
**Silicon Timing Disclaimer:** *No embedded hardware benchmarks or MCU cycle counts have been measured yet. All memory and FLOP figures below are analytical specifications verified in Candles' headless engine (`reports/m3_4_compact_signature_refinement.json`, `reports/m3_4_memory_footprint.json`, `reports/m3_4_float32_precision_audit.json`).*

---

## 1. Objective & Design Constraints

This document specifies a clean, standalone, zero-heap-allocation **C++17/C++20** prototype of the Candles M3.4 **Compact Signature** reverb suitable for desktop validation (CLI WAV renderer + unit tests) and subsequent deployment to FP32 microcontrollers (e.g., STM32H743, ESP32-S3, ESP32-P4, RP2350, Daisy Seed / Cortex-M7) or audio plugins (CLAP/VST3/AU).

### Hard Engineering Constraints
1. **Zero Heap Allocation in Audio Path:** No `new`, `malloc`, `std::vector` resizing, or exceptions in `process()` or `setParameter()`. All buffers live in fixed-size, statically aligned structs (`alignas(32)` for SIMD/cache-line alignment).
2. **Strict Delay RAM Budget (`<= 32 KiB`):**
   - Core FDN-4 modulated tank: `14,104 B` (`13.77 KiB`) for `Organic` or `14,168 B` (`13.84 KiB`) for `Drift`.
   - Full Compact Signature graph (pre-diffuser + FDN-4 tank + modulation headroom): `22,032 B` (`21.52 KiB`) for `Organic`, `22,112 B` (`21.59 KiB`) for `Drift`, leaving `> 10 KiB` of headroom inside a `32 KiB` SRAM budget.
3. **Zero Transcendentals in Sample Loop:** No `std::sin`, `std::cos`, `std::pow`, or `std::exp` inside `processBlock()`. Coefficient recalculation runs strictly in control-rate parameter setters (with `O(1)` passivity guard).
4. **Deterministic Replay & Cross-Platform Parity:** Identical numerical behavior between Candles' TypeScript `CausalExecutor` (Float32 storage mode) and the C++ prototype within tight floating-point tolerance (`<= 1e-6` RMS, referencing the measured `6.87e-9` Float32-vs-Float64 audit in `reports/m3_4_float32_precision_audit.json`).

---

## 2. Memory Layout & Static Allocation Blueprint

```cpp
// Conceptual static layout (not yet compiled into this repository)
namespace candles::compact_signature {

constexpr uint32_t kSampleRateHz       = 48000;
constexpr uint32_t kNumLines           = 4;
constexpr uint32_t kSineLutSize        = 4096;   // 16 KiB ROM (const/flash, 0 B SRAM)
constexpr uint32_t kMaxModHeadroomSmp  = 24;     // Covers >= 0.45 ms @ 48 kHz + cubic guard
constexpr uint32_t kCubicGuardSmp      = 4;      // Ensures d >= 2.0 causal Catmull-Rom safety

// Nominal M3.4 Compact Signature FDN-4 prime delay lengths (samples @ 48 kHz)
constexpr uint32_t kFdnDelays[kNumLines] = { 467, 661, 947, 1327 };

// Power-of-two ring buffer sizes or contiguous circular arena (wrapped with fast conditional/bitmask)
struct alignas(32) DelayLineArena {
    // Contiguous float storage for input diffuser (4 stereo/mono stages) + 4 FDN mono lines
    // Exact full-preset delay storage: <= 5,528 floats (22,112 bytes = 21.59 KiB)
    float buffer[6144]; // 24.0 KiB contiguous static SRAM with guard margins
    uint32_t writeIdx[kNumLines];
    uint32_t baseOffset[kNumLines];
    uint32_t maskOrLength[kNumLines];
};

} // namespace candles::compact_signature
```

### SRAM vs. Flash/ROM Separation
- **Flash / Const ROM (0 bytes SRAM):**
  - 4096-point linearly interpolated sine LUT (`4097 × float = 16,388 B` in `.rodata` / flash; or `1025 × float = 4,100 B` quarter-wave / reduced LUT if flash-constrained, subject to re-qualification against the `2.94e-7` max-error gate).
- **Hot SRAM (`~25 KiB` total):**
  - Contiguous `float` delay arena (`<= 22.1 KiB`).
  - Filter states (4 lines × three-band 1st-order shelving TDF-II states, 4-stage input diffuser states, DC blocker): `< 512 B`.
  - Modulator state (4 lines × Q32 `uint32_t` phase accumulator + increment, or deterministic XorShift32 + Hermite segment endpoints for `Drift`): `160–304 B`.
  - Parameter smoothers (one-pole coefficient smoothers + Freeze ramp state): `< 256 B`.

---

## 3. Numerics, Precision & DSP Block Mapping

| Candles Module (`src/dsp/`) | C++17/C++20 Mapping | Precision & Safety Rule |
| --- | --- | --- |
| `oscillator.ts` (Float64 phase + 4096 LUT) | `uint32_t` Q32 wrapping phase accumulator (`inc = round(rateHz / fs * 2^32)`) + linear interpolation over `const float kSineLut[4097]` | **Exact zero-drift phase wrap** in integer arithmetic (superior to FP32 accumulators on Cortex-M4/M7 where `double` may be emulated); `0` trig calls per sample. |
| `smoothRandom.ts` (Seeded PRNG + Hermite) | Deterministic `uint32_t` SplitMix32/XorShift32 + `cubicHermite` segment interpolation | Bit-identical reproducible trajectories across platforms; strictly bounded `[-1.0f, +1.0f]`. |
| `fractionalDelay.ts` (`cubic` Catmull-Rom) | 4-tap strictly causal Catmull-Rom (`d >= 2.0f`) reading `y[n-i-1]`, `y[n-i]`, `y[n-i+1]`, `y[n-i+2]` with FMA (`std::fmaf` / `vmla.f32`) | Clamp modulated delay strictly inside `[2.0f, maxDelay - 2.0f]`; never use `allpassExperimental` in production freeze-capable builds. |
| `fdnMatrix.ts` (4×4 Hadamard) | Unrolled butterfly fast path (`a+b`, `a-b`, scale by `0.5f`) | Exact orthogonal scaling (`1/sqrt(4) = 0.5f`), `8` add/sub + `4` mul per sample, zero matrix storage. |
| `absorptionFilter.ts` (3-band 1st-order shelf) | Transposed Direct Form II (TDF-II) 1st-order low/high shelf cascade per line | Enforce `O(1)` runtime stability guard on control-rate updates (`max|H(e^jw)| * g_line < 1.0f`); flush subnormals (`FTZ/DAZ` on ARM/x86 or `+1e-25f` anti-denormal offset). |
| Freeze Policy (`STATIC_SAFE_FREEZE`) | Smooth crossfade of modulation depth to `0.0f` and absorption gain to unity (`1.0f`) over `~20 ms` | Prohibits active modulation during unity-gain freeze; prevents time-varying energy drift. |

---

## 4. Analytical Compute Budget (Per Stereo Sample @ 48 kHz)

From `reports/m3_4_compact_signature_refinement.json` and `reports/m3_4_performance_benchmark.json`:

| Subsystem | Operations / Stereo Sample (Estimated Analytical) | Notes |
| --- | --- | --- |
| 4-stage Input Diffuser (stereo) | `~32 FLOPs` | Static integer all-pass chain |
| 4-line Modulator (`Organic` Sine / `Drift` SmoothRandom) | `28 FLOPs` / `36 FLOPs` | Zero trig calls; Q32 phase + LUT or Hermite |
| 4-line Fractional Read (`Cubic` all 4 / Selective 2) | `64 FLOPs` / `32 FLOPs` | Catmull-Rom 4-tap FMA |
| 4-line 3-Band 1st-Order Shelving Absorption | `~48 FLOPs` | TDF-II cascaded shelves + line gain |
| 4×4 Hadamard Mixing + Stereo In/Out (`B`, `C`, `D`) | `~28 FLOPs` | Butterfly fast path (`0.5f` scale) |
| **Total Compact Signature Core** | **`~168–208 FLOPs / stereo sample`** | `~8.1–10.0 MFLOP/s` @ `48 kHz` (analytical only; measure actual cycles on target silicon!) |

---

## 5. Verification & Bit-Parity Harness Plan

Before deploying to hardware, the C++ prototype must pass a 5-stage desktop verification suite against Candles' TypeScript reference engine:

1. **Fixture Export from Candles:** Export deterministic JSON parameter snapshots (`m34-compact-signature-organic`, `m34-compact-signature-drift`, `m34-compact-signature-eco`) plus 32-bit IEEE-754 WAV impulse/noise/tone reference renders from `CausalExecutor` (Float32 delay storage mode).
2. **Numerical Parity Test (C++ vs. Candles):**
   - Verify static parity (`modDepthMs = 0`): RMS delta `<= 1e-6` (`>= 120 dB` SNR) over 4 s impulse and noise.
   - Verify LTV parity (`Organic` & `Drift`): RMS delta `<= 1e-5` (accounting for Q32 vs. Float64 phase rounding over 60 s) and matching broadband `T30` within `±0.5%`.
3. **Allocation & Sanitizer Audit:** Run under `-fsanitize=address,undefined` and a custom overridden `operator new` / `malloc` trap inside `processBlock()` confirming **`0` heap allocations**.
4. **60-Second Limiter-OFF Stress Test:** Run all 6 M3.4 stress stimuli (impulse, white noise, antiphase, sustained sine, high-depth creative modulation, rapid Freeze toggle) verifying `0` NaN, `0` Inf, `0` subnormal stalls, and bounded peak energy.
5. **Target Hardware Profiling (Post-Desktop Pass):** Measure real cycle counts (`DWT->CYCCNT` on Cortex-M7 or `esp_cpu_get_cycle_count()` on ESP32-S3/P4), cache miss rates, and actual SRAM/Flash map sections (`arm-none-eabi-size`) at 32-, 64-, and 128-sample block sizes before publishing any MCU CPU% numbers.

---

## 6. Recommended Implementation Order

1. **Phase 1 — Human Listening Gate:** Complete `docs/M3_4_LISTENING_GUIDE.md` to confirm whether `Organic`, `Drift`, or `Selective 2-line` becomes the frozen Compact Signature v1 preset.
2. **Phase 2 — Header-Only C++17 Reference (`candles_compact_signature.hpp`):** Implement zero-alloc core + CMake CLI test harness comparing against Candles WAV fixtures.
3. **Phase 3 — Embedded Board Bring-Up:** Port to a single reference FP32 MCU (e.g., STM32H743 / Daisy Seed or ESP32-P4) with real DMA audio I/O and hardware cycle profiling.
4. **Phase 4 — Candles Code Export Integration (Future M4.x):** Auto-generate `candles_compact_signature_params.hpp` directly from Candles' Graph IR v2 JSON schema once M3.5 compact architecture selection is finalized.

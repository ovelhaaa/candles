# Signature Selective C++17 Real-Time Contract

## Guarantees Verified in CPP.1

1. **Zero Heap Allocations**: Verified via global `operator new` / `operator new[]` instrumentation (`native/tests/realtime/test_realtime_alloc.cpp`, `reports/cpp_1_allocation_validation.json`) with a live canary self-test proving the detector catches allocations. Measured allocation count = **`0`** across:
   - `prepare()`
   - `reset()`
   - `setParameters()` / `setRawParameter()` (including clamping, NaN rejection, and Freeze rejection)
   - `processSample()` / `processBlock()` (block sizes 1, 16, 32, 64, 128, 256, 512)
   - `processSampleTraced()`, `resourceReport()`, `diagnostics()`
2. **Caller-Owned Explicit Memory**: All `21,936 B` of Float32 delay RAM reside inside a single external arena supplied to `prepare()`.
3. **Zero Blocking / Zero OS Dependencies**: No mutexes, no condition variables, no system calls, no file I/O, no `std::iostream`, no exceptions thrown (`noexcept` across the entire DSP core), no RTTI, no virtual dispatch.
4. **Block-Size Invariance**: Bit-exact identical output verified across block sizes `1, 16, 32, 64, 128, 256, 512` for both `ReferencePrecision` and `EmbeddedFloat32`.
5. **Bounded Limiter-OFF Stability**: 22/22 scenarios (11 per profile, up to 60 s continuous broadband, max/min decay envelope, smooth & step-jump automation, resets, subnormal tails) completed with `0` NaN/Inf and `0` overflows (`reports/cpp_1_stability.json`).
6. **Memory Safety (ASan + UBSan)**: Zero address, leak, or undefined behavior findings across unit, realtime, stability, and fixture runner binaries (`reports/cpp_1_sanitizers.json`).

# Signature Selective C++17 Headless API Specification

Header: `#include "candles/signature/SignatureSelective.hpp"`  
Namespace: `candles::signature`

## Primary Types

- `SignatureSelectiveReference` (`SignatureSelective<ReferencePrecision>`)
- `SignatureSelectiveFloat32` (`SignatureSelective<EmbeddedFloat32>`)
- `SignatureConfig` — runtime configuration (`sampleRate = 48000.0`, `maxBlockSize = 128`, `enableParamSmoothing = false`, `enableDiagnostics = false`, `enableOverflowGuard = true`, `staticMode = false`, `masterGain = 1.0`, `mixLaw = MixLaw::Linear`).
- `SignatureParameters` — musical controls (`decaySec`, `damping`, `bassDecay`, `modAmount`, `modRateHz`, `mix`, `freeze`).
- `RawParameterId` — low-level DSP parameters (`Rt60Sec`, `HfDecayRatio`, `LfDecayRatio`, `LfCrossoverHz`, `HfCrossoverHz`, `ModDepthMs`, `ModRateHz`, `Mix`, `DryMix`, `WetMix`, `Freeze`).
- `PrepareStatus` — `Ok`, `NullMemory`, `InsufficientMemory`, `MisalignedMemory`, `InvalidSampleRate`, `UnsupportedSampleRate`, `InvalidBlockSize`.
- `UpdateStatus` — `Ok`, `Clamped`, `Invalid`, `Unsupported`, `NotPrepared`.

## Lifecycle & Usage Pattern

```cpp
#include <array>
#include "candles/signature/SignatureSelective.hpp"

using namespace candles::signature;

// 1. Query exact caller-owned arena requirement (21,936 bytes, 64-byte recommended alignment)
constexpr auto req = SignatureSelectiveReference::requiredMemory();
alignas(64) std::array<std::uint8_t, req.bytes> arena{};

// 2. Prepare without heap allocation
SignatureSelectiveReference reverb;
SignatureConfig cfg{};
cfg.enableParamSmoothing = true; // true for live real-time host; false for exact frozen fixture replay
if (reverb.prepare(cfg, arena.data(), arena.size()) != PrepareStatus::Ok) {
    // handle error
}

// 3. Configure musical controls (atomic validation; Freeze returns UpdateStatus::Unsupported)
SignatureParameters params = defaultMusicalParameters();
params.decaySec = 3.2;
params.mix = 0.4;
reverb.setParameters(params);

// 4. Process audio blocks (arbitrary size >= 1, in-place or out-of-place, zero allocations)
reverb.processBlock(inL, inR, outL, outR, numSamples);

// 5. Deterministic reset (zeros delay lines & filter states, restores initial oscillator phases)
reverb.reset();
```

## Diagnostics & Trace Inspection

- `resourceReport()` returns exact byte counts for delay RAM, instance state (`sizeof`), total instance RAM, and shared LUT ROM.
- `diagnostics()` returns sample counters, reset count, fault counters, peaks, and stored/filter state energy.
- `processSampleTraced(inL, inR, outL, outR, TraceSnapshot&)` captures exact `CausalExecutor`-compatible per-stage and per-line state with zero heap allocation.

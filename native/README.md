# Candles Signature Selective v1.0.0 — Portable C++17 DSP Core (`native/`)

Portable, headless, zero-allocation C++17 implementation of **Signature Selective v1.0.0** (`sig-v1-selective`, authoritative frozen reference `reference/signature/v1.1/`, digest `d51aa57d1684f24730c1aa5685b7f4da`).

## Profiles

- **`ReferencePrecision`** (`SignatureSelectiveReference`): Float32 circular delay RAM + Float64 DF2T filter states/coefficients, oscillator phase, 4097-entry LUT, and Hadamard feedback arithmetic. Achieves **13/13 SHA-256 bit-exact parity** on all supported frozen v1.1 PCM fixtures (`F01..F12, F14`) and **4/4 real executor traces** (`maxTraceDiff = 2.60e-8`).
- **`EmbeddedFloat32`** (`SignatureSelectiveFloat32`): Float32 circular delay RAM + Float32 DF2T states/coefficients, `uint32_t` Q32 drift-free phase accumulator, Float32 4097-entry LUT, and Float32 feedback arithmetic using the exact same templated DSP core. Achieves **13/13 supported fixtures PASS** (`61.47–106.34 dB` SNR) and **4/4 traces PASS**.
- **Freeze (`F13_freeze_transition`)**: Explicitly rejected (`UpdateStatus::Unsupported`), preserving prior state bit-exact, deferred to CPP.1b.

## Build & Verify

### Using CMake (GCC / Clang / MSVC)

```bash
cmake --preset release && cmake --build --preset release && ctest --preset release
cmake --preset debug   && cmake --build --preset debug   && ctest --preset debug
cmake --preset sanitizers && cmake --build --preset sanitizers && ctest --preset sanitizers
```

### Using Make (zero extra build-tool dependencies)

```bash
make -C native MODE=release test
make -C native MODE=debug test
make -C native MODE=sanitizers test
```

### Offline Native Renderer (`signature_render`)

```bash
# Render 5s impulse response in ReferencePrecision to WAV and planar Float32 LE
./native/build/release/signature_render --impulse --duration 5.0 --output ir_ref.wav --raw-pcm ir_ref.f32le.bin

# Render musical pluck with custom mix/decay using EmbeddedFloat32
./native/build/release/signature_render --pluck --profile float32 --decay 3.4 --damping 0.5 --mix 0.45 --output pluck.wav

# Process an existing 48 kHz WAV file
./native/build/release/signature_render --input dry.wav --duration 6.0 --output wet.wav
```

## Regenerating Frozen Config Header

`native/generated/SignatureSelectiveV1Config.hpp` is auto-generated strictly from `reference/signature/v1.1/`:

```bash
npm run cpp:config:generate
npm run cpp:config:check
```

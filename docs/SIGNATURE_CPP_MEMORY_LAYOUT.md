# Signature Selective C++17 Memory Layout & Footprint

All delay buffers live inside a single caller-provided contiguous Float32 arena (`21,936 B` = `5,484` Float32 samples = `21.4219 KiB`), matching `reference/signature/v1.1/delay-layout.json` to the exact sample offset.

## Contiguous Delay Arena Layout (`21,936 B`)

| Region | Channels | Offset (samples) | Length (samples) | Byte Offset | Size (bytes) | Notes |
|---|---|---|---|---|---|---|
| `in_diff` Left | 1 | `0` | `653` | `0` | `2,612` | Stages at local offsets `[0, 104, 298]`, delays `[101, 191, 349]` |
| `in_diff` Right | 1 | `653` | `653` | `2,612` | `2,612` | Stages at local offsets `[0, 104, 298]`, delays `[102, 192, 353]` |
| `fdn` Mono Lines | 4 (mono) | `1,306` | `3,486` | `5,224` | `13,944` | Offsets `[0, 477, 1148, 2127]`, caps `[477, 671, 979, 1359]`, nominal `[467, 661, 947, 1327]` |
| `out_diff` Left | 1 | `4,792` | `346` | `19,168` | `1,384` | Stages at local offsets `[0, 88]`, delays `[83, 251]` |
| `out_diff` Right | 1 | `5,138` | `346` | `20,552` | `1,384` | Stages at local offsets `[0, 88]`, delays `[86, 256]` |
| **Total Delay Arena** | — | — | **`5,484`** | — | **`21,936`** | **`21.4219 KiB` exact** |

## Complete Measured Footprint (`reports/cpp_1_resources.json`)

| Metric | `ReferencePrecision` | `EmbeddedFloat32` |
|---|---|---|
| Contiguous Delay Arena RAM | `21,936 B` (`21.42 KiB`) | `21,936 B` (`21.42 KiB`) |
| `sizeof(SignatureSelective)` Instance State | `1,600 B` (`1.56 KiB`) | `1,168 B` (`1.14 KiB`) |
| **Total Per-Instance RAM** | **`23,536 B` (`22.98 KiB`)** | **`23,104 B` (`22.56 KiB`)** |
| Shared Read-Only 4097-Entry Sine LUT (Flash / ROM) | `32,776 B` (`32.01 KiB`, `double`) | `16,388 B` (`16.00 KiB`, `float`) |
| Dynamic Heap Allocations | `0 B` | `0 B` |
| Recommended Arena Alignment | `64 B` (minimum `4 B`) | `64 B` (minimum `4 B`) |

The shared LUT resides in `constexpr` read-only storage (Flash / `.rodata`) and is shared across any number of reverb instances without duplicating RAM.

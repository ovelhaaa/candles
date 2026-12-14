# Signature Selective C++17 Performance Benchmarks

All measurements collected on the same host machine at `48,000 Hz` (`128`-sample block budget = `2,666.67 µs`), Release flags `-std=c++17 -O3 -DNDEBUG -fno-fast-math -ffp-contract=off`, 400-block warm-up, 60 iterations × 200 blocks/iter, with anti-DCE volatile sink (`reports/cpp_1_benchmarks.json`).

## Native C++17 Results (48 kHz)

| Case | Profile | Block Size | Mean (µs/blk) | Median (µs) | P95 (µs) | ns / sample | CPU Load (%) | Speed Factor |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `ref_modulated_b64` | `ReferencePrecision` | 64 | `13.28` | `12.16` | `16.48` | `207.45` | `0.996%` | `100.4x RT` |
| `ref_modulated_b128` | `ReferencePrecision` | 128 | **`27.21`** | `25.19` | `33.22` | `212.59` | **`1.020%`** | **`98.0x RT`** |
| `ref_modulated_b256` | `ReferencePrecision` | 256 | `49.65` | `46.50` | `60.51` | `193.96` | `0.931%` | `107.4x RT` |
| `ref_static_b128` | `ReferencePrecision` | 128 | `9.68` | `9.29` | `11.02` | `75.60` | `0.363%` | `275.6x RT` |
| `ref_automation_b128` | `ReferencePrecision` | 128 | `28.82` | `27.80` | `34.03` | `225.16` | `1.081%` | `92.5x RT` |
| `ref_diagnostics_on_b128` | `ReferencePrecision` | 128 | `24.97` | `24.09` | `28.81` | `195.07` | `0.936%` | `106.8x RT` |
| `f32_modulated_b64` | `EmbeddedFloat32` | 64 | `8.72` | `8.59` | `9.31` | `136.28` | `0.654%` | `152.9x RT` |
| `f32_modulated_b128` | `EmbeddedFloat32` | 128 | **`19.26`** | `17.56` | `26.55` | `150.46` | **`0.722%`** | **`138.5x RT`** |
| `f32_modulated_b256` | `EmbeddedFloat32` | 256 | `39.43` | `35.03` | `55.53` | `154.03` | `0.739%` | `135.3x RT` |
| `f32_static_b128` | `EmbeddedFloat32` | 128 | `10.78` | `9.60` | `16.80` | `84.20` | `0.404%` | `247.4x RT` |
| `f32_automation_b128` | `EmbeddedFloat32` | 128 | `22.38` | `20.82` | `26.27` | `174.81` | `0.839%` | `119.2x RT` |

## Same-Machine Comparison vs Candles JS `CausalExecutor` (Block 128 @ 48 kHz)

| Engine | Mean (µs/block) | ns / sample | CPU Load (%) | Speedup vs JS |
|---|---:|---:|---:|---:|
| Candles JS `CausalExecutor` (Node.js V8) | `247.65` | `1,934.74` | `9.29%` | `1.00x` |
| C++17 `ReferencePrecision` (Bit-Exact) | `27.21` | `212.59` | `1.02%` | **`9.10x`** |
| C++17 `EmbeddedFloat32` (Q32 Phase + F32) | `19.26` | `150.46` | `0.72%` | **`12.86x`** |

Note: These measurements are desktop x86_64 host numbers. Hardware MCU (e.g., STM32H743) cycle counts remain analytical until measured on real silicon (`hardwareQualified: false`, `stm32SiliconMeasured: false`).

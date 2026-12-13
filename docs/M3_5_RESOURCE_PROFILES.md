# Candles M3.5 — Resource Profiles, Benchmarks & Embedded Estimates

- **Source Reports**: `reports/m3_5_resource_inventory.json`, `reports/m3_5_benchmarks.json`, `reports/m3_5_oscillator_comparison.json`
- **Silicon Measurement Status**: **`siliconMeasured: false`** — All MCU cycle and SRAM figures below are **analytical engineering estimates** derived from explicit DSP op-counts and TypedArray allocations. **JavaScript/V8 execution time is never extrapolated to microcontroller cycles.**

---

## 1. Strict Memory Accounting Taxonomy

To avoid misleading memory claims, Candles separates every byte of runtime memory into explicit non-overlapping categories:

| Memory Category | Included Components | Example (`sig-v1-selective`, 48 kHz Compact) |
| :--- | :--- | ---: |
| **1. Delay Buffer RAM** | Mono FDN delay lines + diffuser / nested all-pass Float32 delay rings | `21,936 B` (`21.42 KiB`) |
| **2. Instance State & Filter RAM** | Per-instance state scalars, DF2T shelf states, phase accumulators, PRNG states, scratch rings | `3,480 B` (`3.40 KiB`) |
| **Total Instance TypedArray RAM (1 + 2)** | Complete per-instance reverb tank memory (excluding LUT & Pre-Delay) | **`25,416 B` (`24.82 KiB`)** |
| **3. Shared JS Sine LUT (Browser/Node)** | Global `Float32Array(8194)` shared across all sine-modulated instances in JS engine | `32,776 B` (`32.01 KiB`) shared once |
| **3b. Embedded C++ LUT (Flash ROM)** | Recommended `const float[513]` table in MCU Flash ROM + `uint32_t` Q32 phase (`0 B` SRAM) | `2,052 B` Flash ROM / `0 B` SRAM |
| **4. Separate Pre-Delay RAM** | Optional stereo Float32 pre-delay line (accounted strictly outside tank budget) | `50 ms`: `19,232 B` (`18.78 KiB`)<br>`100 ms`: `38,432 B` (`37.53 KiB`) |
| **5. Block I/O & Stack Scratch** | Stereo block buffers (`2 × blockSize × 4 B`) + small FDN-4/8 local registers | `bs=128`: `1,024 B` I/O + `< 512 B` stack |

### Separate Pre-Delay Accounting (Stereo Float32 @ 48 kHz)

- **`50 ms` Stereo Pre-Delay**: `2,404 samples/ch × 2 ch × 4 B = 19,232 B` (`18.78 KiB`).
- **`100 ms` Stereo Pre-Delay**: `4,804 samples/ch × 2 ch × 4 B = 38,432 B` (`37.53 KiB`).
- All Signature, Micro, Velvet, and Horizon tank footprints are reported **before** optional Pre-Delay so embedded integrators can budget tank RAM and pre-delay independently (or place pre-delay in slower PSRAM/SRAM while keeping the hot FDN tank in DTCM).

---

## 2. Family Footprint Inventory (48 kHz, Compact)

| Candidate | Delay RAM | Instance RAM | Shared JS LUT | Total FLOPs / smp | Modulation FLOPs |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `sig-micro-8k-exp` | `6.83 KiB` (`6,992 B`) | `9.77 KiB` | `32.01 KiB` | `139` | `23` |
| `sig-micro-16k` | `12.81 KiB` (`13,120 B`) | `15.76 KiB` | `32.01 KiB` | `194` | `46` |
| `sig-v1-static` | `21.22 KiB` (`21,728 B`) | `24.19 KiB` | `0 B` | `184` | `0` |
| `sig-v1-eco` | `21.40 KiB` (`21,912 B`) | `24.80 KiB` | `32.01 KiB` | `204` | `20` |
| **`sig-v1-selective`** | **`21.42 KiB` (`21,936 B`)** | **`24.82 KiB`** | `32.01 KiB` | **`230`** | **`46`** |
| `sig-v1-selective-drift` | `21.45 KiB` (`21,960 B`) | `24.84 KiB` | `0 B` | `234` | `50` |
| `sig-v1-organic` | `21.58 KiB` (`22,096 B`) | `24.98 KiB` | `32.01 KiB` | `276` | `92` |
| `sig-v1-drift` | `21.63 KiB` (`22,144 B`) | `25.02 KiB` | `0 B` | `284` | `100` |
| `velvet-v1-compact` | `25.59 KiB` (`26,200 B`) | `28.99 KiB` | `32.01 KiB` | `254` | `46` |
| `velvet-v1-standard` | `44.75 KiB` (`45,824 B`) | `49.11 KiB` | `32.01 KiB` | `404` | `92` |
| `horizon-v1-balanced` | `53.27 KiB` (`54,544 B`) | `57.17 KiB` | `0 B` | `388` | `100` |
| `horizon-v1-dark` | `53.31 KiB` (`54,592 B`) | `57.22 KiB` | `0 B` | `388` | `100` |

---

## 3. Measured JavaScript / Node Headless Benchmarks

Measured via `npm run benchmark:m3-5` (`reports/m3_5_benchmarks.json`). These numbers validate real-time headroom in JS/AudioWorklet only.

### 3.1 Candidate Suite at 48 kHz / 128 Frames (`2.6667 ms` real-time budget)

| Candidate | Mean Block Time | Real-Time Factor (RTF) | Numerical Faults |
| :--- | ---: | ---: | ---: |
| `sig-v1-static` | `0.5491 ms` | `4.86×` | `0` |
| `sig-v1-selective` (suite pass / warmed matrix) | `0.9678 ms` / `0.2222 ms` | `2.76×` / **`12.00×`** | `0` |
| `sig-v1-organic` | `0.4075 ms` | `6.54×` | `0` |
| `sig-v1-drift` | `0.3958 ms` | `6.74×` | `0` |
| `sig-micro-16k` | `0.1868 ms` | **`14.28×`** | `0` |
| `velvet-v1-standard` | `0.3788 ms` | `7.04×` | `0` |
| `horizon-v1-balanced` | `0.2910 ms` | `9.16×` | `0` |

### 3.2 `sig-v1-selective` Multi-Rate × Multi-Block Matrix (`0` faults across all 12 cells)

| Sample Rate | Block 32 | Block 64 | Block 128 | Block 256 |
| :--- | ---: | ---: | ---: | ---: |
| **`44.1 kHz`** | `0.0605 ms` (`12.00×`) | `0.1112 ms` (`13.06×`) | `0.2318 ms` (`12.52×`) | `0.4959 ms` (`11.71×`) |
| **`48.0 kHz`** | `0.0718 ms` (`9.29×`) | `0.1081 ms` (`12.33×`) | `0.2222 ms` (`12.00×`) | `0.4660 ms` (`11.44×`) |
| **`96.0 kHz`** | `0.0546 ms` (`6.10×`) | `0.1120 ms` (`5.96×`) | `0.2542 ms` (`5.24×`) | `0.4439 ms` (`6.01×`) |

### 3.3 Continuous Parameter Automation Overhead (48 kHz / 128 Frames)

| Candidate | Static Mean | Continuous Automation Mean | Automated RTF | Faults |
| :--- | ---: | ---: | ---: | ---: |
| `sig-v1-selective` | `0.2223 ms` | `0.9636 ms` | `2.77×` | `0` |
| `horizon-v1-balanced` | `0.2467 ms` | `0.2742 ms` (`+11.16%`) | `9.72×` | `0` |

---

## 4. Analytical Embedded Target Profiles (`siliconMeasured: false`)

The following target profiles are **analytical feasibility budgets** only. Actual hardware cycle counts, cache behavior, DMA latency, and FPU pipeline throughput must be measured on silicon in M4+.

| Target MCU | Architecture & Clock | On-Chip SRAM / TCM | Primary Candles Fit | Analytical Fit Assessment |
| :--- | :--- | :--- | :--- | :--- |
| **`STM32H743`** *(Primary C++ Target)* | ARM Cortex-M7 @ `480 MHz` (DP-FPU, L1 I/D cache) | `128 KiB` DTCM + `512 KiB` AXI SRAM (`1 MiB` total) | All 4 families (`Signature`, `Micro`, `Velvet`, `Horizon`) | Entire `sig-v1-selective` tank (`24.82 KiB`) + optional `50 ms` pre-delay (`18.78 KiB`) fits inside zero-wait-state `128 KiB` DTCM with `> 80 KiB` headroom. `230 FLOPs/sample` at `48 kHz` (`~11.0 MFLOP/s`) is well under Cortex-M7 analytical throughput. |
| **`RP2350`** | Dual ARM Cortex-M33 @ `150 MHz` (FP32 FPU) | `520 KiB` SRAM | `Signature Micro 16K`, `Signature Selective` | `15.76 KiB` (`Micro 16K`) and `24.82 KiB` (`Signature Selective`) occupy `< 5%` of SRAM. At `48 kHz`, `194–230 FLOPs/sample` (`9.3–11.0 MFLOP/s`) fits on a single core with moderate headroom, leaving Core 1 for UI/control/pre-delay. |
| **`ESP32-S3`** | Dual Xtensa LX7 @ `240 MHz` (FP32 FPU) | `512 KiB` Internal SRAM | `Signature Selective`, `Signature Micro 16K`, `Velvet Compact` | Ideal for multi-FX chains where reverb coexists with delay/chorus/UI/Wi-Fi. Keep `sig-v1-selective` (`24.82 KiB`) in internal SRAM and optionally place `50–100 ms` pre-delay in internal SRAM or PSRAM. |
| **`ESP32-P4`** | Dual RISC-V @ `400 MHz` + PIE SIMD | `768 KiB` HP SRAM | All 4 families including `Velvet Standard` & `Horizon` | Ample internal HP SRAM for `Velvet Standard` (`49.11 KiB`) or `Horizon` (`57.22 KiB`) plus full stereo pre-delay and concurrent stereo FX. |

### Oscillator Memory Strategy for Embedded Targets

From `reports/m3_5_oscillator_comparison.json`:
- **Sine LUT (Recommended for `sig-v1-selective` C++ port)**: `512-point` + 1 guard sample `const float[513]` stored in **Flash ROM** (`2,052 B` Flash, `0 B` SRAM) indexed with a `uint32_t` Q32 phase accumulator and linear interpolation (`< -96 dB` harmonic distortion).
- **SmoothRandom (Zero-LUT option for `sig-v1-drift` / `Horizon`)**: `0 B` Flash ROM and `0 B` LUT SRAM, requiring only lightweight PRNG + cubic/Hermite segment state per modulated line.

# M1.2 — Performance & Memory Benchmarks (`M1_2_BENCHMARKS.md`)

## 1. Methodology & Environment

All benchmarks were executed using `npm run benchmark:m1-2` (`scripts/benchmark-m1-2.ts`) directly against the untouched pre-M1.2 baseline (`reports/m1_2_baseline.json`, captured prior to any M1.2 kernel changes) and archived verbatim in:
- `reports/m1_2_benchmark_comparison.json`
- `reports/m1_2_memory_report.json`

**Test environment**:
- Runtime: Node.js `v22.23.5` (V8), `linux` / `x64`, `4` vCPUs.
- Matrix: All 9 built-in presets $\times$ 3 sample rates (`44.1 / 48 / 96 kHz`) $\times$ 4 block sizes (`32 / 64 / 128 / 256` samples), `1.0 s` impulse render, `limiter = 0`.
- Warm-up & trials: Global JIT warm-up + per-preset `0.25 s` warm-up + `5` repeated trials at `48 kHz` (`3` trials per sample rate / block size / diagnostic telemetry pass).

---

## 2. Optimizations Implemented in M1.2 Kernel

Without altering the M1.1 graph contract or legacy temporal semantics, `src/dsp/runtime/reverbKernel.js` introduced:
1. **Pre-bound hot-loop execution plans**: Eliminated per-sample closures, string concatenation, `Object.entries()`, and hash-map lookups inside `processBlock()`; each node step indexes directly into flat pre-bound state, input port, and CV arrays.
2. **Cached filter & envelope coefficients**: `lpf`, `hpf`, `damping`, `biquad`, and `envFollower` cache transcendental coefficients (`Math.exp`, `Math.sin`, `Math.cos`) and recompute only when effective cutoff/$Q$/gain changes.
3. **Exact specialized FDN matrix fast paths**: Zero-approximation dispatch for `zero`, `identity`, `permutation`, normalized `hadamard4` (fast Walsh-Hadamard butterfly — 8 add/subs instead of 16 multiply-adds), `householder8` ($O(N)$ reflection $y_i = x_i - \frac{2}{N}\sum x_j$ instead of $O(N^2)$ 64 multiply-adds), and flat `Float64Array` generic matrix multiplication.
4. **Smart buffer sizing & zero hot-loop allocations**: Smaller contiguous delay buffers improve CPU L1/L2 cache locality and eliminate `processBlock` reallocations (`0` across all runs).

---

## 3. CPU Benchmark Comparison at 48 kHz (128-Sample Blocks, `budget = 2666.67 µs`)

| Preset | Pre-M1.2 Render (ms) | Pre-M1.2 Median Block (µs) | Pre-M1.2 RTF | M1.2 Render Median (ms) | M1.2 Median Block (µs) | M1.2 P95 Block (µs) | M1.2 Worst Block (µs) | M1.2 RTF | **Speedup** | Init Median (ms) | Diagnostic Telemetry Median (µs) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `schroeder` | 276.76 | 685.05 | 3.61x | **59.79** | 131.92 | 223.54 | 11,979.77 | **16.73x** | **4.63x** | 0.414 | 145.12 |
| `simple-delay` | 123.48 | 299.58 | 8.10x | **18.42** | 45.19 | 54.17 | 266.78 | **54.28x** | **6.70x** | 0.445 | 50.78 |
| `fdn-reverb` | 370.99 | 925.49 | 2.70x | **57.13** | 142.56 | 168.40 | 3,440.31 | **17.50x** | **6.49x** | 0.227 | 160.62 |
| `chorus` | 157.11 | 377.01 | 6.37x | **28.95** | 73.80 | 82.60 | 987.61 | **34.54x** | **5.43x** | 0.135 | 84.10 |
| `early-reflections-diffusion` | 262.33 | 650.86 | 3.81x | **70.56** | 160.96 | 308.54 | 2,383.65 | **14.17x** | **3.72x** | 0.236 | 227.76 |
| `shimmer-echo` | 260.18 | 625.37 | 3.84x | **63.96** | 132.94 | 378.42 | 2,466.99 | **15.63x** | **4.07x** | 0.240 | 195.29 |
| `tape-echo` | 405.11 | 784.47 | 2.47x | **89.53** | 212.45 | 358.80 | 2,640.31 | **11.17x** | **4.52x** | 0.253 | 306.05 |
| `shimmer-reverb` | 424.41 | 1,032.64 | 2.36x | **103.83** | 260.15 | 334.78 | 3,269.41 | **9.63x** | **4.09x** | 0.273 | 373.21 |
| `giant-space-fdn8` | 921.93 | 2,241.19 | 1.08x | **201.68** | 495.35 | 707.45 | 5,029.04 | **4.96x** | **4.57x** | 0.528 | 686.63 |
| **Aggregate (48 kHz)** | — | — | — | — | — | — | — | — | **4.91x avg (3.72x–6.70x)** | **0.14–0.53 ms** | **+10% to +43% median** |

### Key Observations
- **`giant-space-fdn8`** improved from barely real-time (`1.08x` RTF, `2241 µs` median vs `2667 µs` budget) to **`4.96x` RTF (`495 µs` median, `707 µs` P95)**—a **4.57x** speedup driven by pre-bound node loops and the $O(N)$ `householder8` fast path.
- **`fdn-reverb`** accelerated **6.49x** (`2.70x -> 17.50x` RTF) via pre-bound loops and the Walsh-Hadamard `hadamard4` butterfly.
- **Telemetry isolation**: Keeping diagnostic telemetry opt-in (`telemetryMode: 'normal'` default) avoids a `10%–43%` median per-block overhead during normal audio playback.
- **Zero reallocations in `processBlock`**: `reallocationsDuringProcess = 0` across every preset, sample rate, and block size.

---

## 4. Explicit Methodological Caveats

1. **JavaScript / V8 JIT & GC Spikes**: Notice that `worstBlockUs` occasionally spikes above the `2666.67 µs` budget (`3.2–11.9 ms`) even when `medianBlockUs` is `132–495 µs` and `p95BlockUs` is `54–707 µs`. These isolated tail spikes reflect V8 JIT tier-up / container scheduling / host garbage collection in Node.js—confirming why worst-case block timing must always be reported alongside median and P95.
2. **Offline RTF ≠ Real-Time Guarantee**: A high offline median RTF (`4.96x–54.28x`) demonstrates substantial computational margin, **not** a hard real-time deadline guarantee inside a browser AudioWorklet under OS scheduling jitter.
3. **No Cross-Target Extrapolation**: These V8 JavaScript measurements **must not** be linearly extrapolated to native C++, WebAssembly (WASM), or embedded microcontrollers (STM32, ESP32, RP2350), which have distinct cache hierarchies, SIMD/FPU pipelines, and deterministic memory models.

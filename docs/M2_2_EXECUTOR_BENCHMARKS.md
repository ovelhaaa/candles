# CANDLES — M2.2 Head-to-Head Executor Benchmarks

**Milestone:** M2.2  
**Evidence Report:** `reports/m2_2_executor_benchmarks.json`  
**Command:** `npm run benchmark:executor`  
**Environment:** Node.js `v22.23.5`, `linux/x64` (4 vCPU), `48 kHz`, `128`-sample blocks (`2.6667 ms` real-time budget per block), `enableParamSmoothing: true`, `memoryProfile: 'flexible'`, JIT warm-up separated from measured steady-state loops.

---

## 1. Legacy (`ReverbDspKernel`) vs Causal (`CandlesCausalExecutor`) Throughput

| Topology | Nodes / IR Ops | Compile (ms) | Prepare (ms) | Reset (ms) | Legacy ms/blk (RT×) | Causal ms/blk (RT×) | Speedup (Cau/Leg) | Diagnostic Overhead | TypedArrays |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `minimal_passthrough` | 2 / 3 | 1.164 | 0.321 | 0.001 | 0.0127 (210.44×) | 0.0118 (226.03×) | **1.074×** | 2.142× | 0.1 KiB |
| `cascade_8_filters` | 10 / 19 | 2.337 | 1.072 | 0.008 | 0.0876 (30.43×) | 0.0532 (50.17×) | **1.649×** | 1.448× | 1.0 KiB |
| `parallel_4_delays` | 7 / 20 | 3.040 | 1.410 | 0.008 | 0.1247 (21.39×) | 0.1134 (23.52×) | **1.099×** | 1.337× | 107.5 KiB |
| `schroeder_4comb_2allpass` | 8 / 24 | 3.746 | 1.674 | 0.009 | 0.1684 (15.83×) | 0.1580 (16.88×) | **1.066×** | 1.307× | 83.2 KiB |
| `fdn4_hadamard` | 9 / 29 | 5.207 | 2.226 | 0.009 | 0.1918 (13.91×) | 0.1526 (17.47×) | **1.256×** | 1.244× | 133.3 KiB |
| `fdn8_householder` | 20 / 64 | 13.095 | 5.717 | 0.021 | 0.3716 (7.18×) | 0.3410 (7.82×) | **1.090×** | 1.363× | 256.5 KiB |
| `large_preset_giant_space_fdn8` | 15 / 54 | 10.176 | 5.752 | 0.025 | 0.4431 (6.02×) | 0.3095 (8.62×) | **1.432×** | 1.320× | 544.4 KiB |

### Summary Statistics
- **Geometric mean speedup (Causal vs Legacy):** **1.222×** (all 7 topologies faster in causal mode: `1.066×` to `1.649×`).
- **Minimum causal real-time headroom @ 48 kHz:** **7.82× RT** (`fdn8_householder`), **8.62× RT** on the largest factory preset (`Giant Space (FDN-8)`).
- **`reset()` latency:** `0.001`–`0.025 ms` across all topologies.
- **`diagnosticMode: true` overhead:** `1.244×`–`2.142×` (off by default in production; intended strictly for test/qualification).

---

## 2. Scientific Methodology & Caveats

1. **Not an AudioWorklet Benchmark:** These timings measure headless Node.js (V8) single-thread throughput. Browser `AudioWorklet` scheduling jitter, `MessagePort` serialization latency, and browser-engine variance will be qualified directly in Milestone M2.3.
2. **Zero Explicit Allocations vs GC-Free Proof:** While `CandlesCausalExecutor.processBlock()` allocates zero explicit JS objects or arrays in steady state, V8 JIT compilation, polymorphic inline caches, and runtime garbage collection internals cannot be mathematically guaranteed GC-free from userland JS.
3. **Workload Variance:** Running benchmarks concurrently with heavy test suites versus standalone causes normal V8 CPU-cache variation (standalone run reported above; `m2_2_executor_benchmarks.json` contains exact full measurements).

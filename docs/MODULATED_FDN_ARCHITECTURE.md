# Candles M3.4 — Modulated Stereo FDN Architecture & Resource Footprint

## 1. Execution Signal Flow Inside `stereoFdn`

Inside `src/dsp/executor/runtime/causalExecutor.ts`, each `stereoFdn` node remains strictly split into `READ_STATE` / `WRITE_STATE` causal phases with mono internal delay lines:

1. **Fast Path Check (`modIsStaticFastPath === 1`)**: Whenever `modulationEnabled === false` or `modDepthMs === 0` (and no active `perLineDepthMs > 0`), the executor skips all modulator and fractional delay logic and executes the exact M3.3 integer read loop with **0 bytes** of modulation state allocation and **bit-exact** output parity.
2. **Active LTV Read Phase**: For each line $i \in \{0, \dots, N-1\}$:
   - Advance per-line smoothed modulation depth `depthCurr[i]` toward `depthTarget[i]` (one-pole smoothing, zero zipper noise when ramping `0 -> >0 -> 0` or entering Freeze).
   - Advance deterministic generator (`LUT sine` or `smoothRandom`) with zero trig calls and zero `Math.random()`.
   - Compute instantaneous strictly causal delay $d_i[n] = m_{i,0} + \text{depthCurr}[i] \cdot q_i[n]$, clamped to `[minCausalDelay, capacity - guard]`.
   - Read from mono Float32 circular buffer using the configured interpolator (`integer`, `linear`, `cubic`, or opt-in `allpassExperimental`).
   - Selective per-line optimization: any line with `depthCurr[i] === 0` automatically drops to a 1-op integer read even when other lines in the tank are modulated!
3. **Post-Absorption Extraction Tap (`M3.4.0-D`)**: Layout explicitly declares `extractionTapPosition: 'POST_ABSORPTION_TAP'`. Each read sample passes through its per-line absorption filter $H_i(z)$ (first-order shelf or biquad shelf), then is extracted via matrix $C$ to stereo outputs `(outL, outR)` and fed back through orthogonal/structured matrix $A$ plus stereo input injection $B$ before writing to `buf[ptr]`.

---

## 2. Static Zero-Overhead Proof & Measured Memory Footprint

Verified in `reports/m3_4_memory_footprint.json` (`48 kHz`, `compact` memory profile):

- **Zero-Byte Static Parity**:
  - `FDN-4 Static (M3.3 Parity)`: `15,853 B` total TypedArray RAM.
  - `FDN-4 (modDepthMs = 0)`: `15,853 B` total TypedArray RAM (`deltaBytes = 0`, `zeroByteStaticParityVerified = true`).

| Architecture (`compact` profile) | Delay Buffer RAM | Scalar State RAM | Total TypedArray RAM | Analytical Mod FLOPs/smp | Trig Calls/smp |
| :--- | ---: | ---: | ---: | ---: | :---: |
| `FDN-4 Static` | `13,736 B` (`13.41 KiB`) | `928 B` | `15,853 B` (`15.48 KiB`) | `0` | `0` |
| `FDN-4 Mod Linear + Multi-Rate Sine` | `14,120 B` (`13.79 KiB`) | `1,364 B` | `16,673 B` (`16.28 KiB`) | `40` | `0` |
| `FDN-4 Mod Cubic + Multi-Rate Sine` | `14,120 B` (`13.79 KiB`) | `1,364 B` | `16,673 B` (`16.28 KiB`) | `92` | `0` |
| `FDN-4 Mod Cubic + SmoothRandom` | `14,168 B` (`13.84 KiB`) | `1,364 B` | `16,721 B` (`16.33 KiB`) | `100` | `0` |
| `FDN-8 Static` | `27,120 B` (`26.48 KiB`) | `1,472 B` | `29,781 B` (`29.08 KiB`) | `0` | `0` |
| `FDN-8 Mod Cubic + Multi-Rate Sine` | `27,952 B` (`27.30 KiB`) | `2,344 B` | `31,485 B` (`30.75 KiB`) | `184` | `0` |
| `FDN-8 Mod Cubic + SmoothRandom` | `28,112 B` (`27.45 KiB`) | `2,344 B` | `31,645 B` (`30.90 KiB`) | `200` | `0` |

Modulating all 4 lines of an FDN-4 with Cubic Catmull-Rom adds only **`+820 B` to `+868 B`** of total RAM (headroom + guard + modulator state) while preserving the exact nominal integer delay lengths $m_{i,0}$ used by absorption design.

---

## 3. Host Runtime Benchmarks & Float32 Precision Audit

Measured in Node.js V8 over `4.0 s` of stereo `48 kHz` audio (`128`-sample blocks, zero allocations in `processBlock`, `reports/m3_4_performance_benchmark.json`):

| Case | Realtime Factor | ns / Stereo Sample | Overhead vs Static | Allocs in `processBlock` |
| :--- | ---: | ---: | ---: | :---: |
| `FDN-4 Static` | `37.65x` | `553.3 ns` | `0.00%` | `0` |
| `FDN-4 Mod Cubic + Multi-Rate Sine` | `23.34x` | `892.7 ns` | `+61.34%` | `0` |
| `FDN-4 Mod Cubic + SmoothRandom` | `24.05x` | `866.4 ns` | `+56.59%` | `0` |
| `FDN-8 Static` | `22.02x` | `946.0 ns` | `0.00%` | `0` |
| `FDN-8 Mod Cubic + Multi-Rate Sine` | `13.72x` | `1,518.2 ns` | `+60.49%` | `0` |
| `FDN-8 Mod Cubic + SmoothRandom` | `15.09x` | `1,380.3 ns` | `+45.91%` | `0` |

*Note*: JavaScript/V8 timings measure host execution efficiency only and are **never** extrapolated to MCU cycle counts.

**Float32 Precision Audit** (`reports/m3_4_float32_precision_audit.json`):
- `Float32` circular delay buffers + `Float64` oscillator phase and shelf filter states (`f32_storage_f64_accum`).
- Cubic interpolation quantization error (Float32 storage vs Float64 reference): `maxAbsError = 3.24e-8`, `rmsError = 6.87e-9`, equivalent SNR = **`163.26 dB`**.
- 5-second modulated FDN-4 tail (`RT60 = 4.0 s`): `subnormalSampleCount = 0`, `nonFiniteCount = 0`, final-second RMS `-109.44 dB`.

---

## 4. Placement & Selective-Line Findings

- **Modulation Placement & `modAllpass` Audit** (`reports/m3_4_modulation_placement_study.json`):
  - `modAllpass` primitive passed behavioral audit (`staticParityMaxDiff = 0`, `staticParityBitExact = true`, `causalityVerified = true`, `energyBoundedUnderModulation = true`, `passiveDecayRatio = 1.63e-13`, `0` non-finite samples).
  - Tank modulation cuts FDN-4 late periodicity from `0.4658` (static) down to `0.2797` (`-40.0%`) and speeds mixing time from `378.8 ms` to `152.1 ms`.
- **Selective Per-Line Modulation** (`reports/m3_4_selective_line_modulation.json`):
  - Modulating **only the 2 longest lines** (`[0, 0, 0.55, 0.55] ms`) cuts periodicity from `0.4658` to `0.2883` (`-38.1%`) and improves spectral peak persistence by `+0.71 dB` vs static, while halving modulation FLOPs (`46 FLOPs/smp` vs `92 FLOPs/smp`) and modulation headroom RAM (`224 B` vs `368 B`)!
  - By contrast, modulating only the 2 shortest lines (`[0.55, 0.55, 0, 0] ms`) leaves periodicity high (`0.4425`). Longer lines dominate low-order loop periodicity and yield the highest acoustic return per FLOP.

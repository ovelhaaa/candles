# DSP Circular Buffer Allocation Policy (`DSP_BUFFER_POLICY.md`)

## 1. Problem Statement (Pre-M1.2)

Prior to M1.2, every delay-bearing node (`delay`, `modDelay`, `comb`, `allpass`, `multitap`, `pitchShift`) unconditionally allocated a fixed **2-second stereo `Float32Array` pair** (`2 * sr * 2 * 4` bytes = `768 KB` per node at `48 kHz`, `1.536 MB` per node at `96 kHz`), regardless of whether the node requested `1.7 ms` (Schroeder all-pass) or `400 ms` (Tape Echo). Across the 9 built-in presets at `48 kHz`, this wasted **21.24 MB** of RAM, and `giant-space-fdn8` alone consumed **5.86 MB** (11.72 MB at 96 kHz).

---

## 2. Two-Profile Allocation Policy (`src/dsp/memory/bufferPolicy.ts`)

M1.2 introduces deterministic, per-node buffer sizing governed by `computeBufferCapacitySamples()` with two explicit profiles selectable on `ReverbDspKernel({ memoryProfile })`:

1. **`flexible` (default — interactive UI editing)**:
   - Sizes each buffer for the node's requested delay + generous modulation/editing headroom so interactive slider drags and LFO modulation rarely require resizing:
     - Base delay: `requestedDelayMs` (or max tap time for `multitap`, or `windowMs` for `pitchShift`).
     - Headroom margin: `max(20 ms, 0.5 * requestedDelayMs)` for static delay nodes; extra modulation headroom (`+35 ms` or `>= 100%` of base delay up to cap) when the node is `modDelay` or has active CV/modulation connections.
     - Minimum floor: `25 ms` (or `>= 16` samples) + `8` guard samples for 4-point cubic interpolation.
2. **`compact` (memory-constrained / embedded-oriented / headless export)**:
   - Tightly bounds each buffer to `requestedDelayMs + modulationMarginMs + 8 guard samples` (with `2 ms` safety margin for unmodulated nodes, and exact modulation excursion margin for modulated nodes).

### Safe Out-of-Loop Resizing & Zero-Reallocation Hot Path
- **Invariant**: `processBlock()` **never** allocates or resizes typed arrays (`reallocationsDuringProcess === 0` is continuously tracked and asserted in tests and benchmarks).
- When a structural graph update (`setGraph`) or parameter update (`updateParameters` outside the audio sample loop) requests a delay exceeding current buffer capacity, `resizeCircularBufferPreserveHistory()` allocates the larger `Float32Array` pair and copies the chronological delay history from oldest to newest before swapping pointers—eliminating abrupt state-wipe clicks while keeping the hot sample loop allocation-free.

---

## 3. Real Measured Memory Savings (48 kHz, All 9 Factory Presets)

Data directly from `reports/m1_2_memory_report.json` compared against the untouched pre-M1.2 baseline (`reports/m1_2_baseline.json`):

| Preset | Nodes | Pre-M1.2 Baseline (Bytes / MB) | M1.2 Flexible (Bytes / MB) | Flexible Savings | M1.2 Compact (Bytes / MB) | Compact Savings | Reallocs in `processBlock` |
|---|---:|---:|---:|---:|---:|---:|---:|
| `schroeder` | 8 | 3,840,000 (3.66 MB) | 84,216 (0.080 MB) | **-97.81%** | 48,176 (0.046 MB) | **-98.75%** | 0 |
| `simple-delay` | 4 | 768,000 (0.73 MB) | 172,864 (0.165 MB) | **-77.49%** | 116,032 (0.111 MB) | **-84.89%** | 0 |
| `fdn-reverb` | 9 | 3,072,000 (2.93 MB) | 135,280 (0.129 MB) | **-95.60%** | 61,552 (0.059 MB) | **-98.00%** | 0 |
| `chorus` | 5 | 768,000 (0.73 MB) | 26,952 (0.026 MB) | **-96.49%** | 13,512 (0.013 MB) | **-98.24%** | 0 |
| `early-reflections-diffusion` | 7 | 2,304,000 (2.20 MB) | 60,944 (0.058 MB) | **-97.35%** | 31,000 (0.030 MB) | **-98.65%** | 0 |
| `shimmer-echo` | 6 | 1,536,000 (1.46 MB) | 261,248 (0.249 MB) | **-82.99%** | 175,616 (0.168 MB) | **-88.57%** | 0 |
| `tape-echo` | 8 | 768,000 (0.73 MB) | 230,464 (0.220 MB) | **-69.99%** | 172,864 (0.165 MB) | **-77.49%** | 0 |
| `shimmer-reverb` | 9 | 3,072,000 (2.93 MB) | 169,600 (0.162 MB) | **-94.48%** | 104,712 (0.100 MB) | **-96.59%** | 0 |
| `giant-space-fdn8` | 15 | 6,144,000 (5.86 MB) | 554,960 (0.529 MB) | **-90.97%** | 371,488 (0.354 MB) | **-93.95%** | 0 |
| **TOTAL (All 9 Presets)** | **71** | **22,272,000 (21.24 MB)** | **1,696,528 (1.62 MB)** | **-92.38%** | **1,094,952 (1.04 MB)** | **-95.08%** | **0** |

At `96 kHz`, all savings ratios hold identically (`-92.38%` flexible, `-95.08%` compact) because capacities scale proportionally with sample rate while preserving exact millisecond delay + headroom semantics.

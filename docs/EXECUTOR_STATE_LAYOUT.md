# CANDLES — Causal Executor State & Memory Layout

**Milestone:** M2.2  
**Evidence Report:** `reports/m2_2_memory_report.json`  
**Source:** `src/dsp/executor/preparation/preparePlan.ts`, `src/dsp/executor/runtime/causalExecutor.ts`

---

## 1. Flat Pre-Allocated TypedArray Storage Architecture

During `executor.prepare(ir, options)`, `CandlesCausalExecutor` converts symbolic Graph IR v2 slots into flat, pre-allocated TypedArray pools. No delay buffers, state vectors, or signal slots are allocated during steady-state `processBlock()` execution.

| Storage Pool | TypedArray Type | Layout | Indexing |
|---|---|---|---|
| **Signal Storage** | `Float64Array` | `signalSlotCount * 2` interleaved `[L, R]` pairs | `slotIdx << 1` (L), `(slotIdx << 1) + 1` (R) |
| **Parameter Storage** | `Float64Array` × 3 + `Uint8Array` | `paramCurrent[]`, `paramTarget[]`, `paramCoeff[]`, `paramSmoothingActive[]` + contiguous matrix coefficient `Float64Array`s | `paramIdx` |
| **Scalar State Pools** | `Float64Array` + `Int32Array` per stateful node | Mirrors `StateSlot.fields` from IR v2 (`z1`, `z2`, phase accumulators, envelope followers, phaser AP banks, probe rings) | `node.stateIdx` |
| **Circular Delay Buffers** | `Float32Array` (`bufferL`, `bufferR`) per buffer slot | Power-of-two or policy-sized `capacitySamples` from `calculateNodeBufferSamples()` (`compact` or `flexible` profile) | `node.bufferIdx`, `ptr` cursor |
| **Diagnostic Guard Buffers** | `Uint8Array` (allocated only when `diagnosticMode: true`) | `slotWrittenFlags[]`, `nodeSmoothedFlags[]` cleared per sample | `slotIdx` / `nodeIdx` |

---

## 2. Measured TypedArray Footprint Across All 9 Factory Presets (48 kHz)

Exact measurements from `reports/m2_2_memory_report.json`:

| Preset | Delay Buffers | Compact Profile (TypedArrays) | Flexible Profile (TypedArrays) | IR Logical DSP Bytes (Flexible) |
|---|---:|---:|---:|---:|
| Simple Chorus | 1 | 13.67 KiB (13,995 B) | 26.79 KiB (27,435 B) | 27,040 B |
| Early Reflections & Diffusion | 3 | 31.18 KiB (31,925 B) | 60.42 KiB (61,869 B) | 61,124 B |
| Schroeder Reverb | 5 | 48.02 KiB (49,172 B) | 83.21 KiB (85,212 B) | 84,444 B |
| 4×4 FDN Reverb | 4 | 61.27 KiB (62,742 B) | 133.27 KiB (136,470 B) | 135,520 B |
| Shimmer Reverb | 4 | 103.48 KiB (105,959 B) | 166.84 KiB (170,847 B) | 169,860 B |
| Simple Echo | 1 | 113.67 KiB (116,401 B) | 169.17 KiB (173,233 B) | 172,932 B |
| Tape Echo | 1 | 169.71 KiB (173,780 B) | 225.96 KiB (231,380 B) | 230,632 B |
| Shimmer Echo | 2 | 172.18 KiB (176,313 B) | 255.81 KiB (261,945 B) | 261,380 B |
| Giant Space (FDN-8) | 8 | 365.21 KiB (373,974 B) | 544.38 KiB (557,446 B) | 555,424 B |

---

## 3. State Lifecycle Operations (`reports/m2_2_state_lifecycle.json`)

- **`reset()`**: Deterministically zeroes all signal slots, delay buffers, filter states, and resets phase cursors (including `pitchShift` dual-grain `0.0 / 0.5` phase offset and `chorus` tri-phase offsets) + snaps parameter smoothers to target. Verified bit-exact replay (`maxAbsDiff = 0`).
- **`panic()`**: Immediately flushes all delay lines, feedback registers, and signal slots to silence (`postPanicPeak = 0`).
- **`transferCompatibleStateFrom(previous)`**: Preserves audio tails across recompiles for matching `(nodeId, nodeType)` pairs, copies and chronologically aligns circular delay history across resized buffers, and cleanly skips incompatible node types with explicit reporting.
- **Macro Isolation**: Multiple instances of the same macro compile to distinct expanded node IDs (`macroInstanceId__internalNodeId`) with strictly disjoint state/buffer slots (`silentInstanceLeak = 0`).

---

## 4. Honest Memory Accounting Caveat

Reported byte counts measure **only** the pre-allocated DSP `TypedArray` backing stores inside `CandlesCausalExecutor`. They intentionally exclude JavaScript object wrapper metadata, V8 hidden classes, compiled JIT code, and AudioWorklet host overhead, and **must not** be interpreted as a proof of embedded microcontroller (MCU) SRAM readiness.

# CANDLES — Compiler Resource Planning

**Milestone:** M2.1  
**Implementation:** `src/dsp/compiler/planning/memoryPlanner.ts`  
**Buffer Sizing Policy:** Reuses M1.2 `src/dsp/policy/bufferPolicy.ts` (zero policy divergence)  
**Validation Evidence:** `reports/m2_1_resource_planning.json`

---

## 1. Honest Accounting Separation

A core scientific integrity rule of M2.1 is **never conflating logical DSP memory, JavaScript runtime overhead, and conceptual native/compiled backend footprint** — and **never misrepresenting static operation counts as measured CPU %, MCPS, or MCU SRAM guarantees**.

`planCompilerResources()` explicitly separates memory into three distinct figures:

1. **Logical DSP Memory (`totalLogicalDspBytes`)**:
   - `dspDelayBufferBytes`: Exact sum of Float32 circular delay buffer bytes allocated via `calculateNodeBufferSamples()` for the chosen `sampleRate` and `memoryProfile` (`flexible` vs `compact`).
   - `logicalStateBytes`: Exact byte sum of persistent scalar/filter/phase state slots.
   - `logicalSignalSlotBytes`: Exact byte sum of transient signal slots (`8` bytes per stereo LR Float32 pair, `4` bytes per mono control slot).
2. **Estimated JS Runtime Working Set (`estimatedTotalJsWorkingSetBytes`)**:
   - Adds explicit, labeled V8/JS object, TypedArray header, and AudioWorklet wrapper overhead estimates on top of logical DSP memory. Clearly labeled as an **estimate**, not a profiler heap measurement.
3. **Conceptual Compiled Flat-Array Backend Footprint (`conceptualCompiledBackendBytes`)**:
   - `dspDelayBufferBytes + logicalStateBytes + aliasedSignalSlotBytes`, representing the theoretical flat-array memory required by a future compiled backend utilizing register/slot aliasing (without claiming concrete MCU SRAM compliance before a backend exists).

---

## 2. Non-Mutating Signal Slot Lifetime & Aliasing Analysis

When an `ExecutionSchedule` is available, `memoryPlanner.ts` computes the liveness interval `[firstWriteStep, lastReadStep]` for every `IRSignalSlot` and runs greedy interval-graph coloring to compute:
- `totalSignalSlots` (unaliased SSA-like slot count)
- `aliasedSignalSlotCount` (minimum physical register/slot count needed without overwriting live values)
- `slotSavingsCount` and `aliasedSignalSlotBytes`

Because M2.1 is compile-only, slot aliasing is **purely analytical and non-mutating**: every IR operation retains its explicit symbolic `slotId` for debuggability and M2.2 verification.

---

## 3. Preset Memory Footprint Comparison (48 kHz & 96 kHz — `reports/m2_1_resource_planning.json`)

| Preset | Flexible 48 kHz DSP Buffers | Compact 48 kHz DSP Buffers | Compact Reduction | Compact 96 kHz DSP Buffers | Est. JS Working Set (Flex 48 kHz) | Signal Slots (Raw -> Aliased) |
|---|---:|---:|---:|---:|---:|---:|
| Schroeder Reverb | 84,216 B | 48,176 B | 42.79% | 96,032 B | 96,220 B | 18 -> 7 |
| Simple Echo | 172,864 B | 116,032 B | 32.88% | 232,000 B | 177,860 B | 7 -> 3 |
| 4x4 FDN Reverb | 135,280 B | 61,552 B | 54.50% | 122,848 B | 149,024 B | 24 -> 11 |
| Simple Chorus | 26,952 B | 13,512 B | 49.87% | 26,952 B | 33,216 B | 9 -> 5 |
| Early Reflections & Diffusion | 60,944 B | 31,000 B | 49.13% | 61,800 B | 71,268 B | 15 -> 7 |
| Shimmer Echo | 261,248 B | 175,616 B | 32.78% | 351,104 B | 269,540 B | 12 -> 4 |
| Tape Echo | 230,464 B | 172,864 B | 24.99% | 345,664 B | 240,968 B | 16 -> 6 |
| Shimmer Reverb | 169,600 B | 104,712 B | 38.26% | 209,160 B | 183,684 B | 25 -> 12 |
| Giant Space (FDN-8) | 554,960 B | 371,488 B | 33.06% | 742,432 B | 579,616 B | 45 -> 23 |

*Note: All 9 presets scale cleanly with sample rate (Compact 96 kHz is ~2.0× Compact 48 kHz) and achieve 24.99%–54.50% per-preset buffer reduction under `compact` vs `flexible` mode (note: M1.2's earlier 95.08% aggregate figure compared against pre-M1.2 hardcoded 10-second buffers; M2.1 compares M1.2 `compact` directly against M1.2 `flexible`).*

---

## 4. Static Per-Sample Operation Inventory (Not Measured CPU / MCPS)

| Preset | Add/Sub | Mul | Buf Read | Buf Write | Interp | Matrix Mul | Transcendental | Data-Dependent? |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Schroeder Reverb | 44 | 48 | 10 | 10 | 10 | 0 | 0 | No |
| Simple Echo | 10 | 16 | 2 | 2 | 2 | 0 | 0 | No |
| 4x4 FDN Reverb | 60 | 46 | 8 | 8 | 8 | 32 | 0 | No |
| Simple Chorus | 11 | 18 | 2 | 2 | 2 | 0 | 1 | No |
| Early Reflections & Diffusion | 32 | 34 | 12 | 6 | 12 | 0 | 0 | No |
| Shimmer Echo | 30 | 42 | 6 | 4 | 6 | 0 | 2 | Yes (`pitch`) |
| Tape Echo | 25 | 36 | 2 | 2 | 2 | 0 | 3 | No |
| Shimmer Reverb | 70 | 58 | 10 | 8 | 10 | 32 | 2 | Yes (`pitch`) |
| Giant Space (FDN-8) | 182 | 86 | 16 | 16 | 16 | 128 | 2 | No |

> **Explicit Limitation:** These counts are static inventories derived from primitive mathematical models. They do **not** represent measured AudioWorklet CPU percentage, MCPS, cache miss rates, or embedded MCU deadline guarantees.

---

## 5. Budget Guardrails & Analysis Config Memory Integration (`M2.1.0-A`)

- **Compiler Budget Check:** Passing `memoryBudgetBytes` in `CompileOptions` emits `MEMORY_BUDGET_EXCEEDED` (`ERROR`) if `totalLogicalDspBytes > memoryBudgetBytes`, or `RESOURCE_WARNING` (`WARNING`) when usage exceeds 80% of budget.
- **Offline Analysis Validator (`M2.1.0-A`):** `src/dsp/analysis/validation/configValidator.ts` was extended to include the active DSP graph's buffer and state working set (`graphIncluded`, `dspBufferBytes`, `dspTotalBytes`) alongside capture/FFT/STFT buffers, preventing silent underestimation of analysis memory on large FDN-8 or high-sample-rate graphs.

# FDN Mono Delay-Line Storage & Memory Proof

## 1. The Architectural Memory Invariant

A True Stereo FDN stores **one single-channel (`Float32`) delay buffer per internal delay line**:

$$
\text{Mono Delay RAM} = 4 \sum_{i=0}^{N-1} c_i \quad \text{bytes}
$$

By contrast, stereo-duplicated FDN architectures allocate paired left/right buffers for every delay line:

$$
\text{Stereo-Duplicated Delay RAM} = 8 \sum_{i=0}^{N-1} c_i = 2 \times \text{Mono Delay RAM}
$$

In `src/dsp/executor/preparation/preparePlan.ts`, `stereoFdn` allocates a single contiguous flat `Float32Array` in `bufferL` of length $\sum_{i=0}^{N-1} c_i$ with `channels: 1` and leaves `bufferR` empty (`length === 0`, `byteLength === 0`). This invariant is verified directly by `tests/fdn/monoDelay.test.ts` for $N \in \{2, 4, 8\}$.

## 2. Capacity Policies (`Compact` vs. `Flexible`)

From `src/dsp/fdn/topology/stereoFdnLayout.ts`:
- **`compact` profile**: $c_i = m_i + 8$ samples per mono line (exact integer delay plus 8 guard samples).
- **`flexible` profile**: $c_i = \lceil 1.35\, m_i \rceil + 16$ samples per mono line (35% live delay-scaling headroom plus guard samples).

## 3. Analytical 50% Savings Proof (`reports/m3_2_memory_report.json`)

At `fs = 48000 Hz`:

| Configuration | Total Mono Samples ($\sum c_i$) | Mono Delay RAM (`4·Σc_i`) | Stereo-Duplicated Equivalent (`8·Σc_i`) | Exact RAM Saved | Savings |
|---|---:|---:|---:|---:|---:|
| Analytic FDN-4 Reference | 3,940 | 15,760 B (15.39 KiB) | 31,520 B (30.78 KiB) | 15,760 B | 50.0% |
| Analytic FDN-8 Reference | 9,230 | 36,920 B (36.05 KiB) | 73,840 B (72.11 KiB) | 36,920 B | 50.0% |

## 4. Measured Memory Across All 7 Stereo FDN Lab Presets (`fs = 48000 Hz`)

Measured directly from `reports/m3_2_presets_matrix.json` and `reports/m3_2_memory_report.json`:

| Preset | $N$ | FDN Mono Delay RAM (Flexible) | Stereo-Dup Equivalent | FDN RAM Saved | Total Delay RAM (Compact) | Total Delay RAM (Flexible) | Target Budget | Meets Target |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Compact Stereo Tank | 4 | 19,216 B | 38,432 B | 19,216 B | 19,680 B | 24,728 B | $\le 32$ KiB | PASS |
| Wide Field | 4 | 26,832 B | 53,664 B | 26,832 B | 19,808 B | 26,832 B | $\le 32$ KiB | PASS |
| Dense Eight | 8 | 51,372 B | 102,744 B | 51,372 B | 37,920 B | 51,372 B | $\le 64$ KiB | PASS |
| Sparse Bloom | 8 | 55,368 B | 110,736 B | 55,368 B | 40,880 B | 55,368 B | $\le 64$ KiB | PASS |
| Velvet Chamber | 4 | 26,044 B | 52,088 B | 26,044 B | 28,736 B | 35,556 B | $\le 64$ KiB | PASS |
| Deep Space | 8 | 84,424 B | 168,848 B | 84,424 B | 71,488 B | 93,512 B | $\le 128$ KiB | PASS |
| Matrix Laboratory | 4 | 23,944 B | 47,888 B | 23,944 B | 17,672 B | 23,944 B | $\le 32$ KiB | PASS |

Notice how **Dense Eight** (`N = 8` mono delay lines) requires only **37,920 B (37.03 KiB)** in Compact mode and **51,372 B (50.17 KiB)** in Flexible mode — fitting comfortably inside 64 KiB, whereas a stereo-duplicated FDN-8 at identical delay lengths would demand **102,744 B (100.34 KiB)** and exceed 64 KiB.

## 5. Active Unread-Sample Energy Accounting

Because circular delay buffers allocate `c_i > m_i` samples (guard slots), `CandlesCausalExecutor.getInternalBufferEnergy()` and `getDiagnostics()` sum **only the $m_i$ active unread samples** currently in transit (`(ptr - d + cap) % cap` for $d = 1 \dots m_i$) rather than stale guard slots. This guarantees exact lossless energy tracking (`maxAbsoluteDrift = 1e-7`) independent of whether the `compact` or `flexible` buffer policy is active.

## 6. Headless Benchmark Comparison: Mono FDN-4 vs. Stereo-Duplicated Reference

From `reports/m3_2_benchmarks.json`:
- **Mono `stereoFdn` FDN-4** delay RAM: `21,132 B`
- **Stereo-Duplicated `fdn4` Graph Reference** delay RAM (including expanded stereo buffers): `109,328 B`
- Total delay-buffer reduction vs. the expanded stereo-duplicated graph reference: **80.67% smaller**, while delivering true full-rank stereo decorrelation (`IACC < 0.10`) instead of dual-mono correlation (`IACC = 1.00`).

# M3.1 — Equal-Memory Diffusion Experiments

## 1. Methodology & Accounting Separation

Comparing diffusion topologies without fixing memory budgets confounds architectural efficiency with raw delay length. `scripts/experiment-diffusion.ts` evaluates six canonical diffusion architectures under five strict **delay-line RAM budgets** at `48,000 Hz` (`8, 16, 32, 64, 128 KiB`), recording all 30 evaluations in `reports/m3_1_equal_memory_experiments.json`.

Strict accounting rules enforced across every row:
1. **Delay-line RAM (`delayBufferBytes`)** is evaluated directly against the budget (`budgetKiB * 1024`).
2. **Non-delay overhead (`nonDelayOverheadBytes`)** — scalar states, signal buffers, parameter storage, and 128-sample block scratch (`5,120 B`) — is reported separately (`5,473 B`–`6,244 B`) rather than hidden or conflated.
3. **Honest infeasibility**: When a topology's minimum physical allocation (such as modulation excursion headroom in `Modulated 3-Stage LTV`) exceeds the delay budget, it is marked **`INFEASIBLE`** with the exact excess byte count rather than silently downsized.

---

## 2. Measured Results Across All Five Budgets (48 kHz)

### 8 KiB Delay Budget (`8,192 B`)

| Topology | Status | Delay RAM | Overhead | Util % | Guarded Mix (ms) | NED 100 ms | Mean Late NED | AC Periodicity | Late IACC | Ops/smp |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Cascade 4-Stage (Prime) | OK | 7,352 B | 5,666 B | 89.75% | 55.0 | 0.7494 | 0.8850 | 0.0000 | 0.1389 | 32 |
| Cascade 6-Stage (Prime) | OK | 7,152 B | 5,666 B | 87.30% | 10.0 | 0.8997 | — | 0.0000 | 0.1421 | 48 |
| Nested 2-Level (Causal) | OK | 7,568 B | 5,473 B | 92.38% | N/A | 0.0351 | 0.0888 | 0.0011 | 1.0000 | 20 |
| Nested 3-Level (Causal) | OK | 7,592 B | 5,473 B | 92.68% | N/A | 0.0551 | 0.0687 | 0.0036 | 1.0000 | 30 |
| Modulated 3-Stage (LTV) | **INFEASIBLE** | 28,992 B | 5,892 B | 353.91% | N/A | 0.4559 | 0.6299 | 0.2153 | 0.1190 | 66 |
| Stereo Cross-Diffused (4st+Rot) | OK | 7,744 B | 6,244 B | 94.53% | 32.5 | 0.8331 | 0.9877 | 0.0570 | 0.2436 | 44 |

### 16 KiB Delay Budget (`16,384 B`)

| Topology | Status | Delay RAM | Overhead | Util % | Guarded Mix (ms) | NED 100 ms | Mean Late NED | AC Periodicity | Late IACC |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Cascade 4-Stage (Prime) | OK | 14,592 B | 5,666 B | 89.06% | N/A | 0.3653 | 0.6828 | 0.0001 | 0.0789 |
| Cascade 6-Stage (Prime) | OK | 14,128 B | 5,666 B | 86.23% | 45.0 | 0.7634 | 0.9987 | 0.0000 | 0.0889 |
| Nested 2-Level (Causal) | OK | 15,104 B | 5,473 B | 92.19% | N/A | 0.0094 | 0.0390 | 0.0134 | 1.0000 |
| Nested 3-Level (Causal) | OK | 15,120 B | 5,473 B | 92.29% | N/A | 0.0405 | 0.3145 | 0.0085 | 1.0000 |
| Modulated 3-Stage (LTV) | **INFEASIBLE** | 30,792 B | 5,892 B | 187.94% | N/A | 0.2358 | 0.4879 | 0.1029 | 0.0695 |
| Stereo Cross-Diffused (4st+Rot) | OK | 15,272 B | 6,244 B | 93.21% | 105.0 | 0.5828 | 0.8892 | 0.0597 | 0.0757 |

### 32 KiB Delay Budget (`32,768 B`)

| Topology | Status | Delay RAM | Overhead | Util % | Guarded Mix (ms) | NED 100 ms | Mean Late NED | AC Periodicity | Late IACC |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Cascade 4-Stage (Prime) | OK | 29,064 B | 5,666 B | 88.70% | N/A | 0.1024 | 0.5200 | 0.0115 | 0.0461 |
| Cascade 6-Stage (Prime) | OK | 28,240 B | 5,666 B | 86.18% | 192.5 | 0.4312 | 0.9132 | 0.0028 | 0.0587 |
| Nested 2-Level (Causal) | OK | 30,176 B | 5,473 B | 92.09% | N/A | 0.0034 | 0.0136 | 0.0449 | 1.0000 |
| Nested 3-Level (Causal) | OK | 30,192 B | 5,473 B | 92.14% | N/A | 0.0061 | 0.0838 | 0.0289 | 1.0000 |
| Modulated 3-Stage (LTV) | **INFEASIBLE** | 41,360 B | 5,892 B | 126.22% | N/A | 0.0607 | 0.2954 | 0.1076 | 0.0268 |
| Stereo Cross-Diffused (4st+Rot) | OK | 30,624 B | 6,244 B | 93.46% | N/A | 0.2094 | 0.6147 | 0.0538 | 0.0676 |

### 64 KiB & 128 KiB Delay Budgets (Selected Highlights)

- **64 KiB (`65,536 B`)**: `Cascade 6-Stage` remains the only isolated topology hitting guarded mixing time (`197.5 ms`, `meanLateNed = 0.9307`, `56,288 B` delay RAM); `Modulated 3-Stage (LTV)` requires `68,000 B` (`66.41 KiB`) and is honestly marked **`INFEASIBLE`**.
- **128 KiB (`131,072 B`)**: All 6 topologies become **`FEASIBLE`** (`Modulated 3-Stage (LTV)` uses `107,248 B`, 81.82% utilization). `Cascade 6-Stage` reaches guarded mixing time at `492.5 ms` (`112,464 B`).

---

## 3. Core Scientific Findings

1. **More delay RAM with fixed stage count slows early echo buildup**: Stretching a 6-stage cascade from 8 KiB to 128 KiB increases stage delay spacings proportionally, lengthening guarded mixing time from `10.0 ms` (8 KiB) $\to$ `45.0 ms` (16 KiB) $\to$ `192.5 ms` (32 KiB) $\to$ `197.5 ms` (64 KiB) $\to$ `492.5 ms` (128 KiB). Rapid early diffusion requires **short prime stages**, whereas longer delay lines serve reverberation decay time ($T_{60}$).
2. **Stereo Cross-Diffused (4st + Rotate)** achieves superior early density (`NED 100 ms = 0.8331`, `meanLateNed = 0.9877`, guarded mix `32.5 ms`) at `8 KiB` with only `44` ops/sample, outperforming 4-stage uncoupled cascade (`0.7494` / `55.0 ms`) at nearly identical memory.
3. **Excursion headroom dominates small-budget LTV feasibility**: Modulated all-passes carry non-negotiable delay headroom for safe zero-allocation modulation, making compact LTI prime cascades far more memory-efficient below 64 KiB.

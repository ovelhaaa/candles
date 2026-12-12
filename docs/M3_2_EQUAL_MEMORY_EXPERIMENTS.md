# M3.2 — Equal-Memory FDN Experiments (16–256 KiB)

All results come directly from `reports/m3_2_equal_memory_experiments.json` and `reports/m3_2_compact_candidates.json` (`fs = 48000 Hz`, `causal_topological_v1`).

## 1. Protocol & Honesty Rules

Six candidate architectures are evaluated across **5 strict delay-RAM budgets**: `16, 32, 64, 128, 256 KiB` (`30` total experiments):
1. `FDN-4 Mono Hadamard` (`stereoFdn`, $N=4$, FWHT)
2. `FDN-4 Mono Householder` (`stereoFdn`, $N=4$, Householder)
3. `FDN-8 Mono Hadamard` (`stereoFdn`, $N=8$, FWHT)
4. `FDN-8 Mono Sparse Orthogonal` (`stereoFdn`, $N=8$, sparse butterfly/rotation)
5. `FDN-4 Mono + Input Diffuser` (`diffuserBank` 3st + `stereoFdn` $N=4$)
6. `Stereo-Duplicated FDN-4 Reference` (classic stereo-duplicated delay buffers baseline)

### Strict Honesty Guards
- **Zero silent downsizing**: If a topology's minimum valid buffer footprint exceeds the budget, it is marked `feasible: false` with an explicit `infeasibleReason` (`EXCEEDS_MEMORY_BUDGET`) and excluded from Pareto dominance.
- **No false T30-matched claim**: Candidates share a fixed feedback gain policy (`g = 0.84`) across budgets rather than per-candidate T30 re-calibration; therefore **T30 differs across $N=4$ vs. $N=8$ at identical total delay RAM** because splitting a fixed sample budget across 8 lines halves the average delay length compared to 4 lines!

## 2. Feasibility Summary Across All 5 Budgets

- Total experiments evaluated: **30**
- Feasible: **29 / 30**
- Infeasible: **1 / 30** — at the `16 KiB` (`16,384 B`) budget, `Stereo-Duplicated FDN-4 Reference` is explicitly flagged **INFEASIBLE** because paired L/R buffers cannot fit the required minimum delay lengths inside 16 KiB, whereas all 5 single-channel mono FDN architectures fit cleanly and stay full-rank stereo!

## 3. Detailed Equal-Memory Results at 32 KiB (`32,768 B`)

| Topology | Status | Delay RAM | Utilization | Mono Savings | T30 (s) | $t_{\text{mix}}$ (ms) | Mean Late NED | IACC Full | Mono Drop (dB) | Pareto |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `FDN-4 Mono + Input Diffuser` | FEASIBLE | 25,880 B | 78.98% | 18,536 B | 0.933 | **105.0** | **0.9775** | **0.0253** | -2.922 | **YES** |
| `FDN-8 Mono Hadamard` | FEASIBLE | 28,984 B | 88.45% | 28,984 B | 0.607 | **140.0** | **0.9876** | 0.0955 | -3.446 | **YES** |
| `FDN-8 Mono Sparse Orthogonal` | FEASIBLE | 28,984 B | 88.45% | 28,984 B | 0.595 | `N/A` | 0.7274 | 0.0734 | -2.902 | **YES** |
| `FDN-4 Mono Hadamard` | FEASIBLE | 29,248 B | 89.26% | 29,248 B | **1.462** | `N/A` | 0.3534 | 0.0964 | -3.450 | **YES** |
| `FDN-4 Mono Householder` | FEASIBLE | 29,248 B | 89.26% | 29,248 B | 1.453 | `N/A` | 0.4382 | 0.1604 | -3.768 | **YES** |
| `Stereo-Duplicated FDN-4 Reference` | FEASIBLE | 31,096 B | 94.90% | 0 B | 0.638 | `N/A` | 0.7159 | **1.0000** | 0.000 | No |

## 4. Detailed Equal-Memory Results at 64 KiB (`65,536 B`)

At 64 KiB (`reports/m3_2_compact_candidates.json`):
- `FDN-4 Mono Hadamard` uses `40,032 B` (`61.08%` of budget, saving `40,032 B`), achieving `T30 = 1.849 s`, `IACC = 0.0963`, `stereoDecorrelation = 0.9037`, Pareto-optimal.
- `FDN-4 Mono Householder` uses `40,032 B`, achieving `T30 = 1.815 s`, `IACC = 0.1614`, Pareto-optimal.
- `FDN-8 Mono Sparse Orthogonal` uses `56,088 B` (`85.58%` of budget, saving `56,088 B`), achieving `T30 = 1.175 s`, `IACC = 0.0212`, `stereoDecorrelation = 0.9788`, `periodicityIndex = 0.1636`, Pareto-optimal.
- `Stereo-Duplicated FDN-4 Reference` uses `57,632 B` (`87.94%` of budget, saving `0 B`), achieving `T30 = 1.240 s` and **`IACC = 1.0000`** (`stereoDecorrelation = 0`, NOT Pareto-optimal).

## 5. Key Trade-Off Discovered

Under a strict fixed delay-RAM budget:
1. **Mono storage immediately eliminates the 2× stereo RAM penalty**, turning stereo-duplicated FDN-4 (which collapses to `IACC = 1.0` and fails at 16 KiB) into a strictly dominated architecture at `16`, `32`, and `64 KiB`.
2. **At equal RAM and fixed loop gain**, `FDN-4 + Input Diffuser` achieves the best combined balance of fast mixing (`105 ms`), long decay (`0.933 s` at 32 KiB), and ultra-low IACC (`0.0253`), while `FDN-8 Mono Hadamard` delivers the highest bare-tank late echo density (`meanLateNed = 0.9876`) without external diffusion.

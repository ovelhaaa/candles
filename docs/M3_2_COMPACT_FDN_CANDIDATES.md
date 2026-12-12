# M3.2 — Compact True Stereo FDN Candidates ($\le 32$ KiB & $\le 64$ KiB)

Data sourced verbatim from `reports/m3_2_compact_candidates.json` and `reports/m3_2_pareto_candidates.json` (`fs = 48000 Hz`, `causal_topological_v1`).

## 1. Target A — Ultra-Compact True Stereo ($\le 32$ KiB / 32,768 B)

Feasible candidates evaluated: **6** (`5` Pareto-optimal mono FDN topologies + `1` dominated stereo-duplicated reference).

### Recommended Target A Candidate: `FDN-4 Mono + Input Diffuser` (`fdn4_diffused_32k`)
- **Delay Buffer RAM**: **`25,880 B` (25.27 KiB)** — `78.98%` of 32 KiB budget (`27,317 B` total typed-array working set)
- **Mono RAM Savings**: `18,536 B` saved on the FDN core vs. stereo-duplicated buffers
- **Acoustic Metrics**:
  - `T30 = 0.933 s`
  - `t_mix = 105.0 ms` (`earlyNed100ms = 0.6542`, `meanLateNed = 0.9775`)
  - `IACC Full = 0.0253`, `IACC Late = 0.0522`, `stereoDecorrelation = 0.9793`
  - `2×2 Transfer Rank`: **Full-Rank Stereo** (`rank1Collapsed = false`)
  - `Mono Sum Drop = -2.922 dB` (clean uncorrelated -3 dB mono sum behavior, zero phase-cancellation warning)
  - Static arithmetic inventory: `88 ops/sample`

### Bare-Tank Target A Alternative: `FDN-8 Mono Hadamard` (`fdn8_hadamard_32k`)
- **Delay Buffer RAM**: **`28,984 B` (28.30 KiB)** (`29,957 B` total typed arrays, saving `28,984 B`)
- **Acoustic Metrics**: `T30 = 0.607 s`, `t_mix = 140.0 ms`, `meanLateNed = 0.9876`, `IACC Full = 0.0955`, `periodicityIndex = 0.2416` (`116 ops/sample`).

## 2. Target B — Studio-Compact True Stereo ($\le 64$ KiB / 65,536 B)

Feasible candidates evaluated: **6** (`5` Pareto-optimal mono FDN topologies).

### Recommended Target B Candidates
1. **Long-Tail Compact Tank**: `FDN-4 Mono Hadamard` (`40,032 B` delay RAM, `61.08%` of 64 KiB, `T30 = 1.849 s`, `IACC = 0.0963`, `64 ops/sample`). Pairing it with a 3-stage input diffuser keeps total delay RAM under `47 KiB` while dropping `t_mix` below `100 ms` (as demonstrated in the **Velvet Chamber** preset: `28,736 B` Compact / `35,556 B` Flexible, `t_mix = 77.5 ms`, `meanLateNed = 0.9804`).
2. **8-Line Low-Periodicity Tank**: `FDN-8 Mono Sparse Orthogonal` (`56,088 B` delay RAM, `85.58%` of 64 KiB, `T30 = 1.175 s`, `IACC = 0.0212`, `periodicityIndex = 0.1636`, `116 ops/sample`).
3. **8-Line Dense Tank**: **Dense Eight** preset (`37,920 B` Compact / `51,372 B` Flexible, `T30 = 0.865 s`, `t_mix = 162.5 ms`, `meanLateNed = 0.9516`, `IACC Full = 0.0265`).

## 3. Multi-Objective Pareto Sweep Front (`reports/m3_2_pareto_candidates.json`)

Across the bounded multi-family FDN parameter sweep, **7 Pareto-optimal configurations** emerged (none dominated on memory, ops/sample, decorrelation, periodicity, or echo density):
1. `fdn4_hadamard_dualColumnOrthogonal_alternatingSigns_independent`
2. `fdn4_hadamard_hadamardColumns_alternatingSigns_independent`
3. `fdn4_householder_hadamardColumns_orthogonal_independent`
4. `fdn4_householder_hadamardColumns_alternatingSigns_independent`
5. `fdn4_givens_dualColumnOrthogonal_alternatingSigns_independent`
6. `fdn4_givens_hadamardColumns_alternatingSigns_independent`
7. `fdn4_randomOrthogonal_hadamardColumns_alternatingSigns_independent`

> **Hardware Caveat:** All memory figures represent exact DSP delay-buffer bytes (`4 · Σ c_i`) and JS TypedArray working sets measured in Node.js/Chromium. They are **not** firmware MCU SRAM allocations or C++ cycle benchmarks, which are deferred to the future C++/WASM export milestone.

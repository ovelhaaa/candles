# M3.1 — FDN-4 Echo Density Investigation

## 1. Exact Reproduction of the M2.3 Phenomenon

During M2.3 qualification, transitioning the historical `4x4 FDN Reverb` preset (`[29.7, 37.1, 41.1, 43.7] ms`) from `legacy_jacobi_1sample` to `causal_topological_v1` preserved reverberation decay time ($T_{30}$) almost identically while significantly degrading echo density and mixing time.

`scripts/experiment-fdn4-density.ts` (`reports/m3_1_fdn4_density_investigation.json`, 48 kHz, 2.5 s) reproduces this result without mutating `/src/config/presets.ts` (`historicalPresetMutated: false`):

| Configuration | Semantics | $T_{20}$ (s) | $T_{30}$ (s) | Legacy NED Mix Time (ms) | Legacy Late NED | Periodicity Index |
|---|---|---:|---:|---:|---:|---:|
| Historical FDN-4 | `legacy_jacobi_1sample` | 1.0139 | 1.0366 | **772.5** | **0.9491** | 0.2848 |
| Historical FDN-4 | `causal_topological_v1` | 1.0114 | 1.0348 | **1,337.5** | **0.8372** | 0.3890 |
| Historical FDN-4 (+0.05 ms perturbation) | `causal_topological_v1` | 1.4115 | 1.4269 | **1,262.5** | **0.8592** | 0.3049 |

**Root cause**: Under `legacy_jacobi_1sample`, implicit 1-sample inter-node hops slightly perturbed the effective loop delay lengths in samples, breaking rational alignments among the four FDN lines. Under exact `causal_topological_v1`, zero implicit delay exposes the true modal sparsity of an un-diffused 4-line FDN.

---

## 2. Controlled Diffusion Placement Study (Raw, T30-Matched, Equal-Memory)

We evaluated five causal FDN-4 architectures under three controlled comparison regimes (48 kHz):
1. **Raw**: Identical FDN-4 core gains/delays with diffusion modules inserted.
2. **T30-Matched**: Feedback decay adjusted so decay time stays matched to baseline.
3. **Equal-Memory**: FDN delay lengths scaled so total delay RAM stays matched to the ~135 KiB un-diffused baseline (`133,008`–`139,088 B`).

### Measured Comparison Table (`reports/m3_1_fdn4_density_investigation.json`)

| Variant | Regime | $T_{30}$ (s) | Legacy Mix (ms) | Guarded Mix (ms) | NED 100 ms | Mean Late NED | Periodicity | Delay RAM |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Baseline (No Diffuser) | Raw | 1.4260 | 1,107.5 | N/A | 0.0285 | 0.4812 | 0.4195 | 135,280 B |
| + Input Diffuser (4st) | Raw | 1.4241 | **215.0** | **152.5** | 0.4009 | 0.9790 | 0.3455 | 146,808 B |
| + Output Nested 2L | Raw | 1.4246 | 865.0 | 667.5 | 0.1374 | 0.7433 | 0.4152 | 141,224 B |
| + Input & Output Diff | Raw | 1.4231 | **115.0** | **97.5** | **0.4253** | **0.9811** | 0.3379 | 152,752 B |
| + In-Loop Causal Diff | Raw | 1.7224 | 202.5 | 202.5 | 0.1848 | 0.9518 | **0.2578** | 142,584 B |
| + In-Loop Causal Diff | T30-Matched | 1.5528 | 200.0 | 200.0 | 0.1847 | 0.9484 | **0.2633** | 142,584 B |
| + Input Diffuser (4st) | Equal-Memory | 1.2044 | 155.0 | 155.0 | 0.4475 | 0.9698 | 0.5140 | 138,592 B |
| + Output Nested 2L | Equal-Memory | 1.2058 | 900.0 | 515.0 | 0.1629 | 0.7247 | 0.6464 | 133,008 B |
| + Input & Output Diff | Equal-Memory | 1.0649 | **77.5** | **77.5** | **0.5243** | **0.9816** | 0.5132 | 139,088 B |
| + In-Loop Causal Diff | Equal-Memory | 1.5160 | 200.0 | 175.0 | 0.2226 | 0.9565 | **0.2577** | 134,368 B |

### Architectural Takeaways
- **Input diffusion** yields the largest single improvement in early echo buildup (`1,107.5 ms` $\to$ `215.0 ms` legacy mix / `152.5 ms` guarded) with zero impact on $T_{30}$ (`1.426 s` $\to$ `1.424 s`).
- **Combined Input + Output diffusion** delivers the fastest mixing time across all regimes (`97.5 ms` guarded Raw; `77.5 ms` guarded Equal-Memory) and `meanLateNed > 0.98`.
- **In-Loop causal diffusion** uniquely lowers late-tail periodicity (`0.4195` $\to$ `0.2577`) by dispersing feedback energy every recirculation pass, while remaining strictly causal because it sits in series with the FDN's explicit delay lines.

---

## 3. FDN-4 Delay-Length Multi-Objective Pareto Study

Six FDN-4 delay sets were evaluated against six simultaneous objectives (minimize mixing time, delay RAM, ops/sample, periodicity; maximize early NED 100 ms and mean late NED):

| Candidate ID | Delays (ms) | $T_{30}$ (s) | Legacy Mix (ms) | Late NED | Periodicity | Delay RAM | Pareto? |
|---|---|---:|---:|---:|---:|---:|---|
| `hist_delays` | `[29.7, 37.1, 41.1, 43.7]` | 1.426 | 1,107.5 | 0.8542 | 0.4195 | 135,280 B | **YES** |
| `prime_tight` | `[23.1, 31.7, 41.9, 53.3]` | 1.345 | N/A | 0.7807 | 0.6454 | **134,672 B** | **YES** |
| `prime_wide` | `[29.3, 38.9, 49.1, 61.7]` | 1.622 | N/A | 0.8105 | 0.4155 | 145,808 B | **YES** |
| `golden_ratio` | `[19.9, 32.3, 52.1, 84.1]` | 1.724 | N/A | 0.6720 | 0.6459 | 149,416 B | dom |
| `coprime_medium` | `[27.1, 35.9, 46.3, 59.3]` | 1.523 | N/A | 0.7935 | 0.6445 | 141,816 B | dom |
| `prime_plus_indiff` | `[31.3, 38.9, 46.7, 55.7]` + 4st Input Diff | 1.592 | **130.0** | **1.0047** | **0.3624** | 154,880 B | **YES** |

**Conclusion**: Re-tuning bare 4-line FDN delays alone cannot match the density jump achieved by explicit causal diffusion (`prime_plus_indiff`: `130.0 ms` guarded mixing time, `meanLateNed = 1.0047`).

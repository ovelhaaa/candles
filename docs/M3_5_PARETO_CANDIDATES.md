# Candles M3.5 — Multi-Objective Pareto Candidate Analysis

- **Reference Package / Milestone**: M3.5 — Compact Reverb Architectures & Reference DSP Qualification
- **Source Report**: `reports/m3_5_pareto_analysis.json`
- **Sample Rate / Profile**: `48,000 Hz`, `Compact` memory profile
- **Scoring Policy**: Strictly multi-objective Pareto dominance. **No single composite quality score** is computed or assigned.
- **Human Listening Status**: `LISTENING_QUALIFICATION_PENDING` (objective frontiers guide listening priority; they do not replace human listening qualification).

---

## 1. Objective Planes Evaluated

All 12 M3.5 architectural candidates across the four families (`Signature`, `Signature Micro`, `Velvet`, and `Horizon`) are evaluated simultaneously on two strictly separated engineering frontiers:

1. **Memory × Mixing Time × Periodicity (`memoryVsMixingTimeVsPeriodicity`)**
   - Minimize **Instance TypedArray RAM** (KiB, excluding shared JS LUT and separate Pre-Delay).
   - Minimize **Late Mixing Time (L)** (ms, `t_mix`).
   - Minimize **Late Echo Periodicity** (dimensionless, lower = less metallic/periodic comb tail).
2. **Compute FLOPs × Mixing Time × Periodicity (`flopsVsMixingTimeVsPeriodicity`)**
   - Minimize **Estimated Total FLOPs / sample** (analytical DSP operation count).
   - Minimize **Late Mixing Time (L)** (ms).
   - Minimize **Late Echo Periodicity**.

A candidate is **Pareto non-dominated** on a plane if no other candidate in the 12-member set is strictly better in at least one objective and at least as good in all remaining objectives on that plane.

---

## 2. Complete 12-Candidate Measurement Table (48 kHz, Compact)

| Candidate ID | Family | Delay RAM | Instance RAM | Shared JS LUT | Total FLOPs (Mod) | Broadband T30 | Mixing Time (L / R) | Periodicity | Late Stereo Corr | Pitch Mod (c) | Pareto Status |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **`sig-v1-selective`** | Signature (`<= 24 KiB`) | `21.42 KiB` (`21,936 B`) | `24.82 KiB` | `32.01 KiB` | `230` (`46`) | `2.2257 s` | `27.5 / 27.5 ms` | `0.1631` | `-0.0028` | `2.3977 c` | **Non-Dominated (M + F)** |
| `sig-v1-static` | Signature | `21.22 KiB` (`21,728 B`) | `24.19 KiB` | `0 B` | `184` (`0`) | `2.0461 s` | `47.5 / 27.5 ms` | `0.3870` | `-0.0174` | `0.0000 c` | Dominated (LTI baseline) |
| `sig-v1-organic` | Signature | `21.58 KiB` (`22,096 B`) | `24.98 KiB` | `32.01 KiB` | `276` (`92`) | `2.2425 s` | `30.0 / 30.0 ms` | `0.1731` | `-0.0098` | `2.2377 c` | Dominated by `sig-v1-selective` |
| **`sig-v1-drift`** | Signature | `21.63 KiB` (`22,144 B`) | `25.02 KiB` | `0 B` | `284` (`100`) | `2.2413 s` | `22.5 / 22.5 ms` | `0.2778` | `-0.0694` | `1.9464 c` | **Non-Dominated (M + F)** |
| `sig-v1-selective-drift` | Signature | `21.45 KiB` (`21,960 B`) | `24.84 KiB` | `0 B` | `234` (`50`) | `2.1799 s` | `30.0 / 30.0 ms` | `0.2155` | `-0.0345` | `2.0243 c` | Dominated by `sig-v1-selective` |
| **`sig-v1-eco`** | Signature | `21.40 KiB` (`21,912 B`) | `24.80 KiB` | `32.01 KiB` | `204` (`20`) | `2.3170 s` | `35.0 / 35.0 ms` | `0.1958` | `-0.0107` | `1.9280 c` | **Non-Dominated (M + F)** |
| **`sig-micro-16k`** | Signature Micro | `12.81 KiB` (`13,120 B`) | `15.76 KiB` | `32.01 KiB` | `194` (`46`) | `1.3720 s` | `62.5 / 62.5 ms` | `0.1866` | `-0.0153` | `2.0245 c` | **Non-Dominated (M + F)** |
| **`sig-micro-8k-exp`** | Signature Micro | `6.83 KiB` (`6,992 B`) | `9.77 KiB` | `32.01 KiB` | `139` (`23`) | `0.8119 s` | `25.0 / 25.0 ms` | `0.3292` | `+0.0186` | `1.6756 c` | **Non-Dominated (M + F)** |
| `velvet-v1-compact` | Velvet | `25.59 KiB` (`26,200 B`) | `28.99 KiB` | `32.01 KiB` | `254` (`46`) | `1.5681 s` | `42.5 / 25.0 ms` | `0.2924` | `-0.0084` | `1.5524 c` | Dominated (retained for `<= 32 KiB` listening) |
| **`velvet-v1-standard`** | Velvet | `44.75 KiB` (`45,824 B`) | `49.11 KiB` | `32.01 KiB` | `404` (`92`) | `1.6300 s` | `20.0 / 20.0 ms` | `0.2446` | `+0.0091` | `1.7632 c` | **Non-Dominated (M + F)** |
| `horizon-v1-balanced` | Horizon | `53.27 KiB` (`54,544 B`) | `57.17 KiB` | `0 B` | `388` (`100`) | `4.6956 s` | `57.5 / 57.5 ms` | `0.2139` | `+0.0523` | `1.4544 c` | Specialist (long-tail / Safe Freeze) |
| `horizon-v1-dark` | Horizon | `53.31 KiB` (`54,592 B`) | `57.22 KiB` | `0 B` | `388` (`100`) | `6.7665 s` | `57.5 / 57.5 ms` | `0.1968` | `+0.0970` | `1.2657 c` | Specialist (dark ambient / Safe Freeze) |

---

## 3. Pareto Frontier Summary

Six of the twelve candidates are **simultaneously Pareto non-dominated on both the Memory plane and the FLOPs plane**:

1. **`sig-v1-selective`** — Lowest late periodicity in the entire 12-candidate matrix (`0.1631`) with fast symmetric mixing (`27.5 / 27.5 ms`), near-zero late stereo correlation (`-0.0028`), `21.42 KiB` delay RAM, and `230 FLOPs/sample` (`46` modulation FLOPs). Strictly dominates `sig-v1-organic` (all 4 lines modulated) in memory, FLOPs, mixing time, and periodicity simultaneously. Frozen as Reference DSP Package `sig-v1-selective@1.0.0`.
2. **`sig-v1-drift`** — Fastest mixing time in the `<= 24 KiB` delay tier (`22.5 / 22.5 ms`) with zero LUT memory (`0 B`, SmoothRandom PRNG) and `1.9464 c` pitch excursion, trading higher periodicity (`0.2778`) and compute (`284 FLOPs`).
3. **`sig-v1-eco`** — Lowest modulation FLOPs (`20`, linear interpolation on selective lines) in the Signature `24 KiB` tier (`204 FLOPs` total) while retaining low periodicity (`0.1958`), trading slightly slower mixing (`35.0 ms`) and linear-interpolation HF damping.
4. **`sig-micro-16k`** — Ultra-compact `12.81 KiB` delay RAM / `15.76 KiB` instance RAM / `194 FLOPs`, maintaining remarkably low periodicity (`0.1866`) at `1.3720 s` broadband T30.
5. **`sig-micro-8k-exp`** — Extreme minimum-footprint anchor (`6.83 KiB` delay RAM / `9.77 KiB` instance RAM / `139 FLOPs`) with rapid `25.0 ms` mixing, trading shorter T30 (`0.8119 s`) and higher periodicity (`0.3292`).
6. **`velvet-v1-standard`** — Fastest overall mixing time across all 12 candidates (`20.0 / 20.0 ms`, FDN-8 + Velvet diffusion) at `44.75 KiB` delay RAM / `404 FLOPs`, anchoring the high-density room/plate corner of the frontier.

---

## 4. Why Dominated Candidates Remain Scientifically Valuable

Pareto dominance on the 3-axis `(Resource, Mixing Time, Periodicity)` planes intentionally omits musical roles such as long-decay ambient wash, LTI static reference testing, and equal-memory perceptual comparisons:

- **`sig-v1-static`**: Essential LTI baseline (zero pitch modulation, `0 B` LUT, `184 FLOPs`) for quantifying exact LTV modulation gains in Listening Session 1.
- **`sig-v1-organic`**: Required to validate via blind human listening (Session 2) whether modulating 2 selective lines (`sig-v1-selective`) is perceptually indistinguishable from or preferred over modulating all 4 lines.
- **`velvet-v1-compact`**: Required for controlled `<= 32 KiB` equal-decay comparison against `sig-v1-selective` (Session 5).
- **`horizon-v1-balanced` & `horizon-v1-dark`**: Purpose-built for long atmospheric tails (`T30 = 4.70 s` and `6.77 s`), low pitch excursion (`1.45 c` / `1.27 c`), and Safe Freeze operation (`FREEZE_ELIGIBLE`). Their `53.3 KiB` delay footprint and `57.5 ms` onset bloom are intentional musical design properties rather than efficiency failures.

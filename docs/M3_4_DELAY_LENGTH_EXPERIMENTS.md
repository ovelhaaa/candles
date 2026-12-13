# Candles M3.4 — Delay-Length Collision & Perturbation Experiments

## 1. Objective

Under tight RAM constraints (`<= 32 KiB` delay RAM at 48 kHz), choosing delay vector $\mathbf{m} = [m_0, m_1, m_2, m_3]$ significantly influences low-order echo coincidences, comb coloration, and how strongly modulation must work to suppress metallic flutter. Part H (`scripts/experiment-delay-design.ts`, `reports/m3_4_delay_length_experiments.json`) evaluates both analytical collision metrics and equal-memory FDN-4 perturbations with and without modulation.

---

## 2. Diagnostic Contrast: Pathological Commensurate vs. Prime-Coprime

| Metric | Pathological `[500, 1000, 1500, 2000]` | Prime-Coprime `[467, 631, 919, 1361]` |
| :--- | ---: | ---: |
| Total Delay Samples | `5,000` (`20,000 B`) | `3,378` (`13,512 B`) |
| Max Pairwise GCD | `1,000` | `1` |
| Coprime Pair Ratio | `0.00` | `1.00` |
| Near-Multiple Penalty | `6.0000` | `1.2748` |
| Low-Order Echo Collision Index | `0.6667` | **`0.0000`** |
| Delay Span Ratio ($m_{\max} / m_{\min}$) | `4.000` | `2.914` |

Integer-multiple delay vectors produce severe echo collisions (`0.6667`) and `6.0` near-multiple penalty, causing pronounced metallic flutter even with larger memory (`20,000 B` vs `13,512 B`).

---

## 3. Equal-Memory FDN-4 Perturbation Study (`~13.6 KiB` Tank Mono Delay RAM)

Six mutually coprime (`coprimePairRatio = 1.00`) candidate delay vectors were evaluated on the identical Compact Signature FDN-4 Hadamard + Three-Band Shelf architecture under both static (`LTI`) and modulated (`0.45 ms @ 0.45 Hz`, `cubic`, `LTV`) conditions (`reports/m3_4_delay_length_experiments.json`):

| Candidate | Delay Vector (samples @ 48 kHz) | Tank Mono Bytes | Echo Collision Index | Static Periodicity | Modulated Periodicity | Modulated Persistence (dB) | Composite Score |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **`baseline-m33`** (Best) | `[467, 661, 947, 1327]` | `13,608 B` | `0.0000` | `0.4658` | `0.2712` | `15.08` | **`0.5340`** |
| `sqrt-prime-dispersion` | `[509, 743, 947, 1201]` | `13,600 B` | `0.0303` | `0.4632` | `0.2349` | `16.04` | `0.5317` |
| `asymmetric-prime-cluster` | `[449, 821, 1009, 1123]` | `13,608 B` | `0.0000` | `0.4670` | `0.2666` | `15.73` | `0.5124` |
| `wide-prime-irrational` | `[409, 673, 991, 1327]` | `13,600 B` | `0.0303` | `0.4693` | `0.2856` | `15.75` | `0.4789` |
| `tight-low-collision` | `[587, 761, 941, 1117]` | `13,624 B` | `0.1818` | `0.4566` | `0.2243` | `15.17` | `0.4746` |
| `golden-prime-spread` | `[479, 733, 983, 1213]` | `13,632 B` | `0.1515` | `0.4708` | `0.2624` | `15.09` | `0.4288` |

## 4. Key Takeaways

1. **Modulation amplifies good prime-coprime design**: Across all six equal-memory prime vectors, subtle `0.45 ms` cubic modulation slashed late-tail periodicity by **~39–51%** (from `0.457–0.471` down to `0.224–0.286`) with zero extra tank delay length.
2. **Baseline M3.3 prime-oriented spacing (`[467, 661, 947, 1327]`) remains top-ranked** (`echoCollisionIndex = 0.0000`, `compositeScore = 0.5340`), with `sqrt-prime-dispersion` (`[509, 743, 947, 1201]`) a very close second (`0.5317`) and lowest modulated periodicity (`0.2349`).
3. **Never trade coprime spacing for modulation alone**: Avoiding integer multiples remains essential because modulation depth must stay small (`<= 0.65 ms`) to preserve pitch stability.

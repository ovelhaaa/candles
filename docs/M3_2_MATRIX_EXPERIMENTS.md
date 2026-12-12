# M3.2 — Controlled Feedback Matrix & Diffusion Integration Experiments

All measurements in this document come verbatim from `reports/m3_2_matrix_comparison.json` and `reports/m3_2_diffusion_integration.json` (`fs = 48000 Hz`, `causal_topological_v1`, `Compact` memory profile, zero runtime faults).

## 1. Controlled Feedback Matrix Comparison — $N = 4$ (Fixed 18,264 B Mono RAM)

All 9 orthogonal families share identical prime-oriented mono delay lengths (`18,264 B`), `dualColumnOrthogonal` $B$, `orthogonal` $C$, `g = 0.84`, and `d = 0.16`:

| Family | Fast Path | $\|A^\top A - I\|_F$ | Conn. Comp. | T30 (s) | Early NED (100 ms) | Mean Late NED | IACC Full | IACC Late | Mono Drop (dB) | Periodicity |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `hadamard` | `fwht` | `0` | 1 | 1.033 | 0.1238 | 0.3611 | 0.0959 | 0.2834 | -3.448 | 0.4603 |
| `householder` | `householder` | `0` | 1 | 1.002 | 0.1229 | 0.4878 | 0.1618 | 0.4293 | -3.776 | 0.3458 |
| `givens` | `givens` | `2.99e-16` | 1 | 0.798 | 0.1139 | 0.6331 | 0.2155 | 0.1997 | -2.163 | 0.5211 |
| `sparseOrthogonal` | `sparse` | `3.28e-16` | 1 | 0.949 | 0.1617 | 0.5203 | 0.1539 | 0.0477 | -2.389 | 0.4704 |
| `randomOrthogonal` | `dense` | `4.00e-16` | 1 | 0.812 | 0.0955 | 0.5246 | 0.1346 | 0.0873 | -2.470 | 0.2725 |
| `signedPermutation` | `signedPermutation` | `0` | 1 | 0.817 | 0.0252 | 0.0552 | 0.0460 | 0.0579 | -2.815 | 0.3080 |
| `cyclicPermutation` | `permutation` | `0` | 1 | 0.828 | 0.0252 | 0.0557 | 0.0796 | 0.0999 | -2.678 | 0.3835 |
| `reversePermutation` | `permutation` | `0` | 2 | 0.813 | 0.0253 | 0.0503 | 0.0080 | 0.1981 | -3.010 | 0.3555 |
| `identity` | `identity` | `0` | 4 | 1.056 | 0.0450 | 0.0675 | 0.0924 | 0.3973 | -3.010 | 0.4017 |

**Key observation ($N = 4$):** Without input/output diffusion, **no** bare 4-line FDN reaches the normalized echo-density mixing threshold (`mixingTimeMs = null`, `meanLateNed <= 0.6331`). Diagnostic controls (`identity`, `cyclicPermutation`, `signedPermutation`, `reversePermutation`) produce near-zero echo density (`meanLateNed = 0.050–0.068`), confirming that energy-preserving permutation without cross-line splitting cannot build dense reverberation.

## 2. Controlled Feedback Matrix Comparison — $N = 8$ (Fixed 35,576 B Mono RAM)

| Family | Fast Path | $\|A^\top A - I\|_F$ | Conn. Comp. | T30 (s) | $t_{\text{mix}}$ (ms) | Early NED (100 ms) | Mean Late NED | IACC Full | IACC Late | Mono Drop (dB) | Periodicity |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `hadamard` | `fwht` | `3.24e-16` | 1 | 0.886 | **172.5** | 0.2873 | **0.9431** | 0.1132 | 0.2736 | -3.532 | 0.2450 |
| `householder` | `householder` | `4.53e-16` | 1 | 1.005 | 347.5 | 0.3055 | 0.7830 | 0.0992 | 0.3031 | -3.464 | 0.2981 |
| `givens` | `givens` | `5.05e-16` | 1 | 0.855 | **167.5** | 0.3531 | **0.9407** | **0.0384** | **0.0435** | -2.884 | 0.2508 |
| `sparseOrthogonal` | `sparse` | `3.76e-16` | 2 | 0.937 | 460.0 | 0.1963 | 0.6505 | 0.0328 | 0.1616 | -2.949 | **0.2078** |
| `randomOrthogonal` | `dense` | `6.34e-16` | 1 | 0.889 | 187.5 | 0.3337 | **0.9226** | 0.0333 | 0.1597 | -3.102 | 0.2662 |
| `signedPermutation` | `signedPermutation` | `0` | 1 | 0.793 | `N/A` | 0.0460 | 0.0901 | 0.0232 | 0.0593 | -3.003 | 0.1959 |
| `cyclicPermutation` | `permutation` | `0` | 1 | 0.788 | `N/A` | 0.0460 | 0.0898 | 0.0324 | 0.0362 | -3.012 | 0.2384 |
| `reversePermutation` | `permutation` | `0` | 4 | 0.802 | `N/A` | 0.0417 | 0.0839 | 0.0406 | 0.1118 | -3.010 | 0.2985 |
| `identity` | `identity` | `0` | 8 | 1.125 | `N/A` | 0.0589 | 0.0889 | 0.0631 | 0.0651 | -3.010 | 0.2571 |

**Key observation ($N = 8$):** Stepping from 4 to 8 mono delay lines (`35,576 B` — still smaller than a stereo-duplicated FDN-4!) causes bare mixing matrices (`givens`, `hadamard`, `randomOrthogonal`) to cross the full Gaussian echo-density mixing threshold on their own (`t_mix = 167.5–187.5 ms`, `meanLateNed = 0.923–0.943`). Meanwhile, `householder` ($I - \frac{2}{N}\mathbf{1}\mathbf{1}^\top$) retains a larger diagonal dominance at $N = 8$ (`1 - 2/8 = 0.75`), slowing mixing time to `347.5 ms` compared to Hadamard (`172.5 ms`) and Givens (`167.5 ms`).

## 3. Diffusion + True Stereo FDN Integration (`reports/m3_2_diffusion_integration.json`)

| Topology | Mono FDN RAM | Total Delay RAM | Ops/Sample | T30 (s) | $t_{\text{mix}}$ (ms) | Early NED (100 ms) | Mean Late NED | IACC Full | IACC Late | Periodicity |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Pure True Stereo FDN-4 | 17,672 B | 17,672 B | 64 | 0.985 | `N/A` | 0.1237 | 0.3135 | 0.0960 | 0.3109 | 0.4643 |
| Input Diffuser (3st) + FDN-4 | 17,672 B | 24,264 B | 88 | 0.952 | **167.5** | 0.5934 | 0.8900 | 0.0876 | 0.1019 | 0.3031 |
| FDN-4 + Output Diffuser (2st) | 17,672 B | 21,120 B | 80 | 0.984 | 445.0 | 0.3764 | 0.7457 | 0.0385 | 0.0815 | 0.4629 |
| Input (3st) + FDN-4 + Output (2st) | 17,672 B | **27,712 B** | 104 | 0.951 | **42.5** | **0.8484** | **0.9872** | **0.0494** | **0.0599** | 0.3020 |
| Pure True Stereo FDN-8 | 34,624 B | 34,624 B | 116 | 0.860 | 190.0 | 0.3116 | 0.9326 | 0.1069 | 0.2595 | 0.2421 |
| Input Diffuser (3st) + FDN-8 | 34,624 B | **41,216 B** | 140 | 0.856 | **60.0** | **0.7028** | **0.9834** | **0.0308** | **0.0642** | **0.1541** |

Combining a compact 3-stage input diffuser (`6,592 B`) and 2-stage output diffuser (`3,448 B`) around a mono True Stereo FDN-4 delivers **`t_mix = 42.5 ms`**, **`meanLateNed = 0.9872`**, and **`IACC_late = 0.0599`** in only **`27,712 B` (27.06 KiB)** total delay RAM!

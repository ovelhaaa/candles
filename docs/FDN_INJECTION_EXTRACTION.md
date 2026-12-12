# FDN Rectangular Injection ($B$) & Extraction ($C$) Design

## 1. Role of Rectangular $B \in \mathbb{R}^{N \times 2}$ and $C \in \mathbb{R}^{2 \times N}$

In a True Stereo FDN with $N$ mono internal delay lines, $B$ maps the 2-channel stereo input $(x_L, x_R)$ into the $N$ internal mono states, and $C$ extracts the 2-channel stereo output $(y_L, y_R)$ from the $N$ filtered delay outputs $r[n]$.

### Supported Families
- **Injection $B$ (`src/dsp/fdn/injection/injectionMatrix.ts`)**: `dualColumnOrthogonal`, `hadamardColumns`, `signedDistribution`, `pairwise`, `randomOrthogonal`, `custom`.
- **Extraction $C$ (`src/dsp/fdn/extraction/extractionMatrix.ts`)**: `hadamardRows`, `orthogonal`, `alternatingSigns`, `pairwise`, `randomOrthogonal`, `asymmetric`, `custom`.
- **Coupling Modes**: `independent`, `transpose` ($C = B^\top$), `sharedBasis`, `asymmetric`, `seeded`.

All built-in orthogonal families satisfy $\|B^\top B - I_2\|_F \le 10^{-15}$ (unit-norm orthogonal columns) and $\|C C^\top - I_2\|_F \le 10^{-15}$ (unit-norm orthogonal rows), with explicit user-triggered `orthonormalizeInjectionMatrix` / `orthonormalizeExtractionMatrix` helpers for custom edits.

## 2. Rank-1 Bottleneck Control Experiment (`reports/m3_2_stereo_transfer.json`)

To verify that Candles' True Stereo Laboratory detects mono-bottleneck collapse both algebraically and acoustically, a controlled experiment compares a full-rank `dualColumnOrthogonal` injection against a collinear Rank-1 injection $B_{\text{rank1}} = [0.5, 0.5; 0.5, 0.5; 0.5, 0.5; 0.5, 0.5]$ on an otherwise identical Hadamard FDN-4 (`fs = 48000 Hz`, `g = 0.84`, `d = 0.16`):

| Configuration | Structural $\operatorname{rank}(B)$ | 2×2 FFT SVD Rank-1 Collapsed | Collapsed Frequency Fraction | Mean $\sigma_2 / \sigma_1$ |
|---|---:|---|---:|---:|
| Collinear $B$ Control | 1 | **`true`** | **1.000 (100%)** | **0.00000** |
| Full-Rank `dualColumnOrthogonal` | 2 | **`false`** | **0.000 (0%)** | **0.32841** |

## 3. Controlled $B/C$ & Coupling Matrix Comparison (`reports/m3_2_injection_extraction.json`)

Evaluated on a fixed Hadamard FDN-4 (`fs = 48000 Hz`, prime-oriented delays `11.3–37.9 ms`, `g = 0.84`, `d = 0.16`):

| Scheme (`B` / `C` / Coupling) | $\|B^\top B - I_2\|_F$ | $\|CC^\top - I_2\|_F$ | IACC Early | IACC Late | IACC Full | Mean $\sigma_2/\sigma_1$ | Mono Sum Drop (dB) | Rank-1 Collapsed |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| `dualColumnOrthogonal` / `orthogonal` / `independent` | `3.14e-16` | `7.85e-17` | 0.0382 | 0.3109 | 0.0960 | 0.3284 | -3.448 | No |
| `dualColumnOrthogonal` / `orthogonal` / `transpose` | `3.14e-16` | `4.08e-16` | 0.0632 | 0.0705 | 0.0719 | 0.3010 | -3.291 | No |
| `dualColumnOrthogonal` / `hadamardRows` / `sharedBasis` | `3.14e-16` | `0` | 0.0437 | 0.3368 | 0.0820 | 0.3284 | -3.381 | No |
| `pairwise` / `alternatingSigns` / `independent` | `3.14e-16` | `0` | 0.1438 | 0.1888 | 0.1094 | 0.3160 | -2.738 | No |
| `pairwise` / `asymmetric` / `asymmetric` | `3.14e-16` | `0` | 0.2216 | 0.1220 | 0.1180 | 0.3346 | -3.170 | No |
| `hadamardColumns` / `hadamardRows` / `independent` | `0` | `0` | 0.6652 | 0.0591 | 0.4140 | 0.4199 | -1.508 | No |
| `signedDistribution` / `pairwise` / `independent` | `0` | `3.14e-16` | 0.1861 | 0.1189 | 0.1125 | 0.3160 | -3.296 | No |
| `randomOrthogonal` / `randomOrthogonal` / `seeded` | `4.77e-16` | `7.85e-17` | 0.2518 | 0.0388 | 0.1002 | 0.4150 | -2.607 | No |

## 4. Key Scientific Takeaway

Look at `hadamardColumns / hadamardRows / independent`: despite **exact zero** orthonormality error on both $B$ and $C$ (`0` and `0`) and the highest singular-value ratio (`mean σ2/σ1 = 0.4199`), its early IACC is **`0.6652`** (compared to **`0.0382`** for `dualColumnOrthogonal / orthogonal / independent`) because the first Hadamard column `[+0.5, +0.5, +0.5, +0.5]` sums uniformly across all 4 lines, aligning early mono taps in phase!

This directly proves a core M3.2 design principle: **algebraic orthogonality of $B$ and $C$ prevents rank-1 collapse, but does NOT by itself guarantee low early or late stereo IACC.** Both structural algebra and full $2 \times 2$ acoustic measurement (early/late IACC, mono compatibility, and cross-talk) must be evaluated together.

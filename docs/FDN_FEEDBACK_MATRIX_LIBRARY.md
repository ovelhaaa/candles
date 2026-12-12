# FDN Feedback Matrix Library (`N ∈ {2, 4, 8}`)

## 1. Supported Matrix Families & Structured Fast Paths

Implemented in `src/dsp/fdn/matrix/feedbackMatrices.ts`, Candles M3.2 provides **10 feedback matrix families** with deterministic construction, zero-allocation `FeedbackMatrixApplicator` kernels, and parity verification against dense $O(N^2)$ multiplication (`tests/fdn/matrix.test.ts` — 30/30 tests passing).

| Family | Fast Path | Asymptotic Cost | Mathematical Definition | Connectedness ($N=4 / N=8$) |
|---|---|---|---|---|
| `hadamard` | `fwht` | $O(N \log N)$ | Normalized Sylvester Walsh-Hadamard $H_N / \sqrt{N}$ | Irreducible (`1 / 1` cc) |
| `householder` | `householder` | $O(N)$ | $I_N - \frac{2}{\|v\|_2^2} v v^\top$ (default $v = \mathbf{1}$) | Irreducible (`1 / 1` cc) |
| `givens` | `givens` | $O(N)$–$O(N^2)$ | Product of explicit 2D planar Givens rotations $G(i, j, \theta)$ | Irreducible (`1 / 1` cc) |
| `sparseOrthogonal` | `sparse` | $O(N)$ | 4 sub-modes: `permutationRotation`, `butterfly`, `blockGivens`, `twoStageSparse` | Depends on mode (`1` or `2` cc) |
| `randomOrthogonal` | `dense` | $O(N^2)$ | Deterministic seeded Modified Gram-Schmidt QR (`householder_qr_v1`) or Givens chain (`givens_chain_v1`); explicitly makes **no** unproven Haar-uniformity claim | Irreducible (`1 / 1` cc) |
| `signedPermutation` | `signedPermutation` | $O(N)$ | Cyclic shift with deterministic $\pm 1$ sign pattern (diagnostic control) | Single cycle (`1 / 1` cc, zero cross-splitting) |
| `cyclicPermutation` | `permutation` | $O(N)$ | $r_i \mapsto r_{(i+1)\bmod N}$ (diagnostic control — pure delay daisy-chain) | Single cycle (`1 / 1` cc, zero mixing) |
| `reversePermutation` | `permutation` | $O(N)$ | $r_i \mapsto r_{N-1-i}$ (diagnostic control — $N/2$ decoupled 2-cycles) | Reducible (`2 / 4` cc) |
| `identity` | `identity` | $O(N)$ | $I_N$ (diagnostic control — $N$ independent comb filters) | Fully decoupled (`4 / 8` cc) |
| `custom` | `dense` | $O(N^2)$ | User-specified $N \times N$ coefficients, **preserved verbatim** | Evaluated dynamically |

## 2. Measured Orthogonality & Fast-Path Parity (`reports/m3_2_matrix_validation.json`)

Across all 9 built-in orthogonal families for $N \in \{2, 4, 8\}$ (27 configurations) plus all 4 `sparseOrthogonal` sub-modes:
- Maximum orthogonality error $\|A^\top A - I_N\|_F$: **`0` to `6.3446e-16`** (IEEE-754 Float64 machine precision).
- Maximum fast-path vs. dense multiply discrepancy: **`< 1e-14`** across all families and dimensions.
- Spectral radius $\rho(A)$ and largest singular value $\sigma_{\max}(A)$: **`1.00000`** for every orthogonal family (enforcing the exact theorem $\rho(A) \le \|A\|_2 = \sigma_{\max}(A)$).

## 3. Structural Diagnostics (`SquareMatrixDiagnostics`)

Every matrix $A$ (built-in or custom) is analyzed without mutation by `analyzeSquareMatrix(A)`:
- Frobenius orthogonality error $\|A^\top A - I_N\|_F$
- Largest singular value estimate $\sigma_{\max}(A)$ and spectral radius estimate $\rho(A) \le \sigma_{\max}(A)$
- Gershgorin upper bound, numerical rank, row/column norm bounds, sparsity ratio
- Mixing graph connected components & irreducibility check (catching decoupled `identity`, `reversePermutation`, or block-diagonal sparse matrices)
- Actionable warnings for expansive ($\sigma_{\max} > 1$), non-orthogonal, rank-deficient, or reducible matrices

## 4. Explicit User-Triggered Matrix Operations (Zero Silent Mutation)

Custom coefficients are **never** silently normalized, projected, clamped, or overwritten on edit, compile, save, or reload. Instead, Candles provides explicit opt-in tools in both the DSP API and the **Matrix Inspector** tab:
1. **`normalizeMatrixBySingularValue(A)`**: explicitly scales $A \leftarrow A / \sigma_{\max}(A)$ so $\sigma_{\max} = 1$.
2. **`projectMatrixToOrthogonal(A)`**: computes the nearest orthogonal matrix in Frobenius norm via Newton-Schulz polar decomposition (with QR fallback), verified in browser qualification (`reports/m3_2_browser_qualification.json`) reducing an intentionally distorted custom matrix from `||A^T A - I||_F = 1.89` down to **`2.88e-16`**.
3. **Restore Family**: explicitly discards custom overrides and regenerates the selected parametric family.

## 5. Headless Fast-Path Benchmark Scaling (`reports/m3_2_benchmarks.json`)

Measured at `fs = 48000 Hz`, `blockSize = 128` (`blockBudgetMs = 2.6667 ms`, Node.js headless V8 — **not** MCU hardware timing):

| Dimension & Family | Fast Path | Theoretical Matrix Ops/Sample | Median Block (ms) | Processing Load (Median) | Real-Time Speed Factor |
|---|---|---:|---:|---:|---:|
| FDN-4 `hadamard` | `fwht` | 12 | 0.03519 | 0.01320 | 75.77x |
| FDN-4 `householder` | `householder` | 12 | 0.03741 | 0.01403 | 71.29x |
| FDN-4 `givens` | `givens` | 16 | 0.03952 | 0.01482 | 67.48x |
| FDN-4 `sparseOrthogonal` | `sparse` | 16 | 0.03774 | 0.01415 | 70.65x |
| FDN-4 `randomOrthogonal` | `dense` | 32 | 0.04244 | 0.01592 | 62.83x |
| FDN-8 `hadamard` | `fwht` | 32 | 0.04536 | 0.01701 | 58.79x |
| FDN-8 `householder` | `householder` | 24 | 0.04944 | 0.01854 | 53.94x |
| FDN-8 `sparseOrthogonal` | `sparse` | 32 | 0.04937 | 0.01852 | 54.01x |
| FDN-8 `givens` | `givens` | 32 | 0.05521 | 0.02071 | 48.30x |
| FDN-8 `randomOrthogonal` | `dense` | 128 | 0.07092 | 0.02660 | 37.60x |

At $N = 8$, structured fast paths (`fwht`, `householder`, `sparse`) run **1.43x to 1.56x faster** in JS than dense $O(N^2)$ multiplication (`0.04536 ms` vs `0.07092 ms`) while producing bit-level equivalent orthogonal scattering.

# Candles M3.3 — Absorption Stability & Safe Freeze Policy

## 1. Coupled Loop Stability Criteria

An FDN with feedback matrix $A \in \mathbb{R}^{N \times N}$ and per-line causal absorption filters $H_i(z)$ (each having all poles strictly inside the unit circle, $|p| < 1$) is guaranteed BIBO-stable and passive whenever the loop-gain operator $M(e^{j\omega}) = A \cdot \operatorname{diag}(H_1(e^{j\omega}), \dots, H_N(e^{j\omega}))$ satisfies strict contraction across all frequencies $\omega \in [0, \pi]$.

In `src/dsp/absorption/stability.ts`, Candles evaluates two complementary, mathematically explicit criteria:

1. **Sufficient Passive Bound (fast closed-form check)**:
   $$\beta_{\text{suff}} = \sigma_{\max}(A) \cdot \max_{i,\omega} |H_i(e^{j\omega})| < 1$$
   where $\sigma_{\max}(A) = \|A\|_2$ is the largest singular value of $A$. Because $\|A \cdot \Gamma(e^{j\omega})\|_2 \le \sigma_{\max}(A)\,\max_i |H_i(e^{j\omega})|$, satisfying $\beta_{\text{suff}} < 1$ is a rigorous **sufficient** condition for passivity and global exponential stability for any choice of delay lengths $m_1, \dots, m_N$.
2. **Frequency-Sampled Spectral 2-Norm**:
   $$\beta_{\text{spec}} = \sup_{\omega \in \Omega} \|A \cdot \operatorname{diag}(H_i(e^{j\omega}))\|_2$$
   evaluated via exact Hermitian eigenvalue computation of $M(e^{j\omega})^H M(e^{j\omega})$ across a dense log-spaced frequency grid.

## 2. Five-Class Stability Taxonomy

Every `stereoFdn` configuration is classified into one of five explicit stability classes:

| Stability Class | Condition | Interpretation |
| :--- | :--- | :--- |
| `GUARANTEED_PASSIVE_SUFFICIENT` | All poles $< 1$ and $\sigma_{\max}(A) \max |H_i| < 1$ | Unconditionally passive and stable for all delay lengths. |
| `PASSIVE_BOUNDARY_LOSSLESS` | All poles $< 1$ and $\sigma_{\max}(A) \max |H_i| \le 1 + \varepsilon$ (e.g., lossless Freeze with orthogonal $A$) | Energy-preserving boundary; bounded without growth. |
| `CONDITIONALLY_STABLE_NONNORMAL` | $\sigma_{\max}(A) \max |H_i| > 1$, but $\rho(A) \cdot \max|H_i| < 1$ (non-normal $A$ with transient growth) | May exhibit transient energy amplification before eventual decay. |
| `EXPANSIVE_OR_UNSTABLE` | $\rho(A) \cdot \max|H_i| > 1$ or $\sup_\omega \|M(e^{j\omega})\|_2 > 1$ with expansive $A$ | Unbounded exponential growth possible; unsafe without attenuation. |
| `UNSTABLE_FILTER_POLE` | Any absorption filter pole $|p| \ge 1$ or non-finite coefficient | Invalid filter design; rejected before audio execution. |

## 3. Safe Freeze Eligibility Policy (`M3.3.0-F`)

Activating **Freeze** removes loop dissipation ($H_i(z) \to 1$), turning the closed-loop dynamics into $x[n] = A\, \Delta\, x[n]$. If $A$ is non-orthogonal or expansive ($\rho(A) > 1$ or $\sigma_{\max}(A) > 1$), naive lossless Freeze causes runaway oscillation or transient clipping.

Candles enforces a strict 4-state Freeze Eligibility Policy evaluated both in the analyzer and inside the live `CausalExecutor`:

| Freeze Policy | Matrix Condition | Runtime Behavior When Freeze Engaged |
| :--- | :--- | :--- |
| `FREEZE_SUPPORTED` | $\sigma_{\max}(A) \le 1 + 10^{-4}$ and $\rho(A) \le 1 + 10^{-4}$ (all orthogonal/unitary matrices: Hadamard, Householder, Givens, etc.) | Lossless Freeze enabled ($H_i = 1$, input muted). |
| `FREEZE_REQUIRES_ATTENUATION` | $\rho(A) \le 1 + 10^{-4}$ but $\sigma_{\max}(A) > 1 + 10^{-4}$ (non-normal matrix with transient growth) | Safe Freeze applies protective scalar scaling $1 / \sigma_{\max}(A)$ so $\|A_{\text{freeze}}\|_2 \le 1$. |
| `FREEZE_REJECTED` | $\rho(A) > 1 + 10^{-4}$ (expansive matrix) | Runtime **rejects lossless Freeze** (`runtimeFreezeRejected: true`), prevents runaway blow-up, and surfaces explicit warning. |
| `FREEZE_INVALID` | Non-finite or malformed matrix | Rejected at compile/validation stage (`M3.3.0-B`). |

## 4. Audited Stability & Stress Verification Results

Measured directly from `reports/m3_3_stability_and_freeze_audit.json`:

### 4.1 Matrix Policy Classifications

| Test Matrix | Stability Class | Freeze Policy | Key Measured Values |
| :--- | :--- | :--- | :--- |
| Orthogonal Hadamard (N=4) | `GUARANTEED_PASSIVE_SUFFICIENT` | `FREEZE_SUPPORTED` | $\beta_{\text{suff}} = 0.961843$ |
| Non-Normal Upper Triangular | Non-normal transient growth | `FREEZE_REQUIRES_ATTENUATION` | $\sigma_{\max}(A) = 1.36788$, $\rho(A) = 0.85529$ |
| Expansive Scaled Identity | `EXPANSIVE_OR_UNSTABLE` | `FREEZE_REJECTED` | `runtimeFreezeRejected: true` |

### 4.2 Extreme RT60 Boundary Checks (`0.05 s` and `60.0 s`)

| Target $T_{60}$ | All Finite | All Poles Inside Unit Circle | Max Pole Radius | Stability Class |
| :---: | :---: | :---: | :---: | :--- |
| `0.05 s` | `true` | `true` | `0.981294` | `GUARANTEED_PASSIVE_SUFFICIENT` |
| `60.0 s` | `true` | `true` | `0.650378` | `GUARANTEED_PASSIVE_SUFFICIENT` |

### 4.3 30-Second Continuous Limiter-OFF Stability Stress (All 8 Absorption Lab Presets)

All 8 Absorption Lab presets ran for **30 continuous seconds** (`1,440,000` samples @ 48 kHz) with the **output limiter disabled**:

| Preset | Duration | Limiter | Non-Finite Count | Fault Count | Peak Abs Amplitude | Stability Class | Freeze Policy | Result |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- | :--- | :---: |
| Neutral Chamber | 30 s | OFF | `0` | `0` | `1.12554` | `GUARANTEED_PASSIVE_SUFFICIENT` | `FREEZE_SUPPORTED` | `PASS` |
| Warm Chamber | 30 s | OFF | `0` | `0` | `0.77415` | `GUARANTEED_PASSIVE_SUFFICIENT` | `FREEZE_SUPPORTED` | `PASS` |
| Velvet Plate Study | 30 s | OFF | `0` | `0` | `0.61818` | `GUARANTEED_PASSIVE_SUFFICIENT` | `FREEZE_SUPPORTED` | `PASS` |
| Dark Ambient | 30 s | OFF | `0` | `0` | `0.54687` | `GUARANTEED_PASSIVE_SUFFICIENT` | `FREEZE_SUPPORTED` | `PASS` |
| Airy Hall | 30 s | OFF | `0` | `0` | `0.78482` | `GUARANTEED_PASSIVE_SUFFICIENT` | `FREEZE_SUPPORTED` | `PASS` |
| Tight Studio | 30 s | OFF | `0` | `0` | `0.66831` | `GUARANTEED_PASSIVE_SUFFICIENT` | `FREEZE_SUPPORTED` | `PASS` |
| Endless Horizon | 30 s | OFF | `0` | `0` | `0.60423` | `GUARANTEED_PASSIVE_SUFFICIENT` | `FREEZE_SUPPORTED` | `PASS` |
| Compact Signature Candidate | 30 s | OFF | `0` | `0` | `1.01527` | `GUARANTEED_PASSIVE_SUFFICIENT` | `FREEZE_SUPPORTED` | `PASS` |

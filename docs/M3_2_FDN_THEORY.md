# M3.2 — Mathematical Theory of True Stereo Feedback Delay Networks

## 1. Motivation & Core Invariant

Earlier Candles presets implemented multi-line reverberation using stereo-duplicated delay lines (`N` pairs of `L/R` buffers), doubling delay RAM to `8 · Σ c_i` bytes and often collapsing stereo processing into dual-mono or rank-1 bottleneck topologies.

Milestone **M3.2** establishes a **True Stereo Feedback Delay Network (FDN)** with:
- Independent 2-channel stereo input $x[n] = [x_L[n], x_R[n]]^\top \in \mathbb{R}^2$
- Independent 2-channel stereo output $y[n] = [y_L[n], y_R[n]]^\top \in \mathbb{R}^2$
- $N \in \{2, 4, 8\}$ **single-channel (mono)** internal delay lines with integer delays $m_0, \dots, m_{N-1} \ge 1$
- Rectangular injection matrix $B \in \mathbb{R}^{N \times 2}$
- Square feedback scattering matrix $A \in \mathbb{R}^{N \times N}$
- Rectangular extraction matrix $C \in \mathbb{R}^{2 \times N}$
- Optional direct feedthrough matrix $D \in \mathbb{R}^{2 \times 2}$ (zero when `dryMix = 0` and no custom $D$ is supplied)

Spatial width, cross-channel diffusion, and decorrelation arise mathematically from the linear-algebraic interplay of $(B, A, C, \{m_i\})$ — **never** from duplicating internal delay buffers across left and right channels.

## 2. Normative Discrete-Time State Equations

For each mono delay line $i \in \{0, \dots, N-1\}$ at discrete sample $n$:

$$
u_i[n] = s_i[n - m_i]
$$

$$
\text{lp}_i[n] = (1 - d_i)\, u_i[n] + d_i\, \text{lp}_i[n - 1], \qquad d_i \in [0, 0.98]
$$

$$
r_i[n] = g_i\, \text{lp}_i[n]
$$

In vector form, with $r[n] = [r_0[n], \dots, r_{N-1}[n]]^\top \in \mathbb{R}^N$:

$$
s[n] = B\, x[n] + A\, r[n]
$$

$$
y[n] = C\, r[n] + D\, x[n]
$$

### Causality & Zero-Delay Loop Freedom
Because every feedback path passes through $z^{-m_i}$ with $m_i \ge 1$, the `READ_STATE` phase computes $r[n]$ and the wet output $C\, r[n]$ exclusively from previously stored delay-line samples and one-pole filter memory $\text{lp}_i[n-1]$. When $D = 0$, the primitive exhibits **zero direct feedthrough**, allowing legal causal placement inside outer feedback topologies (`causal_topological_v1`). When $D \ne 0$, a separate `COMPUTE` phase sums $D\, x[n]$ onto the wet output while keeping `WRITE_STATE` strictly post-read.

## 3. Closed-Form LTI $2 \times 2$ Transfer Matrix

In the $z$-domain, each per-line filter has transfer function:

$$
H_i(z) = \frac{g_i (1 - d_i)}{1 - d_i z^{-1}}, \qquad Q(z) = \operatorname{diag}\!\left(H_0(z) z^{-m_0}, \dots, H_{N-1}(z) z^{-m_{N-1}}\right)
$$

Eliminating the internal state vector $S(z) = B X(z) + A Q(z) S(z)$ yields the closed-form $2 \times 2$ stereo transfer matrix:

$$
T(z) = \begin{bmatrix} T_{LL}(z) & T_{LR}(z) \\ T_{RL}(z) & T_{RR}(z) \end{bmatrix} = D + C\, Q(z)\,\bigl(I_N - A\, Q(z)\bigr)^{-1} B
$$

### Numerical Verification Against Causal FFT
In `reports/m3_2_stereo_transfer.json` (`fs = 16000 Hz`, `N = 4`, Hadamard $A$, `dryMix = 0.15`, `g = 0.65`, `d = 0.15`, 8192-point FFT of captured impulse responses $h_{LL}, h_{LR}, h_{RL}, h_{RR}$), the closed-form evaluation of $T(e^{j\omega})$ matches the causal executor FFT across all 7 probed frequency bins (`93.75 Hz` to `6869.14 Hz`) with a **maximum absolute complex error of `3.5534e-8`** — confirming exact Float32 delay-buffer parity with analytical theory.

## 4. Lossless Prototype vs. General Stability

When $d_i = 0$ and $g_i = 1$ for all $i$, $H_i(z) = 1$, and the FDN reduces to a **lossless prototype** if and only if $A$ is orthogonal ($A^\top A = I_N$) — or more generally unilossless in the sense of Schlecht & Habets (2017). In that case, total active energy stored inside the $N$ mono delay lines is conserved sample-by-sample after an impulse is injected:

$$
E[n] = \sum_{i=0}^{N-1} \sum_{k=1}^{m_i} s_i[n - k]^2 = \text{const.}
$$

> **Critical Scientific Caveat:** Orthogonality of $A$ ($A^\top A = I_N$) guarantees energy preservation **only** for the lossless LTI prototype with unity per-line gains ($|g_i| = 1, d_i = 0$). It does **not** by itself guarantee BIBO stability of an arbitrary FDN containing amplifying per-line filters ($\sup_\omega |H_i(e^{j\omega})| > 1$), time-varying modulation, or external feedback paths. Conversely, a non-orthogonal matrix with $\sigma_{\max}(A) > 1$ can still be stabilized if per-line attenuation satisfies $\sigma_{\max}(A) \cdot \max_i \sup_\omega |H_i(e^{j\omega})| < 1$.

## 5. True Stereo Rank-1 Bottleneck Theorem

For any frequency bin $\omega$, the singular values $\sigma_1(\omega) \ge \sigma_2(\omega) \ge 0$ of $T(e^{j\omega}) \in \mathbb{C}^{2 \times 2}$ satisfy:

$$
\operatorname{rank}\!\bigl(T(e^{j\omega}) - D\bigr) \le \min\bigl(\operatorname{rank}(B),\, \operatorname{rank}(C),\, 2\bigr)
$$

If either $\operatorname{rank}(B) = 1$ (e.g., identical or collinear left/right injection vectors) or $\operatorname{rank}(C) = 1$ (e.g., identical left/right extraction taps), the reverberant transfer matrix collapses to **Rank 1** across all frequencies ($\sigma_2(\omega) / \sigma_1(\omega) \approx 0$), destroying independent stereo image preservation regardless of how rich $A$ is.

Equally important: having $\operatorname{rank}(B) = \operatorname{rank}(C) = 2$ and orthonormal columns/rows is **necessary** to avoid a rank-1 bottleneck, **not sufficient** by itself to guarantee low late IACC or perceptually wide decorrelation — delay-line coprimality, matrix irreducibility, and early echo density remain decisive.

## 6. References

1. M. A. Gerzon, *"Synthetic Stereo Reverberation"*, Studio Sound, vol. 13, pp. 632–635, 1971; *"Unitary (Energy-Preserving) Multichannel Networks with Feedback"*, Electronics Letters, vol. 12, no. 11, pp. 278–279, 1976.
2. J.-M. Jot and A. Chaigne, *"Digital Delay Networks for Designing Artificial Reverberators"*, Proc. 90th AES Convention, Paris, Preprint 3030, Feb. 1991.
3. D. Rocchesso and J. O. Smith, *"Circulant and Elliptic Feedback Delay Networks for Artificial Reverberation"*, IEEE Trans. Speech Audio Process., vol. 5, no. 1, pp. 51–63, Jan. 1997.
4. S. J. Schlecht and E. A. P. Habets, *"On Lossless Feedback Delay Networks"*, IEEE Trans. Signal Process., vol. 65, no. 6, pp. 1554–1564, Mar. 2017; *"Dense Reverberation with Delay Feedback Matrices"*, IEEE WASPAA, 2019.
5. W. G. Gardner, *"Reverberation Algorithms"*, in *Applications of Digital Signal Processing to Audio and Acoustics*, M. Kahrs & K. Brandenburg (Eds.), Kluwer Academic, 1998.
6. J. S. Abel and P. Huang, *"A Simple, Robust Measure of Reverberation Echo Density"*, Proc. 121st AES Convention, San Francisco, Preprint 6985, Oct. 2006.

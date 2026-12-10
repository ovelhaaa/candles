# M3.2 — Stereo FDN & Reverberation Tank Architecture Plan

## 1. Motivation & Transition from M3.1

Milestone M3.1 established explicit causal diffusion primitives (`diffuserBank`, `nestedAllpass`, `modAllpass`, `stereoRotate`), deterministic delay distributions, guarded echo-density metrology, and equal-memory discipline. The FDN-4 density investigation (`docs/M3_1_FDN4_DENSITY_INVESTIGATION.md`) demonstrated that combining prime-oriented causal input/output/in-loop diffusion with an orthogonal feedback tank dramatically accelerates mixing time (`1,107.5 ms` $\to$ `97.5 ms` guarded) without altering $T_{30}$.

Milestone **M3.2** will build directly on this foundation to elevate Candles' reverberation tank architecture from single-channel/basic FDN-4 & FDN-8 structures into a full research-grade **Stereo FDN & Reverberation Tank Suite**.

---

## 2. Planned M3.2 Technical Pillars

### 2.1 Generalized Orthogonal Feedback Matrices ($N = 4, 8, 16$)
- **Matrix families**: Hadamard, Householder reflection ($A = I - \frac{2}{N}\mathbf{1}\mathbf{1}^T$), orthogonal circulant, and block-diagonal Givens/orthogonal matrices.
- **Unitary qualification**: Automated norm/eigenvalue check ensuring $\|A\|_2 = 1$ (strictly lossless mixing core before absorption filters) so reverberation decay time is controlled solely and predictably by per-line absorption gains.

### 2.2 Per-Line Frequency-Dependent Absorption Filters (Jot 1991)
- Replace uniform scalar damping with exact **Jot proportional-decay filters** parameterized directly in physical targets: `(RT60_low, RT60_high, crossoverHz)` (or 3-band shelving absorption).
- Automatically compute exact per-line filter coefficients as a function of each delay line length $M_i$ so every line decays at the same frequency-dependent rate $T_{60}(f)$, preventing uneven late-tail spectral drift.

### 2.3 True Stereo Injection, Tap-Out & Mid/Side Decorrelation
- Dual-input stereo injection vectors $(b_L, b_R)$ and decorrelated stereo output tap matrices $(c_L, c_R)$ with quantitative IACC and mono-compatibility budgets inherited from M3.1's `evaluateStereoQualification`.
- Direct comparison of mono-summed tank vs true stereo cross-coupled tank architectures across `reports/m3_2_*` matrices.

### 2.4 Time-Varying Tank Modulation & In-Loop Diffusion
- Safe integration of causal `modAllpass` and slow fractional delay modulation inside FDN loops with strict excursion-headroom planning and LTV system classification.
- Comparative investigation of static LTI FDN-8/16 vs modulated LTV FDN-4/8 under equal delay RAM budgets (`32 / 64 / 128 / 256 KiB`).

### 2.5 FDN Tank Designer & Presets
- Extend the Diffusion Designer / Lab pattern to a non-destructive **FDN Tank Designer** displaying pole-zero/eigenvalue stability margins, octave-band $T_{30}(f)$ accuracy against target curves, guarded mixing time, and exact typed-array RAM layout.
- Separate M3.2 experimental stereo FDN preset collection, preserving all M1.3.1/M2.3/M3.1 historical baselines unchanged.

---

## 3. Explicit Non-Goals Remaining Deferred Beyond M3.2

- Native C++ / WASM / embedded MCU code generation and hardware cycle profiling remain deferred to **M4 (Code Generation & Export)** once the Graph IR v2 primitive catalog and stereo tank specifications stabilize.
- Convolution IR hosting and physical-modeling plate/spring synthesis remain outside M3.2 scope.

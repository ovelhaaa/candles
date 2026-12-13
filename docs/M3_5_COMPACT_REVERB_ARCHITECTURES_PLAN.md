# M3.5 Plan: Compact Reverb Architectures (`<= 32 KiB` & `<= 16 KiB` Budgets)

**Status:** Proposed Architecture Roadmap (Post-M3.4)  
**Anchor Baseline:** M3.4 Compact Signature (`m34-compact-signature-organic`: `21.52 KiB` delay RAM, `24.92 KiB` total TypedArray RAM, `T30 = 2.275 s`, periodicity `0.290`, `LISTENING_QUALIFICATION_PENDING`)

---

## 1. Motivation

Milestones M3.1 through M3.4 proved that an FDN-4 Hadamard mono-line tank paired with a compact input diffuser, three-band first-order shelving absorption, and strictly causal cubic modulation delivers dense, time-varying stereo reverberation well under `32 KiB` of delay memory (`21.52 KiB` delay RAM, `24.92 KiB` total TypedArray RAM).

However, real-world embedded DSP targets (guitar pedals, compact Eurorack modules, low-power synth voices, and multi-instance audio engines) often operate under two much tighter structural constraints:

1. **Tier A — `<= 32 KiB` Studio-Compact Class:** Maximizing perceived density, early-reflection realism, and stereo spaciousness without exceeding `32 KiB` total delay RAM (`~8,192` Float32 samples at `48 kHz`, or `~170.7 ms` total delay length across the entire graph).
2. **Tier B — `<= 16 KiB` Ultra-Compact Class:** Delivering musical, non-metallic reverberation in `<= 16 KiB` delay RAM (`~4,096` Float32 samples at `48 kHz`, or `~85.3 ms` total delay length), where naïve 4-line FDNs suffer rapid flutter echoes and severe modal sparseness.

M3.5 will systematically investigate **equal-memory architectural trade-offs** across these two budgets using Candles' causal Graph IR, Web Worker LTV lab, and strict passivity/stability gates.

---

## 2. Research Tracks & Candidate Architectures

### Track 1 — Memory Allocation Budget Split (Input Diffusion vs. Early Reflections vs. Tank)
Given a fixed total delay budget $M_{\text{total}} \in \{16\text{ KiB}, 24\text{ KiB}, 32\text{ KiB}\}$:
- Sweep the memory split ratio $\alpha = M_{\text{diffuser}} / M_{\text{total}} \in \{0.0, 0.15, 0.25, 0.35, 0.45\}$ while keeping $M_{\text{total}}$ strictly constant.
- Measure trade-offs on early echo density (mixing time), late modal density (spectral persistence), broadband RT60 accuracy, and periodicity index.
- Answer quantitatively: *At `16 KiB`, is it better to spend 35% of RAM on nested/modulated input all-passes and run a shorter FDN-4, or spend 90% on an FDN-6/FDN-8 with minimal input diffusion?*

### Track 2 — Tank Dimension & Matrix Topology Under Equal Memory
Compare four lossless/unitary mixing structures under strictly equal total delay samples:
1. **FDN-4 Hadamard** (M3.4 baseline: `12` add/sub fast path, `4` delay lines).
2. **FDN-6 Householder / Orthogonalized Circulant** (6 mono lines, richer modal distribution than FDN-4 without FDN-8's per-line length compression at `16 KiB`).
3. **FDN-8 Hadamard & Block-Scattering Feedback Matrix** (8 shorter lines vs. 4 longer lines at equal RAM, quantifying whether extra matrix mixing compensates for shorter mean free path).
4. **Feedback Delay Network with Filter-Feedback / Velvet-Scattering Matrix** (sparse unitary or paraunitary scattering steps using tiny 1–8 sample micro-delays inside the matrix to multiply echo density per loop pass at negligible RAM cost).

### Track 3 — Selective & Coupled Modulation Strategies
M3.4 demonstrated that modulating only the **2 longest lines** of Compact Signature (`m34_compact_selective_2line`) cut modulation compute in half (`46` vs. `92` FLOPs/sample), saved `144 B` of headroom RAM, and actually achieved lower periodicity (`0.2884` vs. `0.2988`) with `+0.73 dB` persistence reduction over static.
M3.5 will expand this into:
- **Asymmetric Line Modulation:** Cubic interpolation on longest 2 lines + static or ultra-slow drift on shorter lines.
- **Modulated Input All-Pass + Static/Lightly-Modulated Tank:** Comparing modulation placement before vs. inside the FDN loop under strict sideband and Doppler-cent budgets.
- **Anti-Phase Paired Modulation:** Constraining sum-of-delays $\sum_i \Delta d_i(n) \approx 0$ to stabilize mean loop length and minimize ensemble RT60 variance.

### Track 4 — Early Reflections & Decorrelated Multi-Tap Output
- Design a **zero-extra-RAM early-reflection tap bank** reading directly from existing input-diffuser and FDN delay buffers at prime-spaced multi-tap offsets (avoiding dedicated ER delay lines).
- Evaluate stereo output matrices $C \in \mathbb{R}^{2 \times N}$ with polarity-balanced tapping and optional tiny stereo decorrelation (`<= 0.5 ms`) to keep late IACC near `0.0` while improving worst-case mono foldback drop from `-3.5 / -4.2 dB` toward `>= -2.5 dB`.

### Track 5 — Int16 / Fixed-Point Storage Feasibility Study (Pre-Export)
Before writing C++ or MCU firmware, model quantized delay-line storage directly inside Candles' headless analysis lab:
- Compare `Float32` storage (`4 B/sample`) vs. `Int16` linear (`2 B/sample`, doubling delay length at the same byte budget) vs. `Float16` / companded `Int16` storage.
- Quantify tail SNR at `-60 dBFS`, noise-floor shaping, limit-cycle risk under three-band shelving absorption, and Freeze stability.

---

## 3. Proposed Engineering Deliverables

1. **Equal-Memory Architecture Benchmark Harness (`scripts/experiment-compact-architectures.ts`):**
   - Evaluates `<= 16 KiB` and `<= 32 KiB` cohorts under identical impulse, noise, and tonal-sideband stimuli.
   - Generates multi-objective Pareto frontiers (Mixing Time vs. Periodicity vs. Spectral Persistence vs. Analytical FLOPs/sample vs. Delay RAM).
2. **Multi-Tap Read & Scattering Matrix Primitives (Causal IR v2):**
   - Strictly causal multi-tap tap-read and compact paraunitary scattering matrix support in `CausalExecutor`, preserving zero-allocation runtime and bit-exact parity for all M1–M3.4 presets and 18 frozen baselines.
3. **Compact Architecture Explorer UI:**
   - Side-by-side equal-memory comparison view inside the acoustic lab showing RAM breakdown (Diffuser / Tank / Headroom / State), analytical FLOPs, and Pareto scatter plots.
4. **Listening-Qualified Candidate Shortlist:**
   - Execute the M3.4 human listening protocol (`docs/M3_4_LISTENING_GUIDE.md`) first, then shortlist 2 flagship architectures (`<= 16 KiB` Ultra-Compact and `<= 32 KiB` Studio-Compact) to feed directly into the C++ prototype (`docs/COMPACT_SIGNATURE_CPP_PROTOTYPE_PLAN.md`).

---

## 4. Non-Negotiable Qualification Gates for M3.5

- **Zero Historical Regression:** All 38 existing presets (9 Classic + 7 Diffusion + 7 Stereo FDN + 8 Absorption + 7 Mod Lab) and 18 frozen baselines remain bit-exact.
- **Strict Passivity & Limiter-OFF Stability:** Every new matrix/scattering topology must prove passivity ($\|A\|_2 \le 1$, exact SOS gain bounds) and pass 60-second limiter-OFF stress testing with `0` non-finite samples.
- **No Extrapolated Silicon Claims:** Analytical FLOPs and byte counts remain separated from host JS/V8 wall-clock timings; hardware cycle measurements wait until the native C++ prototype runs on actual target hardware.
- **Explicit Listening Discipline:** Every newly proposed preset starts as `LISTENING_QUALIFICATION_PENDING` until verified by documented human listening tests.

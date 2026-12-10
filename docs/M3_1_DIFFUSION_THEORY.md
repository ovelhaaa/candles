# M3.1 — Diffusion & Echo Density Theory

## 1. Scientific Foundation & Literature Lineage

Algorithmic reverberation separates two orthogonal perceptual dimensions: **reverberation time** ($T_{60}$, $T_{30}$, $T_{20}$, governed primarily by feedback loop attenuation and delay-line lengths) and **echo density** (how rapidly discrete reflections coalesce into a statistically Gaussian noise-like texture). Milestone M3.1 implements causal diffusion primitives and quantitative echo-density metrology grounded in six foundational references:

1. **Schroeder (1962)** — *"Natural Sounding Artificial Reverberation"*, J. Audio Eng. Soc., 10(3), 219–223. Introduced the discrete-time unit-magnitude all-pass filter as a colorless temporal disperser:
   $$H(z) = \frac{-g + z^{-M}}{1 - g z^{-M}}, \quad |g| < 1, \quad |H(e^{j\omega})| = 1 \;\forall\, \omega.$$
   Because $|H(e^{j\omega})| = 1$ across all frequencies, a cascade of $N$ all-pass filters increases reflection density while preserving steady-state spectral flatness, though phase dispersion and finite-window comb structure still produce audible coloration if delays share common factors or gains are excessive.
2. **Moorer (1979)** — *"About This Reverberation Business"*, Computer Music Journal, 3(2), 13–28. Analyzed early-reflection taps, comb damping, and the necessity of mutually prime / non-commensurate delay lengths to suppress metallic periodicity.
3. **Jot & Chaigne (1991)** — *"Digital Delay Networks for Designing Artificial Reverberators"*, 90th AES Convention, Preprint 3030. Established the Feedback Delay Network (FDN) with lossless unitary feedback matrices (e.g., Hadamard) and frequency-dependent absorption, demonstrating why low-order FDNs (such as $N=4$) exhibit sparse early echo buildup without input/output/in-loop diffusion.
4. **Gardner (1992)** — *"The Virtual Acoustic Room"*, MIT Media Lab Master's Thesis (and *J. Audio Eng. Soc.*, 1998). Introduced **nested all-pass filters** where an inner all-pass filter sits inside the delay path of an outer all-pass filter, yielding multiplicative echo-density growth per sample of delay memory while preserving strict unit magnitude $|H(e^{j\omega})| = 1$.
5. **Dattorro (1997)** — *"Effect Design, Part 1: Reverberator and Other Filters"*, J. Audio Eng. Soc., 45(9), 660–684. Formalized input diffusion cascades, modulated tank all-pass filters (time-varying delay lines breaking stationary resonant modes), and figure-eight stereo diffusion topologies.
6. **Abel & Huang (2006)** — *"A Simple, Robust Measure of Reverberation Echo Density"*, 121st AES Convention, Paper 6985. Defined the **Normalized Echo Density (NED)** profile:
   $$\eta(t) = \frac{1}{\operatorname{erfc}(1/\sqrt{2})} \sum_{\tau} w(\tau - t)\,\mathbf{1}\!\left[|h(\tau)| > \sigma(t)\right], \quad \operatorname{erfc}(1/\sqrt{2}) \approx 0.3173,$$
   where $\sigma(t)$ is the local weighted RMS over a Hann window $w(\cdot)$ (typically 20–25 ms). A sparse impulse train yields $\eta(t) \ll 1$, whereas a fully mixed Gaussian noise tail yields $\eta(t) \approx 1$.

---

## 2. Direct Feedthrough, Causality & State Splitting

Under Candles' causal execution semantics (`causal_topological_v1`), every edge is instantaneous (zero implicit unit-sample delay). The canonical Schroeder all-pass difference equations are:
$$v[n] = x[n] + g\,d[n], \qquad y[n] = -g\,v[n] + d[n] = -g\,x[n] + (1 - g^2)\,d[n],$$
where $d[n] = v[n - M]$ is the delayed state ($M \ge 1$).

- **Non-zero gain ($g \neq 0$)**: Output $y[n]$ depends instantaneously on $x[n]$ through the $-g\,x[n]$ feedthrough term (`hasDirectFeedthrough = true`). Placing a non-zero-gain all-pass inside a zero-delay feedback cycle therefore forms an **algebraic cycle**, which the Candles Graph Compiler deterministically rejects with `ALGEBRAIC_CYCLE`.
- **Zero gain ($g = 0$)**: Feedthrough vanishes ($y[n] = d[n] = x[n - M]$). The compiler records an explicit causality assumption (`kind: 'zero_gain'`) and clears direct feedthrough; for primitive single-stage `allpass`, state splitting separates `readState` and `writeState`, while monolithic multi-stage blocks (`diffuserBank`, `nestedAllpass`, `modAllpass`) conservatively retain `supportsStateSplit = false` and require an explicit $\ge 1$-sample delay (such as an FDN delay line) to close an external feedback loop.
- **Nested all-pass strict causality**: In Gardner's nested topology, an inner all-pass $H_{\text{in}}(z)$ placed inside the outer feedback path **after** an explicit outer delay $z^{-M_{\text{out}}}$ ($M_{\text{out}} \ge 1$) produces zero algebraic cycles:
  $$H_{\text{nested}}(z) = \frac{-g_{\text{out}} + z^{-M_{\text{out}}} H_{\text{in}}(z)}{1 - g_{\text{out}} z^{-M_{\text{out}}} H_{\text{in}}(z)}.$$
  Because $|z^{-M_{\text{out}}} H_{\text{in}}(e^{j\omega})| = 1$, $|H_{\text{nested}}(e^{j\omega})| = 1$ identically at all frequencies.

---

## 3. Guarded Mixing Time & System Classification (LTI vs LTV)

### 3.1 Guarded Mixing-Time Metric
Naive threshold-crossing mixing-time estimators can produce spurious numbers on silent, truncated, or short non-reverb impulse responses. Candles M3.1 introduces `evaluateGuardedMixingTime` (`src/dsp/diffusion/paretoAndColoration.ts`), requiring:
1. Finite, non-silent IR energy above noise floor (`SILENT_IR` guard).
2. Sufficient active tail support after the initial peak (`INSUFFICIENT_TAIL_ENERGY` guard).
3. Sustained crossing of the NED threshold ($\eta(t) \ge 0.90$ sustained over consecutive frames; otherwise returns `valid: false`, `mixingTimeMs: null`, `invalidReason: 'THRESHOLD_NOT_REACHED'`).

In `reports/m3_1_diffusion_experiments.json` (48 kHz), isolated 4-stage cascades `E1`–`E3` reach `meanLateNed = 0.4222`–`0.6404` and honestly report `mixingTimeValid: false` (`THRESHOLD_NOT_REACHED`), whereas 6-stage decorrelated `E4` reaches `meanLateNed = 0.9093` and reports a valid guarded mixing time of `137.5 ms`.

### 3.2 LTI vs LTV Discipline
- Static diffusion primitives (`diffuserBank`, `nestedAllpass`, `stereoRotate`, and `modAllpass` with `modDepthMs = 0`) are **LTI** (Linear Time-Invariant). Closed-form transfer magnitude $|H(e^{j\omega})| = 1$ and steady-state spectral flatness apply directly.
- Active modulated diffusion (`modAllpass` with `modDepthMs > 0`) is **LTV** (Linear Time-Varying). Time-varying fractional delay modulation breaks stationary comb modes and disperses spectral energy across sidebands; therefore static LTI magnitude-ripple metrics are reported as `null` (`NOT_APPLICABLE_LTV`), and impulse measurements depend on initial LFO phase (verified by the 4-phase sweep in `reports/m3_1_diffusion_experiments.json`).

---

## 4. Separation of Reverberation Time and Echo Density

As established in M2.3 and reproduced in `reports/m3_1_fdn4_density_investigation.json`, the historical 4x4 FDN yields virtually identical $T_{30}$ under Legacy Jacobi (`1.0366 s`) and Causal Topological v1 (`1.0348 s`), yet its mixing time jumps from `772.5 ms` to `1,337.5 ms` (and late NED drops from `0.9491` to `0.8372`) purely due to removing implicit 1-sample hop offsets. M3.1 resolves this scientifically by decoupling reverberation decay from echo-density engineering through explicit causal diffusion structures.

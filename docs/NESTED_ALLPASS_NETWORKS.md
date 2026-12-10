# Nested All-Pass Networks (`nestedAllpass`)

## 1. Gardner Strictly Causal Nested Topology

`nestedAllpass` implements Gardner's (1992) 2-level and 3-level nested all-pass structures as a specialized causal primitive (`causal_topological_v1`).

### 2-Level Nested All-Pass
An inner all-pass $H_2(z)$ (delay $M_2 \ge 1$, gain $g_2$) is embedded inside the delay branch of an outer all-pass $H_1(z)$ (delay $M_1 \ge 1$, gain $g_1$):
$$H_{\text{2L}}(z) = \frac{-g_1 + z^{-M_1} H_2(z)}{1 - g_1 z^{-M_1} H_2(z)}, \qquad H_2(z) = \frac{-g_2 + z^{-M_2}}{1 - g_2 z^{-M_2}}.$$

### 3-Level Nested All-Pass
A third innermost all-pass $H_3(z)$ (delay $M_3 \ge 1$, gain $g_3$) sits inside $H_2(z)$:
$$H_{\text{3L}}(z) = \frac{-g_1 + z^{-M_1} H_{\text{in,2}}(z)}{1 - g_1 z^{-M_1} H_{\text{in,2}}(z)}, \qquad H_{\text{in,2}}(z) = \frac{-g_2 + z^{-M_2} H_3(z)}{1 - g_2 z^{-M_2} H_3(z)}.$$

### Zero-Algebraic-Cycle Proof (Sample-Exact Execution Order)
Because each outer feedback path reads from a strictly causal delay line $z^{-M_k}$ ($M_k \ge 1$) **before** invoking the inner all-pass, the per-sample recurrence is completely explicit and acyclic:
1. Read delayed outer sample $d_1[n] = w_1[n - M_1]$ from ring buffer 1.
2. Process $d_1[n]$ through the inner nested all-pass to obtain $u_1[n] = H_{\text{in}}(d_1[n])$.
3. Form outer state input $v_1[n] = x[n] + g_1\,u_1[n]$ and write $v_1[n]$ into ring buffer 1.
4. Output $y[n] = -g_1\,v_1[n] + u_1[n]$.

No circular instantaneous dependency exists internally, while externally the block has direct feedthrough ($-g_1 x[n]$ when $g_1 \neq 0$).

---

## 2. Unit-Magnitude & Parity Verification

Verified in `tests/diffusion/mathematical.test.ts` and `src/dsp/diffusion/nestedAllpass.ts`:

- **Closed-form all-pass magnitude**: Analytical frequency sweep confirms $\max_\omega \big||H(e^{j\omega})| - 1\big| < 10^{-12}$ for both 2-level and 3-level configurations (`|g_k| < 1`).
- **Float64 reference parity**: Specialized causal `nestedAllpass` (2L and 3L) matches the independent double-precision reference `simulateNestedAllpassRef` to float32 precision.
- **Expanded primitive graph parity**: `buildExpandedNested2Graph` constructs an equivalent 2-level nested structure using only primitive `delay`, `allpass`, `gain`, and `mixer` nodes; specialized `nestedAllpass` reproduces its causal impulse response bit-for-bit within float32 rounding.

---

## 3. Acoustic Characteristics (Isolated vs Tank Integration)

From `reports/m3_1_diffusion_experiments.json` (48 kHz isolated benchmarks `E5`, `E6`) and `reports/m3_1_presets_matrix.json`:

| Configuration | Delay RAM (48 kHz Flex) | Early NED 100 ms | Mean Late NED | Guarded Mix (ms) | $T_{30}$ (s) |
|---|---:|---:|---:|---:|---:|
| `E5`: Isolated Nested 2-Level (`21.0 ms`) | 8,096 B | 0.0330 | 0.0899 | N/A (`THRESHOLD_NOT_REACHED`) | — |
| `E6`: Isolated Nested 3-Level (`33.5 ms`) | 12,920 B | 0.0683 | 0.4547 | N/A (`THRESHOLD_NOT_REACHED`) | — |
| `Nested Atmosphere` preset (2L + 3L + damped tank) | 60,360 B | 0.0570 | 0.8694 | 257.5 | 3.248 |
| `Memory-Constrained Reverb` (4st cascade + 2L nested + tank) | 51,448 B | 0.5588 | 0.9912 | 65.0 | 2.844 |

**Key scientific finding**: A single isolated 2-level or 3-level nested all-pass has a high crest factor (`39.8–40.1 dB`) and slow initial buildup on its own because early reflections wait for outer delay multiples; however, when paired with a short cascade input diffuser or embedded in a reverberant tank, nested all-passes deliver rich, smoothly blooming late density with minimal delay RAM.

---

## 4. Specialization Speedup & Memory Efficiency

From `reports/m3_1_benchmarks.json` (48 kHz, block size 128, Node.js v22.23.5 host CPU — do not extrapolate to embedded MCUs):

- **Median block time**: **0.02398 ms** (specialized `nestedAllpass` 2L) vs **0.69429 ms** (expanded primitive graph) — **28.953× speedup**.
- **Compiled instructions**: **5** vs **16**.
- **Delay RAM**: **7,096 B** vs **34,424 B** — **79.39% reduction**.

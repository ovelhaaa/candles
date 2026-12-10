# All-Pass Diffuser Bank (`diffuserBank`)

## 1. Architecture & Causal Semantics

`diffuserBank` is a specialized, causal-only (`causal_topological_v1`) multi-stage stereo all-pass cascade primitive supporting $N \in [1, 8]$ stages in a single compiled IR v2 instruction.

Each stereo channel processes $N$ cascaded canonical Schroeder all-pass sections:
$$v_k[n] = u_k[n] + g_k\,d_k[n], \qquad u_{k+1}[n] = -g_k\,v_k[n] + d_k[n], \qquad d_k[n] = v_k[n - M_k],$$
where $u_0[n] = x[n]$ and $y[n] = u_N[n]$.

- **Port contract**: Single stereo input handle `in`, single stereo output handle `out`.
- **Direct feedthrough**: `hasDirectFeedthrough = true` whenever any stage has $|g_k| > 0$. If `gain == 0`, direct feedthrough clears and the compiler emits a `zero_gain` causality assumption.
- **State splitting**: Conservatively `supportsStateSplit = false` (monolithic multi-stage op); an explicit external delay ($\ge 1$ sample) is required when placing `diffuserBank` inside a feedback loop.
- **System class**: Strictly `LTI`.

---

## 2. Deterministic Delay Distribution Strategies (A–F)

Implemented in `src/dsp/diffusion/delayDistribution.ts`, all six strategies are strictly deterministic functions of `(stages, minDelayMs, maxDelayMs, sampleRate, seed, stereoSpread)`:

| Code | Strategy | Behavior |
|---|---|---|
| A | `linear` | Evenly spaced delays between `minDelayMs` and `maxDelayMs` (baseline reference; higher risk of rational commensurability). |
| B | `geometric` | Exponentially spaced delays $d_k = d_{\min}(d_{\max}/d_{\min})^{k/(N-1)}$ spreading early reflection spacing logarithmically. |
| C | `primeOriented` | Snaps geometric targets to distinct nearest primes in samples, minimizing common divisors and periodic flutter. |
| D | `decorrelated` | Seeded coprime/prime search maximizing pairwise GCD avoidance and stereo L/R offset separation. |
| E | `goldenRatio` | Ratio-spaced progression scaled by $\phi \approx 1.618034$ mapped into `[minDelayMs, maxDelayMs]`. |
| F | `custom` | Accepts explicit user millisecond arrays and reports exact sample quantization rounding error at 44.1 / 48 / 96 kHz. |

Infeasible delay-memory budgets return `ok: false` honestly rather than silently shrinking delays.

---

## 3. Coefficient Patterns & Safety Limits

Implemented in `src/dsp/diffusion/coefficientPatterns.ts`:

- Patterns: `constant` ($+g$), `alternating` ($+g, -g, +g, \dots$), `tapered` (descending $|g_k|$ across stages), `rising` (ascending $|g_k|$), `custom`.
- Hard safety clamp: $|g_k| \le 0.95$ for general diffusion patterns (and $\le 0.9899$ absolute ceiling), preventing pole crowding near the unit circle and numerical runaway.
- Musical `diffusion` macro smoothly maps `[0, 1]` to bounded stage gains while preserving all-pass stability.

---

## 4. Measured Stage-by-Stage Density Profile (48 kHz)

From `reports/m3_1_diffusion_experiments.json` (`cascadeStageProfile1to8`, prime delays, alternating $g = \pm 0.68$, 48 kHz):

| Stages | Stage Delay (samples) | Cumulative Delay (ms) | Delay RAM (Stereo F32) | Crest Factor (dB) | NED @ 50 ms | NED @ 100 ms | Mean Late NED | Guarded Mix (ms) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 113 | 2.354 | 968 B | 45.224 | 0.0288 | 0.0288 | — | N/A |
| 2 | 151 | 5.500 | 2,240 B | 41.874 | 0.2027 | 0.2027 | — | N/A |
| 3 | 211 | 9.896 | 3,992 B | 38.524 | 0.4754 | 0.5417 | — | N/A |
| 4 | 293 | 16.000 | 6,400 B | 35.174 | 0.5947 | 0.7480 | 0.9311 | 52.5 |
| 5 | 397 | 24.271 | 9,640 B | 31.824 | 0.6427 | 0.7889 | 0.9241 | 45.0 |
| 6 | 547 | 35.667 | 14,080 B | 28.474 | 0.7492 | 0.8890 | 1.0164 | 22.5 |
| 7 | 757 | 51.438 | 20,200 B | 25.380 | 0.6997 | 0.8532 | 0.9458 | 25.0 |
| 8 | 1039 | 73.083 | 28,576 B | 23.153 | 0.6796 | 0.8462 | 1.0230 | 32.5 |

Every stage maintains unit impulse energy (`1.000000`) and near-zero periodicity (`<= 0.00465`).

---

## 5. Mathematical Parity & Specialization Speedup

Verified in `tests/diffusion/mathematical.test.ts` and `reports/m3_1_benchmarks.json` (48 kHz, block size 128, Node.js v22.23.5 host CPU — JS timings only, not extrapolatable to embedded MCUs):

- **Parity**: Specialized `diffuserBank` matches both the independent `Float64` reference simulation and an expanded graph of individual causal `allpass` nodes within float32 tolerance, with closed-form $|H(e^{j\omega})| = 1.0$.
- **6-Stage Specialized vs Expanded Macro (`m3_1_benchmarks.json`)**:
  - Median 128-sample block time: **0.02996 ms** (specialized) vs **0.16758 ms** (expanded) — **5.593× speedup**.
  - Compiled instruction count: **5** vs **27**.
  - Delay RAM: **19,744 B** vs **62,160 B** — **68.24% reduction** (exact per-stage allocation instead of worst-case generic all-pass delay headroom).

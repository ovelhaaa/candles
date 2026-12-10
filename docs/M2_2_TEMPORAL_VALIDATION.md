# CANDLES — M2.2 Temporal Validation Report

**Milestone:** M2.2 (`M2.2.30` – `M2.2.33`)  
**Evidence Report:** `reports/m2_2_temporal_validation.json` (`overallStatus: PASS`)  
**Test Suite:** `tests/executor/temporal.test.ts` (8/8 passing)

---

## 1. Temporal Reference Fixtures (A–H, including M1.3.1-N Fixtures 1–3)

All temporal fixtures executed at `48 kHz` under `causal_topological_v1` with `limiter = 0` and `enableParamSmoothing = false`:

| Fixture | Topology | Legacy Jacobi Behavior | Expected Causal Behavior | Measured Causal Result | Status |
|---|---|---|---|---|---|
| **Fixture A** | Direct `audioIn -> audioOut` | Arrives at sample `1` (+1 hop) | Exact sample `0`, `y[0] = 1.0` | Sample `0`, `y[0] = 1.0` | PASS |
| **Fixture B** | 10-node combinational cascade | Arrives at sample `11` (+11 hops) | Exact sample `0`, `y[0] = 1.0` | Sample `0`, `y[0] = 1.0` | PASS |
| **Fixture C** *(M1.3.1-N #1)* | Parallel 1-hop vs 3-hop branches (`0.5 + 0.5`) | Split impulse (`0.5` at `n=2`, `0.5` at `n=4` -> comb notch) | Aligned sum at `n=0` (`y[0] = 1.0`, `y[1..2] = 0`) | `y[0] = 1.0`, zero comb split | PASS |
| **Fixture D** *(M1.3.1-N #2)* | Explicit delay `2.0 ms` (`D = 96`) | Arrives at `96 + 2 = 98` | Exact sample `96`, `y[96] = 1.0` | Sample `96`, `y[96] = 1.0` | PASS |
| **Fixture E** | Schroeder Allpass (`D = 96`, `g = 0.5`) | Shifted by implicit hops | `y[0] = -0.5`, `y[96] = 0.75`, `y[192] = 0.375` | `y[0] = -0.5`, `y[96] = 0.75`, `y[192] = 0.375` | PASS |
| **Fixture F** | Feedback Comb (`D = 96`, `fb = 0.5`, `damp = 0`) | Shifted arrival | Exact period `96` (`y[96] = 1.0`, `y[192] = 0.5`) | Exact match (`< 1e-6`) | PASS |
| **Fixture G** *(M1.3.1-N #3)* | External feedback loop (`mixer -> delay(96) -> mixer`, `fb = 0.5`) | Period `98` (`D + 2` hops) | Exact period `96` (`y[0]=1`, `y[96]=0.5`, `y[192]=0.25`, `y[288]=0.125`) | `y[0]=1`, `y[96]=0.5`, `y[192]=0.25`, `y[288]=0.125` | PASS |
| **Fixture H** | FDN4 external `D`-sample feedback loop | Period `D + 2` | Exact `D`-sample round-trip with zero extra hop | Exact match (`< 1e-6`) | PASS |

Algebraic cycle negative control: removing the delay from Fixture G causes immediate compile-time rejection (`ALGEBRAIC_CYCLE`, `schedule === null`).

---

## 2. Determinism & Invariance Proofs

1. **Block-Size Invariance (`M2.2.31`):** Tested on Schroeder Reverb across block sizes `[1, 16, 32, 64, 128, 256]` plus pseudo-random variable chunk splits -> **`maxAbsDiff = 0` (bit-exact)**.
2. **Sample-Rate Scaling (`M2.2.32`):** A `10.0 ms` explicit delay arrives at exact integer samples:
   - `44100 Hz`: expected `441`, actual `441` (exact)
   - `48000 Hz`: expected `480`, actual `480` (exact)
   - `96000 Hz`: expected `960`, actual `960` (exact)
3. **Graph Permutation Invariance (`M2.2.33`):** Permuting visual/DSP node and edge arrays yields identical `compilationSignature`, identical `scheduleSignature`, and bit-exact waveform output (`maxAbsDiff = 0`).

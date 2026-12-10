# CANDLES — Causal Execution Semantics (`causal_topological_v1`)

**Milestone:** M2.2  
**Semantics Identifier:** `causal_topological_v1`  
**Legacy Semantics (Preserved):** `legacy_jacobi_1sample`

---

## 1. Fundamental Shift: Legacy Jacobi vs Causal Topological

Under `legacy_jacobi_1sample` (`reverbKernel.js`), every graph edge reads the upstream node's buffer from sample $n-1$. Consequently:
- Every connection inserts an implicit $+1$ sample delay ($z^{-1}$).
- Parallel paths with different hop counts arrive misaligned, creating unintentional comb filtering.
- An explicit delay of $D$ samples arrives at $D + h$ samples where $h$ is the path hop count.
- An external feedback loop around a $D$-sample delay oscillates with period $D + h$ instead of $D$.
- Zero-delay algebraic cycles execute silently because implicit edge delays mask them.

Under `causal_topological_v1` (`CandlesCausalExecutor`):
1. **Zero Implicit Edge Delay:** Instantaneous paths execute in topological order within sample $n$. A direct connection or a 10-node combinational/filter cascade produces output at sample `0` with **0 samples** of implicit latency.
2. **Exact Parallel Alignment:** Parallel branches with unequal hop counts (e.g., 1-hop vs 3-hop) arrive at the exact same sample index $n$, summing cleanly with zero comb split.
3. **Exact Intrinsic Delays:** A delay line configured for $D$ samples delivers its first delayed impulse at **exact sample $D$** (no extra hop delay).
4. **Exact Feedback Loop Periods:** An external causal feedback loop broken by a $D$-sample delay (`READ_STATE` -> downstream -> `WRITE_STATE`) oscillates with exact period $D$, never $D+2$.
5. **Algebraic Cycle Rejection:** Any within-sample strongly connected component (zero-delay feedback cycle) is deterministically rejected at compile time with `ALGEBRAIC_CYCLE` (`schedule === null`), never silently executed.

---

## 2. Within-Sample Execution Phases

For each sample $n$:
1. **Parameter Smoother Advance (Once Per Sample):** All active smoothable parameters advance by exactly one exponential step before any operation reads them—guaranteeing multi-phase/multi-row nodes (`fdn4`, `fdn8`, `delay`) never double-step smoothers.
2. **Topological Instruction Execution:**
   - `IO_INPUT`: Reads `(inL[n], inR[n])` (or loaded `audioFile` PCM) into output signal slot.
   - `READ_STATE`: Reads delayed state ($z^{-D}$, $D \ge 1$) from circular buffers using current-sample delay/CV parameters.
   - `ROUTE_SIGNAL`: Accumulates and channel-maps (`both`, `l`, `r`, `mono_sum`) upstream signal slots into target input/CV slots in canonical order.
   - `COMPUTE`: Executes instantaneous DSP equations (filters, mixers, panners, FDN matrices, safe math ASTs, modulation, dynamics, probes).
   - `WRITE_STATE`: Commits current-sample input/feedback into circular buffers strictly after `READ_STATE` (`state_read_before_write`).
   - `IO_OUTPUT`: Applies master gain and optional `tanh` soft limiter, writing `(outL[n], outR[n])`.

---

## 3. Formal Invariants Verified in M2.2

- **Block-Size Invariance:** Identical bit-exact output across block sizes `1, 16, 32, 64, 128, 256` and pseudo-random variable chunks (`maxAbsDiff = 0`).
- **Permutation Invariance:** Reordering visual/DSP nodes and edges yields identical IR signatures and bit-exact audio output.
- **Deterministic Reset:** `reset()` clears all states, delay lines, and smoothers to exact initial values, yielding `maxAbsDiff = 0` on replay.
- **Sample-Rate Scaling:** Explicit time parameters scale deterministically across `44100`, `48000`, and `96000` Hz (e.g., `10.0 ms` delay = `441`, `480`, `960` samples exact).

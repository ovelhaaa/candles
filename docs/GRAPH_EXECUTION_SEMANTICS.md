# Graph Execution Semantics (M1.1 Legacy Characterization & M2 Path)

## 1. Current Execution Model: Double-Buffered Jacobi (1-Sample-Per-Hop)

Per M1.1 guidelines, the runtime intentionally **preserves and empirically characterizes** Candles' existing double-buffered per-sample execution semantics without introducing a premature M2 causal scheduler.

For each sample `n` in `processBlock(inL, inR, outL, outR, numSamples)`:
1. **Input Clear**: All pre-allocated port accumulators `{ L, R }` are zeroed.
2. **External Input Injection**: `audioIn`'s input accumulator receives `(inL[n], inR[n])`.
3. **Edge Gathering (from sample `n - 1`)**: Every compiled edge reads its source node's previous output (`sourceState.outL`, `sourceState.outR`, or `sourceState.outs[k]`) and accumulates it into `targetPort` using the edge's `ChannelRouting`.
4. **Node Evaluation (for sample `n`)**: Every node computes its new output from its accumulated inputs and writes the result to `state.outL` / `state.outR` (or `state.outs[]`).
5. **External Output Extraction**: `audioOut`'s computed `(outL, outR)` is written to `(outL[n], outR[n])`.

---

## 2. Measured Temporal Consequences

All properties below are locked down by `tests/regression/temporalSemantics.test.ts` and recorded in `reports/m1_1_validation_report.json`:

| Fixture Topology | Expected Latency / Behavior | Measured Result (48 kHz) |
|---|---|---|
| `audioIn -> audioOut` (1 edge) | `1` sample | First non-zero at sample **`1`** |
| `audioIn -> mixer -> audioOut` (2 edges) | `2` samples | First non-zero at sample **`2`** |
| `audioIn -> lpf -> audioOut` (2 edges) | `2` samples | First non-zero at sample **`2`** |
| `audioIn -> delay(D=10) -> audioOut` | `D + 2 = 12` samples | First non-zero at sample **`12`** |
| Parallel unequal paths: `in -> m2` (2 hops) vs `in -> m1 -> m2` (3 hops) | Misaligned by `1` sample | Sample `2` = `1.0`, Sample `3` = `1.0` (**1-sample misalignment**) |
| External feedback loop `mixer <-> delay(D=10)` (2 edges in loop) | Echo spacing = `D + 2 = 12` samples | Dry pulse at `2`, 1st echo (`0.5`) at **`14`**, 2nd echo (`0.25`) at **`26`** (spacing = **`12`**) |
| Arbitrary permutation of `graph.nodes[]` | Bit-exact output | **Order-independent** (verified bit-exact) |

### Implications for Algorithm Designers
- **Order-Independence**: Moving or reordering nodes in `nodes[]` never alters output samples.
- **Implicit 1-Sample Edge Delay**: Because every edge reads `n - 1`, even algebraic loops do not hang or throw at runtime; however, they introduce unintended `k`-sample comb filtering where `k` is the cycle edge count, and parallel paths of different hop counts suffer comb-cancellation misalignment!
- **FDN / Feedback Accuracy**: In an external `N`-hop feedback loop containing a delay of `D` samples, the effective loop length under legacy Jacobi semantics is `D + N` samples (e.g., `D + 2` for a 2-edge loop).

---

## 3. Causality vs Stability Distinction

In `src/dsp/diagnostics/validateGraph.ts` (`analyzeDspCycles`) and `src/components/CycleWarnings.tsx`, M1.1 separates **structural causality** from **numerical/gain stability**:

- **Algebraic (Zero-Delay) Cycle (`WARNING: ALGEBRAIC_LOOP`)**: A directed cycle in which **no** node satisfies `nodeBreaksAlgebraicCycle(type, params, bypassed)`.
  - Nodes that **break** algebraic cycles (when NOT bypassed): `delay`, `modDelay`, `comb`, `multitap` (when all active taps have `t_i > 0`), `allpass` (ONLY when `gain === 0`), `chorus` (ONLY when `mix >= 1.0`).
  - Nodes that **do NOT break** algebraic cycles: `allpass` with `gain !== 0` (instantaneous `-g * x[n]` feedthrough), `pitchShift` (reads `delay = 0` on phase wrap and mixes dry), `lpf`, `hpf`, `damping`, `biquad`, `mixer`, `fdn4`, `fdn8`, `clamp`, `panner`, `stereoWidth`, `math`, and **any bypassed node**.
- **Causal Feedback Loop (`INFO: CAUSAL_FEEDBACK_LOOP`)**: A cycle containing at least one active causal delay node without direct feedthrough.
  - **Causality does NOT guarantee gain stability**: A causal loop with loop gain `>= 1.0` (e.g., `feedback = 0.99` combined with mixer gain `> 1.0`) will still grow in energy until clamped by saturators or the output limiter. UI copy now explicitly communicates *"Causal feedback loop (stability still depends on loop gain)"* instead of *"Valid feedback loop"*.

---

## 4. Planned Transition to M2 (Causal Graph Compiler)

In **M2**, Candles will replace legacy Jacobi stepping with a compiled execution schedule:
1. Decompose the graph into Strongly Connected Components (Tarjan SCC).
2. Schedule acyclic DAG edges in topological order with **zero** inter-node hop latency (fixing parallel-path misalignment and making `audioIn -> mixer -> audioOut` 0-sample latency).
3. Insert explicit unit-delay (`z^-1`) registers only on feedback cut edges (or require causal delay nodes inside SCCs), ensuring `delay(D)` in a feedback loop has exact `D`-sample echo spacing rather than `D + hops`.
4. All M1.1 legacy temporal tests in `tests/regression/temporalSemantics.test.ts` are explicitly tagged `[Legacy Temporal]` so M2 can migrate them transparently to M2 causal expectations.

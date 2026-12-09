# CANDLES — Algebraic Cycle Detection

**Milestone:** M2.1  
**Implementation:** `src/dsp/compiler/analysis/stronglyConnectedComponents.ts`, `src/dsp/compiler/analysis/algebraicCycles.ts`  
**Validation Evidence:** `reports/m2_1_cycle_validation.json` (8/8 PASS) and `tests/compiler/cycles.test.ts` (including 50 seeded random graphs cross-checked against an independent 3-color DFS oracle)

---

## 1. Mathematical Formulation

Let $G_{\text{full}} = (V, E_{\text{full}})$ be the complete lowered IR operation dependency graph, where $V$ is the set of IR operations (`READ_STATE`, `ROUTE_SIGNAL`, `COMPUTE`, `WRITE_STATE`) and $E_{\text{full}}$ contains all four dependency kinds:
- `instantaneous_signal`
- `instantaneous_param`
- `state_read_before_write`
- `previous_state` ($z^{-1}$)

Define the **within-sample instantaneous subgraph** as:

$$G_{\text{inst}} = (V, E_{\text{inst}}), \qquad E_{\text{inst}} = \{ e \in E_{\text{full}} \mid e.\text{kind} \neq \text{previous\_state} \}$$

- A **causal feedback loop** is a non-trivial Strongly Connected Component (SCC) in $G_{\text{full}}$ that does **not** remain cyclic in $G_{\text{inst}}$ (every closed path crosses at least one `previous_state` edge representing $z^{-D}$, $D \ge 1$).
- An **algebraic cycle** (zero-delay loop) exists if and only if $G_{\text{inst}}$ contains a non-trivial SCC ($|C| > 1$ or a self-loop $(v, v) \in E_{\text{inst}}$).

### Why Naive Delay-Presence Checks Fail (Mixed-SCC Subcycles)
Consider a graph with `{mix, delay, gain}` where `mix -> delay -> mix` AND `mix -> gain -> mix`. In $G_{\text{full}}$, all three nodes belong to a single SCC that contains a delay node. A naive validator checking "does this SCC contain a delay?" falsely accepts the graph. Because M2.1 splits `delay` into `delay:READ_STATE` and `delay:WRITE_STATE` and evaluates Tarjan SCC on $G_{\text{inst}}$, the instantaneous subcycle `mix:COMPUTE -> gain:ROUTE_SIGNAL -> gain:COMPUTE -> mix:ROUTE_SIGNAL -> mix:COMPUTE` is detected deterministically with zero false negatives.

---

## 2. Iterative Tarjan SCC Algorithm

`computeStronglyConnectedComponents()` (`stronglyConnectedComponents.ts`) implements **iterative Tarjan's algorithm** in $O(|V| + |E|)$ time and $O(|V|)$ space:

- **Iterative Call Stack:** Eliminates JavaScript recursion-stack overflow on deep linear or cyclic chains (benchmarked up to 402 nodes / 1,103 IR operations in `reports/m2_1_compiler_benchmarks.json`).
- **Canonical Determinism:** Adjacency lists and node iteration order are sorted lexicographically by `opId`; resulting SCC member lists and the SCC array itself are sorted canonically so permuted inputs yield identical SCC IDs and ordering.

---

## 3. Cycle Extraction, Diagnostics & Non-Mutation Policy

For every non-trivial SCC in $G_{\text{inst}}$, `detectAlgebraicCycles()` computes:

1. **Elementary Cycle Path:** Deterministic BFS shortest closed walk inside the SCC (e.g., `d1:COMPUTE -> fdn:ROUTE_SIGNAL -> fdn:COMPUTE -> d1:ROUTE_SIGNAL -> d1:COMPUTE`).
2. **Affected Source Entities:** Unique sorted `nodeIds`, `edgeIds`, and macro origins (`involvesMacro`).
3. **Root-Cause Flags:**
   - `involvesBypass`: true if any participating node is a bypassed stateful/delay primitive whose bypass introduced 0-sample feedthrough.
   - `involvesCv`: true if any edge in the cycle is an `instantaneous_param` CV edge.
4. **Structured Diagnostics:**
   - `ALGEBRAIC_CYCLE` (`ERROR`): Always emitted for every algebraic SCC.
   - `BYPASS_INVALIDATES_CAUSALITY` (`ERROR`): Emitted whenever `involvesBypass === true`.
   - `LEGACY_ONLY_GRAPH` (`WARNING`): Emitted once when $\ge 1$ algebraic cycle exists, clarifying that the graph can still run under `legacy_jacobi_1sample` but cannot be causally scheduled.
5. **Strict Non-Mutation Policy:** The compiler **never** auto-inserts unit delays, auto-unbypasses nodes, or inserts an iterative algebraic solver. Remediation hints are advisory text only.

---

## 4. Verified Cycle Qualification Suite (`reports/m2_1_cycle_validation.json`)

| Case | Expected Algebraic? | Detected | Diagnostics Emitted | Status |
|---|---|---|---|---|
| `self_loop_lpf` | Yes | Yes (1 cycle) | `ALGEBRAIC_CYCLE`, `LEGACY_ONLY_GRAPH` | **PASS** |
| `delay_feedback_loop_valid` | No | No (0 cycles) | *(none)* | **PASS** |
| `bypassed_delay_feedback_loop_invalid` | Yes | Yes (1 cycle) | `ALGEBRAIC_CYCLE`, `BYPASS_INVALIDATES_CAUSALITY`, `LEGACY_ONLY_GRAPH` | **PASS** |
| `allpass_g_nonzero_external_loop_invalid` | Yes | Yes (1 cycle) | `ALGEBRAIC_CYCLE`, `LEGACY_ONLY_GRAPH` | **PASS** |
| `allpass_g_zero_external_loop_valid` | No | No (0 cycles) | *(none)* | **PASS** |
| `delay_cv_delayMs_loop_invalid` | Yes | Yes (1 cycle) | `ALGEBRAIC_CYCLE`, `LEGACY_ONLY_GRAPH` | **PASS** |
| `pitchShift_dry_mix_loop_invalid` | Yes | Yes (1 cycle) | `ALGEBRAIC_CYCLE`, `LEGACY_ONLY_GRAPH` | **PASS** |
| `pitchShift_100pct_wet_loop_valid` | No | No (0 cycles) | *(none)* | **PASS** |

Additionally, `tests/compiler/cycles.test.ts` tests **50 seeded random graphs** (including mixed SCCs, CV loops, bypass toggles, and macro-expanded cycles) and asserts 100% agreement with an independent 3-color DFS cycle-detection oracle.

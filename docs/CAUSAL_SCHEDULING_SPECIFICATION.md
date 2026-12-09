# CANDLES — Causal Scheduling Specification

**Milestone:** M2.1  
**Implementation:** `src/dsp/compiler/scheduling/topologicalSort.ts`  
**Validation Evidence:** `reports/m2_1_schedule_validation.json` (9/9 presets verified) and `tests/compiler/schedule.test.ts` (including 10-trial random permutation invariance)

---

## 1. Scheduling Precondition

A causal topological schedule is generated **if and only if** the within-sample dependency graph $G_{\text{inst}} = (V, E_{\text{inst}})$ is strictly acyclic (`algebraicCycles.length === 0`). If any algebraic cycle is present, `ir.schedule` is `null` and compilation returns `ok: false` with `ALGEBRAIC_CYCLE` + `LEGACY_ONLY_GRAPH` diagnostics.

---

## 2. Deterministic Kahn's Algorithm with Min-Heap Tie-Breaking

To guarantee that the execution order is 100% independent of node/edge array insertion order, ReactFlow canvas coordinates, or JavaScript `Map`/`Set` iteration quirks, `computeCausalSchedule()` uses:

1. **In-degree initialization** over deduplicated within-sample edges $E_{\text{inst}}$ (`instantaneous_signal`, `instantaneous_param`, `state_read_before_write`).
2. **Binary Min-Heap** ordered lexicographically by canonical `opId` (`a < b ? -1 : a > b ? 1 : 0`) holding all operations currently at `inDegree === 0`.
3. **Extraction loop:** Pop the lexicographically smallest ready `opId`, append to `orderedOpIds`, decrement successors' in-degrees, and push any successor reaching `inDegree === 0` into the min-heap.
4. **Depth / Critical Path Calculation:** Simultaneously computes longest-path topological depth (`depth[v] = max(depth[u] + 1)` over predecessors $u \to v$ in $E_{\text{inst}}$) to report `criticalPathLength` and per-step `depth`.

### Ordering Semantics Within a Single Sample $n$
For every active state-split delay primitive `d`:
1. `d:READ_STATE` has no incoming signal edge from `d`'s audio input, only from any read-pointer CV source; it becomes ready early in the sample.
2. Downstream combinational/matrix/filter operations (`ROUTE_SIGNAL`, `COMPUTE`) consume `d:READ_STATE`'s output slot during sample $n$.
3. `d:WRITE_STATE` depends on both `d:READ_STATE` (`state_read_before_write`) and the routed feedback audio input (`instantaneous_signal`), guaranteeing it executes strictly **after** `d:READ_STATE` and strictly **after** the current-sample input has been computed.

---

## 3. Independent 6-Invariant Schedule Verifier

Every produced schedule is immediately checked by an independent validator `verifyExecutionSchedule()` (`topologicalSort.ts`) — and re-checked again whenever a serialized IR is deserialized (`deserializeCompiledGraphIR()`):

| # | Invariant | Verification Rule |
|---|---|---|
| 1 | **Complete Coverage** | `orderedOpIds.length === operations.length` (no omitted or phantom operations). |
| 2 | **No Duplicates** | Every `opId` in `orderedOpIds` appears exactly once. |
| 3 | **All Instantaneous Signal Edges Respected** | For every `instantaneous_signal` edge $(u, v)$, $\text{pos}[u] < \text{pos}[v]$. |
| 4 | **All Instantaneous Param/CV Edges Respected** | For every `instantaneous_param` edge $(u, v)$, $\text{pos}[u] < \text{pos}[v]$. |
| 5 | **State Read-Before-Write Respected** | For every `state_read_before_write` edge $(u, v)$, $\text{pos}[u] < \text{pos}[v]$. |
| 6 | **Routing Before Consumption** | Every `ROUTE_SIGNAL` operation precedes all operations consuming its target input/CV slot. |

If any invariant were ever violated, `schedule.verification.valid` would be `false` and `INVALID_SCHEDULE` (`ERROR`) would be emitted.

---

## 4. Measured Preset Schedule Summary (`reports/m2_1_preset_compilation.json`)

| Preset | Expanded Nodes | IR Ops | Dependencies | Feedback SCCs | Critical Path | Verifier |
|---|---:|---:|---:|---:|---:|---|
| Schroeder Reverb | 8 | 24 | 48 | 5 | 9 steps | PASS |
| Simple Echo | 4 | 9 | 13 | 1 | 5 steps | PASS |
| 4x4 FDN Reverb | 9 | 29 | 62 | 1 | 7 steps | PASS |
| Simple Chorus | 5 | 11 | 15 | 1 | 7 steps | PASS |
| Early Reflections & Diffusion | 7 | 19 | 33 | 3 | 11 steps | PASS |
| Shimmer Echo | 6 | 15 | 24 | 1 | 5 steps | PASS |
| Tape Echo | 8 | 18 | 23 | 1 | 11 steps | PASS |
| Shimmer Reverb | 9 | 30 | 64 | 1 | 7 steps | PASS |
| Giant Space (FDN-8) | 15 | 54 | 152 | 1 | 9 steps | PASS |

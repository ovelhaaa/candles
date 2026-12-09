# CANDLES — Graph IR Specification (Schema v1)

**Milestone:** M2.1  
**IR Schema Version:** `1`  
**Compiler Version:** `candles-compiler-m2.1.0`  
**Source of Truth:** `src/dsp/compiler/contract/irTypes.ts` and `src/dsp/compiler/lowering/lowerGraph.ts`

---

## 1. Design Principles

The Candles Graph Intermediate Representation (`CompiledGraphIR`) is a **flat, typed, canonical, backend-agnostic** representation of a normalized DSP graph prepared for causal topological execution:

- **Deterministic & Permutation-Invariant:** Lowering sorts nodes, edges, ports, and routing fan-in sources into canonical lexicographic order so equivalent graphs presented with permuted array orderings yield identical IR structure and identical SHA-256 signatures.
- **Explicit State Separation:** Delay-bearing stateful primitives are lowered into distinct `READ_STATE`, `COMPUTE` (when applicable), and `WRITE_STATE` operations so within-sample scheduling cleanly breaks causal feedback loops.
- **Zero Implicit Routing:** Fan-in summation, mono-to-stereo/stereo-to-mono adaptation, and CV target routing are explicitly materialized as `CompiledRoutingDescriptor` records and `ROUTE_SIGNAL` operations.
- **Macro Traceability:** Visual macros flattened by `flattenGraph()` retain `macroOrigin` metadata (`macroInstanceId`, `macroName`, `internalNodeId`) on lowered nodes and operations without leaking visual coordinates into semantic signatures.

---

## 2. Top-Level `CompiledGraphIR` Schema

| Field | Type | Description |
|---|---|---|
| `irSchemaVersion` | `1` | Monotonic schema version checked strictly on deserialization. |
| `compilerVersion` | `string` | Compiler build identifier (`candles-compiler-m2.1.0`). |
| `temporalSemantics` | `'causal_topological_v1'` | Target execution semantics of this IR artifact. |
| `executionNotice` | `'compile_only_causal_execution_deferred_to_m2_2'` | Explicit guard marking compile-only status in M2.1. |
| `context` | `CompilationContext` | `sampleRate`, `blockSize`, `memoryProfile` (`flexible` \| `compact`), optional `memoryBudgetBytes`, and `presetName`. |
| `sourceSummary` | `SourceGraphSummary` | `visualNodeCount`, `expandedDspNodeCount`, `dspEdgeCount`, `macroExpandedNodeCount`, and `macroInstanceIds`. |
| `nodes` | `IRNodeRecord[]` | Canonical sorted list of normalized DSP nodes with resolved temporal contracts, parameter values, bypass state, and macro provenance. |
| `signalSlots` | `IRSignalSlot[]` | Typed stereo/mono signal storage slots (`channelLayout`: `stereo_lr` \| `mono_broadcast`). |
| `parameterSlots` | `IRParameterSlot[]` | Typed parameter descriptors with M1.2 policy bounds, mutability class, and CV modulation flags. |
| `stateSlots` | `IRStateSlot[]` | Persistent scalar/filter/phase state allocations (`float64` / `float32` / `int32` field inventories). |
| `bufferSlots` | `IRBufferSlot[]` | Circular delay buffer allocations computed via `src/dsp/policy/bufferPolicy.ts` (`sampleCapacity`, `channels`, `bytes`, `memoryProfile`). |
| `routingDescriptors` | `CompiledRoutingDescriptor[]` | Deterministic ordered fan-in/routing descriptors linking source signal slots to destination input/CV slots. |
| `operations` | `IROperation[]` | Canonical lowered IR operations (`READ_STATE`, `COMPUTE`, `WRITE_STATE`, `ROUTE_SIGNAL`). |
| `dependencies` | `IRDependency[]` | Complete typed dependency graph over `operations`. |
| `dependencyAnalysis` | `DependencyAnalysisResult` | Full-graph SCCs, within-sample instantaneous SCCs, algebraic cycle descriptors, and cycle flags. |
| `schedule` | `ExecutionSchedule \| null` | Deterministic topological schedule and 6-invariant verification report, or `null` when algebraic cycles block causal scheduling. |
| `resourcePlan` | `CompilerResourcePlan` | Separated logical DSP / JS wrapper / conceptual flat-array backend memory estimates, slot lifetime aliasing analysis, and static per-sample operation inventory. |
| `diagnostics` | `CompilerDiagnostic[]` | Structured `ERROR`, `WARNING`, and `INFO` diagnostics with affected node/edge IDs. |
| `signatures` | `IRSignatures` | `sourceGraphSignature`, `compilationSignature`, `scheduleSignature`, and `integrityHashSha256`. |

---

## 3. Operation Kinds (`IROpKind`)

| Kind | Operation ID Convention | Semantic Role |
|---|---|---|
| `READ_STATE` | `<nodeId>:READ_STATE` | Reads delayed state ($z^{-D}$, $D \ge 1$) from a circular buffer into output signal slot(s). Depends instantaneously on any read-pointer CV parameter (e.g., `delay.in-2`, `delay.param-delayMs`) and cross-sample (`previous_state`) on `WRITE_STATE`. |
| `ROUTE_SIGNAL` | `<nodeId>:ROUTE_SIGNAL` | Sums and adapts one or more upstream output signal slots into a target node's input or CV slot in canonical `(sourceNodeId, sourcePort, edgeId)` order. |
| `COMPUTE` | `<nodeId>:COMPUTE` | Executes instantaneous combinational, filter, mixing, modulation, or pass-through (bypassed) computation for sample $n$. |
| `WRITE_STATE` | `<nodeId>:WRITE_STATE` | Writes current-sample input/feedback signal into persistent circular delay buffer(s) for future samples ($n + 1, \dots, n + D$). Must execute strictly after `READ_STATE` (`state_read_before_write`). |

### Multi-Output Primitives (`fdn4` and `fdn8`)
Multi-channel feedback delay matrices (`fdn4` with `out-1`..`out-4`, `fdn8` with `out-1`..`out-8`) allocate dedicated per-port output signal slots (`<nodeId>:out-1` .. `<nodeId>:out-N`). Downstream `ROUTE_SIGNAL` descriptors reference the exact source output port slot so channel routing is unambiguous and flat-array indexable.

---

## 4. Typed Storage Slots

1. **Signal Slots (`IRSignalSlot`)**: Represent transient per-sample audio or control signals (`L`, `R` pairs or `mono_broadcast`). Each slot records producer operation ID and consumer operation IDs for lifetime interval analysis.
2. **Parameter Slots (`IRParameterSlot`)**: Carry baseline value, M1.2 `PARAMETER_POLICIES` clamp range, smoothing behavior, mutability classification (`runtime_mutable`, `conditional`, `structural`), and `hasCvModulation`.
3. **State Slots (`IRStateSlot`)**: Represent persistent per-node scalar state (biquad `z1`/`z2`, SVF integrators, LFO phase, write index, pitch-shifter read phase, envelope follower state).
4. **Buffer Slots (`IRBufferSlot`)**: Represent circular delay-line allocations sized strictly through M1.2 `calculateNodeBufferSamples()` for the active `sampleRate` and `memoryProfile` (`flexible` vs `compact`).

---

## 5. Canonical Ordering Guarantees

- `nodes`: sorted ascending by `nodeId`.
- `edges` (during lowering): sorted ascending by `(targetNodeId, targetPort, sourceNodeId, sourcePort, edgeId)`.
- `operations`: sorted deterministically by `(nodeId, kindRank)` where `READ_STATE < ROUTE_SIGNAL < COMPUTE < WRITE_STATE`.
- `dependencies`: deduplicated and sorted by `(fromOpId, toOpId, kind, sourceEdgeId)`.
- `schedule.orderedOpIds`: Kahn's topological sort breaking all zero-indegree ties via lexicographic min-heap on `opId`.

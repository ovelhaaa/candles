# CANDLES — Graph IR Specification (Schema v2)

**Milestone:** M2.2 (upgraded from M2.1 Schema v1)  
**IR Schema Version:** `2` (`GRAPH_IR_SCHEMA_VERSION = 2`)  
**Compiler Version:** `candles-compiler-m2.2.0`  
**Executor Version:** `candles-causal-executor-m2.2.0`  
**Source of Truth:** `src/dsp/compiler/contract/irTypes.ts`, `src/dsp/compiler/lowering/lowerGraph.ts`, `src/dsp/compiler/validation/validateGraphIR.ts`

---

## 1. Design Principles & M2.2 Schema v2 Upgrade

The Candles Graph Intermediate Representation (`GraphIR`) is a **flat, typed, executable, canonical, backend-agnostic** representation of a normalized DSP graph prepared for causal topological execution under `causal_topological_v1` semantics.

### Breaking Changes from Schema v1 (M2.1) -> Schema v2 (M2.2)
Schema v2 resolves all executable-IR gaps identified in the M2.1 independent audit:
1. **Full Exact Parameter Payloads (`ParameterSlot.value`)**:
   - `scalar`: exact finite IEEE-754 number.
   - `matrix`: full exact row-major `coefficients: number[]` (`length === rows * columns`, 16 entries for `fdn4`, 64 entries for `fdn8`) + exact `matrixKind` (`zero`, `identity`, `permutation`, `hadamard4`, `householder8`, `generic`) — zero summary truncation or 1e-7 rounding loss.
   - `expression`: original expression string + pre-parsed, validated `SafeMathAstNode` (`compiledAst`, zero `eval`/`new Function`).
2. **Per-Operation Phase Parameter Bindings & CV Schedule Verification**:
   - Each `IROperation` carries `parameterSlotIds` scoped to the exact execution phase (`READ_STATE` vs `COMPUTE` vs `WRITE_STATE`), e.g. `delay.delayMs` bound to `READ_STATE`, `delay.feedback` bound to `WRITE_STATE`.
   - `verifyExecutionSchedule()` enforces that every CV producer `ROUTE_SIGNAL` executes strictly before the operation consuming that parameter slot.
3. **Explicit Causality Mode & Conditional Assumptions**:
   - `conservativeCausality: boolean` and `causalityAssumptions: CausalityAssumption[]` are first-class IR fields.
   - Exact mode (`conservativeCausality: false`) records explicit assumptions (e.g. `allpass.gain === 0` or `multitap.t1 >= 1 sample`) so runtime `updateParameter()` returns `recompile_required_causality_change` if a hot edit invalidates the compiled assumption.
   - Conservative mode (`conservativeCausality: true`) assumes worst-case direct feedthrough, rejecting conditional cycles at compile time and permitting hot edits without recompile.
4. **Explicit Typed State Field Layout (`StateSlot.fields`)**:
   - Every `StateSlot` declares exact `StateFieldSpec[]` (`float64`, `int32`, `float32_array`, length, initial value) for direct mapping into both the M2.2 JS TypedArray executor and future C++ code generation.
5. **Strict Untrusted-IR Validation (`validateGraphIR` / `validateGraphIRForExecution`)**:
   - Schema v1 payloads are rejected deterministically with `UNSUPPORTED_IR_VERSION`.
   - Forged SHA-256 hashes, truncated matrices, non-finite scalars, disallowed AST function calls, dangling slot references, negative capacities, null array elements, and tampered schedules are rejected cleanly without throwing.

---

## 2. Top-Level `GraphIR` Schema (v2)

| Field | Type | Description |
|---|---|---|
| `irSchemaVersion` | `2` | Monotonic schema version strictly validated on deserialization and `executor.prepare()`. |
| `compilerVersion` | `string` | Compiler identifier (`candles-compiler-m2.2.0`). |
| `temporalSemantics` | `'causal_topological_v1'` | Target execution semantics of this IR artifact. |
| `conservativeCausality` | `boolean` | Whether worst-case direct feedthrough was assumed during lowering/cycle analysis. |
| `causalityAssumptions` | `CausalityAssumption[]` | Conditional direct-feedthrough parameter assumptions relied upon by this compiled schedule. |
| `executionNotice` | `'executable_causal_ir_v2_headless_only_in_m2_2'` | Explicit M2.2 release boundary notice (AudioWorklet integration deferred to M2.3). |
| `context` | `CompilationContext` | `sampleRate`, `blockSize`, `memoryProfile` (`flexible` \| `compact`), optional `memoryBudgetBytes`, and `presetName`. |
| `sourceSummary` | `SourceGraphSummary` | `visualNodeCount`, `expandedDspNodeCount`, `dspEdgeCount`, `macroExpandedNodeCount`, and `macroInstanceIds`. |
| `nodes` | `IRNodeRecord[]` | Canonical sorted list of normalized DSP nodes with resolved temporal contracts, bypass state, and macro provenance. |
| `signalSlots` | `SignalSlot[]` | Typed stereo/mono signal storage slots (`stereo_lr` \| `mono_broadcast`). |
| `parameterSlots` | `ParameterSlot[]` | Typed parameter descriptors with full exact `value` (`scalar` \| `matrix` \| `expression`), `smoothingTimeMs`, mutability class, and CV slot binding. |
| `stateSlots` | `StateSlot[]` | Persistent per-node scalar/filter/phase state allocations with explicit `fields: StateFieldSpec[]`. |
| `bufferSlots` | `BufferSlot[]` | Circular delay buffer allocations computed via `src/dsp/memory/bufferPolicy.ts` (`capacitySamples`, `channels`, `allocatedBytes`, `profile`). |
| `routingDescriptors` | `CompiledRoutingDescriptor[]` | Deterministic ordered fan-in/routing descriptors linking source signal slots to destination input/CV slots with explicit channel rules (`both`, `l`, `r`, `mono_sum`). |
| `operations` | `IROperation[]` | Canonical lowered IR operations (`IO_INPUT`, `READ_STATE`, `ROUTE_SIGNAL`, `COMPUTE`, `WRITE_STATE`, `IO_OUTPUT`) with `inputBindings`, `outputSignalSlotIds`, and `parameterSlotIds`. |
| `dependencies` | `IRDependency[]` | Complete typed dependency graph over `operations`. |
| `dependencyAnalysis` | `DependencyAnalysisResult` | Full-graph SCCs, within-sample instantaneous SCCs, algebraic cycle descriptors, and cycle flags. |
| `schedule` | `ExecutionSchedule \| null` | Deterministic topological schedule and verification report, or `null` when algebraic cycles block causal scheduling. |
| `resourcePlan` | `ResourcePlan` | Separated logical DSP / JS wrapper / conceptual flat-array backend memory estimates, slot lifetime aliasing analysis, and static per-sample operation inventory. |
| `diagnostics` | `CompilerDiagnostic[]` | Structured `error`, `warning`, and `info` diagnostics with affected node/edge IDs. |
| `signatures` | `GraphIRSignatures` | `sourceGraphSignature`, `compilationSignature`, `scheduleSignature`, and `integrityHashSha256`. |

---

## 3. Operation Kinds & Canonical Ordering

| Kind | Semantic Role |
|---|---|
| `IO_INPUT` | Ingests external stereo sample `(inL[n], inR[n])` or loaded `audioFile` PCM into source output slot. |
| `READ_STATE` | Reads delayed state ($z^{-D}$, $D \ge 1$) from circular buffer(s) using phase-bound delay/modulation parameters. |
| `ROUTE_SIGNAL` | Sums and channel-adapts upstream signal slots into a target input or CV slot in canonical `(sourceNodeId, sourcePort, edgeId)` order. |
| `COMPUTE` | Executes instantaneous combinational, filter, matrix, modulation, or bypass pass-through logic for sample $n$. |
| `WRITE_STATE` | Updates circular delay buffer(s) for future samples strictly after `READ_STATE` (`state_read_before_write`). |
| `IO_OUTPUT` | Applies `audioOut` gain and optional `tanh` limiter, emitting `(outL[n], outR[n])`. |

### Canonical Determinism Guarantees
- `nodes` sorted ascending by `nodeId`.
- `operations` sorted deterministically by `(nodeId, kindRank)`.
- `dependencies` deduplicated and sorted by `(fromOpId, toOpId, kind, sourceEdgeId)`.
- `schedule.orderedOperationIds` computed via Kahn's algorithm breaking zero-indegree ties with a lexicographic min-heap on `opId`.
- Permutation of input visual/DSP node or edge arrays produces bit-identical IR, identical SHA-256 signatures, and bit-identical audio output.

# CANDLES — M2.1 Graph Compiler Architecture

**Milestone:** M2.1 — Graph IR, Dependency Analysis & Causality Compiler  
**Compiler Version:** `candles-compiler-m2.1.0`  
**IR Schema Version:** `1`  
**Reference Baseline Commit:** `68881027fb92218738a96383a347abc030dca75b` *(Note: no `.git` directory is present in the container workspace; commit hash is cited from the M1.3.1 baseline specification.)*  
**Execution Status:** **Compile-only.** Live audio playback (AudioWorklet) and offline acoustic analysis remain exclusively on `legacy_jacobi_1sample` until Milestone M2.2.

---

## 1. Architectural Purpose

Prior to M2.1, Candles executed DSP graphs using `legacy_jacobi_1sample` semantics, in which every directed edge introduces an implicit 1-sample delay. While deterministic and stable, Jacobi 1-sample execution introduces hop-count misalignment on parallel paths, couples feedback loop pitch to node count, and prevents lowering to mathematically equivalent native or C++ targets.

M2.1 establishes the deterministic, pure-TypeScript compilation front-end and middle-end required for `causal_topological_v1` execution without modifying legacy audio behavior:

```text
Visual Graph (ReactFlow + Macros)
   │  flattenGraph() + normalizeDspGraph()
   ▼
Normalized DspGraph (M1.1 Contract)
   │  Stage 1: Primitive Temporal Contract Resolution (29 primitives)
   ▼
Resolved Per-Node Contracts (port feedthrough, bypass, CV, state-split eligibility)
   │  Stage 2: Canonical Lowering (lowerGraph.ts)
   ▼
IR Operations (READ_STATE / COMPUTE / WRITE_STATE / ROUTE_SIGNAL) + Typed Slots
   │  Stage 3: Dependency Graph Construction (dependencyGraph.ts)
   ▼
Typed Dependencies (instantaneous_signal, instantaneous_param, state_read_before_write, previous_state)
   │  Stage 4: Iterative Tarjan SCC & Algebraic Cycle Detection (stronglyConnectedComponents.ts, algebraicCycles.ts)
   ▼
Full-Graph Feedback SCCs + Within-Sample Algebraic Cycles + Diagnostics
   │  Stage 5: Deterministic Kahn Topological Sort + Independent 6-Invariant Verifier (topologicalSort.ts)
   ▼
ExecutionSchedule (or null with LEGACY_ONLY_GRAPH diagnostic if algebraic cycles exist)
   │  Stage 6: Resource Planning (memoryPlanner.ts)
   ▼
Separated Logical DSP / JS Runtime / Conceptual Backend Memory Plan + Static Op Inventory
   │  Stage 7: Canonical Serialization & SHA-256 Signatures (serializeIR.ts, sha256.ts)
   ▼
CompiledGraphIR (immutable, permutation-invariant, round-trip verifiable)
```

---

## 2. Module Layout & Separation of Concerns

All compiler modules live under `src/dsp/compiler/` and are strictly **pure TypeScript** with zero React imports and zero Node.js built-in imports (`node:crypto` is intentionally avoided in favor of a pure-TS FIPS 180-4 SHA-256 implementation in `src/dsp/compiler/utils/sha256.ts`), guaranteeing bit-identical compilation in both Node.js CI and the browser bundle.

| Module | Path | Responsibility |
|---|---|---|
| Temporal Semantics | `src/dsp/compiler/contract/temporalSemantics.ts` | Canonical registry for `legacy_jacobi_1sample` (executable) and `causal_topological_v1` (compile-only in M2.1). |
| IR Data Model | `src/dsp/compiler/contract/irTypes.ts` | Versioned TypeScript interfaces for `CompiledGraphIR`, operations, slots, routing descriptors, dependencies, schedules, resource plans, diagnostics, and signatures. |
| Primitive Contracts | `src/dsp/compiler/contract/primitiveContracts.ts` | Formal temporal, port, CV, bypass, parameter-mutability, and state-split contracts for all 29 `DspNodeType` primitives audited directly against `public/dsp/reverbKernel.js`. |
| Diagnostics | `src/dsp/compiler/diagnostics/compilerDiagnostics.ts` | Structured diagnostic codes (12 canonical codes), severities (`ERROR`, `WARNING`, `INFO`), node/edge references, and non-mutating remediation hints. |
| Graph Lowering | `src/dsp/compiler/lowering/lowerGraph.ts` | Canonical node/edge sorting, explicit `READ_STATE`/`COMPUTE`/`WRITE_STATE` state splitting, multi-output port lowering (`fdn4`/`fdn8`), deterministic fan-in `ROUTE_SIGNAL` descriptors, and macro provenance tracking. |
| Dependency Graph | `src/dsp/compiler/analysis/dependencyGraph.ts` | Builds full and within-sample dependency edges across signal, CV/param, state read-before-write, and $z^{-1}$ cross-sample state dependencies. |
| Tarjan SCC | `src/dsp/compiler/analysis/stronglyConnectedComponents.ts` | Iterative $O(V + E)$ Tarjan Strongly Connected Components solver with canonical deterministic ordering (no recursion stack overflow on deep graphs). |
| Algebraic Cycle Detector | `src/dsp/compiler/analysis/algebraicCycles.ts` | Distinguishes causal feedback SCCs from zero-delay algebraic cycles, extracts elementary cycle paths, flags CV/bypass/macro involvement, and emits `ALGEBRAIC_CYCLE`, `BYPASS_INVALIDATES_CAUSALITY`, and `LEGACY_ONLY_GRAPH`. |
| Causal Scheduler | `src/dsp/compiler/scheduling/topologicalSort.ts` | Deterministic Kahn's algorithm with min-heap lexicographic tie-breaking plus an independent 6-invariant `verifyExecutionSchedule()` checker. |
| Resource Planner | `src/dsp/compiler/planning/memoryPlanner.ts` | Buffer sizing via M1.2 `bufferPolicy.ts`, separated logical DSP / JS wrapper / conceptual flat-array backend footprints, non-mutating slot lifetime interval coloring, static per-sample op-count inventory, and memory budget diagnostics. |
| Serialization & Hashing | `src/dsp/compiler/serialization/serializeIR.ts` | Permutation-invariant SHA-256 signatures (`sourceGraphSignature`, `compilationSignature`, `scheduleSignature`, `integrityHashSha256`), canonical JSON serialization, and strict tampering/schema validation on deserialization. |
| Public Entrypoint | `src/dsp/compiler/index.ts` | Exposes `compileDspGraph()` and `compileVisualGraph()` plus all contract/serialization utilities. |

---

## 3. UI Integration Boundary (Compile-Only Inspector)

The **Graph Compiler Inspector** (`src/components/CompilerInspectorPanel.tsx`) is mounted as a right-hand slide-over drawer matching `AnalysisPanel.tsx` and opened from a single `Compiler` button in `TopBar.tsx`.

- Displays an always-visible notice: **"Compile-only — causal execution is not yet enabled. Live audio playback and offline acoustic analysis remain on `legacy_jacobi_1sample` until Milestone M2.2."**
- Compiles the current editor graph on demand (`compileActiveGraph()` in `src/store.ts`) without disturbing the active `AudioWorklet` or mutating graph nodes/edges.
- Marks compilation state as stale when structural or parametric edits occur in the editor.
- Highlights nodes and edges participating in causal algebraic cycles on the ReactFlow canvas using a distinct fuchsia dashed edge style and `ALGEBRAIC CYCLE` node badge, visually separated from legacy topology warnings.

---

## 4. Explicit Scope Boundaries Maintained in M2.1

1. **No Causal Execution Engine:** Execution of `CompiledGraphIR` is deferred to M2.2.
2. **No Silent Graph Mutation:** The compiler never inserts unit delays, rewrites bypassed nodes, or solves algebraic loops automatically.
3. **No Legacy DSP Drift:** Zero modifications were made to `public/dsp/reverbKernel.js` or the 9 built-in presets; all 9 presets verify `bit_exact` (`maxSampleAbsDiff = 0`) against the frozen M1.3.1 Golden Acoustic Baseline (`reports/baselines/m1_3_1/`).
4. **No C++/WASM/MCU Backend Codegen:** Only conceptual flat-array layout mapping is documented; code generation remains deferred until after M2.2/M2.3 JS-first qualification.

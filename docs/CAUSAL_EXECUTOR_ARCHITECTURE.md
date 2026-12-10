# CANDLES — Causal Execution Engine Architecture

**Milestone:** M2.2  
**Executor Version:** `candles-causal-executor-m2.2.0`  
**Modules:** `src/dsp/executor/` (`contract/`, `preparation/`, `runtime/`)  
**Runtime Scope:** Pure TypeScript, zero React/DOM/WebAudio/AudioWorklet dependencies.

---

## 1. Architectural Pipeline

```
Visual / DspGraph
  │
  ▼  compileDspGraph() [src/dsp/compiler]
GraphIR (Schema v2)  ──►  validateGraphIRForExecution()
  │
  ▼  prepareCausalExecutionPlan() [src/dsp/executor/preparation/preparePlan.ts]
PreparedExecutionPlan (flat integer-indexed TypedArray pools + bytecode instructions)
  │
  ▼  CandlesCausalExecutor.processBlock() [src/dsp/executor/runtime/causalExecutor.ts]
Deterministic Causal Stereo Output (outL, outR) + Diagnostics / Telemetry
```

### Separation of Responsibilities
1. **Contract (`src/dsp/executor/contract/executorTypes.ts`)**: Defines `CausalExecutor`, `ExecutorOptions`, `ExecutorPrepareResult`, `ParameterUpdateResult`, `StateTransferReport`, `ExecutorMemoryStats`, `ExecutorInternalEnergyReport`, and `ExecutorDiagnostics`.
2. **Preparation (`src/dsp/executor/preparation/preparePlan.ts`)**:
   - Validates untrusted `GraphIR` via `validateGraphIRForExecution()`.
   - Translates symbolic IR operation IDs, signal slots, parameter slots, state slots, and buffer slots into dense integer indices (`0..N-1`).
   - Compiles each scheduled `IROperation` into a flat `PreparedInstruction` tagged by standard TypeScript `enum InstructionOpcode` (`IO_INPUT`, `READ_STATE`, `ROUTE_SIGNAL`, `COMPUTE`, `WRITE_STATE`, `IO_OUTPUT`).
   - Pre-allocates contiguous typed arrays (`Float64Array` for signal slots and scalar/filter states, `Float32Array` for circular delay lines, `Float64Array`/`Int32Array` for parameter current/target/smoothing arrays).
   - Enforces optional hard `memoryBudgetBytes` before any audio sample runs.
3. **Runtime (`src/dsp/executor/runtime/causalExecutor.ts`)**:
   - Executes instructions strictly in `plan.instructions` topological order inside `processSample()` / `processBlock()`.
   - Zero dynamic graph traversal, zero object lookups by node/port string, and zero explicit JS allocations inside the steady-state sample loop.
   - Supports optional `diagnosticMode: true` verifying per-sample slot write-before-read, single-write-per-slot, single-smoother-step-per-node, and delay buffer bounds invariants.

---

## 2. M2.2 Release Boundary

In Milestone M2.2, `CandlesCausalExecutor` is qualified exclusively in **headless and offline** environments:
- `src/dsp/analysis/render/offlineRenderer.ts` supports opt-in `temporalSemantics: 'causal_topological_v1'`, while preserving `'legacy_jacobi_1sample'` as the default.
- The live browser `AudioWorklet` (`src/dsp/runtime/reverbKernel.js`) and Analysis Panel UI default remain untouched on `'legacy_jacobi_1sample'` until Milestone M2.3.
- Frozen M1.3.1 legacy golden baselines (`reports/baselines/m1_3_1/`) remain 9/9 `bit_exact` (`maxSampleAbsDiff = 0`).

# Dual-Engine Runtime Architecture — Candles M2.3

Candles M2.3 runs **two explicit, coexisting DSP execution engines** inside a single real-time `AudioWorkletProcessor` and offline analysis pipeline, sharing one normalized graph contract (`DspGraph`) and one mathematical primitive foundation:

1. **`legacy_jacobi_1sample`**: Executes `ReverbDspKernel` (the exact M1.1–M1.3.1 Jacobi 1-sample-per-edge model). Preserved bit-exact (`9/9 bit_exact` against `reports/baselines/m1_3_1/manifest.json`) for backward compatibility with all pre-M2.3 projects and presets.
2. **`causal_topological_v1`**: Executes `CandlesCausalExecutor` over a compiled, verified Graph IR v2 instruction tape. Eliminates implicit 1-sample edge hops, enforces strict causal ordering, rejects zero-delay algebraic feedback cycles, and runs over pre-allocated typed arrays.

---

## Architectural Separation of Threads

```
+-------------------------------------------------------------------+
| Main UI Thread (React + Zustand Store + AudioEngine Controller)   |
|  - Visual canvas edits, Undo/Redo, Inspector, Performance Monitor |
|  - Graph normalization & differential change classification       |
|  - Coalesced hot parameter batching (queueMicrotask)              |
|  - Audio asset cache (audioFile PCM retained across plan swaps)   |
+---------------------+-----------------------------+---------------+
                      |                             |
     Compile Request  |                             | Versioned Protocol v1
     (DspGraph + Opts)|                             | (PREPARE_PLAN,
                      v                             |  UPDATE_PARAMETERS,
+------------------------------------+              |  PANIC, RESET, etc.)
| Dedicated Compiler Web Worker      |              v
| (src/audio/compilerWorker.ts)      |   +------------------------------------+
|  - Off-audio-thread compileDspGraph|   | AudioWorklet Thread                |
|  - Dependency & SCC cycle analysis |   | (src/audio/dualEngineWorklet.ts -> |
|  - Deterministic topological sort  |   |  DualEngineProcessorCore)          |
|  - Graph IR v2 + SHA-256 signatures|   |  - Preflight memory validation     |
+------------------------------------+   |  - Zero hot-path allocation        |
                                         |  - Atomic quantum-boundary swaps   |
+------------------------------------+   |  - ReverbDspKernel (Legacy)        |
| Dedicated Acoustic Analysis Worker |   |  - CandlesCausalExecutor (Causal)  |
| (src/dsp/analysis/render/          |   +------------------------------------+
|  analysisWorker.ts)                |
|  - Independent engine selection    |
|  - Direct Legacy x Causal compare  |
|  - Reproducible v2 snapshots       |
+------------------------------------+
```

---

## Core Architectural Invariants

1. **Zero Silent Fallback**: Selecting `causal_topological_v1` NEVER silently falls back to `legacy_jacobi_1sample` on an algebraic cycle, memory-budget rejection, or compilation error.
2. **Last-Valid-Plan Retention**: When an edit introduces a zero-delay algebraic cycle or exceeds memory limits, the Worklet keeps rendering the last valid active plan without silence, clicks, or dropouts. The UI exposes `REJECTED · ACTIVE≠EDIT` while keeping the user's edited graph intact so they can resolve the cycle manually.
3. **Never Auto-Mutate User Graphs**: Candles never silently inserts 1-sample delays or deletes user edges to break algebraic cycles.
4. **Independent Runtime vs. Analysis Semantics**: The Acoustic Validation Lab has its own explicit execution semantics selector (`legacy_jacobi_1sample` vs `causal_topological_v1` + `conservativeCausality`), decoupled from the live `AudioWorklet` engine so users can analyze either model without disrupting live playback.
5. **Reproducible Single-Source Math**: Both the offline headless renderer (`CandlesCausalExecutor`) and the real-time AudioWorklet core (`DualEngineProcessorCore`) execute the exact same TypeScript executor class, verified `9/9 bit_exact` (`maxSampleAbsDiff = 0`).

---

## Key Source Modules

| Module | Responsibility |
| :--- | :--- |
| `src/audio/AudioEngine.ts` | Main-thread controller, Worker orchestration, coalesced hot params, asset cache, Audible A/B playback |
| `src/audio/compilerWorker.ts` | Dedicated Web Worker running `compileDspGraph` off the main & audio threads |
| `src/audio/dualEngineWorklet.ts` | Minimal `AudioWorkletProcessor` shell bundled by Vite `?worker&url` |
| `src/audio/dualEngineProcessorCore.ts` | Testable pure-TS dual-engine Worklet core (runs identically in Chromium and Node.js tests) |
| `src/audio/protocol.ts` | Versioned (`RUNTIME_PROTOCOL_VERSION = 1`) inbound/outbound message schema & lifecycle types |
| `src/dsp/executor/memory/preflightValidator.ts` | Pre-allocation byte accounting and budget enforcement |
| `src/dsp/executor/runtime/parameterPolicy.ts` | Causality & buffer-resize classification for hot parameter updates |

# Runtime Message Protocol — Candles M2.3

All communication between the main-thread `AudioEngine` controller (`src/audio/AudioEngine.ts`) and the real-time `DualEngineProcessorCore` (`src/audio/dualEngineProcessorCore.ts`) uses an explicit, versioned, discriminated-union message protocol defined in `src/audio/protocol.ts`.

- **Current Schema Version**: `RUNTIME_PROTOCOL_VERSION = 1`
- **Common Envelope Fields**: Every inbound and outbound message carries:
  - `schemaVersion: number`
  - `requestId: number`
  - `graphRevision: number`
  - `planRevision: number`
  - `engineType: TemporalSemantics` (`'legacy_jacobi_1sample' | 'causal_topological_v1'`)

---

## Lifecycle State Machine

```
IDLE -> COMPILING (Compiler Worker) -> PREPARING (Worklet preflight & build)
     -> READY -> TRANSITIONING (Quantum-boundary swap) -> ACTIVE
                                                            |
          (Algebraic cycle / Memory over-budget / Stale)    v
                                                         REJECTED (active plan preserved!)
```

States (`RuntimeEngineState`):
- `IDLE`: No audio plan active yet.
- `COMPILING`: Main thread dispatched `COMPILE_GRAPH` to `compilerWorker.ts`.
- `PREPARING`: Worklet received `PREPARE_PLAN` and is running preflight validation + executor instantiation.
- `READY`: Candidate plan prepared and queued for next render quantum boundary.
- `TRANSITIONING`: Atomic swap or crossfade in progress across quantum boundary.
- `ACTIVE`: Active engine (`activeEngine`) matches `selectedEngine` and `activeGraphRevision === editingGraphRevision`.
- `REJECTED`: Latest edit failed compilation or Worklet preparation; last valid active plan remains running uninterrupted (`activeDiffersFromEditing = true`).
- `ERROR`: Fatal failure with no prior active plan to retain.

---

## Inbound Messages (Main Thread -> Worklet)

| Message Type | Purpose |
| :--- | :--- |
| `PREPARE_PLAN` | Supplies either `legacyGraph: DspGraph` (`legacy_jacobi_1sample`) or compiled `ir: GraphIR` (`causal_topological_v1`) with `PreparePlanOptions` (`transitionStrategy`, `preserveState`, `resetState`, `memoryBudgetBytes`, `diagnosticLevel`, `autoActivate`). |
| `ACTIVATE_PLAN` | Explicitly activates a previously prepared `planRevision` when `autoActivate: false` was used. |
| `UPDATE_PARAMETERS` | Applies coalesced hot parameter updates (`updates: Array<{ nodeId, paramName, value }>`) on Causal or `legacyGraph` on Legacy, carrying `sentAtMs` for apply latency telemetry. |
| `SET_ENGINE_MODE` | Explicit engine switch notification. |
| `SET_DIAGNOSTIC_LEVEL` | Switches Worklet telemetry level (`'off' | 'normal' | 'diagnostic'`). |
| `SET_AUDIO_ASSET` | Uploads decoded `Float32Array` PCM channels for an `audioFile` node. |
| `PLAY_AUDIO_ASSET` | Controls playback (`playing`, `resetPtr`) for an `audioFile` node. |
| `REMOVE_AUDIO_ASSET` | Releases cached PCM asset when an `audioFile` node is deleted. |
| `RESET` | Resets active engine internal delay/filter state cleanly without discarding plan. |
| `PANIC` | Immediately silences output and resets active state buffers (zero residual tail). |
| `REQUEST_DIAGNOSTICS` | Requests an immediate `DIAGNOSTICS` snapshot from the Worklet. |

---

## Outbound Messages (Worklet -> Main Thread)

| Message Type | Purpose |
| :--- | :--- |
| `PLAN_READY` | Confirms candidate `planRevision` passed preflight validation & preparation (`prepareTimeMs`, `compilationSignature`, `scheduleSignature`). |
| `PLAN_ACTIVATED` | Emitted at the quantum boundary when a candidate plan becomes active (`actualTransitionStrategy`, `stateTransfer: StateTransferReport`). |
| `PLAN_REJECTED` | Emitted on unsupported `schemaVersion`, stale `planRevision` (`stale: true`), missing IR, sample-rate mismatch, or preflight memory budget violation (`activePlanPreserved: true`). |
| `PARAMETERS_REJECTED` | Emitted when a hot parameter update crosses a causality boundary (`requiresRecompile: true`) or exceeds pre-allocated delay capacity (`requiresBufferResize: true`), prompting off-audio-thread recompile. |
| `ENGINE_CHANGED` | Reports active engine transitions. |
| `DIAGNOSTICS` | Returns `WorkletDiagnosticsPayload` (`performance`, active plan metadata, memory usage, fault count, buffer-limit events). |
| `PEAK` | Periodic audio peak meter levels (`l`, `r`) plus throttled `WorkletPerformanceSnapshot`. |
| `VISUALIZER` | Oscilloscope / spectrum tap buffers for UI visualizer nodes. |
| `LATENCY_RESULT` | Measured round-trip impulse latency for `latency` probe nodes. |
| `FAULT` | Non-finite or runtime fault notification. |
| `BUFFER_LIMIT_WARNING` | Notification when modulated delay hits ring-buffer headroom limits. |

---

## Protocol Integrity Verification (`tests/integration/workletProtocolAndSwap.test.ts` — 4/4 PASS)

- Unsupported `schemaVersion` (e.g., `999`) rejected with `UNSUPPORTED_SCHEMA_VERSION` without disturbing active audio.
- Out-of-order stale `planRevision` rejected with `STALE_PLAN_REVISION` (`stale: true`) without overwriting newer active plans.
- `PANIC` produces immediate exact silence (`maxAbs === 0`) on the very next quantum.

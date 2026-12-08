# DSP State Lifecycle & Bypass Semantics

## 1. Explicit Node State Lifecycle

Every active `DspNode` in `ReverbDspKernel` owns a typed state record keyed by `node.id` storing its identity and compatibility metadata:
- `nodeId`: string
- `nodeType`: `DspNodeType`
- `sampleRate`: number
- `bufferCapacity`: number (samples per channel, `0` for stateless/IIR nodes)
- `outputCount`: number (`1`, `4`, or `8`)

On every runtime synchronization, the kernel applies deterministic lifecycle transitions tracked via `kernel.lifecycleStats` (`created`, `reused`, `reinitialized`, `destroyed`, `audioFilesCleaned`, `paramUpdates`, `graphRebuilds`):

| Trigger | Action | Internal Memory / Reverb Tail |
|---|---|---|
| **Visual edit** (drag, select, zoom, auto-arrange) | No message sent to worklet | **100% untouched** |
| **Parametric edit** (`UPDATE_PARAMS`) | Updates `rtNode.params` & recompiles matrix/math fields in place | **100% preserved** (smooth reverb tail continuation) |
| **Compatible structural edit** (`SET_GRAPH`, `resetState: false`) | Existing nodes with matching `(nodeType, sampleRate, outputCount)` are **reused**; newly added nodes are **created**; removed nodes are **destroyed** (and matching `audioFiles[id]` entries deleted) | **Preserved** on unchanged nodes; zero orphaned leaks |
| **Incompatible replacement** (same `id`, different `nodeType`, `sampleRate`, or `outputCount`) | Old state discarded; fresh state allocated (`reinitialized++`) | **Cleanly zero-initialized** (prevents stale buffer/filter corruption) |
| **Preset load / Explicit reset** (`SET_GRAPH`, `resetState: true`) | All states replaced with freshly zeroed states; `PresetsPanel` calls `audioEngine.requestStateResetOnNextSync()` before loading a preset | **Cleanly cleared** (prevents residual tails bleeding across presets sharing IDs like `c1`, `d1`, `ap1`) |
| **Sample rate change** | Reallocates all delay buffers to match new `sampleRate` (`reinitialized++`) | **Cleanly zero-initialized** |

### Empirical Lifecycle Verification (`reports/m1_1_validation_report.json`)
Measured sequence (`3-node graph -> param update -> add 4th node -> remove 4th node -> preset reset`):
- `createdInitial`: `3`
- `paramUpdateCalls`: `1`
- `reusedOnTopologicalAdd`: `3`
- `destroyedOnNodeRemoval`: `1`
- `reinitializedOnReset`: `3`
- `liveStateEntriesFinal`: `3`

---

## 2. Category-Aware Bypass Semantics

Bypass is explicit (`node.bypassed: boolean`) and handled per primitive category in `ReverbDspKernel.processBlock()` (and mirrored in `PRIMITIVE_SPECS[type].bypassPolicy`):

| Category | Primitives | Bypass Output Behavior | Internal State Policy |
|---|---|---|---|
| **I/O & File Source** (`none`) | `audioIn`, `audioOut`, `audioFile` | Not bypassable (ignored if set) | Active |
| **Single-Path Processors** (`passthrough`) | `delay`, `modDelay`, `allpass`, `comb`, `multitap`, `pitchShift`, `lpf`, `hpf`, `damping`, `biquad`, `clamp`, `stereoWidth`, `panner`, `chorus`, `tremolo`, `phaser`, `oscilloscope`, `spectrum`, `latency` | Direct stereo passthrough: `outL = inL`, `outR = inR` | **`freeze`**: delay pointers, filter memories (`z1`, `x1..y2`), LFO/chorus/phaser phases do **not** advance while bypassed |
| **Matrices** (`passthrough-multi`) | `fdn4`, `fdn8` | 1:1 channel-wise passthrough: `out-i = in-i` for `i = 1..N` (no cross-mixing, unity gain) | Stateless (`none`) |
| **Multi-Input Mixer** (`sum-passthrough`) | `mixer` | Unity-gain sum of all connected inputs `in-1..in-4` (ignores individual/master gains) | Stateless (`none`) |
| **Generators & Control** (`silence`) | `lfo`, `knob`, `math`, `envelope` | Emits `0.0` on L and R | **`freeze`** for stateful (`lfo` phase, `envelope` follower); `none` for stateless |

### Causality Interaction with Bypass
Bypassing a causal delay node (`delay`, `modDelay`, `comb`, `multitap`) converts it into a **zero-delay direct feedthrough** passthrough. `nodeBreaksAlgebraicCycle()` explicitly returns `false` when `bypassed === true`, so `analyzeDspCycles()` immediately warns the user that bypassing a delay inside a feedback loop creates an algebraic zero-delay cycle.

---

## 3. Numerical Fault Protection & Recovery

Inside the per-sample loop, `ReverbDspKernel` enforces minimal numerical protection without masking genuine signal dynamics:
- Every primitive validates non-finite (`NaN` / `±Infinity`) outputs before storing into `state.outL` / `state.outR` (or `state.outs[i]`).
- On detecting a non-finite value, the kernel:
  1. Clamps the output sample to `0.0`,
  2. Resets the offending node's internal state to prevent perpetual `NaN` propagation in feedback loops, and
  3. Emits a structured `RUNTIME_FAULT` diagnostic (`code: 'NON_FINITE_OUTPUT'`, `nodeId`, `sampleIndex`) recorded in `kernel.faults` and forwarded to `AudioEngine`.
- Division-by-zero guards protect `biquad` (`Q >= 0.001`, `a0 != 0`), `clamp` (`threshold >= 1e-4`), `envelope` (`attack/release >= 0.1 ms`), `pitchShift` (`windowMs >= 1 ms`), and the safe `math` expression evaluator (`/` and `%` by `0` safely evaluate to `0`).

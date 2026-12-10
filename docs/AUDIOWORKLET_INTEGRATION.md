# AudioWorklet Integration & Bundling — Candles M2.3

## Reproducible Bundling Without `eval` or `SharedArrayBuffer`

Legacy pre-M2.3 versions injected an inline JavaScript string (`workletCode`) via `Blob` URLs. Milestone M2.3 replaces that mechanism with a genuine TypeScript `AudioWorkletProcessor` entrypoint (`src/audio/dualEngineWorklet.ts`) imported via Vite's `?worker&url` asset pipeline:

```ts
import dualEngineWorkletUrl from './dualEngineWorklet?worker&url';
await this.ctx.audioWorklet.addModule(dualEngineWorkletUrl);
```

### Build Artifacts Verified (`npm run build` — Vite 6.4.6)

| Bundle | Size | Purpose |
| :--- | ---: | :--- |
| `dist/assets/dualEngineWorklet-*.js` | 224.78 kB | Self-contained ES module AudioWorklet bundling `DualEngineProcessorCore`, `ReverbDspKernel`, and `CandlesCausalExecutor` |
| `dist/assets/compilerWorker-*.js` | 122.88 kB | Off-audio-thread Graph IR v2 Compiler Web Worker |
| `dist/assets/analysisWorker-*.js` | 390.59 kB | Offline Acoustic Validation Lab Web Worker |
| `dist/assets/index-*.js` | 1,498.60 kB | Main UI application bundle |

### Properties
- **Zero `eval` / `new Function`**: Strict CSP-friendly static ES modules.
- **Zero `SharedArrayBuffer` requirement**: Runs on standard static hosts (including GitHub Pages without COOP/COEP headers).
- **Dual Base-Path Compatibility**: Verified in real headless Chromium on both `/` and `/candles/` with `0` failed requests (`404`/`5xx`), `0` console errors, and `0` page errors (`reports/m1_3_1_browser_verification.json`).
- **Node.js / `tsx` Compatibility**: `src/audio/dualEngineWorklet.ts` guards `AudioWorkletProcessor` / `registerProcessor` behind a runtime check and provides a fallback default export so Node.js test suites importing `AudioEngine.ts` run cleanly without Vite's virtual query plugin.

---

## Real-Time Safety Inside `process()`

Inside `DualEngineProcessorCore.processQuantum()`:
1. **Atomic Quantum-Boundary Swap**: Any queued `PREPARE_PLAN` / `ACTIVATE_PLAN` transition commits strictly at the start of a 128-sample render quantum (`commitQueuedSwapAtQuantumBoundary()`), never mid-quantum.
2. **Non-Allocating Hot Path**:
   - Scratch arrays (`inL`, `inR`, `outL`, `outR`, crossfade scratch `xfadeL`, `xfadeR`) are pre-allocated once on construction and reused on every quantum.
   - `CandlesCausalExecutor` runs with `allowSynchronousResize: false`. Delay parameter changes exceeding allocated ring-buffer capacity are rejected with `PARAMETERS_REJECTED` (`requiresBufferResize: true`), triggering an off-audio-thread recompile and atomic state-preserving swap.
3. **Fault Containment**: Any non-finite sample (`NaN`/`Infinity`) detected in the output quantum triggers fault reporting (`FAULT`) and safety muting rather than propagating unguarded garbage to speakers.
4. **Honest Clock Reporting**: `getNowMs()` probes `globalThis.performance?.now`. In Chromium builds where `AudioWorkletGlobalScope` does not expose `performance.now()`, `clockAvailable` is reported honestly as `false` and `avgQuantumDurationMs` / `maxQuantumDurationMs` / `quantumBudgetFraction` are `null` — never fabricated CPU percentages.

---

## Audio Asset Lifecycle (`audioFile` Nodes)

1. Main-thread `AudioEngine` retains decoded PCM buffers (`Float32Array` left/right + sample rate + play state) in `cachedAudioAssets`.
2. When `PREPARE_PLAN` or an engine switch (`legacy_jacobi_1sample` <-> `causal_topological_v1`) executes, `DualEngineProcessorCore` automatically re-attaches retained `audioAssets` to the newly activated engine/executor without re-transferring PCM over `MessagePort`.
3. Under compatible causal state transfers, playback cursor position (`readIndex`) and playing state survive structural edits (`tests/integration/stateTransfer.test.ts`, `tests/integration/workletProtocolAndSwap.test.ts`).

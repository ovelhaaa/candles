# Candles — M1.1: DSP Runtime Foundation, Graph Contract & Regression Infrastructure

## 1. Executive Summary

Milestone **M1.1** establishes a deterministic, contract-driven, and testable DSP runtime foundation for **Candles** without altering its visual editor, preset library, macro system, or creative workflow.

The key architectural shift is the introduction of a single, framework-independent DSP layer (`src/dsp/`) shared identically by:
1. The real-time browser `AudioWorklet` (`src/audio/workletCode.ts` via `createDspKernelModule`),
2. The offline impulse-response analyzer (`AudioEngine.analyzeIR`), and
3. The headless Node.js regression and benchmark suite (`tests/` and `scripts/generate-m1-1-report.ts`).

All **29/29** automated tests pass, all **9/9** built-in presets and **4/4** factory macros normalize with zero errors and produce finite, non-zero outputs across **44.1 kHz, 48 kHz, and 96 kHz**, and all **8/8** stereo routing cases and **5/5** matrix test suites pass numerical verification.

> **Environment Note (Git)**: The sandbox workspace (`/app/applet`) does not contain a `.git` repository (`git rev-parse HEAD` is unavailable). Therefore, no git branch, commit, or PR was created locally; all code, CI workflow, validation report, and documentation artifacts are written directly in the workspace ready to be committed to a dedicated `m1.1-dsp-runtime-foundation` branch.

---

## 2. Initial Inspection & Baseline Verification

Before modifying any source file:
- `npm run lint` (`tsc --noEmit`): **PASS** (exit 0)
- `npm run build` (`vite build`): **PASS** (exit 0)
- Inspected `src/audio/AudioEngine.ts`, `src/audio/workletCode.ts`, `src/config/nodeTypes.ts`, `src/config/presets.ts`, `src/config/factoryMacros.ts`, `src/utils/graphValidation.ts`, `src/utils/macroUtils.ts`, `src/utils/cppGenerator.ts`, `src/utils/exportCpp.ts`, `src/store.ts`, and editor components (`TopBar.tsx`, `PropertiesPanel.tsx`, `AnalysisPanel.tsx`, `CycleWarnings.tsx`, `PresetsPanel.tsx`, `AddNodeSheet.tsx`, `Graph.tsx`).

### Confirmed Bugs Found in Pre-M1.1 Codebase

| # | Bug Confirmed | Root Cause | M1.1 Resolution |
|---|---|---|---|
| 1 | **Metadata stripped between editor and runtime** | `AudioEngine.updateGraph()` and `analyzeIR()` stripped `inputs`, `outputs`, `bypassed`, `sourceChannel`, and `targetChannel` before `postMessage`. | Replaced with canonical `DspGraph` serialization via `normalizeDspGraph()` and `syncVisualGraph()`. |
| 2 | **2-input processors (`lpf`, `hpf`, `biquad`, `damping`, `clamp`, `panner`) silently dropped audio** | Because `node.data.inputs` was omitted, the worklet assumed `numInputs = 1` and read `ports['in']` instead of `ports['in-1']`. In **Tape Echo**, the entire wet feedback path (`mix -> lpf -> modDelay -> clamp`) was silent. | Canonical port resolution (`src/dsp/contract/ports.ts`) + explicit `primaryInputKey` in `ReverbDspKernel`; verified by dedicated Tape Echo & 2-input regression tests. |
| 3 | **Broken default handle fallback** | `AudioEngine.ts` defaulted missing handles to `'out-both'` / `'in-both'`, causing `parseInt('both') - 1 = NaN` in multi-output routing. | Centralized `resolvePort()` maps canonical ports and migrates legacy `'in-both'` / `'out-both'` cleanly with `INFO` diagnostics. |
| 4 | **Schroeder `allpass` non-unity energy / DC boost bug** | Legacy `workletCode.ts` computed `y = -g * x + delayed` instead of canonical `v = x + g * delayed; y = -g * v + delayed`, giving non-flat response (DC gain `2.633x` and energy `2.45` at `g=0.7` instead of `1.0`). Caught by M1.1 headless primitive energy test. | Fixed to canonical unity-magnitude Schroeder all-pass `H(z) = (-g + z^-D) / (1 - g z^-D)`; verified `sum(h^2) ≈ 1.0` across 44.1/48/96 kHz. |
| 5 | **Preset parameter & port mismatches** | `chorus` used obsolete `baseDelay`/`modDepth`/`modRate`; `early-reflections-diffusion` connected `'in'` to 2-input `damping`; `giant-space-fdn8` connected `'in'` to 2-input `clamp`; `shimmer-reverb` connected `'in-1'` to 1-input `pitchShift`. | Fixed all 4 presets in `src/config/presets.ts` AND added backward-compatible legacy migration (`LEGACY_PARAM_MIGRATED`, `LEGACY_PARAM_IGNORED`, `LEGACY_PORT_MIGRATED`) for user-saved patches. |
| 6 | **State lifecycle leaks & corruption** | `initNodes()` only created missing states, never destroyed removed node states or `audioFiles`, reused incompatible states on node type replacement, ignored sample rate changes, and leaked reverb tails across preset switches sharing IDs (`d1`, `c1`, `ap1`). | Implemented explicit lifecycle in `ReverbDspKernel` (create, reuse, `UPDATE_PARAMS`, reinit on type/SR/outputCount mismatch, orphan GC, `audioFiles` GC, `resetState` on preset load). |
| 7 | **Visual edits triggered full runtime rebuilds** | `TopBar.tsx` rebuilt & posted the entire graph on every React Flow `nodes`/`edges` change (dragging, selection, auto-arrange). | Introduced `classifyGraphChange()` (`visual` vs `parametric` vs `structural`): visual edits do nothing; param edits use lightweight `UPDATE_PARAMS`; structural edits send `SET_GRAPH`. |
| 8 | **Arbitrary JS execution in `math` node** | `workletCode.ts` executed user strings via `new Function('a','b','c','d', ...)` inside the AudioWorklet. | Replaced with sandboxed recursive-descent AST parser & evaluator (`src/dsp/math/safeExpression.ts` & mirrored inside `reverbKernel.js`) with strict length/node/depth bounds. |
| 9 | **Hadamard matrix string coercion in UI** | `PropertiesPanel.tsx` wrote `Number((h[i]?.[j] || 0) * norm).toFixed(3)`, returning strings instead of numbers. | Fixed to `Number(((h[i]?.[j] || 0) * norm).toFixed(3))`. |
| 10 | **Unbounded macro expansion & wrong port count** | `flattenGraph()` looped infinitely on recursive macros; `AnalysisPanel` did not pass `macros`; `AddNodeSheet` counted duplicate `inPorts` entries instead of unique port IDs. | Implemented cycle-safe `expandMacrosSafe()` (`MACRO_RECURSION`, `MACRO_NOT_FOUND`), passed `macros` into `analyzeIR()`, and fixed unique port counting in `AddNodeSheet.tsx`. |
| 11 | **Causality vs stability conflation** | `graphValidation.ts` treated `allpass` (which has instantaneous `-g*x` feedthrough), `pitchShift`, and bypassed delays as algebraic cycle breakers, and labeled causal loops "Valid feedback loop". | Updated `analyzeDspCycles()` and `CycleWarnings.tsx` to check `nodeBreaksAlgebraicCycle()` (causal delay AND no direct feedthrough AND not bypassed) and clarify causality vs gain stability. |

---

## 3. DSP Primitive Inventory & Coverage Table (29 Primitives)

Zero new node types were added in M1.1. The authoritative registry lives in `src/dsp/contract/primitives.ts`.

| # | Primitive ID | Category | Inputs (Base) | Outputs | Channels | Parameters & Units | Internal State | Delay Buffer / Ch | Direct Feedthrough | Causal Delay | CV Mod | Runtime | C++ Export |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `audioIn` | `io` | 0 | 1 (`out`) | Stereo | — | `outL, outR` | 0 s | Yes | No | No | Implemented | Partial |
| 2 | `audioOut` | `io` | 1 (`in`) | 0 | Stereo | `gain` (lin), `limiter` (0\|1) | `outL, outR` | 0 s | Yes | No | Yes | Implemented | Partial |
| 3 | `audioFile` | `source` | 0 | 1 (`out`) | Stereo | — | `outL, outR, audioFile(L,R,ptr,playing)` | File len | No | No | No | Implemented | Unsupported |
| 4 | `knob` | `control` | 0 | 1 (`out`) | Mono (L=R) | `value` (0..1), `minVal`, `maxVal` | `outL, outR` | 0 s | No | No | Yes | Implemented | Unsupported |
| 5 | `math` | `control` | 4 (`in-1..4`) | 1 (`out`) | Mono (L=R) | `expression` (safe math AST) | `outL, outR, compiledExpr` | 0 s | Yes | No | Yes | Implemented | Unsupported |
| 6 | `lfo` | `source` | 0 | 1 (`out`) | Mono (L=R) | `rate` (Hz), `depth` (lin) | `outL, outR, phase` | 0 s | No | No | Yes | Implemented | Partial |
| 7 | `delay` | `delay` | 2 (`in-1`, `in-2`) | 1 (`out`) | Stereo | `delayMs` (ms), `feedback` (lin) | `outL, outR, bufferL, bufferR, ptr` | 2.0 s | No | Yes | Yes | Implemented | Divergent |
| 8 | `modDelay` | `delay` | 2 (`in-1`, `in-2`) | 1 (`out`) | Stereo | `delayMs` (ms), `feedback` (lin) | `outL, outR, bufferL, bufferR, ptr` | 2.0 s | No | Yes | Yes | Implemented | Divergent |
| 9 | `allpass` | `delay` | 2 (`in-1`, `in-2`) | 1 (`out`) | Stereo | `delayMs` (ms), `gain` (lin) | `outL, outR, bufferL, bufferR, ptr` | 2.0 s | `g != 0` | `g == 0` | Yes | Implemented | Divergent |
| 10 | `comb` | `delay` | 2 (`in-1`, `in-2`) | 1 (`out`) | Stereo | `delayMs` (ms), `feedback` (lin), `damping` (0..1) | `outL, outR, bufferL, bufferR, ptr, lastOutL, lastOutR` | 2.0 s | No | Yes | Yes | Implemented | Divergent |
| 11 | `multitap` | `delay` | 1 (`in`) | 1 (`out`) | Stereo | `t1..t4` (ms), `g1..g4` (lin) | `outL, outR, bufferL, bufferR, ptr` | 2.0 s | Any `t_i <= 0` & `g_i != 0` | All active `t_i > 0` | Yes | Implemented | Unsupported |
| 12 | `pitchShift` | `modulation` | 1 (`in`) | 1 (`out`) | Stereo | `semitones` (st), `windowMs` (ms), `mix` (0..1) | `outL, outR, bufferL, bufferR, ptr, phase` | 2.0 s | Yes | No | Yes | Implemented | Partial |
| 13 | `lpf` | `filter` | 2 (`in-1`, `in-2`) | 1 (`out`) | Stereo | `cutoff` (Hz) | `outL, outR, z1L, z1R` | 0 s | Yes | No | Yes | Implemented | Divergent |
| 14 | `hpf` | `filter` | 2 (`in-1`, `in-2`) | 1 (`out`) | Stereo | `cutoff` (Hz) | `outL, outR, z1L, z1R, lastXL, lastXR` | 0 s | Yes | No | Yes | Implemented | Divergent |
| 15 | `damping` | `filter` | 2 (`in-1`, `in-2`) | 1 (`out`) | Stereo | `cutoff` (Hz), `filterType` (0\|1) | `outL, outR, z1L, z1R, lastXL, lastXR` | 0 s | Yes | No | Yes | Implemented | Unsupported |
| 16 | `biquad` | `filter` | 2 (`in-1`, `in-2`) | 1 (`out`) | Stereo | `filterType` (0..6), `freq` (Hz), `q` (Q), `gain` (dB) | `outL, outR, x1L..y2R` | 0 s | Yes | No | Yes | Implemented | Divergent |
| 17 | `fdn4` | `matrix` | 4 (`in-1..4`) | 4 (`out-1..4`) | Stereo | `decay` (lin), `matrix` (4x4) | `outL, outR, outs[4]` | 0 s | Yes | No | Yes | Implemented | Divergent |
| 18 | `fdn8` | `matrix` | 8 (`in-1..8`) | 8 (`out-1..8`) | Stereo | `decay` (lin), `matrix` (8x8) | `outL, outR, outs[8]` | 0 s | Yes | No | Yes | Implemented | Unsupported |
| 19 | `mixer` | `mixer` | 4 (`in-1..4`) | 1 (`out`) | Stereo | `gain1..gain4` (lin), `masterGain` (lin) | `outL, outR` | 0 s | Yes | No | Yes | Implemented | Partial |
| 20 | `clamp` | `dynamics` | 2 (`in-1`, `in-2`) | 1 (`out`) | Stereo | `mode` (0\|1\|2), `threshold` (lin), `drive` (lin) | `outL, outR, env` | 0 s | Yes | No | Yes | Implemented | Divergent |
| 21 | `envelope` | `control` | 1 (`in`) | 1 (`out`) | Stereo->Mono | `attack` (ms), `release` (ms) | `outL, outR, env` | 0 s | Yes | No | Yes | Implemented | Unsupported |
| 22 | `stereoWidth` | `spatial` | 1 (`in`) | 1 (`out`) | Stereo | `width` (lin) | `outL, outR` | 0 s | Yes | No | Yes | Implemented | Unsupported |
| 23 | `panner` | `spatial` | 2 (`in-1`, `in-2`) | 1 (`out`) | Stereo | `pan` (-1..1) | `outL, outR` | 0 s | Yes | No | Yes | Implemented | Unsupported |
| 24 | `chorus` | `modulation` | 1 (`in`) | 1 (`out`) | Stereo | `rate` (Hz), `depth` (ms), `mix` (0..1) | `outL, outR, bufferL, bufferR, ptr, phase1..3` | 1.0 s | `mix < 1` | `mix >= 1` | Yes | Implemented | Unsupported |
| 25 | `tremolo` | `modulation` | 1 (`in`) | 1 (`out`) | Stereo | `rate` (Hz), `depth` (0..1), `stereoPhase` (deg) | `outL, outR, phase` | 0 s | Yes | No | Yes | Implemented | Unsupported |
| 26 | `phaser` | `modulation` | 1 (`in`) | 1 (`out`) | Stereo | `rate` (Hz), `depth` (0..1), `feedback` (lin), `mix` (0..1) | `outL, outR, phase, z1L[8], z1R[8]` | 0 s | Yes | No | Yes | Implemented | Unsupported |
| 27 | `oscilloscope` | `analyzer` | 1 (`in`) | 1 (`out`) | Stereo | — | `outL, outR, vizBuffer[1024], vizPtr, lastPostTime` | 0 s | Yes | No | No | Implemented | Unsupported |
| 28 | `spectrum` | `analyzer` | 1 (`in`) | 1 (`out`) | Stereo | — | `outL, outR, vizBuffer[1024], vizPtr, lastPostTime` | 0 s | Yes | No | No | Implemented | Unsupported |
| 29 | `latency` | `analyzer` | 1 (`in`) | 1 (`out`) | Stereo | — | `outL, outR, pingTriggered, pingActive, pingTimer` | 0 s | Yes | No | No | Implemented | Partial |

> All scalar parameters with `cvModulatable: true` also accept dynamic CV routing via `param-<name>` ports.

---

## 4. Audit of C++ Exporters (`cppGenerator.ts` & `exportCpp.ts`)

Per M1.1 scope, the C++ exporters were **audited, not rewritten**, and updated with explicit experimental disclaimers in generated file headers.

### Confirmed Divergences Between Runtime & C++ Exporters
1. **Mono vs Stereo**: `cppGenerator.ts` emits mono `process(float in)` skeletons; the runtime is fully stereo (`L`/`R`) with explicit channel routing (`both`, `l`, `r`, `mono_sum`).
2. **Primitive Coverage**: Only a subset of primitives (`delay`, `modDelay`, `allpass`, `comb`, `lpf`, `hpf`, `biquad`, `fdn4`, `mixer`, `clamp`, `lfo`, `pitchShift`, `audioIn`, `audioOut`, `latency`) have partial or divergent codegen; 14+ primitives (including `fdn8`, `multitap`, `damping`, `chorus`, `tremolo`, `phaser`, `stereoWidth`, `panner`, `envelope`, `knob`, `math`, `audioFile`, `oscilloscope`, `spectrum`) are unsupported.
3. **Interpolation & Formulas**: `cppGenerator.ts` uses nearest/linear delay reads and simplified filter approximations rather than the runtime's cubic Hermite interpolation (`readCubic`), canonical Schroeder all-pass equation, or RBJ biquad equations.
4. **Routing & Bypass**: Stereo channel routing, `bypassed` flags, CV `param-*` modulation ports, and macro flattening semantics are not faithfully reflected in generated C++.
5. **Execution Order**: `cppGenerator.ts` emits sequential node iteration without the runtime's double-buffered Jacobi staging or a topological causal compiler.

Both `src/utils/cppGenerator.ts` and `src/utils/exportCpp.ts` now embed a prominent `EXPERIMENTAL / LEGACY` banner warning users that exported C++ is a structural starting scaffold and is **not** bit-equivalent to the browser runtime.

---

## 5. Efficiency & Memory Diagnostic

### Allocation Cleanup Completed in M1.1
- **Eliminated per-sample heap allocations**: Previously, `workletCode.ts` recreated `nodeInputs` objects and nested `{ L, R }` port maps inside the per-sample loop (128+ allocations per node per block = ~48,000+ garbage objects/sec per node!).
- `ReverbDspKernel` now pre-allocates `nodeInputBuffers`, `allInputPorts`, and `compiledEdges` once per structural graph update (`setGraph`), zeroing pre-allocated `{ L, R }` accumulators in place per sample.

### Measured Memory & CPU Footprint (48 kHz, Block Size 128, 1.0 s Audio, Block Budget = 2,666.67 µs)

Source: `reports/m1_1_validation_report.json` (Node.js v22.23.5, Linux x64, 4 CPUs):

| Preset | Nodes | Edges | Buffer Memory (MB) | Offline Render (ms) | Time / Block (µs) | Real-Time Factor (48 kHz) | Real-Time Factor (96 kHz) |
|---|---:|---:|---:|---:|---:|---:|---:|
| Simple Echo | 4 | 4 | 0.732 | 144.42 | 385.11 | 6.92x | 3.42x |
| Simple Chorus | 5 | 5 | 0.732 | 160.58 | 428.21 | 6.23x | 3.01x |
| Tape Echo | 8 | 9 | 0.732 | 321.25 | 856.66 | 3.11x | 1.54x |
| Shimmer Echo | 6 | 7 | 1.465 | 284.83 | 759.54 | 3.51x | 1.86x |
| Early Reflections & Diffusion | 7 | 7 | 2.197 | 265.55 | 708.14 | 3.77x | 1.98x |
| 4x4 FDN Reverb | 9 | 17 | 2.930 | 419.53 | 1118.75 | 2.38x | 1.15x |
| Shimmer Reverb | 9 | 16 | 2.930 | 500.09 | 1333.58 | 2.00x | 1.07x |
| Schroeder Reverb | 8 | 10 | 3.662 | 268.00 | 714.67 | 3.73x | 1.77x |
| Giant Space (FDN-8) | 15 | 32 | 5.859 | 834.86 | 2226.31 | 1.20x | **0.59x** |

### Key Bottlenecks Identified for Future Milestones
1. **Conservative Delay Buffer Over-Allocation**: `allpass` (max 100 ms) and `comb` (max 200 ms) currently allocate `2.0 s * 2 channels * Float32` = `768 KB` each at 48 kHz (`1.536 MB` at 96 kHz). `Giant Space (FDN-8)` allocates **5.86 MB** at 48 kHz (**12.29 MB** at 96 kHz). Tightening buffer sizing to per-primitive max delay (`allpass` 0.15 s, `comb` 0.25 s, etc.) will cut memory by 60–80%.
2. **Per-Sample Interpreted Dispatch**: At 96 kHz, `Giant Space (FDN-8)` reaches `2254.86 µs/block` against a `1333.33 µs` real-time budget (`0.59x` RTF) in Node/V8 due to per-sample `if/else` node dispatch and `getCV()` lookups across 15 nodes and 32 edges.
3. **Biquad Coefficient Recomputation**: `biquad` recomputes trig (`sin`/`cos`) every sample even when unmodulated.

---

## 6. Recommendations for M1.2 & M2

- **M1.2 (Runtime Efficiency & Acoustic Metrics)**:
  - Cache unmodulated filter coefficients (`biquad`, `lpf`, `hpf`, `damping`) on parameter updates instead of recomputing per sample.
  - Size circular buffers to each primitive's true max delay + modulation headroom (and use power-of-two bitmasking instead of `%` modulo).
  - Add block-rate processing paths for acyclic subgraphs and quantitative acoustic metrics (RT60, EDT, echo density, spectral flatness).
- **M2 (Causal Graph Compiler & Scheduler)**:
  - Replace legacy 1-sample-per-hop Jacobi execution with a topological DAG + Tarjan SCC causal compiler (`z^-1` delay insertion only at explicit feedback cut edges), eliminating unintentional hop misalignment on parallel paths while preserving deterministic feedback behavior.
  - Unify C++ / WASM code generation directly from the compiled IR produced by the M2 Graph Compiler.

# CANDLES — Shared DSP Primitives Architecture

**Milestone:** M2.2  
**Location:** `src/dsp/primitives/`  
**Design Rule:** Pure TypeScript mathematical primitives shared across compiler validation and causal executor runtime, without modifying legacy `src/dsp/runtime/reverbKernel.js`.

---

## 1. Module Inventory (`src/dsp/primitives/`)

| Module | Responsibility | Shared Consumers |
|---|---|---|
| `numericalPolicy.ts` | Single source of truth for `DspPrecisionPolicy`, denormal flush threshold (`1e-24`), overflow ceiling (`1e6`), smoother coefficients (`computeSmoothingCoeff`), and per-primitive parameter smoothing time constants (`SMOOTHING_MS_BY_NODE_TYPE`, e.g., `fdn4.decay = 8 ms`). | Compiler (`lowerGraph.ts`), Executor (`preparePlan.ts`, `causalExecutor.ts`) |
| `safeMathExpr.ts` | Recursive-descent tokenizer, parser, AST validator (`validateSafeMathAst`), and zero-`eval` AST evaluator supporting `a, b, c, d`, arithmetic, unary operators, and bounded math functions (`sin`, `cos`, `tanh`, `abs`, `min`, `max`, `clamp`, `sqrt`, `pow`, `exp`, `log`). | Compiler (`lowerGraph.ts`, `validateGraphIR.ts`), Executor (`causalExecutor.ts`) |
| `interpolation.ts` | Linear and 4-point Hermite cubic fractional delay-line readers (`readDelayLinear`, `readDelayCubic`) with strict wrap-safe integer indexing over `Float32Array` circular buffers. | Executor (`causalExecutor.ts`: `delay`, `modDelay`, `comb`, `allpass`, `multitap`, `chorus`, `pitchShift`, `fdn4`, `fdn8`) |
| `matrices.ts` | Exact matrix classification (`classifyMatrix`: `zero`, `identity`, `permutation`, `hadamard4`, `householder8`, `generic` with zero loose-tolerance aliasing on `1e-7` perturbations) and exact Float64 matrix-vector multiplication (`applyMatrix4`, `applyMatrix8`) with fast paths for mathematically exact special matrices. | Compiler (`lowerGraph.ts`, `validateGraphIR.ts`), Executor (`preparePlan.ts`, `causalExecutor.ts`) |
| `filters.ts` | Analytical 1-pole RC LPF/HPF (`computeOnePoleLpfAlpha`, `computeOnePoleHpfAlpha`), Audio EQ Cookbook RBJ biquad coefficient generator for all 7 filter types (`LPF`, `HPF`, `BPF`, `LowShelf`, `HighShelf`, `Peak`, `Notch`), and 1st-order allpass phase coefficient helper for phaser banks. | Executor (`causalExecutor.ts`: `lpf`, `hpf`, `damping`, `biquad`, `phaser`) |

---

## 2. Primitive Coverage Verification (`reports/m2_2_primitive_validation.json`)

All **29/29** Candles DSP primitives compile into Graph IR v2, prepare cleanly, execute under `diagnosticMode: true` with zero unexpected faults, and pass analytical reference tests (`tests/executor/primitives.test.ts`):
- **I/O & Utility:** `audioIn`, `audioOut`, `audioFile` (explicit `MISSING_AUDIO_ASSET` fault when unloaded + exact PCM playback), `knob`, `mixer`, `math` (safe AST mono broadcast), `panner` (unity-at-center equal-power law), `stereoWidth` (Mid/Side), `clamp` (hard, tanh, 4:1 dB envelope compressor).
- **Filters:** `lpf`, `hpf`, `damping` (LP/HP RC loop absorber), `biquad` (all 7 RBJ types).
- **Delays & Diffusion:** `delay`, `modDelay`, `comb`, `allpass` (exact Schroeder flat magnitude spectrum), `multitap` (exact direct-feedthrough detection when any tap `< 1 sample`).
- **Reverb Networks:** `fdn4`, `fdn8` (verified across all 6 matrix classes + `1e-7` perturbation proof).
- **Modulation & Time-Varying:** `lfo`, `tremolo`, `chorus`, `phaser`, `pitchShift`, `envelope`.
- **Diagnostic Probes:** `oscilloscope`, `spectrum`, `latency` (exact `1.0 ms` / 48-sample ping @ 48 kHz).
- **Generative Coverage:** 30 seeded random causal DAG and delayed-feedback topologies execute cleanly with zero schedule violations or faults.

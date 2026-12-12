# True Stereo FDN Architecture (`stereoFdn` Causal Primitive)

## 1. End-to-End Integration Across the Candles Stack

Milestone M3.2 introduces `stereoFdn` as the **34th DSP primitive** in Candles, designed exclusively for the causal compilation and execution pipeline (`causal_topological_v1`).

| Layer | Implementation Module | Responsibility |
|---|---|---|
| Visual Node Catalog | `src/config/nodeTypes.ts` | Registers `stereoFdn` with scalar parameters (`dimension`, `matrixFamily`, `sparseMode`, `injectionFamily`, `extractionFamily`, `coupling`, `delayStrategy`, `minDelayMs`, `maxDelayMs`, `feedbackGain`, `damping`, `dryMix`, `wetMix`, `freeze`, `seed`) plus optional rectangular custom matrices (`matrixA`, `matrixB`, `matrixC`, `matrixD`). |
| DSP Contract & Policy | `src/dsp/contract/types.ts`, `src/dsp/contract/nodeSpecs.ts`, `src/dsp/policy/parameterPolicy.ts` | Defines `StereoFdn` bounds, `causalOnly: true`, and `memoryChannels: 1` mono buffer invariant. |
| Temporal Contract & Lowering | `src/dsp/compiler/contracts/primitiveContracts.ts`, `src/dsp/compiler/lowering/lowerGraphToIR.ts` | Enforces `LEGACY_ENGINE_UNSUPPORTED_PRIMITIVE` if compiled for legacy Jacobi; emits split `READ_STATE` + `WRITE_STATE`, plus `COMPUTE` **only** when `dryMix > 0` or a custom non-zero `matrixD` is present. |
| Graph IR v2 Validation | `src/dsp/compiler/contract/irTypes.ts`, `src/dsp/compiler/validation/validateGraphIR.ts` | Supports rectangular `ParameterSlot` matrices (`rows × cols`, up to `16 × 16`) and `stereo_fdn_state` / mono `BufferSlot` (`channels: 1`). |
| Plan Preparation | `src/dsp/executor/preparation/preparePlan.ts` | Allocates a single flat `Float32Array` mono delay pool (`bufferL` only; `bufferR.length === 0`), builds the structured `FeedbackMatrixApplicator`, and binds zero-allocation `Float64Array` subviews for `r[n]` and `A·r[n]`. |
| Causal Execution Kernel | `src/dsp/executor/runtime/causalExecutor.ts` | Executes `READ_STATE`, conditional `COMPUTE`, and `WRITE_STATE` with zero heap allocations per block, per-line overflow/non-finite recovery, and active-sample energy accounting. |
| Project Persistence | `src/project/projectFormat.ts` | Serializes and restores `stereoFdn` nodes including verbatim rectangular `matrixA`/`matrixB`/`matrixC`/`matrixD` arrays without silent rounding or normalization. |
| Preset Collection | `src/config/stereoFdnPresets.ts` | Ships 7 experimental causal-only presets in a dedicated **Stereo FDN** tab, leaving the 9 Classic and 7 Diffusion Lab presets completely untouched. |

## 2. Causality & Operation Split

`stereoFdn` splits its sample-step execution cleanly to respect Candles' topological scheduler:

1. **`READ_STATE`** (no instantaneous input dependency):
   - Reads the $N$ single-channel circular delay lines at exact integer delays $m_i$.
   - Computes one-pole low-pass damping candidate $\text{lp}_i[n] = (1 - d_i) u_i[n] + d_i \text{lp}_i[n-1]$ and $r_i[n] = g_i \text{lp}_i[n]$ without mutating circular write pointers yet.
   - Extracts stereo wet output $y_{\text{wet}}[n] = w_{\text{mix}} \cdot C\, r[n]$.
2. **`COMPUTE`** (emitted only when `dryMix > 0` or custom `matrixD` is present):
   - Adds $D\, x[n]$ (or `dryMix * x[n]`) to $y_{\text{wet}}[n]$ in the same sample instant.
3. **`WRITE_STATE`** (depends on instantaneous input `x[n]` and `READ_STATE`):
   - Commits $\text{lp}_i[n]$ state.
   - Applies the structured fast-path feedback applicator $v[n] = A\, r[n]$ into a pre-allocated `Float64Array` view.
   - Writes $s_i[n] = (B\, x[n])_i + v_i[n]$ (or $v_i[n]$ in Freeze mode) into mono buffer slot `lineOffsets[i] + linePtrs[i]` and advances `linePtrs[i]`.
   - Updates per-line peak, accumulated energy, and fault counters.

## 3. Zero-Allocation AudioWorklet Execution

Inside `DualEngineProcessorCore` and `CandlesCausalExecutor`:
- `allocationsDuringProcess === 0` across all `stereoFdn` dimensions ($N \in \{2, 4, 8\}$).
- All 7 Stereo FDN Lab presets execute cleanly in real headless Chromium `AudioWorklet` on both `/` and `/candles/` with `faultCount === 0`.
- Live verification in `reports/m3_2_browser_qualification.json`:
  - **Compact Stereo Tank** (`N=4`, Hadamard + 3-stage input diffuser): `ACTIVE`, `causal_topological_v1`, `observedPeak = 0.764054`, `faultCount = 0`, total worklet typed-array memory `24,265 B`.
  - **Dense Eight** (`N=8`, Hadamard FWHT): `ACTIVE`, `causal_topological_v1`, `observedPeak = 0.511142`, `faultCount = 0`, total worklet typed-array memory `48,273 B`.

## 4. Energy Flow & Diagnostic Telemetry

`ExecutorNodeTelemetrySnapshot` exposes two dedicated M3.2 structures whenever a `stereoFdn` node is active:
- `stereoFdnLines[]`: per-line `lineIndex`, `delaySamples`, `delayMs`, `capacitySamples`, `monoBufferBytes`, `peak`, `rms`, `accumulatedEnergy`, exact active unread `storedBufferEnergy`, and `faultCount`.
- `stereoFdnMemory`: `dimension`, `monoDelayBytes`, `stereoEquivalentDelayBytes`, `savingsBytes`, and active `fastPath` identifier (`fwht`, `householder`, `givens`, `sparse`, `dense`, `permutation`, `signedPermutation`, `identity`).

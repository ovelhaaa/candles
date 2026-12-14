# Candles Real Executor Reference Trace Format (`v1.1.0`)

## 1. Architectural Role & Guarantee

To eliminate any risk of a standalone debug model diverging from the actual DSP runtime, M3.5.2 adds an opt-in **Reference Trace Mode** directly inside `CausalExecutor` (`src/dsp/executor/runtime/causalExecutor.ts`).

### Authoritative Properties (Verified in `reports/m3_5_2_executor_trace_validation.json`)

1. **Zero Perturbation**: Enabling Reference Trace Mode produces **bit-exact identical audio output** (`zeroPerturbationMaxAbsDiff === 0`) compared to running with tracing disabled across all 5 traced fixtures (`F04`, `F10`, `F11`, `F12`, `F13`).
2. **Zero Hot-Path Overhead When Disabled**: A single boolean check (`this.traceEnabled`) guards all capture logic; normal AudioWorklet and offline renders allocate nothing and skip tracing completely.
3. **Block-Size Invariance**: Traces captured at `blockSize = 16`, `blockSize = 64`, and `blockSize = 128` are **100% identical** at every checkpoint sample index.
4. **Deterministic Across Runs & Reset**: A monotonic `globalSampleIndex` persists across `reset()` calls so post-reset checkpoints (e.g., `F12_reset_reproducibility`) can be compared cleanly alongside pre-reset checkpoints.
5. **Separation from Auxiliary Model**: The older standalone helper `computeInternalFdnCheckpoints()` is explicitly labeled `AUXILIARY_STANDALONE_FDN_MODEL` for educational cross-checking only. Because it models the FDN core without the surrounding `in_diff`/`out_diff` stages, it is **not** authoritative; `traces/*.trace.json` emitted by `CausalExecutor` is the sole authoritative internal-state reference for C++ ports.

---

## 2. Capture Semantics (`BEFORE` vs `AFTER`)

When a global sample index `n` is in the requested checkpoint set, `CausalExecutor` captures every stage of the signal chain in exact topological execution order:

1. **Block Input**: `inputL`, `inputR` entering `audioIn`.
2. **Input Diffuser (`in_diff`)**: Per-stage input/output and state snapshot for all 3 stereo Schroeder all-pass stages.
3. **Stereo FDN (`fdn`) — Complete Per-Line State**:
   - **Modulation & Fractional Read (`READ_STATE`)**:
     - `nominalDelaySamples[i]` (`[467, 661, 947, 1327]`)
     - `phaseBefore[i]` and `phaseAfter[i]` (verifies **read-before-advance** oscillator convention!)
     - `oscOutput[i]` (exact 4096-interval LUT linear interpolation output)
     - `modDepthCurr[i]` and `modDepthTarget[i]` (smoothed with $\tau = 10.0\text{ ms}$)
     - `instantDelaySamples[i]`, integer base `d0[i]`, fractional offset `mu[i]`
     - `readSample[i]` (exact Catmull-Rom cubic output `u_i[n]` on active lines 2–3, integer delay read on static lines 0–1)
   - **Pre-Absorption Extraction & Mixing (`COMPUTE`)**:
     - `wetExtractedL`, `wetExtractedR` (`C * u[n]` extracted BEFORE absorption)
     - `fdnOutL`, `fdnOutR`
   - **Per-Line Absorption & Feedback Write (`WRITE_STATE`)**:
     - DF2T SOS state registers **BEFORE** and **AFTER** (`s1_z1`, `s1_z2`, `s2_z1`, `s2_z2`)
     - `absorbedSample[i]` (`f_i[n] = H_i(z) u_i[n]`, or `u_i[n]` when `effectiveFreeze === 1`)
     - `matrixOut[i]` (`(A * f)[i]` via scaled Hadamard butterfly)
     - `injection[i]` (`(B * x_in)[i]`, or `0` when `effectiveFreeze === 1`)
     - `writtenF64[i]` and `writtenF32[i]` (`Math.fround(s_i)` stored in circular delay line)
     - `writePtrBefore[i]` and `writePtrAfter[i]`
   - **Smoothing, Freeze & Energy State**:
     - `effectiveFreeze`, `freezeRequested`, `modFreezeRampingToStatic`
     - `absSmoothingActive`, `absUpdateCounter`
     - `nominalWindowEnergy` (exact sum of squared samples across active delay windows `[1..m_i]`) and `filterStateEnergy`
4. **Output Diffuser (`out_diff`)**: Per-stage snapshot for both stereo Schroeder all-pass stages.
5. **Final Output (`audioOut`)**: `outputL`, `outputR` after `masterGain = 0.9`.

---

## 3. Exported Trace Coverage (5 Fixtures, 72 Checkpoints)

| Trace File | Checkpoints | Key Transitions Verified |
| --- | ---: | --- |
| `traces/F04_center_impulse.trace.json` | 25 | Samples `0, 1, 2, 64, 128, 256`, exact delay-line arrival boundaries `466/467`, `660/661`, `946/947`, `1326/1327`, mid/late tail up to `23999` |
| `traces/F10_decay_automation.trace.json` | 13 | Pre-update, exact `rt60Sec` & `hfDecayRatio` hot-update boundaries, 32-sample SOS coefficient update cadence, convergence |
| `traces/F11_modulation_automation.trace.json` | 13 | Active-line `modDepthMs` ramping ($\tau = 10\text{ ms}$), `modRateHz` phase continuity, out-of-headroom rejection preserving state |
| `traces/F12_reset_reproducibility.trace.json` | 9 | Pre-reset tail, exact `reset()` boundary clearing all delay/filter registers & restoring initial phases `[0, 0.25, 0.5, 0.75]`, post-reset replay |
| `traces/F13_freeze_transition.trace.json` | 12 | `freeze=1` ramp-to-static (`modFreezeRampingToStatic`), `effectiveFreeze=1` activation (absorption bypass + input mute), lossless sustain, `freeze=0` recovery |

---

## 4. Recommended Native Port Bring-Up Workflow

When bringing up the C++17 prototype (CPP.1), validate in this exact order using `F04_center_impulse.trace.json`:

1. Match `in_diff` outputs at samples `0, 1, 2` (validates Schroeder all-pass polarity and buffer wrapping).
2. Match `fdn.phaseBefore`, `fdn.phaseAfter`, `fdn.oscOutput`, `fdn.d0`, and `fdn.mu` at samples `0..256` (validates 4096-entry LUT sine and read-before-advance).
3. Match `fdn.readSample` at `466/467`, `660/661`, `946/947`, `1326/1327` (validates exact circular buffer delay offset and Catmull-Rom stencil).
4. Match `fdn.absorbedSample` and DF2T registers `s1_z1..s2_z2` (validates cascaded first-order shelving absorption).
5. Match `fdn.matrixOut`, `fdn.injection`, `fdn.writtenF32`, `out_diff`, and final `outputL`/`outputR` across all 14 binary `.f32` fixtures.

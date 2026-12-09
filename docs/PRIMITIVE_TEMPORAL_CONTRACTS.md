# CANDLES — Primitive Temporal Contracts (All 29 Primitives)

**Milestone:** M2.1  
**Source of Truth:** `src/dsp/compiler/contract/primitiveContracts.ts`  
**Reference Verification Artifact:** `reports/m2_1_primitive_contracts.json`  
**Kernel Audit Target:** `public/dsp/reverbKernel.js`

---

## 1. Audit Summary

Every primitive in `DspNodeType` (all **29** types registered in `PRIMITIVE_SPECS`) has an explicit, mathematically justified temporal contract audited directly against `public/dsp/reverbKernel.js`:

- **Total primitives audited:** `29 / 29`
- **Lowering supported in M2.1:** `29 / 29`
- **State-split (`READ_STATE` / `WRITE_STATE`) primitives:** `7` (`delay`, `comb`, `allpass`, `multitap`, `modDelay`, `pitchShift`, `earlyReflections`)
- **Bypass-as-passthrough primitives:** Audio processors become 0-sample unity pass-through (`in` -> `out`) when `bypassed === true`; control sources (`knob`, `lfo`, `math`, `envelope`) output `0`; I/O terminals (`audioIn`, `audioOut`, `audioFile`) ignore bypass.

---

## 2. Complete 29-Primitive Temporal Matrix

| # | Primitive (`nodeType`) | Category | Primary Direct Feedthrough | State Split (`READ`/`WRITE`) | Circular Buffer | Bypass Behavior | Channel Coupling | Key Temporal / CV Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | `audioIn` | `io_source` | `never` | No | No | `ignored_io` | `independent_lr` | Host audio source $y[n] = \text{host\_in}[n]$. |
| 2 | `audioOut` | `io_sink` | `always` | No | No | `ignored_io` | `independent_lr` | Consumes `in` and `param-gain` instantaneously. |
| 3 | `audioFile` | `io_source` | `never` | No | No | `ignored_io` | `independent_lr` | Autonomous looping playback buffer; external audio payload. |
| 4 | `knob` | `control_source` | `never` | No | No | `zero_output` | `mono_broadcast` | Memoryless CV source; `param-value`/`minVal`/`maxVal` instantaneous. |
| 5 | `lfo` | `control_source` | `never` | No | No | `zero_output` | `mono_broadcast` | Autonomous stateful phase oscillator; `param-rate`/`depth` instantaneous. |
| 6 | `math` | `control_math` | `conditional` | No | No | `zero_output` | `mono_broadcast` | Direct feedthrough only on ports (`in-1`..`in-4`) whose variables (`a`..`d`) appear in the parsed expression AST (conservative all-4 if unparseable). |
| 7 | `delay` | `delay_stateful` | `conditional` | **Yes** | **Yes** | `passthrough_in_to_out` | `independent_lr` | `in-1` is $z^{-D}$ ($D \ge 1$) when active; `in-2` & `param-delayMs` affect read pointer instantaneously; bypassed = 0-sample feedthrough! |
| 8 | `comb` | `delay_stateful` | `conditional` | **Yes** | **Yes** | `passthrough_in_to_out` | `independent_lr` | Feedback comb $y[n] = d[n]$; audio `in-1` is $z^{-D}$ ($D \ge 1$) when active; `in-2`/`param-delayMs` instantaneous on `READ_STATE`. |
| 9 | `allpass` | `delay_stateful` | `conditional` | **Yes** | **Yes** | `passthrough_in_to_out` | `independent_lr` | Schroeder allpass $y[n] = -g x[n] + d[n]$: **instantaneous feedthrough iff $g \neq 0$ or `param-gain` is CV-modulated**; pure $z^{-D}$ only when statically $g = 0$ and unmodulated. |
| 10 | `multitap` | `delay_stateful` | `conditional` | **Yes** | **Yes** | `passthrough_in_to_out` | `independent_lr` | Multi-tap delay; audio `in` is $z^{-D}$ ($D \ge 1$) when active; tap-time CV instantaneous on `READ_STATE`. |
| 11 | `modDelay` | `delay_stateful` | `conditional` | **Yes** | **Yes** | `passthrough_in_to_out` | `independent_lr` | Modulated delay line; audio `in` is $z^{-D}$ ($D \ge 1$) when active; `param-delayMs`/`modRate`/`modDepth` instantaneous on read pointer. |
| 12 | `earlyReflections` | `delay_stateful` | `conditional` | **Yes** | **Yes** | `passthrough_in_to_out` | `coupled_stereo` | Multi-tap reflection network; active audio `in` enters circular buffer with $D \ge 1$ sample; bypassed = 0-sample passthrough. |
| 13 | `pitchShift` | `delay_stateful` | `conditional` | **Yes** | **Yes** | `passthrough_in_to_out` | `independent_lr` | Dual-grain circular buffer pitch shifter: **instantaneous feedthrough iff `mix < 1` or `param-mix` is CV-modulated**; pure $z^{-D}$ when statically `mix === 1` and unmodulated. |
| 14 | `fdn4` | `matrix_router` | `always` | No | No | `passthrough_in_to_out` | `multi_bus` | Memoryless $4 \times 4$ orthogonal Hadamard/Householder mixing matrix; every `in-1..4` feeds every `out-1..4` instantaneously. |
| 15 | `fdn8` | `matrix_router` | `always` | No | No | `passthrough_in_to_out` | `multi_bus` | Memoryless $8 \times 8$ orthogonal mixing matrix; every `in-1..8` feeds every `out-1..8` instantaneously. |
| 16 | `lpf` | `filter` | `always` | No | No | `passthrough_in_to_out` | `independent_lr` | One-pole / biquad low-pass ($y[n] = b_0 x[n] + s[n-1]$, $b_0 \neq 0$): instantaneous feedthrough on `in` and `param-cutoff`/`q`. |
| 17 | `hpf` | `filter` | `always` | No | No | `passthrough_in_to_out` | `independent_lr` | High-pass filter ($b_0 \neq 0$): instantaneous feedthrough on `in` and filter params. |
| 18 | `biquad` | `filter` | `always` | No | No | `passthrough_in_to_out` | `independent_lr` | General biquad filter ($b_0 \neq 0$): instantaneous feedthrough on `in` and `freq`/`q`/`gain`. |
| 19 | `svf` | `filter` | `always` | No | No | `passthrough_in_to_out` | `independent_lr` | State-variable filter: instantaneous feedthrough from `in` to LP/HP/BP outputs. |
| 20 | `dcBlocker` | `filter` | `always` | No | No | `passthrough_in_to_out` | `independent_lr` | $y[n] = x[n] - x[n-1] + R y[n-1]$: unity feedthrough term $+x[n]$. |
| 21 | `shelf` | `filter` | `always` | No | No | `passthrough_in_to_out` | `independent_lr` | Low/high shelving filter ($b_0 \neq 0$): instantaneous feedthrough on `in`. |
| 22 | `gain` | `utility` | `always` | No | No | `passthrough_in_to_out` | `independent_lr` | Memoryless scalar gain $y[n] = g x[n]$. |
| 23 | `mixer` | `utility` | `always` | No | No | `passthrough_in_to_out` | `independent_lr` | Memoryless 4-channel weighted summer (`in-1`..`in-4`, `gain1`..`gain4`, `master`). |
| 24 | `pan` | `utility` | `always` | No | No | `passthrough_in_to_out` | `coupled_stereo` | Constant-power stereo panner: couples L/R and feeds `in` and `param-pan` instantaneously. |
| 25 | `midSide` | `utility` | `always` | No | No | `passthrough_in_to_out` | `coupled_stereo` | Memoryless Mid/Side encoder/decoder + stereo width matrix. |
| 26 | `stereoWidth` | `utility` | `always` | No | No | `passthrough_in_to_out` | `coupled_stereo` | Memoryless stereo width matrix coupling L and R instantaneously. |
| 27 | `saturator` | `nonlinear` | `always` | No | No | `passthrough_in_to_out` | `independent_lr` | Memoryless nonlinear waveshaper (`tanh` / soft-clip): instantaneous feedthrough on `in` and `drive`. |
| 28 | `softClip` | `nonlinear` | `always` | No | No | `passthrough_in_to_out` | `independent_lr` | Memoryless soft-clipper: instantaneous feedthrough on `in` and `drive`. |
| 29 | `envelope` | `control_math` | `always` | No | No | `zero_output` | `mono_broadcast` | One-pole peak/RMS envelope follower ($e[n] = \alpha |x[n]| + (1-\alpha)e[n-1]$, $\alpha > 0$): instantaneous feedthrough on `in`. |

---

## 3. Parameter Mutability & Recompilation Impact Classification

`classifyParameterUpdateImpact()` in `primitiveContracts.ts` classifies any runtime parameter change into one of three tiers so M2.2/M2.3 can avoid unnecessary graph recompilations while never missing a causality change:

| Mutability Class | Examples | Runtime Action |
|---|---|---|
| `runtime_mutable` | `gain.gain`, `lpf.cutoff`, `lfo.rate`, `mixer.master`, `saturator.drive` | Fast-path parameter slot update; zero schedule or buffer reallocation. |
| `conditional` | `allpass.gain` (crossing $0 \leftrightarrow \neq 0$), `pitchShift.mix` (crossing $1 \leftrightarrow <1$), `delay.delayMs` (exceeding allocated capacity), `bypassed` toggle on any stateful node | Triggers targeted check: recompiles IR if direct feedthrough changes or resizes circular buffer outside `processBlock` if capacity is exceeded. |
| `structural` | `math.expression` (changes AST variable references), `audioFile.fileName`, adding/removing nodes or edges | Always requires full Graph IR recompilation. |

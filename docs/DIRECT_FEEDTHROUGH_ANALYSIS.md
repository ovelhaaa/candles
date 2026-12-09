# CANDLES — Direct Feedthrough Analysis

**Milestone:** M2.1  
**Implementation:** `src/dsp/compiler/contract/primitiveContracts.ts`, `src/dsp/compiler/lowering/lowerGraph.ts`, `src/dsp/compiler/analysis/dependencyGraph.ts`

---

## 1. Why Static Per-Node Booleans Are Unsound

In DSP graph compilation, direct feedthrough answers a precise question for sample $n$:

> Does output port $p_{\text{out}}$ of node $u$ at sample $n$ depend instantaneously on input or control port $p_{\text{in}}$ of node $u$ at the **same** sample $n$?

Treating direct feedthrough as a single static boolean per node type fails on at least five real cases present in Candles:

1. **Bypassed Delay Primitives:** An active `delay` node has no instantaneous path from audio input `in-1` to `out` (guaranteed delay $D \ge 1$ sample). When `bypassed === true`, `reverbKernel.js` copies `in-1` directly to `out` with 0-sample delay. A feedback loop broken solely by that delay immediately becomes an illegal zero-delay algebraic loop.
2. **Schroeder `allpass` Gain Parameter:** The difference equation is:
   $$y[n] = -g\,x[n] + d[n], \qquad d[n] = w[n - D], \qquad w[n] = x[n] + g\,d[n]$$
   Whenever $g \neq 0$ (or `param-gain` is CV-modulated), $y[n]$ depends instantaneously on $x[n]$. Only when $g = 0$ statically and unmodulated does `allpass` degenerate to a pure delay ($y[n] = d[n]$).
3. **Dry/Wet Mix on `pitchShift`:**
   $$y[n] = (1 - m)\,x[n] + m\,y_{\text{wet}}[n]$$
   Because `y_wet[n]` reads from a circular delay buffer ($D \ge 1$), `pitchShift` breaks a feedback loop **only** when `mix === 1.0` statically and `param-mix` has no incoming CV edge. Whenever `mix < 1.0` or `param-mix` is modulated, dry signal $(1 - m)x[n]$ introduces instantaneous direct feedthrough.
4. **Control-Voltage (CV) Delay-Time Modulation:** On `delay`, `comb`, `allpass`, `multitap`, and `modDelay`, the audio input `in-1` enters `WRITE_STATE` (no instantaneous feedthrough to `READ_STATE`), **but** modulation ports (`in-2`, `param-delayMs`) shift the circular buffer read pointer during sample $n$. Therefore `READ_STATE` has instantaneous direct feedthrough from `in-2` and `param-delayMs`! Feeding a delay's own output back into `param-delayMs` creates a true zero-delay algebraic cycle (`d:READ_STATE -> d:ROUTE_SIGNAL -> d:READ_STATE`).
5. **Expression-Dependent `math` Nodes:** A `math` node with expression `a * 0.5 + 1` depends instantaneously on `in-1` (`a`), not on unconnected or unreferenced `in-2..in-4` (`b`, `c`, `d`). Unparseable expressions fall back conservatively to direct feedthrough on all four inputs.

---

## 2. Port-Level Resolution Algorithm

During lowering (`resolveNodeTemporalContract()`), the compiler evaluates every node instance $u$ in context of its concrete parameters, `bypassed` flag, and incoming CV edges:

1. **Bypass Override:**
   - If `u.bypassed === true` and `bypassBehavior === 'passthrough_in_to_out'`: `supportsStateSplit` is forced `false`, `effectiveMinDelaySamples = 0`, and primary audio input port (`in` or `in-1`) has instantaneous feedthrough to output (`out` or `out-1..N`).
   - If `u.bypassed === true` and `bypassBehavior === 'zero_output'`: all inputs have `hasDirectFeedthrough = false` (constant `0` output).
2. **Active State-Split Primitives:**
   - Emit `READ_STATE` (produces delayed output) and `WRITE_STATE` (consumes current audio input).
   - Connect `READ_STATE -> WRITE_STATE` via `state_read_before_write` (within-sample ordering constraint) and `WRITE_STATE -> READ_STATE` via `previous_state` ($z^{-1}$ cross-sample edge, **excluded** from within-sample acyclicity checks).
   - Attach read-pointer CV ports (`in-2`, `param-delayMs`, etc.) as `instantaneous_param` dependencies targeting `READ_STATE`.
   - For `allpass` (when $g \neq 0$ or `param-gain` CV-modulated) and `pitchShift` (when `mix < 1` or `param-mix` CV-modulated), emit an additional `COMPUTE` operation consuming both `READ_STATE` and current-sample input `ROUTE_SIGNAL`, preserving exact algebraic feedthrough.
3. **Combinational / Filter / Matrix Primitives:**
   - Emit `ROUTE_SIGNAL` (if any incoming edges exist) -> `COMPUTE`, with `instantaneous_signal` or `instantaneous_param` dependencies for every active feedthrough port.

---

## 3. Typed Dependency Classification

`src/dsp/compiler/analysis/dependencyGraph.ts` produces four mutually exclusive dependency classes:

| Dependency Kind | Within-Sample Constraint? | Meaning |
|---|---|---|
| `instantaneous_signal` | **Yes** | Same-sample audio/control wire from producer op to consumer `ROUTE_SIGNAL` / `COMPUTE`. |
| `instantaneous_param` | **Yes** | Same-sample CV modulation edge into `COMPUTE` or `READ_STATE` read pointer. |
| `state_read_before_write` | **Yes** | Ensures `u:READ_STATE` executes strictly before `u:WRITE_STATE` within sample $n$ so buffers are not overwritten before being read. |
| `previous_state` | **No** ($z^{-1}$) | Cross-sample causal feedback edge from `u:WRITE_STATE` (sample $n-1$) to `u:READ_STATE` (sample $n$). Preserved for full-graph feedback SCC reporting, excluded from instantaneous DAG checks. |

All 8 canonical cycle/feedthrough validation fixtures in `reports/m2_1_cycle_validation.json` (including `allpass` $g \neq 0$ vs $g = 0$, `pitchShift` `mix = 0.5` vs `mix = 1.0`, `delay` CV `param-delayMs` self-loop, and bypassed `delay` loop) pass `8/8`.

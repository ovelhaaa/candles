# M2 Graph Compiler Requirements — Qualified Handoff from M1.3.1

**Status:** Refined Requirements & Architecture Handoff Document (No M2 implementation is included in M1.3.1)  
**Baseline Foundation:** M1.1 (DSP Contract) + M1.2 (Mathematical Stability & Memory Policy) + M1.3 (Acoustic Validation) + **M1.3.1 (Acoustic Integrity, Golden Baseline & Temporal Reference Fixtures)**

---

## 1. Verified Limitations of `legacy_jacobi_1sample`

Candles M1.1–M1.3.1 intentionally preserved `legacy_jacobi_1sample` execution semantics so all presets, snapshots, and the M1.3.1 Golden Acoustic Baseline (`reports/baselines/m1_3_1/`) remain bit-deterministic. As quantified by the M1.3.1-N temporal reference fixtures (`reports/m1_3_1_m2_reference_manifest.json` and `tests/baseline/m2TemporalFixtures.test.ts`), Jacobi 1-sample hop execution exhibits three structural limitations that M2 must solve:

1. **Path-Dependent Hop Misalignment:** Every directed edge adds 1 sample of latency, splitting parallel feedforward paths of unequal hop count (e.g., 1-hop vs 3-hop paths split a single impulse by 2 samples, causing unintended comb filtering when mixed).
2. **Coupled Loop Latency:** Explicit feedback loops accumulate $H$ samples of implicit hop latency ($D_{\text{eff}} = D + H$), coupling pitch/resonance tuning to node count.
3. **Interpreted Object Overhead:** Sample-by-sample interpretation over JS node objects limits throughput and prevents direct lowering to WASM/C++/MCU targets.

---

## 2. Refined Direct Feedthrough Model (M1.3.1-O)

M2 **MUST NOT** treat direct feedthrough as a static boolean per node type alone. Direct feedthrough in a causal scheduler depends on **port, parameter values, bypass state, mix/gain, modulation, and internal state separation**:

| Condition | Direct Feedthrough? | Causal Scheduling Implication |
|---|---|---|
| **Any bypassed node** (`bypassed: true`) | **Yes (100% pass-through)** | A bypassed `delay`, `comb`, `modDelay`, or `fdn4` becomes a 0-sample wire and **MUST NOT** break a feedback cycle while bypassed. |
| **Schroeder `allpass`** ($y[n] = -g x[n] + d[n]$) | **Parameter-dependent** | Has instantaneous feedthrough iff $g \neq 0$ (or $g$ is CV-modulated). Only when $g \equiv 0$ statically does it degenerate to a pure delay. |
| **`delay` / `modDelay` / `multitap`** | **Port- & parameter-dependent** | Audio input `in-1` has zero direct feedthrough ONLY when effective delay $\ge 1$ sample (and non-bypassed). Control/modulation ports (`in-2`, `param-delayMs`) affect the current sample's read pointer instantaneously! |
| **Dry/Wet mix primitives** (`chorus`, `phaser`, `pitchShift`) | **Mix-dependent** | Whenever dry gain $> 0$ (or `mix < 1`), the audio input has instantaneous direct feedthrough to the output. |
| **State-based nodes** (`comb`, `fdn4`, `biquad`/`lpf`/`hpf`/`svf`) | **State read/write split** | Delay-line read (`readState`) produces outputs from past samples ($z^{-D}$, $D \ge 1$) BEFORE state write (`writeState`) consumes current inputs. Biquad/SVF filters ($y[n] = b_0 x[n] + s_1[n-1]$) have instantaneous feedthrough whenever $b_0 \neq 0$. |
| **`math` / `gain` / `mixer` / `clamp` / `pan` / `envelope`** | **Port- & expression-dependent** | Instantaneous from any referenced input port (`a`, `b`, `c`, `in-*`, `param-*`) to output. |

---

## 3. SCC vs. Instantaneous Dependency Graph (State Read/Write Separation)

A naive cycle validator that accepts any Strongly Connected Component (SCC) containing at least one delay node is **mathematically unsound**.

Consider Fixture 5 (`mixed_scc_delay_plus_instantaneous_subcycle` in `reports/m1_3_1_m2_reference_manifest.json`):
- Nodes `{mix, delay, gain}` form a single SCC containing `delay`.
- Yet removing delay-buffered state edges still leaves the instantaneous subcycle `mix -> gain -> mix`.

### Mandatory M2 Scheduling Algorithm
1. **Split stateful delay primitives** into two distinct IR nodes:
   - `StateRead(node)` (depends only on delay-line state from $n - D$, $D \ge 1$, plus any instantaneous read-index CV ports)
   - `StateWrite(node)` (consumes current-sample audio input to update delay buffer for future samples)
2. **Construct the Instantaneous Dependency Graph ($G_{\text{inst}}$)** containing ONLY zero-delay port-to-port dependencies (respecting bypass, parameters, mix, and CV modulation rules above).
3. **Require $G_{\text{inst}}$ to be a strict DAG (acyclic):**
   - If $G_{\text{inst}}$ contains ANY cycle (even inside an SCC that also has delay edges!), compilation MUST fail with explicit `ERROR` diagnostics naming the exact instantaneous cycle edges.
   - If $G_{\text{inst}}$ is acyclic, topologically sort $G_{\text{inst}}$ to obtain a deterministic causal execution order (`StateRead` -> combinational / filter / mixer ops -> `StateWrite`).

---

## 4. Explicit, Non-Silent Temporal Semantics Migration

- **Never silently convert legacy graphs:** Every saved `CandlesProject` and `AnalysisSnapshot` carries explicit `temporalSemantics` (`'legacy_jacobi_1sample'`), which is hashed into `computeDspGraphSignature(graph, temporalSemantics)`.
- **Explicit user/API opt-in:** Switching a project from `'legacy_jacobi_1sample'` to `'causal_topological_v1'` must be an explicit action displaying A/B acoustic comparison diffs against the M1.3.1 Golden Acoustic Baseline (`reports/baselines/m1_3_1/`).
- **Illegal legacy zero-delay cycles:** Legacy graphs containing zero-delay algebraic cycles (which only worked under Jacobi's implicit 1-sample edge delay) must either remain in explicit `'legacy_jacobi_1sample'` compatibility mode OR undergo explicit, user-confirmed insertion of unit-delay (`z^-1`) nodes — never hidden auto-rewriting.

---

## 5. JS-First Validation Before C++ / WASM / MCU Backends

M2 must follow a strict staged qualification order:

1. **Stage 1 (JS / AudioWorklet Graph IR Compiler first):** Implement Graph IR lowering, $G_{\text{inst}}$ cycle analysis, flat typed-array schedule generation, and JS/AudioWorklet execution.
2. **Stage 2 (Golden Acoustic Regression Gate):** Qualify the JS compiled scheduler against:
   - All 8 M1.3.1-N temporal reference fixtures (`reports/m1_3_1_m2_reference_manifest.json`), proving exact sample-0 feedforward alignment, exact nominal delay arrival, valid causal feedback periods, and rejection of zero-delay & mixed-SCC subcycles.
   - All 9 presets in the M1.3.1 Golden Acoustic Baseline (`reports/baselines/m1_3_1/`) using Candles' M1.3.1 A/B comparison engine (`compareAnalysisSnapshots`), documenting exact RT60/spectral/stereo shifts caused by removing Jacobi hop latency.
3. **Stage 3 (Native / WASM / MCU Backends):** ONLY after Stage 1 & Stage 2 pass with zero numerical faults, zero in-loop allocations, and verified parameter/buffer policy parity (`PARAMETER_POLICIES`, `bufferPolicy.ts`), lower the exact same validated Graph IR to C++, WASM, and MCU targets with automated parity tests (`< -100 dB` RMS error vs JS Graph IR reference).

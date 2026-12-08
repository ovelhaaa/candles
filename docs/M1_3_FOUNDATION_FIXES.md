# M1.3.0 — Foundation Consolidation & M1.2 Audit Remediation

**Milestone:** Candles M1.3 (Part A — M1.3.0 Consolidation)  
**Runtime Version:** `candles-m1.3.0`  
**Temporal Semantics:** `legacy_jacobi_1sample`  
**Quantitative Evidence:** `reports/m1_3_foundation_fixes.json`, `tests/dsp/foundationConsolidation.test.ts`, `tests/stability/stabilityExtended.test.ts`

---

## 1. Objective

Before introducing acoustic characterization tooling in M1.3, Part A (`M1.3.0`) closed every mathematical, policy, diagnostic, and verification gap surfaced in the M1.2 post-audit review without altering the M1.1 DSP Graph Contract or introducing M2 Graph Compiler semantics prematurely.

---

## 2. Remediated Findings & Verified Evidence

### 2.1 Exact Matrix Fast-Path Matching (`===` Only)
- **Prior issue:** `classifyMatrixFastPath()` in `src/dsp/runtime/reverbKernel.js` and `classifyMatrixStructure()` in `src/dsp/diagnostics/matrixAnalysis.ts` matched specialized Hadamard, Householder, identity, and zero fast paths with a floating-point tolerance (`1e-6`), meaning a user-crafted matrix perturbed by `1e-7` or `1e-6` could silently execute the unperturbed canonical fast path.
- **Fix:**
  - `classifyMatrixFastPath()` in `src/dsp/runtime/reverbKernel.js` now requires exact IEEE-754 element equality (`===`) for `zero`, `identity`, `hadamard4`, and `householder8`. Any non-identical matrix executes the exact generic $N \times N$ multiply-accumulate loop.
  - `classifyMatrixStructure(matrix, tol = 0)` defaults to exact equality (`tol = 0`), while `analyzeMatrix()` explicitly distinguishes exact `structure` from diagnostic `approximateStructure`.
- **Verified Measurement (`reports/m1_3_foundation_fixes.json`):**
  - Exact `HADAMARD_4X4` $\rightarrow$ `hadamard4`; exact `HOUSEHOLDER_8X8` $\rightarrow$ `householder8`.
  - `HADAMARD_4X4` perturbed by $+10^{-7}$ at entry $(0,1)$ $\rightarrow$ `generic` in runtime and diagnostics; impulse sample 2 measured `0.5000001192092896` (exact `Math.fround(0.5 + 1e-7)`), confirming the perturbation is preserved rather than discarded.
  - `HOUSEHOLDER_8X8` perturbed by $-10^{-6}$ at entry $(3,5)$ $\rightarrow$ `generic` exact runtime structure, `householder8` approximate diagnostic structure.

### 2.2 Single Normative Source of Truth & Automated Policy Parity
- **Prior issue:** Parameter safety bounds (`pitchShift.windowMs`, Nyquist ceiling, feedback/gain clamps), buffer sizing rules, and fractional interpolators existed in both TypeScript reference modules (`parameterPolicy.ts`, `bufferPolicy.ts`, `interpolators.ts`) and the AudioWorklet-portable JS runtime (`reverbKernel.js`) without automated parity checks.
- **Fix:**
  - Exported `RUNTIME_POLICY_CONSTANTS`, `computeBufferRequirement`, `readDelayLinearRaw`, and `readDelayCubicSafeRaw` from `src/dsp/runtime/reverbKernel.js` and `getNyquistSafeCeiling` from `src/dsp/params/parameterPolicy.ts`.
  - Reconciled `pitchShift.windowMs` safe bounds to `[2, 200] ms` across `parameterPolicy.ts`, `bufferPolicy.ts`, `reverbKernel.js`, and `docs/DSP_PARAMETER_POLICY.md`.
  - Added automated parity tests in `tests/dsp/foundationConsolidation.test.ts`.
- **Verified Measurement:**
  - **17** parameter policy bound pairs checked with **0** mismatches.
  - **54** buffer sizing cases checked across `{44100, 48000, 96000} Hz`, `{flexible, compact}`, and all delay-bearing primitives with **0** mismatches.
  - **72** linear and safe-cubic interpolator evaluations checked with maximum absolute difference **0.0**.

### 2.3 Throttled Delay Buffer Saturation Diagnostics & Multitap CV Sizing
- **Prior issue:** When dynamic CV modulation requested a delay exceeding a delay node's allocated circular buffer capacity (especially under `compact` profile), clamping occurred silently; additionally, a `multitap` node with a statically zero tap gain (`g4 = 0`) activated by CV (`param-g4`) did not size its buffer for that tap.
- **Fix:**
  - Added zero-allocation `recordBufferLimitHit()` / `getBufferLimitDiagnostics()` / `resetBufferLimitDiagnostics()` in `ReverbDspKernel` with a **0.25 s** rate-limited `BUFFER_LIMIT_HIT` message to `AudioEngine` and a subtle warning banner in `PropertiesPanel`.
  - Added `param-g1..g4` detection in `hasDynamicModForNode()` (`reverbKernel.js`) and `bufferPolicy.ts` so CV-activated multitap taps are always included in buffer sizing.
- **Verified Measurement:**
  - CV overrun test (`modDelay` at `15 ms` base + `120 ms` CV in `compact` mode, capacity `1448` samples / `30.15 ms`): recorded **2046** sample clamp hits, emitted **1** throttled `BUFFER_LIMIT_HIT` message over 1024 samples, and performed **0** reallocations inside `processBlock()`.
  - Multitap `g4 = 0` with `param-g4` CV and `t4 = 250 ms` allocated $\ge 250\text{ ms}$ capacity with **0** saturation hits.

### 2.4 Documentation Mathematical Corrections
- Reconciled `docs/DSP_PARAMETER_POLICY.md` parameter tables with runtime bounds.
- Corrected the canonical Schroeder all-pass difference equations in `docs/M1_2_DSP_MATHEMATICAL_AUDIT.md` to match the implemented runtime form:
  $$v[n] = x[n] + g\,v[n - D], \qquad y[n] = -g\,v[n] + v[n - D]$$
- Scoped stability statements accurately (distinguishing theoretical passive bounds for orthogonal static FDNs from empirical verification on time-varying/nonlinear graphs).

### 2.5 Dual-Channel Extended Stability Test Upgrade
- Upgraded `tests/stability/stabilityExtended.test.ts` so:
  - Both Left and Right channels are independently measured for peak amplitude, finiteness, and tail decay over 30 s (`limiter = 0`) across all 9 built-in presets.
  - Dynamic stress tests actively execute decay sweeps, delay-time sweeps, active LFO CV modulation (`rate = 3.7 Hz, depth = 4.5 ms`), mid-tail node bypass + resume, and mid-stream `resetAllStates()` recovery with **0** faults and **0** `processBlock()` reallocations.

### 2.6 Production Guard for `window.__candlesRuntime`
- Updated `src/main.tsx` so `window.__candlesRuntime` is exposed only in development builds (`import.meta.env.DEV`) or when explicitly requested via `?testBridge=1`. Public production loads without `?testBridge=1` leave `window.__candlesRuntime === undefined`.

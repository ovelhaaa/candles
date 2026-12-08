# Headless DSP Testing, CI & Validation Reporting

## 1. Test Architecture

Candles M1.1 introduces a deterministic, browser-free DSP regression suite running directly on Node.js (`node:test` + `tsx`) against the **exact same DSP runtime kernel** (`src/dsp/runtime/reverbKernel.js`) embedded inside `src/audio/workletCode.ts`.

### Bit-Exact Worklet Parity Verification
In addition to invoking `ReverbDspKernel` directly, `tests/helpers/harness.ts` includes `renderViaWorkletCode()`, which compiles and runs `WORKLET_CODE` inside an isolated Node `vm` sandbox with a minimal `AudioWorkletProcessor` / `registerProcessor` shim and asserts **bit-exact** sample equality against direct kernel execution (`tests/regression/temporalSemantics.test.ts`).

---

## 2. NPM Scripts

| Command | Scope |
|---|---|
| `npm test` | Runs all 6 test files (29 tests) |
| `npm run test:graph` | Contract, normalization, validation, change classification, causality, macros (`tests/graph/contract.test.ts`) |
| `npm run test:dsp` | Stereo routing, state lifecycle, bypass, matrices, reference primitives, safe math, numerical guards (`tests/dsp/*.test.ts`) |
| `npm run test:presets` | All 9 built-in presets (44.1/48/96 kHz), Tape Echo wet-loop regression, legacy migration, all 4 factory macros (`tests/presets/presets.test.ts`) |
| `npm run test:regression` | Legacy Jacobi temporal latency characterization, parallel misalignment, echo spacing, order independence, worklet parity (`tests/regression/temporalSemantics.test.ts`) |
| `npm run report:m1-1` | Runs tests, routing matrix, matrix orthogonality/energy, temporal measurements, state lifecycle, and preset benchmarks -> writes `reports/m1_1_validation_report.json` |
| `npm run lint` | TypeScript strict compilation check (`tsc --noEmit`) |
| `npm run build` | Vite production bundle check (`vite build`) |

---

## 3. Deterministic Test Signals (`tests/helpers/signals.ts`)

All tests use reproducible deterministic excitations (no `Math.random()`):
- `impulse(length, index, amplitude)` — Kronecker delta for IR & latency measurement
- `silence(length)` — Zero-input floor & bypass generator verification
- `step(length, startIndex, amplitude)` — DC/filter step response
- `sine(length, freqHz, sampleRate, amplitude, phaseRad)` — Frequency-response checks (LPF/HPF/Biquad)
- `seededNoise(length, seed, amplitude)` — Mulberry32 PRNG deterministic broadband excitation
- `asymmetricStereo(length, 0.25, -0.75)` & `asymmetricImpulse` — Stereo channel routing verification with `limiter: 0`
- `parameterRamp(steps, start, end)` & `modulationSequence(...)` — Smooth modulation & CV validation

---

## 4. Test Coverage Breakdown (29 Tests)

1. **`tests/graph/contract.test.ts` (5 tests)**:
   - Schema preservation (explicit zero values, routing, bypass, matrices, ports)
   - Validator error/warning rejection (invalid refs, duplicate IDs, unknown ports, malformed matrices, unsafe math)
   - Visual vs parametric vs structural change classification
   - Causality vs stability (`allpass` with `g != 0` and bypassed delays do not break algebraic loops)
   - Macro expansion (simple, nested, multi-instance, routing preservation, numerical equivalence to manual graph, missing macro & recursion detection)
2. **`tests/dsp/routing.test.ts` (4 tests)**:
   - All 8 canonical stereo routing combinations with `L = 0.25, R = -0.75, limiter = 0`
   - Fan-in summing, fan-out distribution, L/R channel swap, edge creation order independence
   - Fan-out parallel channel selection into distinct mixer inputs
   - Multi-output matrix port selection (`out-1..out-4`) & `param-*` CV modulation routing
3. **`tests/dsp/stateLifecycle.test.ts` (4 tests)**:
   - State creation, compatible reuse, reverb tail preservation on `UPDATE_PARAMS`, orphan & `audioFiles` GC
   - Incompatible type replacement & sample rate change clean reinitialization
   - Preset reload with `resetState: true` eliminating cross-preset tail bleed on shared node IDs
   - Category-aware bypass semantics & state freeze/resume verification
4. **`tests/dsp/primitivesAndMatrices.test.ts` (5 tests)**:
   - Identity 4x4, Zero 4x4, Permutation 4x4, Hadamard 4x4, Householder 8x8 (`A^T A ≈ I`, energy preservation `||Ax||^2 ≈ ||x||^2`, exact runtime output)
   - Reference primitives (`delay`, canonical unity-energy `allpass`, undamped & damped `comb`, `lpf`, `hpf`, `biquad`) across `44.1 / 48 / 96 kHz` and block sizes `32 / 64 / 128 / 256`
   - Regression test for all six 2-input processors (`lpf`, `hpf`, `biquad`, `damping`, `clamp`, `panner`) receiving `in-1` audio & `in-2` modulation
   - Sandboxed math expression engine security & determinism (rejecting `constructor`, `process`, `globalThis`, `eval`, loops, oversized expressions)
   - Numerical fault protection (`NaN`/`Infinity` inputs, zero threshold/Q, extreme params)
5. **`tests/presets/presets.test.ts` (4 tests)**:
   - All 9 built-in presets across `44.1 / 48 / 96 kHz`: zero errors, zero runtime faults, finite non-zero output
   - Dedicated `Tape Echo` wet feedback echo regression test
   - Legacy preset migration (`baseDelay`/`modDepth`/`modRate`, legacy handles)
   - All 4 factory macros instantiate, expand, and produce finite non-zero output
6. **`tests/regression/temporalSemantics.test.ts` (7 tests)**:
   - Exact hop latency for `in->out`, `in->mixer->out`, `in->lpf->out`, `in->delay(10)->out`
   - Parallel branch 1-sample misalignment
   - External feedback loop echo spacing (`D + 2`)
   - Node array permutation independence & `workletCode.ts` VM bit-exact parity

---

## 5. Continuous Integration (`.github/workflows/ci.yml`)

GitHub Actions workflow runs on every `push` and `pull_request` (Node.js 22):
1. `npm ci`
2. `npm run lint` (`tsc --noEmit`)
3. `npm run build` (`vite build`)
4. `npm test`
5. `npm run report:m1-1`
6. Uploads `reports/m1_1_validation_report.json` as workflow artifact `m1-1-validation-report`.

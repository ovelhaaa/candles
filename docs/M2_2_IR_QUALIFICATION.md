# CANDLES — M2.2 Graph IR Qualification Report

**Milestone:** M2.2 (`M2.2.0-A` through `M2.2.0-F`)  
**IR Schema Version:** `2` (`candles-compiler-m2.2.0`)  
**Evidence Report:** `reports/m2_2_ir_qualification.json` (`overallStatus: PASS`)

---

## 1. Independent Audit Gaps Resolved

Before building the causal execution engine, M2.2 resolved all six Graph IR & CI qualification findings from the M2.1 independent audit:

| Audit ID | Finding in M2.1 Schema v1 | M2.2 Schema v2 Resolution | Verification |
|---|---|---|---|
| **M2.2.0-A** | `ParameterSlot` truncated 4×4/8×8 matrices to strings and lacked compiled math ASTs. | Full exact IEEE-754 row-major `coefficients[]` (16/64 entries), exact `matrixKind` (`zero`/`identity`/`permutation`/`hadamard4`/`householder8`/`generic` with 0 tolerance loss on `1e-7` perturbations), and pre-parsed `SafeMathAstNode` (`compiledAst`, zero `eval`/`new Function`). | `serialization.test.ts`, `m2_2_ir_qualification.json` |
| **M2.2.0-B** | CV parameter modulation was not bound per operation phase (`READ_STATE` vs `WRITE_STATE`), and schedule verifier did not check CV producer ordering. | Each `IROperation` binds only the `parameterSlotIds` consumed in its phase (e.g., `delayMs` in `READ_STATE`, `feedback` in `WRITE_STATE`). `verifyExecutionSchedule()` rejects any schedule where a CV `ROUTE_SIGNAL` follows its consumer. | `serialization.test.ts` (tampered CV order rejected) |
| **M2.2.0-C** | Conditional direct feedthrough (e.g., `allpass.gain = 0`) had no explicit compile-time conservative option or persisted assumption list. | Added `CompileOptions.conservativeCausality` and persisted `GraphIR.causalityAssumptions[]`. Exact mode compiles conditional loops and records assumptions; conservative mode assumes worst-case direct feedthrough and rejects as `ALGEBRAIC_CYCLE`. | `serialization.test.ts`, `parameters.test.ts` |
| **M2.2.0-D** | Unknown parameter names could silently fall back to hot-update classification. | Unknown parameter names on `classifyParameterUpdate()` and `executor.updateParameter()` strictly return `action: 'invalid_update'`, `applied: false`. | `parameters.test.ts`, `m2_2_parameter_lifecycle.json` |
| **M2.2.0-E** | Untrusted or malformed IR payloads (legacy v1, forged SHA-256, truncated matrices, NaN scalars, unsafe ASTs, negative capacities, null elements, reversed schedules) needed strict defensive validation. | Implemented deep `validateGraphIR()` and `validateGraphIRForExecution()` invoked on deserialization and `executor.prepare()`, returning structured diagnostics with zero uncaught exceptions. | `serialization.test.ts` (13 malformed/forged cases rejected cleanly) |
| **M2.2.0-F** | CI did not gate on executor suites, extended causal stability, or post-browser report consolidation, and artifact upload could be skipped on failure. | Upgraded `.github/workflows/ci.yml` with `test:executor`, `test:executor:stability:extended`, `report:m2-2`, `if: always()` artifact uploads, and a `consolidate-reports` job depending on `[verify, browser-verify]`. | `.github/workflows/ci.yml` |

---

## 2. Measured Qualification Results (`reports/m2_2_ir_qualification.json`)

- **Schema version enforced:** `2` (`UNSUPPORTED_IR_VERSION` emitted for Schema v1).
- **Round-trip bit-exactness:** `serializeGraphIR()` -> `deserializeAndValidateGraphIR()` preserves identical `compilationSignature`, identical `integrityHashSha256`, full 4×4/8×8 matrix coefficients (`0.5 + 1e-7` preserved verbatim), compiled math ASTs, and bit-exact audio output across fresh executors.
- **Compiler regression check:** All 24/24 compiler verification tests (`npm run test:compiler`) pass under Schema v2.

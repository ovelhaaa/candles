# CANDLES — Graph IR Serialization, Integrity Hashing & Conceptual C++ Mapping

**Milestone:** M2.1  
**Implementation:** `src/dsp/compiler/serialization/serializeIR.ts`, `src/dsp/compiler/utils/sha256.ts`  
**Example Artifacts:** `reports/ir_examples/*.ir.json` (all 9 factory presets)

---

## 1. Deterministic SHA-256 Signatures (Browser + Node Portable)

To ensure identical signatures in both Node.js and Chromium without importing `node:crypto`, `src/dsp/compiler/utils/sha256.ts` implements a verified pure-TypeScript FIPS 180-4 SHA-256 encoder plus `canonicalJsonStringify()` (recursive lexicographic key sorting, explicit `-0` normalization to `0`, and rejection of `NaN`/`Infinity`).

Every `CompiledGraphIR` carries four SHA-256 signatures:

| Signature Field | Semantic Coverage | Permutation-Invariant? |
|---|---|---|
| `sourceGraphSignature` | Normalized DSP nodes, parameter values, bypass flags, and canonical edges (excludes ReactFlow positions and UI styling). | **Yes** |
| `compilationSignature` | Lowered nodes, slots, routing descriptors, operations, dependencies, and compilation context (`sampleRate`, `memoryProfile`). | **Yes** |
| `scheduleSignature` | Canonical `orderedOpIds` and `criticalPathLength` (`null` when algebraic cycles prevent scheduling). | **Yes** |
| `integrityHashSha256` | Full canonical hash of the entire IR payload (excluding the `integrityHashSha256` field itself) for tamper detection on load. | **Yes** |

`tests/compiler/serialization.test.ts` proves that randomly permuting node and edge arrays across 10 independent trials produces bit-identical `sourceGraphSignature`, `compilationSignature`, `scheduleSignature`, and `integrityHashSha256`.

---

## 2. Strict Deserialization & Tamper Rejection

`deserializeCompiledGraphIR(jsonText)` enforces strict structural and cryptographic validation before accepting any IR payload:

1. **Malformed JSON Rejection:** Rejects syntactically invalid JSON or non-object roots.
2. **Prototype Pollution Guard:** Recursively scans parsed objects and rejects `__proto__`, `constructor`, and `prototype` keys.
3. **Schema & Semantics Validation:** Rejects unsupported `irSchemaVersion` (must be `1`) and unknown `temporalSemantics` (must be in `TEMPORAL_SEMANTICS_REGISTRY`).
4. **Integrity Hash Verification:** Recomputes canonical SHA-256 over the deserialized payload and rejects any modified byte/field (`integrityHashSha256` mismatch).
5. **Independent Schedule Re-Verification:** If `schedule !== null`, re-runs `verifyExecutionSchedule()` across all 6 causal invariants, rejecting forged or reordered schedules even if an attacker recomputed the hash.

All 9 factory presets pass serialize -> deserialize -> re-serialize canonical round-trip equality (`allRoundTripValid: true` in `reports/m2_1_preset_compilation.json`).

---

## 3. Conceptual Mapping to Future C++ / Native Backends (Documentation Only)

> **Scope Disclaimer:** M2.1 implements **zero C++, WASM, or MCU code generation**. Native backend emission is intentionally deferred until after M2.2 (JS Causal Execution Engine) and M2.3 (Acoustic Regression Qualification). This section documents how Graph IR v1 structs map cleanly to a future static C++20 DSP target without requiring IR redesign.

| Graph IR v1 Concept | Conceptual C++20 Layout (Future Post-M2.3 Target) |
|---|---|
| `IRSignalSlot[]` (aliased) | Fixed-size stack or member array `float sigL[N_ALIASED]; float sigR[N_ALIASED];` |
| `IRParameterSlot[]` | Flat POD struct `struct Params { float values[N_PARAMS]; float smoothed[N_PARAMS]; };` updated atomically per block. |
| `IRStateSlot[]` | Flat contiguous POD struct `struct ScalarState { double z1, z2; int32_t writeIdx; ... };` with zero heap pointers inside `processSample()`. |
| `IRBufferSlot[]` | Pre-allocated contiguous arena `float delayArena[TOTAL_SAMPLES];` partitioned by compile-time `(offset, capacity, mask)` constants derived from `bufferPolicy.ts`. |
| `CompiledRoutingDescriptor[]` | Unrolled weighted sums (`dst = srcA + srcB;`) in canonical fan-in order, avoiding dynamic pointer chasing. |
| `ExecutionSchedule.orderedOpIds` | Flat straight-line sequence inside `processSample(float inL, float inR, float& outL, float& outR)` executing `READ_STATE` -> `ROUTE_SIGNAL` -> `COMPUTE` -> `WRITE_STATE` with zero dynamic branches per node type. |
| `signatures.integrityHashSha256` | Embedded `constexpr char kIrIntegritySha256[]` header comment linking generated C++ directly to the validated JS IR artifact. |

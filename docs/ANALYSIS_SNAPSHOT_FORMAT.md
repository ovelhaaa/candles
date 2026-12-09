# Versioned Reproducible Analysis Snapshot Format (v2)

**Milestone:** M1.3.1 (M1.3.1-I & M1.3.1-J)  
**Implementation:** `src/dsp/analysis/comparison/snapshots.ts`, `src/dsp/analysis/comparison/abCompare.ts`, `src/project/projectFormat.ts`

---

## 1. Snapshot Kinds & Schema Versions

`AnalysisSnapshot` supports two explicit kinds without pretending that summary-only captures are re-executable:

| Field | `kind: 'reproducible'` (v2 default) | `kind: 'summary'` (compact or legacy M1.3 v1) |
|---|---|---|
| `snapshotVersion` | `2` | `1` (migrated M1.3) or `2` (compact summary) |
| `normalizedGraph` | Immutable deep-cloned `DspGraph` (executable) | Omitted (`undefined`) |
| `provenance.config` | Validated `AnalysisConfig` | Preserved historical config |
| `dspContractVersion` | Explicit contract schema version (`1`) | Optional |
| `acousticMetricsVersion` | `'m1.3.1'` | `'m1.3.0'` (legacy) or `'m1.3.1'` |
| `assetReferences` | Extracted external `audioFile` references | Optional |
| `diagnostics` | `SnapshotDiagnosticsSummary` (faults, validity, spectral coverage, adaptive & decay origin) | Optional |
| Re-executable? | **Yes** via `rerunReproducibleSnapshot()` | **No** (explicitly rejected with clear error) |

---

## 2. Parameterized DSP Graph Signature

`computeDspGraphSignature(graph, temporalSemantics)` computes a deterministic dual 32-bit FNV-1a 64-bit hex signature over:
- `graph.schemaVersion`
- `temporalSemantics` (e.g., `'legacy_jacobi_1sample'` vs future causal semantics)
- Sorted canonical nodes (`id`, `type`, `bypassed`, sorted `parameters`)
- Sorted canonical edges (`sourceNodeId`, `sourcePortId`, `targetNodeId`, `targetPortId`, stereo `routing`)

Visual editor properties (`position`, `selected`, viewport) are completely excluded, while changing `temporalSemantics` strictly produces a distinct signature so legacy and future M2 captures never collide.

---

## 3. Isolated Re-Execution (`rerunReproducibleSnapshot`)

Calling `rerunReproducibleSnapshot(snapshot)` (or clicking **Re-run** in the Compare tab):
1. Verifies `isReproducibleSnapshot(snapshot)` is true.
2. Deep-clones `snapshot.normalizedGraph` and validates `snapshot.provenance.config` via `assertValidAnalysisConfig`.
3. Executes `runAcousticAnalysisOnNormalizedGraph` completely in isolation without mutating the active Zustand editor graph or audio engine.
4. Returns `exactGraphSignatureMatch`, `maxMetricAbsDiff`, `maxMetricRelDiff`, and full `ABComparisonResult`.

---

## 4. A/B Comparison Methodological Compatibility (M1.3.1-J)

`compareAnalysisSnapshots(A, B)` audits compatibility across sample rate, excitation kind/amplitude, limiter mode, channel mode, stereo `primaryResponseMethod`, system classification, decay temporal origin/interpretation, spectral coverage mode/truncation/region, capture duration, `temporalSemantics`, `memoryProfile`, `acousticMetricsVersion`, runtime faults/recoveries/`invalid` validity, and delay buffer saturation hits.

Whenever any warning is present, `compatible = false` and `exploratoryOnly = true`. Percentage deltas (`deltaPct`) are strictly suppressed for dB, correlation, stereo width, invalid metrics, or near-zero baselines (`|a| < 1e-3`).

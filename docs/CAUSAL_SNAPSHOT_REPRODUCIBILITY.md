# Causal Snapshot Reproducibility & Legacy × Causal Comparison — Candles M2.3

Milestone M2.3 extends Candles's reproducible v2 snapshot contract (`src/dsp/analysis/comparison/snapshots.ts`) so causal acoustic measurements preserve both the immutable `normalizedGraph` AND the exact compiled `GraphIR` v2 artifact (`compiledIR`) with full compiler/executor provenance.

---

## Causal v2 Snapshot Contract

Every causal snapshot created by `createAnalysisSnapshot(result, name)` includes:
- `snapshotVersion: 2`
- `kind: 'reproducible'`
- `normalizedGraph: DspGraph` (immutable deep clone of the analyzed DSP graph)
- `compiledIR: GraphIR` (immutable deep clone of the compiled Graph IR v2 when `temporalSemantics === 'causal_topological_v1'`)
- `provenance`:
  - `temporalSemantics: 'causal_topological_v1'`
  - `compilerVersion: 'candles-compiler-m2.2.0'`
  - `executorVersion: 'candles-causal-executor-m2.2.0'`
  - `irSchemaVersion: 2`
  - `compilationSignature` (SHA-256)
  - `scheduleSignature` (SHA-256)
  - `conservativeCausality: boolean`
  - `sampleRate`, `durationSec`, `channelMode`, `excitation`, `limiterMode`

Legacy `snapshotVersion: 1` summary snapshots remain honestly typed as `kind: 'summary'` (never falsely upgraded or re-run).

---

## Two Explicit Causal Re-Execution Modes (`rerunReproducibleSnapshot`)

When re-running a causal v2 snapshot in isolation (without modifying the user's live editor graph), callers can choose between two explicit scientific replay modes:

1. **`reexecute_original_ir` (Default for Causal Snapshots with Embedded `compiledIR`)**:
   - Validates `compiledIR.irSchemaVersion === GRAPH_IR_SCHEMA_VERSION` (`2`).
   - Executes the exact embedded `compiledIR` directly on `CandlesCausalExecutor` without re-invoking the compiler.
   - Guarantees historical bit-exact execution even if compiler heuristics evolve in future milestones.
   - If the IR schema version is incompatible, returns honest `comparisonOutcome: 'incompatible'` instead of silently re-compiling.
2. **`recompile_historical_graph`**:
   - Re-compiles the embedded `normalizedGraph` with the current compiler and executes the freshly compiled IR.
   - Useful for testing whether compiler updates alter historical preset responses.

---

## Direct Legacy × Causal Comparison & Audible A/B Playback

`compareLegacyVsCausal()` (`src/dsp/analysis/comparison/semanticsCompare.ts`) renders the active graph under both `legacy_jacobi_1sample` and `causal_topological_v1` using identical excitation, sample rate, duration, and limiter settings, computing:
- Sample-accurate onset shift (`onsetDeltaSamples`, `onsetDeltaMs`)
- Total energy delta (`energyDeltaPct`)
- T20 / T30 / EDT / mixing-time deltas
- Exact RMS level-matching gain (`levelMatchCausalGainDb = 10 * log10(E_legacy / E_causal)`)
- Overlaid EDC and Magnitude Spectrum plots (`src/components/AnalysisPanel.tsx`)

### Synchronized Audible A/B Playback (`AudioEngine.startAudibleAB`)
- Loads both rendered stereo IRs into synchronized `AudioBufferSourceNode`s started on the exact same `AudioContext.currentTime`.
- Click-free 15 ms equal-gain crossfade toggles instantly between **A: Legacy** and **B: Causal v1**.
- **Explicit Gain Honesty**: Defaults to **Original Gain (0.00 dB)**; users can explicitly opt into **RMS Level-Matched**, which displays the exact applied dB offset (e.g., `-0.45 dB` for `Shimmer Echo`).

---

## Verification Evidence

- **`tests/integration/snapshotsAndMigration.test.ts` (`M2.3.12` & `M2.3.13`)**: Both `reexecute_original_ir` and `recompile_historical_graph` match bit-exact (`maxMetricAbsDiff === 0`, `exactGraphSignatureMatch === true`), and incompatible IR schema versions return `comparisonOutcome === 'incompatible'`.
- **Browser Qualification (`reports/m1_3_1_browser_verification.json`)**:
  - `allV2Reproducible: true`
  - `hasCausalSnapshotWithIR: true`
  - `snapshotRerunOk: true` (editor graph untouched)
  - `legacyVsCausalCardVisible: true`
  - `audibleAbControlsVisible: true`

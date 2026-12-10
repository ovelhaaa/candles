# Project Semantics & Explicit Causal Migration — Candles M2.3

Milestone M2.3 introduces explicit temporal semantics persistence in versioned Candles projects (`src/project/projectFormat.ts`) and a guided, non-destructive **Upgrade to Causal Execution** workflow (`src/components/CausalMigrationModal.tsx`).

---

## Core Policy: Explicit Migration, Never Silent

1. **Pre-M2.3 Projects Strictly Load as Legacy**:
   - Any saved project or imported JSON lacking `executionConfig` (or specifying `metadata.temporalSemantics: "legacy_jacobi_1sample"`) **always** loads with `runtimeEngine = 'legacy_jacobi_1sample'`.
   - Candles NEVER silently upgrades a legacy project to `causal_topological_v1`.
2. **Factory Presets Preserved Untouched**:
   - All 9 factory presets in `src/config/presets.ts` remain completely unmodified, guaranteeing `9/9 bit_exact` continuity against the M1.3.1 Golden Acoustic Baseline (`npm run baseline:verify`).
3. **Explicit `executionConfig` Persistence**:
   - Newly saved projects embed `executionConfig`:
     ```ts
     executionConfig: {
       temporalSemantics: 'legacy_jacobi_1sample' | 'causal_topological_v1',
       conservativeCausality: boolean,
       diagnosticLevel: 'off' | 'normal' | 'diagnostic',
       compilerVersion?: string,
       irSchemaVersion?: number,
       compilationSignature?: string,
     }
     ```
   - `metadata.temporalSemantics` is kept in sync with `executionConfig.temporalSemantics`.

---

## Explicit Migration Workflow (`analyzeProjectCausalMigration` & `CausalMigrationModal`)

When a user works on a `legacy_jacobi_1sample` project or preset, the TopBar and Compiler Inspector expose an explicit **Upgrade to Causal** button:

1. **Non-Mutating Compatibility Inspection**:
   - Runs `compileVisualGraph()` in isolation against the current visual graph without mutating any node, edge, or active runtime state.
   - If zero-delay algebraic cycles exist, the upgrade button is **blocked**, every algebraic cycle (`cycleId`, `nodeIds`, `explanation`) is listed in the modal, and offending nodes/edges are highlighted directly on the canvas. Candles never auto-inserts delays or removes edges.
2. **Acoustic & Audible A/B Preview (Before Confirming)**:
   - For causally compilable graphs, the modal offers a one-click **Compare Legacy × Causal** preview (3s impulse, Limiter OFF) displaying onset delta (`samples` and `ms`), T30/energy deltas, RMS level-match gain, and synchronized **Audible A/B Playback** (Original Gain vs explicitly labeled RMS level-matched).
3. **Explicit Confirmation & Non-Destructive Reversion**:
   - **Confirm Upgrade to Causal**: Explicitly switches `runtimeEngine` to `causal_topological_v1` (preserving the original graph topology untouched).
   - **Keep Legacy / Revert**: Users can cancel or switch back to `legacy_jacobi_1sample` at any time via the TopBar engine selector or modal.

---

## Verification Evidence

- **Headless Unit & Integration Tests (`tests/integration/snapshotsAndMigration.test.ts`)**:
  - Pre-M2.3 JSON without `executionConfig` loads strictly as `legacy_jacobi_1sample` (`M2.3.15`).
  - `upgradeProjectToCausal()` upgrades valid graphs cleanly while leaving the input project immutable, and rejects algebraic-cycle graphs with zero mutation (`M2.3.16`).
- **Real Browser Qualification (`reports/m1_3_1_browser_verification.json`)**:
  - `invalidImportRejectedAtomically: true`
  - `validImportReloadOk: true`
  - `preM23LoadedStrictlyAsLegacy: true`
  - `explicitMigrationModalOk: true`
  - Visual screenshot verified in `reports/screenshots/m2-3-migration-modal.png` (showing `IR v2 · 29 operations · sig c755e513cfa2`).

# Candles

**Candles** is a specialized visual DSP (Digital Signal Processing) design, compilation, and acoustic analysis laboratory focused on algorithmic reverberation and time-domain audio networks.

## Key Capabilities (Milestone M2.3)

- **Dual-Engine AudioWorklet Runtime (`legacy_jacobi_1sample` & `causal_topological_v1`)**:
  - **Legacy Jacobi (`legacy_jacobi_1sample`)**: Preserves the frozen `ReverbDspKernel` bit-exact (`9/9` factory presets verified against `reports/baselines/m1_3_1/`).
  - **Causal Topological v1 (`causal_topological_v1`)**: Runs compiled Graph IR Schema v2 plans through the authoritative `CandlesCausalExecutor` inside a bundled ES AudioWorklet, eliminating implicit 1-sample-per-edge latency while preserving primitive intrinsic delays.
  - **Dedicated Compiler Web Worker & Atomic Quantum-Boundary Swaps**: Compiles off-thread, validates memory preflight before allocation, swaps plans atomically on 128-sample boundaries (`state_preserving_swap`, `linear_crossfade`, or memory-safe `fade_out_swap_fade_in`), and retains the last valid active audio plan on algebraic cycles or compilation errors.
- **Acoustic Validation Lab & Synchronized Audible A/B**:
  - Independent engine selector (`Legacy Jacobi` / `Causal Topological v1`) and `conservativeCausality` toggle.
  - Schroeder EDT/T20/T30, octave-band RT60, 2×2 stereo transfer matrix, Normalized Echo Density (NED), mixing time, FFT/STFT spectrogram.
  - **Direct Legacy × Causal Comparison** with synchronized **Audible A/B Playback** (Original Gain vs explicitly labeled RMS Level-Matched mode).
  - **Causal Reproducible Snapshots (v2)** embedding `compiledIR`, supporting both `reexecute_original_ir` and `recompile_historical_graph`.
- **Explicit Versioned Project Semantics & Migration**:
  - Pre-M2.3 projects strictly load as `legacy_jacobi_1sample` (never silently migrated).
  - Explicit **Upgrade to Causal Execution** workflow inspects algebraic cycles without auto-modifying the graph, previews Legacy × Causal differences, and preserves the original project.
- **Compiler Inspector & Performance Monitor**:
  - Real-time visibility into selected vs active Worklet engine, lifecycle state (`ACTIVE`, `COMPILING`, `PREPARING`, `READY`, `TRANSITIONING`, `REJECTED`), active vs editing graph revisions (`ACTIVE≠EDIT`), render-quantum timing budget (with honest `clockAvailable` disclosure), and typed-array memory usage.

## Commands

```bash
# Development & Production Build
npm install
npm run dev
npm run build
npm run lint

# Test Suites
npm test                              # Core, DSP, Analysis & Persistence
npm run test:compiler                 # Graph IR & Causality Compiler
npm run test:executor                 # Causal Execution Engine (8 sub-suites)
npm run test:integration              # M2.3 Foundation Fixes, Protocol, Parity & Migration
npm run test:baseline                 # Legacy & Temporal Reference Fixtures

# Frozen Baselines (Read-Only Verification)
npm run baseline:verify               # Legacy m1_3_1 (9/9 bit-exact)
npm run baseline:verify:causal        # Causal m2_3_causal (9/9 bit-exact)

# Qualification & Browser Verification
npm run investigate:m2-3              # Shimmer, FDN-4 Density & 15s/30s/60s Stability
npm run report:m2-3                   # Generate M2.3 qualification JSON reports
npm run test:browser:causal           # Headless Chromium qualification (/ and /candles/)
```

## Documentation

Full technical reports and architecture guides for M2.3 are located under `docs/`:
- `docs/M2_3_FOUNDATION_FIXES.md`
- `docs/DUAL_ENGINE_RUNTIME_ARCHITECTURE.md`
- `docs/AUDIOWORKLET_INTEGRATION.md`
- `docs/RUNTIME_MESSAGE_PROTOCOL.md`
- `docs/REALTIME_PLAN_TRANSITIONS.md`
- `docs/PROJECT_SEMANTICS_MIGRATION.md`
- `docs/CAUSAL_SNAPSHOT_REPRODUCIBILITY.md`
- `docs/M2_3_BROWSER_QUALIFICATION.md`
- `docs/M2_3_ACOUSTIC_INVESTIGATIONS.md`
- `docs/M2_3_CAUSAL_BASELINE.md`
- `docs/M2_3_RESULTS.md`
- `docs/M3_ADVANCED_REVERB_PRIMITIVES_PLAN.md`

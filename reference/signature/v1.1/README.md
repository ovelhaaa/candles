# Candles Signature Reference DSP Package (`v1.1`)

- **Package ID:** `sig-v1-selective@1.0.0/pkg-1.1.0`
- **Algorithm:** `sig-v1-selective` (algorithmVersion `1.0.0`, packageFormatVersion `1.1.0`)
- **Effective Config Digest:** `d8f0192094b04e54c93686f70cef5a0a`
- **Extraction Tap:** `PRE_ABSORPTION_TAP`
- **Total Delay RAM:** `21936 B` (`21.42 KiB`)
- **Total Tracked Files (SHA-256 Verified):** `59`
- **Listening Status:** `LISTENING_QUALIFICATION_PENDING`
- **C++ Prototype Status:** `CPP_PROTOTYPE_PENDING`

## Layout
- `manifest.json` — Schema v1.1.0, provenance, versions, and full SHA-256 + byteLength table for EVERY JSON, binary PCM, and trace file.
- `graph.json` & `graph-ir.json` — Self-contained visual graph and compiled Graph IR v2 (independent of TypeScript presets).
- `effective-config.json` — Exact compiled delays, capacities, gains, SOS coefficients, Catmull-Rom & LUT oscillator specs, smoothing policy (12 ms / stride 32 absorption, 10 ms mod depth), and execution order.
- `matrices.json` — Exact row-major `A`, `B`, `C`, `D`, provable `sigma_max(A)` upper bound, and Hadamard fast-path spec.
- `delay-layout.json`, `absorption.json`, `modulation.json`, `parameter-contract.json`, `precision-contract.json`, `resource-inventory.json`.
- `fixture-index.json` & `fixtures/F01..F14.{meta.json,in.f32le.bin,out.f32le.bin}` — All 14 fixtures stored as integral planar IEEE-754 Float32 LE binary PCM (`[L_0..L_{N-1}, R_0..R_{N-1}]`) with full SHA-256 hashes and explicit Event Timelines.
- `traces/F04,F10,F11,F12,F13.trace.json` — Real `CausalExecutor` Reference Trace snapshots (BEFORE and AFTER per-sample states of `in_diff`, `stereoFdn`, modulation, DF2T shelves, and `out_diff`).
- `qualification/stability-evidence.json` — Evidence-bound LTV stability classification and Float32 core parity summary.

Legacy `reference/signature/v1/` is preserved untouched. Validate independently via `npm run reference:verify`.

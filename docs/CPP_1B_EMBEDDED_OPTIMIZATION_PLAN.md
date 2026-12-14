# CPP.1b Roadmap: Freeze Support, Embedded Optimization & Target Qualification

CPP.1 achieved **`NATIVE_REFERENCE_CORE_QUALIFIED`** (13/13 SHA-256 bit-exact on `ReferencePrecision`, `QUALIFIED` on `EmbeddedFloat32`, 0 heap allocations, 0 ASan/UBSan findings). The following concrete scope items are explicitly deferred to **CPP.1b / CPP.2**:

## 1. `STATIC_SAFE_FREEZE` Implementation & `F13_freeze_transition` Qualification (CPP.1b)

- Implement `STATIC_SAFE_FREEZE` inside `SignatureSelective<Precision>`:
  - Smooth modulation ramp-down to `0` (`modFreezeRampingToStatic`) before engaging lossless unitary feedback bypass (`effectiveFreeze`).
  - Mute/attenuate new injection cleanly during frozen sustain while conserving stored FDN energy via orthonormal Hadamard-4.
  - Smooth unfreeze ramp back to active 3-band absorption and modulation.
- Qualify `F13_freeze_transition` PCM and real executor trace to reach **`NATIVE_FULL_FEATURESET_QUALIFIED` (14/14 fixtures, 5/5 traces)**.

## 2. Embedded / Cortex-M7 Micro-Optimization (`EmbeddedFloat32` on Silicon)

- Evaluate optional power-of-two masked circular buffers (or unrolled 4-line SIMD/NEON/Helium/FPU inner loops) against the `21.42 KiB` packed RAM budget.
- Measure real hardware cycle counts, DTCM/ITCM placement, and cache behavior on physical **STM32H743** (480 MHz Cortex-M7) before ever claiming `HARDWARE_QUALIFIED`.
- Evaluate 1025-entry vs 4097-entry Float32 LUT ROM trade-offs (`4 KiB` vs `16 KiB` Flash) against acoustic sideband parity.

## 3. WebAssembly (`WASM`) & Browser AudioWorklet Integration (CPP.2)

- Compile the exact same `native/` core to WASM (Emscripten / Clang `wasm32`) without touching the frozen reference core.
- Cross-qualify WASM against `reference/signature/v1.1/` and Chromium AudioWorklet before claiming `WASM_QUALIFIED`.

## 4. Human Listening Qualification

- Use `native/build/release/signature_render` to render blind listening packs (dry/wet impulses, plucks, sustained chords, vocals, drums) comparing `ReferencePrecision`, `EmbeddedFloat32`, static vs modulated, and competing topologies.
- Until structured human listening completes, status remains **`LISTENING_QUALIFICATION_PENDING`**.

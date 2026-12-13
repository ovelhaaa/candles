# Candles Signature Reference DSP Package (`v1`)

- **Candidate:** `sig-v1-selective@1.0.0` (Signature Selective (Reference v1))
- **Effective Config Digest:** `bb0f1a9a3a8724065bc307e5884b57d9`
- **Extraction Tap:** `PRE_ABSORPTION_TAP`
- **Total Delay RAM:** `21936 B` (`21.42 KiB`)
- **Listening Status:** `LISTENING_QUALIFICATION_PENDING`

## Files
- `manifest.json` — Schema, provenance, versions, and canonical SHA/digest map.
- `graph.json` & `graph-ir.json` — Canonical visual graph and compiled Graph IR v2.
- `effective-config.json` — Exact compiled delays, capacities, gains, SOS coefficients, modulation plan, smoothing, and step-by-step processing order.
- `matrices.json` — Exact row-major `A`, `B`, `C`, `D`, provable `sigma_max(A)` upper bound, and Hadamard fast-path spec.
- `delay-layout.json` — Exact sample lengths, guard/headroom samples, and contiguous offset layout for static C++ allocation.
- `absorption.json` — Per-line cascaded 1st-order DF2T SOS coefficients and stability bounds.
- `modulation.json` — Selective 2-longest-lines cubic modulation spec, rates, phases, PRNG seeds, and LUT recommendations.
- `parameter-contract.json` — Common musical control contract (`mix`, `decay`, `damping`, `bassDecay`, `diffusion`, `modAmount`, `modRate`, `stereoWidth`, `size`, `preDelay`, `freeze`).
- `resource-inventory.json` — Separated Delay RAM, Instance RAM, Shared LUT RAM, Flash ROM, Scratch, I/O, Stack, and STM32H743/RP2350/ESP32-S3/ESP32-P4 profiles (silicon timing unmeasured).
- `fixtures/F01..F14.json` — 14 reproducible audio fixtures including internal FDN state checkpoints on `F04_center_impulse`.
- `metrics/float32-parity.json` — Float32 core emulation vs Float64 reference precision bounds.

See `docs/COMPACT_SIGNATURE_DSP_SPEC.md` and `docs/SIGNATURE_CPP_PROTOTYPE_PLAN.md` for full equations and C++ API guidance.

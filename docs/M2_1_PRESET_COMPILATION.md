# CANDLES — M2.1 Factory Preset Compilation Audit

**Milestone:** M2.1  
**Evidence Source:** `reports/m2_1_preset_compilation.json` and `reports/ir_examples/*.ir.json`  
**Compilation Context:** `48,000 Hz`, `blockSize = 128`, `flexible` & `compact` memory profiles, `causal_topological_v1` (compile-only)

---

## 1. Executive Summary

All **9 built-in factory presets** were compiled unmodified (zero preset mutations) through `compileVisualGraph()` at 48 kHz:

- **Causally valid & scheduled:** **9 / 9** (`compiledCausallyValidCount = 9`)
- **Legacy-only (blocked by algebraic cycles):** **0 / 9**
- **Independent 6-invariant schedule verification:** **9 / 9 PASS**
- **Canonical JSON round-trip & SHA-256 integrity verification:** **9 / 9 PASS**
- **Zero compiler diagnostics (`ERROR` or `WARNING`) across all 9 default presets.**

---

## 2. Per-Preset Compilation Matrix

| Preset ID | Preset Name | Nodes | Edges | IR Ops | Deps | Feedback SCCs | Algebraic Cycles | Critical Path | Flex 48k Buffers | Compact 48k Buffers | Schedule Signature (SHA-256 prefix) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `schroeder` | Schroeder Reverb | 8 | 10 | 24 | 48 | 5 | 0 | 9 | 84,216 B | 48,176 B | `e0cbb00a2a93cb32...` |
| `simple-delay` | Simple Echo | 4 | 4 | 9 | 13 | 1 | 0 | 5 | 172,864 B | 116,032 B | `89e685c82410d439...` |
| `fdn-reverb` | 4x4 FDN Reverb | 9 | 17 | 29 | 62 | 1 | 0 | 7 | 135,280 B | 61,552 B | `8b7f511c8e81dc2c...` |
| `chorus` | Simple Chorus | 5 | 5 | 11 | 15 | 1 | 0 | 7 | 26,952 B | 13,512 B | `886b7a9e9189b999...` |
| `early-reflections-diffusion` | Early Reflections & Diffusion | 7 | 7 | 19 | 33 | 3 | 0 | 11 | 60,944 B | 31,000 B | `6c388a8c0367132f...` |
| `shimmer-echo` | Shimmer Echo | 6 | 7 | 15 | 24 | 1 | 0 | 5 | 261,248 B | 175,616 B | `6b400abc95c6e6e1...` |
| `tape-echo` | Tape Echo | 8 | 9 | 18 | 23 | 1 | 0 | 11 | 230,464 B | 172,864 B | `12aeded654b71d6e...` |
| `shimmer-reverb` | Shimmer Reverb | 9 | 18 | 30 | 64 | 1 | 0 | 7 | 169,600 B | 104,712 B | `4d186a4af06760fe...` |
| `giant-space-fdn8` | Giant Space (FDN-8) | 15 | 32 | 54 | 152 | 1 | 0 | 9 | 554,960 B | 371,488 B | `181d52da70d2b09e...` |

---

## 3. Structural Observations Relevant to M2.2 Execution

1. **Schroeder Reverb (`schroeder`) & Early Reflections (`early-reflections-diffusion`):** Contain series Schroeder `allpass` diffusers (`g != 0`), which have direct feedthrough from input to output, **but** no external feedback loop closes around those allpasses — their internal feedback is strictly broken by `READ_STATE`/`WRITE_STATE` ($D \ge 1$). Therefore all 5 feedback SCCs in `schroeder` and 3 in `early-reflections-diffusion` are causally valid.
2. **4x4 FDN Reverb (`fdn-reverb`), Shimmer Reverb (`shimmer-reverb`), and Giant Space (`giant-space-fdn8`):** Each forms a single large causal feedback SCC coupling the orthogonal mixing matrix (`fdn4`/`fdn8`) with 4 or 8 active `delay` branches (`d1`..`d4` / `d1`..`d8`). All feedback paths cross active delay buffers. As verified in Playwright (`m2-1-compiler-cycle.png`), bypassing even a single delay branch (e.g., `d1`) immediately triggers `ALGEBRAIC_CYCLE` + `BYPASS_INVALIDATES_CAUSALITY` + `LEGACY_ONLY_GRAPH`.
3. **Shimmer Echo (`shimmer-echo`) & Shimmer Reverb (`shimmer-reverb`):** Both include `pitchShift` inside a feedback loop alongside a `delay` line; because the active `delay` line breaks the feedback loop with $D \ge 1$, the topology remains causally valid even when `pitchShift.mix < 1.0`. Both presets are honestly flagged `hasDataDependentOperations: true` (`pitch` grain phase logic) in `reports/m2_1_resource_planning.json`.
4. **Exported Example IRs:** Canonical, integrity-hashed IR JSON files for all 9 presets are stored under `reports/ir_examples/<preset-id>.ir.json`.

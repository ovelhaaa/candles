# Signature Selective C++17 Parameter Mapping & Reconciliation

Authoritative source of truth: `reference/signature/v1.1/effective-config.json` (frozen, immutable).

## Reconciled Musical-to-Internal Contract

During CPP.1.0 audit, three inconsistencies inside historical `parameter-contract.json` metadata (`damping` listed as `0.56` in controls and `0.59` in `defaultValues`; `modAmount` listed as `0.5` vs `1.0`; `decay` max listed as `12 s` vs `qualifiedDecayRangeSec: [0.35, 8]`) were formally reconciled against frozen `effective-config.json` without mutating the frozen package:

| Musical Control | Qualified Range | Reconciled Default | Exact Internal Mapping | Frozen Target (`effective-config.json`) |
|---|---|---|---|---|
| `decaySec` | `[0.35, 8.0] s` | `2.8 s` | `rt60Sec = decaySec` | `rt60Sec = 2.8` |
| `damping` | `[0.0, 1.0]` | `10/17` (`0.5882352941176471`) | `hfDecayRatio = 0.88 - 0.68 * damping` | `hfDecayRatio = 0.48` (exact) |
| `bassDecay` | `[0.5, 1.35]` | `1.05` | `lfDecayRatio = bassDecay` | `lfDecayRatio = 1.05` |
| `modAmount` | `[0.0, 1.0]` | `1.0` | `modDepthMs = min(modAmount * 0.45, 0.50)` | `modDepthMs = 0.45` (`21.6` samples on lines 2 & 3) |
| `modRateHz` | `[0.05, 2.0] Hz` | `0.42 Hz` | `lineRate_i = modRateHz * rateMult_i` (phase-continuous) | `modRateHz = 0.42` |
| `mix` | `[0.0, 1.0]` | `1.0` | Linear `(1-m, m)` or Equal-Power `(cos, sin)` | `dryMix = 0.0, wetMix = 1.0` |
| `freeze` | `false` only in CPP.1 | `false` | `true` -> `UpdateStatus::Unsupported` (no state mutation) | Deferred to CPP.1b |

## Validation & Smoothing Rules

1. **Atomic Validation**: `setParameters()` validates `freeze` (`Unsupported`) and finiteness (`Invalid`) across all fields before mutating any internal state.
2. **Clamping**: Finite out-of-range musical inputs clamp to the qualified envelope above and return `UpdateStatus::Clamped`.
3. **Smoothing Modes**:
   - `enableParamSmoothing = false` (frozen fixture replay): updates snap immediately on block boundaries (`F10`, `F11` bit-exact).
   - `enableParamSmoothing = true` (real-time hosts): absorption uses 12 ms one-pole smoothing on `gammaMid = 1/rt60`, `hfRatio`, `lfRatio` with 32-sample SOS update stride; modulation depth uses 10 ms per-sample one-pole smoothing; modulation rate updates phase increments continuously without resetting phase.

# Candles M3.4 — LTV Stability, Passivity & Audit Hardening Policy

## 1. M3.3 Audit Fixes (`M3.4.0-A` through `M3.4.0-G`)

Before adding LTV modulation, Candles M3.4 closed seven stability, honesty, and performance audit items from M3.3 (`reports/m3_4_m3_3_audit_fixes.json` — **7/7 PASS**):

| Item | Description | Measured Verification Result |
| :--- | :--- | :--- |
| `M3.4.0-A` | Exact analytical SOS peak magnitude (`computeExactSosPeakMagnitude`) + provable $\sigma_{\max}(A)$ upper bound + strict `isGuaranteedPassive` | Caught narrow high-Q resonance; on expansive $4\times 4$ matrix ($\sigma_{\max,\text{UB}} = 1.1200$), `isGuaranteedPassive = false` (grid-only checks never claim guaranteed passivity) |
| `M3.4.0-B` | $O(1)$ runtime parameter update guard without audio-thread SVD | Attempting `rt60Sec = 20.0` on expansive matrix ($\sigma_{\max,\text{UB}} = 1.1200$) was rejected (`applied: false`, `policyAction: REJECTED`, peak loop bound `1.11560 >= 1.0`), preserving prior valid state |
| `M3.4.0-C` | Zero-allocation control-rate absorption coefficient updates | `allocationsDuringProcess = 0` |
| `M3.4.0-D` | Explicit extraction tap convention in `StereoFdnLayout` | `extractionTapPosition = 'POST_ABSORPTION_TAP'` |
| `M3.4.0-E` | $O(1)$ bounded distributed Energy Flow resync | Verified accurate finite `storedBufferEnergy` & `readSignalRms` across all 4 lines |
| `M3.4.0-F` | Strict calibration band-retention guard | Verified `originallyValidBandsHz = [125..8000]`, `finalValidBandsHz = [125..8000]`, `lostBandsHz = []`, status `CALIBRATED` |
| `M3.4.0-G` | Adaptive IR capture partial-metric honesty flags | Explicit `mixingPartial` and `colorationPartial` booleans exposed on evaluation reports |

---

## 2. Strict Compiler & Import Rejection

Invalid modulation parameters are strictly rejected at compile/layout time (`INVALID_STEREO_FDN_MODULATION`) instead of silently clamped (`tests/modulation/regressionAndImport.test.ts`):
- Non-finite or negative `modDepthMs`
- `modRateHz <= 0` or `> 20 Hz`
- `modSeed < 1` or non-finite
- Out-of-range `modInterpolation`
- Mismatched `perLineDepthMs` or `perLineRateHz` array lengths ($\neq N$)

---

## 3. Freeze Under Modulation Policy (`M3.4.33`)

Lossless Freeze sets feedback absorption to unity ($g_i = 1.0$). Running unity-gain feedback simultaneously with an unqualified time-varying or stateful fractional delay risks subtle energy pumping over minutes of sustained freeze. Candles therefore enforces two strict policies:

1. **`STATIC_SAFE_FREEZE` (Orthogonal matrix + `integer` / `linear` / `cubic`)**: When Freeze is engaged, `causalExecutor.ts` smoothly ramps modulation depth `depthTarget[i] -> 0` and locks onto strictly static integer reads before sustaining unity-gain freeze. Verified non-divergent with zero clicks and zero non-finite samples.
2. **`MODULATED_FREEZE_REJECTED` (`allpassExperimental` or non-orthogonal matrix)**: Engaging Freeze while modulated with experimental 1st-order Thiran all-pass is explicitly rejected (`applied: false`, `policyAction: REJECTED`), preventing potential LTV energy gain (`1.00026 > 1.0` measured in `m3_4_allpass_fractional_delay_study.json`) from destabilizing a lossless loop.

---

## 4. Long-Duration Limiter-OFF Stability Stress Matrix (Up to 60 Seconds)

All 6 stress scenarios ran with the output limiter **OFF** (`limiter: 0`, `48 kHz`, `compact` profile, `reports/m3_4_stability_stress.json` — **6/6 PASS**):

| Stress Scenario | Duration | Excitation | Limiter | Peak Amplitude | Final-Second RMS (dB) | Non-Finite | Status |
| :--- | :---: | :--- | :---: | ---: | ---: | :---: | :---: |
| `fdn4_cubic_multiRate_5s_impulse` | `5 s` | Impulse | OFF | `0.46612` | `-140.24 dB` | `0` | **PASS** |
| `fdn4_linear_smoothRandom_15s_noise` | `15 s` | 2s Noise Burst | OFF | `0.34947` | `-240.00 dB` | `0` | **PASS** |
| `fdn4_cubic_smoothRandom_30s_antiphase` | `30 s` | 2s Anti-Phase Sine | OFF | `1.07117` | `-240.00 dB` | `0` | **PASS** |
| `fdn4_cubic_multiRate_60s_sine` | `60 s` | 3s Sustained Sine | OFF | `1.58928` | `-240.00 dB` | `0` | **PASS** |
| `fdn8_cubic_multiRate_30s_noise` | `30 s` | 2s Noise Burst | OFF | `0.30959` | `-240.00 dB` | `0` | **PASS** |
| `fdn4_creative_deep_15s_sine` (`2.2 ms @ 1.2 Hz`) | `15 s` | 3s Sustained Sine | OFF | `0.70437` | `-240.00 dB` | `0` | **PASS** |

Every scenario decayed smoothly toward silence with zero blow-ups, zero subnormal stalls, and zero non-finite values.

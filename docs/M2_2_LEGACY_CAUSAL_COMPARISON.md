# CANDLES — M2.2 Legacy vs Causal Acoustic Comparison

**Milestone:** M2.2  
**Evidence Reports:** `reports/m2_2_legacy_vs_causal_comparison.json`, `reports/m2_2_legacy_regression_check.json`  
**Protocol:** `48 kHz`, `5 s`, `128`-sample blocks, `stereo-matrix`, `limiterMode: 'off'`, `unitImpulse (1.0)`, `memoryProfile: 'flexible'`

---

## 1. Non-Destructive Legacy Regression Check (`m2_2_legacy_regression_check.json`)

Before comparing legacy vs causal behavior, the frozen M1.3.1 legacy golden baseline (`reports/baselines/m1_3_1/`) was verified strictly read-only:
- **Result:** **9/9 presets `bit_exact`** (`worstMaxSampleAbsDiff = 0`, `worstRmsError = 0`, all WAV SHA-256 hashes exact, zero runtime faults, frozen directory untouched).

---

## 2. Side-by-Side Legacy (`legacy_jacobi_1sample`) vs Causal (`causal_topological_v1`)

| Preset | Onset L (Leg -> Cau, $\Delta$ samp) | Energy Ratio (Cau/Leg) | T30 L Legacy (s) | T30 L Causal (s) | $\Delta$ T30 (s) | C50 Legacy -> Causal (dB) | Classification |
|---|---:|---:|---:|---:|---:|---:|---|
| Schroeder Reverb | `1 -> 0` (`-1`) | `1.0000` | 0.7534 | 0.7534 | `0.0000` | `8.570 -> 8.570` | `expected_causal_temporal_shift` |
| Simple Echo | `2 -> 0` (`-2`) | `1.0000` | 4.1733 | 4.1727 | `-0.0006` | `2.499 -> 2.499` | `expected_causal_temporal_shift` |
| 4×4 FDN Reverb | `2 -> 0` (`-2`) | `1.0000` | 1.0366 | 1.0348 | `-0.0018` | `0.498 -> 0.499` | `expected_causal_temporal_shift` |
| Simple Chorus | `2 -> 0` (`-2`) | `1.0000` | 0.2423 | 0.2423 | `0.0000` | `15.763 -> 15.763` | `expected_causal_temporal_shift` |
| Early Reflections & Diffusion | `2 -> 0` (`-2`) | `1.0000` | 0.2228 | 0.2226 | `-0.0002` | `20.721 -> 20.722` | `expected_causal_temporal_shift` |
| Shimmer Echo | `2 -> 0` (`-2`) | `1.1103` | 6.5030 | 5.9340 | `-0.5690` | `-0.365 -> -1.199` | `expected_causal_temporal_shift` |
| Tape Echo | `2 -> 0` (`-2`) | `1.0000` | 10.4620 | 10.4599 | `-0.0022` | `10.008 -> 10.008` | `expected_causal_temporal_shift` |
| Shimmer Reverb | `2 -> 0` (`-2`) | `1.0565` | 2.5681 | 2.3816 | `-0.1865` | `2.786 -> 2.149` | `expected_causal_temporal_shift` |
| Giant Space (FDN-8) | `5913 -> 5907` (`-6`) | `1.0005` | 2.7530 | 2.7511 | `-0.0019` | `-4.009 -> -4.012` | `expected_causal_temporal_shift` |

---

## 3. Physical & Scientific Interpretation

1. **Exact Implicit-Hop Elimination:** Every preset's impulse onset advances by the exact number of hops along its shortest path: `-1` sample on Schroeder, `-2` samples on standard dry+wet mixer topologies, and `-6` samples on `Giant Space (FDN-8)` (`5913 -> 5907`) where the signal traverses a 6-hop cascade without a dry bypass path.
2. **LTI & Static-Feedback Presets (`7/9`):** `Schroeder`, `Simple Echo`, `4×4 FDN`, `Simple Chorus`, `Early Reflections & Diffusion`, `Tape Echo`, and `Giant Space (FDN-8)` conserve total impulse energy within `0.05%` (`1.0000`–`1.0005`), with T30 shifting slightly downward by `0.0000`–`0.0022 s` solely because removing `+1` sample per hop slightly shortens each feedback loop period by a few samples.
3. **Time-Varying Granular Pitch-Shift Loops (`Shimmer Echo` & `Shimmer Reverb`):** Because `pitchShift` uses a dual-grain rotating read window inside a feedback loop, shifting the loop transit time by `-2` to `-3` samples changes the exact instant each feedback echo intersects the Hann window crossfade. This produces measurable, expected shifts in energy (`+11.0%` on Shimmer Echo, `+5.7%` on Shimmer Reverb) and decay time (`T30: 6.503 -> 5.934 s` and `2.568 -> 2.382 s`). Both remain completely finite, stable over 30 s limiter-OFF, and fault-free.
4. **Provisional Causal Baseline:** Metadata and Float32 WAV SHA-256 fingerprints for all 9 presets under `causal_topological_v1` are recorded in `reports/baselines/m2_2_causal/manifest.json` (binary WAVs deferred until M2.3 qualification).

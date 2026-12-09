# Candles M1.3.1 — Golden Acoustic Baseline (`legacy_jacobi_1sample`)

## 1. Purpose

This document records the **Golden Acoustic Baseline** captured under **Milestone M1.3.1 — Acoustic Integrity & Release Qualification** for all 9 built-in Candles presets and 4 complementary sample-rate / operating-mode configurations.

The primary role of this baseline is to establish a bit-reproducible, cryptographically hashed (`SHA-256`), scientifically qualified acoustic reference under the current `legacy_jacobi_1sample` execution semantics **before** Milestone M2 introduces the causal Graph Compiler and topological scheduler.

> **Workspace Git Metadata Note:** No `.git` metadata directory is present in this workspace snapshot, so `HEAD` commit SHA is recorded honestly as `null` in `reports/baselines/m1_3_1/manifest.json`. The reference baseline commit cited in the milestone specification is `a9a7729e43ac70633ea41ea349a89883fea5550b`.

---

## 2. Canonical Reference Protocol

All 9 primary Golden Baseline captures in `reports/baselines/m1_3_1/presets/` were generated using the exact same deterministic protocol:

| Parameter | Value |
| --- | --- |
| Runtime Version | `candles-m1.3.1` |
| Acoustic Metrics Version | `m1.3.1` |
| Temporal Semantics | `legacy_jacobi_1sample` |
| Sample Rate | `48,000 Hz` |
| Capture Duration | `5.0 s` (`240,000` samples/channel) |
| Block Size | `128` samples |
| Channel Mode | `stereo-matrix` (3-pass: real simultaneous dual-channel + L-only + R-only) |
| Output Limiter Mode | `off` (reference linear analysis mode; internal preset nodes preserved) |
| Memory Profile | `flexible` |
| Excitation | `unitImpulse`, `amplitude = 1.0`, `seed = 1337` |
| Spectral Coverage Mode | `full` (no 65,536-sample silent truncation; FFT size `262,144`, `100%` IR coverage) |
| STFT Spectrogram Mode | `combinedEnergy` ($P_L + P_R$, FFT `2048`) |
| Initial DSP State | Zeroed deterministic (`resetState: true`, parameter smoothing disabled) |
| Reference Audio Export | Uncompressed 2-channel IEEE-754 `Float32` WAV (`1,920,044` bytes each) |

Regeneration command:

```bash
npm run report:m1-3-1
```

Verification command (bit-exact determinism + M2 temporal reference fixtures):

```bash
npm run test:baseline
```

---

## 3. Golden Baseline — All 9 Factory Presets (`48 kHz`, `5.0 s`, Limiter OFF)

All 9 presets executed with **0 runtime faults**, **0 non-finite outputs**, **0 overflow recoveries**, **0 buffer limit hits**, and **100% full-IR spectral coverage** (`fftSize = 262,144`, `isTruncated = false`, `primaryResponseMethod = simultaneous_capture`, `renderPassCount = 3`).

| Preset ID | System Class | Validity | Peak (L/R) | EDT L (s) | T20 L (s) | T20 $R^2$ | T30 L (s) | C50 (dB) | C80 (dB) | $T_s$ (ms) | Mixing Time (ms) | Late NED | L/R Corr | Graph Signature |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `schroeder` | `LTI` | `valid` | `1.000` | `0.8820` | `0.7151` | `0.9947` | `0.7534` | `+8.57` | `+11.05` | `17.04` | unreached | `0.4697` | `1.000` | `181a84842e19c3d6` |
| `simple-delay` | `LTI` | `valid` | `1.000` | `5.4087` | `4.3278` | `0.9375` | `4.1733` | `+2.50` | `+2.50` | `168.77` | unreached | `0.0033` | `1.000` | `fbc102641fef4a91` |
| `fdn-reverb` | `LTI` | `valid` | `1.000` | `1.0310` | `1.0139` | `0.9989` | `1.0366` | `+0.50` | `+2.99` | `69.71` | `772.5` (high) | `0.9495` | `1.000` | `e50dc191fb186309` |
| `chorus` | `LTV` | `valid_with_caveats` | `0.700` | `0.2509` | `0.2490` | `0.8887` | `0.2423` | `+15.76` | `+22.00` | `14.31` | unreached | `0.0000` | `1.000` | `eb2600003ec00351` |
| `early-reflections-diffusion` | `LTI` | `valid` | `0.700` | `null` | `0.2591` | `0.9694` | `0.2228` | `+20.72` | `+32.01` | `2.23` | unreached | `0.0000` | `1.000` | `1311103ee8ffb900` |
| `shimmer-echo` | `LTV` | `valid_with_caveats` | `0.800` | `7.3844` | `9.8317` | `0.1566` | `6.5030` | `-0.37` | `-0.37` | `299.75` | unreached | `0.0077` | `1.000` | `bbba904f7f1bd161` |
| `tape-echo` | `NONLINEAR` | `valid_with_caveats` | `1.000` | `null` | `10.0041` | `0.9633` | `10.4620` | `+10.01` | `+10.01` | `75.04` | unreached | `0.0859` | `1.000` | `e5ee582b4340733a` |
| `shimmer-reverb` | `LTV` | `valid_with_caveats` | `0.800` | `2.8901` | `2.5431` | `0.9987` | `2.5681` | `+2.79` | `+4.51` | `80.12` | `1610.0` (low) | `0.5550` | `1.000` | `ccbf8ab1b05fd805` |
| `giant-space-fdn8` | `NONLINEAR` | `valid_with_caveats` | `0.878` | `3.1646` | `2.6790` | `0.9980` | `2.7530` | `-4.01` | `-3.91` | `228.01` | `1960.0` (medium) | `0.7056` | `1.000` | `1224f051f3267109` |

### Key Scientific Notes on Validity & Caveats

- `chorus`, `shimmer-echo`, and `shimmer-reverb` are classified as **`LTV`** (active LFO delay modulation or active pitch-shifter resampling) and therefore carry `valid_with_caveats` because metrics reflect the specific excitation and initial modulation phase rather than a stationary LTI transfer function.
- `tape-echo` and `giant-space-fdn8` contain active internal `clamp` waveshaping stages even with output limiter OFF, so they are classified as **`NONLINEAR`** (`valid_with_caveats`). Additionally, `tape-echo` exhibits a very long low-frequency tail (`T20 ≈ 10.00 s`) that is honestly flagged as `truncated` at `5.0 s` (`endLevelDb = -35.7 dB`).
- `early-reflections-diffusion` and `tape-echo` report `EDT = null` where direct/early energy drops too sharply or discontinuously to fit a valid 0 to -10 dB regression, rather than fabricating `0.0 s`.

---

## 4. Octave-Band T20 Reference (`48 kHz`, Channel L)

Computed via 4th-order cascaded RBJ second-order sections in Float64 (diagnostic filterbank; not IEC 61260 / ISO 3382 certified):

| Preset ID | 63 Hz | 125 Hz | 250 Hz | 500 Hz | 1 kHz | 2 kHz | 4 kHz | 8 kHz |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `schroeder` | `0.9601` | `0.8877` | `0.8546` | `0.8619` | `0.8768` | `0.8268` | `0.8021` | `0.6244` |
| `simple-delay` | `4.2849` | `4.3055` | `4.3165` | `4.3221` | `4.3250` | `4.3264` | `4.3272` | `4.3275` |
| `fdn-reverb` | `1.1261` | `1.1003` | `1.0961` | `1.0817` | `1.0996` | `1.0903` | `1.0825` | `1.0100` |
| `chorus` | `0.2359` | `0.2480` | `0.2487` | `0.2568` | `0.2623` | `0.2657` | `0.2666` | `0.2554` |
| `early-reflections-diffusion` | `0.1905` | `0.2152` | `0.2532` | `0.2525` | `0.2322` | `0.2519` | `0.2519` | `0.2646` |
| `shimmer-echo` | `7.4468` | `7.7003` | `8.4450` | `8.8689` | `9.3293` | `9.5746` | `9.6953` | `9.7750` |
| `tape-echo` | `12.3428` | `12.2642` | `11.8960` | `11.1836` | `8.8095` | `5.3842` | `3.6579` | `null` |
| `shimmer-reverb` | `1.6616` | `2.1062` | `2.4039` | `2.7967` | `2.5211` | `2.5934` | `2.5750` | `2.5304` |
| `giant-space-fdn8` | `2.8314` | `2.9478` | `2.8977` | `2.8397` | `2.8598` | `2.8669` | `2.8415` | `2.6577` |

---

## 5. Reference Float32 WAV Artifacts & SHA-256 Digests

Stored in `reports/baselines/m1_3_1/presets/` (`240,000` stereo Float32 frames, `1,920,044` bytes each):

| Preset ID | Relative Path | SHA-256 Digest |
| --- | --- | --- |
| `schroeder` | `presets/schroeder_48k_float32.wav` | `2f62bb99fa0f3f106748a0d97db90c16a15f4f480476f5b9c201037216dab78a` |
| `simple-delay` | `presets/simple-delay_48k_float32.wav` | `4d5e83aa60a13cdb5ec4a92b0a1788fc1d85e1f37459fb658eccc671b5f0f0c0` |
| `fdn-reverb` | `presets/fdn-reverb_48k_float32.wav` | `1937940cead6b49eee57cd2f9b6b4b10636ce943afe94903c999f48014e4a790` |
| `chorus` | `presets/chorus_48k_float32.wav` | `67adf45e5e81a0f017235dadd68417713b78eeb4f80c59ec0a499a5bff8a7207` |
| `early-reflections-diffusion` | `presets/early-reflections-diffusion_48k_float32.wav` | `96a2152eb969fea1d4b366a544fb50d7111c2db1cd4cf78bef94d6cbd4aa9c46` |
| `shimmer-echo` | `presets/shimmer-echo_48k_float32.wav` | `94f74bd7f843896fac040a358d044ecaf0cbb083a36838d514293a7b3c92df0a` |
| `tape-echo` | `presets/tape-echo_48k_float32.wav` | `b21779193abb2351186a8cc980e541a91d4c38bb9aaa6c4f3df650ee1828f210` |
| `shimmer-reverb` | `presets/shimmer-reverb_48k_float32.wav` | `e6c216b9f69ef0f637deae8244dde83a9e349de095164a7977de28468bae0908` |
| `giant-space-fdn8` | `presets/giant-space-fdn8_48k_float32.wav` | `7c69747180bc618395c2c2455164a195c60c903cd85d5ff4d7046f8dcfdf0f2c` |

---

## 6. Complementary Sample Rates & Nonlinear/LTV Captures

Recorded in `reports/baselines/m1_3_1/complementary_rates_and_modes.json`:

| Capture Label | Preset | Sample Rate | Duration | System Class | Validity | Response Method | T20 L (s) | Full-IR FFT Size | Truncated | Faults |
| --- | --- | ---: | ---: | --- | --- | --- | ---: | ---: | --- | ---: |
| `fdn_44_1k_lti` | `fdn-reverb` | `44,100 Hz` | `3.0 s` | `LTI` | `valid` | `single_pass` | `1.0161` | `262,144` | `false` | `0` |
| `fdn_96k_lti` | `fdn-reverb` | `96,000 Hz` | `3.0 s` | `LTI` | `valid` | `single_pass` | `1.0139` | `524,288` | `false` | `0` |
| `fdn_48k_limiter_on_nonlinear` | `fdn-reverb` | `48,000 Hz` | `2.0 s` | `NONLINEAR` | `valid_with_caveats` | `simultaneous_capture` | `1.0327` | `131,072` | `false` | `0` |
| `shimmer_48k_ltv` | `shimmer-reverb` | `48,000 Hz` | `3.0 s` | `LTV` | `valid_with_caveats` | `simultaneous_capture` | `2.5431` | `262,144` | `false` | `0` |

Notice that at `96 kHz` (`3.0 s` = `288,000` samples), the M1.3.1 full-IR spectral policy automatically scales the FFT to `524,288` (`100%` IR coverage, zero truncation) rather than silently truncating at `65,536` (`0.68 s` at `96 kHz`).

---

## 7. Continuity Comparison: M1.3 vs M1.3.1

From `reports/m1_3_1_baseline_comparison.json` (zero DSP primitive math was modified in M1.3.1):

| Preset ID | M1.3 Duration | M1.3.1 Duration | M1.3 Class | M1.3.1 Class | M1.3 T20 L (s) | M1.3.1 T20 L (s) | $\Delta$ T20 (s) |
| --- | ---: | ---: | --- | --- | ---: | ---: | ---: |
| `schroeder` | `4 s` | `5 s` | `LTI` | `LTI` | `0.7151` | `0.7151` | `0.0000` |
| `simple-delay` | `4 s` | `5 s` | `LTI` | `LTI` | `4.3277` | `4.3278` | `+0.0001` |
| `fdn-reverb` | `6 s` | `5 s` | `LTI` | `LTI` | `1.0139` | `1.0139` | `0.0000` |
| `chorus` | `4 s` | `5 s` | `LTV` | `LTV` | `0.2490` | `0.2490` | `0.0000` |
| `early-reflections-diffusion` | `4 s` | `5 s` | `LTI` | `LTI` | `0.2591` | `0.2591` | `0.0000` |
| `shimmer-echo` | `4 s` | `5 s` | `LTV` | `LTV` | `9.8317` | `9.8317` | `0.0000` |
| `tape-echo` | `4 s` | `5 s` | `NONLINEAR` | `NONLINEAR` | `9.5843` | `10.0041` | `+0.4198` (5s vs 4s window on ~10s tail) |
| `shimmer-reverb` | `6 s` | `5 s` | `LTV` | `LTV` | `2.5431` | `2.5431` | `0.0000` |
| `giant-space-fdn8` | `6 s` | `5 s` | `NONLINEAR` | `NONLINEAR` | `2.6790` | `2.6790` | `0.0000` |

All 7 presets whose tails complete inside 4 s match M1.3 to `0.0000 s` (and `simple-delay` within `0.0001 s`), confirming zero unintended DSP runtime regression.

---

## 8. M2 Temporal Reference Fixtures (`M1.3.1-N`)

To quantify the exact behavioral changes when M2 replaces `legacy_jacobi_1sample` with a causal topological scheduler, 8 deterministic reference fixtures were recorded in `reports/m1_3_1_m2_reference_manifest.json` and locked by `tests/baseline/m2TemporalFixtures.test.ts` (M2 itself is **not** implemented in M1.3.1):

| Fixture ID | Graph Signature | Observed `legacy_jacobi_1sample` Hits | Expected Future Causal M2 Semantics |
| --- | --- | --- | --- |
| `feedforward_1hop_vs_3hop` | `a7a55e259436d63c` | `sample 2: 0.5`, `sample 4: 0.5` | Single summed impulse `1.0` at sample `0` (zero path-length skew) |
| `explicit_delay_1ms_hop_offset` | `32f3162a057f5520` | `sample 50: 1.0` | Exact nominal delay `1.0` at sample `48` (`1.0 ms @ 48 kHz`) |
| `causal_delay_feedback_cycle` | `e653c176029ea702` | `2: 1.0`, `52: 0.5`, `102: 0.25` | Valid causal feedback cycle with exact `48`-sample period (`0, 48, 96, ...`) |
| `zero_delay_algebraic_cycle` | `f3c36430ae57ca94` | `2: 1.0`, `4: 0.5`, `6: 0.25`, ... | Rejected as algebraic zero-delay loop (or explicit `z^-1` migration) |
| `mixed_scc_delay_plus_instantaneous_subcycle` | `3698b362df5b29b8` | `2: 1.0`, `4: 0.25`, `6: 0.0625`, ... | Rejected because instantaneous subgraph retains `mix -> g -> mix` cycle |
| `bypassed_delay_instantaneous_feedthrough` | `88b1f8d662439ed8` | `sample 2: 1.0` | Bypassed delay is 0-sample feedthrough; cannot break algebraic cycles |
| `allpass_nonzero_gain_direct_feedthrough` | `24f93dd0f6fb06e9` | `sample 2: -0.7`, `sample 98: 0.51` | Direct feedthrough `-g*x[n]` active when `g != 0` (`sample 0: -0.7`) |
| `allpass_zero_gain_no_direct_feedthrough` | `2604df0772537a85` | `sample 98: 1.0` | Degenerates to pure delay line when `g == 0` (`sample 96: 1.0`) |

# Compact Signature — Authoritative Executable DSP Specification

> **Auto-Generated From Compiled Plan (M3.5.0-B / M3.5.56)** — Do NOT edit numerical tables by hand.
> Verified automatically by `tests/m3_5/foundationIntegrity.test.ts`. Any divergence between this specification and the compiled `CausalExecutor` fails qualification.

- **Candidate ID:** `sig-v1-selective` (version `1.0.0`)
- **Canonical Effective Config Digest:** `bb0f1a9a3a8724065bc307e5884b57d9`
- **Compiler / Executor / IR:** `candles-compiler-m2.2.0` / `candles-causal-executor-m2.2.0` / `2`
- **Sample Rate / Reference Block Size:** `48000 Hz` / `128 frames`
- **Temporal Semantics:** `causal_topological_v1` (`compact` memory profile)
- **Extraction Tap Position (Verified Against Executor):** `PRE_ABSORPTION_TAP`
- **Listening Qualification Status:** `LISTENING_QUALIFICATION_PENDING`

---

## 1. Signal Topology & Exact Execution Order

Node execution order: `fdn (stereoFdn) -> fdn (stereoFdn) -> fdn (stereoFdn) -> in (audioIn) -> in_diff (diffuserBank) -> in_diff (diffuserBank) -> out (audioOut) -> out (audioOut) -> out_diff (diffuserBank) -> out_diff (diffuserBank)`

### Modulated Runtime Path (Verified Against `src/dsp/executor/runtime/causalExecutor.ts`)
- 1. Input diffuser (in_diff): 3-stage stereo Schroeder all-pass chain
- 2. stereoFdn READ_STATE: smooth per-line modDepthCurr[i] toward target (or 0 if freeze requested)
- 3. stereoFdn READ_STATE: for each active line i (modLineMask bit i == 1 & modDepthCurr[i] > 0): advance LUT sine or SmoothRandom modulator q_i in [-1, 1], clamp dInst = m_i + q_i * modDepthCurr[i] within [minD_i, maxD_i], read causal Catmull-Rom cubic sample u_i (inactive lines read static integer delay m_i)
- 4. stereoFdn PRE_ABSORPTION_TAP extraction: wetL = sum_i C[0,i]*u_i, wetR = sum_i C[1,i]*u_i
- 5. stereoFdn COMPUTE: combine dryMix * (D * x_in) + wetMix * (wetL, wetR)
- 6. stereoFdn WRITE_STATE: apply per-line cascaded DF2T SOS absorption H_i(z) to u_i -> f_i (with control-rate 16-sample smoothed coefficient updates when RT60/ratios change)
- 7. stereoFdn WRITE_STATE: apply Hadamard butterfly A * f -> aOut_i; add stereo injection B * x_in; write to buf[off_i + ptr_i] and advance ptr_i
- 8. Output diffuser (out_diff) -> audioOut (masterGain)

### Freeze Path (`STATIC_SAFE_FREEZE` · `LOSSLESS_UNITARY`)
- 1. Runtime guard verifies freezeEligibility === FREEZE_SUPPORTED (sigma_max_UB <= 1 + 1e-6) and modFreezePolicy === STATIC_SAFE_FREEZE
- 2. On freeze=1: target modulation depth ramps smoothly to 0 via depthAlpha while absorption stays active (modFreezeRampingToStatic = 1)
- 3. Once max(modDepthCurr) < 1e-4: effectiveFreeze activates, modulation snaps to 0 (static integer read), absorption H_i(z) is bypassed (f_i = rawDelayed[i]), and stereo input injection is muted
- 4. On freeze=0: absorption & input injection resume immediately and modulation depth ramps smoothly back to target

---

## 2. Diffuser Stages (Exact Compiled Values)

### Input Diffuser (`in_diff`, 3 stages, seed `3308`, stereoSpread `0.36`)
- Nominal gain: `0.63`, pattern: `alternating`, strategy: `primeOriented`
- Stage gains: `[0.63, -0.63, 0.63]`
- Left delays (samples @ 48000 Hz): `[101, 191, 349]`
- Right delays (samples @ 48000 Hz): `[102, 192, 353]`
- Stereo delay RAM: `5224 B` (`5.10 KiB`)
- Per-stage equation: `For each stage k: d = buf[read]; v = x + g_k * d; y = d - g_k * v; buf[write] = v`

### Output Diffuser (`out_diff`, 2 stages, seed `3318`, stereoSpread `0.42`)
- Nominal gain: `0.56`, pattern: `alternating`, strategy: `primeOriented`
- Stage gains: `[0.56, -0.56]`
- Left delays (samples @ 48000 Hz): `[83, 251]`
- Right delays (samples @ 48000 Hz): `[86, 256]`
- Stereo delay RAM: `2768 B` (`2.70 KiB`)

---

## 3. True Stereo FDN-4 Layout & Matrices

- **Matrix Family:** `hadamard` (Hadamard fast path: `true`)
- **Extraction Tap:** `PRE_ABSORPTION_TAP` (for `absorptionModeIndex >= 1`, `C` extracts raw delayed `u_i[n]` BEFORE per-line SOS absorption `H_i(z)` in `WRITE_STATE`)
- **Provable Matrix Bound:** `sigma_max(A) <= 1` (`ORTHOGONAL_DEFECT`, orthogonality error `0`)
- **Freeze Eligibility:** `FREEZE_SUPPORTED` (`LOSSLESS_UNITARY`)
- **Sign Convention:** Row-major A[r*N+c], B[r*2+ch], C[ch*N+c], D[outCh*2+inCh]; Hadamard scale = 1/sqrt(N) = 0.5 for N=4
- **Output Stage:** `masterGain = 0.9`, `limiterEnabled = false`

| Line | Nominal Delay (smp) | Nominal (ms) | Guard (smp) | Headroom (smp) | Capacity (smp) | Mod Active | Depth (ms) | Rate (Hz) | Initial Phase |
| --- | ---: | ---: | ---: | ---: | ---: | :---: | ---: | ---: | ---: |
| 0 | 467 | 9.729 | 4 | 2 | 477 | NO | 0.000 | 0.3485 | 0.0000 |
| 1 | 661 | 13.771 | 4 | 2 | 671 | NO | 0.000 | 0.4598 | 0.2500 |
| 2 | 947 | 19.729 | 4 | 24 | 979 | YES | 0.450 | 0.3822 | 0.5000 |
| 3 | 1327 | 27.646 | 4 | 24 | 1359 | YES | 0.450 | 0.4895 | 0.7500 |

### Exact Matrices (Row-Major)
- **A (4×4):** `[0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5]`
- **B (4×2):** `[0.653281, 0.270598, 0.270598, 0.653281, -0.270598, 0.653281, -0.653281, 0.270598]`
- **C (2×4):** `[0.5, 0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5]`
- **D (2×2):** `[0, 0, 0, 0]`

---

## 4. Per-Line Three-Band Shelving Absorption (`THREE_BAND_RT60` · `firstOrderShelf`)

- **Nominal Target:** `RT60 = 2.8 s`, `LF ratio = 1.05` (`xover = 240 Hz`), `HF ratio = 0.48` (`xover = 3000 Hz`)
- **Static Stability Class:** `GUARANTEED_PASSIVE_SUFFICIENT` (static loop bound `0.9774`, max pole radius `0.96911683`)
- **LTV Stability Class:** `LTV_EMPIRICALLY_QUALIFIED` *(static loop bound is NOT a general LTV Lyapunov proof)*

| Line | Sec1 b0 | Sec1 b1 | Sec1 a1 | Sec2 b0 | Sec2 b1 | Sec2 a1 | Max Pole | F32 Err (dB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 0.9763006 | -0.9460841 | -0.9690848 | 0.9785451 | -0.6503065 | -0.6717614 | 0.9690848 | 0.00000 |
| 1 | 0.9666214 | -0.9366975 | -0.9690920 | 0.9697683 | -0.6430089 | -0.6732405 | 0.9690920 | 0.00000 |
| 2 | 0.9525267 | -0.9230290 | -0.9691027 | 0.9569729 | -0.6323843 | -0.6754114 | 0.9691027 | 0.00000 |
| 3 | 0.9341170 | -0.9051761 | -0.9691168 | 0.9402334 | -0.6185111 | -0.6782777 | 0.9691168 | 0.00000 |

---

## 5. Complete Resource Inventory (M3.5.0-H — Shared Tables Accounted Explicitly)

| Category | Bytes | KiB | Notes |
| --- | ---: | ---: | --- |
| Total Delay Buffer RAM (in_diff + FDN + out_diff) | 21936 | 21.42 | Mono FDN + stereo diffusers (Float32) |
| Total Instance TypedArray RAM | 25417 | 24.82 | Instance delay + state + smoothing arrays |
| Instance States & Coefficients | 4057 | 3.96 | DF2T filter states, SOS coeffs, modulator state |
| Shared Sine LUT RAM (Current JS Float64 4097-pt) | 32776 | 32.01 | Shared across instances; explicitly accounted |
| Planned C++ Flash ROM LUT (512-interval Float32) | 2052 | 2.00 | `const float[513]` in Flash (0 B SRAM) + Q32 phase |
| Scratch Buffers | 192 | 0.19 | Working vectors per sample |
| Reference Audio I/O Buffers (128 frames stereo) | 2048 | 2.00 | 4 × 128 × 4 B |
| Estimated Call Stack | 1024 | 1.00 | Conservative `processBlock()` estimate |
| Peak Transition Memory | 15192 | 14.84 | Double-buffered coefficient/param update |
| Analytical Modulation FLOPs / sample | 46 | — | 2/4 lines (cubic), 0 trig calls |

---

## 6. Reference Fixtures & Float32 Parity

All **14 reference fixtures** (`F01_silence` through `F14_long_stress`) plus internal FDN checkpoints are stored in `reference/signature/v1/fixtures/`.

| Float32 Parity Fixture | Max Abs Err | RMS Err | SNR (dB) | Correlation | Onset Parity | Energy Dev (dB) | Pass |
| --- | ---: | ---: | ---: | ---: | :---: | ---: | :---: |
| `F04_center_impulse_fdn_core` | 1.6391e-7 | 7.4246e-9 | 119.86 | 1 | EXACT | 0.000002 | PASS |
| `F06_seeded_noise_fdn_core` | 4.7684e-7 | 6.2017e-8 | 119.5 | 1 | EXACT | 0.000001 | PASS |


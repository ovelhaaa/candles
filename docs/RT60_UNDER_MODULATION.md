# Candles M3.4 — RT60 Behavior Under Modulation & Ensemble Calibration

## 1. Nominal Delay Preservation Invariant

Absorption filters $H_i(z)$ in `stereoFdn` are designed strictly from each line's **nominal integer delay** $m_{i,0}$ — never from the larger allocated circular buffer capacity `capacity_i = m_{i,0} + headroom_i + guard_i`. This guarantees that increasing modulation headroom or switching between `compact` and `flexible` memory profiles never perturbs the baseline RT60 calibration.

## 2. Empirical RT60 Shift Under Modulation (`reports/m3_4_rt60_under_modulation.json`)

Evaluated on the Compact Signature Three-Band FDN-4 architecture (`target RT60 = 2.0 s`, `hfDecayRatio = 0.45`, `lfDecayRatio = 1.15`, `lfCrossover = 240 Hz`, `hfCrossover = 3200 Hz`, 4-phase ensemble @ `48 kHz`):

| Configuration | Broadband T30 (s) | 1 kHz T30 (s) | 4 kHz T30 (s) | 8 kHz T30 (s) |
| :--- | ---: | ---: | ---: | ---: |
| `Static 3-Band Reference` | `1.515` | `1.802` | `1.175` | `0.977` |
| `Modulated Linear (0.45 ms)` | `1.775` | `1.789` | `1.031` | **`0.701`** (`-28.3%`) |
| `Modulated Cubic (0.45 ms)` | `1.690` | `1.821` | `1.173` | **`0.914`** (`-6.5%`) |
| `Modulated SmoothRandom Cubic (0.55 ms)` | `1.673` | `1.834` | `1.191` | **`0.928`** (`-5.0%`) |

### Key Acoustic Findings
1. **Mid-Band Stability (`1 kHz`)**: Both `cubic` multi-rate sine (`1.821 s`) and `cubic` smoothRandom (`1.834 s`) hold 1 kHz decay within `~1–2%` of the static reference (`1.802 s`).
2. **High-Frequency Preservation (`4 kHz` & `8 kHz`)**: With `linear` interpolation, 8 kHz T30 drops by `-28.3%` on top of the intentional shelf damping (`0.977 s -> 0.701 s`), audibly darkening the tail. With `cubic` Catmull-Rom, 4 kHz is virtually identical (`1.173 s` vs `1.175 s`) and 8 kHz stays within `-5.0%` to `-6.5%`.
3. **Broadband T30 Lift**: Notice that broadband Schroeder T30 rises slightly (`1.515 s -> 1.67–1.69 s`) when modulation is turned on, because breaking up coherent anti-phase modal cancellations in the static 4-line FDN smooths the broadband EDC slope so it tracks the true `1 kHz` target (`~1.8 s`) more faithfully!

---

## 3. Strictly Passive `MODULATED_ENSEMBLE_CALIBRATION`

`runModulatedEnsembleCalibration()` (`src/dsp/modulation/ltvLab.ts`) performs bounded coordinate refinement over multi-phase LTV ensemble captures and tags every output `MODULATED_ENSEMBLE_CALIBRATION`.

- **Strict Passivity Invariant**: Every candidate step is checked against `analyzeAbsorptionStability()`. Candles **never** pushes per-line absorption gains above `1.0` to "undo" linear interpolator HF roll-off (`passivePreserved = true` verified in `reports/m3_4_rt60_under_modulation.json`).
- **Recommendation**: For bright tails where accurate 8 kHz RT60 matters, select `cubic` Catmull-Rom interpolation rather than over-driving HF shelf gains on `linear` interpolation.

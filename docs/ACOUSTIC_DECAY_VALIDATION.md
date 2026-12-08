# Acoustic Decay Validation — Analytical Reference Fixtures

**Quantitative Report:** `reports/m1_3_reference_fixtures.json`  
**Test Suites:** `tests/analysis/decay.test.ts`, `tests/analysis/fixtures.ts`

---

## 1. Validation Methodology

To prevent circular validation (testing an analyzer solely against DSP graphs whose true decay is unknown), Candles validates its Schroeder EDC, OLS regression, truncation detector, and octave-band estimators against **closed-form analytical signals** generated independently of `ReverbDspKernel`:

$$h(t) = e^{-\frac{\ln(1000)}{T_{60}} t} \implies h(t)^2 = 10^{-6 t / T_{60}}$$

At $t = T_{60}$, instantaneous energy has decayed by exactly $-60.0\text{ dB}$, and the exact continuous Schroeder integral from $t$ to $\infty$ also decays linearly at $-60/T_{60}\text{ dB/s}$.

---

## 2. Measured Accuracy on Ideal Exponential Decays (48 kHz)

Acceptance criterion: `< 2%` relative error across `0.25 s` to `10.0 s`.

| Target $T_{60}$ (s) | Capture (s) | Measured EDT (s) | EDT Err (%) | Measured T20 (s) | T20 Err (%) | Measured T30 (s) | T30 Err (%) | $R^2$ (T30) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0.25 | 2.00 | 0.25000 | 0.0000% | 0.25000 | 0.0000% | 0.25000 | 0.0000% | 1.000000 |
| 0.50 | 2.00 | 0.50000 | 0.0000% | 0.50000 | 0.0000% | 0.50000 | 0.0000% | 1.000000 |
| 1.00 | 2.00 | 1.00000 | 0.0000% | 1.00000 | 0.0000% | 1.00000 | 0.0000% | 1.000000 |
| 2.00 | 2.90 | 2.00000 | 0.0000% | 2.00000 | 0.0000% | 2.00000 | 0.0001% | 1.000000 |
| 5.00 | 7.25 | 5.00000 | 0.0000% | 5.00000 | 0.0000% | 5.00000 | 0.0001% | 1.000000 |
| 10.00 | 14.50 | 10.00000 | 0.0000% | 10.00000 | 0.0000% | 9.99999 | 0.0001% | 1.000000 |

- **Maximum observed relative error:** **`0.0001%`** (far below the `2.0%` criterion).

---

## 3. Sample-Rate & Pre-Delay Invariance

### Sample-Rate Invariance ($T_{60} = 2.0\text{ s}$)
| Sample Rate (Hz) | EDT (s) | T20 (s) | T30 (s) | T30 Rel. Error (%) |
| --- | --- | --- | --- | --- |
| 44,100 | 2.00000 | 2.00000 | 2.00000 | 0.0000% |
| 48,000 | 2.00000 | 2.00000 | 2.00000 | 0.0000% |
| 96,000 | 2.00000 | 2.00000 | 2.00000 | 0.0000% |

### Pre-Delay Invariance ($T_{60} = 1.5\text{ s}$, Pre-Delay = `200 ms`)
- **Detected Pre-Delay:** `200.000 ms`
- **Measured T20:** `1.50000 s`
- **Measured T30:** `1.50000 s` (`0.0000%` error)

---

## 4. Multi-Slope, Two-Band, Truncation & Invalid Signals

### Double-Slope Decay ($T_{\text{fast}} = 0.4\text{ s}$, $T_{\text{slow}} = 3.2\text{ s}$, slow mix gain $0.35$)
- **Measured EDT:** `1.7135 s`
- **Measured T20:** `3.1008 s`
- **Measured T30:** `3.1554 s` ($R^2 = 0.99938$)
- Correctly separates rapid early energy drop (`EDT`) from late coupled tail (`T30`).

### Two-Band Frequency-Dependent Decay (`250 Hz @ 3.0 s` + `4 kHz @ 0.6 s`)
Acceptance criterion: `< 5%` band error.
- **250 Hz band measured T20:** `3.0000 s` (`0.0001%` relative error)
- **4000 Hz band measured T20:** `0.6002 s` (`0.0374%` relative error)

### Truncation Detection ($T_{60} = 8.0\text{ s}$ captured for only `1.5 s`)
- **Status:** `truncated` (`isTruncated: true`)
- **End Level:** `-10.42 dB`; **Final EDC:** `-19.50 dB`
- **T30 Valid:** `false` (`valueSec: null`) — prevents finite-window backward integration from reporting an artificially shortened `T30`.

### Degenerate & Invalid Signals (Zero-False-Value Guarantee)
| Fixture | Status | T20 (`valueSec`) | T30 (`valueSec`) |
| --- | --- | --- | --- |
| Silence (all zeros) | `silent` | `null` | `null` |
| Pure Dirac impulse ($\delta[0]$) | `insufficient_dynamic_range` | `null` | `null` |
| Exponentially diverging signal | `diverging` | `null` | `null` |

# M1.3 Controlled Scientific Experiments

**Quantitative Report:** `reports/m1_3_experiments.json`  
**Automated Regression Suite:** `tests/analysis/analysisExtended.test.ts`  
**Conditions:** `sampleRate = 48,000 Hz`, `limiterMode = 'off'`, deterministic offline `ReverbDspKernel` (`candles-m1.3.0`).

---

## Experiment A — Feedback / Decay Gain vs. Reverberation Time

**Hypothesis:** Increasing the feedback scalar gain `fdn4.decay` in the `4×4 FDN Reverb` (orthogonal Hadamard matrix, fixed delay lengths, limiter OFF) monotonically increases broadband `EDT`, `T20`, `T30`, and Center Time `Ts`, while lowering music clarity `C80`.

| `fdn4.decay` | Capture (s) | EDT (s) | T20 (s) | T20 $R^2$ | T30 (s) | T30 $R^2$ | C80 (dB) | $T_s$ (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `0.60` | 6.0 | 0.6162 | 0.4586 | 0.98874 | 0.4603 | 0.99648 | +10.09 | 26.84 |
| `0.70` | 6.0 | 0.7865 | 0.6424 | 0.99635 | 0.6483 | 0.99872 | +6.52 | 42.35 |
| `0.80` | 6.0 | 1.0310 | 1.0139 | 0.99887 | 1.0366 | 0.99937 | +2.99 | 69.71 |
| `0.85` | 6.0 | 1.3274 | 1.4016 | 0.99951 | 1.4210 | 0.99974 | +1.06 | 94.58 |
| `0.90` | 10.0 | 1.9721 | 2.1488 | 0.99977 | 2.1929 | 0.99974 | -1.21 | 141.43 |
| `0.93` | 10.0 | 2.8144 | 3.1252 | 0.99972 | 3.1806 | 0.99978 | -2.94 | 199.57 |

**Verdict:** **Confirmed (`monotonicT20Verified: true`)**. As `decay` rises from `0.60` to `0.93`, `T20` grows strictly monotonically by **6.81×** (`0.4586 s` $\rightarrow$ `3.1252 s`) with near-ideal exponential linearity ($R^2 > 0.999$ for `decay >= 0.85`), while `C80` drops monotonically from `+10.09 dB` to `-2.94 dB` and $T_s$ increases from `26.84 ms` to `199.57 ms`.

---

## Experiment B — Loop Lowpass Damping vs. Frequency-Dependent Decay

**Hypothesis:** Lowering the cutoff frequency of per-line 1-pole lowpass filters inside a `4×4` Hadamard FDN (`decay = 0.86`, delays `29.7, 37.1, 41.3, 47.9 ms`, `4.5 s` capture) progressively shortens high-frequency (`4 kHz`, `8 kHz`) reverberation time relative to low-frequency (`250 Hz`) decay, monotonically reducing the $T_{20}(4\text{ kHz}) / T_{20}(250\text{ Hz})$ ratio.

| LPF Cutoff (Hz) | Broadband T20 (s) | 250 Hz T20 (s) | 1 kHz T20 (s) | 4 kHz T20 (s) | 8 kHz T20 (s) | Ratio 4 kHz / 250 Hz |
| --- | --- | --- | --- | --- | --- | --- |
| `16,000` | 1.4066 | 1.6753 | 1.6123 | 1.1209 | 0.7006 | `0.6690` |
| `8,000` | 1.3692 | 1.6670 | 1.5095 | 0.8171 | 0.4352 | `0.4902` |
| `4,000` | 1.3388 | 1.6417 | 1.3016 | 0.4996 | 0.2814 | `0.3043` |
| `2,000` | 1.2836 | 1.5553 | 0.9991 | 0.2933 | 0.2014 | `0.1886` |
| `1,500` | 1.2740 | 1.4966 | 0.8210 | 0.2524 | 0.2276 | `0.1686` |
| `800` | 1.2192 | 1.2581 | 0.4538 | 0.1983 | 0.1785 | `0.1576` |

**Verdict:** **Confirmed (`monotonicHfToLfRatioDropVerified: true`)**. The `4 kHz / 250 Hz` decay ratio drops strictly monotonically from `0.6690` at `16 kHz` down to `0.1576` at `800 Hz`, while broadband `T20` shifts much more mildly (`1.4066 s` $\rightarrow$ `1.2192 s`) because low-frequency energy dominates the broadband sum—illustrating why octave-band decay analysis is indispensable for diagnosing reverb brightness and damping.

---

## Experiment C — Series All-Pass Diffusion vs. Echo Density

**Hypothesis:** Cascading `0` to `4` mutually prime Schroeder all-pass diffusers (`g = 0.68`, delays `5.1, 7.9, 11.3, 15.7 ms`) ahead of a single `37 ms` comb filter (`feedback = 0.82`, `damping = 0.1`, `1.5 s` capture) dramatically increases Abel & Huang Normalized Echo Density (`NED`) while leaving broadband decay time nearly invariant.

| All-Pass Stages | Mean Late NED | Peak NED | Broadband T20 (s) |
| --- | --- | --- | --- |
| `0` (raw comb) | `0.0234` | `0.0643` | `1.0854` |
| `1` | `0.0815` | `0.1178` | `1.0893` |
| `2` | `0.2610` | `0.3769` | `1.1013` |
| `3` | `0.5260` | `0.7356` | `1.1255` |
| `4` | `0.8164` | `0.9408` | `1.1455` |

**Verdict:** **Confirmed (`densityIncreaseOver2xVerified: true`)**. Mean late NED rises **34.9×** (`0.0234` $\rightarrow$ `0.8164`) and peak NED rises **14.6×** (`0.0643` $\rightarrow$ `0.9408`) across `0` to `4` all-pass stages, while broadband `T20` remains tightly anchored near `1.09–1.15 s` (expected small increase from the finite energy spread of the diffuser cascade).

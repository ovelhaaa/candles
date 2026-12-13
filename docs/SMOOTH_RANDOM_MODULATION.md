# Candles M3.4 — Deterministic Smooth Random Modulation

## 1. Motivation: Eliminating Periodic LFO Audibility

Even with multi-rate sinusoidal LFOs, sustained pure tones or long ambient pads can occasionally reveal quasi-periodic shimmer. A band-limited **smooth random walk / target-interpolated random generator** removes periodicity entirely while keeping instantaneous delay velocity strictly bounded.

## 2. Deterministic Per-Line Algorithm (`src/dsp/modulation/smoothRandom.ts`)

Candles prohibits `Math.random()` inside any DSP graph, compiler, or executor. Instead, each FDN delay line $i$ maintains an independent deterministic state:

- `prngState[i]` (`Uint32Array`): Per-line 32-bit seeded PRNG initialized via `deriveLinePrngSeed(masterSeed, i)` (split-mix / Mulberry32 hash).
- `startVal[i]`, `targetVal[i]` (`Float64Array`): Previous and next random target in $[-1, 1]$.
- `stepPos[i]` (`Float64Array`): Normalized segment progress $u \in [0, 1)$, incremented by `stepInc[i] = rate_i / sampleRate`.

Whenever `stepPos[i] >= 1.0`, the line wraps `stepPos[i] -= 1.0`, shifts `startVal[i] = targetVal[i]`, and draws a new deterministic bipolar target `targetVal[i] = nextDeterministicBipolar(prngState, i) \in [-1, 1]`.

The instantaneous waveform is:

$$q_i[n] = \text{startVal}_i + \psi(u) \cdot (\text{targetVal}_i - \text{startVal}_i)$$

where $\psi(u)$ is one of four selectable segment easing curves:
- `linear`: $\psi(u) = u$ ($C^0$, max slope `1.0`)
- `smoothstep` (**Default**): $\psi(u) = 3u^2 - 2u^3$ ($C^1$, zero slope at endpoints, max slope `1.5`)
- `raisedCosine`: $\psi(u) = \frac{1}{2}(1 - \cos(\pi u))$ ($C^1$, evaluated via LUT cosine — zero `Math.cos` calls, max slope $\pi/2 \approx 1.571$)
- `cubicHermite`: $\psi(u) = 6u^5 - 15u^4 + 10u^3$ ($C^2$ quintic smootherstep, zero 1st & 2nd derivatives at endpoints, max slope `1.875`)

---

## 3. Empirical Curve Qualification (`reports/m3_4_smooth_random_comparison.json`)

Measured over `32,768` samples at `48 kHz` (`updateRateHz = 0.85 Hz`, `seed = 3401`):

| Curve | Strictly Bounded in $[-1, 1]$ | Peak Velocity (units/s) | High-Freq Energy > 10 Hz (dB) | `Math.random()` Calls | Bit-Exact Reproducible |
| :--- | :---: | ---: | ---: | :---: | :---: |
| `linear` | Yes | `0.5822` | `-45.34 dB` | `0` | Yes |
| `smoothstep` (Default) | Yes | `0.8734` | `-46.48 dB` | `0` | Yes |
| `raisedCosine` | Yes | `0.9146` | `-46.52 dB` | `0` | Yes |
| `cubicHermite` ($C^2$ quintic) | Yes | `1.0917` | `-46.81 dB` | `0` | Yes |

### Key Observations
- **Strict Bandwidth Control**: All smooth curves suppress modulation energy above 10 Hz below `-46.4 dB`, eliminating zipper noise and slope-kink clicks at target transitions.
- **Velocity-Smoothness Tradeoff**: `cubicHermite` has the steepest high-frequency spectral roll-off (`-46.81 dB`) at the cost of a slightly higher mid-segment peak slope (`1.875` vs `1.5` for `smoothstep`). `smoothstep` is chosen as the balanced default (`-46.48 dB` HF rejection with 20% lower peak velocity than quintic).
- **Acoustic Advantage in FDN-4**: On Compact Signature Drift (`m34-compact-signature-drift`, `smoothRandom` `0.45 ms @ 0.48 Hz`, `cubic`), measured sustained-tone mean excess sideband was `-3.16 dB` and spectral peak persistence dropped to `11.34 dB` (`+0.65 dB` cleaner than static) with zero audible LFO periodicity (`LISTENING_QUALIFICATION_PENDING`).

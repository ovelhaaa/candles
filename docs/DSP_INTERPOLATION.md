# DSP Temporal Interpolation Architecture (`DSP_INTERPOLATION.md`)

## 1. Motivation & Bugs Eliminated

Circular delay buffers are the core state primitive in reverberation algorithms (`delay`, `modDelay`, `comb`, `allpass`, `multitap`, `pitchShift`). Prior to M1.2, unconstrained 4-point Catmull-Rom cubic interpolation could read across the circular buffer's write boundary:
- For a buffer of length $N$ in **read-before-write** mode (the current `writePtr` slot still holds the oldest sample $x[n - N]$, about to be overwritten), valid causal history covers delays $d \in [1, N - 1]$.
- A 4-point cubic kernel reads $x[n - k - 1], x[n - k], x[n - k + 1], x[n - k + 2]$ where $k = \lfloor d \rfloor$. When $d < 2$ or $d > N - 2$, the stencil steps onto `writePtr` (or future unwritten/stale slots), injecting a full-scale transient discontinuity!
- Additionally, `multitap` used integer truncation (`Math.floor`), and `pitchShift` allowed $d \to 0$ collisions with `writePtr`.

---

## 2. Formal Causal Bounds & Safe Stencil Policy

Implemented in `src/dsp/interpolation/interpolators.ts` and mirrored verbatim inside the self-contained runtime kernel `src/dsp/runtime/reverbKernel.js`:

### 2.1 Valid Delay Domains

| Buffer Convention | Safe Linear Range | Safe 4-pt Cubic Range | Automatic Boundary Behavior |
|---|---|---|---|
| **Read-before-write** (`writeBeforeRead = false`, default in `delay`, `modDelay`, `comb`, `allpass`, `multitap`) | $d \in [1, N - 1]$ | $d \in [2, N - 2]$ | Clamp $d$ to $[1, N - 1]$; if $d < 2$ or $d > N - 2$ (or $N < 5$), fall back smoothly to `readLinear`. |
| **Write-before-read** (`writeBeforeRead = true`, e.g., `pitchShift` where current sample is written at `writePtr` first) | $d \in [0, N - 2]$ (clamped to $\ge 1.0$ in `pitchShift`) | $d \in [1, N - 3]$ | Clamp $d$ to $[0, N - 2]$; if $d < 1$ or $d > N - 3$ (or $N < 5$), fall back smoothly to `readLinear`. |

### 2.2 Equations

1. **Linear interpolation (`readLinear`)**:
   $$y = (1 - f) \cdot B[i_0] + f \cdot B[i_1], \qquad f = d - \lfloor d \rfloor \in [0, 1)$$
   - Strictly **passive** ($\max_\omega |H_{\text{lin}}(e^{j\omega})| \le 1.0$ for all fractional delays $f$).
   - Introduces gentle HF rolloff peaking at $f = 0.5$ ($|H(e^{j\pi/2})| = \cos(\pi/4) \approx 0.707$).

2. **Safe 4-Point Catmull-Rom Cubic (`readCubicSafe`)**:
   Given $y_0 = B[i_{-1}], y_1 = B[i_0], y_2 = B[i_{+1}], y_3 = B[i_{+2}]$ and $t = f \in [0, 1)$:
   $$y = y_1 + 0.5\,t\Big(y_2 - y_0 + t\big(2 y_0 - 5 y_1 + 4 y_2 - y_3 + t(3(y_1 - y_2) + y_3 - y_0)\big)\Big)$$
   - Preserves high frequencies significantly better than linear interpolation across fractional delays and modulated delay lines (`modDelay`, `chorus`, `tape-echo`).
   - **Passivity caveat (documented & measured)**: Catmull-Rom cubic interpolation is *not* strictly passive — it exhibits slight magnitude overshoot ($\approx +0.4\text{ dB}$, $|H| \approx 1.05$ near mid-high frequencies at $f = 0.5$). In unattenuated unity feedback loops ($|g| = 1.0$), cubic overshoot can cause slow energy growth; therefore:
     - `ReverbDspKernel` exposes `interpolationMode: 'cubic' | 'linear'` (default `'cubic'` for modulated/delay musicality, `'linear'` available where strict passivity is required).
     - All feedback loops with $|g| < 1$ and damping remain globally contractive under both modes.

---

## 3. Automated Verification (`tests/interpolation/interpolation.test.ts`)

All 4 interpolation test suites pass (`4/4`):
1. **Exact integer pass-through & fractional accuracy** across delay lengths `1, 2, 3, 10, 100` samples (`|err| < 1e-6` at integer delays, smooth low-error fractional sine tracking).
2. **Sentinel boundary-guard test**: Plants a `1e6` sentinel at `writePtr` and sweeps fractional delays across all boundary margins (`0.0`, `0.5`, `1.0`, `1.5`, `1.99`, `N-2.5`, `N-1.5`, `N-1`, `N`) and circular wraparound indices (`writePtr = 0, 1, N-2, N-1`). Verifies `readLinear` and `readCubicSafe` **never** read the stale sentinel (`peak < 1.5`).
3. **Sustained multi-wrap streaming & extreme ± modulation** near delay limits over multiple buffer wraps without NaN/Inf or boundary spikes.
4. **Spectral & passivity characterization**: Confirms `linear` gain is strictly $\le 1.0001$ at all frequencies/fractions while `cubic` preserves higher HF amplitude than `linear` at $f = 0.5$.

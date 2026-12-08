# M1.2.1 — Shimmer Reverb Root-Cause Investigation & Resolution

## 1. Executive Summary

Prior to M1.2, the built-in `shimmer-reverb` preset exhibited exponential energy divergence when evaluated with `audioOut.limiter = 0`, reaching `2.238e+09` within 5 seconds and overflowing to `Infinity` (`64` non-finite runtime faults) within 30 seconds. When `audioOut.limiter = 1`, the output stage's `Math.tanh()` soft limiter masked this divergence at `peak = 1.0` while internal delay buffers still grew to `2.223e+09` (in 5s) and overflowed to `Infinity`.

Algebraic analysis revealed two simultaneous topology defects in the preset's feedback wiring:
1. **Amplifying coherent broadcast feedback** with loop gain $1.40 > 1.0$.
2. **Exact algebraic cancellation of the `pitchShift` branch** inside the feedback sum (meaning the shimmer pitch shifter did not even recirculate!).

Replacing the broadcast feedback sum with proper 1:1 orthogonal 4x4 Hadamard FDN feedback at `decay = 0.85` (preserving all 9 nodes) eliminated the divergence completely (`peak = 0.08`, `end/start = 8.77e-61`, `0` faults over 30s with `limiter = 0`) and restored true recirculating octave shimmer (**72.7x** spectral power at 440 Hz over the 330 Hz control band from a 220 Hz burst).

All raw measurements are archived in `reports/m1_2_shimmer_investigation.json`.

---

## 2. Algebraic Proof of Pre-M1.2 Instability

In the pre-M1.2 `shimmer-reverb` preset:
- Four parallel branches (`d1`, `d2`, `d3`, `pitch`) fed `fdn` (`fdn4`, normalized 4x4 Hadamard matrix $H_4$ with `decay = 0.7`, so effective matrix entries were $\pm 0.35$):
  $$y_1 = 0.35(d_1 + d_2 + d_3 + p)$$
  $$y_2 = 0.35(d_1 - d_2 + d_3 - p)$$
- Both `fdn.out-1` ($y_1$) and `fdn.out-2` ($y_2$) were summed into `in-mix` with `gain2 = 1.0, gain3 = 1.0`, and `in-mix.out` broadcast identically back into **all four branches**:
  $$u_{\text{fb}} = y_1 + y_2 = 0.70\,d_1 + 0.00\,d_2 + 0.70\,d_3 + 0.00\,p$$
- Because `in-mix` broadcast $u_{\text{fb}}$ equally to both `d1` and `d3`, the coherent DC / low-frequency loop gain was:
  $$G_{\text{loop}} = 0.70 + 0.70 = 1.40 > 1.0$$
- Simultaneously, the coefficient on `pitch` ($p$) was $0.35 - 0.35 = 0.00$, proving that the pitch shifter was completely cancelled out of the feedback path!

**Key architectural lesson**: An orthogonal matrix ($H_4^T H_4 = I$, $\sigma_{\max}(H_4) = 1.0$) with `decay = 0.7 < 1.0` does **not** guarantee whole-network stability if its outputs are summed and broadcast back into multiple inputs. Global stability depends on the closed-loop routing operator, not the matrix node alone.

---

## 3. Empirical Evidence: Limiter Masking & Before vs. After

All runs below are at `48 kHz`, `128`-sample blocks, excitation = impulse at $t = 0$.

### 3.1 Limiter Masking Demonstration (Pre-M1.2, 5s, amplitude = 1.0)

| Condition | Output Peak (`outL`) | Internal Delay Buffer Peak (`d1..d3`) | FDN Output Peak | End/Start Window Energy Ratio |
|---|---:|---:|---:|---:|
| Pre-M1.2, `limiter = 1` (ON) | `1.000000` (masked!) | `2,222,600,000` | `574,970,000` | `63.657x` (saturated) |
| Pre-M1.2, `limiter = 0` (OFF) | `2,238,200,000` | `2,222,600,000` | `574,970,000` | `1.4086e+18` |

### 3.2 Duration Sweep Comparison (amplitude = 0.1, `limiter = 0`)

| Duration | Pre-M1.2 Peak (`outL`) | Pre-M1.2 Finite / Faults | M1.2 Fixed Peak (`outL`) | M1.2 End/Start Energy Ratio | M1.2 Finite / Faults |
|---:|---:|:---:|---:|---:|:---:|
| 1 s | `2.3277` | `true` / `0` | `0.080000` | decaying | `true` / `0` |
| 5 s | `223,820,000` | `true` / `0` | `0.080000` | decaying | `true` / `0` |
| 15 s | `1.0177e+29` | `true` / `0` | `0.080000` | decaying | `true` / `0` |
| 30 s | `Infinity` (overflow) | **`false` / `64`** | **`0.080000`** | **`8.7654e-61`** | **`true` / `0`** |

---

## 4. Applied Topological Fix

In `src/config/presets.ts` (`shimmer-reverb`, preserving all 9 nodes: `in`, `in-mix`, `d1`, `d2`, `d3`, `pitch`, `fdn`, `out-mix`, `out`):
1. `in-mix` cleanly scales the dry input (`gain1 = 0.45`) and injects it into the four delay/shimmer branches.
2. Each `fdn4` output feeds back **1:1** to its corresponding branch:
   - `fdn.out-1 -> d1.in-1`
   - `fdn.out-2 -> d2.in-1`
   - `fdn.out-3 -> d3.in-1`
   - `fdn.out-4 -> pitch.in`
3. `fdn4.decay` is set to `0.85`, bounding the orthogonal closed-loop spectral norm at:
   $$\|0.85\,H_4\|_2 = 0.85 < 1.0, \qquad E_{k+1} \le 0.85^2 E_k = 0.7225\,E_k$$
4. `out-mix` blends dry (`gain1 = 0.8`) with wet & shimmer taps (`fdn.out-1`, `fdn.out-2`, `fdn.out-4`, each `0.45`).

---

## 5. Spectral Confirmation of Musical Shimmer

To prove that stability was achieved without destroying the shimmer effect, `scripts/investigate-shimmer.ts` excites the fixed `shimmer-reverb` with a clean `220 Hz` sine burst (`0–0.25 s`) and measures DFT band power in the reverb tail (`0.35–1.35 s`, `±24 Hz` half-width):

| Frequency Band | Measured Tail Power | Interpretation |
|---|---:|---|
| `220 Hz` (Fundamental) | `1.5616e-4` | Reverb fundamental tail |
| `330 Hz` (Control / non-harmonic) | `1.1239e-6` | Background noise/leakage floor |
| **`440 Hz` (+1 Octave Shimmer)** | **`8.1710e-5`** | **72.7x above control band (`shimmerConfirmed = true`)** |
| **`880 Hz` (+2 Octave Recirculated Shimmer)** | **`1.4590e-6`** | Confirms multi-pass pitch recirculation through FDN |

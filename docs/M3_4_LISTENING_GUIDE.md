# M3.4 Listening Qualification Guide

> **Qualification Status:** `LISTENING_QUALIFICATION_PENDING`
>
> **Important Notice:** No human listening evaluations have been performed or fabricated during M3.4 automated verification. All objective measurements in `/reports/m3_4_*.json` quantify mathematical, spectral, and time-varying properties of the LTV engine, but perceptual smoothness, pitch-wobble invisibility, metallic-ring suppression, and musicality require structured human auditioning before any M3.4 preset can be promoted from `LISTENING_QUALIFICATION_PENDING` to listening-qualified status.

---

## 1. Scope & Purpose

This protocol defines a reproducible, blind/A-B human listening procedure for the seven M3.4 **Mod Lab** presets (`src/config/modulationPresets.ts`) and the Compact Signature variants studied in `reports/m3_4_compact_signature_refinement.json`.

The protocol is designed to answer five concrete acoustic questions that objective metrics alone cannot settle:

1. **Metallic Ring Suppression vs. Pitch Wobble:** Does subtle internal FDN modulation (`<= 2.8 cents` peak Doppler shift) break up metallic ringing on dry transients and sustained tonal material without introducing audible chorusing or pitch drift?
2. **Cubic vs. Linear HF Brightness:** Is the measured `-49.09%` 8 kHz T30 collapse of linear interpolation (`1.119 s` vs. `2.208 s` static) audibly darker or duller than cubic Catmull-Rom (`1.842 s`, `-16.23%`) in a musical mix?
3. **Multi-Rate Sine vs. SmoothRandom:** On sustained pure-harmonic instruments (solo piano, cello, Rhodes, synth pad), does aperiodic `smoothRandom` (`m34-compact-signature-drift`, mean excess sideband `-3.16 dB`) sound more natural and less cyclical than multi-rate sine (`m34-compact-signature-organic`)?
4. **Stereo Motion & Mono Compatibility:** Does stereo motion stay stable and spacious on headphones/monitors without collapsing into comb-filtered hollowness when summed to mono (`L + R`)?
5. **Freeze Transition Behavior:** Does activating Freeze on a modulated preset ramp smoothly to `STATIC_SAFE_FREEZE` without clicks, pitch-stop jolts, or runaway energy?

---

## 2. Listening Environment & Calibration

To compare results across listeners and sessions, record the following environment metadata before starting:

- **Monitoring Chain:** Reference open-back headphones (e.g., HD600/HD650/DT1990) and/or calibrated near-field stereo monitors in a treated room.
- **Sample Rate & Engine:** `48 kHz`, Candles Causal Engine (`causal_topological_v1`), AudioWorklet running with `0` audio faults.
- **Loudness Matching:** Match integrated loudness of A and B signals within `±0.5 LUFS` (or `±0.3 dB` RMS over the tail window) before comparing; do not rely on raw wet/dry knob positions when comparing linear vs. cubic presets because interpolation damping alters high-frequency energy.
- **Monitoring Level:** Comfortable, consistent SPL (`~74–78 dB SPL` on monitors or equivalent headphone level); verify low-level tail audibility (`-45 dBFS` to `-60 dBFS`) in a quiet room.

---

## 3. Recommended Dry Audition Material

Audition each test pair with at least one source from each of the five acoustic stress classes:

| Class | Test Signal / Instrument | Primary Artifact Revealed |
| --- | --- | --- |
| **1. Impulse / Dry Percussive** | Dry snare hit, woodblock, handclap, rimshot | Flutter echo, early periodicity, metallic tail ringing |
| **2. Sustained Tonal (Pitch-Sensitive)** | Solo acoustic piano chord (C4–G4–D5), Rhodes electric piano, sustained cello/violin | Pitch wobble, FM sidebands, cyclical chorus LFO feel |
| **3. High-Frequency Transient** | Brush snare, acoustic steel-string guitar strums, tambourine, hi-hat | Linear vs. cubic HF interpolation dulling (`8–16 kHz`) |
| **4. Broadband Vocal / Speech** | Dry studio vocal phrase (male & female) | Comb coloration, mid-band hollowness, mono foldback degradation |
| **5. Sparse Ambient Pad / Pluck** | Clean sine/triangle synth pluck & slow pad | Slow tail bloom, stereo motion, freeze ramp cleanliness |

---

## 4. Structured A/B Test Matrix

### Test A — Static Baseline vs. Modulated Compact Signature
- **Pair:** M3.3 static Compact Signature (`m33-compact-signature`) vs. `m34-compact-signature-organic` (`21.52 KiB` delay RAM, cubic, multi-rate sine).
- **Focus:** Metallic tail resonance on snare/woodblock and pitch stability on solo piano.
- **Pass Criteria (Human):** Noticeably reduced metallic ringing on percussive tails; zero objectionable pitch detuning on piano at 100% wet and 25% wet.

### Test B — Periodic Multi-Rate Sine vs. Aperiodic SmoothRandom
- **Pair:** `m34-compact-signature-organic` (multi-rate sine) vs. `m34-compact-signature-drift` (`21.59 KiB` delay RAM, deterministic `smoothRandom`).
- **Focus:** Listen closely to the 1.0–3.5 s tail of a sustained piano chord and synth pad for any repeating cycle or periodic shimmer.
- **Pass Criteria (Human):** Document whether `Drift` eliminates any subtle cyclic feel heard in `Organic`, and whether its slightly higher periodicity (`0.379` vs `0.290`) is perceptible on transients.

### Test C — Cubic Catmull-Rom vs. Linear Eco Interpolation
- **Pair:** `m34-compact-signature-organic` (cubic, 4 lines) vs. `m34-compact-signature-eco` (`21.38 KiB`, selective 2-of-4 linear).
- **Focus:** High-frequency air and shimmer decay on brush snare, acoustic guitar, and female vocal sibilants.
- **Pass Criteria (Human):** Quantify perceived HF darkening of `Eco` relative to `Organic`; confirm whether `Eco` remains musically acceptable for ultra-low-CPU targets.

### Test D — Dense & Long-Tail Mod Lab Presets
- **Presets:** `m34-living-velvet` (`26.14 KiB`, `T30 1.984 s`), `m34-slow-bloom` (`36.41 KiB`, `T30 3.140 s`), `m34-dark-drift` (`28.96 KiB`, `T30 3.065 s`), `m34-modulation-lab` (`17.66 KiB`, `T30 1.886 s`).
- **Focus:** Verify smooth build-up (`Slow Bloom`), dark atmospheric warmth without mud (`Dark Drift`), dense velvet decay (`Living Velvet`), and clear audible modulation when sweeping depth in `Modulation Laboratory`.

### Test E — Mono Foldback & Freeze Safety Check
- **Procedure:**
  1. Toggle mono sum (`L + R`) during both percussive tails and sustained pads across all 7 Mod Lab presets.
  2. Engage and disengage Freeze mid-tail on `m34-compact-signature-organic` and `m34-modulation-lab`.
- **Pass Criteria (Human):** No severe tonal collapse or phasing sweep in mono (objective worst mono drop `-3.34` to `-4.23 dB`); Freeze transition is click-free, settles to a stable static sustain (`STATIC_SAFE_FREEZE`), and resumes modulation cleanly upon release.

---

## 5. Evaluation Rubric (Blank Template for Human Raters)

> **Status:** All entries below are intentionally blank (`PENDING`). Do not populate without documented human listening sessions.

| Preset ID |Metallic Ring (1–5, 5=none) | Pitch Transparency (1–5, 5=invisible) | HF Naturalness (1–5, 5=natural) | Stereo & Mono Stability (1–5) | Overall Musicality (1–5) | Rater Notes / Decision |
| --- | --- | --- | --- | --- | --- | --- |
| `m34-compact-signature-organic` | PENDING | PENDING | PENDING | PENDING | PENDING | `LISTENING_QUALIFICATION_PENDING` |
| `m34-compact-signature-drift` | PENDING | PENDING | PENDING | PENDING | PENDING | `LISTENING_QUALIFICATION_PENDING` |
| `m34-compact-signature-eco` | PENDING | PENDING | PENDING | PENDING | PENDING | `LISTENING_QUALIFICATION_PENDING` |
| `m34-living-velvet` | PENDING | PENDING | PENDING | PENDING | PENDING | `LISTENING_QUALIFICATION_PENDING` |
| `m34-slow-bloom` | PENDING | PENDING | PENDING | PENDING | PENDING | `LISTENING_QUALIFICATION_PENDING` |
| `m34-dark-drift` | PENDING | PENDING | PENDING | PENDING | PENDING | `LISTENING_QUALIFICATION_PENDING` |
| `m34-modulation-lab` | PENDING | PENDING | PENDING | PENDING | PENDING | `LISTENING_QUALIFICATION_PENDING` |

### Promotion Gate
A preset may transition from `LISTENING_QUALIFICATION_PENDING` to `LISTENING_QUALIFIED` only when:
1. At least two independent blind/A-B listening sessions complete Tests A–E on calibrated monitoring.
2. Mean scores meet `>= 4.0 / 5.0` on Metallic Ring, Pitch Transparency, and Stereo/Mono Stability with zero disqualifying artifacts (clicks, audible LFO cycling on piano, or harsh mono collapse).
3. The completed rubric and rater metadata are committed alongside an updated qualification report.

# Candles M3.3 — Structured Listening Evaluation Protocol

> **Current Qualification Status**: **`LISTENING_QUALIFICATION_PENDING`**
>
> No human listening sessions have been conducted as part of automated milestone verification. This document defines the structured, repeatable evaluation protocol to be used during human auditioning so subjective assessments are rigorously separated from objective DSP metrics.

## 1. Test Environment & Playback Discipline

- **Engine**: Confirm top bar displays `Engine: Causal v1` (`ACTIVE`, `0` runtime faults).
- **Output Limiter**: Keep output limiter **OFF** during linear tail inspection (monitor peak meters to avoid DAC clipping); verify headroom before auditioning `Endless Horizon` or `Dark Ambient`.
- **Monitoring**: Perform primary evaluation on calibrated studio headphones (for stereo imaging, IACC, and subtle metallic ringing) and secondary check on studio monitors plus **Mono Sum** audition mode inside the Absorption Designer.
- **Level Matching**: Always engage **Level-Matched** auditioning when comparing `LEGACY_SCALAR_DAMPING` against `BROADBAND_RT60`, `DUAL_BAND_RT60`, or `THREE_BAND_RT60` so loudness differences are never mistaken for brightness or density improvements.

## 2. Recommended Dry Source Material

Evaluate every candidate preset across at least four complementary source categories:

1. **Dry Transient / Snare / Rimshot**: Reveals early echo density, flutter, metallic comb coloration, and mixing time (`Compact Signature Candidate`, `Velvet Plate Study`, `Tight Studio`).
2. **Solo Acoustic Guitar or Piano**: Exposes uneven modal decay across registers, bass muddiness vs. LF warmth (`Warm Chamber`, `Airy Hall`, `Neutral Chamber`).
3. **Dry Vocals (Speech & Singing)**: Tests intelligibility, sibilance damping (2–8 kHz HF decay ratio), and onset-to-tail continuity.
4. **Sustained Synth Pad / Bowed Strings**: Tests smoothness of long tails, absence of zipper noise during live `rt60Sec` / `hfDecayRatio` automation, and Safe Freeze engagement (`Dark Ambient`, `Endless Horizon`).

## 3. Structured A/B Evaluation Matrix

| Test ID | Comparison Pair | Primary Perceptual Question | Expected Objective Correlate |
| :---: | :--- | :--- | :--- |
| **L1** | `Neutral Chamber` (`BROADBAND_RT60`) vs. M3.2 `LEGACY_SCALAR_DAMPING` | Does per-line delay-proportional gain eliminate single-line late ringing and produce a uniform tail? | Flat `1.800 s` across 125–8000 Hz |
| **L2** | `Warm Chamber` (Internal Loop Absorption) vs. Post-Output LPF EQ on `Neutral Chamber` | Does loop absorption keep transients clear while darkening only the late tail? | Frequency-dependent $T_{30}(f)$ vs. flat $T_{30}$ |
| **L3** | `firstOrderShelf` vs. `biquadShelf` on `Dark Ambient` | Is the steeper 2nd-order shelf transition audibly cleaner or more resonant between 1 kHz and 4 kHz? | Pole radius `0.977` vs. `0.968` |
| **L4** | `Compact Signature Candidate` (`21.22 KiB`, N=4) vs. `Airy Hall` (`53.56 KiB`, N=8) | How closely does the under-32 KiB FDN-4 + diffusers approach the N=8 spatial smoothness? | Mixing time `27.5 ms` vs. `35.0 ms`; IACC `0.050` vs. `0.038` |
| **L5** | Live Parameter Automation & Safe Freeze Toggle | Are live `rt60Sec`, `hfDecayRatio`, and `freeze` transitions click-free and stable? | Coherent dissipation-rate smoothing; `FREEZE_SUPPORTED` |
| **L6** | Stereo Wet vs. Mono Sum (`Audition` buttons) | Does mono collapse preserve spectral balance without hollow comb notches? | $\sigma_2/\sigma_1 \in [0.247, 0.308]$ |

## 4. Recording Human Listening Results (Future Sign-Off)

Once human listening sessions are completed, update a signed listening log referencing the exact Candles version, hardware chain, listener notes, and pass/revision verdict before removing the `LISTENING_QUALIFICATION_PENDING` status tag.

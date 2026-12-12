# M3.2 — Human Listening Qualification Guide

> **Current Status:** `LISTENING_QUALIFICATION_PENDING`
>
> No subjective human listening test has been executed or fabricated during automated M3.2 qualification. All numerical claims in `reports/m3_2_*.json` reflect objective mathematical, acoustic, stability, memory, and browser runtime verification only.

## 1. Purpose of This Protocol

Objective metrics (`T30`, `t_mix`, `NED`, `IACC`, `2×2 SVD`, `periodicityIndex`, and `monoCompatibilityDropDb`) rule out algebraic defects, rank-1 collapse, phase cancellation, and numerical instability, but **cannot substitute for critical human listening** of metallic ringing, transient smearing, stereo image stability, or musical naturalness.

## 2. Recommended Test Stimuli

Use dry, uncompressed stereo/mono test sources at `48 kHz`:
1. **Dry snare / rimshot impulse** (exposes early echo flutter, metallic ringing, and mixing speed)
2. **Dry solo vocal / acoustic guitar** (exposes coloration, mid-band comb peaks, and tonal naturalness)
3. **Hard-panned left-only and right-only percussion** (verifies true-stereo 2×2 response vs. mono collapse)
4. **Wide stereo piano / synth pad** (checks stereo image preservation and late envelopment)

## 3. Listening Checklist per Stereo FDN Lab Preset

For each of the 7 presets (`Compact Stereo Tank`, `Wide Field`, `Dense Eight`, `Sparse Bloom`, `Velvet Chamber`, `Deep Space`, `Matrix Laboratory`):

| Criterion | What to Listen For | Pass Expectation |
|---|---|---|
| True Stereo Panning Preservation | Hard-left dry hit produces initial energy weighted left while blooming naturally across stereo field | Distinct early localization without rank-1 center collapse |
| Early Echo Smoothness | Dry snare transient on `Compact Stereo Tank`, `Velvet Chamber`, `Dense Eight`, `Deep Space` | No audible slapback or discrete flutter echoes |
| Late Tail Smoothness & Coloration | Sustained decay tail after transient stops | Smooth exponential decay without whistling/metallic pitches |
| Mono Fold-Down Compatibility | Toggle monitoring to mono sum (`L + R`) | Consistent timbre (~ -3 dB level shift, no hollow comb phase-cancellation) |
| Live Parameter Smoothness | Sweep `feedbackGain` and `damping` smoothly while audio plays | Zipper-free transitions, zero clicks/pops/faults |

## 4. A/B Comparison Protocol Inside Candles

1. Load a preset from **Presets → Stereo FDN** (confirm `Causal v1` badge is `ACTIVE`).
2. Open **FDN Lab → Matrix Inspector** to compare `hadamard` vs. `householder` vs. `givens` vs. `sparseOrthogonal` on the exact same mono delay lengths.
3. Save reproducible causal snapshots to **Acoustic Lab → Compare A/B** and audition synchronized impulse/dry-loop comparisons.
4. Record human listener notes, equipment chain (headphones/monitors), and sign-off date before changing any preset status from `LISTENING_QUALIFICATION_PENDING` to `QUALIFIED`.

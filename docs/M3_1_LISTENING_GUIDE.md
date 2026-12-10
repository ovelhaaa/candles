# M3.1 — Structured Blind A/B Listening Qualification Guide

> **Current Status: `LISTENING_QUALIFICATION_PENDING`**
>
> Automated acoustic metrology, mathematical parity, numerical stability, and live browser AudioWorklet verification have all passed in M3.1, but **no human listening sessions have been fabricated or assumed**. Perceptual sign-off requires completing the structured protocol below on calibrated monitoring hardware.

---

## 1. Test Material Suite

Evaluate each preset and Diffusion Designer topology using five complementary dry reference signals (48 kHz / 24-bit WAV):

1. **Dry Percussion / Snare & Rimshot Transients** — Exposes initial flutter, slapback echo spacing, and metallic transient smear.
2. **Solo Plucked Acoustic Guitar / Piano Attacks** — Tests pitch coloration, comb ringing, and stereo image stability.
3. **Dry Spoken / Sung Vocal Phrase** — Exposes unnatural phase hollowing, vocal "phasiness", and mono-compatibility collapse.
4. **Broadband Pink-Noise Burst (20 ms gated)** — Directly correlates perceived smoothness with objective NED and guarded mixing time.
5. **Sustained Pure / Organ Chord** — Exposes subtle metallic beating in LTI networks vs pitch-drift artifacts in `modAllpass` LTV networks.

---

## 2. Blind A/B Protocol Using Candles Acoustic Lab

1. Open **Diffusion Designer** or **Presets → Diffusion Lab** and ensure engine = `causal_topological_v1`.
2. Capture two reproducible v2 snapshots (e.g., `FDN-4 Baseline Causal` vs `FDN-4 Diffusion Lab`, or `Dense Compact` vs `Nested Atmosphere`).
3. Open **Acoustic Analysis → Compare** and use the **Audible A/B** controls with level-matched wet/dry playback.
4. Perform mono-sum verification (sum L+R at `-3 dB`) to inspect tonal hollowing or cancellation.
5. Repeat with headphones (for IACC/envelopment sensitivity) and nearfield studio monitors (for room-interaction & mono-collapse sensitivity).

---

## 3. Perceptual Evaluation Rubric (1–5 Scale)

| Dimension | 1 (Poor / Artifact) | 3 (Acceptable) | 5 (Reference Quality) |
|---|---|---|---|
| **Transient Smoothness** | Distinct slapback or "picket fence" flutter | Mild initial grain settling quickly | Immediate seamless bloom without grain |
| **Metallic Coloration** | Audible pitched ringing / resonant zing | Slight tonal signature on impulses | Neutral, uncolored decay tail |
| **Modulation Naturalness (LTV)** | Audible pitch wobble / chorus seasickness | Subtle motion on sustained chords | Organic detuning without pitch distraction |
| **Stereo Envelopment** | Narrow mono-like or hollow phasey spread | Balanced width with minor L/R tilt | Spacious, stable image across panning |
| **Mono Compatibility** | Severe hollowing or level collapse in mono | Mild tonal shift in mono | Clean, natural fold-down to mono |

---

## 4. Sign-Off Checklist (To Flip `LISTENING_QUALIFICATION_PENDING`)

- [ ] Complete blind A/B ratings across all 7 Diffusion Lab presets on calibrated monitors and headphones.
- [ ] Verify `FDN-4 Diffusion Lab` subjectively resolves the M2.3 causal FDN-4 density drop compared to Legacy `4x4 FDN Reverb`.
- [ ] Confirm `Organic Diffusion` modulation rate/depth produces zero objectionable pitch warble on solo piano.
- [ ] Confirm `Memory-Constrained Reverb` maintains musical density and tail clarity despite its `<= 64 KiB` RAM envelope.
- [ ] Record human listener notes, equipment chain, and date in a dedicated listening log artifact.

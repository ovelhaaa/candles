# Candles M3.5 — Human Listening Qualification Guide

- **Current Status**: **`LISTENING_QUALIFICATION_PENDING`**
- **Prepared Sessions**: `8 / 8` verified in `reports/m3_5_listening_qualification.json` and `src/dsp/listening/listeningSessions.ts`
- **Core Rule**: Objective acoustic metrics (`T30`, `t_mix`, periodicity, late IACC, pitch excursion) **do not** prove musical excellence. Final aesthetic sign-off for the Signature Series requires completed blind human listening sessions under the protocol below.

---

## 1. Test Methodology & Controls

All 8 listening sessions are integrated directly into Candles' **Listening Qualification** panel (`Acoustic Lab -> Listening Qualification`) with built-in Blind A/B/X support:

1. **Blind A/B/X Presentation**: Candidates are randomly mapped to labels `A` and `B` with an anonymous hidden reference `X` (`A` or `B`) per trial; reveals occur only after ratings are committed.
2. **Limiter-Free RMS Level Matching**: Wet outputs are loudness/RMS-matched strictly via linear scalar gain **without dynamic limiters, compressors, or soft clippers**, preserving exact transient peaks and tail decay linearity.
3. **Monitoring Modes**:
   - **Wet-Only (`100%` wet)**: Primary mode for inspecting metallic ringing, pitch wobble, early echo flutter, and tail grain.
   - **Musical Mix (`20%–35%` wet, Equal-Power vs Linear mix)**: Secondary mode for evaluating instrument integration and front-to-back depth.
   - **Stereo vs Mono Sum Check**: Mandatory check on every session to verify collapse stability and absence of severe hollow comb filtering when summed to mono.
4. **Source Material Checklist** (minimum 4 contrasting dry sources per session):
   - Sharp percussive transient (rimshot / dry snare / handclap) — reveals early flutter and mixing onset.
   - Plucked acoustic instrument (nylon guitar / harp / pizzicato) — reveals mid-range metallic modes.
   - Sustained harmonic tone (piano chord / solo cello / vocal) — reveals modulation chorus/pitch wobble.
   - Full stereo mix stem or drum bus — reveals stereo width, mono compatibility, and tonal masking.

---

## 2. The 8 Priority Listening Sessions

| # | Session Name | Candidates Compared | Comparison Regime | Key Perceptual Questions |
| :-: | :--- | :--- | :--- | :--- |
| **1** | **Static vs Selective Modulation** | `sig-v1-static` vs `sig-v1-selective` | `SAME_TOPOLOGY` (`<= 24 KiB`) | Does modulating 2 longest lines eliminate metallic tail ringing without audible chorus on piano/vocals? |
| **2** | **Selective (2-Line) vs Organic (4-Line)** | `sig-v1-selective` vs `sig-v1-organic` | `SAME_TOPOLOGY` (`<= 24 KiB`) | Is 2-line selective modulation cleaner in pitch stability than 4-line modulation while sounding equally lush? |
| **3** | **Sine vs SmoothRandom Drift** | `sig-v1-selective` vs `sig-v1-drift` | `SAME_TOPOLOGY` (`<= 24 KiB`) | Does non-periodic SmoothRandom drift avoid cyclic LFO perception on long sustained notes, or sound slightly grainier? |
| **4** | **Signature 24K vs Micro 16K (+ Micro 8K Exp)** | `sig-v1-selective` vs `sig-micro-16k` *(opt. C: `sig-micro-8k-exp`)* | `MEMORY_SCALING` (`24K -> 16K -> 8K`) | Where is the perceptual knee as delay RAM halves? Is `Micro 16K` viable as a general-purpose studio room/plate? |
| **5** | **Signature vs Velvet Compact** | `sig-v1-selective` vs `velvet-v1-compact` | `EQUAL_DECAY` (`<= 32 KiB`) | At matched RT60 and compact memory, does Velvet's denser attack feel smoother on dry snare/percussion? |
| **6** | **Signature (FDN-4) vs Velvet Standard (FDN-8)** | `sig-v1-selective` vs `velvet-v1-standard` | `EQUAL_DECAY` (`24K vs 45K`) | How large is the audible jump from FDN-4 to FDN-8 on exposed transients and acoustic strings? |
| **7** | **Velvet Compact vs Velvet Standard** | `velvet-v1-compact` vs `velvet-v1-standard` | `EQUAL_DECAY` (`26K vs 45K`) | Does `velvet-v1-compact` preserve the Velvet family's silky early onset, or does Velvet require the full FDN-8 footprint? |
| **8** | **Horizon Balanced vs Horizon Dark (+ Safe Freeze)** | `horizon-v1-balanced` vs `horizon-v1-dark` | `ATMOSPHERIC_FREEZE` (`53K`) | Evaluate long ambient bloom (`4.7 s` vs `6.8 s`), HF velvet darkening, and artifact-free Safe Freeze enter/hold/exit transitions. |

---

## 3. Structured Evaluation Rubric

Each listening session records structured scores (`1–5` scale) and free-text notes per candidate:

- **Echo Density & Attack Smoothness**: Absence of discrete slap/flutter on dry percussive hits.
- **Metallic Ringing / Modal Coloration**: Absence of pitched resonant ringing in the decay tail.
- **Modulation Naturalness / Pitch Stability**: Absence of seasick vibrato or obvious cyclic LFO sweep on sustained chords.
- **Tonal Balance & HF Decay**: Natural air absorption vs muffled or harsh high-frequency tail.
- **Stereo Envelopment & Mono Collapse**: Spacious stereo width without phase collapse in mono.
- **Musical Usability**: Overall readiness as a go-to studio/hardware reverb preset.

---

## 4. Exporting Session Records & Audition Stems

From the **Listening Qualification** panel in Candles:
- **Export Session JSON**: Saves timestamped blind mapping, listener ratings, free-text notes, and linked preset digests for archival under `reports/listening/`.
- **Export Wet/Dry Audition WAVs**: Renders deterministic 24-bit/Float32 stereo WAV files directly from the causal engine so sessions can also be audited in an external DAW or studio monitor room.

Until human sessions are executed and committed with real listener notes, all M3.5 qualification reports intentionally retain:
```json
"humanListeningStatus": "LISTENING_QUALIFICATION_PENDING"
```

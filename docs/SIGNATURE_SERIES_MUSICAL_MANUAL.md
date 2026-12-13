# Candles — Signature Series Musical Manual

This guide explains how to choose, dial in, and automate the four M3.5 Signature Series reverb families inside Candles.

---

## 1. Choosing the Right Reverb Family

| Family | Included Presets | Delay RAM (48 kHz) | Character & Best Musical Uses |
| :--- | :--- | ---: | :--- |
| **Signature (`<= 24 KiB`)** | `Signature Selective` *(Primary)*, `Signature Static`, `Signature Organic`, `Signature Drift`, `Signature Selective Drift`, `Signature Eco` | `21.2–21.6 KiB` | Balanced, clean studio hall/plate built on a 4-line Hadamard FDN with selective 2-line modulation. Smooth tail (`T30 ~2.2 s`, `27.5 ms` mixing) without excessive pitch chorus. Ideal all-rounder for vocals, guitars, keys, and synths. |
| **Signature Micro** | `Signature Micro 16K`, `Signature Micro 8K Experimental` | `6.8–12.8 KiB` | Tight, punchy rooms and small plates engineered for extreme memory efficiency (`T30 ~0.8–1.4 s`). `Micro 16K` works cleanly on drums, electric guitars, and compact embedded pedals; `Micro 8K` offers intimate vintage room character. |
| **Velvet** | `Velvet Compact`, `Velvet Standard` *(FDN-8)* | `25.6–44.8 KiB` | Ultra-dense, rapid onset (`20.0 ms` mixing on `Velvet Standard`) designed for unforgiving dry transients (snare, percussion, plucked acoustic strings) where early echo flutter must disappear immediately. |
| **Horizon** | `Horizon Balanced`, `Horizon Dark` | `53.3 KiB` | Wide, slow-blooming atmospheric spaces (`T30 = 4.7 s` and `6.8 s`) with SmoothRandom drift and `FREEZE_ELIGIBLE` orthogonal feedback. Built for ambient pads, cinematic swells, and live sound-design freezes. |

---

## 2. Common Musical Control Contract

All M3.5 Signature Series presets share a unified set of musical controls in the **Musical** view of the Properties drawer (switchable at any time to **Advanced** for full DSP inspection):

### Hot Real-Time Controls (Click-Free During Playback & Automation)
- **Size / Decay (`RT60`)**: Scales the broadband reverberation decay time smoothly in real time via calibrated per-line absorption gains.
- **Damping / HF Tone**: Adjusts high-frequency absorption crossover and ratio, letting you move from bright studio plates to warm dark halls without altering perceived loudness.
- **Low Tone**: Trims or extends low-frequency tail bloom to keep bass and kick drums clean in dense mixes.
- **Modulation Depth & Rate**: Controls internal fractional-delay modulation excursion. Keep low (`0.15–0.35`) for transparent acoustic spaces, or push higher on `Signature Drift` / `Horizon` for lush chorus movement.
- **Stereo Width**: Adjusts output decorrelation and stereo image spread from focused mono-compatible center to wide envelopment.
- **Mix (`0%–100%`) & Mix Law**:
  - **Linear Mix**: Straight `(1 - mix) * dry + mix * wet` — preferred for scientific wet/dry checks and send/return matching.
  - **Equal-Power Mix**: Constant-power sine/cosine blend — prevents perceived volume dip around `50%` wet when used as an insert effect.
- **Safe Freeze**: Available on `FREEZE_ELIGIBLE` architectures (including `Signature` and `Horizon`). Latches the feedback tank to lossless orthogonal recirculation while muting new input excitation, holding an infinite harmonic pad without runaway gain or clicks on exit.

### Structural Controls (Trigger Clean Graph Recompile)
- **Architecture / Preset Selection**, **Delay Scaling / Memory Profile**, **FDN Matrix Family**, and **Interpolation Mode** (`Linear` vs `Cubic`) alter buffer topology or compiled execution schedules and therefore recompile cleanly via the Graph Compiler Web Worker.

---

## 3. Separate Pre-Delay & Mixing Tips

- **Pre-Delay Independence**: Pre-delay is handled outside the compact reverb tank so you can set `0–100 ms` of separation between dry vocals/snare transients and the reverb onset without sacrificing internal FDN density. Note that on embedded targets, `50 ms` stereo pre-delay adds `18.78 KiB` and `100 ms` adds `37.53 KiB` outside the tank RAM budget.
- **Using Musical vs Advanced Mode**:
  - Stay in **Musical** mode when auditioning presets, automating RT60/Damping/Mix, or running Blind A/B/X sessions.
  - Toggle to **Advanced** mode whenever you need to inspect individual FDN line lengths, Hadamard/Householder matrices, per-band shelf frequencies, or modulation phase offsets.
- **Mono Compatibility Check**: Before finalizing a mix or hardware preset, audition with the **Mono** toggle in the Listening Qualification panel to verify the wet tail collapses smoothly without hollow comb artifacts.

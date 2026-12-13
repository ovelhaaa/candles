# Candles Signature Micro Architecture (`<= 16 KiB` & `<= 8 KiB`)

**Family:** Signature Micro (`signature_micro`) — Ultra-Compact Embedded Reverb  
**Primary Embedded Candidate:** `sig-micro-16k` (`Signature Micro 16K`, `12.81 KiB` delay RAM)  
**Experimental Floor Candidate:** `sig-micro-8k-exp` (`Signature Micro 8K Experimental`, `6.83 KiB` delay RAM)  
**Listening Status:** `LISTENING_QUALIFICATION_PENDING`

---

## 1. Design Goal

Preserve the Signature family's musical identity (true stereo FDN-4 Hadamard + 3-band shelf absorption + selective cubic modulation + Safe Freeze) inside strict embedded SRAM envelopes (`<= 16 KiB` for multi-effect pedal chains / RP2350 / ESP32-S3, and an experimental `<= 8 KiB` lower-bound exploration).

---

## 2. Controlled Memory-Reduction Ladder (`reports/m3_5_micro_candidates.json`)

All candidates evaluated at 48 kHz, Compact profile, limiter OFF, `rt60Sec = 1.8 s` (ladder target):

| Step / Candidate | Topology & Mod | Delay RAM | Instance RAM | Shared JS LUT | Total FLOPs | T30 (s) | Mix Std / Grd (ms) | Periodicity | Crest (dB) | Late Corr | Mono Drop (dB) |
|---|---|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|
| `ladder_sig_24k` | Full Signature (3-in + FDN-4 + 2-out, 2-line cubic) | 21,936 B (21.42 KiB) | 24.82 KiB | 32.01 KiB | 230 | 1.3935 | 27.5 / 27.5 | 0.1756 | 19.52 | -0.0039 | -3.015 |
| **`sig-micro-16k`** | **2-in + compact FDN-4 + 1-out, 2-line cubic** | **13,120 B (12.81 KiB)** | **15.76 KiB** | 32.01 KiB | **194** | **1.3720** | **62.5 / 62.5** | **0.1866** | **23.89** | **-0.0153** | **-2.880** |
| `micro_16k_static` | Same 16K topology, Static LTI | 12,936 B (12.63 KiB) | 15.15 KiB | 0 B | 148 | 1.3009 | 165.0 / 95.0 | 0.3603 | 25.06 | +0.1028 | -2.596 |
| `micro_16k_drift` | Same 16K topology, 2-line SmoothRandom | 13,136 B (12.83 KiB) | 15.77 KiB | **0 B** | 198 | 1.4535 | 110.0 / 70.0 | 0.2688 | 24.30 | +0.0937 | -2.731 |
| `micro_12k` | Intermediate 12K scaling | 10,504 B (10.26 KiB) | 13.20 KiB | 32.01 KiB | 194 | 1.1291 | 47.5 / 47.5 | 0.2246 | 23.89 | +0.0192 | -2.814 |
| `sig-micro-8k-exp` | 1-in + ultra-short FDN-4 + 0-out, 1-line cubic | **6,992 B (6.83 KiB)** | **9.77 KiB** | 32.01 KiB | **139** | 0.8119 | 25.0 / 25.0 | **0.3292** | 22.98 | +0.0186 | -2.554 |

---

## 3. Key Findings & Physical Degradation Limits

1. **Budget compliance:** `micro16kUnder16KiB = true` (`12.81 KiB` delay RAM, `15.76 KiB` total instance RAM) and `micro8kUnder8KiB = true` (`6.83 KiB` delay RAM, `9.77 KiB` total instance RAM).
2. **Selective modulation is critical at 16 KiB:** Comparing `sig-micro-16k` against `micro_16k_static` at virtually identical RAM (`12.81 KiB` vs `12.63 KiB`), selective 2-line cubic modulation cuts periodicity from `0.3603 -> 0.1866` (-48.2%), cuts standard mixing time from `165.0 ms -> 62.5 ms`, and drops late correlation from `+0.1028 -> -0.0153`.
3. **Where 16 KiB trades off vs 24 KiB:** `sig-micro-16k` saves **40.2%** delay RAM (`12.81` vs `21.42 KiB`) and **15.7%** FLOPs (`194` vs `230`) while keeping periodicity almost unchanged (`0.1866` vs `0.1756`). The visible acoustic cost is slower initial echo build-up (`62.5 ms` vs `27.5 ms` mixing time) and higher crest factor (`23.89 dB` vs `19.52 dB`).
4. **Why 8 KiB remains explicitly experimental:** Below ~10 KiB (`sig-micro-8k-exp`, `6.83 KiB`), short loop lengths raise periodicity to `0.3292` and constrain clean decay range to shorter spaces (`0.35..2.0 s`), making human listening verification essential (Priority Session 4).
5. **Fastest JS runtime:** `sig-micro-16k` measured `0.1868 ms` mean block time at 48 kHz / 128 frames (**14.28x realtime factor**, `7.0%` CPU budget, `0` faults), and passed the 10-second antiphase multi-tone + RT60 transition stress test (`stab_micro_16k_antiphase_multitone`) with `0` faults and `0` recoveries.

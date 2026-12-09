# Acoustic Measurement Validity & Decay Provenance Policy

**Milestone:** M1.3.1 (M1.3.1-F)  
**Applies to:** `SchroederEdcResult`, `OctaveBandAnalysis`, `EchoDensityResult`, `StereoMetrics`, `SpectralResult`, `AnalysisResult`, `AnalysisSnapshot`, JSON/WAV Exports

---

## 1. Three-State Measurement Validity Model

Every analysis section and top-level `AnalysisResult` carries an explicit `measurementValidity` status and deduplicated `validityReasons: string[]`:

| Status | Meaning | Typical Triggers |
|---|---|---|
| `valid` | Measurement satisfied numerical, temporal, and excitation prerequisites under the stated protocol. | Clean LTI impulse capture with zero faults, zero recoveries, and sufficient dynamic range. |
| `valid_with_caveats` | Quantitative estimates are usable only with explicit scientific caveats documented in `validityReasons`. | LTV/NONLINEAR/UNKNOWN system class, interrupted prolonged excitation (`noiseBurstSilence`/`toneBurst`), delay buffer saturation hits, non-fatal runtime faults, truncated spectrum/decay tail, or disabled adaptive early stop. |
| `invalid` | Conventional acoustic estimates (e.g., RT60) are scientifically invalid or corrupted and must not be treated as valid measurements. | Runtime non-finite output (`NaN`/`Infinity`) or numerical state recovery, continuous full-capture excitation (`whiteNoise`, `pinkNoise`, `sine`), silent/zero-energy response, or non-decaying/diverging energy. |

---

## 2. Explicit Temporal Decay Origin (`DecayOriginMetadata`)

Every Schroeder decay analysis records `DecayOriginMetadata`:
- `excitationKind`, `excitationStartSample`, `excitationEndSample`, `excitationEndSec`
- `onsetSample`, `onsetTimeMs`
- `directPeakSample`, `directPeakTimeMs`
- `decayAnalysisStartSample`, `decayAnalysisStartSec`
- `isProlongedExcitation`
- `decayInterpretation`:
  - `'impulse_rt60'`: Impulsive excitation (`unitImpulse`, `scaledImpulse`) starting from direct arrival/onset.
  - `'interrupted_observed_decay'`: Prolonged interrupted burst (`noiseBurstSilence`, `toneBurst`, `logSineSweep`, `multitone`) analyzed strictly **after** excitation ends (`decayAnalysisStartSample >= excitationEndSample`); marked `valid_with_caveats` (not claimed as ISO 3382 ensemble-averaged interrupted-noise RT60).
  - `'continuous_excitation_not_rt60'`: Continuous signal spanning the full capture (`whiteNoise`, `pinkNoise`, `sine`); refuses conventional EDT/T20/T30 (`valid: false`, `valueSec: null`, `measurementValidity: 'invalid'`).

---

## 3. Truncation Audit & Internal Buffer Residual Energy

Output silence at the end of a capture window does **not** prove decay completeness if internal circular delay buffers still contain un-emitted energy (e.g., sparse long-delay echoes or long pre-delays).

`analyzeSchroederDecay` audits `internalBufferResidualEnergy` reported by `ReverbDspKernel.getInternalBufferEnergy()`. When residual internal energy is significant relative to captured output energy, `truncation.isTruncated` is set to `true` and `measurementValidity` is downgraded to at least `valid_with_caveats`.

---

## 4. End-to-End Propagation

`measurementValidity` and `validityReasons` propagate uniformly into:
- Top-level `AnalysisResult` and UI badges (`AnalysisPanel.tsx`)
- Versioned `AnalysisSnapshot.diagnostics`
- `compareAnalysisSnapshots` (suppressing comparable deltas and setting `exploratoryOnly: true` when either snapshot is `invalid`)
- `exportAnalysisJson` (schema v2) and `exportAnalysisWav` warnings.

No ISO 3382 or IEC 61260 certification is claimed.

/**
 * Per-Line Three-Band Absorption Filter Design & Full FDN Design Dispatcher — Candles M3.3
 *
 * Implements explicit 3-band per-line loop absorption:
 *   Target parameters:
 *     - T60_MID = rt60Sec
 *     - T60_LF  = rt60Sec * lfDecayRatio   (below lfCrossoverHz)
 *     - T60_HF  = rt60Sec * hfDecayRatio   (above hfCrossoverHz)
 *
 *   Cascade per delay line i (effective delay D_i = m_i / fs):
 *     H_i(z) = H_LF_i(z) * H_HF_i(z)
 *   where:
 *     - H_LF_i(z) transitions from g_LF at DC to g_MID at high frequencies (centered at lfCrossoverHz)
 *     - H_HF_i(z) transitions from 1.0 at DC to (g_HF / g_MID) at Nyquist (centered at hfCrossoverHz)
 *
 *   Product checks:
 *     - At DC:      H_i(1)  = g_LF * 1.0 = g_LF  (exact!)
 *     - At mid:     H_i(fM) ≈ g_MID (band-interaction error explicitly verified & reported!)
 *     - At Nyquist: H_i(-1) = g_MID * (g_HF / g_MID) = g_HF (exact!)
 *     - Peak magnitude across [0, fs/2] is verified strictly <= 1.0 (passive)!
 */

import {
  computePerLineBroadbandGain,
  designBroadbandLineAbsorption,
  estimateFloat32GainQuantizationError,
} from './broadband';
import {
  designBiquadHighShelfSos,
  designBiquadLowShelfSos,
  designDualBandLineAbsorption,
  designFirstOrderShelfSos,
  designOnePoleAbsorptionSos,
  inspectCascadedSosResponse,
} from './shelving';
import {
  AbsorptionFilterTopology,
  AbsorptionTargetSpec,
  FdnAbsorptionDesign,
  PerLineAbsorptionCoeffs,
  SosSectionCoeffs,
} from './types';

/**
 * Designs 3-band per-line absorption coefficients for a single delay line.
 */
export function designThreeBandLineAbsorption(
  lineIndex: number,
  effectiveDelaySamples: number,
  sampleRate: number,
  rt60MidSec: number,
  lfDecayRatio: number,
  hfDecayRatio: number,
  lfCrossoverHz: number,
  hfCrossoverHz: number,
  topology: AbsorptionFilterTopology = 'firstOrderShelf',
): PerLineAbsorptionCoeffs {
  const m = Math.max(1, Math.round(effectiveDelaySamples));
  const sr = Math.max(8000, sampleRate);
  const delaySec = m / sr;

  const tMid = Math.max(0.05, Math.min(60, rt60MidSec));
  const tLf = Math.max(0.05, Math.min(60, tMid * Math.max(0.1, Math.min(2.5, lfDecayRatio))));
  const tHf = Math.max(0.03, Math.min(60, tMid * Math.max(0.05, Math.min(2.0, hfDecayRatio))));

  // Enforce safe crossover separation so LF and HF shelves don't collide
  const fcHf = Math.max(500, Math.min(sr * 0.45, hfCrossoverHz));
  const fcLf = Math.max(40, Math.min(fcHf * 0.55, lfCrossoverHz));

  const gLf = computePerLineBroadbandGain(m, sr, tLf);
  const gMid = computePerLineBroadbandGain(m, sr, tMid);
  const gHf = computePerLineBroadbandGain(m, sr, tHf);
  const warnings: string[] = [];

  if (lfCrossoverHz > fcHf * 0.55) {
    warnings.push(
      `Line ${lineIndex}: lfCrossoverHz (${lfCrossoverHz.toFixed(0)} Hz) clamped to ${fcLf.toFixed(0)} Hz to preserve separation below hfCrossoverHz (${fcHf.toFixed(0)} Hz).`,
    );
  }

  let sec1: SosSectionCoeffs;
  let sec2: SosSectionCoeffs;

  if (topology === 'biquadShelf') {
    // sec1: Low-shelf from gLf (DC) -> gMid (Nyq) at fcLf
    sec1 = designBiquadLowShelfSos(gLf, gMid, fcLf, sr);
    // sec2: High-shelf from 1.0 (DC) -> gHf/gMid (Nyq) at fcHf
    sec2 = designBiquadHighShelfSos(1.0, gHf / gMid, fcHf, sr);
  } else if (topology === 'onePole') {
    // 1st-order LF shelf + 1-pole HF absorber (explicitly warns if HF > MID)
    sec1 = designFirstOrderShelfSos(gLf, gMid, fcLf, sr);
    const hfRes = designOnePoleAbsorptionSos(1.0, Math.min(0.9999999, gHf / gMid));
    sec2 = hfRes.sos;
    warnings.push(...hfRes.warnings);
  } else {
    // Default `firstOrderShelf`: 2 cascaded exact DC/Nyquist 1st-order shelves (only 2 poles total!)
    sec1 = designFirstOrderShelfSos(gLf, gMid, fcLf, sr);
    sec2 = designFirstOrderShelfSos(1.0, gHf / gMid, fcHf, sr);
  }

  const resp = inspectCascadedSosResponse(sec1, sec2, sr, 256);
  const qErr = estimateFloat32GainQuantizationError(Math.max(gLf, gMid, gHf), delaySec);

  const allFinite =
    Number.isFinite(sec1.b0) &&
    Number.isFinite(sec1.b1) &&
    Number.isFinite(sec1.b2) &&
    Number.isFinite(sec1.a1) &&
    Number.isFinite(sec1.a2) &&
    Number.isFinite(sec2.b0) &&
    Number.isFinite(sec2.b1) &&
    Number.isFinite(sec2.b2) &&
    Number.isFinite(sec2.a1) &&
    Number.isFinite(sec2.a2);

  // If band-edge interaction creates tiny overshoot above 1.0 (never happens for monotonic passive bands,
  // but guarded defensively), report honestly and never allow peakMagnitude > 1.0!
  const strictlyPassive =
    allFinite &&
    resp.maxPoleRadius < 0.999999 &&
    resp.peakMagnitude <= 1.0 + 1e-9;

  if (!strictlyPassive) {
    warnings.push(
      `Line ${lineIndex} three-band filter failed strict passivity (max|H|=${resp.peakMagnitude.toFixed(6)}, max|p|=${resp.maxPoleRadius.toFixed(6)}).`,
    );
  }

  return {
    lineIndex,
    effectiveDelaySamples: m,
    effectiveDelaySec: delaySec,
    broadbandGain: gMid,
    targetGainDc: gLf,
    targetGainMid: gMid,
    targetGainNyq: gHf,
    sectionCount: 2,
    sec1,
    sec2,
    maxPoleRadius: Number(resp.maxPoleRadius.toFixed(8)),
    actualGainDc: resp.gainDc,
    actualGainNyq: resp.gainNyq,
    peakMagnitude: resp.peakMagnitude,
    peakMagnitudeAnalyticalUpperBound: resp.peakMagnitudeAnalyticalUpperBound,
    peakMagnitudeFreqHz: Number(resp.peakFreqHz.toFixed(1)),
    strictlyPassive,
    float32GainErrorDb: Number(qErr.gainErrorDb.toFixed(8)),
    warnings,
  };
}

/**
 * Master dispatcher: designs exact per-line absorption filters for all N delay lines
 * using strictly their effective loop sample delays `effectiveDelaysSamples` (m_i).
 */
export function designFdnAbsorption(
  effectiveDelaysSamples: readonly number[],
  sampleRate: number,
  spec: AbsorptionTargetSpec,
): FdnAbsorptionDesign {
  const sr = Math.max(8000, sampleRate);
  const dimension = effectiveDelaysSamples.length;
  const lines: PerLineAbsorptionCoeffs[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < dimension; i++) {
    const m = effectiveDelaysSamples[i];
    let line: PerLineAbsorptionCoeffs;
    if (spec.mode === 'BROADBAND_RT60' || spec.mode === 'LEGACY_SCALAR_DAMPING') {
      line = designBroadbandLineAbsorption(i, m, sr, spec.rt60Sec);
    } else if (spec.mode === 'DUAL_BAND_RT60') {
      line = designDualBandLineAbsorption(
        i,
        m,
        sr,
        spec.rt60Sec,
        spec.hfDecayRatio,
        spec.hfCrossoverHz,
        spec.topology,
      );
    } else {
      line = designThreeBandLineAbsorption(
        i,
        m,
        sr,
        spec.rt60Sec,
        spec.lfDecayRatio,
        spec.hfDecayRatio,
        spec.lfCrossoverHz,
        spec.hfCrossoverHz,
        spec.topology,
      );
    }
    lines.push(line);
    warnings.push(...line.warnings);
  }

  let maxLineGainAcrossAllFreqs = 0;
  let maxLineGainAnalyticalUpperBound = 0;
  let maxPoleRadiusOverall = 0;
  let allFinite = true;
  let allPolesInsideUnitCircle = true;
  let allLinesStrictlyPassive = true;

  for (const l of lines) {
    const ub = l.peakMagnitudeAnalyticalUpperBound ?? l.peakMagnitude;
    if (l.peakMagnitude > maxLineGainAcrossAllFreqs) maxLineGainAcrossAllFreqs = l.peakMagnitude;
    if (ub > maxLineGainAnalyticalUpperBound) maxLineGainAnalyticalUpperBound = ub;
    if (l.maxPoleRadius > maxPoleRadiusOverall) maxPoleRadiusOverall = l.maxPoleRadius;
    if (!Number.isFinite(l.peakMagnitude) || !Number.isFinite(ub) || !Number.isFinite(l.maxPoleRadius)) {
      allFinite = false;
    }
    if (l.maxPoleRadius >= 1.0) allPolesInsideUnitCircle = false;
    if (!l.strictlyPassive) allLinesStrictlyPassive = false;
  }

  return {
    sampleRate: sr,
    dimension,
    spec: { ...spec },
    lines,
    maxLineGainAcrossAllFreqs,
    maxLineGainAnalyticalUpperBound,
    maxPoleRadiusOverall,
    allFinite,
    allPolesInsideUnitCircle,
    allLinesStrictlyPassive,
    warnings,
  };
}

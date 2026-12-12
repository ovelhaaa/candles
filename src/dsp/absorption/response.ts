/**
 * Per-Line Absorption Frequency Response & Independent Float64 Reference FDN Simulator — Candles M3.3
 *
 * Pure TypeScript, zero React/DOM/WebAudio dependencies.
 *
 * Provides:
 *   1. Exact complex frequency response H_i(e^{j\omega}) evaluation for any PerLineAbsorptionCoeffs
 *   2. Log-frequency per-line attenuation dB curves for UI inspection
 *   3. Independent Float64 time-domain reference True Stereo FDN simulator supporting
 *      per-line absorption filters H_i(z) — completely independent of CausalExecutor so
 *      tests can verify CausalExecutor parity to Float32 buffer precision AND verify
 *      closed-form LTI T(e^{j\omega}) = C * (diag(z^{m_i}) - H(z)*A)^{-1} * B + D!
 */

import { RectangularMatrixData } from '../fdn/matrix/types';
import { evaluateSosComplex } from './shelving';
import { FdnAbsorptionDesign, PerLineAbsorptionCoeffs, SosSectionCoeffs } from './types';

export interface ComplexVal {
  re: number;
  im: number;
}

/**
 * Evaluates exact complex H_i(e^{j*2*pi*freqHz/sampleRate}) for a single delay line's
 * absorption filter (0, 1, or 2 cascaded SOS sections).
 */
export function evaluatePerLineAbsorptionComplex(
  line: PerLineAbsorptionCoeffs,
  freqHz: number,
  sampleRate: number,
): { re: number; im: number; mag: number; magDb: number; phaseRad: number } {
  const omega = (2 * Math.PI * freqHz) / Math.max(8000, sampleRate);

  let re: number;
  let im: number;
  if (line.sectionCount === 0) {
    re = line.broadbandGain;
    im = 0;
  } else if (line.sectionCount === 1) {
    const h1 = evaluateSosComplex(line.sec1, omega);
    re = h1.re;
    im = h1.im;
  } else {
    const h1 = evaluateSosComplex(line.sec1, omega);
    const h2 = evaluateSosComplex(line.sec2, omega);
    re = h1.re * h2.re - h1.im * h2.im;
    im = h1.re * h2.im + h1.im * h2.re;
  }

  const mag = Math.hypot(re, im);
  const magDb = mag > 1e-12 ? 20 * Math.log10(mag) : -240;
  const phaseRad = Math.atan2(im, re);
  return { re, im, mag, magDb, phaseRad };
}

/**
 * Computes effective analytical RT60_i(f) implied by |H_i(e^{j\omega})| for line i:
 *   RT60_i(f) = -3 * D_i / log10(|H_i(f)|) = -3 * ln(10) * D_i / ln(|H_i(f)|)
 * Returns null if |H_i(f)| >= 1.0 (non-decaying) or <= 0.
 */
export function impliedRt60FromMagnitude(mag: number, effectiveDelaySec: number): number | null {
  if (!Number.isFinite(mag) || mag <= 1e-12 || mag >= 1.0 - 1e-12) return null;
  const rt60 = (-3 * Math.LN10 * effectiveDelaySec) / Math.log(mag);
  return Number.isFinite(rt60) && rt60 > 0 ? rt60 : null;
}

export interface PerLineResponseCurveData {
  frequenciesHz: number[];
  perLineMagDb: number[][];
  perLineImpliedRt60Sec: (number | null)[][];
  meanImpliedRt60Sec: (number | null)[];
}

/**
 * Evaluates per-line attenuation (dB) and implied analytical RT60(f) across a frequency grid
 * for all N delay lines in an FdnAbsorptionDesign.
 */
export function evaluateFdnAbsorptionCurves(
  design: FdnAbsorptionDesign,
  frequenciesHz: readonly number[],
): PerLineResponseCurveData {
  const perLineMagDb: number[][] = [];
  const perLineImpliedRt60Sec: (number | null)[][] = [];

  for (let i = 0; i < design.lines.length; i++) {
    const line = design.lines[i];
    const magRow: number[] = [];
    const rtRow: (number | null)[] = [];
    for (let k = 0; k < frequenciesHz.length; k++) {
      const resp = evaluatePerLineAbsorptionComplex(line, frequenciesHz[k], design.sampleRate);
      magRow.push(Number(resp.magDb.toFixed(4)));
      const impRt = impliedRt60FromMagnitude(resp.mag, line.effectiveDelaySec);
      rtRow.push(impRt !== null ? Number(impRt.toFixed(4)) : null);
    }
    perLineMagDb.push(magRow);
    perLineImpliedRt60Sec.push(rtRow);
  }

  const meanImpliedRt60Sec: (number | null)[] = frequenciesHz.map((_, k) => {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < perLineImpliedRt60Sec.length; i++) {
      const v = perLineImpliedRt60Sec[i][k];
      if (v !== null && Number.isFinite(v)) {
        sum += v;
        count++;
      }
    }
    return count > 0 ? Number((sum / count).toFixed(4)) : null;
  });

  return {
    frequenciesHz: [...frequenciesHz],
    perLineMagDb,
    perLineImpliedRt60Sec,
    meanImpliedRt60Sec,
  };
}

/**
 * Applies a single Direct Form II Transposed SOS section in Float64 precision.
 */
function stepSosDf2T(
  x: number,
  sec: SosSectionCoeffs,
  s1: Float64Array,
  s2: Float64Array,
  idx: number,
): number {
  const y = sec.b0 * x + s1[idx];
  s1[idx] = sec.b1 * x - sec.a1 * y + s2[idx];
  s2[idx] = sec.b2 * x - sec.a2 * y;
  return y;
}

/**
 * Independent Float64 Reference True Stereo FDN Simulator with Per-Line Absorption H_i(z).
 *
 * Difference equations (exact causal delay-line convention matching Candles M3.2/M3.3):
 *   1. Read delayed mono vector:  r_i[n] = d_i[n - m_i]
 *   2. Extract wet stereo output: y_wet[n] = wetMix * (C * r[n])
 *      Total output:              y[n] = y_wet[n] + D * x[n]
 *   3. Apply per-line absorption: f_i[n] = H_i(z) { r_i[n] }
 *   4. Mix feedback matrix A:     a[n] = A * f[n]
 *   5. Write mono delay input:    d_i[n] = a_i[n] + (B * x[n])_i
 *
 * Note: Because H_i(z) is applied directly to r_i[n] (the delayed output of line i) before A,
 * each loop traversal through line i incurs exact transfer function z^{-m_i} * H_i(z),
 * so the closed-form LTI 2x2 transfer matrix is:
 *   T(z) = wetMix * C * (diag(z^{m_i}) - A * diag(H_i(z)))^{-1} * B + D
 * (equivalently when A is orthogonal, energy decays by |H_i(f)|^2 per delay D_i!).
 */
export function simulateReferenceStereoFdnWithAbsorption(params: {
  inL: Float32Array | Float64Array;
  inR: Float32Array | Float64Array;
  delaysSamples: readonly number[];
  matrixA: RectangularMatrixData;
  matrixB: RectangularMatrixData;
  matrixC: RectangularMatrixData;
  matrixD?: RectangularMatrixData;
  wetMix?: number;
  design: FdnAbsorptionDesign;
  /** If true, quantizes stored delay-line samples to Float32 to match CausalExecutor buffer format */
  float32DelayStorage?: boolean;
}): { outL: Float64Array; outR: Float64Array } {
  const { inL, inR, delaysSamples, matrixA, matrixB, matrixC, design } = params;
  const n = delaysSamples.length;
  const len = Math.min(inL.length, inR.length);
  const wetMix = params.wetMix ?? 1.0;
  const matD = params.matrixD?.values ?? [0, 0, 0, 0];
  const quantF32 = Boolean(params.float32DelayStorage);

  const outL = new Float64Array(len);
  const outR = new Float64Array(len);

  const bufs: Float64Array[] = delaysSamples.map((m) => new Float64Array(Math.max(1, m)));
  const ptrs = new Int32Array(n);

  const s1_1 = new Float64Array(n);
  const s2_1 = new Float64Array(n);
  const s1_2 = new Float64Array(n);
  const s2_2 = new Float64Array(n);

  const rVec = new Float64Array(n);
  const fVec = new Float64Array(n);

  const A = matrixA.values;
  const B = matrixB.values;
  const C = matrixC.values;

  for (let t = 0; t < len; t++) {
    const xL = inL[t];
    const xR = inR[t];

    // 1. Read delayed samples r_i[t] = d_i[t - m_i]
    for (let i = 0; i < n; i++) {
      rVec[i] = bufs[i][ptrs[i]];
    }

    // 2. Output extraction y = wetMix * C * r + D * x
    let yL = 0;
    let yR = 0;
    for (let i = 0; i < n; i++) {
      yL += C[i] * rVec[i];
      yR += C[n + i] * rVec[i];
    }
    outL[t] = wetMix * yL + matD[0] * xL + matD[1] * xR;
    outR[t] = wetMix * yR + matD[2] * xL + matD[3] * xR;

    // 3. Per-line causal absorption H_i(z)
    for (let i = 0; i < n; i++) {
      const line = design.lines[i];
      if (line.sectionCount === 0) {
        fVec[i] = rVec[i] * line.broadbandGain;
      } else if (line.sectionCount === 1) {
        fVec[i] = stepSosDf2T(rVec[i], line.sec1, s1_1, s2_1, i);
      } else {
        const mid = stepSosDf2T(rVec[i], line.sec1, s1_1, s2_1, i);
        fVec[i] = stepSosDf2T(mid, line.sec2, s1_2, s2_2, i);
      }
    }

    // 4 & 5. Matrix feedback A * f + B * x -> write mono delay line
    for (let i = 0; i < n; i++) {
      let fb = 0;
      const rowOff = i * n;
      for (let j = 0; j < n; j++) {
        fb += A[rowOff + j] * fVec[j];
      }
      const inj = B[i * 2] * xL + B[i * 2 + 1] * xR;
      const sample = fb + inj;
      const p = ptrs[i];
      bufs[i][p] = quantF32 ? Math.fround(sample) : sample;
      ptrs[i] = p + 1 >= bufs[i].length ? 0 : p + 1;
    }
  }

  return { outL, outR };
}

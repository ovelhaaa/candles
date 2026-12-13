/**
 * Normative True Stereo FDN Mathematical Reference, LTI Transfer Matrix & Energy Verification
 * — Candles M3.2 (M3.2.1–M3.2.3, M3.2.16–M3.2.18)
 *
 * Normative discrete-time equations:
 *   r_i[n] = H_i(z) * z^(-m_i) * s_i[n]
 *   s[n]   = B * x[n] + A * r[n]
 *   y[n]   = C * r[n] + D * x[n]
 *
 * Per-line filter H_i(z) (basic M3.2 1-pole low-pass damping + scalar gain):
 *   u_i[n] = z^(-m_i) * s_i[n]  (integer or fractional read from mono delay line i)
 *   lp_i[n] = (1 - d_i) * u_i[n] + d_i * lp_i[n - 1]
 *   r_i[n]  = g_i * lp_i[n]
 *   => H_i(z) = g_i * (1 - d_i) / (1 - d_i * z^-1)
 *   When d_i = 0, H_i(z) = g_i (pure scalar gain; lossless when g_i = 1 and AᵀA = I).
 *
 * Closed-form LTI 2×2 transfer matrix (offline verification ONLY, never in hot path):
 *   T(z) = D + C * Q(z) * (I - A * Q(z))^(-1) * B
 *   where Q(z) = diag(H_0(z) * z^(-m_0), ..., H_{N-1}(z) * z^(-m_{N-1})).
 */

import {
  FdnDimension,
  FeedbackMatrixSpec,
  InjectionMatrixSpec,
  ExtractionMatrixSpec,
  RectangularMatrixData,
} from '../matrix/types';
import { buildFeedbackMatrix, createFeedbackMatrixApplicator } from '../matrix/feedbackMatrices';
import { buildInjectionMatrix } from '../injection/injectionMatrix';
import { buildExtractionMatrix } from '../extraction/extractionMatrix';
import { MonoDelayLine, MonoDelayInterpolation } from '../monoDelayLine';
import type { FdnAbsorptionDesign } from '../../absorption/types';
import { evaluatePerLineAbsorptionComplex } from '../../absorption/response';

/**
 * M3.4.0-D: Explicit extraction tap convention for True Stereo FDN output C * tap[n]:
 *   - `POST_ABSORPTION_TAP`: Legacy M3.2 scalar-damping convention where C extracts after H_i(z) (r_i[n] = H_i(z) u_i[n]).
 *   - `PRE_ABSORPTION_TAP`:  M3.3/M3.4 per-line absorption convention where C extracts raw delayed u_i[n] = z^{-m_i} s_i[n]
 *                            and H_i(z) runs strictly on the feedback path into A.
 */
export type StereoFdnExtractionTapPosition = 'POST_ABSORPTION_TAP' | 'PRE_ABSORPTION_TAP';

export interface ReferenceFdnConfig {
  dimension: FdnDimension;
  sampleRate: number;
  delaysSamples: number[]; // length N, each >= 1
  gains: number[]; // length N
  damping: number[]; // length N, each in [0, 0.99]
  matrixA: RectangularMatrixData; // N×N
  matrixB: RectangularMatrixData; // N×2
  matrixC: RectangularMatrixData; // 2×N
  matrixD?: RectangularMatrixData; // optional 2×2 (default zeros)
  interpolation?: MonoDelayInterpolation;
  /** Optional explicit Freeze mode (experimental): sets g_i=1, d_i=0, freezes input injection B=0 */
  freeze?: boolean;
  /** Optional feedback spec for fast-path testing */
  feedbackSpec?: FeedbackMatrixSpec;
  /** Optional M3.3 per-line absorption design H_i(z) applied on feedback path */
  perLineAbsorption?: FdnAbsorptionDesign;
  /** M3.4.0-D: Explicit extraction tap convention (defaults: PRE_ABSORPTION_TAP for perLineAbsorption, POST_ABSORPTION_TAP for legacy) */
  extractionTapPosition?: StereoFdnExtractionTapPosition;
  /** Optional wet mix scalar (default 1.0) */
  wetMix?: number;
}

export interface ComplexNumber {
  re: number;
  im: number;
}

export interface TransferMatrixAtFreq {
  freqHz: number;
  tLL: ComplexNumber;
  tLR: ComplexNumber;
  tRL: ComplexNumber;
  tRR: ComplexNumber;
  magLL: number;
  magLR: number;
  magRL: number;
  magRR: number;
  sigma1: number;
  sigma2: number;
  conditionNumber: number;
  isRank1Collapsed: boolean;
}

export interface PerLineEnergyStats {
  lineIndex: number;
  delaySamples: number;
  capacitySamples: number;
  gain: number;
  damping: number;
  peakAbs: number;
  rms: number;
  accumulatedEnergy: number;
  storedBufferEnergy: number;
  nonFiniteCount: number;
}

export interface ReferenceFdnSimResult {
  outL: Float64Array;
  outR: Float64Array;
  storedEnergyCurve: Float64Array; // sampled every `energyStride` samples
  energyStride: number;
  perLineStats: PerLineEnergyStats[];
  totalInputEnergy: number;
  totalOutputEnergy: number;
  finalStoredEnergy: number;
  nonFiniteCount: number;
}

function cAdd(a: ComplexNumber, b: ComplexNumber): ComplexNumber {
  return { re: a.re + b.re, im: a.im + b.im };
}
function cSub(a: ComplexNumber, b: ComplexNumber): ComplexNumber {
  return { re: a.re - b.re, im: a.im - b.im };
}
function cMul(a: ComplexNumber, b: ComplexNumber): ComplexNumber {
  return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re };
}
function cDiv(a: ComplexNumber, b: ComplexNumber): ComplexNumber {
  const denom = b.re * b.re + b.im * b.im;
  if (denom < 1e-30) return { re: 0, im: 0 };
  return { re: (a.re * b.re + a.im * b.im) / denom, im: (a.im * b.re - a.re * b.im) / denom };
}
function cAbs(a: ComplexNumber): number {
  return Math.hypot(a.re, a.im);
}

/**
 * Solves M * X = RHS for complex N×N M and N×2 RHS using Gauss-Jordan with partial pivoting.
 */
function solveComplexLinearSystemNby2(
  M: ComplexNumber[][],
  RHS: ComplexNumber[][],
): ComplexNumber[][] | null {
  const n = M.length;
  const a: ComplexNumber[][] = M.map((row) => row.map((c) => ({ ...c })));
  const b: ComplexNumber[][] = RHS.map((row) => row.map((c) => ({ ...c })));

  for (let col = 0; col < n; col++) {
    let bestRow = col;
    let bestMag = cAbs(a[col][col]);
    for (let r = col + 1; r < n; r++) {
      const m = cAbs(a[r][col]);
      if (m > bestMag) {
        bestMag = m;
        bestRow = r;
      }
    }
    if (bestMag < 1e-14) return null;
    if (bestRow !== col) {
      [a[col], a[bestRow]] = [a[bestRow], a[col]];
      [b[col], b[bestRow]] = [b[bestRow], b[col]];
    }
    const piv = a[col][col];
    for (let c = col; c < n; c++) a[col][c] = cDiv(a[col][c], piv);
    for (let j = 0; j < 2; j++) b[col][j] = cDiv(b[col][j], piv);

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r][col];
      if (cAbs(f) > 1e-16) {
        for (let c = col; c < n; c++) {
          a[r][c] = cSub(a[r][c], cMul(f, a[col][c]));
        }
        for (let j = 0; j < 2; j++) {
          b[r][j] = cSub(b[r][j], cMul(f, b[col][j]));
        }
      }
    }
  }
  return b;
}

/**
 * Computes exact singular values σ₁ >= σ₂ >= 0 of a complex 2×2 matrix T = [[a, b], [c, d]].
 * Eigenvalues of T^H * T are roots of λ² - tr * λ + det = 0.
 */
export function computeComplex2x2SingularValues(
  t00: ComplexNumber,
  t01: ComplexNumber,
  t10: ComplexNumber,
  t11: ComplexNumber,
): { sigma1: number; sigma2: number; conditionNumber: number; isRank1Collapsed: boolean } {
  const n00 = t00.re * t00.re + t00.im * t00.im;
  const n01 = t01.re * t01.re + t01.im * t01.im;
  const n10 = t10.re * t10.re + t10.im * t10.im;
  const n11 = t11.re * t11.re + t11.im * t11.im;

  // Gram matrix G = T^H * T: G00 = |t00|^2 + |t10|^2, G11 = |t01|^2 + |t11|^2
  // G01 = conj(t00)*t01 + conj(t10)*t11
  const g00 = n00 + n10;
  const g11 = n01 + n11;
  const g01Re = t00.re * t01.re + t00.im * t01.im + t10.re * t11.re + t10.im * t11.im;
  const g01Im = t00.re * t01.im - t00.im * t01.re + t10.re * t11.im - t10.im * t11.re;
  const g01MagSq = g01Re * g01Re + g01Im * g01Im;

  const trace = g00 + g11;
  const det = Math.max(0, g00 * g11 - g01MagSq);
  const disc = Math.sqrt(Math.max(0, trace * trace - 4 * det));
  const lam1 = Math.max(0, 0.5 * (trace + disc));
  const lam2 = Math.max(0, 0.5 * (trace - disc));
  const sigma1 = Math.sqrt(lam1);
  const sigma2 = Math.sqrt(lam2);
  const conditionNumber = sigma2 > 1e-12 ? sigma1 / sigma2 : sigma1 > 1e-12 ? Infinity : 1;
  const isRank1Collapsed = sigma1 > 1e-9 && sigma2 / sigma1 < 1e-3;
  return { sigma1, sigma2, conditionNumber, isRank1Collapsed };
}

/**
 * Evaluates exact closed-form LTI transfer matrix T(e^{jω}) = D + wetMix * C * E(z) * (I - A*Q(z))^-1 * B
 * for offline mathematical verification of small FDNs (N ∈ {2, 4, 8}).
 *
 * M3.4.0-D: Respects explicit `extractionTapPosition`:
 *   - `POST_ABSORPTION_TAP`: E_i(z) = Q_i(z) = H_i(z) * z^{-m_i} (legacy M3.2 scalar damping)
 *   - `PRE_ABSORPTION_TAP`:  E_i(z) = z^{-m_i}, Q_i(z) = H_i(z) * z^{-m_i} (M3.3/M3.4 per-line absorption)
 */
export function evaluateLtiTransferMatrix(
  config: ReferenceFdnConfig,
  frequenciesHz: number[],
): TransferMatrixAtFreq[] {
  const n = config.dimension;
  const sr = config.sampleRate;
  const A = config.matrixA.values;
  const B = config.matrixB.values;
  const C = config.matrixC.values;
  const D = config.matrixD?.values ?? [0, 0, 0, 0];

  const wetMix = config.wetMix ?? 1.0;
  const perLineAbs = config.perLineAbsorption;
  const tapPos: StereoFdnExtractionTapPosition =
    config.extractionTapPosition ?? (perLineAbs ? 'PRE_ABSORPTION_TAP' : 'POST_ABSORPTION_TAP');
  const results: TransferMatrixAtFreq[] = [];

  for (const freqHz of frequenciesHz) {
    const omega = (2 * Math.PI * freqHz) / sr;
    const zInv: ComplexNumber = { re: Math.cos(-omega), im: Math.sin(-omega) };

    const Q: ComplexNumber[] = new Array(n);
    const E: ComplexNumber[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const m = config.delaysSamples[i];
      const delayPhase: ComplexNumber = { re: Math.cos(-omega * m), im: Math.sin(-omega * m) };
      if (perLineAbs && perLineAbs.lines[i]) {
        const resp = evaluatePerLineAbsorptionComplex(perLineAbs.lines[i], freqHz, sr);
        const H: ComplexNumber = { re: resp.re, im: resp.im };
        Q[i] = cMul(H, delayPhase);
        E[i] = tapPos === 'POST_ABSORPTION_TAP' ? Q[i] : delayPhase;
      } else {
        const g = config.gains[i];
        const d = Math.max(0, Math.min(0.999, config.damping[i] ?? 0));
        // H_i(z) = g * (1 - d) / (1 - d * z^-1)
        const num: ComplexNumber = { re: g * (1 - d), im: 0 };
        const den: ComplexNumber = { re: 1 - d * zInv.re, im: -d * zInv.im };
        const H = cDiv(num, den);
        Q[i] = cMul(H, delayPhase);
        E[i] = tapPos === 'PRE_ABSORPTION_TAP' ? delayPhase : Q[i];
      }
    }

    // Build M = I - A * Q(z) and RHS = B
    const M: ComplexNumber[][] = Array.from({ length: n }, (_, r) =>
      Array.from({ length: n }, (_, c) => {
        const aq = { re: A[r * n + c] * Q[c].re, im: A[r * n + c] * Q[c].im };
        return r === c ? { re: 1 - aq.re, im: -aq.im } : { re: -aq.re, im: -aq.im };
      }),
    );
    const RHS: ComplexNumber[][] = Array.from({ length: n }, (_, r) => [
      { re: B[r * 2], im: 0 },
      { re: B[r * 2 + 1], im: 0 },
    ]);

    const S = solveComplexLinearSystemNby2(M, RHS);
    if (!S) {
      results.push({
        freqHz,
        tLL: { re: 0, im: 0 },
        tLR: { re: 0, im: 0 },
        tRL: { re: 0, im: 0 },
        tRR: { re: 0, im: 0 },
        magLL: 0,
        magLR: 0,
        magRL: 0,
        magRR: 0,
        sigma1: 0,
        sigma2: 0,
        conditionNumber: 1,
        isRank1Collapsed: false,
      });
      continue;
    }

    // R = E * S, T = D + wetMix * C * R
    const R: ComplexNumber[][] = Array.from({ length: n }, (_, i) => [
      cMul(E[i], S[i][0]),
      cMul(E[i], S[i][1]),
    ]);

    let tLL: ComplexNumber = { re: D[0], im: 0 };
    let tLR: ComplexNumber = { re: D[1], im: 0 };
    let tRL: ComplexNumber = { re: D[2], im: 0 };
    let tRR: ComplexNumber = { re: D[3], im: 0 };

    for (let i = 0; i < n; i++) {
      const cL = wetMix * C[i];
      const cR = wetMix * C[n + i];
      tLL = cAdd(tLL, { re: cL * R[i][0].re, im: cL * R[i][0].im });
      tLR = cAdd(tLR, { re: cL * R[i][1].re, im: cL * R[i][1].im });
      tRL = cAdd(tRL, { re: cR * R[i][0].re, im: cR * R[i][0].im });
      tRR = cAdd(tRR, { re: cR * R[i][1].re, im: cR * R[i][1].im });
    }

    const svd = computeComplex2x2SingularValues(tLL, tLR, tRL, tRR);
    results.push({
      freqHz,
      tLL,
      tLR,
      tRL,
      tRR,
      magLL: cAbs(tLL),
      magLR: cAbs(tLR),
      magRL: cAbs(tRL),
      magRR: cAbs(tRR),
      sigma1: svd.sigma1,
      sigma2: svd.sigma2,
      conditionNumber: Number.isFinite(svd.conditionNumber) ? svd.conditionNumber : 1e9,
      isRank1Collapsed: svd.isRank1Collapsed,
    });
  }

  return results;
}

/**
 * Sample-by-sample Float64 reference simulator for True Stereo FDN (with real MonoDelayLine buffers).
 * Supports lossless (`g_i = 1, d_i = 0`), dissipative (`|g_i| < 1`), and explicit Freeze mode.
 */
export function simulateTrueStereoFdnReference(
  config: ReferenceFdnConfig,
  inL: Float32Array | Float64Array,
  inR: Float32Array | Float64Array,
  options: {
    energyStride?: number;
    freezeStartSample?: number;
  } = {},
): ReferenceFdnSimResult {
  const n = config.dimension;
  const totalSamples = Math.min(inL.length, inR.length);
  const stride = Math.max(1, Math.trunc(options.energyStride ?? 64));
  const interp: MonoDelayInterpolation = config.interpolation ?? 'integer';

  const lines = config.delaysSamples.map((m) => new MonoDelayLine(Math.max(16, Math.ceil(m) + 8)));
  const lpState = new Float64Array(n);
  const rVec = new Float64Array(n);
  const fbVec = new Float64Array(n);
  const peakPerLine = new Float64Array(n);
  const energyPerLine = new Float64Array(n);
  const nonFinitePerLine = new Int32Array(n);

  const applicator = config.feedbackSpec
    ? createFeedbackMatrixApplicator(config.feedbackSpec)
    : createFeedbackMatrixApplicator({
        dimension: n,
        family: 'custom',
        customValues: config.matrixA.values,
      });

  const B = config.matrixB.values;
  const C = config.matrixC.values;
  const D = config.matrixD?.values ?? [0, 0, 0, 0];

  const outL = new Float64Array(totalSamples);
  const outR = new Float64Array(totalSamples);
  const curveLen = Math.ceil(totalSamples / stride);
  const storedEnergyCurve = new Float64Array(curveLen);

  let totalInE = 0;
  let totalOutE = 0;
  let totalNonFinite = 0;

  for (let t = 0; t < totalSamples; t++) {
    const isFrozen =
      Boolean(config.freeze) ||
      (options.freezeStartSample !== undefined && t >= options.freezeStartSample);

    const xL = isFrozen ? 0 : inL[t];
    const xR = isFrozen ? 0 : inR[t];
    totalInE += xL * xL + xR * xR;

    // 1. Read mono delay lines & apply H_i(z)
    for (let i = 0; i < n; i++) {
      const delayed = lines[i].readAtOffset(config.delaysSamples[i], interp);
      const d = isFrozen ? 0 : Math.max(0, Math.min(0.999, config.damping[i] ?? 0));
      const g = isFrozen ? 1.0 : config.gains[i];
      const lp = (1 - d) * delayed + d * lpState[i];
      lpState[i] = lp;
      const ri = g * lp;
      rVec[i] = ri;

      if (!Number.isFinite(ri)) {
        nonFinitePerLine[i]++;
        totalNonFinite++;
      } else {
        const a = Math.abs(ri);
        if (a > peakPerLine[i]) peakPerLine[i] = a;
        energyPerLine[i] += ri * ri;
      }
    }

    // 2. Output y[n] = C * r[n] + D * x[n]
    let yL = D[0] * xL + D[1] * xR;
    let yR = D[2] * xL + D[3] * xR;
    for (let i = 0; i < n; i++) {
      yL += C[i] * rVec[i];
      yR += C[n + i] * rVec[i];
    }
    outL[t] = yL;
    outR[t] = yR;
    totalOutE += yL * yL + yR * yR;

    // 3. Feedback s[n] = B * x[n] + A * r[n]
    applicator.apply(rVec, fbVec);
    for (let i = 0; i < n; i++) {
      const si = B[i * 2] * xL + B[i * 2 + 1] * xR + fbVec[i];
      lines[i].write(si);
    }

    if (t % stride === 0) {
      // Exact stored active-delay energy across [1..m_i] slots
      let stored = 0;
      for (let i = 0; i < n; i++) {
        // Sum squared values of the exact m_i causal samples stored in line i
        const mInt = Math.max(1, Math.round(config.delaysSamples[i]));
        for (let k = 1; k <= mInt; k++) {
          const v = lines[i].readInteger(k);
          stored += v * v;
        }
      }
      storedEnergyCurve[Math.floor(t / stride)] = stored;
    }
  }

  let finalStored = 0;
  const perLineStats: PerLineEnergyStats[] = lines.map((line, i) => {
    const mInt = Math.max(1, Math.round(config.delaysSamples[i]));
    let activeStored = 0;
    for (let k = 1; k <= mInt; k++) {
      const v = line.readInteger(k);
      activeStored += v * v;
    }
    finalStored += activeStored;
    return {
      lineIndex: i,
      delaySamples: config.delaysSamples[i],
      capacitySamples: line.capacitySamples,
      gain: config.gains[i],
      damping: config.damping[i] ?? 0,
      peakAbs: Number(peakPerLine[i].toFixed(6)),
      rms: Number(Math.sqrt(energyPerLine[i] / Math.max(1, totalSamples)).toFixed(6)),
      accumulatedEnergy: Number(energyPerLine[i].toFixed(6)),
      storedBufferEnergy: Number(activeStored.toFixed(6)),
      nonFiniteCount: nonFinitePerLine[i],
    };
  });

  return {
    outL,
    outR,
    storedEnergyCurve,
    energyStride: stride,
    perLineStats,
    totalInputEnergy: totalInE,
    totalOutputEnergy: totalOutE,
    finalStoredEnergy: finalStored,
    nonFiniteCount: totalNonFinite,
  };
}

/**
 * Convenience builder to create a valid ReferenceFdnConfig from matrix specs.
 */
export function buildReferenceFdnConfig(params: {
  dimension: FdnDimension;
  sampleRate: number;
  delaysSamples: number[];
  gains: number[];
  damping?: number[];
  feedbackSpec: FeedbackMatrixSpec;
  injectionSpec: InjectionMatrixSpec;
  extractionSpec: ExtractionMatrixSpec;
  matrixD?: RectangularMatrixData;
  interpolation?: MonoDelayInterpolation;
}): ReferenceFdnConfig {
  const matrixA = buildFeedbackMatrix(params.feedbackSpec);
  const matrixB = buildInjectionMatrix(params.injectionSpec);
  const matrixC = buildExtractionMatrix(params.extractionSpec, matrixB);
  return {
    dimension: params.dimension,
    sampleRate: params.sampleRate,
    delaysSamples: params.delaysSamples,
    gains: params.gains,
    damping: params.damping ?? new Array(params.dimension).fill(0),
    matrixA,
    matrixB,
    matrixC,
    matrixD: params.matrixD,
    interpolation: params.interpolation ?? 'integer',
    feedbackSpec: params.feedbackSpec,
  };
}

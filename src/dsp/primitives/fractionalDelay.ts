/**
 * Unified Strictly Causal Fractional Delay Library — Candles M3.4 (Part B)
 *
 * Pure TypeScript, zero React/DOM/WebAudio dependencies, zero steady-state allocations,
 * C++ portable design (contiguous Float32 circular delay buffer + Float64 state arrays).
 *
 * Conventions:
 *   - Buffer holds mono samples for a delay line in slice [offset .. offset + cap - 1].
 *   - `ptr` is the NEXT write index (0 <= ptr < cap).
 *   - Sample written k samples ago (1 <= k <= cap - 1) sits at index `(ptr - k + cap) % cap`.
 *   - `ptr` itself holds the oldest sample (k = cap) and MUST NEVER be read for causal delay < cap.
 *   - All fractional delay kernels read strictly past samples (k >= 1) BEFORE write!
 *
 * Supported Interpolators:
 *   0. `integer`:             Reference fast-path (k = round(d) >= 1). Zero HF loss, 0 overshoot.
 *   1. `linear`:              2-point linear interpolation (d >= 1.0). Convex combination: proven |H(w)| <= 1.
 *                             Lowest cost; noticeable HF roll-off near alpha = 0.5.
 *   2. `cubic`:               4-point Catmull-Rom / Cubic Hermite (d >= 2.0). Exact at integer delays,
 *                             much lower HF attenuation than linear, 4-sample causal stencil [d0-1..d0+2].
 *   3. `allpassExperimental`: 1st-order Thiran All-Pass (d >= 1.18, delta in [0.18, 1.18]).
 *                             LTI unit magnitude |H(w)| === 1, BUT time-varying modulation and
 *                             integer-boundary crossings are NOT proven passive in LTV operation!
 *                             Explicitly tagged ALLPASS_FRACTIONAL_DELAY_EXPERIMENTAL.
 */

export type FractionalDelayInterpolator =
  | 'integer'
  | 'linear'
  | 'cubic'
  | 'allpassExperimental';

export const FRACTIONAL_INTERPOLATOR_NAMES: readonly FractionalDelayInterpolator[] = [
  'integer',
  'linear',
  'cubic',
  'allpassExperimental',
] as const;

export interface FractionalInterpolatorSpec {
  id: FractionalDelayInterpolator;
  index: number;
  label: string;
  /** Minimum strictly causal delay in samples (must hold even at peak negative modulation excursion!) */
  minCausalDelaySamples: number;
  /** Extra samples needed on the "future-ward" side of floor(d) (e.g., d0 - 1 for cubic) */
  negStencilMarginSamples: number;
  /** Extra samples needed on the "past-ward" side of ceil(d) (e.g., d0 + 2 for cubic) */
  posStencilMarginSamples: number;
  /** Total extra guard samples added to circular buffer capacity beyond max(d_nom + maxExcursion) */
  bufferGuardSamples: number;
  /** True if interpolator maintains recursive internal state across samples */
  stateful: boolean;
  /** Number of Float64 state variables per line */
  stateFloatsPerLine: number;
  /** Approximate scalar floating-point operations per sample per line */
  flopsPerSample: {
    mul: number;
    addSub: number;
    total: number;
  };
  /** Proven or evaluated worst-case static LTI magnitude gain sup_{alpha, omega} |H(e^{j*omega})| */
  maxStaticMagnitudeGain: number;
  /** True if static LTI passivity (|H| <= 1) is proven analytically */
  staticLtiPassiveProven: boolean;
  /** True if safe under time-varying modulation (LTV) with bounded passivity margins */
  recommendedForModulatedFdn: boolean;
  /** Explicit experimental tag (true ONLY for Thiran all-pass under LTV modulation) */
  isExperimental: boolean;
  experimentalTag: string | null;
  passivityNote: string;
}

export const FRACTIONAL_INTERPOLATOR_SPECS: Record<
  FractionalDelayInterpolator,
  FractionalInterpolatorSpec
> = {
  integer: {
    id: 'integer',
    index: 0,
    label: 'Integer (Reference)',
    minCausalDelaySamples: 1,
    negStencilMarginSamples: 0,
    posStencilMarginSamples: 1,
    bufferGuardSamples: 2,
    stateful: false,
    stateFloatsPerLine: 0,
    flopsPerSample: { mul: 0, addSub: 1, total: 1 },
    maxStaticMagnitudeGain: 1.0,
    staticLtiPassiveProven: true,
    recommendedForModulatedFdn: false,
    isExperimental: false,
    experimentalTag: null,
    passivityNote: 'Exact static integer delay z^{-m}. Unit magnitude; step discontinuities if modulated.',
  },
  linear: {
    id: 'linear',
    index: 1,
    label: 'Linear (2-pt)',
    minCausalDelaySamples: 1,
    negStencilMarginSamples: 0,
    posStencilMarginSamples: 1,
    bufferGuardSamples: 3,
    stateful: false,
    stateFloatsPerLine: 0,
    flopsPerSample: { mul: 1, addSub: 2, total: 3 },
    maxStaticMagnitudeGain: 1.0,
    staticLtiPassiveProven: true,
    recommendedForModulatedFdn: true,
    isExperimental: false,
    experimentalTag: null,
    passivityNote:
      'Convex combination (1-a)x[n-d0] + a*x[n-d0-1]: proven |H(w)| <= 1 for all w, a in [0,1]. Attenuates HF.',
  },
  cubic: {
    id: 'cubic',
    index: 2,
    label: 'Cubic Hermite / Catmull-Rom (4-pt)',
    minCausalDelaySamples: 2,
    negStencilMarginSamples: 1,
    posStencilMarginSamples: 2,
    bufferGuardSamples: 4,
    stateful: false,
    stateFloatsPerLine: 0,
    flopsPerSample: { mul: 7, addSub: 9, total: 16 },
    maxStaticMagnitudeGain: 1.0,
    staticLtiPassiveProven: true,
    recommendedForModulatedFdn: true,
    isExperimental: false,
    experimentalTag: null,
    passivityNote:
      '4-point Catmull-Rom over [d0-1, d0, d0+1, d0+2] requiring d >= 2.0. Low HF loss; static |H(w)| <= 1.0000.',
  },
  allpassExperimental: {
    id: 'allpassExperimental',
    index: 3,
    label: '1st-Order Thiran All-Pass (Experimental)',
    minCausalDelaySamples: 2,
    negStencilMarginSamples: 0,
    posStencilMarginSamples: 2,
    bufferGuardSamples: 4,
    stateful: true,
    stateFloatsPerLine: 2,
    flopsPerSample: { mul: 1, addSub: 2, total: 3 },
    maxStaticMagnitudeGain: 1.0,
    staticLtiPassiveProven: true,
    recommendedForModulatedFdn: false,
    isExperimental: true,
    experimentalTag: 'ALLPASS_FRACTIONAL_DELAY_EXPERIMENTAL',
    passivityNote:
      'LTI magnitude is identically 1.0, but time-varying pole eta[n] and integer-tap hops can inject transient energy in LTV loops. Experimental only.',
  },
};

export function getInterpolatorSpec(kind: FractionalDelayInterpolator): FractionalInterpolatorSpec {
  return FRACTIONAL_INTERPOLATOR_SPECS[kind] ?? FRACTIONAL_INTERPOLATOR_SPECS.cubic;
}

export function resolveInterpolatorName(
  val: number | string | undefined,
  fallback: FractionalDelayInterpolator = 'cubic',
): FractionalDelayInterpolator {
  if (typeof val === 'string') {
    if ((FRACTIONAL_INTERPOLATOR_NAMES as readonly string[]).includes(val)) {
      return val as FractionalDelayInterpolator;
    }
    if (val === 'allpass') return 'allpassExperimental';
    return fallback;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    const idx = Math.max(
      0,
      Math.min(FRACTIONAL_INTERPOLATOR_NAMES.length - 1, Math.round(val)),
    );
    return FRACTIONAL_INTERPOLATOR_NAMES[idx];
  }
  return fallback;
}

export function interpolatorNameToIndex(kind: FractionalDelayInterpolator): number {
  return FRACTIONAL_INTERPOLATOR_SPECS[kind]?.index ?? 2;
}

/**
 * Exact integer reference read from a sub-slice [offset .. offset + cap - 1] of a mono Float32Array.
 * Enforces 1 <= dInt <= cap - 1.
 */
export function readDelayIntegerRawOffset(
  buf: Float32Array,
  offset: number,
  cap: number,
  ptr: number,
  delaySamples: number,
): number {
  let d = Math.round(delaySamples);
  if (d < 1) d = 1;
  else if (d >= cap) d = cap - 1;
  let idx = ptr - d;
  if (idx < 0) idx += cap;
  return buf[offset + idx];
}

/**
 * Strictly causal 2-point linear fractional delay read from mono sub-slice [offset .. offset + cap - 1].
 * Enforces 1.0 <= d <= cap - 2.0. Exact at integer delays (frac === 0).
 */
export function readDelayLinearRawOffset(
  buf: Float32Array,
  offset: number,
  cap: number,
  ptr: number,
  delaySamples: number,
): number {
  const maxD = cap - 2;
  let d = delaySamples;
  if (!(d >= 1.0)) d = 1.0;
  else if (d > maxD) d = maxD;

  const d0 = d | 0;
  const frac = d - d0;
  let i0 = ptr - d0;
  if (i0 < 0) i0 += cap;
  let i1 = i0 - 1;
  if (i1 < 0) i1 += cap;

  const s0 = buf[offset + i0];
  const s1 = buf[offset + i1];
  return s0 + frac * (s1 - s0);
}

/**
 * Strictly causal 4-point Catmull-Rom / Cubic Hermite fractional delay read from mono sub-slice.
 * Stencil: [d0 - 1, d0, d0 + 1, d0 + 2].
 * Strictly enforces 2.0 <= d <= cap - 3.0 so `d0 - 1 >= 1` (NEVER touches ptr / x[n]) and
 * `d0 + 2 <= cap - 1` (NEVER wraps past oldest sample).
 * Exact at integer delays (frac === 0 -> returns y0 = x[n - d0] bit-exactly!).
 */
export function readDelayCubicCatmullRomRawOffset(
  buf: Float32Array,
  offset: number,
  cap: number,
  ptr: number,
  delaySamples: number,
): number {
  if (cap < 6) {
    return readDelayLinearRawOffset(buf, offset, cap, ptr, delaySamples);
  }
  const maxD = cap - 3;
  let d = delaySamples;
  if (!(d >= 2.0)) d = 2.0;
  else if (d > maxD) d = maxD;

  const d0 = d | 0;
  const frac = d - d0;
  if (frac === 0) {
    let idx = ptr - d0;
    if (idx < 0) idx += cap;
    return buf[offset + idx];
  }

  let i0 = ptr - d0;
  if (i0 < 0) i0 += cap;

  // yM1 = x[n - (d0 - 1)] -> index (i0 + 1) % cap
  const iM1 = i0 + 1 >= cap ? 0 : i0 + 1;
  // y1 = x[n - (d0 + 1)] -> index (i0 - 1 + cap) % cap
  const i1 = i0 - 1 < 0 ? cap - 1 : i0 - 1;
  // y2 = x[n - (d0 + 2)] -> index (i1 - 1 + cap) % cap
  const i2 = i1 - 1 < 0 ? cap - 1 : i1 - 1;

  const yM1 = buf[offset + iM1];
  const y0 = buf[offset + i0];
  const y1 = buf[offset + i1];
  const y2 = buf[offset + i2];

  // Catmull-Rom / Cubic Hermite polynomial on frac in (0, 1)
  const c0 = y0;
  const c1 = 0.5 * (y1 - yM1);
  const c2 = yM1 - 2.5 * y0 + 2.0 * y1 - 0.5 * y2;
  const c3 = 0.5 * (y2 - yM1) + 1.5 * (y0 - y1);
  return ((c3 * frac + c2) * frac + c1) * frac + c0;
}

/**
 * EXPERIMENTAL (ALLPASS_FRACTIONAL_DELAY_EXPERIMENTAL):
 * 1st-order Thiran All-Pass fractional delay reader over mono sub-slice.
 *
 * Splits delay d = dInt + delta with delta in [0.18, 1.18] (so pole eta = (1 - delta)/(1 + delta)
 * stays strictly inside [-0.0826, +0.6949], avoiding pole proximity to +/- 1).
 *
 * Difference equation:
 *   xDel = buf[offset + (ptr - dInt) mod cap]
 *   y[n] = eta * (xDel - yPrev) + xPrev
 *   xPrev = xDel; yPrev = y[n]
 *
 * NOTE: Advances stateful xPrev/yPrev EXACTLY ONCE per call — caller MUST invoke at most once
 * per sample per delay line!
 */
export function readDelayAllpassFirstOrderRawOffset(
  buf: Float32Array,
  offset: number,
  cap: number,
  ptr: number,
  delaySamples: number,
  xPrevArr: Float64Array,
  yPrevArr: Float64Array,
  lineIdx: number,
): number {
  const maxD = cap - 2.2;
  let d = delaySamples;
  if (!(d >= 1.18)) d = 1.18;
  else if (d > maxD) d = maxD;

  // Choose integer tap so fractional part delta = d - dInt lies in [0.18, 1.18)
  const dInt = Math.max(1, Math.min(cap - 2, Math.floor(d - 0.18)));
  const delta = d - dInt;
  const eta = (1.0 - delta) / (1.0 + delta);

  let idx = ptr - dInt;
  if (idx < 0) idx += cap;
  const xDel = buf[offset + idx];

  const y = eta * (xDel - yPrevArr[lineIdx]) + xPrevArr[lineIdx];
  xPrevArr[lineIdx] = xDel;
  yPrevArr[lineIdx] = y;
  return y;
}

/**
 * Analytical static frequency response H(e^{j*omega}) of a fractional delay interpolator
 * at a fixed fractional offset `fracAlpha` in [0, 1).
 */
export interface InterpolatorStaticFrequencyPoint {
  freqHz: number;
  omegaRad: number;
  magnitude: number;
  magnitudeDb: number;
  phaseRad: number;
  phaseDelayErrorSamples: number;
  groupDelaySamples: number;
}

export interface InterpolatorStaticAnalysis {
  interpolator: FractionalDelayInterpolator;
  fracAlpha: number;
  sampleRate: number;
  peakMagnitude: number;
  minMagnitude: number;
  maxOvershoot: number;
  attenuationDbAt4kHz: number;
  attenuationDbAt8kHz: number;
  attenuationDbAt12kHz: number;
  attenuationDbAt16kHz: number;
  maxGroupDelayErrorSamplesBelow10kHz: number;
  points: InterpolatorStaticFrequencyPoint[];
}

export function evaluateInterpolatorComplexAtOmega(
  kind: FractionalDelayInterpolator,
  fracAlpha: number,
  omegaRad: number,
): { re: number; im: number; mag: number } {
  const a = Math.max(0, Math.min(0.999999, fracAlpha));

  if (kind === 'integer') {
    const dInt = Math.round(a);
    const ang = -omegaRad * dInt;
    return { re: Math.cos(ang), im: Math.sin(ang), mag: 1.0 };
  }

  if (kind === 'linear') {
    // H(w) = (1 - a) + a * e^{-j*w}  (relative to integer tap d0)
    const re = 1 - a + a * Math.cos(-omegaRad);
    const im = a * Math.sin(-omegaRad);
    return { re, im, mag: Math.hypot(re, im) };
  }

  if (kind === 'cubic') {
    // Catmull-Rom FIR weights on [-1, 0, +1, +2] relative to d0:
    //   w[-1] = -0.5*a + a^2 - 0.5*a^3
    //   w[0]  = 1 - 2.5*a^2 + 1.5*a^3
    //   w[1]  = 0.5*a + 2*a^2 - 1.5*a^3
    //   w[2]  = -0.5*a^2 + 0.5*a^3
    const a2 = a * a;
    const a3 = a2 * a;
    const wM1 = -0.5 * a + a2 - 0.5 * a3;
    const w0 = 1.0 - 2.5 * a2 + 1.5 * a3;
    const w1 = 0.5 * a + 2.0 * a2 - 1.5 * a3;
    const w2 = -0.5 * a2 + 0.5 * a3;

    // z^{+1}, z^0, z^{-1}, z^{-2}
    const re =
      wM1 * Math.cos(omegaRad) +
      w0 +
      w1 * Math.cos(-omegaRad) +
      w2 * Math.cos(-2 * omegaRad);
    const im =
      wM1 * Math.sin(omegaRad) +
      w1 * Math.sin(-omegaRad) +
      w2 * Math.sin(-2 * omegaRad);
    return { re, im, mag: Math.hypot(re, im) };
  }

  // allpassExperimental: 1st-order Thiran with delta in [0.18, 1.18]
  // Relative to dInt, delta = a < 0.18 ? a + 1 : a (overall delay relative to floor is a)
  const delta = a < 0.18 ? a + 1.0 : a;
  const tapShift = a < 0.18 ? -1 : 0; // dInt = d0 - 1 when a < 0.18
  const eta = (1.0 - delta) / (1.0 + delta);
  // H_ap(w) = (eta + e^{-j*w}) / (1 + eta * e^{-j*w}) * e^{-j*w*tapShift}
  const c = Math.cos(-omegaRad);
  const s = Math.sin(-omegaRad);
  const numRe = eta + c;
  const numIm = s;
  const denRe = 1 + eta * c;
  const denIm = eta * s;
  const denSq = denRe * denRe + denIm * denIm;
  let re = (numRe * denRe + numIm * denIm) / denSq;
  let im = (numIm * denRe - numRe * denIm) / denSq;
  if (tapShift !== 0) {
    const sc = Math.cos(-omegaRad * tapShift);
    const ss = Math.sin(-omegaRad * tapShift);
    const r2 = re * sc - im * ss;
    const i2 = re * ss + im * sc;
    re = r2;
    im = i2;
  }
  return { re, im, mag: Math.hypot(re, im) };
}

export function evaluateInterpolatorStaticResponse(
  kind: FractionalDelayInterpolator,
  fracAlpha: number,
  sampleRate = 48000,
  gridPoints = 128,
): InterpolatorStaticAnalysis {
  const a = Math.max(0, Math.min(0.999999, fracAlpha));
  const points: InterpolatorStaticFrequencyPoint[] = [];
  let peakMagnitude = 0;
  let minMagnitude = Number.POSITIVE_INFINITY;
  let maxGdErrBelow10k = 0;

  let prevPhase = 0;
  const dOmega = Math.PI / gridPoints;

  for (let k = 0; k <= gridPoints; k++) {
    const omega = (k / gridPoints) * Math.PI;
    const freqHz = (omega / Math.PI) * (sampleRate * 0.5);
    const h = evaluateInterpolatorComplexAtOmega(kind, a, omega);
    const mag = h.mag;
    const magDb = mag > 1e-12 ? 20 * Math.log10(mag) : -240;

    let phase = Math.atan2(h.im, h.re);
    if (k > 0) {
      // Unwrap phase relative to prevPhase
      while (phase - prevPhase > Math.PI) phase -= 2 * Math.PI;
      while (phase - prevPhase < -Math.PI) phase += 2 * Math.PI;
    }

    // Group delay = -d(phase)/d(omega) via centered finite difference
    const eps = 1e-4;
    const hPlus = evaluateInterpolatorComplexAtOmega(kind, a, Math.min(Math.PI, omega + eps));
    const hMinus = evaluateInterpolatorComplexAtOmega(kind, a, Math.max(0, omega - eps));
    let pPlus = Math.atan2(hPlus.im, hPlus.re);
    let pMinus = Math.atan2(hMinus.im, hMinus.re);
    let dp = pPlus - pMinus;
    while (dp > Math.PI) dp -= 2 * Math.PI;
    while (dp < -Math.PI) dp += 2 * Math.PI;
    const span = Math.min(Math.PI, omega + eps) - Math.max(0, omega - eps);
    const groupDelaySamples = span > 1e-9 ? -dp / span : a;

    const phaseDelaySamples = omega > 1e-9 ? -phase / omega : a;
    const phaseDelayErrorSamples = phaseDelaySamples - a;

    if (mag > peakMagnitude) peakMagnitude = mag;
    if (mag < minMagnitude) minMagnitude = mag;
    if (freqHz <= 10000 && k > 0 && k < gridPoints) {
      const gdErr = Math.abs(groupDelaySamples - a);
      if (gdErr > maxGdErrBelow10k) maxGdErrBelow10k = gdErr;
    }

    points.push({
      freqHz: Number(freqHz.toFixed(1)),
      omegaRad: Number(omega.toFixed(6)),
      magnitude: Number(mag.toFixed(8)),
      magnitudeDb: Number(magDb.toFixed(5)),
      phaseRad: Number(phase.toFixed(6)),
      phaseDelayErrorSamples: Number(phaseDelayErrorSamples.toFixed(6)),
      groupDelaySamples: Number(groupDelaySamples.toFixed(6)),
    });
    prevPhase = phase;
  }

  const evalAttDb = (freqHz: number): number => {
    const omega = (2 * Math.PI * Math.min(freqHz, sampleRate * 0.499)) / sampleRate;
    const h = evaluateInterpolatorComplexAtOmega(kind, a, omega);
    return h.mag > 1e-12 ? Number((20 * Math.log10(h.mag)).toFixed(4)) : -240;
  };

  void dOmega;
  return {
    interpolator: kind,
    fracAlpha: a,
    sampleRate,
    peakMagnitude: Number(peakMagnitude.toFixed(8)),
    minMagnitude: Number(minMagnitude.toFixed(8)),
    maxOvershoot: Number(Math.max(0, peakMagnitude - 1.0).toFixed(8)),
    attenuationDbAt4kHz: evalAttDb(4000),
    attenuationDbAt8kHz: evalAttDb(8000),
    attenuationDbAt12kHz: evalAttDb(12000),
    attenuationDbAt16kHz: evalAttDb(16000),
    maxGroupDelayErrorSamplesBelow10kHz: Number(maxGdErrBelow10k.toFixed(5)),
    points,
  };
}

/**
 * Computes worst-case static magnitude overshoot and HF attenuation across fractional
 * offsets alpha in [0, 1) for every supported interpolator.
 */
export function summarizeAllInterpolatorsStaticCharacteristics(sampleRate = 48000): Array<{
  interpolator: FractionalDelayInterpolator;
  spec: FractionalInterpolatorSpec;
  worstCasePeakMagnitude: number;
  worstCaseOvershoot: number;
  worstCaseAttenuationDbAt8kHz: number;
  worstCaseAttenuationDbAt12kHz: number;
  worstCaseAttenuationDbAt16kHz: number;
  worstCaseGroupDelayErrBelow10kHz: number;
}> {
  const alphas = [0, 0.1, 0.2, 0.25, 0.35, 0.5, 0.65, 0.75, 0.85, 0.95];
  return FRACTIONAL_INTERPOLATOR_NAMES.map((kind) => {
    let maxPeak = 0;
    let minAtt8k = 0;
    let minAtt12k = 0;
    let minAtt16k = 0;
    let maxGdErr = 0;
    for (const alpha of alphas) {
      const res = evaluateInterpolatorStaticResponse(kind, alpha, sampleRate, 96);
      if (res.peakMagnitude > maxPeak) maxPeak = res.peakMagnitude;
      if (res.attenuationDbAt8kHz < minAtt8k) minAtt8k = res.attenuationDbAt8kHz;
      if (res.attenuationDbAt12kHz < minAtt12k) minAtt12k = res.attenuationDbAt12kHz;
      if (res.attenuationDbAt16kHz < minAtt16k) minAtt16k = res.attenuationDbAt16kHz;
      if (res.maxGroupDelayErrorSamplesBelow10kHz > maxGdErr) {
        maxGdErr = res.maxGroupDelayErrorSamplesBelow10kHz;
      }
    }
    return {
      interpolator: kind,
      spec: getInterpolatorSpec(kind),
      worstCasePeakMagnitude: Number(maxPeak.toFixed(8)),
      worstCaseOvershoot: Number(Math.max(0, maxPeak - 1.0).toFixed(8)),
      worstCaseAttenuationDbAt8kHz: Number(minAtt8k.toFixed(4)),
      worstCaseAttenuationDbAt12kHz: Number(minAtt12k.toFixed(4)),
      worstCaseAttenuationDbAt16kHz: Number(minAtt16k.toFixed(4)),
      worstCaseGroupDelayErrBelow10kHz: Number(maxGdErr.toFixed(5)),
    };
  });
}

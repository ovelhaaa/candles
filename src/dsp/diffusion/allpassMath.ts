/**
 * Independent Mathematical Reference Models for All-Pass Diffusion — Candles M3.1 (M3.1.3 & M3.1.8)
 *
 * Intentionally 100% independent of `CandlesCausalExecutor` so unit tests and verification
 * scripts can validate the causal DSP engine against closed-form analytical equations and
 * direct-form difference equations without circularity.
 *
 * Exact Canonical Schroeder All-Pass Difference Equations (Direct Form II / Lattice Equivalent):
 *   d[n] = v[n - D]
 *   v[n] = x[n] + g * d[n]
 *   y[n] = d[n] - g * v[n]
 *
 * Transfer Function:
 *   H(z) = (z^-D - g) / (1 - g * z^-D)
 *   |H(e^{j*w})| === 1.0  for all w in [0, pi] and all |g| < 1, integer D >= 1.
 *
 * Exact Causal Nested All-Pass (Gardner 1992 / Schroeder Generalized):
 *   Let A_inner(z) be any strictly causal inner block with minimum delay >= 1 sample
 *   (specifically: outer delay z^{-D_outer} with D_outer >= 1 cascaded with inner all-pass H_inner(z)).
 *   Because z^{-D_outer} precedes feedback closing:
 *     A(v)[n] = H_inner( v[n - D_outer] )   (strictly depends only on past v[n - D_outer], ZERO algebraic cycle!)
 *     v[n]    = x[n] + g_outer * A(v)[n]
 *     y[n]    = A(v)[n] - g_outer * v[n]
 *   Transfer function:
 *     H_nested(z) = (A(z) - g_outer) / (1 - g_outer * A(z))
 *   Since |A(e^{j*w})| = |e^{-j*w*D_outer}| * |H_inner(e^{j*w})| = 1 * 1 = 1,
 *   |H_nested(e^{j*w})| === 1.0 (exact all-pass!) for ALL static LTI nested orders (2-level, 3-level, ...)!
 */

export interface Complex {
  re: number;
  im: number;
}

export function cAdd(a: Complex, b: Complex): Complex {
  return { re: a.re + b.re, im: a.im + b.im };
}

export function cSub(a: Complex, b: Complex): Complex {
  return { re: a.re - b.re, im: a.im - b.im };
}

export function cMul(a: Complex, b: Complex): Complex {
  return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re };
}

export function cDiv(a: Complex, b: Complex): Complex {
  const denom = b.re * b.re + b.im * b.im;
  if (denom < 1e-30) return { re: 0, im: 0 };
  return {
    re: (a.re * b.re + a.im * b.im) / denom,
    im: (a.im * b.re - a.re * b.im) / denom,
  };
}

export function cAbs(a: Complex): number {
  return Math.hypot(a.re, a.im);
}

export function cArg(a: Complex): number {
  return Math.atan2(a.im, a.re);
}

/** Exact analytical frequency response of a single Schroeder all-pass: H(e^{jw}) = (e^{-jwD} - g) / (1 - g e^{-jwD}). */
export function evalSchroederAllpassResponse(
  omegaRad: number,
  delaySamples: number,
  gain: number,
): Complex {
  const zNegD: Complex = {
    re: Math.cos(-omegaRad * delaySamples),
    im: Math.sin(-omegaRad * delaySamples),
  };
  const num: Complex = { re: zNegD.re - gain, im: zNegD.im };
  const den: Complex = { re: 1 - gain * zNegD.re, im: -gain * zNegD.im };
  return cDiv(num, den);
}

/** Analytical frequency response of a cascade of Schroeder all-pass stages. */
export function evalCascadeAllpassResponse(
  omegaRad: number,
  delaysSamples: number[],
  gains: number[],
): Complex {
  let acc: Complex = { re: 1, im: 0 };
  const n = Math.min(delaysSamples.length, gains.length);
  for (let i = 0; i < n; i++) {
    acc = cMul(acc, evalSchroederAllpassResponse(omegaRad, delaysSamples[i], gains[i]));
  }
  return acc;
}

/** Analytical frequency response of a causal nested all-pass: H(z) = (z^{-D_out} * H_inner(z) - g) / (1 - g * z^{-D_out} * H_inner(z)). */
export function evalNestedAllpassResponse(
  omegaRad: number,
  outerDelaySamples: number,
  outerGain: number,
  innerResponse: Complex,
): Complex {
  const zNegD: Complex = {
    re: Math.cos(-omegaRad * outerDelaySamples),
    im: Math.sin(-omegaRad * outerDelaySamples),
  };
  const aVal = cMul(zNegD, innerResponse);
  const num: Complex = { re: aVal.re - outerGain, im: aVal.im };
  const den: Complex = { re: 1 - outerGain * aVal.re, im: -outerGain * aVal.im };
  return cDiv(num, den);
}

/** Analytical response of 2-level nested all-pass (outer + inner). */
export function evalNested2AllpassResponse(
  omegaRad: number,
  outerDelaySamples: number,
  outerGain: number,
  innerDelaySamples: number,
  innerGain: number,
): Complex {
  const inner = evalSchroederAllpassResponse(omegaRad, innerDelaySamples, innerGain);
  return evalNestedAllpassResponse(omegaRad, outerDelaySamples, outerGain, inner);
}

/** Analytical response of 3-level nested all-pass (outer -> mid -> inner). */
export function evalNested3AllpassResponse(
  omegaRad: number,
  outerDelaySamples: number,
  outerGain: number,
  midDelaySamples: number,
  midGain: number,
  innerDelaySamples: number,
  innerGain: number,
): Complex {
  const mid = evalNested2AllpassResponse(
    omegaRad,
    midDelaySamples,
    midGain,
    innerDelaySamples,
    innerGain,
  );
  return evalNestedAllpassResponse(omegaRad, outerDelaySamples, outerGain, mid);
}

/**
 * Direct-form reference time-domain simulation of a single Schroeder all-pass (float64 precision).
 */
export function simulateSchroederAllpassRef(
  input: Float32Array | Float64Array,
  delaySamples: number,
  gain: number,
): Float64Array {
  const d = Math.max(1, Math.round(delaySamples));
  const buf = new Float64Array(d);
  const out = new Float64Array(input.length);
  let ptr = 0;

  for (let n = 0; n < input.length; n++) {
    const delayed = buf[ptr];
    const v = input[n] + gain * delayed;
    const y = delayed - gain * v;
    buf[ptr] = v;
    ptr = ptr + 1 >= d ? 0 : ptr + 1;
    out[n] = y;
  }
  return out;
}

/**
 * Direct-form reference simulation of a cascade of N Schroeder all-pass stages (float64).
 */
export function simulateCascadeAllpassRef(
  input: Float32Array | Float64Array,
  delaysSamples: number[],
  gains: number[],
): Float64Array {
  let signal = Float64Array.from(input);
  const n = Math.min(delaysSamples.length, gains.length);
  for (let i = 0; i < n; i++) {
    signal = simulateSchroederAllpassRef(signal, delaysSamples[i], gains[i]);
  }
  return signal;
}

/**
 * Direct-form reference simulation of a strictly causal 2-level or 3-level nested all-pass (float64):
 *   a_in[n] = v_outer[n - D_outer]
 *   a_out[n] = InnerAllpass(a_in[n])
 *   v_outer[n] = x[n] + g_outer * a_out[n]
 *   y[n] = a_out[n] - g_outer * v_outer[n]
 *
 * Strictly causal because `v_outer` is read from `n - D_outer` (D_outer >= 1) BEFORE feeding `InnerAllpass`.
 */
export function simulateNestedAllpassRef(
  input: Float32Array | Float64Array,
  levels: Array<{ delaySamples: number; gain: number }>,
): Float64Array {
  if (levels.length === 0) return Float64Array.from(input);
  const buffers = levels.map((lv) => new Float64Array(Math.max(1, Math.round(lv.delaySamples))));
  const ptrs = new Int32Array(levels.length);
  const lens = levels.map((lv) => Math.max(1, Math.round(lv.delaySamples)));
  const gains = levels.map((lv) => lv.gain);
  const out = new Float64Array(input.length);

  // Recursive step for arbitrary nesting depth (1, 2, 3...)
  // Notice: at every level k, `buf[k]` stores `v_k`, so `buf[k][ptr[k]]` is `v_k[n - D_k]`!
  const stepLevel = (levelIdx: number, x: number): number => {
    const delayed = buffers[levelIdx][ptrs[levelIdx]];
    const aOut =
      levelIdx + 1 < levels.length ? stepLevel(levelIdx + 1, delayed) : delayed;
    const g = gains[levelIdx];
    const v = x + g * aOut;
    const y = aOut - g * v;
    buffers[levelIdx][ptrs[levelIdx]] = v;
    ptrs[levelIdx] = ptrs[levelIdx] + 1 >= lens[levelIdx] ? 0 : ptrs[levelIdx] + 1;
    return y;
  };

  for (let n = 0; n < input.length; n++) {
    out[n] = stepLevel(0, input[n]);
  }
  return out;
}

export interface FrequencyResponseSummary {
  numBins: number;
  maxMagnitudeDeviation: number;
  maxMagnitudeRippleDb: number;
  meanGroupDelaySamples: number;
  maxGroupDelaySamples: number;
  minGroupDelaySamples: number;
  groupDelayStdSamples: number;
  phaseDispersionRad: number;
}

/**
 * Evaluates exact analytical magnitude flatness and group delay dispersion of any
 * frequency response evaluator over `numBins` evenly spaced points in [0, pi].
 */
export function analyzeAnalyticalResponse(
  evalFn: (omegaRad: number) => Complex,
  numBins = 1024,
): FrequencyResponseSummary {
  let maxMagDev = 0;
  let minMag = Infinity;
  let maxMag = 0;
  const groupDelays: number[] = [];
  const dOmega = Math.PI / numBins;

  let prevPhase = 0;
  let unwrappedPrev = 0;
  let phaseSpread = 0;

  for (let k = 0; k <= numBins; k++) {
    const w = (Math.PI * k) / numBins;
    const h = evalFn(w);
    const mag = cAbs(h);
    const dev = Math.abs(mag - 1.0);
    if (dev > maxMagDev) maxMagDev = dev;
    if (mag < minMag) minMag = mag;
    if (mag > maxMag) maxMag = mag;

    const phase = cArg(h);
    if (k === 0) {
      prevPhase = phase;
      unwrappedPrev = phase;
    } else {
      let delta = phase - prevPhase;
      while (delta > Math.PI) delta -= 2 * Math.PI;
      while (delta < -Math.PI) delta += 2 * Math.PI;
      const unwrapped = unwrappedPrev + delta;
      const gd = -delta / dOmega;
      if (Number.isFinite(gd)) {
        groupDelays.push(gd);
      }
      phaseSpread += Math.abs(delta);
      prevPhase = phase;
      unwrappedPrev = unwrapped;
    }
  }

  const maxMagnitudeRippleDb =
    minMag > 1e-12 && maxMag > 1e-12 ? 20 * Math.log10(maxMag / minMag) : Infinity;

  const meanGd =
    groupDelays.length > 0
      ? groupDelays.reduce((s, v) => s + v, 0) / groupDelays.length
      : 0;
  let minGd = Infinity;
  let maxGd = -Infinity;
  let varSum = 0;
  for (const gd of groupDelays) {
    if (gd < minGd) minGd = gd;
    if (gd > maxGd) maxGd = gd;
    varSum += (gd - meanGd) * (gd - meanGd);
  }
  const stdGd = groupDelays.length > 0 ? Math.sqrt(varSum / groupDelays.length) : 0;

  return {
    numBins,
    maxMagnitudeDeviation: maxMagDev,
    maxMagnitudeRippleDb,
    meanGroupDelaySamples: meanGd,
    maxGroupDelaySamples: Number.isFinite(maxGd) ? maxGd : 0,
    minGroupDelaySamples: Number.isFinite(minGd) ? minGd : 0,
    groupDelayStdSamples: stdGd,
    phaseDispersionRad: phaseSpread,
  };
}

export function computeSignalEnergy(signal: Float32Array | Float64Array): number {
  let sum = 0;
  for (let i = 0; i < signal.length; i++) {
    sum += signal[i] * signal[i];
  }
  return sum;
}

export function computeCrestFactor(signal: Float32Array | Float64Array): number {
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < signal.length; i++) {
    const a = Math.abs(signal[i]);
    if (a > peak) peak = a;
    sumSq += signal[i] * signal[i];
  }
  const rms = signal.length > 0 ? Math.sqrt(sumSq / signal.length) : 0;
  return rms > 1e-12 ? peak / rms : 0;
}

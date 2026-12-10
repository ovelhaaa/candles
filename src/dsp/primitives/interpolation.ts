/**
 * Shared Delay-Line Interpolation Primitives — Candles M2.2
 *
 * Pure numeric routines operating on flat `Float32Array` circular buffers.
 * Exact mathematical parity with `src/dsp/runtime/reverbKernel.js`.
 * Directly translatable to C++.
 */

export type DelayInterpolationMode = 'cubic' | 'linear';

/**
 * Exact 2-point Linear interpolation on circular buffer `buffer` at `writePtr - delaySamples`.
 * Assumes `delaySamples` is already clamped to valid `[minSafe, len - 1]` bounds.
 */
export function readDelayLinearRaw(
  buffer: Float32Array,
  len: number,
  writePtr: number,
  delaySamples: number,
): number {
  let p = writePtr - delaySamples;
  if (p < 0) p += len;
  if (p >= len) p -= len;
  const idx = p | 0;
  const frac = p - idx;
  const i1 = idx >= len ? idx - len : idx;
  if (frac === 0) return buffer[i1];
  const i2 = i1 + 1 >= len ? 0 : i1 + 1;
  return buffer[i1] + frac * (buffer[i2] - buffer[i1]);
}

/**
 * Safe 4-point Catmull-Rom Cubic interpolation on circular buffer `buffer` at `writePtr - delaySamples`.
 * Explicit linear fallback near boundaries so unwritten `writePtr` or stale wrapped samples
 * can NEVER be read.
 */
export function readDelayCubicSafeRaw(
  buffer: Float32Array,
  len: number,
  writePtr: number,
  delaySamples: number,
  writeBeforeRead: boolean,
): number {
  const minD = writeBeforeRead ? 0 : 1;
  const maxD = len - 1;
  let d = Number.isFinite(delaySamples) ? delaySamples : minD;
  if (d < minD) d = minD;
  else if (d > maxD) d = maxD;

  let p = writePtr - d;
  if (p < 0) p += len;
  if (p >= len) p -= len;

  const idx = p | 0;
  const frac = p - idx;
  const i1 = idx >= len ? idx - len : idx;
  if (frac === 0) return buffer[i1];

  const cubicMin = writeBeforeRead ? 1 : 2;
  const cubicMax = len - 2;
  if (d < cubicMin || d > cubicMax || len < 4) {
    const i2Lin = i1 + 1 >= len ? 0 : i1 + 1;
    return buffer[i1] + frac * (buffer[i2Lin] - buffer[i1]);
  }

  const i0 = i1 === 0 ? len - 1 : i1 - 1;
  const i2 = i1 + 1 >= len ? 0 : i1 + 1;
  const i3 = i2 + 1 >= len ? 0 : i2 + 1;

  const y0 = buffer[i0];
  const y1 = buffer[i1];
  const y2 = buffer[i2];
  const y3 = buffer[i3];

  const a = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
  const b = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
  const c = -0.5 * y0 + 0.5 * y2;
  return ((a * frac + b) * frac + c) * frac + y1;
}

/**
 * Deterministic DSP Test Signal Generators — M1.1
 */

export interface StereoSignal {
  left: Float32Array;
  right: Float32Array;
}

export function impulse(length: number, index = 0, amplitude = 1.0): Float32Array {
  const buf = new Float32Array(length);
  if (index >= 0 && index < length) buf[index] = amplitude;
  return buf;
}

export function silence(length: number): Float32Array {
  return new Float32Array(length);
}

export function step(length: number, startIndex = 0, amplitude = 1.0): Float32Array {
  const buf = new Float32Array(length);
  for (let i = Math.max(0, startIndex); i < length; i++) {
    buf[i] = amplitude;
  }
  return buf;
}

export function sine(
  length: number,
  freqHz: number,
  sampleRate: number,
  amplitude = 1.0,
  phaseRad = 0,
): Float32Array {
  const buf = new Float32Array(length);
  const inc = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < length; i++) {
    buf[i] = Math.sin(phaseRad + i * inc) * amplitude;
  }
  return buf;
}

/** Deterministic Mulberry32 PRNG noise in [-amplitude, +amplitude] */
export function seededNoise(length: number, seed = 0x5eed1234, amplitude = 1.0): Float32Array {
  const buf = new Float32Array(length);
  let a = seed >>> 0;
  for (let i = 0; i < length; i++) {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    buf[i] = (u * 2 - 1) * amplitude;
  }
  return buf;
}

export function asymmetricStereo(length: number, valL = 0.25, valR = -0.75): StereoSignal {
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  left.fill(valL);
  right.fill(valR);
  return { left, right };
}

export function asymmetricImpulse(
  length: number,
  valL = 0.25,
  valR = -0.75,
  index = 0,
): StereoSignal {
  const left = impulse(length, index, valL);
  const right = impulse(length, index, valR);
  return { left, right };
}

export function parameterRamp(steps: number, startVal: number, endVal: number): number[] {
  if (steps <= 1) return [endVal];
  const out: number[] = [];
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    out.push(startVal + (endVal - startVal) * t);
  }
  return out;
}

export function modulationSequence(
  length: number,
  freqHz: number,
  sampleRate: number,
  depth: number,
  offset = 0,
): Float32Array {
  const s = sine(length, freqHz, sampleRate, depth);
  if (offset !== 0) {
    for (let i = 0; i < length; i++) s[i] += offset;
  }
  return s;
}

export function firstNonZeroIndex(buf: Float32Array, epsilon = 1e-7): number {
  for (let i = 0; i < buf.length; i++) {
    if (Math.abs(buf[i]) > epsilon) return i;
  }
  return -1;
}

export function peakAmplitude(buf: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > peak) peak = a;
  }
  return peak;
}

export function signalEnergy(buf: Float32Array): number {
  let e = 0;
  for (let i = 0; i < buf.length; i++) {
    e += buf[i] * buf[i];
  }
  return e;
}

export function allFinite(buf: Float32Array): boolean {
  for (let i = 0; i < buf.length; i++) {
    if (!Number.isFinite(buf[i])) return false;
  }
  return true;
}

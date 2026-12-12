/**
 * True Mono Delay Line Abstraction — Candles M3.2 (M3.2.4–M3.2.6)
 *
 * Core architectural invariant:
 *   An N-line True Stereo FDN stores N real single-channel (mono) Float32Array buffers:
 *     Delay RAM = 4 * sum(capacitySamples_i) bytes.
 *   It NEVER allocates duplicated stereo L/R delay buffers for internal FDN lines!
 *
 * Capabilities:
 *   - Single-channel circular Float32Array buffer
 *   - Integer, Linear, and Cubic Hermite fractional reads
 *   - Deterministic wraparound & safe clamping diagnostics (zero silent buffer overruns)
 *   - Incremental stored-energy tracking (`storedEnergySumSq`) with periodic exact
 *     Float64 recomputation to prevent cumulative floating-point drift
 *   - Explicit off-hot-path capacity resizing with optional history preservation
 */

export type MonoDelayInterpolation = 'integer' | 'linear' | 'cubic';

export interface MonoDelayLineDiagnostics {
  capacitySamples: number;
  byteLength: number;
  writePtr: number;
  storedEnergy: number;
  peakAbsSample: number;
  clampCount: number;
  writeCount: number;
  exactResyncCount: number;
}

export class MonoDelayLine {
  private buffer: Float32Array;
  private capacity: number;
  private writePtr = 0;
  private storedEnergySumSq = 0;
  private peakAbs = 0;
  private clampCount = 0;
  private writeCount = 0;
  private exactResyncCount = 0;
  private readonly resyncInterval: number;

  constructor(capacitySamples: number, resyncInterval = 4096) {
    const cap = Math.max(8, Math.trunc(capacitySamples));
    this.capacity = cap;
    this.buffer = new Float32Array(cap);
    this.resyncInterval = Math.max(256, Math.trunc(resyncInterval));
  }

  public get capacitySamples(): number {
    return this.capacity;
  }

  public get byteLength(): number {
    return this.buffer.byteLength;
  }

  /**
   * Maximum valid integer/fractional delay offset strictly causally readable
   * (at least 1 sample delay, leaving 2 guard samples for cubic Hermite interpolation).
   */
  public get maxReadableDelaySamples(): number {
    return Math.max(1, this.capacity - 4);
  }

  public reset(): void {
    this.buffer.fill(0);
    this.writePtr = 0;
    this.storedEnergySumSq = 0;
    this.peakAbs = 0;
    this.clampCount = 0;
    this.writeCount = 0;
  }

  /**
   * Writes one mono sample into the circular buffer at `writePtr` and advances `writePtr`.
   * Maintains O(1) incremental stored energy with periodic exact resynchronization.
   */
  public write(sample: number): void {
    const s = Number.isFinite(sample) ? sample : 0;
    const oldVal = this.buffer[this.writePtr];
    this.buffer[this.writePtr] = s;
    this.writePtr++;
    if (this.writePtr >= this.capacity) {
      this.writePtr = 0;
    }

    // Incremental energy update (clamped >= 0 for float subtraction roundoff)
    this.storedEnergySumSq = Math.max(0, this.storedEnergySumSq - oldVal * oldVal + s * s);
    const absS = Math.abs(s);
    if (absS > this.peakAbs) this.peakAbs = absS;

    this.writeCount++;
    if (this.writeCount % this.resyncInterval === 0) {
      this.recomputeExactStoredEnergy();
    }
  }

  /**
   * Exact Float64 recomputation of stored buffer energy: sum_{k=0}^{C-1} buf[k]^2.
   */
  public recomputeExactStoredEnergy(): number {
    let sumSq = 0;
    const buf = this.buffer;
    for (let i = 0; i < buf.length; i++) {
      const v = buf[i];
      sumSq += v * v;
    }
    this.storedEnergySumSq = sumSq;
    this.exactResyncCount++;
    return sumSq;
  }

  /**
   * Reads the sample written `delaySamples` steps ago (integer delay >= 1).
   * At sample n, calling `readInteger(m)` BEFORE `write(s[n])` returns `s[n - m]`.
   */
  public readInteger(delaySamples: number): number {
    const maxD = this.maxReadableDelaySamples;
    let d = Math.round(delaySamples);
    if (d < 1) {
      d = 1;
      this.clampCount++;
    } else if (d > maxD) {
      d = maxD;
      this.clampCount++;
    }
    let idx = this.writePtr - d;
    if (idx < 0) idx += this.capacity;
    return this.buffer[idx];
  }

  /**
   * Reads with linear interpolation for fractional delay >= 1.
   */
  public readLinear(delaySamples: number): number {
    const maxD = this.maxReadableDelaySamples;
    let d = delaySamples;
    if (d < 1) {
      d = 1;
      this.clampCount++;
    } else if (d > maxD) {
      d = maxD;
      this.clampCount++;
    }
    const i0 = Math.floor(d);
    const frac = d - i0;
    let idx0 = this.writePtr - i0;
    if (idx0 < 0) idx0 += this.capacity;
    let idx1 = idx0 - 1;
    if (idx1 < 0) idx1 += this.capacity;
    return this.buffer[idx0] * (1 - frac) + this.buffer[idx1] * frac;
  }

  /**
   * Reads with 4-point Catmull-Rom cubic Hermite interpolation for fractional delay >= 1.
   */
  public readCubic(delaySamples: number): number {
    const maxD = this.maxReadableDelaySamples;
    let d = delaySamples;
    if (d < 1) {
      d = 1;
      this.clampCount++;
    } else if (d > maxD) {
      d = maxD;
      this.clampCount++;
    }
    const i0 = Math.floor(d);
    const frac = d - i0;
    const cap = this.capacity;
    const buf = this.buffer;

    let idx1 = this.writePtr - i0;
    if (idx1 < 0) idx1 += cap;
    let idx0 = idx1 + 1;
    if (idx0 >= cap) idx0 -= cap;
    let idx2 = idx1 - 1;
    if (idx2 < 0) idx2 += cap;
    let idx3 = idx2 - 1;
    if (idx3 < 0) idx3 += cap;

    const y0 = buf[idx0];
    const y1 = buf[idx1];
    const y2 = buf[idx2];
    const y3 = buf[idx3];

    const c0 = y1;
    const c1 = 0.5 * (y2 - y0);
    const c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    return ((c3 * frac + c2) * frac + c1) * frac + c0;
  }

  public readAtOffset(delaySamples: number, mode: MonoDelayInterpolation = 'linear'): number {
    if (mode === 'integer') return this.readInteger(delaySamples);
    if (mode === 'cubic') return this.readCubic(delaySamples);
    return this.readLinear(delaySamples);
  }

  /**
   * Explicit off-hot-path resize with chronological history preservation.
   * NEVER call inside real-time `processBlock`.
   */
  public resizeCapacity(newCapacitySamples: number, preserveHistory = true): void {
    const newCap = Math.max(8, Math.trunc(newCapacitySamples));
    if (newCap === this.capacity) return;

    const nextBuf = new Float32Array(newCap);
    if (preserveHistory) {
      const keep = Math.min(this.capacity, newCap);
      // Copy the `keep` most recent samples in chronological order into [0 .. keep - 1]
      for (let k = 0; k < keep; k++) {
        let oldIdx = this.writePtr - keep + k;
        while (oldIdx < 0) oldIdx += this.capacity;
        oldIdx %= this.capacity;
        nextBuf[k] = this.buffer[oldIdx];
      }
      this.writePtr = keep % newCap;
    } else {
      this.writePtr = 0;
    }

    this.buffer = nextBuf;
    this.capacity = newCap;
    this.recomputeExactStoredEnergy();
  }

  public getStoredEnergy(): number {
    return this.storedEnergySumSq;
  }

  public getDiagnostics(): MonoDelayLineDiagnostics {
    return {
      capacitySamples: this.capacity,
      byteLength: this.buffer.byteLength,
      writePtr: this.writePtr,
      storedEnergy: this.storedEnergySumSq,
      peakAbsSample: this.peakAbs,
      clampCount: this.clampCount,
      writeCount: this.writeCount,
      exactResyncCount: this.exactResyncCount,
    };
  }
}

/**
 * Computes exact mono delay buffer byte cost vs equivalent stereo-line buffer cost.
 */
export function computeMonoFdnDelayMemory(capacitiesSamples: number[]): {
  monoDelayBytes: number;
  stereoEquivalentDelayBytes: number;
  savingsBytes: number;
  savingsPct: number;
  totalSamples: number;
} {
  const totalSamples = capacitiesSamples.reduce((s, c) => s + Math.max(0, Math.trunc(c)), 0);
  const monoDelayBytes = totalSamples * 4;
  const stereoEquivalentDelayBytes = totalSamples * 8;
  const savingsBytes = stereoEquivalentDelayBytes - monoDelayBytes;
  const savingsPct = stereoEquivalentDelayBytes > 0 ? 50.0 : 0;
  return {
    monoDelayBytes,
    stereoEquivalentDelayBytes,
    savingsBytes,
    savingsPct,
    totalSamples,
  };
}

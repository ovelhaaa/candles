/**
 * Multi-Line Phase & Rate Distribution Strategies — Candles M3.4 (M3.4.16–M3.4.17)
 *
 * Pure TypeScript, deterministic, zero Math.random().
 * Prevents coherent global pitch-warble ("seasickness") by spreading modulator phases
 * and using mutually incommensurate irrational/prime-derived rate multipliers across FDN lines.
 */

import type { FdnDimension } from '../fdn/matrix/types';
import { deriveLinePrngSeed, nextDeterministicBipolar } from './smoothRandom';
import type { ModulationPhaseModeName } from './types';

/**
 * Mutually incommensurate irrational/algebraic ratios centered near 1.0 so multi-rate
 * modulators never lock into short periodic unison beats!
 */
const INCOMMENSURATE_OFFSETS_8: readonly number[] = [
  -0.414213562, // 1 - sqrt(2)
  +0.316624790, // sqrt(1.732) - 1
  -0.192582404, // irrational
  +0.511857892, // irrational
  -0.552786405, // 2 - sqrt(5) -> scaled
  +0.138986692,
  -0.292893219,
  +0.449489743, // sqrt(2.1) - 1
];

/**
 * Generates deterministic initial normalized phases in [0, 1) for N FDN delay lines.
 */
export function generateModulationPhases(
  dimension: FdnDimension,
  phaseMode: ModulationPhaseModeName,
  seed = 1337,
  customPhasesNorm?: number[],
): number[] {
  const n = dimension;
  const out = new Array<number>(n);

  if (phaseMode === 'custom' && Array.isArray(customPhasesNorm) && customPhasesNorm.length === n) {
    for (let i = 0; i < n; i++) {
      const v = Number.isFinite(customPhasesNorm[i]) ? customPhasesNorm[i] : i / n;
      let p = v - Math.floor(v);
      if (p < 0) p += 1;
      out[i] = p;
    }
    return out;
  }

  if (phaseMode === 'quadrature') {
    // 0, 90, 180, 270 deg (for N=4); for N=8 adds 45 deg offset on upper quartet for balanced cancellation
    for (let i = 0; i < n; i++) {
      out[i] = n === 8 ? ((i % 4) * 0.25 + (i >= 4 ? 0.125 : 0)) % 1 : ((i % 4) * 0.25) % 1;
    }
    return out;
  }

  if (phaseMode === 'alternating') {
    // Exact opposing pairs (0, 0.5, 0, 0.5 ...) — cancels global sum of excursions when depths & rates match!
    for (let i = 0; i < n; i++) {
      out[i] = i % 2 === 0 ? 0.0 : 0.5;
    }
    return out;
  }

  if (phaseMode === 'independentSeeded') {
    const st = new Uint32Array(1);
    st[0] = deriveLinePrngSeed(seed, 97);
    for (let i = 0; i < n; i++) {
      const bi = nextDeterministicBipolar(st, 0);
      out[i] = Math.max(0, Math.min(0.999999, (bi + 1) * 0.5));
    }
    return out;
  }

  // `uniformSpread` and `rateSpread`: evenly spaced 2*pi*i/N with golden-ratio offset for rateSpread
  for (let i = 0; i < n; i++) {
    const base = i / n;
    const shift = phaseMode === 'rateSpread' ? ((i * 0.61803398875) % 1) : base;
    out[i] = Number(shift.toFixed(8));
  }
  return out;
}

/**
 * Generates deterministic per-line modulation rates in Hz using base rate and spread ratio.
 *
 * - For `sine` mode with `rateSpread === 0`: all lines share exact `baseRateHz` (enabling pure quadrature / alternating cancellation).
 * - For `multiRateSine` or `rateSpread > 0` or `smoothRandom`: spreads rates across lines using
 *   incommensurate ratios centered around `baseRateHz` so lines decorrelate cleanly over long tails.
 */
export function generateModulationRates(
  dimension: FdnDimension,
  baseRateHz: number,
  rateSpread: number,
  mode: 'none' | 'sine' | 'multiRateSine' | 'smoothRandom',
  customRatesHz?: number[],
): number[] {
  const n = dimension;
  const base = Math.max(0.02, Math.min(12.0, Number.isFinite(baseRateHz) ? baseRateHz : 0.45));
  const out = new Array<number>(n);

  if (Array.isArray(customRatesHz) && customRatesHz.length === n) {
    for (let i = 0; i < n; i++) {
      const r = customRatesHz[i];
      out[i] = Number.isFinite(r) ? Math.max(0.02, Math.min(12.0, r)) : base;
    }
    return out;
  }

  // Effective spread: multiRateSine always uses at least 0.22 spread even if user leaves spread at 0
  const effSpread =
    mode === 'multiRateSine'
      ? Math.max(0.22, Math.min(0.85, rateSpread))
      : Math.max(0, Math.min(0.85, rateSpread));

  if (mode === 'none' || effSpread <= 1e-6) {
    for (let i = 0; i < n; i++) out[i] = base;
    return out;
  }

  // Center the incommensurate offsets for exact N so geometric mean stays close to baseRateHz
  let meanOff = 0;
  for (let i = 0; i < n; i++) meanOff += INCOMMENSURATE_OFFSETS_8[i];
  meanOff /= n;

  for (let i = 0; i < n; i++) {
    const centered = INCOMMENSURATE_OFFSETS_8[i] - meanOff;
    // Scale multiplier within [1 - effSpread, 1 + effSpread]
    const mult = Math.max(0.2, 1.0 + centered * 1.45 * effSpread);
    out[i] = Number(Math.max(0.02, Math.min(12.0, base * mult)).toFixed(6));
  }
  return out;
}

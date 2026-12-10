/**
 * All-Pass Coefficient Pattern Generator & Musical Diffusion Macro — Candles M3.1 (M3.1.6)
 *
 * Supports:
 *   - `allPositive`  : [+g, +g, +g, ...]
 *   - `allNegative`  : [-g, -g, -g, ...]
 *   - `alternating`  : [+g, -g, +g, -g, ...]
 *   - `decaying`     : monotonically decreasing |g_k| across stages
 *   - `rising`       : monotonically increasing |g_k| across stages
 *   - `custom`       : explicit per-stage values with safety clamping
 *
 * Stability bounds:
 *   - Default musical upper bound: |g| <= 0.95 (preserves headroom & avoids excessive ringing)
 *   - Hard mathematical stability bound: |g| <= 0.9899 (strictly inside unit circle |g| < 1)
 */

export type CoefficientPattern =
  | 'allPositive'
  | 'allNegative'
  | 'alternating'
  | 'decaying'
  | 'rising'
  | 'custom';

export const DEFAULT_SAFE_MAX_GAIN = 0.95;
export const HARD_STABILITY_MAX_GAIN = 0.9899;

export interface CoefficientPatternConfig {
  pattern: CoefficientPattern;
  stages: number;
  /** Base coefficient magnitude or musical diffusion amount in [-0.95, 0.95] */
  baseGain: number;
  /** Optional end gain for `decaying` or `rising` profiles */
  endGain?: number;
  /** Optional custom per-stage array for `custom` pattern */
  customGains?: number[];
  /** Enforce default musical limit 0.95 (default true); false uses hard limit 0.9899 */
  musicalClamp?: boolean;
}

export interface CoefficientPatternResult {
  pattern: CoefficientPattern;
  stages: number;
  gains: number[];
  clampedAny: boolean;
  maxAbsGain: number;
  warnings: string[];
}

export function clampAllpassGain(
  g: number,
  musicalClamp = true,
): { value: number; clamped: boolean } {
  const limit = musicalClamp ? DEFAULT_SAFE_MAX_GAIN : HARD_STABILITY_MAX_GAIN;
  if (!Number.isFinite(g)) {
    return { value: 0, clamped: true };
  }
  if (g > limit) return { value: limit, clamped: true };
  if (g < -limit) return { value: -limit, clamped: true };
  return { value: g, clamped: false };
}

/**
 * Maps a single musical `diffusion` macro in [0, 1] onto a musically responsive all-pass gain
 * in [0, 0.78] (standard Schroeder/Dattorro/Gardner diffusion sweet spot ~0.50–0.75).
 */
export function diffusionMacroToBaseGain(diffusionAmount: number): number {
  const d = Number.isFinite(diffusionAmount) ? Math.max(0, Math.min(1, diffusionAmount)) : 0;
  // Smooth curve giving fine control in 0.45..0.75 while reaching 0 at d=0
  return Number((0.78 * Math.pow(d, 0.85)).toFixed(5));
}

export function generateCoefficientPattern(
  config: CoefficientPatternConfig,
): CoefficientPatternResult {
  const stages = Math.max(1, Math.min(16, Math.trunc(config.stages)));
  const musicalClamp = config.musicalClamp !== false;
  const warnings: string[] = [];
  let clampedAny = false;

  const baseClamped = clampAllpassGain(config.baseGain, musicalClamp);
  if (baseClamped.clamped) {
    clampedAny = true;
    warnings.push(
      `Base gain ${config.baseGain} clamped to ${baseClamped.value} for stability.`,
    );
  }
  const g0 = Math.abs(baseClamped.value);
  const rawGains: number[] = [];

  if (config.pattern === 'custom') {
    const src = config.customGains ?? [];
    for (let i = 0; i < stages; i++) {
      rawGains.push(i < src.length ? src[i] : baseClamped.value);
    }
  } else if (config.pattern === 'allPositive') {
    for (let i = 0; i < stages; i++) rawGains.push(g0);
  } else if (config.pattern === 'allNegative') {
    for (let i = 0; i < stages; i++) rawGains.push(-g0);
  } else if (config.pattern === 'alternating') {
    for (let i = 0; i < stages; i++) rawGains.push(i % 2 === 0 ? g0 : -g0);
  } else if (config.pattern === 'decaying') {
    const gEnd = config.endGain !== undefined ? Math.abs(config.endGain) : g0 * 0.62;
    for (let i = 0; i < stages; i++) {
      const t = stages === 1 ? 0 : i / (stages - 1);
      rawGains.push(g0 + (gEnd - g0) * t);
    }
  } else {
    // rising
    const gStart = config.endGain !== undefined ? Math.abs(config.endGain) : g0 * 0.62;
    for (let i = 0; i < stages; i++) {
      const t = stages === 1 ? 1 : i / (stages - 1);
      rawGains.push(gStart + (g0 - gStart) * t);
    }
  }

  const gains = rawGains.map((raw, idx) => {
    const c = clampAllpassGain(raw, musicalClamp);
    if (c.clamped) {
      clampedAny = true;
      warnings.push(`Stage ${idx} gain ${raw} clamped to ${c.value}.`);
    }
    return Number(c.value.toFixed(6));
  });

  const maxAbsGain = gains.reduce((m, g) => Math.max(m, Math.abs(g)), 0);

  return {
    pattern: config.pattern,
    stages,
    gains,
    clampedAny,
    maxAbsGain,
    warnings,
  };
}

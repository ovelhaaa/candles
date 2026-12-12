/**
 * Bounded Numerical T30 Calibration Utility — Candles M3.2 (M3.2.0-G)
 *
 * Replaces heuristic single-shot gain formulas with an explicit, safeguarded
 * bounded numerical search that:
 *   - NEVER assumes universal monotonicity across complex coupled topologies;
 *   - Validates metric validity at every probe (rejects invalid T30 regions cleanly);
 *   - Logs target, achieved T30, relative error, iteration count, bounds, convergence flag,
 *     validity flag, and probe history.
 */

export interface T30CalibrationOptions {
  targetT30Sec: number;
  minParam: number;
  maxParam: number;
  tolerancePct?: number; // Default 3.0%
  maxIterations?: number; // Default 14
  initialGridSamples?: number; // Default 5 for non-monotonic bracket discovery
}

export interface T30CalibrationProbe {
  iteration: number;
  param: number;
  achievedT30Sec: number | null;
  metricValid: boolean;
  relativeErrorPct: number | null;
}

export interface T30CalibrationResult {
  targetT30Sec: number;
  achievedT30Sec: number | null;
  bestParam: number;
  relativeErrorPct: number | null;
  iterations: number;
  minBound: number;
  maxBound: number;
  converged: boolean;
  metricValid: boolean;
  reason: string;
  history: T30CalibrationProbe[];
}

export function calibrateT30Numerically(
  evaluateT30: (param: number) => { t30Sec: number | null; valid: boolean },
  options: T30CalibrationOptions,
): T30CalibrationResult {
  const target = Math.max(0.05, options.targetT30Sec);
  const minBound = options.minParam;
  const maxBound = options.maxParam;
  const tolPct = Math.max(0.1, options.tolerancePct ?? 3.0);
  const maxIterations = Math.max(4, Math.min(32, Math.trunc(options.maxIterations ?? 14)));
  const gridN = Math.max(3, Math.min(9, Math.trunc(options.initialGridSamples ?? 5)));

  const history: T30CalibrationProbe[] = [];
  let iter = 0;

  const probe = (param: number): T30CalibrationProbe => {
    const clamped = Math.max(minBound, Math.min(maxBound, param));
    const res = evaluateT30(clamped);
    const valid = Boolean(res.valid && res.t30Sec !== null && Number.isFinite(res.t30Sec) && res.t30Sec > 0);
    const relErr = valid && res.t30Sec !== null ? (Math.abs(res.t30Sec - target) / target) * 100 : null;
    const entry: T30CalibrationProbe = {
      iteration: ++iter,
      param: Number(clamped.toFixed(6)),
      achievedT30Sec: valid && res.t30Sec !== null ? Number(res.t30Sec.toFixed(5)) : null,
      metricValid: valid,
      relativeErrorPct: relErr !== null ? Number(relErr.toFixed(3)) : null,
    };
    history.push(entry);
    return entry;
  };

  // Phase 1: Coarse safeguarded scan across [minBound, maxBound] to find valid region and best sign-change bracket
  // (never blindly assumes endpoints are valid or globally monotonic).
  const gridProbes: T30CalibrationProbe[] = [];
  for (let i = 0; i < gridN && iter < maxIterations; i++) {
    const frac = gridN === 1 ? 0.5 : i / (gridN - 1);
    const p = minBound + frac * (maxBound - minBound);
    gridProbes.push(probe(p));
  }

  let best: T30CalibrationProbe | null = null;
  for (const g of gridProbes) {
    if (g.metricValid && g.relativeErrorPct !== null) {
      if (!best || g.relativeErrorPct < (best.relativeErrorPct ?? Infinity)) {
        best = g;
      }
    }
  }

  if (!best) {
    return {
      targetT30Sec: target,
      achievedT30Sec: null,
      bestParam: Number(((minBound + maxBound) * 0.5).toFixed(6)),
      relativeErrorPct: null,
      iterations: iter,
      minBound,
      maxBound,
      converged: false,
      metricValid: false,
      reason: 'NO_VALID_T30_REGION_FOUND_IN_BOUNDS',
      history,
    };
  }

  if ((best.relativeErrorPct ?? Infinity) <= tolPct) {
    return {
      targetT30Sec: target,
      achievedT30Sec: best.achievedT30Sec,
      bestParam: best.param,
      relativeErrorPct: best.relativeErrorPct,
      iterations: iter,
      minBound,
      maxBound,
      converged: true,
      metricValid: true,
      reason: 'CONVERGED_ON_INITIAL_SCAN',
      history,
    };
  }

  // Locate a bracket [lo, hi] where (t30(lo) - target) and (t30(hi) - target) straddle 0
  let lo: T30CalibrationProbe | null = null;
  let hi: T30CalibrationProbe | null = null;
  for (let i = 0; i < gridProbes.length - 1; i++) {
    const a = gridProbes[i];
    const b = gridProbes[i + 1];
    if (!a.metricValid || !b.metricValid || a.achievedT30Sec === null || b.achievedT30Sec === null) continue;
    const da = a.achievedT30Sec - target;
    const db = b.achievedT30Sec - target;
    if ((da <= 0 && db >= 0) || (da >= 0 && db <= 0)) {
      lo = a;
      hi = b;
      break;
    }
  }

  if (!lo || !hi) {
    // Refine locally around the best point using golden-ratio shrinking interval
    let left = Math.max(minBound, best.param - (maxBound - minBound) / (gridN - 1));
    let right = Math.min(maxBound, best.param + (maxBound - minBound) / (gridN - 1));
    while (iter < maxIterations && right - left > 1e-5) {
      const mid = 0.5 * (left + right);
      const m = probe(mid);
      if (m.metricValid && m.relativeErrorPct !== null && m.relativeErrorPct < (best.relativeErrorPct ?? Infinity)) {
        best = m;
        if (m.relativeErrorPct <= tolPct) break;
      }
      if (m.metricValid && m.achievedT30Sec !== null && best.achievedT30Sec !== null) {
        if (m.achievedT30Sec < target) left = mid;
        else right = mid;
      } else {
        right = mid;
      }
    }

    const converged = (best.relativeErrorPct ?? Infinity) <= tolPct;
    return {
      targetT30Sec: target,
      achievedT30Sec: best.achievedT30Sec,
      bestParam: best.param,
      relativeErrorPct: best.relativeErrorPct,
      iterations: iter,
      minBound,
      maxBound,
      converged,
      metricValid: best.metricValid,
      reason: converged ? 'CONVERGED_LOCAL_REFINEMENT' : 'TARGET_NOT_BRACKETED_WITHIN_BOUNDS',
      history,
    };
  }

  // Phase 2: Safeguarded bracketed bisection with secant hint when well-conditioned
  while (iter < maxIterations && Math.abs(hi.param - lo.param) > 1e-5) {
    const fLo = (lo.achievedT30Sec ?? target) - target;
    const fHi = (hi.achievedT30Sec ?? target) - target;
    let nextP = 0.5 * (lo.param + hi.param);

    // Try safeguarded secant step strictly inside [lo + 15%, hi - 15%]
    if (Math.abs(fHi - fLo) > 1e-6) {
      const secant = lo.param - (fLo * (hi.param - lo.param)) / (fHi - fLo);
      const span = hi.param - lo.param;
      if (secant > lo.param + 0.15 * span && secant < hi.param - 0.15 * span) {
        nextP = secant;
      }
    }

    const mid = probe(nextP);
    if (mid.metricValid && mid.relativeErrorPct !== null) {
      if (mid.relativeErrorPct < (best.relativeErrorPct ?? Infinity)) {
        best = mid;
      }
      if (mid.relativeErrorPct <= tolPct) {
        return {
          targetT30Sec: target,
          achievedT30Sec: mid.achievedT30Sec,
          bestParam: mid.param,
          relativeErrorPct: mid.relativeErrorPct,
          iterations: iter,
          minBound,
          maxBound,
          converged: true,
          metricValid: true,
          reason: 'CONVERGED_BRACKETED_SEARCH',
          history,
        };
      }
      const fMid = (mid.achievedT30Sec ?? target) - target;
      if ((fLo <= 0 && fMid <= 0) || (fLo >= 0 && fMid >= 0)) {
        lo = mid;
      } else {
        hi = mid;
      }
    } else {
      // Midpoint lost T30 validity: shrink conservatively toward whichever endpoint has smaller error
      if ((lo.relativeErrorPct ?? Infinity) <= (hi.relativeErrorPct ?? Infinity)) {
        hi = { ...mid, param: nextP, achievedT30Sec: hi.achievedT30Sec };
      } else {
        lo = { ...mid, param: nextP, achievedT30Sec: lo.achievedT30Sec };
      }
    }
  }

  const converged = (best.relativeErrorPct ?? Infinity) <= tolPct;
  return {
    targetT30Sec: target,
    achievedT30Sec: best.achievedT30Sec,
    bestParam: best.param,
    relativeErrorPct: best.relativeErrorPct,
    iterations: iter,
    minBound,
    maxBound,
    converged,
    metricValid: best.metricValid,
    reason: converged ? 'CONVERGED_BRACKETED_SEARCH' : 'MAX_ITERATIONS_REACHED',
    history,
  };
}

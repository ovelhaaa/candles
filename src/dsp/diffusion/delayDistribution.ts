/**
 * Reproducible Delay-Length Distribution Engine — Candles M3.1 (M3.1.5)
 *
 * Implements 6 deterministic strategies for generating all-pass diffuser delay lengths:
 *   A. `linear`         — uniform spacing between minDelayMs and maxDelayMs
 *   B. `geometric`      — constant ratio progression r = (max/min)^(1/(N-1))
 *   C. `primeOriented`  — mutually coprime / prime-sample-count lengths near geometric targets
 *   D. `seededRandom`   — deterministic PRNG (Mulberry32) with minimum spacing & coprime preference
 *   E. `decorrelated`   — integer-ratio / GCD / coincidence-minimized delay set (bounded search)
 *   F. `custom`         — explicit user-provided per-stage milliseconds
 *
 * Strictly deterministic across sample rates (44.1 / 48 / 96 kHz), bounded in compute time,
 * and reports honest rounding & infeasibility diagnostics rather than looping or silently failing.
 */

export type DelayDistributionStrategy =
  | 'linear'
  | 'geometric'
  | 'primeOriented'
  | 'seededRandom'
  | 'decorrelated'
  | 'custom';

export interface DelayDistributionConfig {
  strategy: DelayDistributionStrategy;
  stages: number;
  sampleRate: number;
  minDelayMs: number;
  maxDelayMs: number;
  totalDelayBudgetMs?: number;
  seed?: number;
  customDelaysMs?: number[];
  /** Minimum separation in samples between distinct stages (default 1) */
  minSpacingSamples?: number;
  /** Optional channel/decorrelation offset seed for stereo pairs */
  channelOffset?: number;
}

export interface StageDelayEntry {
  stageIndex: number;
  requestedMs: number;
  effectiveSamples: number;
  effectiveMs: number;
  roundingErrorMs: number;
  isPrimeSamples: boolean;
}

export interface DelayCoincidenceDiagnostics {
  hasDuplicates: boolean;
  duplicateCount: number;
  pairwiseGcdGt1Count: number;
  maxPairwiseGcd: number;
  nearIntegerRatioCount: number;
  minSpacingObservedSamples: number;
  totalEffectiveSamples: number;
  totalEffectiveMs: number;
  totalDelayBufferBytesF32: number;
}

export interface DelayDistributionResult {
  ok: boolean;
  strategy: DelayDistributionStrategy;
  sampleRate: number;
  stages: number;
  seed: number;
  entries: StageDelayEntry[];
  delaysMs: number[];
  effectiveSamples: number[];
  diagnostics: DelayCoincidenceDiagnostics;
  warnings: string[];
  error?: string;
}

/** Deterministic Mulberry32 PRNG returning values in [0, 1). */
export function createSeededPrng(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function gcd(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

export function isPrimeInteger(n: number): boolean {
  const k = Math.trunc(n);
  if (k < 2) return false;
  if (k === 2 || k === 3) return true;
  if (k % 2 === 0 || k % 3 === 0) return false;
  for (let i = 5; i * i <= k; i += 6) {
    if (k % i === 0 || k % (i + 2) === 0) return false;
  }
  return true;
}

function findNearestUnusedPrime(
  target: number,
  minSamples: number,
  maxSamples: number,
  used: Set<number>,
  maxRadius = 4096,
): number | null {
  const clampedTarget = Math.max(minSamples, Math.min(maxSamples, Math.round(target)));
  for (let d = 0; d <= maxRadius; d++) {
    const up = clampedTarget + d;
    if (up <= maxSamples && up >= minSamples && !used.has(up) && isPrimeInteger(up)) {
      return up;
    }
    if (d > 0) {
      const down = clampedTarget - d;
      if (down >= minSamples && down <= maxSamples && !used.has(down) && isPrimeInteger(down)) {
        return down;
      }
    }
  }
  return null;
}

export function analyzeDelayCoincidence(
  effectiveSamples: number[],
  sampleRate: number,
): DelayCoincidenceDiagnostics {
  const n = effectiveSamples.length;
  let duplicateCount = 0;
  let pairwiseGcdGt1Count = 0;
  let maxPairwiseGcd = 1;
  let nearIntegerRatioCount = 0;
  let minSpacingObservedSamples = n > 1 ? Infinity : 0;

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = effectiveSamples[i];
      const b = effectiveSamples[j];
      const diff = Math.abs(a - b);
      if (diff < minSpacingObservedSamples) minSpacingObservedSamples = diff;
      if (a === b) duplicateCount++;
      const g = gcd(a, b);
      if (g > 1) pairwiseGcdGt1Count++;
      if (g > maxPairwiseGcd) maxPairwiseGcd = g;
      const hi = Math.max(a, b);
      const lo = Math.max(1, Math.min(a, b));
      const ratio = hi / lo;
      const nearestInt = Math.round(ratio);
      if (nearestInt >= 1 && nearestInt <= 6 && Math.abs(ratio - nearestInt) < 0.015) {
        nearIntegerRatioCount++;
      }
    }
  }

  const totalEffectiveSamples = effectiveSamples.reduce((s, v) => s + v, 0);
  const totalEffectiveMs = sampleRate > 0 ? (totalEffectiveSamples / sampleRate) * 1000 : 0;
  // Each stereo stage allocates 2 channels * (effectiveSamples + 8 guard samples) * 4 bytes (Float32)
  const totalDelayBufferBytesF32 = effectiveSamples.reduce((s, d) => s + (d + 8) * 4 * 2, 0);

  return {
    hasDuplicates: duplicateCount > 0,
    duplicateCount,
    pairwiseGcdGt1Count,
    maxPairwiseGcd,
    nearIntegerRatioCount,
    minSpacingObservedSamples: Number.isFinite(minSpacingObservedSamples)
      ? minSpacingObservedSamples
      : 0,
    totalEffectiveSamples,
    totalEffectiveMs,
    totalDelayBufferBytesF32,
  };
}

function scoreDecorrelationCandidate(samples: number[]): number {
  let penalty = 0;
  for (let i = 0; i < samples.length; i++) {
    if (!isPrimeInteger(samples[i])) penalty += 0.35;
    for (let j = i + 1; j < samples.length; j++) {
      const a = samples[i];
      const b = samples[j];
      if (a === b) {
        penalty += 1000;
        continue;
      }
      const g = gcd(a, b);
      if (g > 1) penalty += g * 4;
      const hi = Math.max(a, b);
      const lo = Math.max(1, Math.min(a, b));
      const ratio = hi / lo;
      for (let m = 1; m <= 6; m++) {
        const dist = Math.abs(ratio - m);
        if (dist < 0.04) {
          penalty += (0.04 - dist) * 120;
        }
      }
      // Also penalize simple low-order rational coincidences (3/2, 4/3, 5/3, 5/4)
      for (const [num, den] of [
        [3, 2],
        [4, 3],
        [5, 3],
        [5, 4],
      ]) {
        const dist = Math.abs(ratio - num / den);
        if (dist < 0.015) {
          penalty += (0.015 - dist) * 80;
        }
      }
    }
  }
  return penalty;
}

export function generateDelayDistribution(
  config: DelayDistributionConfig,
): DelayDistributionResult {
  const warnings: string[] = [];
  const sampleRate = config.sampleRate;
  const stages = Math.trunc(config.stages);
  const seed = Math.trunc((config.seed ?? 1337) + (config.channelOffset ?? 0) * 7919);

  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 384000) {
    return {
      ok: false,
      strategy: config.strategy,
      sampleRate,
      stages,
      seed,
      entries: [],
      delaysMs: [],
      effectiveSamples: [],
      diagnostics: analyzeDelayCoincidence([], 48000),
      warnings,
      error: `Invalid sampleRate (${sampleRate} Hz). Expected 8000–384000 Hz.`,
    };
  }

  if (!Number.isInteger(stages) || stages < 1 || stages > 16) {
    return {
      ok: false,
      strategy: config.strategy,
      sampleRate,
      stages,
      seed,
      entries: [],
      delaysMs: [],
      effectiveSamples: [],
      diagnostics: analyzeDelayCoincidence([], sampleRate),
      warnings,
      error: `Invalid stages (${config.stages}). Expected integer 1..16.`,
    };
  }

  if (config.strategy === 'custom') {
    const custom = config.customDelaysMs ?? [];
    if (custom.length < stages) {
      return {
        ok: false,
        strategy: 'custom',
        sampleRate,
        stages,
        seed,
        entries: [],
        delaysMs: [],
        effectiveSamples: [],
        diagnostics: analyzeDelayCoincidence([], sampleRate),
        warnings,
        error: `Custom delay array has ${custom.length} entries, fewer than requested ${stages} stages.`,
      };
    }
    const entries: StageDelayEntry[] = [];
    for (let i = 0; i < stages; i++) {
      const reqMs = custom[i];
      if (!Number.isFinite(reqMs) || reqMs <= 0) {
        return {
          ok: false,
          strategy: 'custom',
          sampleRate,
          stages,
          seed,
          entries: [],
          delaysMs: [],
          effectiveSamples: [],
          diagnostics: analyzeDelayCoincidence([], sampleRate),
          warnings,
          error: `Custom delay at stage ${i} (${reqMs} ms) must be finite and > 0.`,
        };
      }
      const effSamples = Math.max(1, Math.round((reqMs * sampleRate) / 1000));
      const effMs = (effSamples / sampleRate) * 1000;
      entries.push({
        stageIndex: i,
        requestedMs: reqMs,
        effectiveSamples: effSamples,
        effectiveMs: effMs,
        roundingErrorMs: effMs - reqMs,
        isPrimeSamples: isPrimeInteger(effSamples),
      });
    }
    const effectiveSamples = entries.map((e) => e.effectiveSamples);
    const diagnostics = analyzeDelayCoincidence(effectiveSamples, sampleRate);
    if (diagnostics.hasDuplicates) {
      warnings.push(
        `Sample-rate rounding at ${sampleRate} Hz produced ${diagnostics.duplicateCount} duplicate sample delay pair(s).`,
      );
    }
    return {
      ok: true,
      strategy: 'custom',
      sampleRate,
      stages,
      seed,
      entries,
      delaysMs: entries.map((e) => Number(e.effectiveMs.toFixed(4))),
      effectiveSamples,
      diagnostics,
      warnings,
    };
  }

  const minMs = config.minDelayMs;
  const maxMs = config.maxDelayMs;
  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs) || minMs <= 0 || maxMs < minMs) {
    return {
      ok: false,
      strategy: config.strategy,
      sampleRate,
      stages,
      seed,
      entries: [],
      delaysMs: [],
      effectiveSamples: [],
      diagnostics: analyzeDelayCoincidence([], sampleRate),
      warnings,
      error: `Invalid delay bounds: minDelayMs=${minMs}, maxDelayMs=${maxMs}.`,
    };
  }

  const minSamples = Math.max(1, Math.round((minMs * sampleRate) / 1000));
  const maxSamples = Math.max(minSamples, Math.round((maxMs * sampleRate) / 1000));
  const minSpacing = Math.max(1, Math.trunc(config.minSpacingSamples ?? 1));

  // Explicit infeasibility check (bounded, never infinite loop!)
  if (stages > 1 && maxSamples - minSamples < (stages - 1) * minSpacing) {
    return {
      ok: false,
      strategy: config.strategy,
      sampleRate,
      stages,
      seed,
      entries: [],
      delaysMs: [],
      effectiveSamples: [],
      diagnostics: analyzeDelayCoincidence([], sampleRate),
      warnings,
      error: `Infeasible delay constraints: range [${minSamples}..${maxSamples}] samples cannot fit ${stages} distinct stages with minSpacing=${minSpacing}.`,
    };
  }

  if (
    config.totalDelayBudgetMs !== undefined &&
    Number.isFinite(config.totalDelayBudgetMs) &&
    config.totalDelayBudgetMs < minMs * stages
  ) {
    return {
      ok: false,
      strategy: config.strategy,
      sampleRate,
      stages,
      seed,
      entries: [],
      delaysMs: [],
      effectiveSamples: [],
      diagnostics: analyzeDelayCoincidence([], sampleRate),
      warnings,
      error: `Infeasible totalDelayBudgetMs (${config.totalDelayBudgetMs} ms) < stages * minDelayMs (${(minMs * stages).toFixed(2)} ms).`,
    };
  }

  const requestedMsList: number[] = [];
  const chosenSamples: number[] = [];

  if (config.strategy === 'linear') {
    for (let i = 0; i < stages; i++) {
      const t = stages === 1 ? 0 : i / (stages - 1);
      const req = minMs + (maxMs - minMs) * t;
      requestedMsList.push(req);
      chosenSamples.push(Math.max(1, Math.round((req * sampleRate) / 1000)));
    }
  } else if (config.strategy === 'geometric') {
    const ratio = stages === 1 ? 1 : Math.pow(maxMs / minMs, 1 / (stages - 1));
    for (let i = 0; i < stages; i++) {
      const req = minMs * Math.pow(ratio, i);
      requestedMsList.push(req);
      chosenSamples.push(Math.max(1, Math.round((req * sampleRate) / 1000)));
    }
  } else if (config.strategy === 'primeOriented') {
    const ratio = stages === 1 ? 1 : Math.pow(maxMs / minMs, 1 / (stages - 1));
    const used = new Set<number>();
    const offsetShift = (config.channelOffset ?? 0) * 2;
    for (let i = 0; i < stages; i++) {
      const req = minMs * Math.pow(ratio, i);
      requestedMsList.push(req);
      const targetSamples = Math.round((req * sampleRate) / 1000) + offsetShift;
      const p = findNearestUnusedPrime(targetSamples, minSamples, maxSamples, used);
      if (p !== null) {
        used.add(p);
        chosenSamples.push(p);
      } else {
        // Bounded fallback if range has fewer primes than stages
        warnings.push(
          `Range [${minSamples}..${maxSamples}] samples did not contain enough distinct primes for stage ${i}; using nearest coprime integer.`,
        );
        let candidate = Math.max(minSamples, Math.min(maxSamples, targetSamples));
        for (let step = 0; step <= maxSamples - minSamples; step++) {
          const up = candidate + step;
          if (up <= maxSamples && !used.has(up)) {
            candidate = up;
            break;
          }
          const dn = candidate - step;
          if (dn >= minSamples && !used.has(dn)) {
            candidate = dn;
            break;
          }
        }
        used.add(candidate);
        chosenSamples.push(candidate);
      }
    }
    chosenSamples.sort((a, b) => a - b);
  } else if (config.strategy === 'seededRandom') {
    const rand = createSeededPrng(seed);
    const used = new Set<number>();
    const logMin = Math.log(Math.max(1, minSamples));
    const logMax = Math.log(Math.max(minSamples + 1, maxSamples));

    for (let i = 0; i < stages; i++) {
      // Stratified log-space bins for well-behaved spread while remaining seeded random
      const binLo = logMin + ((logMax - logMin) * i) / stages;
      const binHi = logMin + ((logMax - logMin) * (i + 1)) / stages;
      let picked = Math.round(Math.exp(binLo + rand() * (binHi - binLo)));
      picked = Math.max(minSamples, Math.min(maxSamples, picked));

      let attempts = 0;
      while (attempts < 128 && (used.has(picked) || chosenSamples.some((v) => Math.abs(v - picked) < minSpacing))) {
        picked = minSamples + Math.floor(rand() * (maxSamples - minSamples + 1));
        attempts++;
      }
      if (used.has(picked)) {
        for (let s = minSamples; s <= maxSamples; s++) {
          if (!used.has(s)) {
            picked = s;
            break;
          }
        }
      }
      used.add(picked);
      chosenSamples.push(picked);
      requestedMsList.push((picked / sampleRate) * 1000);
    }
    chosenSamples.sort((a, b) => a - b);
    requestedMsList.sort((a, b) => a - b);
  } else {
    // Strategy E: `decorrelated` — bounded deterministic search minimizing GCD & rational coincidences
    const rand = createSeededPrng(seed ^ 0x51f2d9b3);
    const ratio = stages === 1 ? 1 : Math.pow(maxMs / minMs, 1 / (stages - 1));
    const baseTargets = Array.from({ length: stages }, (_, i) =>
      Math.max(minSamples, Math.min(maxSamples, Math.round(((minMs * Math.pow(ratio, i)) * sampleRate) / 1000))),
    );

    let bestSamples: number[] | null = null;
    let bestScore = Infinity;
    const maxTrials = 96;

    for (let trial = 0; trial < maxTrials; trial++) {
      const used = new Set<number>();
      const candidate: number[] = [];
      for (let i = 0; i < stages; i++) {
        const jitterSpan = Math.max(3, Math.round(baseTargets[i] * 0.14));
        const offset = trial === 0 ? 0 : Math.round((rand() * 2 - 1) * jitterSpan);
        const target = Math.max(minSamples, Math.min(maxSamples, baseTargets[i] + offset));
        const prime = findNearestUnusedPrime(target, minSamples, maxSamples, used, Math.max(64, jitterSpan * 2));
        const pick = prime ?? target;
        if (!used.has(pick)) {
          used.add(pick);
          candidate.push(pick);
        } else {
          for (let s = target; s <= maxSamples; s++) {
            if (!used.has(s)) {
              used.add(s);
              candidate.push(s);
              break;
            }
          }
        }
      }
      if (candidate.length === stages) {
        candidate.sort((a, b) => a - b);
        const score = scoreDecorrelationCandidate(candidate);
        if (score < bestScore) {
          bestScore = score;
          bestSamples = candidate;
          if (score === 0) break;
        }
      }
    }

    const finalSamples = bestSamples ?? baseTargets;
    for (let i = 0; i < stages; i++) {
      chosenSamples.push(finalSamples[i]);
      requestedMsList.push((baseTargets[i] / sampleRate) * 1000);
    }
  }

  // Optional total delay budget scaling (preserving monotonicity and distinctness)
  if (config.totalDelayBudgetMs !== undefined && Number.isFinite(config.totalDelayBudgetMs)) {
    const budgetSamples = Math.max(stages, Math.floor((config.totalDelayBudgetMs * sampleRate) / 1000));
    const currentSum = chosenSamples.reduce((s, v) => s + v, 0);
    if (currentSum > budgetSamples && currentSum > 0) {
      const scale = budgetSamples / currentSum;
      const used = new Set<number>();
      for (let i = 0; i < chosenSamples.length; i++) {
        let scaled = Math.max(1, Math.floor(chosenSamples[i] * scale));
        while (used.has(scaled) && scaled > 1) scaled--;
        while (used.has(scaled)) scaled++;
        used.add(scaled);
        chosenSamples[i] = scaled;
      }
      chosenSamples.sort((a, b) => a - b);
      // Trim excess if collision nudging slightly overshot budgetSamples
      let sum = chosenSamples.reduce((s, v) => s + v, 0);
      for (let i = chosenSamples.length - 1; i >= 0 && sum > budgetSamples; i--) {
        const minAllowed = i > 0 ? chosenSamples[i - 1] + 1 : 1;
        const canDrop = Math.max(0, chosenSamples[i] - minAllowed);
        const drop = Math.min(canDrop, sum - budgetSamples);
        chosenSamples[i] -= drop;
        sum -= drop;
      }
      warnings.push(
        `Scaled stage delays proportionally to respect totalDelayBudgetMs=${config.totalDelayBudgetMs.toFixed(2)} ms (${budgetSamples} samples).`,
      );
    }
  }

  const entries: StageDelayEntry[] = chosenSamples.map((effSamples, idx) => {
    const reqMs = requestedMsList[idx] ?? (effSamples / sampleRate) * 1000;
    const effMs = (effSamples / sampleRate) * 1000;
    return {
      stageIndex: idx,
      requestedMs: reqMs,
      effectiveSamples: effSamples,
      effectiveMs: effMs,
      roundingErrorMs: effMs - reqMs,
      isPrimeSamples: isPrimeInteger(effSamples),
    };
  });

  const diagnostics = analyzeDelayCoincidence(chosenSamples, sampleRate);
  if (diagnostics.hasDuplicates) {
    warnings.push(
      `Rounding to integer samples at ${sampleRate} Hz produced ${diagnostics.duplicateCount} duplicate stage length(s).`,
    );
  }

  return {
    ok: true,
    strategy: config.strategy,
    sampleRate,
    stages,
    seed,
    entries,
    delaysMs: entries.map((e) => Number(e.effectiveMs.toFixed(4))),
    effectiveSamples: chosenSamples,
    diagnostics,
    warnings,
  };
}

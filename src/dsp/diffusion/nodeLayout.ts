/**
 * Shared Deterministic Buffer & Stage Layout Resolver for M3.1 Causal Diffusion Primitives.
 *
 * Pure TypeScript, zero DOM/React dependencies.
 * Guarantees 100% identical buffer capacities, stage offsets, delay lengths, and
 * coefficient multipliers between:
 *  - `bufferPolicy.ts` (memory planning / BufferSlot)
 *  - `preparePlan.ts` (flat typed-array allocation & state init)
 *  - `causalExecutor.ts` (zero-allocation per-sample execution)
 */

import { CoefficientPattern, generateCoefficientPattern } from './coefficientPatterns';
import { DelayDistributionStrategy, generateDelayDistribution } from './delayDistribution';

export const DIFFUSER_STRATEGY_INDEX: readonly DelayDistributionStrategy[] = [
  'linear',
  'geometric',
  'primeOriented',
  'seededRandom',
  'decorrelated',
] as const;

export const COEFF_PATTERN_INDEX: readonly CoefficientPattern[] = [
  'allPositive',
  'allNegative',
  'alternating',
  'decaying',
  'rising',
] as const;

export function decodeDiffuserStrategy(idx: number): DelayDistributionStrategy {
  const i = Math.max(0, Math.min(DIFFUSER_STRATEGY_INDEX.length - 1, Math.round(Number.isFinite(idx) ? idx : 2)));
  return DIFFUSER_STRATEGY_INDEX[i];
}

export function decodeCoeffPattern(idx: number): CoefficientPattern {
  const i = Math.max(0, Math.min(COEFF_PATTERN_INDEX.length - 1, Math.round(Number.isFinite(idx) ? idx : 2)));
  return COEFF_PATTERN_INDEX[i];
}

export interface DiffuserBankLayout {
  stages: number;
  strategy: DelayDistributionStrategy;
  pattern: CoefficientPattern;
  stageOffsets: number[];
  stageLenL: number[];
  stageLenR: number[];
  stageMults: number[];
  totalCapacitySamples: number;
  totalDelayMsL: number;
  totalDelayMsR: number;
}

export function computeDiffuserBankLayout(
  params: {
    stages: number;
    strategy: number;
    minDelayMs: number;
    maxDelayMs: number;
    pattern: number;
    seed: number;
    stereoSpread: number;
  },
  sampleRate: number,
): DiffuserBankLayout {
  const stages = Math.max(2, Math.min(8, Math.round(Number.isFinite(params.stages) ? params.stages : 4)));
  const strategy = decodeDiffuserStrategy(params.strategy);
  const pattern = decodeCoeffPattern(params.pattern);
  const rawMin = Number.isFinite(params.minDelayMs) ? params.minDelayMs : 3.2;
  const rawMax = Number.isFinite(params.maxDelayMs) ? params.maxDelayMs : 18.5;
  const minDelayMs = Math.max(0.5, Math.min(50, rawMin));
  const maxDelayMs = Math.max(minDelayMs + 0.2, Math.min(100, rawMax));
  const seed = Math.max(1, Math.round(Number.isFinite(params.seed) ? params.seed : 1337));
  const spread = Math.max(0, Math.min(1, Number.isFinite(params.stereoSpread) ? params.stereoSpread : 0));

  const distL = generateDelayDistribution({
    stages,
    strategy,
    minDelayMs,
    maxDelayMs,
    sampleRate,
    seed,
  });

  const stageLenL: number[] = [];
  const stageLenR: number[] = [];

  if (spread <= 1e-6) {
    for (let k = 0; k < stages; k++) {
      const len = Math.max(1, distL.effectiveSamples[k] ?? 16);
      stageLenL.push(len);
      stageLenR.push(len);
    }
  } else {
    // Generate decorrelated R set from shifted seed and blend toward it by stereoSpread
    const distR = generateDelayDistribution({
      stages,
      strategy: strategy === 'linear' ? 'primeOriented' : strategy,
      minDelayMs: Math.max(0.5, minDelayMs * (1 + 0.07 * spread)),
      maxDelayMs: Math.min(100, maxDelayMs * (1 + 0.09 * spread)),
      sampleRate,
      seed: seed + 104729,
    });
    for (let k = 0; k < stages; k++) {
      const lVal = Math.max(1, distL.effectiveSamples[k] ?? 16);
      const rRaw = Math.max(1, distR.effectiveSamples[k] ?? lVal);
      let rVal = Math.max(1, Math.round(lVal + (rRaw - lVal) * spread));
      if (rVal === lVal) {
        rVal = Math.max(1, lVal + (k % 2 === 0 ? 7 : -5));
      }
      stageLenL.push(lVal);
      stageLenR.push(rVal);
    }
  }

  const stageOffsets: number[] = [];
  let cursor = 0;
  for (let k = 0; k < stages; k++) {
    stageOffsets.push(cursor);
    cursor += Math.max(stageLenL[k], stageLenR[k]) + 2;
  }

  const refBase = 0.8;
  const patRes = generateCoefficientPattern({
    pattern,
    stages,
    baseGain: refBase,
    musicalClamp: false,
  });
  const stageMults = patRes.gains.slice(0, stages).map((g) => g / refBase);

  const totalDelayMsL = (stageLenL.reduce((a, b) => a + b, 0) / sampleRate) * 1000;
  const totalDelayMsR = (stageLenR.reduce((a, b) => a + b, 0) / sampleRate) * 1000;

  return {
    stages,
    strategy,
    pattern,
    stageOffsets,
    stageLenL,
    stageLenR,
    stageMults,
    totalCapacitySamples: Math.max(16, cursor),
    totalDelayMsL,
    totalDelayMsR,
  };
}

export interface NestedAllpassLayout {
  levels: 2 | 3;
  offOut: number;
  lenOut: number;
  offMid: number;
  lenMid: number;
  offIn: number;
  lenIn: number;
  totalCapacitySamples: number;
  totalDelayMs: number;
}

export function computeNestedAllpassLayout(
  params: {
    levels: number;
    outerDelayMs: number;
    midDelayMs: number;
    innerDelayMs: number;
  },
  sampleRate: number,
): NestedAllpassLayout {
  const levels: 2 | 3 = Math.round(Number.isFinite(params.levels) ? params.levels : 2) >= 3 ? 3 : 2;
  const srMs = sampleRate * 0.001;
  const outerMs = Math.max(0.5, Math.min(100, Number.isFinite(params.outerDelayMs) ? params.outerDelayMs : 14.3));
  const midMs = Math.max(0.5, Math.min(80, Number.isFinite(params.midDelayMs) ? params.midDelayMs : 7.7));
  const innerMs = Math.max(0.5, Math.min(60, Number.isFinite(params.innerDelayMs) ? params.innerDelayMs : 4.1));

  const lenOut = Math.max(1, Math.round(outerMs * srMs));
  const lenMid = levels === 3 ? Math.max(1, Math.round(midMs * srMs)) : 0;
  const lenIn = Math.max(1, Math.round(innerMs * srMs));

  const offOut = 0;
  const offMid = offOut + lenOut + 2;
  const offIn = levels === 3 ? offMid + lenMid + 2 : offMid;
  const totalCapacitySamples = Math.max(16, offIn + lenIn + 2);
  const totalDelayMs = ((lenOut + lenMid + lenIn) / sampleRate) * 1000;

  return {
    levels,
    offOut,
    lenOut,
    offMid,
    lenMid,
    offIn,
    lenIn,
    totalCapacitySamples,
    totalDelayMs,
  };
}

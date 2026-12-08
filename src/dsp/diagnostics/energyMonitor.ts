/**
 * Internal Energy Monitoring & Stability Growth Classifier — M1.2.7
 *
 * Classifies windowed energy evolution in feedback networks without falsely
 * flagging long-decay reverbs, intentional freeze modes, or continuous inputs.
 */

export type TelemetryMode = 'normal' | 'diagnostic' | 'offline';

export type EnergyClassification =
  | 'silent'
  | 'decaying'
  | 'long-stable-tail'
  | 'continuous-driven'
  | 'transient-growth-then-decay'
  | 'sustained-oscillation-or-freeze'
  | 'diverging'
  | 'non-finite-fault';

export interface NodeTelemetrySnapshot {
  nodeId: string;
  nodeType: string;
  peak: number;
  rms: number;
  lastWindowEnergy: number;
  prevWindowEnergy: number;
  windowGrowthRatio: number;
  excessiveAmplitudeCount: number;
  nonFiniteCount: number;
  recoveryCount: number;
}

export interface EnergyTrajectoryClassification {
  classification: EnergyClassification;
  isUnstable: boolean;
  consecutiveGrowthWindows: number;
  maxWindowEnergy: number;
  endToPeakRatio: number;
  endToPostExcitationRatio: number;
  reason: string;
}

/**
 * Classifies a post-excitation windowed energy sequence (each element = sum(x^2) in window).
 *
 * @param windowEnergies Sequence of window energies across the entire run
 * @param excitationEndWindow Index of the first window strictly AFTER external input has ceased
 * @param hadNonFiniteFault True if any NaN/Infinity or fault recovery occurred
 * @param continuousInput True if external input remained active through the entire run
 */
export function classifyEnergyTrajectory(
  windowEnergies: number[],
  excitationEndWindow = 1,
  hadNonFiniteFault = false,
  continuousInput = false,
): EnergyTrajectoryClassification {
  if (hadNonFiniteFault) {
    return {
      classification: 'non-finite-fault',
      isUnstable: true,
      consecutiveGrowthWindows: 0,
      maxWindowEnergy: Infinity,
      endToPeakRatio: Infinity,
      endToPostExcitationRatio: Infinity,
      reason: 'Non-finite (NaN/Infinity) or numerical overflow fault occurred.',
    };
  }

  if (windowEnergies.length === 0) {
    return {
      classification: 'silent',
      isUnstable: false,
      consecutiveGrowthWindows: 0,
      maxWindowEnergy: 0,
      endToPeakRatio: 0,
      endToPostExcitationRatio: 0,
      reason: 'No energy windows recorded.',
    };
  }

  let maxE = 0;
  let maxIdx = 0;
  for (let i = 0; i < windowEnergies.length; i++) {
    if (windowEnergies[i] > maxE) {
      maxE = windowEnergies[i];
      maxIdx = i;
    }
  }

  if (maxE < 1e-14) {
    return {
      classification: 'silent',
      isUnstable: false,
      consecutiveGrowthWindows: 0,
      maxWindowEnergy: 0,
      endToPeakRatio: 0,
      endToPostExcitationRatio: 0,
      reason: 'Signal remained below noise floor (-140 dB).',
    };
  }

  const startIdx = Math.min(Math.max(0, excitationEndWindow), windowEnergies.length - 1);
  const postWindows = windowEnergies.slice(startIdx);
  const firstPostE = postWindows[0] || 0;
  const lastE = windowEnergies[windowEnergies.length - 1] || 0;
  const endToPeakRatio = maxE > 0 ? lastE / maxE : 0;
  const endToPostRatio = firstPostE > 1e-14 ? lastE / firstPostE : lastE > 1e-10 ? Infinity : 0;

  let consecutiveGrowth = 0;
  let maxConsecutiveGrowth = 0;
  for (let i = 1; i < postWindows.length; i++) {
    if (postWindows[i] > postWindows[i - 1] * 1.05 && postWindows[i] > 1e-10) {
      consecutiveGrowth++;
      if (consecutiveGrowth > maxConsecutiveGrowth) maxConsecutiveGrowth = consecutiveGrowth;
    } else {
      consecutiveGrowth = 0;
    }
  }

  if (continuousInput) {
    // Under continuous bounded excitation, divergence manifests as sustained exponential growth
    // across multiple late windows well above initial steady-state build-up
    const lateStart = Math.floor(windowEnergies.length * 0.5);
    let lateGrowth = 0;
    for (let i = Math.max(1, lateStart); i < windowEnergies.length; i++) {
      if (windowEnergies[i] > windowEnergies[i - 1] * 1.15 && windowEnergies[i] > 1e-6) {
        lateGrowth++;
      }
    }
    const midE = windowEnergies[Math.max(0, lateStart)] || 1e-12;
    if (lateGrowth >= 3 && lastE / midE > 4.0) {
      return {
        classification: 'diverging',
        isUnstable: true,
        consecutiveGrowthWindows: lateGrowth,
        maxWindowEnergy: maxE,
        endToPeakRatio,
        endToPostExcitationRatio: lastE / midE,
        reason: `Unbounded energy growth under continuous input (late ratio ${(lastE / midE).toFixed(2)}x).`,
      };
    }
    return {
      classification: 'continuous-driven',
      isUnstable: false,
      consecutiveGrowthWindows: lateGrowth,
      maxWindowEnergy: maxE,
      endToPeakRatio,
      endToPostExcitationRatio: lastE / midE,
      reason: 'Energy remained bounded under continuous external excitation.',
    };
  }

  // Post-excitation silence checks:
  // 1. Divergence: persistent growth across >= 3 consecutive post-excitation windows AND net gain > 2x
  if ((maxConsecutiveGrowth >= 3 && endToPostRatio > 2.0) || endToPostRatio > 10.0) {
    return {
      classification: 'diverging',
      isUnstable: true,
      consecutiveGrowthWindows: maxConsecutiveGrowth,
      maxWindowEnergy: maxE,
      endToPeakRatio,
      endToPostExcitationRatio: endToPostRatio,
      reason: `Post-excitation energy diverged (${endToPostRatio.toExponential(2)}x over ${postWindows.length} windows).`,
    };
  }

  // 2. Sustained oscillation / intentional freeze: flat energy (~0.95..1.05) across >= 4 windows
  if (postWindows.length >= 4 && endToPostRatio >= 0.92 && endToPostRatio <= 1.08 && lastE > 1e-6) {
    return {
      classification: 'sustained-oscillation-or-freeze',
      isUnstable: false,
      consecutiveGrowthWindows: maxConsecutiveGrowth,
      maxWindowEnergy: maxE,
      endToPeakRatio,
      endToPostExcitationRatio: endToPostRatio,
      reason: 'Post-excitation energy stayed constant (self-oscillation or freeze state).',
    };
  }

  // 3. Transient build-up (e.g. FDN diffusion swell) followed by decay
  if (maxIdx > startIdx && endToPeakRatio < 0.85) {
    return {
      classification: 'transient-growth-then-decay',
      isUnstable: false,
      consecutiveGrowthWindows: maxConsecutiveGrowth,
      maxWindowEnergy: maxE,
      endToPeakRatio,
      endToPostExcitationRatio: endToPostRatio,
      reason: 'Transient diffusion build-up followed by clean decay.',
    };
  }

  // 4. Long stable tail vs standard decay
  if (endToPostRatio > 0.25 && endToPostRatio < 0.92) {
    return {
      classification: 'long-stable-tail',
      isUnstable: false,
      consecutiveGrowthWindows: maxConsecutiveGrowth,
      maxWindowEnergy: maxE,
      endToPeakRatio,
      endToPostExcitationRatio: endToPostRatio,
      reason: `Long reverb tail decaying monotonically (end/start = ${endToPostRatio.toFixed(3)}).`,
    };
  }

  return {
    classification: 'decaying',
    isUnstable: false,
    consecutiveGrowthWindows: maxConsecutiveGrowth,
    maxWindowEnergy: maxE,
    endToPeakRatio,
    endToPostExcitationRatio: endToPostRatio,
    reason: `Energy decayed cleanly (end/start = ${endToPostRatio.toExponential(2)}).`,
  };
}

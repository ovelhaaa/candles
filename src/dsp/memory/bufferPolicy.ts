/**
 * Explicit DSP Buffer Sizing & Memory Policy — M1.2.9
 *
 * Replaces hard-coded 2-second circular buffers across all delay primitives with
 * explicit per-primitive requirements that account for:
 *   - Sample rate
 *   - Requested base delay / active taps / pitchShift window
 *   - Modulation excursion (both explicit LFO/mod depth and conservative CV headroom)
 *   - Interpolator guard samples (4-point cubic margin + write-pointer guard)
 *   - Memory profile (`flexible` for interactive experimentation vs `compact` for minimal footprint)
 */

import { DspEdge, DspGraph, DspNode, DspNodeType, DspParameterValue } from '../contract/types';
import { computeDiffuserBankLayout, computeNestedAllpassLayout } from '../diffusion/nodeLayout';
import { resolveStereoFdnLayout } from '../fdn/topology/stereoFdnLayout';

export type MemoryProfile = 'flexible' | 'compact';

export interface BufferRequirements {
  nodeId: string;
  nodeType: DspNodeType;
  channels: number;
  requestedDelayMs: number;
  modulationMarginMs: number;
  requiredSamples: number;
  interpolationGuardSamples: number;
  capacitySamples: number;
  allocatedBytes: number;
  profile: MemoryProfile;
  reason: string;
}

export interface GraphMemorySummary {
  profile: MemoryProfile;
  sampleRate: number;
  bufferCount: number;
  totalSamples: number;
  totalBytes: number;
  totalMB: number;
  perNode: BufferRequirements[];
}

const INTERPOLATOR_GUARD_SAMPLES = 8; // Covers writePtr + 4-pt cubic stencil + safety margin

function getScalar(params: Record<string, DspParameterValue>, name: string, fallback: number): number {
  const entry = params[name];
  if (entry && entry.kind === 'scalar' && Number.isFinite(entry.value)) {
    return entry.value;
  }
  return fallback;
}

/**
 * Checks whether a node has incoming modulation on `in-2` or any delay/window CV port.
 */
function hasDynamicDelayModulation(node: DspNode, edges: DspEdge[]): {
  hasModPort: boolean;
  hasDelayCv: boolean;
} {
  let hasModPort = false;
  let hasDelayCv = false;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (e.targetNodeId !== node.id) continue;
    if (e.targetPortId === 'in-2') hasModPort = true;
    if (
      e.targetPortId === 'param-delayMs' ||
      e.targetPortId === 'param-windowMs' ||
      e.targetPortId === 'param-depth' ||
      e.targetPortId === 'param-t1' ||
      e.targetPortId === 'param-t2' ||
      e.targetPortId === 'param-t3' ||
      e.targetPortId === 'param-t4' ||
      e.targetPortId === 'param-g1' ||
      e.targetPortId === 'param-g2' ||
      e.targetPortId === 'param-g3' ||
      e.targetPortId === 'param-g4'
    ) {
      hasDelayCv = true;
    }
  }
  return { hasModPort, hasDelayCv };
}

/**
 * Computes explicit buffer requirements for a single DSP node.
 * Returns null if the primitive requires no circular audio delay buffer.
 */
export function computeNodeBufferRequirements(
  node: DspNode,
  sampleRate: number,
  edges: DspEdge[] = [],
  profile: MemoryProfile = 'flexible',
): BufferRequirements | null {
  const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const { hasModPort, hasDelayCv } = hasDynamicDelayModulation(node, edges);
  const isModulated = hasModPort || hasDelayCv;

  let requestedDelayMs = 0;
  let modulationMarginMs = 0;
  let reason = '';

  if (node.type === 'delay' || node.type === 'modDelay') {
    const baseMs = Math.max(0.1, Math.min(2000, getScalar(node.parameters, 'delayMs', node.type === 'modDelay' ? 20 : 50)));
    requestedDelayMs = baseMs;
    if (profile === 'compact') {
      modulationMarginMs = isModulated ? Math.min(50, Math.max(15, baseMs * 0.25)) : 2;
      reason = isModulated
        ? `Compact: baseDelay(${baseMs.toFixed(1)}ms) + modHeadroom(${modulationMarginMs.toFixed(1)}ms)`
        : `Compact: static baseDelay(${baseMs.toFixed(1)}ms) + 2ms margin`;
    } else {
      // Flexible: allow comfortable interactive slider headroom without allocating 2000ms for short FDN lines
      const interactiveFloorMs = Math.min(2000, Math.max(baseMs * 1.5, baseMs + 50));
      const modHeadroomMs = isModulated ? 50 : 10;
      modulationMarginMs = Math.max(modHeadroomMs, interactiveFloorMs - baseMs);
      reason = isModulated
        ? `Flexible: baseDelay(${baseMs.toFixed(1)}ms) + modulated/interactive headroom(${modulationMarginMs.toFixed(1)}ms)`
        : `Flexible: baseDelay(${baseMs.toFixed(1)}ms) + interactive headroom(${modulationMarginMs.toFixed(1)}ms)`;
    }
    const maxCapMs = Math.min(2050, requestedDelayMs + modulationMarginMs);
    modulationMarginMs = Math.max(0, maxCapMs - requestedDelayMs);
  } else if (node.type === 'allpass') {
    const baseMs = Math.max(0.1, Math.min(100, getScalar(node.parameters, 'delayMs', 5)));
    requestedDelayMs = baseMs;
    if (profile === 'compact') {
      modulationMarginMs = isModulated ? 15 : 2;
      reason = isModulated
        ? `Compact allpass: baseDelay(${baseMs.toFixed(1)}ms) + 15ms mod margin`
        : `Compact allpass: static baseDelay(${baseMs.toFixed(1)}ms) + 2ms margin`;
    } else {
      // Max parameter limit of allpass is 100ms; allocate up to 110ms (instead of old 2000ms = 94.5% savings!)
      const targetMs = Math.min(115, Math.max(baseMs + (isModulated ? 25 : 15), 25));
      modulationMarginMs = targetMs - baseMs;
      reason = `Flexible allpass: baseDelay(${baseMs.toFixed(1)}ms) + headroom(${modulationMarginMs.toFixed(1)}ms, capped <=115ms)`;
    }
  } else if (node.type === 'comb') {
    const baseMs = Math.max(0.1, Math.min(200, getScalar(node.parameters, 'delayMs', 30)));
    requestedDelayMs = baseMs;
    if (profile === 'compact') {
      modulationMarginMs = isModulated ? 20 : 2;
      reason = isModulated
        ? `Compact comb: baseDelay(${baseMs.toFixed(1)}ms) + 20ms mod margin`
        : `Compact comb: static baseDelay(${baseMs.toFixed(1)}ms) + 2ms margin`;
    } else {
      // Max parameter limit of comb is 200ms; allocate based on active delay + headroom (instead of old 2000ms)
      const targetMs = Math.min(220, Math.max(baseMs * 1.5, baseMs + (isModulated ? 30 : 20)));
      modulationMarginMs = targetMs - baseMs;
      reason = `Flexible comb: baseDelay(${baseMs.toFixed(1)}ms) + headroom(${modulationMarginMs.toFixed(1)}ms, capped <=220ms)`;
    }
  } else if (node.type === 'multitap') {
    const taps: [string, string, number][] = [
      ['t1', 'g1', 10],
      ['t2', 'g2', 25],
      ['t3', 'g3', 45],
      ['t4', 'g4', 70],
    ];
    let maxActiveMs = 1;
    for (const [tKey, gKey, defT] of taps) {
      const g = getScalar(node.parameters, gKey, 0.1);
      const t = Math.max(0.1, Math.min(500, getScalar(node.parameters, tKey, defT)));
      if (Math.abs(g) > 0 || isModulated) {
        if (t > maxActiveMs) maxActiveMs = t;
      }
    }
    requestedDelayMs = maxActiveMs;
    modulationMarginMs = profile === 'compact' ? (isModulated ? 30 : 2) : Math.min(520 - maxActiveMs, Math.max(40, maxActiveMs * 0.5));
    reason = `${profile} multitap: maxActiveTap(${maxActiveMs.toFixed(1)}ms) + headroom(${modulationMarginMs.toFixed(1)}ms)`;
  } else if (node.type === 'pitchShift') {
    const winMs = Math.max(2, Math.min(200, getScalar(node.parameters, 'windowMs', 50)));
    requestedDelayMs = winMs;
    modulationMarginMs = profile === 'compact' ? (isModulated ? 30 : 5) : Math.min(220 - winMs, Math.max(30, winMs * 0.5));
    reason = `${profile} pitchShift: window(${winMs.toFixed(1)}ms) + headroom(${modulationMarginMs.toFixed(1)}ms)`;
  } else if (node.type === 'chorus') {
    const depthMs = Math.max(0, Math.min(20, getScalar(node.parameters, 'depth', 3.0)));
    // Chorus base delay is 20ms +/- depthMs (max 40ms)
    requestedDelayMs = 20 + depthMs;
    modulationMarginMs = profile === 'compact' ? (isModulated ? 15 : 2) : 25;
    reason = `${profile} chorus: base(20ms) + depth(${depthMs.toFixed(1)}ms) + margin(${modulationMarginMs.toFixed(1)}ms)`;
  } else if (node.type === 'diffuserBank') {
    const layout = computeDiffuserBankLayout(
      {
        stages: getScalar(node.parameters, 'stages', 4),
        strategy: getScalar(node.parameters, 'strategy', 2),
        minDelayMs: getScalar(node.parameters, 'minDelayMs', 3.2),
        maxDelayMs: getScalar(node.parameters, 'maxDelayMs', 18.5),
        pattern: getScalar(node.parameters, 'pattern', 2),
        seed: getScalar(node.parameters, 'seed', 1337),
        stereoSpread: getScalar(node.parameters, 'stereoSpread', 0),
      },
      sr,
    );
    const channels = 2;
    const capacitySamples = layout.totalCapacitySamples;
    const allocatedBytes = capacitySamples * channels * 4;
    return {
      nodeId: node.id,
      nodeType: node.type,
      channels,
      requestedDelayMs: Number(Math.max(layout.totalDelayMsL, layout.totalDelayMsR).toFixed(2)),
      modulationMarginMs: 0,
      requiredSamples: capacitySamples,
      interpolationGuardSamples: 0,
      capacitySamples,
      allocatedBytes,
      profile,
      reason: `${profile} diffuserBank (${layout.stages} stages, ${layout.strategy}): contiguous stereo buffer (${capacitySamples} samples/ch)`,
    };
  } else if (node.type === 'nestedAllpass') {
    const layout = computeNestedAllpassLayout(
      {
        levels: getScalar(node.parameters, 'levels', 2),
        outerDelayMs: getScalar(node.parameters, 'outerDelayMs', 14.3),
        midDelayMs: getScalar(node.parameters, 'midDelayMs', 7.7),
        innerDelayMs: getScalar(node.parameters, 'innerDelayMs', 4.1),
      },
      sr,
    );
    const channels = 2;
    const capacitySamples = layout.totalCapacitySamples;
    const allocatedBytes = capacitySamples * channels * 4;
    return {
      nodeId: node.id,
      nodeType: node.type,
      channels,
      requestedDelayMs: Number(layout.totalDelayMs.toFixed(2)),
      modulationMarginMs: 0,
      requiredSamples: capacitySamples,
      interpolationGuardSamples: 0,
      capacitySamples,
      allocatedBytes,
      profile,
      reason: `${profile} nestedAllpass (${layout.levels}-level): contiguous stereo buffer (${capacitySamples} samples/ch)`,
    };
  } else if (node.type === 'modAllpass') {
    const baseMs = Math.max(1.0, Math.min(100, getScalar(node.parameters, 'delayMs', 11.7)));
    const depthMs = Math.max(0, Math.min(8, getScalar(node.parameters, 'modDepthMs', 0.65)));
    requestedDelayMs = baseMs + depthMs;
    if (profile === 'compact') {
      modulationMarginMs = isModulated ? 8 : 2;
      reason = `Compact modAllpass: base(${baseMs.toFixed(1)}ms) + depth(${depthMs.toFixed(2)}ms) + ${modulationMarginMs}ms guard`;
    } else {
      const targetMs = Math.min(115, Math.max(requestedDelayMs + (isModulated ? 20 : 12), 25));
      modulationMarginMs = Math.max(2, targetMs - requestedDelayMs);
      reason = `Flexible modAllpass: base(${baseMs.toFixed(1)}ms) + depth(${depthMs.toFixed(2)}ms) + headroom(${modulationMarginMs.toFixed(1)}ms)`;
    }
  } else if (node.type === 'stereoFdn') {
    const customDelaysEntry = node.parameters.customDelaysMs;
    const customDelaysMs =
      customDelaysEntry && customDelaysEntry.kind === 'number_array' && customDelaysEntry.value.length > 0
        ? customDelaysEntry.value
        : undefined;
    const perLineDepthEntry = node.parameters.perLineDepthMs;
    const perLineDepthMs =
      perLineDepthEntry && perLineDepthEntry.kind === 'number_array' && perLineDepthEntry.value.length > 0
        ? perLineDepthEntry.value
        : undefined;
    const layout = resolveStereoFdnLayout(
      {
        dimension: getScalar(node.parameters, 'dimension', 4),
        delayStrategy: getScalar(node.parameters, 'delayStrategy', 2),
        minDelayMs: getScalar(node.parameters, 'minDelayMs', 11.3),
        maxDelayMs: getScalar(node.parameters, 'maxDelayMs', 37.9),
        sizeScale: getScalar(node.parameters, 'sizeScale', 1.0),
        customDelaysMs,
        seed: getScalar(node.parameters, 'seed', 1337),
        modulationEnabled: getScalar(node.parameters, 'modulationEnabled', 0),
        modulationMode: getScalar(node.parameters, 'modulationMode', 0),
        modDepthMs: getScalar(node.parameters, 'modDepthMs', 0),
        modRateHz: getScalar(node.parameters, 'modRateHz', 0.45),
        modRateSpread: getScalar(node.parameters, 'modRateSpread', 0.25),
        modPhaseMode: getScalar(node.parameters, 'modPhaseMode', 1),
        modSeed: getScalar(node.parameters, 'modSeed', 1337),
        modInterpolation: getScalar(node.parameters, 'modInterpolation', 2),
        modulationSafetyPolicy: getScalar(node.parameters, 'modulationSafetyPolicy', 1),
        modLineMask: getScalar(node.parameters, 'modLineMask', 0),
        modSmoothCurve: getScalar(node.parameters, 'modSmoothCurve', 0),
        perLineDepthMs,
      },
      sr,
      profile,
    );
    const channels = 1; // TRUE MONO INTERNAL DELAY LINES (NEVER duplicated L/R!)
    const capacitySamples = layout.totalDelayBufferSamples;
    const allocatedBytes = layout.monoDelayBytes; // exact 4 * sum(c_i)
    const totalDelayMs = layout.delaysMs.reduce((acc, v) => acc + v, 0);
    const totalModHeadroomMs = Number(
      ((layout.modulationMarginSamples.reduce((a, b) => a + b, 0) / sr) * 1000).toFixed(2),
    );
    return {
      nodeId: node.id,
      nodeType: node.type,
      channels,
      requestedDelayMs: Number(totalDelayMs.toFixed(2)),
      modulationMarginMs: layout.modulationPlan.isStaticBitExact ? 0 : totalModHeadroomMs,
      requiredSamples: layout.delaysSamples.reduce((acc, v) => acc + v, 0),
      interpolationGuardSamples: layout.capacitiesSamples.reduce(
        (acc, c, idx) => acc + Math.max(0, c - layout.delaysSamples[idx]),
        0,
      ),
      capacitySamples,
      allocatedBytes,
      profile,
      reason: `${profile} stereoFdn (N=${layout.dimension}, mod=${layout.modulationPlan.mode}/${layout.modulationPlan.interpolation}): ${layout.dimension} mono Float32 delay lines (${capacitySamples} samples total, ${allocatedBytes} B; saves ${layout.savingsBytes} B vs stereo-duplicated lines)`,
    };
  } else {
    return null;
  }

  const requiredSamples = Math.max(
    4,
    Math.ceil(((requestedDelayMs + modulationMarginMs) / 1000) * sr),
  );
  // Minimum capacity of 16 samples ensures safe 4-pt cubic stencil even at tiny delays
  const capacitySamples = Math.max(16, requiredSamples + INTERPOLATOR_GUARD_SAMPLES);
  const channels = 2; // Stereo Float32Array (bufferL, bufferR)
  const allocatedBytes = capacitySamples * channels * 4;

  return {
    nodeId: node.id,
    nodeType: node.type,
    channels,
    requestedDelayMs: Number(requestedDelayMs.toFixed(2)),
    modulationMarginMs: Number(modulationMarginMs.toFixed(2)),
    requiredSamples,
    interpolationGuardSamples: INTERPOLATOR_GUARD_SAMPLES,
    capacitySamples,
    allocatedBytes,
    profile,
    reason,
  };
}

export function computeGraphMemorySummary(
  graph: DspGraph,
  sampleRate: number,
  profile: MemoryProfile = 'flexible',
): GraphMemorySummary {
  const perNode: BufferRequirements[] = [];
  let totalSamples = 0;
  let totalBytes = 0;
  let bufferCount = 0;

  for (const node of graph.nodes) {
    const req = computeNodeBufferRequirements(node, sampleRate, graph.edges, profile);
    if (req) {
      perNode.push(req);
      totalSamples += req.capacitySamples * req.channels;
      totalBytes += req.allocatedBytes;
      bufferCount += req.channels;
    }
  }

  return {
    profile,
    sampleRate,
    bufferCount,
    totalSamples,
    totalBytes,
    totalMB: Number((totalBytes / (1024 * 1024)).toFixed(4)),
    perNode,
  };
}

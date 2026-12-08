/**
 * Conservative System Linearity & Time-Invariance Classifier — Candles M1.3
 *
 * Classifies a normalized DSP graph into:
 *   - 'LTI': Linear, Time-Invariant (impulse response & transfer function fully characterize system)
 *   - 'LTV': Linear, Time-Varying (e.g., active LFO modulation, chorus, phaser, tremolo, pitchShift)
 *   - 'NONLINEAR': Contains active nonlinear operators (clamp/waveshaper/compressor, active audioOut
 *                  tanh limiter, audio-rate signal multiplying audio, nonlinear math AST)
 *   - 'UNKNOWN': Custom/complex graph where static analysis cannot certify linearity (e.g., active
 *                math node with non-trivial expression or dynamic CV into filter/gain)
 *
 * Crucially respects:
 *   - Active vs bypassed nodes (a bypassed clamp or LFO does NOT poison the classification)
 *   - Connected vs disconnected nodes (only nodes reachable along paths from sources to audioOut)
 *   - Active parameter values (e.g., audioOut.limiter === 0 -> linear; LFO depth === 0 -> static)
 *   - Optional empirical probes (repeatability, homogeneity, additivity, time-shift invariance)
 */

import { DspGraph, DspNode } from '../../contract/types';
import { createDspKernelModule } from '../../runtime/reverbKernel.js';
import { EmpiricalProbeResult, SystemClass, SystemClassification } from '../types';

const { ReverbDspKernel } = createDspKernelModule();

function getScalar(node: DspNode, key: string, fallback: number): number {
  const p = node.parameters[key];
  return p && p.kind === 'scalar' && Number.isFinite(p.value) ? p.value : fallback;
}

/**
 * Finds all node IDs that can influence `audioOut` (reverse reachability along graph edges).
 */
function findAudioOutUpstreamNodes(graph: DspGraph): Set<string> {
  const outNodes = graph.nodes.filter((n) => n.type === 'audioOut');
  const reverseAdj = new Map<string, string[]>();
  for (const e of graph.edges) {
    const list = reverseAdj.get(e.targetNodeId) ?? [];
    list.push(e.sourceNodeId);
    reverseAdj.set(e.targetNodeId, list);
  }

  const visited = new Set<string>();
  const queue: string[] = outNodes.map((n) => n.id);
  for (const id of queue) visited.add(id);

  while (queue.length > 0) {
    const curr = queue.shift()!;
    const preds = reverseAdj.get(curr) ?? [];
    for (const pred of preds) {
      if (!visited.has(pred)) {
        visited.add(pred);
        queue.push(pred);
      }
    }
  }
  return visited;
}

function classifyMathExpressionConservatively(expr: string): 'linear' | 'nonlinear' | 'unknown' {
  const cleaned = expr.replace(/\s+/g, '');
  if (!cleaned) return 'unknown';
  // Pure linear combinations like a+b, 0.5*a+0.5*b, a-b are linear
  if (/^[0-9.*+\-()abcd]+$/i.test(cleaned)) {
    // Reject variable*variable products like a*b or a*a
    if (/[abcd]\*[abcd]/i.test(cleaned)) return 'nonlinear';
    return 'linear';
  }
  if (/(tanh|sin|cos|pow|abs|clamp|sqrt|exp|log|sign)/i.test(cleaned)) {
    return 'nonlinear';
  }
  return 'unknown';
}

export function classifyDspSystemStatic(graph: DspGraph): SystemClassification {
  const upstream = findAudioOutUpstreamNodes(graph);
  const incomingByNode = new Map<string, typeof graph.edges>();
  for (const e of graph.edges) {
    const list = incomingByNode.get(e.targetNodeId) ?? [];
    list.push(e);
    incomingByNode.set(e.targetNodeId, list);
  }

  const activeNonLinearNodes: string[] = [];
  const activeTimeVaryingNodes: string[] = [];
  const unknownNodes: string[] = [];
  const bypassedOrDisconnectedIgnored: string[] = [];
  const reasons: string[] = [];
  let limiterEffectiveActive = false;

  for (const node of graph.nodes) {
    const isConnectedToOut = upstream.has(node.id);
    if (!isConnectedToOut || node.bypassed) {
      if (
        node.type === 'clamp' ||
        node.type === 'lfo' ||
        node.type === 'chorus' ||
        node.type === 'phaser' ||
        node.type === 'tremolo' ||
        node.type === 'pitchShift' ||
        node.type === 'envelope' ||
        node.type === 'math'
      ) {
        bypassedOrDisconnectedIgnored.push(
          `${node.id} (${node.type}: ${node.bypassed ? 'bypassed' : 'disconnected from audioOut'})`,
        );
      }
      continue;
    }

    const incoming = incomingByNode.get(node.id) ?? [];
    const hasModPort = incoming.some((e) => e.targetPortId === 'in-2' || e.targetPortId.startsWith('param-'));

    switch (node.type) {
      case 'audioOut': {
        const limiter = getScalar(node, 'limiter', 1);
        if (limiter === 1) {
          limiterEffectiveActive = true;
          activeNonLinearNodes.push(`${node.id} (audioOut tanh limiter ON)`);
          reasons.push(`Active output tanh limiter on '${node.id}' makes the transfer amplitude-dependent (NONLINEAR).`);
        }
        break;
      }
      case 'clamp': {
        const mode = getScalar(node, 'mode', 1);
        if (mode === 0 || mode === 1 || mode === 2) {
          activeNonLinearNodes.push(`${node.id} (clamp mode=${mode})`);
          reasons.push(`Active '${node.id}' (clamp mode ${mode}) introduces waveshaping/compression (NONLINEAR).`);
        }
        break;
      }
      case 'envelope': {
        activeNonLinearNodes.push(`${node.id} (envelope follower)`);
        reasons.push(`Active '${node.id}' (envelope follower) is amplitude-dependent (NONLINEAR).`);
        break;
      }
      case 'lfo': {
        const rate = getScalar(node, 'rate', 1);
        const depth = getScalar(node, 'depth', 1);
        if (Math.abs(rate) > 0 && Math.abs(depth) > 0) {
          activeTimeVaryingNodes.push(`${node.id} (lfo rate=${rate}Hz, depth=${depth})`);
          reasons.push(`Active '${node.id}' injects time-varying modulation (LTV).`);
        }
        break;
      }
      case 'chorus': {
        const depth = getScalar(node, 'depth', 3);
        const mix = getScalar(node, 'mix', 0.5);
        if (Math.abs(depth) > 0 && Math.abs(mix) > 0) {
          activeTimeVaryingNodes.push(`${node.id} (chorus)`);
          reasons.push(`Active '${node.id}' (chorus) modulates delay lines over time (LTV).`);
        }
        break;
      }
      case 'phaser': {
        const depth = getScalar(node, 'depth', 0.8);
        const mix = getScalar(node, 'mix', 0.5);
        if (Math.abs(depth) > 0 && Math.abs(mix) > 0) {
          activeTimeVaryingNodes.push(`${node.id} (phaser)`);
          reasons.push(`Active '${node.id}' (phaser) sweeps all-pass frequencies over time (LTV).`);
        }
        break;
      }
      case 'tremolo': {
        const depth = getScalar(node, 'depth', 0.8);
        if (Math.abs(depth) > 0) {
          activeTimeVaryingNodes.push(`${node.id} (tremolo)`);
          reasons.push(`Active '${node.id}' (tremolo) modulates amplitude over time (LTV).`);
        }
        break;
      }
      case 'pitchShift': {
        const mix = getScalar(node, 'mix', 1);
        const semi = getScalar(node, 'semitones', 12);
        if (Math.abs(mix) > 0 && Math.abs(semi) > 0) {
          activeTimeVaryingNodes.push(`${node.id} (pitchShift ${semi} st)`);
          reasons.push(`Active '${node.id}' (pitchShift) uses time-varying dual read-head resampling (LTV).`);
        }
        break;
      }
      case 'modDelay': {
        if (hasModPort) {
          activeTimeVaryingNodes.push(`${node.id} (modDelay with active modulation)`);
          reasons.push(`Active '${node.id}' receives dynamic delay modulation (LTV).`);
        }
        break;
      }
      case 'math': {
        const p = node.parameters.expr;
        const expr = p && p.kind === 'expression' ? p.value : '';
        const kind = classifyMathExpressionConservatively(expr);
        if (kind === 'nonlinear') {
          activeNonLinearNodes.push(`${node.id} (math: ${expr})`);
          reasons.push(`Active math node '${node.id}' uses nonlinear expression "${expr}" (NONLINEAR).`);
        } else if (kind === 'unknown') {
          unknownNodes.push(`${node.id} (math: ${expr})`);
          reasons.push(`Active math node '${node.id}' cannot be statically proven LTI ("${expr}").`);
        }
        break;
      }
      default: {
        // Check CV modulation on non-LFO nodes (e.g., envelope driving filter/gain -> nonlinear)
        const cvEdges = incoming.filter((e) => e.targetPortId.startsWith('param-'));
        if (cvEdges.length > 0) {
          const sources = cvEdges.map((e) => graph.nodes.find((n) => n.id === e.sourceNodeId)).filter(Boolean) as DspNode[];
          for (const src of sources) {
            if (src.type === 'knob') continue; // static scalar CV is still LTI
            if (src.type === 'lfo') {
              activeTimeVaryingNodes.push(`${node.id} (CV from ${src.id})`);
              reasons.push(`Node '${node.id}' receives LFO CV modulation from '${src.id}' (LTV).`);
            } else {
              unknownNodes.push(`${node.id} (dynamic CV from ${src.id}:${src.type})`);
              reasons.push(`Node '${node.id}' receives dynamic CV from '${src.id}' (${src.type}); cannot certify LTI.`);
            }
          }
        }
        break;
      }
    }
  }

  let staticClassification: SystemClass;
  if (activeNonLinearNodes.length > 0) {
    staticClassification = 'NONLINEAR';
  } else if (unknownNodes.length > 0) {
    staticClassification = 'UNKNOWN';
  } else if (activeTimeVaryingNodes.length > 0) {
    staticClassification = 'LTV';
  } else {
    staticClassification = 'LTI';
    reasons.push('All active nodes on paths to audioOut are static linear operators (LTI).');
  }

  const interpretationWarnings: string[] = [];
  if (staticClassification === 'NONLINEAR') {
    interpretationWarnings.push(
      'System is NONLINEAR: impulse response and frequency spectrum depend on excitation amplitude and waveform. Test at multiple amplitudes and interpret decay/spectrum as excitation-specific.',
    );
  } else if (staticClassification === 'LTV') {
    interpretationWarnings.push(
      'System is LINEAR TIME-VARYING (LTV): impulse response depends on initial modulation/LFO/pitch-shifter phase. Frequency plot represents the response spectrum of this excitation rather than a stationary transfer function.',
    );
  } else if (staticClassification === 'UNKNOWN') {
    interpretationWarnings.push(
      'System linearity/time-invariance could not be statically certified; enable empirical probes to inspect homogeneity and time-invariance.',
    );
  }

  return {
    classification: staticClassification,
    staticClassification,
    isLinear: staticClassification === 'LTI' || staticClassification === 'LTV' ? true : staticClassification === 'NONLINEAR' ? false : null,
    isTimeInvariant: staticClassification === 'LTI' ? true : staticClassification === 'LTV' ? false : null,
    reasons,
    activeNonLinearNodes,
    activeTimeVaryingNodes,
    bypassedOrDisconnectedIgnored,
    limiterEffectiveActive,
    interpretationWarnings,
  };
}

/**
 * Runs optional lightweight empirical probes directly on the normalized DspGraph:
 *   - Repeatability: two fresh renders produce identical output
 *   - Homogeneity: f(0.25 * x) vs 0.25 * f(x)
 *   - Additivity: f(x1 + x2) vs f(x1) + f(x2)
 *   - Time-shift invariance: f(shift(x, k)) vs shift(f(x), k)
 */
export function runEmpiricalSystemProbes(
  graph: DspGraph,
  sampleRate: number,
  probeDurationSec = 0.25,
): EmpiricalProbeResult {
  const n = Math.max(512, Math.min(24000, Math.round(sampleRate * probeDurationSec)));

  const runSignal = (inL: Float32Array, inR: Float32Array): { outL: Float32Array; outR: Float32Array } => {
    const kernel = new ReverbDspKernel({ sampleRate, enableParamSmoothing: false });
    kernel.setGraph(graph, sampleRate, { resetState: true });
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    const bs = 256;
    for (let off = 0; off < n; off += bs) {
      const cnt = Math.min(bs, n - off);
      kernel.processBlock(
        inL.subarray(off, off + cnt),
        inR.subarray(off, off + cnt),
        outL.subarray(off, off + cnt),
        outR.subarray(off, off + cnt),
        cnt,
      );
    }
    return { outL, outR };
  };

  // Stimulus x1: impulse at 0, x2: impulse at 37 samples
  const x1 = new Float32Array(n);
  const x2 = new Float32Array(n);
  const xSum = new Float32Array(n);
  const xScaled = new Float32Array(n);
  const xShifted = new Float32Array(n);
  const shiftSamples = 64;

  x1[0] = 0.8;
  xScaled[0] = 0.2; // 0.25 * x1
  x2[37] = 0.5;
  xSum[0] = 0.8;
  xSum[37] = 0.5;
  if (shiftSamples < n) xShifted[shiftSamples] = 0.8;

  const r1a = runSignal(x1, x1);
  const r1b = runSignal(x1, x1);
  const rScaled = runSignal(xScaled, xScaled);
  const r2 = runSignal(x2, x2);
  const rSum = runSignal(xSum, xSum);
  const rShift = runSignal(xShifted, xShifted);

  let repMaxDiff = 0;
  let refPeak = 1e-12;
  let homErr = 0;
  let addErr = 0;
  let shiftErr = 0;

  for (let i = 0; i < n; i++) {
    const peakHere = Math.max(Math.abs(r1a.outL[i]), Math.abs(r1a.outR[i]));
    if (peakHere > refPeak) refPeak = peakHere;

    const rd = Math.max(Math.abs(r1a.outL[i] - r1b.outL[i]), Math.abs(r1a.outR[i] - r1b.outR[i]));
    if (rd > repMaxDiff) repMaxDiff = rd;

    const he = Math.max(
      Math.abs(rScaled.outL[i] - 0.25 * r1a.outL[i]),
      Math.abs(rScaled.outR[i] - 0.25 * r1a.outR[i]),
    );
    if (he > homErr) homErr = he;

    const ae = Math.max(
      Math.abs(rSum.outL[i] - (r1a.outL[i] + r2.outL[i])),
      Math.abs(rSum.outR[i] - (r1a.outR[i] + r2.outR[i])),
    );
    if (ae > addErr) addErr = ae;

    if (i + shiftSamples < n) {
      const se = Math.max(
        Math.abs(rShift.outL[i + shiftSamples] - r1a.outL[i]),
        Math.abs(rShift.outR[i + shiftSamples] - r1a.outR[i]),
      );
      if (se > shiftErr) shiftErr = se;
    }
  }

  const homRel = homErr / refPeak;
  const addRel = addErr / refPeak;
  const shiftRel = shiftErr / refPeak;

  const isDeterministic = repMaxDiff <= 1e-7;
  const homogeneityPassed = homRel <= 1e-4;
  const additivityPassed = addRel <= 1e-4;
  const timeShiftPassed = shiftRel <= 1e-4;

  let inferredClass: SystemClass;
  if (!homogeneityPassed || !additivityPassed) {
    inferredClass = 'NONLINEAR';
  } else if (!timeShiftPassed) {
    inferredClass = 'LTV';
  } else {
    inferredClass = 'LTI';
  }

  const notes: string[] = [
    `Empirical probe (${probeDurationSec}s @ ${sampleRate}Hz): repeatability=${repMaxDiff.toExponential(2)}, homogeneityRel=${homRel.toExponential(2)}, additivityRel=${addRel.toExponential(2)}, timeShiftRel=${shiftRel.toExponential(2)}.`,
  ];

  return {
    ran: true,
    repeatabilityMaxDiff: repMaxDiff,
    isDeterministic,
    homogeneityMaxRelError: homRel,
    homogeneityPassed,
    additivityMaxRelError: addRel,
    additivityPassed,
    amplitudeSensitivityDiff: homRel,
    timeShiftMaxRelError: shiftRel,
    timeShiftPassed,
    inferredClass,
    notes,
  };
}

export function classifyDspSystem(
  graph: DspGraph,
  sampleRate: number,
  runEmpiricalProbes = false,
): SystemClassification {
  const base = classifyDspSystemStatic(graph);
  if (!runEmpiricalProbes) return base;

  const probes = runEmpiricalSystemProbes(graph, sampleRate);
  // Conservative merge: empirical detection of nonlinearity or LTV overrides optimistic static classification
  let merged: SystemClass = base.staticClassification;
  if (probes.inferredClass === 'NONLINEAR') {
    merged = 'NONLINEAR';
  } else if (probes.inferredClass === 'LTV' && merged === 'LTI') {
    merged = 'LTV';
  } else if (merged === 'UNKNOWN') {
    merged = probes.inferredClass;
  }

  const warnings = [...base.interpretationWarnings];
  if (merged !== base.staticClassification) {
    warnings.push(
      `Empirical probes refined classification from ${base.staticClassification} to ${merged}.`,
    );
  }

  return {
    ...base,
    classification: merged,
    isLinear: merged === 'LTI' || merged === 'LTV' ? true : merged === 'NONLINEAR' ? false : null,
    isTimeInvariant: merged === 'LTI' ? true : merged === 'LTV' ? false : null,
    interpretationWarnings: warnings,
    empiricalProbes: probes,
  };
}

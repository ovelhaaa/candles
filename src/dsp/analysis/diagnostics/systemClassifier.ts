/**
 * Conservative System Linearity & Time-Invariance Classifier — Candles M1.3.1 (M1.3.1-D)
 *
 * Classifies a normalized DSP graph into:
 *   - 'LTI': Linear, Time-Invariant (impulse response & transfer function fully characterize system)
 *   - 'LTV': Linear, Time-Varying (independent time-varying modulation, e.g., active LFO, chorus, phaser, tremolo, pitchShift)
 *   - 'NONLINEAR': Active nonlinear operators (clamp, envelope, audioOut tanh limiter, audio-derived
 *                  modulation into param-<name> or modDelay.in-2, affine constant offsets violating H(0)=0,
 *                  autonomous LFO summed into audio path, nonlinear math AST)
 *   - 'UNKNOWN': Graph where static analysis cannot certify linearity (e.g., audioFile autonomous
 *                source or unprovable math expression / unknown dynamic CV)
 *
 * Key M1.3.1-D scientific guarantees:
 *   1. CV & signal-dependency checks run OUTSIDE `switch (node.type)` on EVERY active node.
 *   2. Distinguishes independent control (`lfo`, `knob`) vs audio-derived modulation (`audioIn` -> `param-*` / `modDelay.in-2` => NONLINEAR).
 *   3. Detects affine offsets (`knob` summed into audio path, `math` with constant offset `a + c`) and autonomous sources (`lfo` in audio path, `audioFile`).
 *   4. Uses AST inspection on `math` expressions (NOT crude regex).
 *   5. Empirical probes include a zero-input `H(0)=0` probe and can ONLY falsify (downgrade);
 *      passing finite probes NEVER auto-promotes `UNKNOWN` to `LTI`!
 */

import { compileDspGraph } from '../../compiler';
import { TemporalSemantics } from '../../compiler/contract/temporalSemantics';
import { DspEdge, DspGraph, DspNode } from '../../contract/types';
import { createCausalExecutor } from '../../executor';
import { compileSafeMathExpression, evaluateSafeMathAst, MathExprNode } from '../../math/safeExpression';
import { createDspKernelModule } from '../../runtime/reverbKernel.js';
import { EmpiricalProbeResult, SystemClass, SystemClassification } from '../types';

const { ReverbDspKernel } = createDspKernelModule();

type SignalNature = 'zero' | 'constant' | 'independent_tv' | 'audio_linear' | 'audio_tv' | 'nonlinear' | 'autonomous' | 'unknown';

function getScalar(node: DspNode, key: string, fallback: number): number {
  const p = node.parameters[key];
  return p && p.kind === 'scalar' && Number.isFinite(p.value) ? p.value : fallback;
}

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

/**
 * Forward reachability from `audioIn`: determines which nodes carry a signal that depends
 * (directly or indirectly) on the external audio input.
 */
function findAudioInputDerivedNodes(graph: DspGraph): Set<string> {
  const forwardAdj = new Map<string, string[]>();
  for (const e of graph.edges) {
    const list = forwardAdj.get(e.sourceNodeId) ?? [];
    list.push(e.targetNodeId);
    forwardAdj.set(e.sourceNodeId, list);
  }

  const visited = new Set<string>();
  const queue: string[] = graph.nodes.filter((n) => n.type === 'audioIn').map((n) => n.id);
  for (const id of queue) visited.add(id);

  while (queue.length > 0) {
    const curr = queue.shift()!;
    const nexts = forwardAdj.get(curr) ?? [];
    for (const nxt of nexts) {
      if (!visited.has(nxt)) {
        visited.add(nxt);
        queue.push(nxt);
      }
    }
  }
  return visited;
}

/**
 * Forward reachability from active time-varying sources (`lfo` with rate!=0 & depth!=0,
 * active `chorus`/`phaser`/`tremolo`/`pitchShift`).
 */
function findTimeVaryingDerivedNodes(graph: DspGraph, nodeMap: Map<string, DspNode>): Set<string> {
  const forwardAdj = new Map<string, string[]>();
  for (const e of graph.edges) {
    const list = forwardAdj.get(e.sourceNodeId) ?? [];
    list.push(e.targetNodeId);
    forwardAdj.set(e.sourceNodeId, list);
  }

  const incomingByNode = new Map<string, DspEdge[]>();
  for (const e of graph.edges) {
    const list = incomingByNode.get(e.targetNodeId) ?? [];
    list.push(e);
    incomingByNode.set(e.targetNodeId, list);
  }

  const effectiveScalar = (node: DspNode, key: string, fallback: number): number => {
    let val = getScalar(node, key, fallback);
    const inc = incomingByNode.get(node.id) ?? [];
    for (const edge of inc) {
      if (edge.targetPortId !== `param-${key}`) continue;
      const src = nodeMap.get(edge.sourceNodeId);
      if (src && !src.bypassed && src.type === 'knob') {
        val += getScalar(src, 'value', 0);
      }
    }
    return val;
  };

  const seeds: string[] = [];
  for (const n of graph.nodes) {
    if (n.bypassed) continue;
    if (n.type === 'lfo') {
      const rate = effectiveScalar(n, 'rate', 1);
      const depth = effectiveScalar(n, 'depth', 1);
      if (Math.abs(rate) > 0 && Math.abs(depth) > 0) seeds.push(n.id);
    } else if (n.type === 'chorus') {
      const depth = effectiveScalar(n, 'depth', 3);
      const mix = effectiveScalar(n, 'mix', 0.5);
      const rate = effectiveScalar(n, 'rate', 0.5);
      if (Math.abs(depth) > 0 && Math.abs(mix) > 0 && Math.abs(rate) > 0) seeds.push(n.id);
    } else if (n.type === 'phaser') {
      const depth = effectiveScalar(n, 'depth', 0.8);
      const mix = effectiveScalar(n, 'mix', 0.5);
      if (Math.abs(depth) > 0 && Math.abs(mix) > 0) seeds.push(n.id);
    } else if (n.type === 'tremolo') {
      if (Math.abs(effectiveScalar(n, 'depth', 0.8)) > 0) seeds.push(n.id);
    } else if (n.type === 'pitchShift') {
      const mix = effectiveScalar(n, 'mix', 1);
      const semi = effectiveScalar(n, 'semitones', 12);
      if (Math.abs(mix) > 0 && Math.abs(semi) > 0) seeds.push(n.id);
    } else if (n.type === 'modAllpass') {
      const rate = effectiveScalar(n, 'modRateHz', 0.55);
      const depth = effectiveScalar(n, 'modDepthMs', 0.65);
      if (Math.abs(rate) > 0 && Math.abs(depth) > 0) seeds.push(n.id);
    } else if (n.type === 'stereoFdn') {
      const modEn = effectiveScalar(n, 'modulationEnabled', 0);
      const modMode = effectiveScalar(n, 'modulationMode', 0);
      const modDepth = effectiveScalar(n, 'modDepthMs', 0);
      const perLine = n.parameters.perLineDepthMs;
      const anyPerLineDepth =
        perLine && perLine.kind === 'number_array' && perLine.value.some((v) => Number.isFinite(v) && Math.abs(v) > 0);
      if (modEn >= 0.5 && Math.round(modMode) > 0 && (Math.abs(modDepth) > 0 || anyPerLineDepth)) {
        seeds.push(n.id);
      }
    }
  }

  const visited = new Set<string>(seeds);
  const queue = [...seeds];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    const nexts = forwardAdj.get(curr) ?? [];
    for (const nxt of nexts) {
      const targetNode = nodeMap.get(nxt);
      if (targetNode && !visited.has(nxt)) {
        visited.add(nxt);
        queue.push(nxt);
      }
    }
  }
  return visited;
}

function isAudioSignalPort(nodeType: DspNode['type'], portId: string): boolean {
  if (portId.startsWith('param-')) return false;
  if ((nodeType === 'modDelay' || nodeType === 'modAllpass') && portId === 'in-2') return false;
  return true;
}

function isModulationControlPort(nodeType: DspNode['type'], portId: string): boolean {
  if (portId.startsWith('param-')) return true;
  if ((nodeType === 'modDelay' || nodeType === 'modAllpass') && portId === 'in-2') return true;
  return false;
}

interface MathAstClassification {
  kind: 'linear' | 'ltv' | 'affine' | 'nonlinear' | 'unknown';
  detail: string;
}

/**
 * Classifies a `math` node expression AST given the nature of each of its 4 inputs (a, b, c, d).
 */
function classifyMathAstConservatively(
  rawExpr: string,
  inputKinds: [SignalNature, SignalNature, SignalNature, SignalNature],
): MathAstClassification {
  const compiled = compileSafeMathExpression(rawExpr);
  if (compiled.ok === false) {
    return { kind: 'unknown', detail: `unparseable expression (${compiled.error})` };
  }
  const ast = compiled.ast;

  // Check zero-input value when all audio inputs are 0 and constant inputs take sample values
  const zeroEval = evaluateSafeMathAst(ast, 0, 0, 0, 0);
  const hasAnyConstantInput = inputKinds.some((k) => k === 'constant');
  const hasAnyTvInput = inputKinds.some((k) => k === 'independent_tv' || k === 'audio_tv');

  // Inspect AST symbolically: track each subexpression as { isConstant, isLinearInAudio, isTv, isNonlinear, isUnknown, hasConstOffset }
  interface ExprTrait {
    dependsOnAudio: boolean;
    dependsOnTv: boolean;
    isAffineConst: boolean; // non-zero constant term independent of audio
    isNonlinear: boolean;
    isUnknown: boolean;
  }

  const visit = (node: MathExprNode): ExprTrait => {
    if (node.type === 'num') {
      return {
        dependsOnAudio: false,
        dependsOnTv: false,
        isAffineConst: Math.abs(node.value) > 1e-12,
        isNonlinear: false,
        isUnknown: false,
      };
    }
    if (node.type === 'var') {
      const k = inputKinds[node.index];
      if (k === 'zero') {
        return { dependsOnAudio: false, dependsOnTv: false, isAffineConst: false, isNonlinear: false, isUnknown: false };
      }
      if (k === 'constant') {
        return { dependsOnAudio: false, dependsOnTv: false, isAffineConst: true, isNonlinear: false, isUnknown: false };
      }
      if (k === 'independent_tv') {
        return { dependsOnAudio: false, dependsOnTv: true, isAffineConst: false, isNonlinear: false, isUnknown: false };
      }
      if (k === 'audio_linear') {
        return { dependsOnAudio: true, dependsOnTv: false, isAffineConst: false, isNonlinear: false, isUnknown: false };
      }
      if (k === 'audio_tv') {
        return { dependsOnAudio: true, dependsOnTv: true, isAffineConst: false, isNonlinear: false, isUnknown: false };
      }
      if (k === 'nonlinear' || k === 'autonomous') {
        return { dependsOnAudio: true, dependsOnTv: false, isAffineConst: false, isNonlinear: true, isUnknown: false };
      }
      return { dependsOnAudio: false, dependsOnTv: false, isAffineConst: false, isNonlinear: false, isUnknown: true };
    }
    if (node.type === 'unary') {
      const a = visit(node.arg);
      if (node.op === '!') {
        if (a.dependsOnAudio) {
          return { dependsOnAudio: true, dependsOnTv: a.dependsOnTv, isAffineConst: false, isNonlinear: true, isUnknown: false };
        }
        return { dependsOnAudio: false, dependsOnTv: a.dependsOnTv, isAffineConst: true, isNonlinear: false, isUnknown: a.isUnknown };
      }
      return a;
    }
    if (node.type === 'binary') {
      const l = visit(node.left);
      const r = visit(node.right);
      const isNonlinear = l.isNonlinear || r.isNonlinear;
      const isUnknown = l.isUnknown || r.isUnknown;
      const dependsOnAudio = l.dependsOnAudio || r.dependsOnAudio;
      const dependsOnTv = l.dependsOnTv || r.dependsOnTv;

      if (node.op === '+' || node.op === '-') {
        return {
          dependsOnAudio,
          dependsOnTv,
          isAffineConst: l.isAffineConst || r.isAffineConst,
          isNonlinear,
          isUnknown,
        };
      }
      if (node.op === '*') {
        // Product of two audio-dependent expressions -> nonlinear (e.g., a*b, a*a)!
        if (l.dependsOnAudio && r.dependsOnAudio) {
          return { dependsOnAudio: true, dependsOnTv, isAffineConst: false, isNonlinear: true, isUnknown };
        }
        // Audio * constant or Audio * independent_tv -> linear (or LTV if tv)
        return {
          dependsOnAudio,
          dependsOnTv,
          isAffineConst: !dependsOnAudio && !dependsOnTv && (l.isAffineConst && r.isAffineConst),
          isNonlinear,
          isUnknown,
        };
      }
      if (node.op === '/') {
        // Dividing BY an audio-dependent signal is nonlinear; dividing by constant is linear
        if (r.dependsOnAudio) {
          return { dependsOnAudio: true, dependsOnTv, isAffineConst: false, isNonlinear: true, isUnknown };
        }
        return {
          dependsOnAudio: l.dependsOnAudio,
          dependsOnTv,
          isAffineConst: !l.dependsOnAudio && l.isAffineConst,
          isNonlinear,
          isUnknown: isUnknown || r.dependsOnTv, // time-varying denominator could cross zero
        };
      }
      // ^, %, comparisons are nonlinear whenever applied to audio
      if (dependsOnAudio) {
        return { dependsOnAudio: true, dependsOnTv, isAffineConst: false, isNonlinear: true, isUnknown };
      }
      return { dependsOnAudio: false, dependsOnTv, isAffineConst: true, isNonlinear: isNonlinear, isUnknown };
    }
    if (node.type === 'ternary') {
      const c = visit(node.cond);
      const t = visit(node.thenExpr);
      const e = visit(node.elseExpr);
      if (c.dependsOnAudio) {
        return { dependsOnAudio: true, dependsOnTv: c.dependsOnTv || t.dependsOnTv || e.dependsOnTv, isAffineConst: false, isNonlinear: true, isUnknown: false };
      }
      return {
        dependsOnAudio: t.dependsOnAudio || e.dependsOnAudio,
        dependsOnTv: c.dependsOnTv || t.dependsOnTv || e.dependsOnTv,
        isAffineConst: t.isAffineConst || e.isAffineConst,
        isNonlinear: t.isNonlinear || e.isNonlinear,
        isUnknown: true,
      };
    }
    if (node.type === 'call') {
      const argTraits = node.args.map(visit);
      const anyAudio = argTraits.some((a) => a.dependsOnAudio);
      const anyTv = argTraits.some((a) => a.dependsOnTv);
      if (anyAudio) {
        return { dependsOnAudio: true, dependsOnTv: anyTv, isAffineConst: false, isNonlinear: true, isUnknown: false };
      }
      return { dependsOnAudio: false, dependsOnTv: anyTv, isAffineConst: true, isNonlinear: false, isUnknown: false };
    }
    return { dependsOnAudio: false, dependsOnTv: false, isAffineConst: false, isNonlinear: false, isUnknown: true };
  };

  const root = visit(ast);
  if (root.isNonlinear) {
    return { kind: 'nonlinear', detail: `nonlinear operation on audio signal in "${rawExpr}"` };
  }
  if (Math.abs(zeroEval) > 1e-12 || (root.isAffineConst && !hasAnyConstantInput)) {
    return { kind: 'affine', detail: `affine constant offset (f(0)=${zeroEval.toFixed(4)}) in "${rawExpr}" violates H(0)=0` };
  }
  if (root.isAffineConst && hasAnyConstantInput) {
    return { kind: 'affine', detail: `affine constant input offset in "${rawExpr}" violates H(0)=0` };
  }
  if (root.isUnknown) {
    return { kind: 'unknown', detail: `expression "${rawExpr}" cannot be statically proven LTI` };
  }
  if (root.dependsOnTv || hasAnyTvInput) {
    // If an independent TV signal is added directly to audio (autonomous) vs multiplying audio (LTV)
    if (!root.dependsOnAudio && root.dependsOnTv) {
      return { kind: 'nonlinear', detail: `autonomous time-varying source in "${rawExpr}" violates H(0)=0` };
    }
    return { kind: 'ltv', detail: `linear time-varying modulation in "${rawExpr}"` };
  }
  return { kind: 'linear', detail: `pure linear combination in "${rawExpr}"` };
}

export function classifyDspSystemStatic(graph: DspGraph): SystemClassification {
  const upstream = findAudioOutUpstreamNodes(graph);
  const nodeMap = new Map<string, DspNode>();
  for (const n of graph.nodes) nodeMap.set(n.id, n);

  const audioDerived = findAudioInputDerivedNodes(graph);
  const tvDerived = findTimeVaryingDerivedNodes(graph, nodeMap);

  const incomingByNode = new Map<string, DspEdge[]>();
  for (const e of graph.edges) {
    const list = incomingByNode.get(e.targetNodeId) ?? [];
    list.push(e);
    incomingByNode.set(e.targetNodeId, list);
  }

  const activeNonLinearNodes: string[] = [];
  const activeTimeVaryingNodes: string[] = [];
  const activeAffineNodes: string[] = [];
  const activeAutonomousNodes: string[] = [];
  const audioDerivedCvNodes: string[] = [];
  const unknownNodes: string[] = [];
  const bypassedOrDisconnectedIgnored: string[] = [];
  const reasons: string[] = [];
  let limiterEffectiveActive = false;

  const classifySourceNature = (src: DspNode): SignalNature => {
    if (src.bypassed) {
      return audioDerived.has(src.id) ? 'audio_linear' : 'zero';
    }
    if (src.type === 'knob') {
      const val = getScalar(src, 'value', 0);
      return Math.abs(val) > 1e-12 ? 'constant' : 'zero';
    }
    if (src.type === 'lfo') {
      const rate = getScalar(src, 'rate', 1);
      const depth = getScalar(src, 'depth', 1);
      if (Math.abs(rate) === 0 || Math.abs(depth) === 0) {
        return 'zero';
      }
      return 'independent_tv';
    }
    if (src.type === 'audioFile') return 'autonomous';
    if (src.type === 'envelope') return audioDerived.has(src.id) ? 'nonlinear' : 'zero';
    if (src.type === 'clamp') return audioDerived.has(src.id) ? 'nonlinear' : 'zero';
    if (audioDerived.has(src.id)) {
      return tvDerived.has(src.id) ? 'audio_tv' : 'audio_linear';
    }
    if (tvDerived.has(src.id)) return 'independent_tv';
    return 'unknown';
  };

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
        node.type === 'modAllpass' ||
        node.type === 'envelope' ||
        node.type === 'math' ||
        node.type === 'audioFile' ||
        node.type === 'knob'
      ) {
        bypassedOrDisconnectedIgnored.push(
          `${node.id} (${node.type}: ${node.bypassed ? 'bypassed' : 'disconnected from audioOut'})`,
        );
      }
      continue;
    }

    const incoming = incomingByNode.get(node.id) ?? [];

    // ------------------------------------------------------------------
    // 1. UNIVERSAL CV & AUDIO-PATH DEPENDENCY CHECK (OUTSIDE switch!)
    //    Applies to EVERY active node type (including audioOut, clamp,
    //    lfo, chorus, phaser, tremolo, pitchShift, modDelay, math, etc.)
    // ------------------------------------------------------------------
    for (const edge of incoming) {
      const src = nodeMap.get(edge.sourceNodeId);
      if (!src) continue;
      const srcNature = classifySourceNature(src);

      if (isModulationControlPort(node.type, edge.targetPortId)) {
        // Modulation/parameter CV port (param-* or modDelay.in-2)
        if (srcNature === 'zero' || srcNature === 'constant') {
          // Static scalar CV (e.g. knob -> param-*) shifts parameter statically -> still LTI
          continue;
        }
        if (
          audioDerived.has(src.id) ||
          srcNature === 'audio_linear' ||
          srcNature === 'audio_tv' ||
          srcNature === 'nonlinear'
        ) {
          const entry = `${node.id}.${edge.targetPortId} <- ${src.id} (${src.type})`;
          audioDerivedCvNodes.push(entry);
          activeNonLinearNodes.push(`${node.id} (audio-derived modulation on ${edge.targetPortId} from ${src.id})`);
          reasons.push(
            `Node '${node.id}' port '${edge.targetPortId}' is modulated by audio-derived signal from '${src.id}' (${src.type}), creating signal-dependent nonlinearity (NONLINEAR).`,
          );
        } else if (srcNature === 'independent_tv') {
          activeTimeVaryingNodes.push(`${node.id} (independent TV modulation on ${edge.targetPortId} from ${src.id})`);
          reasons.push(
            `Node '${node.id}' port '${edge.targetPortId}' receives independent time-varying modulation from '${src.id}' (LTV).`,
          );
        } else if (srcNature === 'autonomous') {
          activeAutonomousNodes.push(`${src.id} (autonomous CV into ${node.id}.${edge.targetPortId})`);
          unknownNodes.push(`${node.id} (autonomous CV from ${src.id})`);
          reasons.push(
            `Node '${node.id}' port '${edge.targetPortId}' receives autonomous external signal from '${src.id}' (UNKNOWN).`,
          );
        } else {
          unknownNodes.push(`${node.id} (unclassified CV on ${edge.targetPortId} from ${src.id}:${src.type})`);
          reasons.push(
            `Node '${node.id}' port '${edge.targetPortId}' receives dynamic CV from '${src.id}' (${src.type}); cannot certify LTI (UNKNOWN).`,
          );
        }
      } else if (isAudioSignalPort(node.type, edge.targetPortId) && node.type !== 'math') {
        // Direct audio-path injection of non-zero constant (knob) or autonomous LFO violates H(0) = 0!
        if (src.type === 'knob' && !src.bypassed) {
          const val = getScalar(src, 'value', 0);
          if (Math.abs(val) > 1e-12) {
            activeAffineNodes.push(`${src.id} (knob=${val} -> ${node.id}.${edge.targetPortId})`);
            activeNonLinearNodes.push(`${src.id} (affine DC offset into audio path)`);
            reasons.push(
              `Active knob '${src.id}' (value=${val}) is summed into audio port '${node.id}.${edge.targetPortId}', producing an affine offset that violates H(0)=0 (NONLINEAR).`,
            );
          }
        } else if (src.type === 'lfo' && !src.bypassed) {
          const depth = getScalar(src, 'depth', 1);
          if (Math.abs(depth) > 0) {
            activeAutonomousNodes.push(`${src.id} (lfo injected into audio port ${node.id}.${edge.targetPortId})`);
            activeNonLinearNodes.push(`${src.id} (autonomous LFO oscillator in audio path)`);
            reasons.push(
              `Active LFO '${src.id}' is routed directly into audio port '${node.id}.${edge.targetPortId}', acting as an autonomous source that violates H(0)=0 (NONLINEAR).`,
            );
          }
        }
      }
    }

    // ------------------------------------------------------------------
    // 2. NODE-INTRINSIC OPERATOR CLASSIFICATION
    // ------------------------------------------------------------------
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
      case 'audioFile': {
        activeAutonomousNodes.push(`${node.id} (audioFile external playback source)`);
        unknownNodes.push(`${node.id} (audioFile autonomous source)`);
        reasons.push(
          `Active audioFile node '${node.id}' is an autonomous external source whose output is independent of audioIn (cannot certify LTI; UNKNOWN).`,
        );
        break;
      }
      case 'clamp': {
        // All clamp modes (0=hard clip, 1=soft tanh, 2=atan, or any clamped/rounded mode value) are nonlinear.
        const mode = getScalar(node, 'mode', 1);
        const drive = getScalar(node, 'drive', 1);
        const threshold = getScalar(node, 'threshold', 1);
        activeNonLinearNodes.push(`${node.id} (clamp mode=${mode}, drive=${drive}, thresh=${threshold})`);
        reasons.push(
          `Active '${node.id}' (clamp mode ${mode}) introduces amplitude-dependent waveshaping/saturation (NONLINEAR).`,
        );
        break;
      }
      case 'envelope': {
        activeNonLinearNodes.push(`${node.id} (envelope follower)`);
        reasons.push(`Active '${node.id}' (envelope follower) is amplitude-dependent (NONLINEAR).`);
        break;
      }
      case 'lfo': {
        let rate = getScalar(node, 'rate', 1);
        let depth = getScalar(node, 'depth', 1);
        for (const edge of incoming) {
          const src = nodeMap.get(edge.sourceNodeId);
          if (!src || src.bypassed || src.type !== 'knob') continue;
          if (edge.targetPortId === 'param-rate') rate += getScalar(src, 'value', 0);
          if (edge.targetPortId === 'param-depth') depth += getScalar(src, 'value', 0);
        }
        if (Math.abs(rate) > 0 && Math.abs(depth) > 0) {
          activeTimeVaryingNodes.push(`${node.id} (lfo rate=${rate}Hz, depth=${depth})`);
          reasons.push(`Active '${node.id}' injects time-varying modulation (LTV).`);
        }
        break;
      }
      case 'chorus': {
        let depth = getScalar(node, 'depth', 3);
        let mix = getScalar(node, 'mix', 0.5);
        let rate = getScalar(node, 'rate', 0.5);
        for (const edge of incoming) {
          const src = nodeMap.get(edge.sourceNodeId);
          if (!src || src.bypassed || src.type !== 'knob') continue;
          if (edge.targetPortId === 'param-depth') depth += getScalar(src, 'value', 0);
          if (edge.targetPortId === 'param-mix') mix += getScalar(src, 'value', 0);
          if (edge.targetPortId === 'param-rate') rate += getScalar(src, 'value', 0);
        }
        if (Math.abs(depth) > 0 && Math.abs(mix) > 0) {
          activeTimeVaryingNodes.push(`${node.id} (chorus rate=${rate}Hz, depth=${depth}ms, mix=${mix})`);
          reasons.push(`Active '${node.id}' (chorus) modulates delay lines over time (LTV).`);
        }
        break;
      }
      case 'phaser': {
        let depth = getScalar(node, 'depth', 0.8);
        let mix = getScalar(node, 'mix', 0.5);
        for (const edge of incoming) {
          const src = nodeMap.get(edge.sourceNodeId);
          if (!src || src.bypassed || src.type !== 'knob') continue;
          if (edge.targetPortId === 'param-depth') depth += getScalar(src, 'value', 0);
          if (edge.targetPortId === 'param-mix') mix += getScalar(src, 'value', 0);
        }
        if (Math.abs(depth) > 0 && Math.abs(mix) > 0) {
          activeTimeVaryingNodes.push(`${node.id} (phaser)`);
          reasons.push(`Active '${node.id}' (phaser) sweeps all-pass frequencies over time (LTV).`);
        }
        break;
      }
      case 'tremolo': {
        let depth = getScalar(node, 'depth', 0.8);
        for (const edge of incoming) {
          const src = nodeMap.get(edge.sourceNodeId);
          if (!src || src.bypassed || src.type !== 'knob') continue;
          if (edge.targetPortId === 'param-depth') depth += getScalar(src, 'value', 0);
        }
        if (Math.abs(depth) > 0) {
          activeTimeVaryingNodes.push(`${node.id} (tremolo)`);
          reasons.push(`Active '${node.id}' (tremolo) modulates amplitude over time (LTV).`);
        }
        break;
      }
      case 'pitchShift': {
        let mix = getScalar(node, 'mix', 1);
        let semi = getScalar(node, 'semitones', 12);
        for (const edge of incoming) {
          const src = nodeMap.get(edge.sourceNodeId);
          if (!src || src.bypassed || src.type !== 'knob') continue;
          if (edge.targetPortId === 'param-mix') mix += getScalar(src, 'value', 0);
          if (edge.targetPortId === 'param-semitones') semi += getScalar(src, 'value', 0);
        }
        // Unison (effective semitones === 0) or dry (effective mix === 0) without dynamic CV is LTI;
        // any non-zero shift with non-zero mix uses time-varying dual read-head resampling (LTV).
        if (Math.abs(mix) > 0 && Math.abs(semi) > 0) {
          activeTimeVaryingNodes.push(`${node.id} (pitchShift ${semi} st)`);
          reasons.push(`Active '${node.id}' (pitchShift) uses time-varying dual read-head resampling (LTV).`);
        }
        break;
      }
      case 'math': {
        const p = node.parameters.expression ?? node.parameters.expr;
        const expr = p && p.kind === 'expression' ? p.value : 'a + b';
        const portNames = ['in-1', 'in-2', 'in-3', 'in-4'] as const;
        const inputKinds: [SignalNature, SignalNature, SignalNature, SignalNature] = ['zero', 'zero', 'zero', 'zero'];
        for (let idx = 0; idx < 4; idx++) {
          const portEdges = incoming.filter((e) => e.targetPortId === portNames[idx]);
          if (portEdges.length === 0) {
            inputKinds[idx] = 'zero';
            continue;
          }
          // Combine natures conservatively if multiple edges sum into one math input
          let combined: SignalNature = 'zero';
          for (const pe of portEdges) {
            const src = nodeMap.get(pe.sourceNodeId);
            if (!src) continue;
            const nat = classifySourceNature(src);
            if (nat === 'nonlinear' || nat === 'autonomous') combined = nat;
            else if (nat === 'unknown' && combined !== 'nonlinear') combined = 'unknown';
            else if (nat === 'audio_tv' && combined !== 'nonlinear' && combined !== 'unknown') combined = 'audio_tv';
            else if (nat === 'audio_linear' && (combined === 'zero' || combined === 'constant')) combined = 'audio_linear';
            else if (nat === 'independent_tv' && combined === 'zero') combined = 'independent_tv';
            else if (nat === 'constant' && combined === 'zero') combined = 'constant';
          }
          inputKinds[idx] = combined;
        }

        const res = classifyMathAstConservatively(expr, inputKinds);
        if (res.kind === 'nonlinear') {
          activeNonLinearNodes.push(`${node.id} (math: ${expr})`);
          reasons.push(`Active math node '${node.id}': ${res.detail} (NONLINEAR).`);
        } else if (res.kind === 'affine') {
          activeAffineNodes.push(`${node.id} (math affine: ${expr})`);
          activeNonLinearNodes.push(`${node.id} (math affine offset: ${expr})`);
          reasons.push(`Active math node '${node.id}': ${res.detail} (NONLINEAR / affine).`);
        } else if (res.kind === 'ltv') {
          activeTimeVaryingNodes.push(`${node.id} (math LTV: ${expr})`);
          reasons.push(`Active math node '${node.id}': ${res.detail} (LTV).`);
        } else if (res.kind === 'unknown') {
          unknownNodes.push(`${node.id} (math: ${expr})`);
          reasons.push(`Active math node '${node.id}': ${res.detail} (UNKNOWN).`);
        }
        break;
      }
      case 'modAllpass': {
        let rate = getScalar(node, 'modRateHz', 0.55);
        let depth = getScalar(node, 'modDepthMs', 0.65);
        for (const edge of incoming) {
          const src = nodeMap.get(edge.sourceNodeId);
          if (!src || src.bypassed || src.type !== 'knob') continue;
          if (edge.targetPortId === 'param-modRateHz') rate += getScalar(src, 'value', 0);
          if (edge.targetPortId === 'param-modDepthMs') depth += getScalar(src, 'value', 0);
        }
        if (Math.abs(rate) > 0 && Math.abs(depth) > 0) {
          activeTimeVaryingNodes.push(`${node.id} (modAllpass rate=${rate}Hz, depth=${depth}ms)`);
          reasons.push(`Active '${node.id}' (modAllpass) modulates all-pass delay over time (LTV).`);
        }
        break;
      }
      case 'audioIn':
      case 'delay':
      case 'modDelay':
      case 'allpass':
      case 'diffuserBank':
      case 'nestedAllpass':
      case 'stereoRotate':
      case 'comb':
      case 'lpf':
      case 'hpf':
      case 'damping':
      case 'biquad':
      case 'mixer':
      case 'panner':
      case 'stereoWidth':
      case 'multitap':
      case 'fdn4':
      case 'fdn8':
      case 'stereoFdn': {
        const modEn = getScalar(node, 'modulationEnabled', 0);
        const modMode = Math.round(getScalar(node, 'modulationMode', 0));
        let modDepth = getScalar(node, 'modDepthMs', 0);
        for (const edge of incoming) {
          const src = nodeMap.get(edge.sourceNodeId);
          if (!src || src.bypassed || src.type !== 'knob') continue;
          if (edge.targetPortId === 'param-modDepthMs') modDepth += getScalar(src, 'value', 0);
        }
        const perLine = node.parameters.perLineDepthMs;
        const anyPerLineDepth =
          perLine &&
          perLine.kind === 'number_array' &&
          perLine.value.some((v) => Number.isFinite(v) && Math.abs(v) > 0);
        if (modEn >= 0.5 && modMode > 0 && (Math.abs(modDepth) > 0 || anyPerLineDepth)) {
          activeTimeVaryingNodes.push(
            `${node.id} (stereoFdn internal modulation mode=${modMode}, depth=${modDepth.toFixed(3)}ms)`,
          );
          reasons.push(
            `Active '${node.id}' (stereoFdn) modulates internal FDN delay lines over time (LTV).`,
          );
        }
        break;
      }
      case 'knob':
      case 'oscilloscope':
      case 'spectrum':
      case 'latency':
        // Known static linear operators (universal CV & audio-path checks above already handle modulation/DC injection)
        break;
      default:
        unknownNodes.push(`${node.id} (unrecognized node type '${String(node.type)}')`);
        reasons.push(
          `Active node '${node.id}' has unrecognized type '${String(node.type)}'; linearity and time-invariance cannot be certified (UNKNOWN).`,
        );
        break;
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
    reasons.push('All active nodes on paths to audioOut are static linear homogeneous operators (LTI).');
  }

  const hasAffineOffset = activeAffineNodes.length > 0;
  const hasAutonomousSources = activeAutonomousNodes.length > 0;

  const interpretationWarnings: string[] = [];
  if (staticClassification === 'NONLINEAR') {
    interpretationWarnings.push(
      hasAffineOffset
        ? 'System has an affine constant offset or autonomous source violating H(0)=0 (NONLINEAR): superposition and amplitude scaling do not hold.'
        : 'System is NONLINEAR: impulse response and frequency spectrum depend on excitation amplitude and waveform. Test at multiple amplitudes and interpret decay/spectrum as excitation-specific.',
    );
  } else if (staticClassification === 'LTV') {
    interpretationWarnings.push(
      'System is LINEAR TIME-VARYING (LTV): impulse response depends on initial modulation/LFO/pitch-shifter phase. Frequency plot represents the response spectrum of this excitation rather than a stationary transfer function.',
    );
  } else if (staticClassification === 'UNKNOWN') {
    interpretationWarnings.push(
      'System linearity/time-invariance could not be statically certified (UNKNOWN). Empirical probes can falsify LTI/LTV, but finite probes never prove universal LTI.',
    );
  }

  return {
    classification: staticClassification,
    staticClassification,
    isLinear:
      staticClassification === 'LTI' || staticClassification === 'LTV'
        ? true
        : staticClassification === 'NONLINEAR'
          ? false
          : null,
    isTimeInvariant: staticClassification === 'LTI' ? true : staticClassification === 'LTV' ? false : null,
    hasAffineOffset,
    hasAutonomousSources,
    reasons: Array.from(new Set(reasons)),
    activeNonLinearNodes: Array.from(new Set(activeNonLinearNodes)),
    activeTimeVaryingNodes: Array.from(new Set(activeTimeVaryingNodes)),
    activeAffineNodes: Array.from(new Set(activeAffineNodes)),
    activeAutonomousNodes: Array.from(new Set(activeAutonomousNodes)),
    audioDerivedCvNodes: Array.from(new Set(audioDerivedCvNodes)),
    unknownNodes: Array.from(new Set(unknownNodes)),
    bypassedOrDisconnectedIgnored: Array.from(new Set(bypassedOrDisconnectedIgnored)),
    limiterEffectiveActive,
    interpretationWarnings,
  };
}

/**
 * Runs empirical falsification probes directly on the normalized DspGraph:
 *   - Zero-input probe: H(0) == 0 (catches affine offsets and autonomous oscillators!)
 *   - Repeatability: two fresh renders produce identical output
 *   - Homogeneity: f(0.25 * x) vs 0.25 * f(x)
 *   - Additivity: f(x1 + x2) vs f(x1) + f(x2)
 *   - Time-shift invariance: f(shift(x, k)) vs shift(f(x), k)
 *
 * IMPORTANT: Finite empirical probes can FALSIFY LTI/LTV, but passing them
 * does NOT constitute a mathematical proof of universal LTI.
 */
export function runEmpiricalSystemProbes(
  graph: DspGraph,
  sampleRate: number,
  probeDurationSec = 0.25,
  temporalSemantics: TemporalSemantics = 'legacy_jacobi_1sample',
): EmpiricalProbeResult {
  const n = Math.max(512, Math.min(24000, Math.round(sampleRate * probeDurationSec)));

  const compiledCausal =
    temporalSemantics === 'causal_topological_v1'
      ? compileDspGraph(graph, { sampleRate, memoryProfile: 'flexible' })
      : null;

  const runSignal = (inL: Float32Array, inR: Float32Array): { outL: Float32Array; outR: Float32Array } => {
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    const bs = 256;
    if (temporalSemantics === 'causal_topological_v1' && compiledCausal?.ok && compiledCausal.ir) {
      const exec = createCausalExecutor();
      const prep = exec.prepare(compiledCausal.ir, {
        telemetryMode: 'offline',
        enableParamSmoothing: false,
      });
      if (!prep.ok) {
        throw new Error(`Causal probe preparation failed: ${prep.diagnostics.map((d) => d.message).join('; ')}`);
      }
      for (let off = 0; off < n; off += bs) {
        const cnt = Math.min(bs, n - off);
        exec.processBlock(
          inL.subarray(off, off + cnt),
          inR.subarray(off, off + cnt),
          outL.subarray(off, off + cnt),
          outR.subarray(off, off + cnt),
          cnt,
        );
      }
      return { outL, outR };
    }

    const kernel = new ReverbDspKernel({ sampleRate, enableParamSmoothing: false });
    kernel.setGraph(graph, sampleRate, { resetState: true });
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

  const zeros = new Float32Array(n);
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

  const rZero = runSignal(zeros, zeros);
  const r1a = runSignal(x1, x1);
  const r1b = runSignal(x1, x1);
  const rScaled = runSignal(xScaled, xScaled);
  const r2 = runSignal(x2, x2);
  const rSum = runSignal(xSum, xSum);
  const rShift = runSignal(xShifted, xShifted);

  let zeroInputMaxAbs = 0;
  let repMaxDiff = 0;
  let refPeak = 1e-12;
  let homErr = 0;
  let addErr = 0;
  let shiftErr = 0;

  for (let i = 0; i < n; i++) {
    const zAbs = Math.max(Math.abs(rZero.outL[i]), Math.abs(rZero.outR[i]));
    if (zAbs > zeroInputMaxAbs) zeroInputMaxAbs = zAbs;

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
  const zeroInputPassed = zeroInputMaxAbs <= 1e-6;
  const homogeneityPassed = homRel <= 1e-4;
  const additivityPassed = addRel <= 1e-4;
  const timeShiftPassed = shiftRel <= 1e-4;

  const falsifiedLinearity = !zeroInputPassed || !homogeneityPassed || !additivityPassed;
  const falsifiedTimeInvariance = !timeShiftPassed;
  const falsifiedLti = falsifiedLinearity || falsifiedTimeInvariance;

  let inferredClass: SystemClass;
  if (falsifiedLinearity) {
    inferredClass = 'NONLINEAR';
  } else if (falsifiedTimeInvariance) {
    inferredClass = 'LTV';
  } else {
    inferredClass = 'LTI';
  }

  const notes: string[] = [
    `Empirical falsification probes (${probeDurationSec}s @ ${sampleRate}Hz): H(0)max=${zeroInputMaxAbs.toExponential(2)}, repeatability=${repMaxDiff.toExponential(2)}, homogeneityRel=${homRel.toExponential(2)}, additivityRel=${addRel.toExponential(2)}, timeShiftRel=${shiftRel.toExponential(2)}.`,
  ];
  if (!zeroInputPassed) {
    notes.push('Zero-input probe failed (H(0) != 0): indicates affine constant offset or autonomous internal source.');
  }
  if (!falsifiedLti) {
    notes.push('No LTI counterexample found in finite probe window (note: empirical probes falsify, they do not prove universal LTI).');
  }

  return {
    ran: true,
    repeatabilityMaxDiff: repMaxDiff,
    isDeterministic,
    zeroInputMaxAbs,
    zeroInputPassed,
    homogeneityMaxRelError: homRel,
    homogeneityPassed,
    additivityMaxRelError: addRel,
    additivityPassed,
    amplitudeSensitivityDiff: homRel,
    timeShiftMaxRelError: shiftRel,
    timeShiftPassed,
    inferredClass,
    falsifiedLti,
    falsifiedLinearity,
    falsifiedTimeInvariance,
    notes,
  };
}

export function classifyDspSystem(
  graph: DspGraph,
  sampleRate: number,
  runEmpiricalProbes = false,
  temporalSemantics: TemporalSemantics = 'legacy_jacobi_1sample',
): SystemClassification {
  const base = classifyDspSystemStatic(graph);
  if (!runEmpiricalProbes) return base;

  const probes = runEmpiricalSystemProbes(graph, sampleRate, 0.25, temporalSemantics);
  const warnings = [...base.interpretationWarnings];

  // CONSERVATIVE MERGE (M1.3.1-D):
  // Empirical probes may ONLY falsify/downgrade (LTI -> LTV/NONLINEAR, LTV -> NONLINEAR, UNKNOWN -> LTV/NONLINEAR).
  // NEVER auto-promote UNKNOWN -> LTI simply because finite probes found no counterexample!
  let merged: SystemClass = base.staticClassification;
  if (probes.falsifiedLinearity) {
    merged = 'NONLINEAR';
  } else if (probes.falsifiedTimeInvariance && (merged === 'LTI' || merged === 'UNKNOWN')) {
    merged = 'LTV';
  }

  if (merged !== base.staticClassification) {
    warnings.push(
      `Empirical falsification probes refined classification from ${base.staticClassification} to ${merged}.`,
    );
  } else if (base.staticClassification === 'UNKNOWN' && !probes.falsifiedLti) {
    warnings.push(
      'Empirical probes did not detect nonlinearity or time-variance on tested stimuli, but classification remains UNKNOWN because finite probes cannot prove universal LTI.',
    );
  }

  return {
    ...base,
    classification: merged,
    hasAffineOffset: base.hasAffineOffset || !probes.zeroInputPassed,
    isLinear: merged === 'LTI' || merged === 'LTV' ? true : merged === 'NONLINEAR' ? false : null,
    isTimeInvariant: merged === 'LTI' ? true : merged === 'LTV' ? false : null,
    interpretationWarnings: warnings,
    empiricalProbes: probes,
  };
}

/**
 * Centralized Port Resolution & Handle Canonicalization — M1.1
 *
 * Resolves all UI handle formats (in, in-1..in-8, out, out-1..out-8, param-*,
 * and legacy in-both/out-both) against PRIMITIVE_SPECS with explicit diagnostics.
 */

import { PRIMITIVE_SPECS } from './primitives';
import { DspNodeType, DspPort, PortDirection } from './types';

export interface ResolvedPortResult {
  port: DspPort | null;
  canonicalId: string | null;
  migratedFrom?: string;
  reason?: string;
}

export function getPortsForNode(type: DspNodeType, direction: PortDirection): DspPort[] {
  const spec = PRIMITIVE_SPECS[type];
  return direction === 'in' ? spec.inputs : spec.outputs;
}

export function resolvePort(
  nodeType: DspNodeType,
  direction: PortDirection,
  rawHandle: string | null | undefined,
): ResolvedPortResult {
  const ports = getPortsForNode(nodeType, direction);
  const nonParamPorts = ports.filter((p) => p.kind !== 'param');

  if (ports.length === 0) {
    return {
      port: null,
      canonicalId: null,
      reason: `Node type '${nodeType}' has no ${direction === 'in' ? 'input' : 'output'} ports.`,
    };
  }

  // Handle omitted/empty handle -> default to first non-param port
  if (rawHandle === undefined || rawHandle === null || rawHandle === '') {
    const first = nonParamPorts[0] || ports[0];
    return {
      port: first,
      canonicalId: first.id,
      migratedFrom: rawHandle === '' ? '' : undefined,
    };
  }

  // Exact match
  const exact = ports.find((p) => p.id === rawHandle);
  if (exact) {
    return { port: exact, canonicalId: exact.id };
  }

  // Legacy handle forms: 'in-both', 'out-both', 'in-l', 'in-r', 'out-l', 'out-r'
  if (direction === 'out' && (rawHandle === 'out-both' || rawHandle === 'out-l' || rawHandle === 'out-r')) {
    const first = nonParamPorts[0];
    if (first) {
      return {
        port: first,
        canonicalId: first.id,
        migratedFrom: rawHandle,
        reason: `Legacy output handle '${rawHandle}' migrated to '${first.id}'.`,
      };
    }
  }
  if (direction === 'in' && (rawHandle === 'in-both' || rawHandle === 'in-l' || rawHandle === 'in-r')) {
    const first = nonParamPorts[0];
    if (first) {
      return {
        port: first,
        canonicalId: first.id,
        migratedFrom: rawHandle,
        reason: `Legacy input handle '${rawHandle}' migrated to '${first.id}'.`,
      };
    }
  }

  // Single-port vs indexed-port aliasing:
  // e.g. preset sends 'in' to a 2-input node whose primary audio input is 'in-1',
  // or sends 'in-1' to a 1-input node whose port is 'in'
  if (direction === 'in') {
    if (rawHandle === 'in') {
      const in1 = nonParamPorts.find((p) => p.id === 'in-1');
      if (in1) {
        return {
          port: in1,
          canonicalId: in1.id,
          migratedFrom: rawHandle,
          reason: `Legacy input handle 'in' on multi-input node '${nodeType}' migrated to 'in-1'.`,
        };
      }
    }
    if (rawHandle === 'in-1' && nonParamPorts.length === 1 && nonParamPorts[0].id === 'in') {
      return {
        port: nonParamPorts[0],
        canonicalId: 'in',
        migratedFrom: rawHandle,
        reason: `Input handle 'in-1' on single-input node '${nodeType}' migrated to 'in'.`,
      };
    }
  } else {
    if (rawHandle === 'out') {
      const out1 = nonParamPorts.find((p) => p.id === 'out-1');
      if (out1) {
        return {
          port: out1,
          canonicalId: out1.id,
          migratedFrom: rawHandle,
          reason: `Output handle 'out' on multi-output node '${nodeType}' migrated to 'out-1'.`,
        };
      }
    }
    if (rawHandle === 'out-1' && nonParamPorts.length === 1 && nonParamPorts[0].id === 'out') {
      return {
        port: nonParamPorts[0],
        canonicalId: 'out',
        migratedFrom: rawHandle,
        reason: `Output handle 'out-1' on single-output node '${nodeType}' migrated to 'out'.`,
      };
    }
  }

  // Legacy parameter alias inside param-<name> handles
  if (direction === 'in' && rawHandle.startsWith('param-')) {
    const rawParam = rawHandle.slice('param-'.length);
    const aliases = PRIMITIVE_SPECS[nodeType].legacyParamAliases;
    if (aliases && rawParam in aliases) {
      const canonicalParam = aliases[rawParam];
      const aliasedPort = ports.find((p) => p.id === `param-${canonicalParam}`);
      if (aliasedPort) {
        return {
          port: aliasedPort,
          canonicalId: aliasedPort.id,
          migratedFrom: rawHandle,
          reason: `Legacy parameter CV handle '${rawHandle}' migrated to '${aliasedPort.id}'.`,
        };
      }
    }
  }

  return {
    port: null,
    canonicalId: null,
    reason: `Unknown ${direction === 'in' ? 'input' : 'output'} port '${rawHandle}' on node type '${nodeType}'.`,
  };
}

export function isPortConnectionCompatible(
  sourcePort: DspPort,
  targetPort: DspPort,
): { compatible: boolean; warning?: string } {
  if (sourcePort.direction !== 'out' || targetPort.direction !== 'in') {
    return { compatible: false };
  }
  // Candles explicitly allows audio-rate modulation (audio/matrix -> control/param)
  // and control signals routed to audio/matrix inputs for experimental synthesis/DSP.
  if ((sourcePort.kind === 'audio' || sourcePort.kind === 'matrix') && targetPort.kind === 'param') {
    return {
      compatible: true,
      warning: undefined,
    };
  }
  return { compatible: true };
}

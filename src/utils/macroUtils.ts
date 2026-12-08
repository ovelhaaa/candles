import { Node, Edge } from '@xyflow/react';
import { expandMacrosSafe } from '../dsp/graph/normalizeGraph';

export interface MacroPort {
  id: string; // 'in-1', 'out-1'
  internalNodeId: string;
  internalHandle: string;
}

export interface MacroDef {
  id: string;
  name: string;
  nodes: Node[];
  edges: Edge[];
  inPorts: MacroPort[];
  outPorts: MacroPort[];
}

export function flattenGraph(
  nodes: Node[],
  edges: Edge[],
  macros: Record<string, MacroDef>,
): { nodes: Node[]; edges: Edge[] } {
  const expanded = expandMacrosSafe(nodes as any, edges as any, macros as any);
  return {
    nodes: expanded.nodes as Node[],
    edges: expanded.edges as Edge[],
  };
}

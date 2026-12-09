/**
 * Deterministic Tarjan Strongly Connected Components — Candles M2.1 (M2.1.12)
 *
 * O(V + E) iterative implementation (safe even for deep 10,000+ node chains without
 * JS call stack overflow) with lexicographically sorted vertices and adjacency lists.
 */

export interface DirectedEdgeInput {
  from: string;
  to: string;
}

export interface RawScc {
  vertices: string[];
  hasSelfLoop: boolean;
  isTrivial: boolean;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function computeStronglyConnectedComponents(
  vertexIds: string[],
  edges: DirectedEdgeInput[],
): RawScc[] {
  const sortedVertices = Array.from(new Set(vertexIds)).sort(compareStrings);
  const adj = new Map<string, string[]>();
  const selfLoops = new Set<string>();

  for (const v of sortedVertices) {
    adj.set(v, []);
  }
  for (const e of edges) {
    if (!adj.has(e.from) || !adj.has(e.to)) continue;
    if (e.from === e.to) {
      selfLoops.add(e.from);
    }
    adj.get(e.from)!.push(e.to);
  }
  for (const [, neighbors] of adj) {
    neighbors.sort(compareStrings);
    // Deduplicate consecutive entries
    let write = 0;
    for (let i = 0; i < neighbors.length; i++) {
      if (i === 0 || neighbors[i] !== neighbors[i - 1]) {
        neighbors[write++] = neighbors[i];
      }
    }
    neighbors.length = write;
  }

  const indexMap = new Map<string, number>();
  const lowlinkMap = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const sccs: RawScc[] = [];
  let currentIndex = 0;

  interface Frame {
    v: string;
    neighbors: string[];
    edgeIdx: number;
  }

  for (const root of sortedVertices) {
    if (indexMap.has(root)) continue;

    const callStack: Frame[] = [
      { v: root, neighbors: adj.get(root)!, edgeIdx: 0 },
    ];
    indexMap.set(root, currentIndex);
    lowlinkMap.set(root, currentIndex);
    currentIndex++;
    tarjanStack.push(root);
    onStack.add(root);

    while (callStack.length > 0) {
      const top = callStack[callStack.length - 1];
      if (top.edgeIdx < top.neighbors.length) {
        const w = top.neighbors[top.edgeIdx++];
        if (!indexMap.has(w)) {
          indexMap.set(w, currentIndex);
          lowlinkMap.set(w, currentIndex);
          currentIndex++;
          tarjanStack.push(w);
          onStack.add(w);
          callStack.push({ v: w, neighbors: adj.get(w)!, edgeIdx: 0 });
        } else if (onStack.has(w)) {
          const curLow = lowlinkMap.get(top.v)!;
          const wIdx = indexMap.get(w)!;
          if (wIdx < curLow) {
            lowlinkMap.set(top.v, wIdx);
          }
        }
      } else {
        callStack.pop();
        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1];
          const pLow = lowlinkMap.get(parent.v)!;
          const cLow = lowlinkMap.get(top.v)!;
          if (cLow < pLow) {
            lowlinkMap.set(parent.v, cLow);
          }
        }

        if (lowlinkMap.get(top.v) === indexMap.get(top.v)) {
          const members: string[] = [];
          while (tarjanStack.length > 0) {
            const w = tarjanStack.pop()!;
            onStack.delete(w);
            members.push(w);
            if (w === top.v) break;
          }
          members.sort(compareStrings);
          const hasSelfLoop = members.length === 1 && selfLoops.has(members[0]);
          sccs.push({
            vertices: members,
            hasSelfLoop,
            isTrivial: members.length === 1 && !hasSelfLoop,
          });
        }
      }
    }
  }

  // Canonical sort of SCCs by their lexicographically smallest vertex ID
  sccs.sort((a, b) => compareStrings(a.vertices[0] ?? '', b.vertices[0] ?? ''));
  return sccs;
}

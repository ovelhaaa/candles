import React, { useMemo } from 'react';
import { useStore } from '../store';
import { AlertCircle, CheckCircle2, XCircle } from 'lucide-react';
import { normalizeDspGraph } from '../dsp/graph/normalizeGraph';
import { analyzeDspCycles } from '../dsp/diagnostics/validateGraph';

export function CycleWarnings() {
  const nodes = useStore((state) => state.nodes);
  const edges = useStore((state) => state.edges);
  const macros = useStore((state) => state.macros);
  const hideWarnings = useStore((state) => state.hideWarnings);

  const { zeroDelayEdges, causalFeedbackEdges, errorDiagnostics } = useMemo(() => {
    const normalized = normalizeDspGraph(nodes as any, edges as any, macros as any);
    const cycles = analyzeDspCycles(normalized.graph);
    const errors = normalized.diagnostics.filter((d) => d.severity === 'ERROR');
    return {
      zeroDelayEdges: cycles.zeroDelayEdges,
      causalFeedbackEdges: cycles.causalFeedbackEdges,
      errorDiagnostics: errors,
    };
  }, [nodes, edges, macros]);

  if (hideWarnings && errorDiagnostics.length === 0) return null;
  if (
    errorDiagnostics.length === 0 &&
    zeroDelayEdges.length === 0 &&
    causalFeedbackEdges.length === 0
  ) {
    return null;
  }

  return (
    <div className="absolute top-4 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center gap-2 pointer-events-none">
      {errorDiagnostics.length > 0 && (
        <div className="bg-red-950/90 border border-red-500/70 text-red-100 px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-2 shadow-lg backdrop-blur-sm">
          <XCircle className="w-4 h-4 text-red-400 shrink-0" />
          <span>
            Graph error ({errorDiagnostics.length}): {errorDiagnostics[0].message}
          </span>
        </div>
      )}
      {!hideWarnings && zeroDelayEdges.length > 0 && (
        <div className="bg-red-500/20 border border-red-500/50 text-red-200 px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-2 shadow-lg backdrop-blur-sm">
          <AlertCircle className="w-4 h-4 shrink-0" />
          Zero-delay algebraic feedback loop detected. Insert an active delay node to break direct feedthrough.
        </div>
      )}
      {!hideWarnings && causalFeedbackEdges.length > 0 && zeroDelayEdges.length === 0 && (
        <div className="bg-amber-500/20 border border-amber-500/50 text-amber-200 px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-2 shadow-lg backdrop-blur-sm">
          <CheckCircle2 className="w-4 h-4 text-amber-400 shrink-0" />
          Causal feedback loop (contains delay — note: stability depends on loop gain & damping).
        </div>
      )}
    </div>
  );
}

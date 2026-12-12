import {
  Code,
  List,
  Undo,
  Redo,
  AlertOctagon,
  RefreshCw,
  Wand2,
  EyeOff,
  Eye,
  Circle,
  Activity,
  Cpu,
  Gauge,
  ArrowUpRight,
  SlidersHorizontal,
  Grid3x3,
} from 'lucide-react';
import { useStore } from '../store';
import { audioEngine } from '../audio/AudioEngine';
import { exportToCpp } from '../utils/exportCpp';
import { useEffect, useState } from 'react';
import { flattenGraph } from '../utils/macroUtils';
import type { TemporalSemantics } from '../dsp/compiler/contract/temporalSemantics';

export function TopBar() {
  const {
    nodes,
    edges,
    macros,
    setPresetsOpen,
    setAnalysisOpen,
    isCompilerOpen,
    setCompilerOpen,
    isDiffusionDesignerOpen,
    setDiffusionDesignerOpen,
    isFdnDesignerOpen,
    setFdnDesignerOpen,
    algebraicCycleNodeIds,
    undo,
    redo,
    past,
    future,
    autoArrange,
    hideWarnings,
    setHideWarnings,
    runtimeEngine,
    setRuntimeEngine,
    runtimeStatus,
    setRuntimeStatus,
    isPerfMonitorOpen,
    setPerfMonitorOpen,
    setMigrationModalOpen,
  } = useStore();
  const [isRecording, setIsRecording] = useState(false);

  useEffect(() => {
    const unsub = audioEngine.addRuntimeStatusListener((status) => {
      setRuntimeStatus(status);
    });
    return () => {
      unsub();
    };
  }, [setRuntimeStatus]);

  useEffect(() => {
    // Sync graph to audio engine through centralized normalizer (skips visual-only edits)
    audioEngine.syncVisualGraph(nodes as any, edges as any, macros as any);
  }, [nodes, edges, macros]);

  const handleExport = () => {
    const flat = flattenGraph(nodes, edges, macros);
    const code = exportToCpp(flat.nodes, flat.edges);
    const blob = new Blob([code], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'CustomReverb.cpp';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePanic = async () => {
    await audioEngine.suspendContext();
    audioEngine.panic();
  };

  const handleRestartAudio = async () => {
    audioEngine.panic();
    audioEngine.syncVisualGraph(nodes as any, edges as any, macros as any, {
      force: true,
      resetState: true,
    });
    await audioEngine.resumeContext();
  };

  const toggleRecording = () => {
    if (isRecording) {
      audioEngine.stopRecording();
      setIsRecording(false);
    } else {
      audioEngine.startRecording();
      setIsRecording(true);
    }
  };

  const statusTone =
    runtimeStatus.runtimeState === 'REJECTED' || runtimeStatus.runtimeState === 'ERROR'
      ? 'bg-rose-950/60 border-rose-600/60 text-rose-200'
      : runtimeStatus.activeDiffersFromEditing
        ? 'bg-amber-950/60 border-amber-600/60 text-amber-200'
        : runtimeStatus.activeEngine === 'causal_topological_v1'
          ? 'bg-emerald-950/60 border-emerald-600/60 text-emerald-200'
          : 'bg-slate-800/80 border-slate-700 text-slate-300';

  return (
    <header data-testid="topbar-header" className="h-14 sm:h-16 bg-slate-900 border-b border-slate-800 flex items-center justify-between px-3 sm:px-4 shadow-sm z-30 relative gap-2 overflow-hidden">
      <div className="flex items-center space-x-2 shrink-0">
        <div className="w-8 h-8 bg-blue-600 rounded-lg flex items-center justify-center shadow-inner shrink-0">
          <span className="font-bold text-white text-lg leading-none">C</span>
        </div>
        <h1 className="text-sm font-bold text-slate-100 tracking-tight leading-tight hidden xl:block">
          Candles
          <span className="hidden 2xl:block text-[10px] text-blue-400 font-medium uppercase tracking-wider">
            ambient dsp designer
          </span>
        </h1>

        {/* M2.3.28: Explicit Dual-Engine Runtime Selector + Live State Indicator */}
        <div className="flex items-center gap-1.5 pl-2 border-l border-slate-800">
          <select
            aria-label="Runtime Execution Engine"
            data-testid="runtime-engine-select"
            value={runtimeEngine}
            onChange={(e) => setRuntimeEngine(e.target.value as TemporalSemantics)}
            className={`text-xs font-mono px-2 py-1 rounded-md border outline-none cursor-pointer ${
              runtimeEngine === 'causal_topological_v1'
                ? 'bg-emerald-950/60 border-emerald-600/60 text-emerald-200'
                : 'bg-slate-950 border-slate-700 text-slate-200'
            }`}
            title="Select live AudioWorklet execution semantics"
          >
            <option value="legacy_jacobi_1sample">Engine: Legacy Jacobi</option>
            <option value="causal_topological_v1">Engine: Causal v1</option>
          </select>

          <span
            data-testid="runtime-status-badge"
            className={`hidden md:inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[10px] font-mono uppercase tracking-wide whitespace-nowrap ${statusTone}`}
            title={
              runtimeStatus.lastRejectionReason
                ? `Last rejection: ${runtimeStatus.lastRejectionReason}`
                : `Active: ${runtimeStatus.activeEngine} (rev ${runtimeStatus.activePlanRevision})`
            }
          >
            <span>{runtimeStatus.runtimeState}</span>
            {runtimeStatus.activeDiffersFromEditing && (
              <span className="text-amber-300 font-bold">· ACTIVE≠EDIT</span>
            )}
          </span>

          {runtimeEngine === 'legacy_jacobi_1sample' && (
            <button
              onClick={() => setMigrationModalOpen(true)}
              data-testid="topbar-upgrade-causal-btn"
              className="hidden lg:inline-flex items-center gap-1 px-2 py-1 rounded-md border border-emerald-700/60 bg-emerald-950/40 hover:bg-emerald-900/50 text-emerald-300 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap"
              title="Inspect compatibility, compare Legacy × Causal, and explicitly upgrade to Causal Execution"
            >
              <ArrowUpRight size={13} />
              <span>Upgrade</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center justify-end gap-1.5 shrink-0">
        <div className="flex items-center space-x-0.5 border-r border-slate-700/50 pr-1.5">
          <button
            onClick={toggleRecording}
            className={`flex items-center space-x-1 p-1.5 rounded-lg transition-colors font-medium text-xs ${isRecording ? 'text-red-400 bg-red-950/40 animate-pulse' : 'text-slate-400 hover:text-red-300 hover:bg-slate-800'}`}
            title="Record Audio to WAV"
          >
            <Circle size={15} className={isRecording ? 'fill-red-400' : ''} />
            <span className="hidden 2xl:inline">{isRecording ? 'Recording...' : 'Record'}</span>
          </button>
          <button
            onClick={handlePanic}
            className="flex items-center space-x-1 p-1.5 text-red-400 hover:text-red-300 hover:bg-red-950 rounded-lg transition-colors font-medium text-xs"
            title="Stop Audio (Panic)"
          >
            <AlertOctagon size={15} />
            <span className="hidden 2xl:inline">Panic</span>
          </button>
          <button
            onClick={handleRestartAudio}
            className="flex items-center space-x-1 p-1.5 text-emerald-400 hover:text-emerald-300 hover:bg-emerald-950 rounded-lg transition-colors font-medium text-xs"
            title="Restart Audio Engine"
          >
            <RefreshCw size={15} />
            <span className="hidden 2xl:inline">Restart</span>
          </button>
        </div>

        <div className="hidden sm:flex items-center space-x-0.5 border-r border-slate-700/50 pr-1.5">
          <button
            onClick={() => setHideWarnings(!hideWarnings)}
            className={`p-1.5 rounded-lg transition-colors ${hideWarnings ? 'text-amber-400 hover:text-amber-300 hover:bg-amber-950/30' : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'}`}
            title={hideWarnings ? 'Show Warnings' : 'Hide Warnings'}
          >
            {hideWarnings ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
          <button
            onClick={autoArrange}
            className="p-1.5 text-slate-400 hover:text-blue-400 hover:bg-slate-800 rounded-lg transition-colors"
            title="Auto-Arrange Nodes"
          >
            <Wand2 size={16} />
          </button>
          <button
            onClick={undo}
            disabled={past.length === 0}
            className="p-1.5 text-slate-400 hover:text-slate-200 hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-transparent rounded-lg transition-colors"
            title="Undo"
          >
            <Undo size={16} />
          </button>
          <button
            onClick={redo}
            disabled={future.length === 0}
            className="p-1.5 text-slate-400 hover:text-slate-200 hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-transparent rounded-lg transition-colors"
            title="Redo"
          >
            <Redo size={16} />
          </button>
        </div>

        <button
          data-testid="topbar-perf-button"
          onClick={() => setPerfMonitorOpen(!isPerfMonitorOpen)}
          className={`flex items-center space-x-1 border px-2 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
            isPerfMonitorOpen
              ? 'bg-cyan-950/60 border-cyan-500/60 text-cyan-200'
              : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
          }`}
          title="Runtime Performance Monitor"
        >
          <Gauge size={14} className="text-cyan-400" />
          <span className="hidden 2xl:inline">Perf</span>
        </button>

        <button
          data-testid="topbar-compiler-button"
          onClick={() => setCompilerOpen(!isCompilerOpen)}
          className={`flex items-center space-x-1 border px-2 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
            isCompilerOpen
              ? 'bg-cyan-950/60 border-cyan-500/60 text-cyan-200'
              : algebraicCycleNodeIds.length > 0
                ? 'bg-fuchsia-950/40 hover:bg-fuchsia-950/60 border-fuchsia-600/60 text-fuchsia-200'
                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
          }`}
          title="Graph Compiler Inspector"
        >
          <Cpu size={14} className={algebraicCycleNodeIds.length > 0 ? 'text-fuchsia-400' : 'text-cyan-400'} />
          <span className="hidden lg:inline">Compiler</span>
        </button>

        <button
          data-testid="topbar-diffusion-button"
          onClick={() => setDiffusionDesignerOpen(!isDiffusionDesignerOpen)}
          className={`flex items-center space-x-1 border px-2 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
            isDiffusionDesignerOpen
              ? 'bg-indigo-950/70 border-indigo-500/70 text-indigo-200'
              : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
          }`}
          title="Diffusion Designer Lab (M3.1 Causal)"
        >
          <SlidersHorizontal size={14} className="text-indigo-400" />
          <span className="hidden lg:inline">Diffusion</span>
        </button>

        <button
          data-testid="topbar-fdn-button"
          onClick={() => setFdnDesignerOpen(!isFdnDesignerOpen)}
          className={`flex items-center space-x-1 border px-2 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
            isFdnDesignerOpen
              ? 'bg-cyan-950/70 border-cyan-500/70 text-cyan-200'
              : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
          }`}
          title="True Stereo FDN & Matrix Designer (M3.2 Causal)"
        >
          <Grid3x3 size={14} className="text-cyan-400" />
          <span className="hidden lg:inline">FDN Lab</span>
        </button>

        <button
          onClick={() => setAnalysisOpen(true)}
          className="flex items-center space-x-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 px-2 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          title="Acoustic Analysis"
        >
          <Activity size={14} className="text-emerald-400" />
          <span className="hidden lg:inline">Analysis</span>
        </button>

        <button
          onClick={() => setPresetsOpen(true)}
          className="flex items-center space-x-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 px-2 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          title="Presets"
        >
          <List size={14} className="text-blue-400" />
          <span className="hidden lg:inline">Presets</span>
        </button>

        <button
          onClick={handleExport}
          className="flex items-center space-x-1 bg-blue-600 hover:bg-blue-500 text-white px-2 py-1.5 rounded-lg text-xs font-medium transition-colors shadow-sm cursor-pointer whitespace-nowrap"
          title="Export C++"
        >
          <Code size={14} />
          <span className="hidden xl:inline">Export</span>
        </button>
      </div>
    </header>
  );
}


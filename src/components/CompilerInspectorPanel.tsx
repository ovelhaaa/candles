import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  Info,
  Play,
  Search,
  X,
} from 'lucide-react';
import { useStore } from '../store';
import {
  CompileResult,
  IROperationKind,
  serializeGraphIR,
} from '../dsp/compiler';
import { MemoryProfile } from '../dsp/memory/bufferPolicy';

type CompilerTab = 'overview' | 'schedule' | 'resources' | 'diagnostics';

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(2)} KiB`;
  return `${bytes} B`;
}

function shortHash(hash: string | null | undefined): string {
  if (!hash) return '—';
  return `${hash.slice(0, 12)}…${hash.slice(-8)}`;
}

function triggerDownload(content: string, filename: string) {
  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const OP_KIND_TEXT: Record<IROperationKind, string> = {
  IO_INPUT: 'text-sky-400',
  IO_OUTPUT: 'text-emerald-400',
  READ_STATE: 'text-cyan-400',
  ROUTE_SIGNAL: 'text-slate-400',
  COMPUTE: 'text-indigo-300',
  WRITE_STATE: 'text-amber-400',
};

export function CompilerInspectorPanel() {
  const isCompilerOpen = useStore((s) => s.isCompilerOpen);
  const setCompilerOpen = useStore((s) => s.setCompilerOpen);
  const compilerResult = useStore((s) => s.compilerResult);
  const compilerStale = useStore((s) => s.compilerStale);
  const compilerSampleRate = useStore((s) => s.compilerSampleRate);
  const compilerMemoryProfile = useStore((s) => s.compilerMemoryProfile);
  const setCompilerOptions = useStore((s) => s.setCompilerOptions);
  const compileActiveGraph = useStore((s) => s.compileActiveGraph);
  const currentPresetName = useStore((s) => s.currentPresetName);
  const runtimeEngine = useStore((s) => s.runtimeEngine);
  const runtimeStatus = useStore((s) => s.runtimeStatus);
  const setMigrationModalOpen = useStore((s) => s.setMigrationModalOpen);

  const [activeTab, setActiveTab] = useState<CompilerTab>('overview');
  const [opFilter, setOpFilter] = useState<'ALL' | IROperationKind>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const ir = compilerResult?.ir ?? null;

  const opMap = useMemo(() => {
    const map = new Map<string, NonNullable<typeof ir>['operations'][number]>();
    if (ir) {
      for (const op of ir.operations) map.set(op.id, op);
    }
    return map;
  }, [ir]);

  const filteredScheduleRows = useMemo(() => {
    if (!ir?.schedule) return [];
    const q = searchQuery.trim().toLowerCase();
    return ir.schedule.orderedOperationIds
      .map((opId, step) => ({
        step,
        depth: ir.schedule!.operationDepths[opId] ?? 0,
        op: opMap.get(opId),
      }))
      .filter((row): row is { step: number; depth: number; op: NonNullable<typeof row.op> } => {
        if (!row.op) return false;
        if (opFilter !== 'ALL' && row.op.kind !== opFilter) return false;
        if (q) {
          const hay = `${row.op.id} ${row.op.nodeId} ${row.op.nodeType} ${row.op.label}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
  }, [ir, opMap, opFilter, searchQuery]);

  if (!isCompilerOpen) return null;

  const errorCount = compilerResult?.diagnostics.filter((d) => d.severity === 'error').length ?? 0;
  const warningCount = compilerResult?.diagnostics.filter((d) => d.severity === 'warning').length ?? 0;

  const handleCopy = (label: string, value: string | null | undefined) => {
    if (!value || typeof navigator === 'undefined' || !navigator.clipboard) return;
    navigator.clipboard.writeText(value).catch(() => {});
    setCopiedKey(label);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const handleExportIR = () => {
    if (!ir) return;
    const slug = (currentPresetName || 'graph').toLowerCase().replace(/[^a-z0-9]+/g, '_');
    triggerDownload(serializeGraphIR(ir, true), `candles_graph_ir_${slug}.json`);
  };

  const handleExportReport = () => {
    if (!compilerResult) return;
    const slug = (currentPresetName || 'graph').toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const summaryReport = {
      reportType: 'candles_m2_1_compiler_inspector_report',
      presetName: currentPresetName,
      executionNotice: compilerResult.executionNotice,
      status: compilerResult.status,
      ok: compilerResult.ok,
      legacyOnly: compilerResult.legacyOnly,
      compileTimeMs: compilerResult.compileTimeMs,
      sampleRate: compilerSampleRate,
      memoryProfile: compilerMemoryProfile,
      signatures: ir?.signatures ?? null,
      sourceSummary: ir?.sourceSummary ?? null,
      dependencyAnalysis: ir?.dependencyAnalysis ?? null,
      scheduleSummary: ir?.schedule
        ? {
            algorithm: ir.schedule.algorithm,
            operationCount: ir.schedule.orderedOperationIds.length,
            criticalPathLength: ir.schedule.criticalPathLength,
            scheduleSignature: ir.schedule.scheduleSignature,
            verification: ir.schedule.verification,
          }
        : null,
      resourcePlan: ir?.resourcePlan ?? null,
      diagnostics: compilerResult.diagnostics,
    };
    triggerDownload(JSON.stringify(summaryReport, null, 2), `candles_compiler_report_${slug}.json`);
  };

  const renderStatusLabel = (res: CompileResult | null) => {
    if (!res) {
      return <span className="text-slate-400 font-mono text-xs">NOT COMPILED</span>;
    }
    if (res.status === 'compiled') {
      return (
        <span className="inline-flex items-center gap-1.5 text-emerald-400 font-mono text-xs font-semibold">
          <CheckCircle2 size={14} />
          COMPILED
        </span>
      );
    }
    if (res.status === 'compiled_with_warnings') {
      return (
        <span className="inline-flex items-center gap-1.5 text-amber-400 font-mono text-xs font-semibold">
          <AlertTriangle size={14} />
          COMPILED (WARNINGS)
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-rose-400 font-mono text-xs font-semibold">
        <AlertCircle size={14} />
        {res.legacyOnly ? 'FAILED (LEGACY-ONLY)' : 'FAILED'}
      </span>
    );
  };

  return (
    <aside
      data-testid="compiler-inspector-drawer"
      aria-label="Graph Compiler Inspector"
      className="fixed inset-y-0 right-0 w-full sm:w-[580px] lg:w-[660px] bg-slate-900 border-l border-slate-800 shadow-2xl z-40 flex flex-col text-slate-200"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 bg-slate-950/60">
        <div className="flex items-center gap-2.5 min-w-0">
          <Cpu size={18} className="text-cyan-400 shrink-0" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-100 tracking-tight truncate">
              Graph Compiler Inspector
            </h2>
            <p className="text-[11px] text-slate-400 font-mono truncate">
              {currentPresetName || 'Active Patch'} · causal_topological_v1 · IR v2 (M2.3 Dual-Engine)
            </p>
          </div>
        </div>
        <button
          onClick={() => setCompilerOpen(false)}
          className="p-1.5 text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
          title="Close Compiler Inspector"
          aria-label="Close Compiler Inspector"
        >
          <X size={16} />
        </button>
      </div>

      {/* M2.3.29 Dual-Engine Runtime Lifecycle Banner */}
      <div
        data-testid="compiler-runtime-banner"
        className={`px-4 py-2 border-b flex items-center justify-between gap-2 text-xs ${
          runtimeStatus.runtimeState === 'REJECTED' || runtimeStatus.runtimeState === 'ERROR'
            ? 'bg-rose-950/40 border-rose-800/50 text-rose-200'
            : runtimeStatus.activeEngine === 'causal_topological_v1'
              ? 'bg-emerald-950/35 border-emerald-800/40 text-emerald-200'
              : 'bg-slate-950/60 border-slate-800 text-slate-300'
        }`}
      >
        <div className="flex items-start gap-2 min-w-0">
          <Info size={14} className="shrink-0 mt-0.5 text-cyan-400" />
          <div className="min-w-0">
            <div className="font-mono text-[11px]">
              Selected: <b>{runtimeEngine}</b> · Active Worklet: <b>{runtimeStatus.activeEngine}</b> · State:{' '}
              <b>{runtimeStatus.runtimeState}</b> (rev {runtimeStatus.activePlanRevision})
            </div>
            {runtimeStatus.activeDiffersFromEditing && (
              <div className="text-[11px] text-amber-300">
                Active audio plan differs from edited graph — last valid plan preserved.
                {runtimeStatus.lastRejectionReason ? ` (${runtimeStatus.lastRejectionReason})` : ''}
              </div>
            )}
          </div>
        </div>
        {runtimeEngine === 'legacy_jacobi_1sample' && (
          <button
            onClick={() => setMigrationModalOpen(true)}
            className="px-2.5 py-1 bg-emerald-700 hover:bg-emerald-600 text-white rounded text-[11px] font-semibold shrink-0 cursor-pointer"
          >
            Upgrade to Causal
          </button>
        )}
      </div>

      {/* Control Bar */}
      <div className="px-4 py-2.5 border-b border-slate-800 bg-slate-900/90 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <span>SR</span>
            <select
              aria-label="Compiler sample rate"
              value={compilerSampleRate}
              onChange={(e) => {
                setCompilerOptions({ sampleRate: Number(e.target.value) });
                compileActiveGraph();
              }}
              className="bg-slate-950 border border-slate-700 text-slate-200 text-xs font-mono rounded px-2 py-1 outline-none"
            >
              <option value={44100}>44.1 kHz</option>
              <option value={48000}>48 kHz</option>
              <option value={96000}>96 kHz</option>
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <span>Profile</span>
            <select
              aria-label="Compiler memory profile"
              value={compilerMemoryProfile}
              onChange={(e) => {
                setCompilerOptions({ memoryProfile: e.target.value as MemoryProfile });
                compileActiveGraph();
              }}
              className="bg-slate-950 border border-slate-700 text-slate-200 text-xs font-mono rounded px-2 py-1 outline-none"
            >
              <option value="flexible">Flexible</option>
              <option value="compact">Compact</option>
            </select>
          </label>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            data-testid="compiler-run-button"
            onClick={() => compileActiveGraph()}
            className="flex items-center gap-1.5 bg-cyan-600 hover:bg-cyan-500 text-slate-950 font-semibold px-3 py-1 rounded text-xs transition-colors cursor-pointer"
          >
            <Play size={12} fill="currentColor" />
            <span>{compilerStale ? 'Recompile' : 'Compile'}</span>
          </button>

          <button
            onClick={handleExportIR}
            disabled={!ir}
            className="flex items-center gap-1 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-slate-200 px-2.5 py-1 rounded text-xs transition-colors cursor-pointer"
            title="Export canonical Graph IR JSON"
          >
            <Download size={12} />
            <span>IR JSON</span>
          </button>

          <button
            onClick={handleExportReport}
            disabled={!compilerResult}
            className="flex items-center gap-1 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-slate-200 px-2.5 py-1 rounded text-xs transition-colors cursor-pointer"
            title="Export compilation summary report JSON"
          >
            <Download size={12} />
            <span>Report</span>
          </button>
        </div>
      </div>

      {/* Tab Bar */}
      <div className="flex items-center border-b border-slate-800 bg-slate-950/40 px-4">
        {(
          [
            { id: 'overview', label: 'Overview' },
            {
              id: 'schedule',
              label: `Schedule${ir?.schedule ? ` (${ir.schedule.orderedOperationIds.length})` : ''}`,
            },
            { id: 'resources', label: 'Resources' },
            {
              id: 'diagnostics',
              label: `Diagnostics (${errorCount + warningCount})`,
            },
          ] as { id: CompilerTab; label: string }[]
        ).map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              data-testid={`compiler-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-2.5 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                isActive
                  ? 'border-cyan-400 text-cyan-300'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {compilerStale && (
          <div className="text-xs text-amber-300 border border-amber-800/50 bg-amber-950/20 px-3 py-2 rounded">
            Graph changed since last compile — click <strong className="font-semibold">Recompile</strong> to refresh IR, schedule, and cycle diagnostics.
          </div>
        )}

        {/* OVERVIEW TAB */}
        {activeTab === 'overview' && (
          <div className="space-y-5">
            {/* Primary Status Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-slate-950/70 border border-slate-800 rounded-md p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-1">Status</div>
                <div>{renderStatusLabel(compilerResult)}</div>
              </div>
              <div className="bg-slate-950/70 border border-slate-800 rounded-md p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-1">IR Ops</div>
                <div className="font-mono tabular-nums text-base font-semibold text-slate-100">
                  {ir ? ir.operations.length : '—'}
                </div>
              </div>
              <div className="bg-slate-950/70 border border-slate-800 rounded-md p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-1">Dependencies</div>
                <div className="font-mono tabular-nums text-base font-semibold text-slate-100">
                  {ir ? ir.dependencies.length : '—'}
                </div>
              </div>
              <div className="bg-slate-950/70 border border-slate-800 rounded-md p-3">
                <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-1">Algebraic Cycles</div>
                <div
                  className={`font-mono tabular-nums text-base font-semibold ${
                    ir?.dependencyAnalysis.hasAlgebraicCycles ? 'text-fuchsia-400' : 'text-emerald-400'
                  }`}
                >
                  {ir ? ir.dependencyAnalysis.algebraicCycles.length : '—'}
                </div>
              </div>
            </div>

            {ir && (
              <>
                {/* Metadata line (zero pill clutter) */}
                <div className="text-[11px] font-mono text-slate-400 border-y border-slate-800 py-2 flex flex-wrap gap-x-2 gap-y-1">
                  <span>Compiler: {ir.compilerVersion}</span>
                  <span>·</span>
                  <span>IR Schema v{ir.irSchemaVersion}</span>
                  <span>·</span>
                  <span>Compile: {compilerResult?.compileTimeMs.toFixed(2)} ms</span>
                  <span>·</span>
                  <span>
                    Visual {ir.sourceSummary.originalVisualNodeCount ?? ir.sourceSummary.expandedDspNodeCount} -&gt; Expanded{' '}
                    {ir.sourceSummary.expandedDspNodeCount} nodes ({ir.sourceSummary.macroExpandedNodeCount} macro-expanded)
                  </span>
                </div>

                {/* Slot & Dependency Breakdown */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="bg-slate-950/50 border border-slate-800 rounded-md p-3 space-y-2">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      IR Inventory
                    </h3>
                    <dl className="grid grid-cols-2 gap-y-1.5 text-xs font-mono tabular-nums">
                      <dt className="text-slate-400">Signal Slots</dt>
                      <dd className="text-right text-slate-100">{ir.signalSlots.length}</dd>
                      <dt className="text-slate-400">Parameter Slots</dt>
                      <dd className="text-right text-slate-100">{ir.parameterSlots.length}</dd>
                      <dt className="text-slate-400">State Slots</dt>
                      <dd className="text-right text-slate-100">{ir.stateSlots.length}</dd>
                      <dt className="text-slate-400">Buffer Slots</dt>
                      <dd className="text-right text-slate-100">{ir.bufferSlots.length}</dd>
                      <dt className="text-slate-400">Routing Descriptors</dt>
                      <dd className="text-right text-slate-100">{ir.routingDescriptors.length}</dd>
                      <dt className="text-slate-400">Critical Path</dt>
                      <dd className="text-right text-slate-100">
                        {ir.schedule ? `${ir.schedule.criticalPathLength} steps` : 'Blocked'}
                      </dd>
                    </dl>
                  </div>

                  <div className="bg-slate-950/50 border border-slate-800 rounded-md p-3 space-y-2">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Dependency Classes
                    </h3>
                    <dl className="grid grid-cols-2 gap-y-1.5 text-xs font-mono tabular-nums">
                      <dt className="text-slate-400">Instantaneous Signal</dt>
                      <dd className="text-right text-slate-100">{ir.dependencyAnalysis.instantaneousSignalCount}</dd>
                      <dt className="text-slate-400">Instantaneous CV/Param</dt>
                      <dd className="text-right text-slate-100">{ir.dependencyAnalysis.instantaneousParamCount}</dd>
                      <dt className="text-slate-400">State Read-&gt;Write</dt>
                      <dd className="text-right text-slate-100">{ir.dependencyAnalysis.stateReadBeforeWriteCount}</dd>
                      <dt className="text-slate-400">Previous State (z^-1)</dt>
                      <dd className="text-right text-cyan-300">{ir.dependencyAnalysis.previousStateCount}</dd>
                      <dt className="text-slate-400">Non-Trivial Feedback SCCs</dt>
                      <dd className="text-right text-slate-100">
                        {ir.dependencyAnalysis.fullGraphSccs.filter((s) => !s.isTrivial).length}
                      </dd>
                      <dt className="text-slate-400">Schedule Verification</dt>
                      <dd
                        className={`text-right ${
                          ir.schedule?.verification.valid ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {ir.schedule ? (ir.schedule.verification.valid ? 'PASS' : 'FAIL') : 'NOT RUN'}
                      </dd>
                    </dl>
                  </div>
                </div>

                {/* Cryptographic Signatures */}
                <div className="bg-slate-950/50 border border-slate-800 rounded-md p-3 space-y-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Deterministic Signatures (SHA-256)
                  </h3>
                  <div className="space-y-1.5 text-xs font-mono">
                    {(
                      [
                        ['Source Graph', ir.signatures.sourceGraphSignature],
                        ['Compilation IR', ir.signatures.compilationSignature],
                        ['Schedule', ir.signatures.scheduleSignature],
                        ['Integrity Hash', ir.signatures.integrityHashSha256],
                      ] as const
                    ).map(([label, val]) => (
                      <div key={label} className="flex items-center justify-between gap-2">
                        <span className="text-slate-400">{label}</span>
                        <button
                          onClick={() => handleCopy(label, val)}
                          disabled={!val}
                          className="inline-flex items-center gap-1.5 text-slate-200 hover:text-cyan-300 disabled:text-slate-600 cursor-pointer"
                          title={val || 'Unavailable'}
                        >
                          <span>{copiedKey === label ? 'Copied' : shortHash(val)}</span>
                          {val && <Copy size={11} />}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Node Temporal Resolutions */}
                <div className="space-y-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Resolved Node Temporal Contracts ({ir.nodeTemporalResolutions.length})
                  </h3>
                  <div className="border border-slate-800 rounded-md overflow-hidden">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="bg-slate-950/80 text-[10px] uppercase tracking-wider text-slate-500 border-b border-slate-800">
                        <tr>
                          <th className="py-2 px-2.5">Node</th>
                          <th className="py-2 px-2.5">Type</th>
                          <th className="py-2 px-2.5">State Split</th>
                          <th className="py-2 px-2.5 text-right">Min Delay</th>
                          <th className="py-2 px-2.5">Direct FT</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70 font-mono">
                        {ir.nodeTemporalResolutions.map((r) => {
                          const ftPorts = Array.from(
                            new Set(
                              r.feedthroughPairs
                                .filter((p) => p.hasDirectFeedthrough)
                                .map((p) => p.inputPortId),
                            ),
                          );
                          return (
                            <tr key={r.nodeId} className="hover:bg-slate-800/30">
                              <td className="py-1.5 px-2.5 text-slate-200 truncate max-w-[140px]" title={r.nodeId}>
                                {r.nodeId}
                                {r.bypassed ? ' [bypass]' : ''}
                              </td>
                              <td className="py-1.5 px-2.5 text-slate-400">{r.nodeType}</td>
                              <td className="py-1.5 px-2.5">
                                {r.supportsStateSplit ? (
                                  <span className="text-cyan-400">READ/WRITE</span>
                                ) : (
                                  <span className="text-slate-500">single-op</span>
                                )}
                              </td>
                              <td className="py-1.5 px-2.5 text-right tabular-nums text-slate-300">
                                {r.minIntrinsicDelaySamples} smp
                              </td>
                              <td className="py-1.5 px-2.5 text-slate-400 truncate max-w-[140px]" title={ftPorts.join(', ')}>
                                {ftPorts.length > 0 ? ftPorts.join(', ') : 'none'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* SCHEDULE TAB */}
        {activeTab === 'schedule' && (
          <div className="space-y-4">
            {!ir?.schedule ? (
              <div className="border border-fuchsia-800/50 bg-fuchsia-950/20 rounded-md p-4 space-y-2 text-xs">
                <div className="font-semibold text-fuchsia-300">
                  No causal execution schedule generated
                </div>
                <p className="text-slate-300">
                  The active graph contains {ir?.dependencyAnalysis.algebraicCycles.length ?? 0} zero-delay algebraic cycle(s) or compilation errors under{' '}
                  <code className="font-mono">causal_topological_v1</code>. Inspect the Diagnostics tab for exact cycle paths and non-mutating fixes.
                </p>
                <button
                  onClick={() => setActiveTab('diagnostics')}
                  className="text-cyan-400 hover:text-cyan-300 underline font-medium cursor-pointer"
                >
                  Open Diagnostics -&gt;
                </button>
              </div>
            ) : (
              <>
                <div className="text-[11px] font-mono text-slate-400 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
                  <span>
                    Verifier:{' '}
                    <strong className={ir.schedule.verification.valid ? 'text-emerald-400' : 'text-rose-400'}>
                      {ir.schedule.verification.valid ? '6/6 INVARIANTS PASS' : 'FAILED'}
                    </strong>{' '}
                    · Depth: {ir.schedule.criticalPathLength}
                  </span>
                  <span>Algorithm: kahn_deterministic_lexicographic</span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[160px]">
                    <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter operation or node..."
                      className="w-full bg-slate-950 border border-slate-700 rounded pl-8 pr-2.5 py-1 text-xs text-slate-200 outline-none focus:border-cyan-500"
                    />
                  </div>
                  <select
                    aria-label="Filter operation kind"
                    value={opFilter}
                    onChange={(e) => setOpFilter(e.target.value as 'ALL' | IROperationKind)}
                    className="bg-slate-950 border border-slate-700 rounded px-2 py-1 text-xs font-mono text-slate-200 outline-none"
                  >
                    <option value="ALL">All Kinds</option>
                    <option value="IO_INPUT">IO_INPUT</option>
                    <option value="READ_STATE">READ_STATE</option>
                    <option value="ROUTE_SIGNAL">ROUTE_SIGNAL</option>
                    <option value="COMPUTE">COMPUTE</option>
                    <option value="WRITE_STATE">WRITE_STATE</option>
                    <option value="IO_OUTPUT">IO_OUTPUT</option>
                  </select>
                </div>

                <div className="border border-slate-800 rounded-md overflow-hidden">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-950/80 text-[10px] uppercase tracking-wider text-slate-500 border-b border-slate-800">
                      <tr>
                        <th className="py-2 px-2 w-12 text-right">#</th>
                        <th className="py-2 px-2 w-12 text-right">D</th>
                        <th className="py-2 px-2">Kind</th>
                        <th className="py-2 px-2">Operation</th>
                        <th className="py-2 px-2">Slots (In -&gt; Out)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70 font-mono">
                      {filteredScheduleRows.map(({ step, depth, op }) => (
                        <tr key={op.id} className="hover:bg-slate-800/30">
                          <td className="py-1.5 px-2 text-right tabular-nums text-slate-500">{step}</td>
                          <td className="py-1.5 px-2 text-right tabular-nums text-slate-500">{depth}</td>
                          <td className={`py-1.5 px-2 font-semibold ${OP_KIND_TEXT[op.kind]}`}>{op.kind}</td>
                          <td className="py-1.5 px-2 text-slate-200 truncate max-w-[180px]" title={op.id}>
                            {op.label}
                          </td>
                          <td className="py-1.5 px-2 text-slate-400 tabular-nums">
                            {op.inputSignalSlotIds.length} -&gt; {op.outputSignalSlotIds.length}
                            {op.readBufferSlotIds.length > 0 ? ' [bufR]' : ''}
                            {op.writeBufferSlotIds.length > 0 ? ' [bufW]' : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {/* RESOURCES TAB */}
        {activeTab === 'resources' && ir && (
          <div className="space-y-5">
            {/* Memory Categories */}
            <div className="bg-slate-950/50 border border-slate-800 rounded-md p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Memory Plan ({ir.resourcePlan.memoryProfile} · {(ir.resourcePlan.sampleRate / 1000).toFixed(1)} kHz)
                </h3>
                <span
                  className={`font-mono text-xs ${
                    ir.resourcePlan.exceedsBudget ? 'text-rose-400 font-semibold' : 'text-emerald-400'
                  }`}
                >
                  {ir.resourcePlan.exceedsBudget ? 'OVER BUDGET' : 'WITHIN BUDGET'}
                </span>
              </div>

              <dl className="grid grid-cols-2 gap-y-1.5 text-xs font-mono tabular-nums">
                <dt className="text-slate-400">1. Delay Buffers (Float32 stereo)</dt>
                <dd className="text-right text-slate-100">{formatBytes(ir.resourcePlan.dspDelayBufferBytes)}</dd>
                <dt className="text-slate-400">2. Scalar State Slots</dt>
                <dd className="text-right text-slate-100">{formatBytes(ir.resourcePlan.logicalStateBytes)}</dd>
                <dt className="text-slate-400">3. Logical Signal Slots ({ir.resourcePlan.signalSlotCount})</dt>
                <dd className="text-right text-slate-100">{formatBytes(ir.resourcePlan.logicalSignalSlotBytes)}</dd>
                <dt className="text-slate-200 font-semibold pt-1 border-t border-slate-800">Total Logical DSP Memory</dt>
                <dd className="text-right text-cyan-300 font-semibold pt-1 border-t border-slate-800">
                  {formatBytes(ir.resourcePlan.totalLogicalDspBytes)}
                </dd>
                <dt className="text-slate-400">Estimated JS Runtime Overhead</dt>
                <dd className="text-right text-slate-300">
                  {formatBytes(ir.resourcePlan.estimatedJsRuntimeOverheadBytes)}
                </dd>
                <dt className="text-slate-400">Estimated Total JS Working Set</dt>
                <dd className="text-right text-slate-200">
                  {formatBytes(ir.resourcePlan.estimatedTotalJsWorkingSetBytes)}
                </dd>
                <dt className="text-slate-400">Conceptual Compiled Backend (aliased)</dt>
                <dd className="text-right text-slate-200">
                  {formatBytes(ir.resourcePlan.conceptualCompiledBackendBytes)}
                </dd>
                <dt className="text-slate-400">Slot Aliasing Estimate</dt>
                <dd className="text-right text-slate-300">
                  {ir.resourcePlan.signalSlotCount} -&gt; {ir.resourcePlan.conceptualAliasedSignalSlotCount} regs (saves{' '}
                  {formatBytes(ir.resourcePlan.conceptualSignalSlotSavingsBytes)})
                </dd>
              </dl>

              <p className="text-[11px] text-slate-500 leading-relaxed pt-1 border-t border-slate-800/80">
                {ir.resourcePlan.disclaimer}
              </p>
            </div>

            {/* Buffer Slots Table */}
            <div className="space-y-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Circular Delay Buffers ({ir.bufferSlots.length})
              </h3>
              {ir.bufferSlots.length === 0 ? (
                <div className="text-xs text-slate-500 border border-slate-800 rounded-md p-3">
                  No circular delay buffers required by this graph.
                </div>
              ) : (
                <div className="border border-slate-800 rounded-md overflow-hidden">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-950/80 text-[10px] uppercase tracking-wider text-slate-500 border-b border-slate-800">
                      <tr>
                        <th className="py-2 px-2.5">Node</th>
                        <th className="py-2 px-2.5">Type</th>
                        <th className="py-2 px-2.5 text-right">Req + Margin</th>
                        <th className="py-2 px-2.5 text-right">Capacity</th>
                        <th className="py-2 px-2.5 text-right">Bytes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                      {ir.bufferSlots.map((b) => (
                        <tr key={b.id} className="hover:bg-slate-800/30">
                          <td className="py-1.5 px-2.5 text-slate-200 truncate max-w-[140px]" title={b.nodeId}>
                            {b.nodeId}
                          </td>
                          <td className="py-1.5 px-2.5 text-slate-400">{b.nodeType}</td>
                          <td className="py-1.5 px-2.5 text-right text-slate-300">
                            {b.requestedDelayMs.toFixed(1)}+{b.modulationMarginMs.toFixed(1)} ms
                          </td>
                          <td className="py-1.5 px-2.5 text-right text-slate-300">
                            {b.capacitySamples.toLocaleString('en-US')} smp
                          </td>
                          <td className="py-1.5 px-2.5 text-right text-cyan-300">
                            {formatBytes(b.allocatedBytes)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Static Per-Sample Op-Count Inventory */}
            <div className="bg-slate-950/50 border border-slate-800 rounded-md p-3.5 space-y-3">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Per-Sample Static Operation Inventory
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono tabular-nums">
                {[
                  ['Add / Sub', ir.resourcePlan.computationalCost.addSubOpsPerSample],
                  ['Multiply', ir.resourcePlan.computationalCost.mulOpsPerSample],
                  ['Buf Reads', ir.resourcePlan.computationalCost.bufferReadsPerSample],
                  ['Buf Writes', ir.resourcePlan.computationalCost.bufferWritesPerSample],
                  ['Interpolations', ir.resourcePlan.computationalCost.interpolationsPerSample],
                  ['Matrix MACs', ir.resourcePlan.computationalCost.matrixMulOpsPerSample],
                  ['Transcendentals', ir.resourcePlan.computationalCost.transcendentalOpsPerSample],
                  ['Dyn Coeff Upd', ir.resourcePlan.computationalCost.dynamicCoeffUpdatesPerSample],
                ].map(([label, val]) => (
                  <div key={String(label)} className="bg-slate-900 border border-slate-800 rounded p-2">
                    <div className="text-[10px] text-slate-500">{label}</div>
                    <div className="text-sm font-semibold text-slate-100 mt-0.5">{val}</div>
                  </div>
                ))}
              </div>
              {ir.resourcePlan.computationalCost.hasDataDependentOperations && (
                <div className="text-[11px] font-mono text-amber-300/90">
                  Data-dependent nodes: {ir.resourcePlan.computationalCost.dataDependentNodeIds.join(', ')}
                </div>
              )}
              <p className="text-[11px] text-slate-500 leading-relaxed">
                {ir.resourcePlan.computationalCost.disclaimer}
              </p>
            </div>
          </div>
        )}

        {/* DIAGNOSTICS TAB */}
        {activeTab === 'diagnostics' && (
          <div className="space-y-4">
            {ir && ir.dependencyAnalysis.algebraicCycles.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-fuchsia-300">
                  Algebraic Cycles ({ir.dependencyAnalysis.algebraicCycles.length})
                </h3>
                {ir.dependencyAnalysis.algebraicCycles.map((cyc) => (
                  <div
                    key={cyc.id}
                    data-testid="compiler-algebraic-cycle-item"
                    className="border border-fuchsia-700/50 bg-fuchsia-950/20 rounded-md p-3 space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between font-mono text-[11px]">
                      <span className="text-fuchsia-300 font-semibold">{cyc.id}</span>
                      <span className="text-slate-400">
                        {cyc.nodeIds.length} nodes · {cyc.edgeIds.length} edges
                        {cyc.involvesCvDependency ? ' · CV' : ''}
                        {cyc.involvesBypassedNode ? ' · BYPASS' : ''}
                        {cyc.involvesMacroExpandedNode ? ' · MACRO' : ''}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-100 bg-slate-950/80 border border-slate-800 rounded p-2 break-all">
                      {cyc.cyclePath.join(' -> ')}
                    </div>
                    <p className="text-slate-300 leading-relaxed">{cyc.explanation}</p>
                    <div className="text-slate-400 space-y-1 pt-1 border-t border-fuchsia-900/40">
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">Suggested Fixes (non-mutating)</div>
                      {cyc.suggestions.map((sug, idx) => (
                        <div key={idx} className="text-slate-300">
                          - {sug}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                All Compiler Diagnostics ({compilerResult?.diagnostics.length ?? 0})
              </h3>
              {!compilerResult || compilerResult.diagnostics.length === 0 ? (
                <div className="border border-emerald-800/40 bg-emerald-950/20 rounded-md p-3 text-xs text-emerald-300 flex items-center gap-2">
                  <CheckCircle2 size={14} />
                  <span>Zero compiler errors or warnings. Graph is causally valid under causal_topological_v1.</span>
                </div>
              ) : (
                <div className="space-y-2">
                  {compilerResult.diagnostics.map((d, idx) => {
                    const tone =
                      d.severity === 'error'
                        ? 'border-rose-800/50 bg-rose-950/20 text-rose-200'
                        : d.severity === 'warning'
                          ? 'border-amber-800/50 bg-amber-950/20 text-amber-200'
                          : 'border-slate-700 bg-slate-950/60 text-slate-300';
                    const Icon =
                      d.severity === 'error'
                        ? AlertCircle
                        : d.severity === 'warning'
                          ? AlertTriangle
                          : Info;
                    return (
                      <div key={`${d.code}-${idx}`} className={`border rounded-md p-3 text-xs space-y-1.5 ${tone}`}>
                        <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                          <span className="inline-flex items-center gap-1.5 font-semibold">
                            <Icon size={13} />
                            {d.code}
                          </span>
                          <span className="uppercase opacity-80">{d.severity}</span>
                        </div>
                        <p className="leading-relaxed opacity-95">{d.message}</p>
                        {(d.nodeIds.length > 0 || d.edgeIds.length > 0) && (
                          <div className="font-mono text-[10px] opacity-80">
                            {d.nodeIds.length > 0 ? `Nodes: ${d.nodeIds.join(', ')}` : ''}
                            {d.nodeIds.length > 0 && d.edgeIds.length > 0 ? ' · ' : ''}
                            {d.edgeIds.length > 0 ? `Edges: ${d.edgeIds.join(', ')}` : ''}
                          </div>
                        )}
                        {d.suggestion && (
                          <div className="text-[11px] opacity-90 pt-1 border-t border-white/10">
                            Suggestion: {d.suggestion}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

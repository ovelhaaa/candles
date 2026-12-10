/**
 * Compact Expandable Runtime Performance Monitor — Candles M2.3 (M2.3.30)
 *
 * Displays honest real-time AudioWorklet telemetry:
 *   - Selected vs Active Engine & Lifecycle State
 *   - Render-Quantum Budget Fraction (avg / max / budget ms — NEVER fabricated CPU %)
 *   - Explicit disclosure if AudioWorklet high-resolution clock is unavailable (`clockAvailable === false`)
 *   - Delay buffer memory, active vs pending plan revision, state transfer & transition strategy
 *   - Faults, buffer limit events, param latency, and DiagnosticLevel control
 */

import React, { useState } from 'react';
import { Gauge, RefreshCw, X, AlertTriangle } from 'lucide-react';
import { useStore } from '../store';
import { audioEngine } from '../audio/AudioEngine';
import type { DiagnosticLevel } from '../dsp/executor/contract/executorTypes';
import type { WorkletDiagnosticsPayload } from '../audio/protocol';

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

export function PerformanceMonitor() {
  const {
    isPerfMonitorOpen,
    setPerfMonitorOpen,
    runtimeStatus,
    diagnosticLevel,
    setDiagnosticLevel,
  } = useStore();
  const [diagPayload, setDiagPayload] = useState<WorkletDiagnosticsPayload | null>(null);
  const [loadingDiag, setLoadingDiag] = useState(false);

  if (!isPerfMonitorOpen) return null;

  const perf = diagPayload?.performance ?? runtimeStatus.performance;
  const budgetPct =
    perf && perf.clockAvailable && perf.quantumBudgetFraction !== null
      ? perf.quantumBudgetFraction * 100
      : null;

  const handleRefresh = async () => {
    setLoadingDiag(true);
    try {
      const res = await audioEngine.requestWorkletDiagnostics(1500);
      if (res) setDiagPayload(res);
    } finally {
      setLoadingDiag(false);
    }
  };

  return (
    <div
      data-testid="performance-monitor"
      className="fixed top-16 right-4 w-[350px] max-w-[calc(100vw-2rem)] bg-slate-900 border border-slate-700 rounded-xl shadow-2xl z-40 text-xs text-slate-200 overflow-hidden"
    >
      <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800 bg-slate-950/70">
        <div className="flex items-center gap-1.5 font-semibold text-slate-100">
          <Gauge size={14} className="text-cyan-400" />
          <span>Runtime Performance Monitor</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={handleRefresh}
            disabled={loadingDiag}
            data-testid="perf-refresh-btn"
            className="p-1 text-slate-400 hover:text-cyan-300 hover:bg-slate-800 rounded transition-colors cursor-pointer"
            title="Fetch fresh diagnostics from AudioWorklet"
          >
            <RefreshCw size={13} className={loadingDiag ? 'animate-spin' : ''} />
          </button>
          <button
            onClick={() => setPerfMonitorOpen(false)}
            aria-label="Close Performance Monitor"
            className="p-1 text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded transition-colors cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="p-3 space-y-2.5 font-mono text-[11px]">
        <div className="grid grid-cols-2 gap-2">
          <div className="bg-slate-950/70 border border-slate-800 rounded p-2">
            <div className="text-[9px] text-slate-500 uppercase">Active Engine</div>
            <div className="text-slate-100 font-semibold">
              {runtimeStatus.activeEngine === 'causal_topological_v1' ? 'Causal v1' : 'Legacy Jacobi'}
            </div>
          </div>
          <div className="bg-slate-950/70 border border-slate-800 rounded p-2">
            <div className="text-[9px] text-slate-500 uppercase">Lifecycle State</div>
            <div
              className={`font-semibold uppercase ${
                runtimeStatus.runtimeState === 'ACTIVE'
                  ? 'text-emerald-400'
                  : runtimeStatus.runtimeState === 'REJECTED' || runtimeStatus.runtimeState === 'ERROR'
                    ? 'text-rose-400'
                    : 'text-amber-300'
              }`}
            >
              {runtimeStatus.runtimeState}
            </div>
          </div>
        </div>

        {runtimeStatus.activeDiffersFromEditing && (
          <div className="bg-amber-950/40 border border-amber-700/60 rounded p-2 text-[10px] text-amber-200 flex items-start gap-1.5 font-sans">
            <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-400" />
            <span>
              Active audio plan (rev {runtimeStatus.activeGraphRevision}) differs from edited graph (rev{' '}
              {runtimeStatus.editingGraphRevision}). Last valid plan preserved.
            </span>
          </div>
        )}

        {/* Honest Render-Quantum Budget (NEVER fake CPU %) */}
        <div className="bg-slate-950/70 border border-slate-800 rounded p-2 space-y-1">
          <div className="flex items-center justify-between text-[9px] text-slate-400 uppercase">
            <span>Render-Quantum Budget ({perf?.quantumSize ?? 128} smp)</span>
            <span>{perf ? `${perf.quantumBudgetMs.toFixed(2)} ms` : '2.67 ms'}</span>
          </div>
          {perf && perf.clockAvailable && perf.avgQuantumDurationMs !== null ? (
            <>
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-bold text-cyan-300">
                  {budgetPct !== null ? `${budgetPct.toFixed(1)}%` : '—'}
                </span>
                <span className="text-[10px] text-slate-400">
                  avg {perf.avgQuantumDurationMs.toFixed(3)} ms · max {(perf.maxQuantumDurationMs ?? 0).toFixed(3)} ms
                </span>
              </div>
              <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all ${
                    (budgetPct ?? 0) > 75 ? 'bg-rose-500' : (budgetPct ?? 0) > 40 ? 'bg-amber-400' : 'bg-emerald-500'
                  }`}
                  style={{ width: `${Math.min(100, Math.max(2, budgetPct ?? 0))}%` }}
                />
              </div>
            </>
          ) : (
            <div className="text-[10px] text-slate-400 font-sans">
              {perf
                ? 'Worklet high-resolution clock unavailable in this browser AudioWorkletGlobalScope (quanta=' +
                  perf.quantaProcessed +
                  ').'
                : 'Start audio playback to collect real-time render-quantum telemetry.'}
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1.5 text-[10px]">
          <div className="bg-slate-950/60 border border-slate-800 rounded p-1.5">
            <div className="text-slate-500">Plan Memory</div>
            <div className="text-slate-200">{perf ? fmtBytes(perf.memoryBytes) : '—'}</div>
          </div>
          <div className="bg-slate-950/60 border border-slate-800 rounded p-1.5">
            <div className="text-slate-500">Revisions (Act/Pend)</div>
            <div className="text-slate-200">
              {runtimeStatus.activePlanRevision} / {runtimeStatus.pendingPlanRevision ?? '—'}
            </div>
          </div>
          <div className="bg-slate-950/60 border border-slate-800 rounded p-1.5">
            <div className="text-slate-500">Compile / Prepare</div>
            <div className="text-slate-200">
              {runtimeStatus.lastCompileTimeMs !== null ? `${runtimeStatus.lastCompileTimeMs.toFixed(1)}ms` : '—'} /{' '}
              {runtimeStatus.lastPrepareTimeMs !== null ? `${runtimeStatus.lastPrepareTimeMs.toFixed(1)}ms` : '—'}
            </div>
          </div>
          <div className="bg-slate-950/60 border border-slate-800 rounded p-1.5">
            <div className="text-slate-500">Faults / Buf Limits</div>
            <div className={(perf?.faultCount ?? 0) > 0 ? 'text-rose-400 font-bold' : 'text-emerald-400'}>
              {perf?.faultCount ?? 0} / {perf?.bufferLimitCount ?? 0}
            </div>
          </div>
          <div className="bg-slate-950/60 border border-slate-800 rounded p-1.5">
            <div className="text-slate-500">Last Swap Strategy</div>
            <div className="text-slate-200 truncate">{runtimeStatus.lastTransitionStrategy ?? '—'}</div>
          </div>
          <div className="bg-slate-950/60 border border-slate-800 rounded p-1.5">
            <div className="text-slate-500">Param Apply / Audio</div>
            <div className="text-slate-200">
              {perf?.lastParamUpdateApplyMs !== null && perf?.lastParamUpdateApplyMs !== undefined
                ? `${perf.lastParamUpdateApplyMs.toFixed(3)}ms`
                : '—'}{' '}
              · {perf ? fmtBytes(perf.audioAssetBytes) : '0 B'}
            </div>
          </div>
        </div>

        {/* Diagnostic Level Selector */}
        <div className="flex items-center justify-between pt-1 border-t border-slate-800">
          <span className="text-[10px] text-slate-400 font-sans">Worklet Diagnostics</span>
          <select
            data-testid="perf-diagnostic-level"
            value={diagnosticLevel}
            onChange={(e) => setDiagnosticLevel(e.target.value as DiagnosticLevel)}
            className="bg-slate-950 border border-slate-700 rounded px-2 py-0.5 text-[10px] text-slate-200 font-mono"
          >
            <option value="off">off (hot-path minimal)</option>
            <option value="normal">normal</option>
            <option value="diagnostic">diagnostic</option>
            <option value="qualification">qualification</option>
          </select>
        </div>
      </div>
    </div>
  );
}

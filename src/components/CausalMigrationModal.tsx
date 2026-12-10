/**
 * Explicit "Upgrade to Causal Execution" Migration Workflow — Candles M2.3 (M2.3.16)
 *
 * Guarantees:
 *   - NEVER auto-migrates legacy projects silently
 *   - Preserves original graph untouched; never auto-inserts unit delays or deletes edges
 *   - Compiles graph under `causal_topological_v1` and highlights algebraic cycles if present
 *   - Offers direct Legacy × Causal acoustic & Audible A/B preview before user confirmation
 *   - Allows explicit confirmation or reverting back to `legacy_jacobi_1sample` at any time
 */

import React, { useEffect, useMemo, useState } from 'react';
import { X, ArrowUpRight, AlertTriangle, CheckCircle2, Play, Square, Volume2, RotateCcw } from 'lucide-react';
import { useStore } from '../store';
import { analyzeProjectCausalMigration } from '../project/projectFormat';
import { compareLegacyVsCausal, LegacyVsCausalComparison } from '../dsp/analysis';
import { audioEngine, AudibleABState } from '../audio/AudioEngine';

export function CausalMigrationModal() {
  const {
    isMigrationModalOpen,
    setMigrationModalOpen,
    nodes,
    edges,
    macros,
    currentPresetName,
    runtimeEngine,
    conservativeCausality,
    setRuntimeEngine,
    compileActiveGraph,
  } = useStore();

  const [preview, setPreview] = useState<LegacyVsCausalComparison | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [isRunningPreview, setIsRunningPreview] = useState(false);
  const [abState, setAbState] = useState<AudibleABState>(() => audioEngine.getAudibleABState());

  useEffect(() => {
    return audioEngine.addAudibleABListener(setAbState);
  }, []);

  useEffect(() => {
    if (!isMigrationModalOpen) {
      setPreview(null);
      setPreviewError(null);
      if (audioEngine.getAudibleABState().isPlaying) {
        audioEngine.stopAudibleAB();
      }
    } else {
      // Refresh canvas algebraic cycle highlights without mutating the graph
      compileActiveGraph();
    }
  }, [isMigrationModalOpen, compileActiveGraph]);

  const migrationAnalysis = useMemo(() => {
    if (!isMigrationModalOpen) return null;
    return analyzeProjectCausalMigration(
      { nodes, edges, macros, name: currentPresetName },
      48000,
      conservativeCausality,
    );
  }, [isMigrationModalOpen, nodes, edges, macros, currentPresetName, conservativeCausality]);

  if (!isMigrationModalOpen || !migrationAnalysis) return null;

  const handleRunPreview = async () => {
    setIsRunningPreview(true);
    setPreviewError(null);
    await new Promise((r) => setTimeout(r, 10));
    try {
      const res = compareLegacyVsCausal(
        {
          nodes: nodes as any,
          edges: edges as any,
          macros: macros as any,
          presetName: currentPresetName,
        },
        {
          sampleRate: 48000,
          durationSec: 3.0,
          limiterMode: 'off',
          channelMode: 'dual-mono',
          conservativeCausality,
        },
      );
      if (res.ok === false) {
        setPreviewError(res.reason);
      } else {
        setPreview(res);
      }
    } catch (err: any) {
      setPreviewError(err?.message || 'Comparison preview failed.');
    } finally {
      setIsRunningPreview(false);
    }
  };

  const handlePlayAB = async (slot: 'A' | 'B') => {
    if (!preview) return;
    await audioEngine.startAudibleAB({
      aL: preview.legacyResult.render.channelL,
      aR: preview.legacyResult.render.channelR,
      bL: preview.causalResult.render.channelL,
      bR: preview.causalResult.render.channelR,
      sampleRate: preview.legacyResult.render.sampleRate,
      labelA: 'Legacy Jacobi',
      labelB: 'Causal Topological v1',
      initialSlot: slot,
      levelMatched: abState.levelMatched,
    });
  };

  const handleConfirmUpgrade = () => {
    if (!migrationAnalysis.canMigrate) return;
    audioEngine.stopAudibleAB();
    setRuntimeEngine('causal_topological_v1');
    setMigrationModalOpen(false);
  };

  const handleRevertToLegacy = () => {
    audioEngine.stopAudibleAB();
    setRuntimeEngine('legacy_jacobi_1sample');
    setMigrationModalOpen(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75">
      <div
        data-testid="causal-migration-modal"
        className="w-full max-w-xl bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl overflow-hidden text-xs text-slate-200"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-800 bg-slate-950/60">
          <div className="flex items-center gap-2">
            <ArrowUpRight size={17} className="text-emerald-400" />
            <h2 className="text-sm font-bold text-slate-100">
              Upgrade to Causal Execution (causal_topological_v1)
            </h2>
          </div>
          <button
            onClick={() => setMigrationModalOpen(false)}
            aria-label="Close Upgrade Modal"
            className="p-1.5 text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded-lg"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          <div className="bg-slate-950/70 border border-slate-800 rounded-lg p-3 space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Active Patch</span>
              <span className="font-semibold text-slate-100">{currentPresetName}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Current Runtime Semantics</span>
              <span className="font-mono text-amber-300">{runtimeEngine}</span>
            </div>
            <p className="text-[11px] text-slate-400 pt-1 leading-relaxed">
              Your original graph is preserved untouched. Switching to{' '}
              <code className="font-mono text-emerald-300">causal_topological_v1</code> eliminates implicit
              1-sample-per-edge latency and executes nodes in deterministic topological order.
            </p>
          </div>

          {/* Compilation Check Result */}
          {migrationAnalysis.canMigrate ? (
            <div className="bg-emerald-950/35 border border-emerald-700/60 rounded-lg p-3 space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
                <CheckCircle2 size={15} />
                <span>Causally Compilable (Zero Algebraic Cycles)</span>
              </div>
              <div className="font-mono text-[11px] text-slate-300">
                IR v{migrationAnalysis.compileResult.ir?.irSchemaVersion ?? 2} ·{' '}
                {migrationAnalysis.compileResult.ir?.operations.length ?? 0} operations · sig{' '}
                {migrationAnalysis.compileResult.ir?.signatures.compilationSignature.slice(0, 12)}
              </div>
              {migrationAnalysis.warnings.map((w, i) => (
                <p key={i} className="text-[11px] text-amber-200/85 leading-snug">
                  • {w}
                </p>
              ))}
            </div>
          ) : (
            <div
              data-testid="migration-blocked-cycles"
              className="bg-rose-950/40 border border-rose-700/60 rounded-lg p-3 space-y-2"
            >
              <div className="flex items-center gap-1.5 font-semibold text-rose-300">
                <AlertTriangle size={15} />
                <span>
                  Upgrade Blocked: {migrationAnalysis.algebraicCycles.length} Algebraic Cycle(s) Detected
                </span>
              </div>
              <p className="text-[11px] text-rose-200/90 leading-relaxed">
                Candles never silently inserts unit delays or removes connections. Cycle nodes are highlighted on
                the canvas — add an explicit delay or state-bearing module in the feedback path, or remain on{' '}
                <code className="font-mono">legacy_jacobi_1sample</code>.
              </p>
              <div className="space-y-1 font-mono text-[10px]">
                {migrationAnalysis.algebraicCycles.map((c) => (
                  <div key={c.cycleId} className="bg-slate-950/70 border border-rose-800/50 rounded p-2">
                    <div className="text-rose-300 font-semibold">{c.cycleId}: {c.nodeIds.join(' -> ')}</div>
                    <div className="text-slate-400">{c.explanation}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Optional Acoustic & Audible A/B Preview */}
          {migrationAnalysis.canMigrate && (
            <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-200">Legacy × Causal Preview (3s Impulse, Limiter OFF)</span>
                <button
                  onClick={handleRunPreview}
                  disabled={isRunningPreview}
                  data-testid="migration-run-preview"
                  className="px-2.5 py-1 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded text-[11px] font-semibold"
                >
                  {isRunningPreview ? 'Comparing...' : preview ? 'Re-run Preview' : 'Compare Legacy × Causal'}
                </button>
              </div>

              {previewError && (
                <div className="text-rose-300 text-[11px]">{previewError}</div>
              )}

              {preview && (
                <div className="space-y-2">
                  <div className="grid grid-cols-3 gap-2 font-mono text-[10px]">
                    <div className="bg-slate-900 border border-slate-800 rounded p-2">
                      <div className="text-slate-500">Onset Δ</div>
                      <div className="text-emerald-300 font-bold">
                        {preview.summary.onsetDeltaSamples} smp ({preview.summary.onsetDeltaMs.toFixed(2)} ms)
                      </div>
                    </div>
                    <div className="bg-slate-900 border border-slate-800 rounded p-2">
                      <div className="text-slate-500">Energy Δ</div>
                      <div className="text-slate-200 font-bold">
                        {preview.summary.energyDeltaPct !== null
                          ? `${preview.summary.energyDeltaPct >= 0 ? '+' : ''}${preview.summary.energyDeltaPct.toFixed(2)}%`
                          : '—'}
                      </div>
                    </div>
                    <div className="bg-slate-900 border border-slate-800 rounded p-2">
                      <div className="text-slate-500">RMS Match (B)</div>
                      <div className="text-slate-200 font-bold">
                        {preview.summary.levelMatchCausalGainDb >= 0 ? '+' : ''}
                        {preview.summary.levelMatchCausalGainDb.toFixed(2)} dB
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Volume2 size={13} className="text-emerald-400 shrink-0" />
                    {!abState.isPlaying ? (
                      <button
                        onClick={() => handlePlayAB('A')}
                        className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[11px] font-semibold flex items-center gap-1"
                      >
                        <Play size={11} /> Play A/B
                      </button>
                    ) : (
                      <button
                        onClick={() => audioEngine.stopAudibleAB()}
                        className="px-2.5 py-1 bg-rose-600 hover:bg-rose-500 text-white rounded text-[11px] font-semibold flex items-center gap-1"
                      >
                        <Square size={11} /> Stop
                      </button>
                    )}
                    <button
                      onClick={() => (abState.isPlaying ? audioEngine.switchAudibleABSlot('A') : handlePlayAB('A'))}
                      className={`px-2 py-1 rounded text-[11px] font-mono border ${
                        abState.activeSlot === 'A'
                          ? 'bg-amber-600/25 border-amber-500 text-amber-200'
                          : 'bg-slate-800 border-slate-700 text-slate-400'
                      }`}
                    >
                      A: Legacy
                    </button>
                    <button
                      onClick={() => (abState.isPlaying ? audioEngine.switchAudibleABSlot('B') : handlePlayAB('B'))}
                      className={`px-2 py-1 rounded text-[11px] font-mono border ${
                        abState.activeSlot === 'B'
                          ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200'
                          : 'bg-slate-800 border-slate-700 text-slate-400'
                      }`}
                    >
                      B: Causal
                    </button>
                    <label className="ml-auto flex items-center gap-1 text-[10px] font-mono text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={abState.levelMatched}
                        onChange={(e) => audioEngine.setAudibleABLevelMatched(e.target.checked)}
                        className="accent-emerald-500"
                      />
                      <span>RMS Match</span>
                    </label>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between px-5 py-3 border-t border-slate-800 bg-slate-950/60">
          {runtimeEngine === 'causal_topological_v1' ? (
            <button
              onClick={handleRevertToLegacy}
              data-testid="migration-revert-legacy"
              className="px-3 py-1.5 bg-amber-900/50 hover:bg-amber-800/60 border border-amber-700/60 text-amber-200 rounded-lg font-semibold flex items-center gap-1.5"
            >
              <RotateCcw size={13} />
              <span>Revert to Legacy Jacobi</span>
            </button>
          ) : (
            <button
              onClick={() => setMigrationModalOpen(false)}
              className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg font-semibold"
            >
              Keep Legacy
            </button>
          )}

          <button
            onClick={handleConfirmUpgrade}
            disabled={!migrationAnalysis.canMigrate}
            data-testid="migration-confirm-causal"
            className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-lg font-semibold flex items-center gap-1.5"
          >
            <ArrowUpRight size={14} />
            <span>
              {runtimeEngine === 'causal_topological_v1'
                ? 'Stay on Causal v1'
                : 'Confirm Upgrade to Causal'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

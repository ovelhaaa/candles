import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  X,
  Play,
  Square,
  Download,
  Camera,
  AlertTriangle,
  GitCompare,
  Trash2,
  RotateCw,
  Volume2,
} from 'lucide-react';
import { audioEngine, AudibleABState } from '../audio/AudioEngine';
import { useStore } from '../store';
import { TemporalSemantics } from '../dsp/compiler/contract/temporalSemantics';
import {
  AnalysisChannelMode,
  AnalysisResult,
  AnalysisSnapshot,
  CsvExportDataset,
  DecayMetric,
  ExcitationKind,
  LegacyVsCausalComparison,
  LimiterAnalysisMode,
  SpectrogramChannelMode,
  compareAnalysisSnapshots,
  compareLegacyVsCausal,
  computeMultichannelSpectrogram,
  createAnalysisSnapshot,
  exportAnalysisCsv,
  exportAnalysisJson,
  exportAnalysisWav,
  isReproducibleSnapshot,
  rerunReproducibleSnapshot,
} from '../dsp/analysis';
import { acousticAnalysisClient } from '../dsp/analysis/render/analysisClient';
import { RenderProgress } from '../dsp/analysis/render/offlineRenderer';
import {
  EchoDensityCanvas,
  EdcDecayCanvas,
  ImpulseWaveformCanvas,
  OctaveRt60Canvas,
  SpectrogramCanvas,
  SpectrumCanvas,
  StereoCorrCanvas,
} from './analysis/AnalysisCharts';
import { ListeningQualificationTab } from './analysis/ListeningQualificationTab';

type AnalysisTab =
  | 'overview'
  | 'ir'
  | 'decay'
  | 'frequency'
  | 'stereo'
  | 'density'
  | 'diagnostics'
  | 'compare'
  | 'listening';

function fmtSec(m: DecayMetric | undefined): string {
  if (!m || !m.valid || m.valueSec === null) return '— (invalid)';
  return `${m.valueSec.toFixed(2)}s`;
}

function fmtNum(v: number | null | undefined, digits = 2, suffix = ''): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${v.toFixed(digits)}${suffix}`;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function AnalysisPanel() {
  const isAnalysisOpen = useStore((s) => s.isAnalysisOpen);
  const setAnalysisOpen = useStore((s) => s.setAnalysisOpen);
  const nodes = useStore((s) => s.nodes);
  const edges = useStore((s) => s.edges);
  const macros = useStore((s) => s.macros);
  const currentPresetName = useStore((s) => s.currentPresetName);
  const analysisConfig = useStore((s) => s.analysisConfig);
  const setAnalysisConfig = useStore((s) => s.setAnalysisConfig);
  const snapshots = useStore((s) => s.analysisSnapshots);
  const addSnapshot = useStore((s) => s.addAnalysisSnapshot);
  const removeSnapshot = useStore((s) => s.removeAnalysisSnapshot);

  const [activeTab, setActiveTab] = useState<AnalysisTab>('overview');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [progress, setProgress] = useState<RenderProgress | null>(null);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [irZoom, setIrZoom] = useState(1);
  const [fitOverlay, setFitOverlay] = useState<'edt' | 't20' | 't30'>('t20');
  const [snapName, setSnapName] = useState('');
  const [compareAId, setCompareAId] = useState<string>('');
  const [compareBId, setCompareBId] = useState<string>('');
  const [stftChannelMode, setStftChannelMode] = useState<SpectrogramChannelMode>(
    analysisConfig.spectrogramChannel ?? 'combinedEnergy',
  );
  const [semanticsComparison, setSemanticsComparison] = useState<LegacyVsCausalComparison | null>(null);
  const [abPlayback, setAbPlayback] = useState<AudibleABState>(() => audioEngine.getAudibleABState());

  useEffect(() => {
    const unsub = audioEngine.addAudibleABListener((st) => setAbPlayback(st));
    return () => {
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!isAnalysisOpen && abPlayback.isPlaying) {
      audioEngine.stopAudibleAB();
    }
  }, [isAnalysisOpen, abPlayback.isPlaying]);

  const activeStft = useMemo(() => {
    if (!result?.spectral?.stft) return undefined;
    if (result.spectral.stft.channelMode === stftChannelMode) {
      return result.spectral.stft;
    }
    return computeMultichannelSpectrogram(
      result.render.channelL,
      result.render.channelR,
      result.render.sampleRate,
      {
        channelMode: stftChannelMode,
        stftFftSize: result.spectral.stft.fftSize,
        stftHopSize: result.spectral.stft.hopSize,
      },
    );
  }, [result, stftChannelMode]);

  const comparison = useMemo(() => {
    const a = snapshots.find((s) => s.id === compareAId) ?? snapshots[1];
    const b = snapshots.find((s) => s.id === compareBId) ?? snapshots[0];
    if (!a || !b || a.id === b.id) return null;
    return compareAnalysisSnapshots(a, b);
  }, [snapshots, compareAId, compareBId]);

  const handleRerunSnapshot = (snap: AnalysisSnapshot) => {
    try {
      setAnalysisError(null);
      const rerun = rerunReproducibleSnapshot(snap);
      setResult(rerun.rerunResult);
      const diffStr =
        rerun.maxMetricAbsDiff === null
          ? 'n/a (indeterminate)'
          : rerun.maxMetricAbsDiff.toExponential(2);
      setExportNotice(
        `Re-ran "${snap.name}" [${rerun.rerunModeUsed}] in isolation (sig: ${rerun.exactGraphSignatureMatch ? 'exact' : 'diff'}, outcome: ${rerun.comparisonOutcome}, max diff: ${diffStr}). Editor graph untouched.`,
      );
    } catch (err: any) {
      setAnalysisError(err?.message || 'Failed to re-run snapshot.');
    }
  };

  const handleCompareLegacyVsCausal = async () => {
    setIsAnalyzing(true);
    setAnalysisError(null);
    setExportNotice(null);
    setProgress({ phase: 'rendering', progress: 0.15, message: 'Comparing Legacy Jacobi vs Causal Topological v1...' });
    await new Promise((r) => setTimeout(r, 10));
    try {
      const cmp = compareLegacyVsCausal(
        {
          nodes: nodes as any,
          edges: edges as any,
          macros: macros as any,
          presetName: currentPresetName,
        },
        analysisConfig,
      );
      if (cmp.ok === false) {
        setAnalysisError(cmp.reason);
      } else {
        setSemanticsComparison(cmp);
        setResult(cmp.causalResult);
        setActiveTab('compare');
        setExportNotice(
          `Legacy × Causal complete: onset Δ=${cmp.summary.onsetDeltaSamples} samples (${cmp.summary.onsetDeltaMs.toFixed(3)} ms), RMS match=${cmp.summary.levelMatchCausalGainDb >= 0 ? '+' : ''}${cmp.summary.levelMatchCausalGainDb.toFixed(2)} dB.`,
        );
      }
    } catch (err: any) {
      setAnalysisError(err?.message || 'Legacy vs Causal comparison failed.');
    } finally {
      setIsAnalyzing(false);
      setProgress(null);
    }
  };

  const handlePlayAudibleAB = async (slot: 'A' | 'B' = 'A') => {
    if (!semanticsComparison) return;
    try {
      await audioEngine.startAudibleAB({
        aL: semanticsComparison.legacyResult.render.channelL,
        aR: semanticsComparison.legacyResult.render.channelR,
        bL: semanticsComparison.causalResult.render.channelL,
        bR: semanticsComparison.causalResult.render.channelR,
        sampleRate: semanticsComparison.legacyResult.render.sampleRate,
        labelA: 'Legacy Jacobi',
        labelB: 'Causal Topological v1',
        initialSlot: slot,
        levelMatched: abPlayback.levelMatched,
      });
    } catch (err: any) {
      setAnalysisError(err?.message || 'Audible A/B playback failed.');
    }
  };

  const handleRun = async () => {
    setIsAnalyzing(true);
    setAnalysisError(null);
    setExportNotice(null);
    setProgress({ phase: 'rendering', progress: 0.02, message: 'Starting offline worker...' });

    try {
      const res = await acousticAnalysisClient.run(
        {
          nodes: nodes as any,
          edges: edges as any,
          macros: macros as any,
          presetName: currentPresetName,
        },
        analysisConfig,
        (p) => setProgress(p),
      );
      setResult(res);
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        setAnalysisError(err?.message || 'Acoustic analysis failed.');
      }
    } finally {
      setIsAnalyzing(false);
      setProgress(null);
    }
  };

  const handleCancel = () => {
    acousticAnalysisClient.cancel();
    setIsAnalyzing(false);
    setProgress(null);
  };

  const handleSaveSnapshot = () => {
    if (!result) return;
    const snap = createAnalysisSnapshot(result, snapName || `${currentPresetName} #${snapshots.length + 1}`);
    addSnapshot(snap);
    setSnapName('');
    setExportNotice(`Saved snapshot "${snap.name}" (sig ${snap.graphSignature.slice(0, 8)}).`);
  };

  const handleExportJson = () => {
    if (!result) return;
    const text = exportAnalysisJson(result);
    triggerDownload(new Blob([text], { type: 'application/json' }), `candles_analysis_${result.provenance.graphSignature.slice(0, 8)}.json`);
  };

  const handleExportCsv = (dataset: CsvExportDataset) => {
    if (!result) return;
    const text = exportAnalysisCsv(result, dataset);
    triggerDownload(new Blob([text], { type: 'text/csv' }), `candles_${dataset}_${result.provenance.graphSignature.slice(0, 8)}.csv`);
  };

  const handleExportWav = (format: 'float32' | 'pcm16', includeMatrix = false) => {
    if (!result) return;
    const wav = exportAnalysisWav(result, format, includeMatrix);
    const suffix = includeMatrix ? 'matrix4ch' : 'stereo';
    triggerDownload(
      new Blob([wav.buffer], { type: 'audio/wav' }),
      `candles_ir_${suffix}_${format}_${result.render.sampleRate}hz.wav`,
    );
    if (wav.warnings.length > 0) {
      setExportNotice(wav.warnings.join(' '));
    } else {
      setExportNotice(`Exported ${format.toUpperCase()} WAV (${wav.numChannels}ch, ${wav.sampleRate} Hz).`);
    }
  };

  if (!isAnalysisOpen) return null;

  const tabs: { id: AnalysisTab; label: string }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'ir', label: 'IR' },
    { id: 'decay', label: 'Decay' },
    { id: 'frequency', label: 'Frequency' },
    { id: 'stereo', label: 'Stereo' },
    { id: 'density', label: 'Density' },
    { id: 'diagnostics', label: 'Diagnostics' },
    { id: 'compare', label: `A/B (${snapshots.length})` },
    { id: 'listening', label: 'Listening' },
  ];

  const badgeTone = (cls: string) =>
    cls === 'LTI'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
      : cls === 'LTV'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : cls === 'NONLINEAR'
          ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
          : 'bg-slate-700 text-slate-300 border-slate-600';

  return (
    <>
      <div
        className="fixed inset-0 bg-slate-950/70 z-40 transition-opacity"
        onClick={() => setAnalysisOpen(false)}
      />
      <div
        data-testid="analysis-panel"
        className="fixed inset-x-0 bottom-0 sm:top-0 sm:left-auto sm:right-0 sm:w-[560px] sm:h-full bg-slate-900 border-t sm:border-t-0 sm:border-l border-slate-700 sm:bottom-auto shadow-2xl z-50 flex flex-col rounded-t-3xl sm:rounded-none max-h-[90vh] sm:max-h-full"
      >
        {/* Header */}
        <div className="flex justify-between items-center px-4 py-3 border-b border-slate-800">
          <div className="flex items-center space-x-2">
            <Activity className="text-blue-400" size={18} />
            <h2 className="font-bold text-slate-100 uppercase tracking-widest text-xs">
              Acoustic Validation Lab
            </h2>
            {result && (
              <span
                data-testid="analysis-semantics-badge"
                className={`text-[10px] font-mono px-2 py-0.5 rounded border ${
                  result.provenance.temporalSemantics === 'causal_topological_v1'
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    : 'bg-slate-700/80 text-slate-300 border-slate-600'
                }`}
              >
                {result.provenance.temporalSemantics === 'causal_topological_v1' ? 'CAUSAL v1' : 'LEGACY'}
              </span>
            )}
            {result && (
              <span className={`text-[10px] font-mono px-2 py-0.5 rounded border ${badgeTone(result.system.classification)}`}>
                {result.system.classification}
              </span>
            )}
            {result && result.measurementValidity !== 'valid' && (
              <span
                data-testid="measurement-validity-badge"
                className={`text-[10px] font-mono px-2 py-0.5 rounded border ${
                  result.measurementValidity === 'invalid'
                    ? 'bg-rose-500/20 text-rose-200 border-rose-500/40'
                    : 'bg-amber-500/15 text-amber-200 border-amber-500/30'
                }`}
                title={result.validityReasons.join(' | ')}
              >
                {result.measurementValidity === 'invalid' ? 'INVALID' : 'CAVEATS'}
              </span>
            )}
          </div>
          <button
            onClick={() => setAnalysisOpen(false)}
            aria-label="Close analysis panel"
            className="p-1.5 hover:bg-slate-800 rounded-full transition-colors text-slate-400"
          >
            <X size={18} />
          </button>
        </div>

        {/* Configuration Controls */}
        <div className="px-4 py-3 border-b border-slate-800/80 bg-slate-950/40 space-y-2.5">
          <div className="grid grid-cols-3 gap-2 text-[11px]">
            <label className="space-y-1">
              <span className="text-slate-400 block">Sample Rate</span>
              <select
                value={analysisConfig.sampleRate}
                onChange={(e) => setAnalysisConfig({ sampleRate: Number(e.target.value) })}
                className="w-full bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-slate-200 font-mono"
              >
                <option value={44100}>44.1 kHz</option>
                <option value={48000}>48.0 kHz</option>
                <option value={96000}>96.0 kHz</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400 block">Duration</span>
              <select
                value={analysisConfig.adaptiveCapture?.enabled ? 'adaptive' : String(analysisConfig.durationSec)}
                onChange={(e) => {
                  if (e.target.value === 'adaptive') {
                    setAnalysisConfig({
                      adaptiveCapture: {
                        enabled: true,
                        initialDurationSec: 5,
                        maxDurationSec: 30,
                        minObservationSec: 1.5,
                        residualEnergyDbThreshold: -65,
                        windowSec: 0.5,
                      },
                    });
                  } else {
                    setAnalysisConfig({
                      durationSec: Number(e.target.value),
                      adaptiveCapture: { ...analysisConfig.adaptiveCapture!, enabled: false },
                    });
                  }
                }}
                className="w-full bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-slate-200 font-mono"
              >
                <option value="1">1s</option>
                <option value="3">3s</option>
                <option value="5">5s</option>
                <option value="10">10s</option>
                <option value="15">15s</option>
                <option value="30">30s</option>
                <option value="60">60s</option>
                <option value="adaptive">Adaptive (5–30s)</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400 block">Channel Mode</span>
              <select
                value={analysisConfig.channelMode}
                onChange={(e) => setAnalysisConfig({ channelMode: e.target.value as AnalysisChannelMode })}
                className="w-full bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-slate-200 font-mono"
              >
                <option value="dual-mono">Dual-Mono (L+R)</option>
                <option value="left">Left Only</option>
                <option value="right">Right Only</option>
                <option value="stereo-matrix">Stereo Matrix (2x2)</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400 block">Excitation</span>
              <select
                value={analysisConfig.excitation.kind}
                onChange={(e) => setAnalysisConfig({ excitation: { ...analysisConfig.excitation, kind: e.target.value as ExcitationKind } })}
                className="w-full bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-slate-200 font-mono"
              >
                <option value="unitImpulse">Unit Impulse</option>
                <option value="scaledImpulse">Scaled Impulse</option>
                <option value="noiseBurstSilence">Noise Burst</option>
                <option value="whiteNoise">White Noise</option>
                <option value="pinkNoise">Pink Noise</option>
                <option value="toneBurst">Tone Burst (1kHz)</option>
                <option value="sine">Sine (1kHz)</option>
                <option value="multitone">Multitone</option>
                <option value="logSineSweep">Log Sweep (Exp)</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400 block">Output Limiter</span>
              <select
                value={analysisConfig.limiterMode}
                onChange={(e) => setAnalysisConfig({ limiterMode: e.target.value as LimiterAnalysisMode })}
                className="w-full bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-slate-200 font-mono"
              >
                <option value="off">OFF (Reference)</option>
                <option value="on">ON (Nonlinear)</option>
                <option value="preset">Preset Default</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-slate-400 block">Amplitude</span>
              <input
                type="number"
                step={0.1}
                min={0.01}
                max={4.0}
                value={analysisConfig.excitation.amplitude}
                onChange={(e) =>
                  setAnalysisConfig({
                    excitation: {
                      ...analysisConfig.excitation,
                      amplitude: Math.max(0.01, Math.min(4.0, parseFloat(e.target.value) || 1.0)),
                    },
                  })
                }
                className="w-full bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-slate-200 font-mono"
              />
            </label>
          </div>

          {/* M2.3.10: Explicit Analysis Execution Semantics (independent of live AudioWorklet engine) */}
          <div className="flex items-center gap-2 text-[11px]">
            <label className="flex items-center gap-1.5 flex-1">
              <span className="text-slate-400 whitespace-nowrap">Analysis Engine</span>
              <select
                data-testid="analysis-semantics-select"
                value={analysisConfig.temporalSemantics ?? 'legacy_jacobi_1sample'}
                onChange={(e) =>
                  setAnalysisConfig({ temporalSemantics: e.target.value as TemporalSemantics })
                }
                className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-slate-200 font-mono"
              >
                <option value="legacy_jacobi_1sample">Legacy Jacobi (1-sample hop)</option>
                <option value="causal_topological_v1">Causal Topological v1</option>
              </select>
            </label>

            {(analysisConfig.temporalSemantics ?? 'legacy_jacobi_1sample') === 'causal_topological_v1' && (
              <label className="flex items-center gap-1.5 text-[10px] text-slate-300 font-mono cursor-pointer select-none">
                <input
                  type="checkbox"
                  data-testid="analysis-conservative-causality"
                  checked={Boolean(analysisConfig.conservativeCausality)}
                  onChange={(e) => setAnalysisConfig({ conservativeCausality: e.target.checked })}
                  className="accent-emerald-500"
                />
                <span>Conservative</span>
              </label>
            )}
          </div>

          <div className="flex items-center gap-2">
            {!isAnalyzing ? (
              <>
                <button
                  onClick={handleRun}
                  data-testid="run-acoustic-analysis"
                  className="flex-1 py-2 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-lg transition-colors flex items-center justify-center space-x-1.5"
                >
                  <Play size={14} />
                  <span>Run Analysis</span>
                </button>
                <button
                  onClick={handleCompareLegacyVsCausal}
                  data-testid="compare-legacy-vs-causal"
                  className="px-2.5 py-2 bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap"
                  title="Run deterministic Legacy Jacobi vs Causal Topological v1 comparison and Audible A/B"
                >
                  <GitCompare size={14} />
                  <span>Legacy × Causal</span>
                </button>
              </>
            ) : (
              <button
                onClick={handleCancel}
                className="flex-1 py-2 bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold rounded-lg transition-colors flex items-center justify-center space-x-1.5"
              >
                <Square size={14} />
                <span>Cancel ({Math.round((progress?.progress ?? 0) * 100)}%)</span>
              </button>
            )}

            <select
              aria-label="Memory Profile"
              value={analysisConfig.memoryProfile}
              onChange={(e) => setAnalysisConfig({ memoryProfile: e.target.value as 'flexible' | 'compact' })}
              className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-2 text-[11px] text-slate-300 font-mono"
            >
              <option value="flexible">Mem: Flexible</option>
              <option value="compact">Mem: Compact</option>
            </select>
          </div>

          {isAnalyzing && progress && (
            <div className="space-y-1">
              <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-500 transition-all duration-150"
                  style={{ width: `${Math.round(progress.progress * 100)}%` }}
                />
              </div>
              <div className="text-[10px] font-mono text-slate-400">{progress.message}</div>
            </div>
          )}
        </div>

        {/* Tabs */}
        <div className="flex overflow-x-auto border-b border-slate-800 px-2 bg-slate-900/80 gap-0.5 shrink-0">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              data-testid={`analysis-tab-${t.id}`}
              className={`px-2.5 py-2 text-[11px] font-semibold whitespace-nowrap border-b-2 transition-colors ${
                activeTab === t.id
                  ? 'border-blue-500 text-blue-400'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Scrollable Body */}
        <div className="p-4 space-y-4 overflow-y-auto flex-1 text-xs text-slate-200">
          {analysisError && (
            <div className="bg-red-950/50 border border-red-800/70 text-red-200 p-3 rounded-lg">
              {analysisError}
            </div>
          )}

          {exportNotice && (
            <div className="bg-blue-950/40 border border-blue-800/60 text-blue-200 p-2.5 rounded-lg text-[11px]">
              {exportNotice}
            </div>
          )}

          {!result && activeTab !== 'compare' && activeTab !== 'listening' && (
            <div className="py-12 text-center text-slate-400 space-y-2">
              <Activity className="mx-auto text-slate-600" size={28} />
              <p>Run an offline deterministic analysis to inspect decay, spectrum, stereo matrix, and echo density.</p>
              <p className="text-[10px] text-slate-500">
                Uses the shared DSP kernel in a dedicated Web Worker with output limiter OFF by default.
              </p>
            </div>
          )}

          {/* TAB: OVERVIEW */}
          {result && activeTab === 'overview' && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-2">
                <div className="bg-slate-800/50 border border-slate-700/60 rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-400 uppercase">EDT (L)</div>
                  <div className="text-lg font-mono font-bold text-sky-400">{fmtSec(result.decayL.edt)}</div>
                  <div className="text-[10px] text-slate-500 font-mono">
                    R² {fmtNum(result.decayL.edt.rSquared, 3)}
                  </div>
                </div>
                <div className="bg-slate-800/50 border border-slate-700/60 rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-400 uppercase">T20 (L)</div>
                  <div className="text-lg font-mono font-bold text-emerald-400">{fmtSec(result.decayL.t20)}</div>
                  <div className="text-[10px] text-slate-500 font-mono">
                    R² {fmtNum(result.decayL.t20.rSquared, 3)}
                  </div>
                </div>
                <div className="bg-slate-800/50 border border-slate-700/60 rounded-lg p-2.5">
                  <div className="text-[10px] text-slate-400 uppercase">T30 (L)</div>
                  <div className="text-lg font-mono font-bold text-indigo-400">{fmtSec(result.decayL.t30)}</div>
                  <div className="text-[10px] text-slate-500 font-mono">
                    R² {fmtNum(result.decayL.t30.rSquared, 3)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-2 text-[11px] font-mono">
                <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2">
                  <div className="text-[9px] text-slate-500">C50</div>
                  <div>{fmtNum(result.decayL.clarity.c50Db, 1, ' dB')}</div>
                </div>
                <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2">
                  <div className="text-[9px] text-slate-500">C80</div>
                  <div>{fmtNum(result.decayL.clarity.c80Db, 1, ' dB')}</div>
                </div>
                <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2">
                  <div className="text-[9px] text-slate-500">Mixing Time</div>
                  <div>{fmtNum(result.echoDensityL?.mixingTimeMs, 1, ' ms')}</div>
                </div>
                <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-2">
                  <div className="text-[9px] text-slate-500">L/R Corr</div>
                  <div>{fmtNum(result.stereo.globalCorrelation, 3)}</div>
                </div>
              </div>

              <EdcDecayCanvas
                timesSec={result.decayL.edcTimesSec}
                edcDbL={result.decayL.edcCurveDb}
                edcDbR={result.decayR.edcCurveDb}
                fitMetric={result.decayL.t20}
              />

              {/* Snapshot & Exports */}
              <div className="bg-slate-800/40 border border-slate-700/60 rounded-lg p-3 space-y-2.5">
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Snapshot label (optional)..."
                    value={snapName}
                    onChange={(e) => setSnapName(e.target.value)}
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-blue-500"
                  />
                  <button
                    onClick={handleSaveSnapshot}
                    data-testid="save-analysis-snapshot"
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-md flex items-center gap-1"
                  >
                    <Camera size={13} />
                    <span>Save Snapshot</span>
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5 text-[10px]">
                  <button onClick={handleExportJson} className="px-2 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded flex items-center gap-1">
                    <Download size={11} /> JSON
                  </button>
                  <button onClick={() => handleExportCsv('edc')} className="px-2 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded">
                    CSV EDC
                  </button>
                  <button onClick={() => handleExportCsv('octaveBands')} className="px-2 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded">
                    CSV Bands
                  </button>
                  <button onClick={() => handleExportCsv('echoDensity')} className="px-2 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded">
                    CSV NED
                  </button>
                  <button onClick={() => handleExportWav('float32', false)} className="px-2 py-1 bg-blue-900/40 hover:bg-blue-800/60 border border-blue-700/60 text-blue-200 rounded">
                    WAV Float32
                  </button>
                  <button onClick={() => handleExportWav('pcm16', false)} className="px-2 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded">
                    WAV PCM16
                  </button>
                  {result.render.transferMatrix && (
                    <button onClick={() => handleExportWav('float32', true)} className="px-2 py-1 bg-indigo-900/40 hover:bg-indigo-800/60 border border-indigo-700/60 text-indigo-200 rounded">
                      WAV 4ch Matrix
                    </button>
                  )}
                </div>
              </div>

              {result.warnings.length > 0 && (
                <div className="bg-amber-950/30 border border-amber-800/50 rounded-lg p-2.5 space-y-1 text-[11px] text-amber-200">
                  <div className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle size={13} /> Scientific Notes & Warnings
                  </div>
                  {result.warnings.slice(0, 5).map((w, idx) => (
                    <div key={idx} className="text-amber-200/80 leading-snug">• {w}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB: IMPULSE RESPONSE */}
          {result && activeTab === 'ir' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Waveform Zoom: <b className="font-mono text-slate-200">{irZoom}x</b></span>
                <input
                  type="range"
                  min={1}
                  max={64}
                  step={1}
                  value={irZoom}
                  onChange={(e) => setIrZoom(Number(e.target.value))}
                  className="w-40 accent-blue-500"
                />
              </div>

              <ImpulseWaveformCanvas
                dataA={result.render.channelL}
                dataB={result.render.channelR}
                labelA="L"
                labelB="R"
                sampleRate={result.render.sampleRate}
                zoom={irZoom}
              />

              {result.render.transferMatrix && (
                <div className="space-y-2 pt-2 border-t border-slate-800">
                  <div className="text-[11px] font-semibold text-slate-300">
                    2x2 Stereo Transfer Matrix (convention: h_OutputInput)
                  </div>
                  <ImpulseWaveformCanvas
                    dataA={result.render.transferMatrix.hLL}
                    dataB={result.render.transferMatrix.hRL}
                    labelA="hLL"
                    labelB="hRL"
                    sampleRate={result.render.sampleRate}
                    zoom={irZoom}
                  />
                  <ImpulseWaveformCanvas
                    dataA={result.render.transferMatrix.hRR}
                    dataB={result.render.transferMatrix.hLR}
                    labelA="hRR"
                    labelB="hLR"
                    sampleRate={result.render.sampleRate}
                    zoom={irZoom}
                  />
                </div>
              )}
            </div>
          )}

          {/* TAB: DECAY */}
          {result && activeTab === 'decay' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-slate-400">Status: <b className="font-mono text-slate-200">{result.decayL.status}</b></span>
                <div className="flex gap-1">
                  {(['edt', 't20', 't30'] as const).map((k) => (
                    <button
                      key={k}
                      onClick={() => setFitOverlay(k)}
                      className={`px-2 py-0.5 rounded text-[10px] font-mono uppercase ${
                        fitOverlay === k ? 'bg-rose-600 text-white' : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      Fit {k}
                    </button>
                  ))}
                </div>
              </div>

              <EdcDecayCanvas
                timesSec={result.decayL.edcTimesSec}
                edcDbL={result.decayL.edcCurveDb}
                edcDbR={result.decayR.edcCurveDb}
                fitMetric={result.decayL[fitOverlay]}
              />

              <table className="w-full text-[11px] font-mono border-collapse">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800 text-left">
                    <th className="py-1">Metric</th>
                    <th>L Value</th>
                    <th>R Value</th>
                    <th>Slope (dB/s)</th>
                    <th>R²</th>
                  </tr>
                </thead>
                <tbody>
                  {(['edt', 't20', 't30'] as const).map((k) => {
                    const mL = result.decayL[k];
                    const mR = result.decayR[k];
                    return (
                      <tr key={k} className="border-b border-slate-800/50">
                        <td className="py-1.5 font-semibold uppercase">{k}</td>
                        <td>{fmtSec(mL)}</td>
                        <td>{fmtSec(mR)}</td>
                        <td>{fmtNum(mL.slopeDbPerSecond, 2)}</td>
                        <td>{fmtNum(mL.rSquared, 4)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-300">Temporal Energy Distribution (L)</div>
                <div className="grid grid-cols-3 gap-1.5 font-mono text-[10px]">
                  {result.decayL.clarity.temporalBands.map((b) => (
                    <div key={b.label} className="bg-slate-950/60 border border-slate-800 rounded p-2">
                      <div className="text-slate-400">{b.label}</div>
                      <div className="text-slate-100">{(b.fraction * 100).toFixed(1)}%</div>
                      <div className="text-slate-500">{b.dbRelativeToTotal.toFixed(1)} dB</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* TAB: FREQUENCY */}
          {result && activeTab === 'frequency' && (
            <div className="space-y-4">
              {result.spectral && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[11px] font-semibold text-slate-300">{result.spectral.spectrumLabel}</div>
                    <span
                      data-testid="spectral-coverage-badge"
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                        result.spectral.coverage.isTruncated
                          ? 'bg-amber-500/15 text-amber-200 border-amber-500/30'
                          : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                      }`}
                    >
                      {result.spectral.coverage.mode.toUpperCase()} {(result.spectral.coverage.coverageRatio * 100).toFixed(0)}% • FFT {result.spectral.fftSize}
                    </span>
                  </div>
                  <SpectrumCanvas
                    freqHz={result.spectral.plotFreqHz}
                    magDbL={result.spectral.plotMagDbL}
                    magDbR={result.spectral.plotMagDbR}
                  />
                  <div className="text-[10px] text-slate-500 font-mono">
                    {result.spectral.coverage.analyzedDurationSec.toFixed(2)}s / {result.spectral.coverage.originalDurationSec.toFixed(2)}s ({result.spectral.coverage.windowType} window, Δf={result.spectral.coverage.binSpacingHz.toFixed(2)} Hz){result.spectral.coverage.isTruncated ? ' — TRUNCATED' : ''}
                  </div>
                </div>
              )}

              {result.octaveBandsL && (
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold text-slate-300">Octave-Band T20 (4th-order SOS Filterbank)</div>
                  <OctaveRt60Canvas bands={result.octaveBandsL.bands} />
                  <div className="text-[10px] text-slate-500">
                    {result.octaveBandsL.filterTopology}. Not IEC 61260 / ISO 3382 certified.
                  </div>
                </div>
              )}

              {activeStft && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[11px] font-semibold text-slate-300">
                      STFT Spectrogram ({activeStft.channelMode}, FFT {activeStft.fftSize}, hop {activeStft.hopSize})
                    </div>
                    <select
                      aria-label="Spectrogram Channel Mode"
                      data-testid="spectrogram-channel-select"
                      value={stftChannelMode}
                      onChange={(e) => {
                        const mode = e.target.value as SpectrogramChannelMode;
                        setStftChannelMode(mode);
                        setAnalysisConfig({ spectrogramChannel: mode });
                      }}
                      className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-[10px] text-slate-200 font-mono"
                    >
                      <option value="combinedEnergy">Combined Energy (L²+R²)</option>
                      <option value="left">Left (L)</option>
                      <option value="right">Right (R)</option>
                      <option value="mid">Mid (L+R)/√2</option>
                      <option value="side">Side (L-R)/√2</option>
                    </select>
                  </div>
                  <SpectrogramCanvas stft={activeStft} />
                  <div className="text-[10px] text-slate-500 font-mono">
                    {activeStft.normalizationNote}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB: STEREO */}
          {result && activeTab === 'stereo' && (
            <div className="space-y-3">
              <div className="bg-slate-800/40 border border-slate-700/60 rounded-lg p-2.5 text-[10px] text-slate-300">
                {result.stereo.disclaimer}
              </div>

              <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
                <div className="bg-slate-950/60 border border-slate-800 rounded p-2">
                  <div className="text-[9px] text-slate-500">Global Corr</div>
                  <div>{fmtNum(result.stereo.globalCorrelation, 3)}</div>
                </div>
                <div className="bg-slate-950/60 border border-slate-800 rounded p-2">
                  <div className="text-[9px] text-slate-500">Early (0–80ms)</div>
                  <div>{fmtNum(result.stereo.earlyCorrelation, 3)}</div>
                </div>
                <div className="bg-slate-950/60 border border-slate-800 rounded p-2">
                  <div className="text-[9px] text-slate-500">Late (&gt;80ms)</div>
                  <div>{fmtNum(result.stereo.lateCorrelation, 3)}</div>
                </div>
                <div className="bg-slate-950/60 border border-slate-800 rounded p-2">
                  <div className="text-[9px] text-slate-500">Max |xcorr| ±1ms</div>
                  <div>{fmtNum(result.stereo.maxAbsCrossCorrelation, 3)}</div>
                </div>
                <div className="bg-slate-950/60 border border-slate-800 rounded p-2">
                  <div className="text-[9px] text-slate-500">Side / Mid</div>
                  <div>{fmtNum(result.stereo.sideToMidRatioDb, 1, ' dB')}</div>
                </div>
                <div className="bg-slate-950/60 border border-slate-800 rounded p-2">
                  <div className="text-[9px] text-slate-500">Width S/(M+S)</div>
                  <div>{fmtNum(result.stereo.stereoWidthIndex, 3)}</div>
                </div>
              </div>

              <StereoCorrCanvas
                timesSec={result.stereo.windowTimesSec}
                corr={result.stereo.windowedCorrelation}
              />

              {result.stereo.transferMatrixMetrics && (
                <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-3 font-mono text-[11px] space-y-1">
                  <div className="font-semibold text-slate-300">2x2 Transfer Matrix Crosstalk</div>
                  <div>L→R Crosstalk (E_RL/E_LL): {fmtNum(result.stereo.transferMatrixMetrics.crosstalkLtoRDb, 1, ' dB')}</div>
                  <div>R→L Crosstalk (E_LR/E_RR): {fmtNum(result.stereo.transferMatrixMetrics.crosstalkRtoLDb, 1, ' dB')}</div>
                  <div>L/R Balance (E_RR/E_LL): {fmtNum(result.stereo.transferMatrixMetrics.lrBalanceDb, 2, ' dB')}</div>
                  <div>Symmetric: {result.stereo.transferMatrixMetrics.isSymmetric ? 'Yes' : 'No'}</div>
                </div>
              )}
            </div>
          )}

          {/* TAB: ECHO DENSITY */}
          {result && activeTab === 'density' && result.echoDensityL && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2 font-mono text-[11px]">
                <div className="bg-slate-950/60 border border-slate-800 rounded p-2">
                  <div className="text-[9px] text-slate-500">Mixing Time</div>
                  <div className="text-emerald-400 font-bold">{fmtNum(result.echoDensityL.mixingTimeMs, 1, ' ms')}</div>
                </div>
                <div className="bg-slate-950/60 border border-slate-800 rounded p-2">
                  <div className="text-[9px] text-slate-500">Confidence</div>
                  <div className="uppercase">{result.echoDensityL.mixingConfidence}</div>
                </div>
                <div className="bg-slate-950/60 border border-slate-800 rounded p-2">
                  <div className="text-[9px] text-slate-500">Late Mean NED</div>
                  <div>{fmtNum(result.echoDensityL.meanLateNed, 3)}</div>
                </div>
              </div>

              <EchoDensityCanvas density={result.echoDensityL} />

              <div className="text-[10px] text-slate-400 leading-relaxed">
                {result.echoDensityL.mixingDefinition} Normalized by erfc(1/√2) ≈ 0.3173 (uncapped).
              </div>
            </div>
          )}

          {/* TAB: DIAGNOSTICS */}
          {result && activeTab === 'diagnostics' && (
            <div className="space-y-3 font-mono text-[11px]">
              <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-3 space-y-1">
                <div className="font-semibold text-slate-300">Provenance</div>
                <div>Runtime: {result.provenance.runtimeVersion} ({result.provenance.temporalSemantics})</div>
                {result.provenance.compilerVersion && (
                  <div>
                    Compiler/Executor: {result.provenance.compilerVersion} / {result.provenance.executorVersion ?? '—'} (IR v{result.provenance.irSchemaVersion ?? 2})
                  </div>
                )}
                {result.provenance.compilationSignature && (
                  <div>Compilation Sig: {result.provenance.compilationSignature.slice(0, 16)}</div>
                )}
                {result.provenance.scheduleSignature && (
                  <div>Schedule Sig: {result.provenance.scheduleSignature.slice(0, 16)}</div>
                )}
                <div>Graph Signature: {result.provenance.graphSignature}</div>
                <div>Render: {result.render.renderTimeMs.toFixed(1)} ms | Total: {result.provenance.computeTimeMs.toFixed(1)} ms</div>
                <div>Capture: {result.render.durationSec.toFixed(2)}s @ {result.render.sampleRate} Hz ({result.render.totalSamples} samples)</div>
                <div>Peak L/R: {result.render.peakL.toFixed(4)} / {result.render.peakR.toFixed(4)} | Faults: {result.render.faultCount}</div>
              </div>

              <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-3 space-y-1">
                <div className="font-semibold text-slate-300">System Classification ({result.system.classification})</div>
                {result.system.reasons.map((r, i) => (
                  <div key={i} className="text-slate-400">• {r}</div>
                ))}
              </div>

              <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-3 space-y-1">
                <div className="font-semibold text-slate-300">
                  Delay Buffer Limit Diagnostics ({result.render.bufferLimitEvents.length} node(s))
                </div>
                {result.render.bufferLimitEvents.length === 0 ? (
                  <div className="text-emerald-400">No delay buffer capacity saturation detected.</div>
                ) : (
                  result.render.bufferLimitEvents.map((ev) => (
                    <div key={ev.nodeId} className="text-amber-300">
                      • {ev.nodeId} ({ev.nodeType}.{ev.param}): {ev.hitCount} clamp hits (req {ev.maxRequestedMs.toFixed(1)} ms &gt; cap {ev.effectiveMaxMs.toFixed(1)} ms)
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* TAB: A/B COMPARE */}
          {activeTab === 'compare' && (
            <div className="space-y-4">
              {/* M2.3.13 & M2.3.14: Direct Legacy × Causal Comparison + Synchronized Audible A/B */}
              {semanticsComparison && (
                <div
                  data-testid="legacy-vs-causal-section"
                  className="bg-slate-950/70 border border-emerald-700/50 rounded-lg p-3 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                      Direct Legacy × Causal Comparison
                    </div>
                    <button
                      onClick={() => {
                        addSnapshot(semanticsComparison.legacySnapshot);
                        addSnapshot(semanticsComparison.causalSnapshot);
                        setExportNotice('Saved both Legacy and Causal reproducible v2 snapshots.');
                      }}
                      className="px-2 py-0.5 text-[10px] font-mono bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded text-slate-200"
                    >
                      Save Both Snapshots
                    </button>
                  </div>

                  {/* Synchronized Audible A/B Playback Bar */}
                  <div
                    data-testid="audible-ab-controls"
                    className="bg-slate-900 border border-slate-700/80 rounded-md p-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                        <Volume2 size={13} className="text-emerald-400" />
                        <span>Audible A/B Playback</span>
                      </div>
                      <label className="flex items-center gap-1.5 text-[10px] font-mono text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          data-testid="audible-ab-level-match"
                          checked={abPlayback.levelMatched}
                          onChange={(e) => audioEngine.setAudibleABLevelMatched(e.target.checked)}
                          className="accent-emerald-500"
                        />
                        <span>
                          {abPlayback.levelMatched
                            ? `RMS Matched (${semanticsComparison.summary.levelMatchCausalGainDb >= 0 ? '+' : ''}${semanticsComparison.summary.levelMatchCausalGainDb.toFixed(2)} dB on B)`
                            : 'Original Gain (0.00 dB)'}
                        </span>
                      </label>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {!abPlayback.isPlaying ? (
                        <button
                          onClick={() => handlePlayAudibleAB('A')}
                          data-testid="audible-ab-play"
                          className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold rounded flex items-center gap-1"
                        >
                          <Play size={12} />
                          <span>Play Synced A/B</span>
                        </button>
                      ) : (
                        <button
                          onClick={() => audioEngine.stopAudibleAB()}
                          data-testid="audible-ab-stop"
                          className="px-2.5 py-1 bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold rounded flex items-center gap-1"
                        >
                          <Square size={12} />
                          <span>Stop</span>
                        </button>
                      )}

                      <button
                        onClick={() =>
                          abPlayback.isPlaying ? audioEngine.switchAudibleABSlot('A') : handlePlayAudibleAB('A')
                        }
                        data-testid="audible-ab-slot-a"
                        className={`flex-1 py-1 text-[11px] font-mono rounded border transition-colors ${
                          abPlayback.activeSlot === 'A'
                            ? 'bg-amber-600/25 border-amber-500 text-amber-200 font-bold'
                            : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        A: Legacy
                      </button>
                      <button
                        onClick={() =>
                          abPlayback.isPlaying ? audioEngine.switchAudibleABSlot('B') : handlePlayAudibleAB('B')
                        }
                        data-testid="audible-ab-slot-b"
                        className={`flex-1 py-1 text-[11px] font-mono rounded border transition-colors ${
                          abPlayback.activeSlot === 'B'
                            ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200 font-bold'
                            : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        B: Causal v1
                      </button>
                    </div>
                  </div>

                  {/* Key Delta Strip */}
                  <div className="grid grid-cols-3 gap-1.5 font-mono text-[10px]">
                    <div className="bg-slate-900/80 border border-slate-800 rounded p-2">
                      <div className="text-slate-500">Onset Δ (B − A)</div>
                      <div className="text-emerald-300 font-bold">
                        {semanticsComparison.summary.onsetDeltaSamples} smp ({semanticsComparison.summary.onsetDeltaMs.toFixed(3)} ms)
                      </div>
                    </div>
                    <div className="bg-slate-900/80 border border-slate-800 rounded p-2">
                      <div className="text-slate-500">Energy Δ</div>
                      <div className="text-slate-200 font-bold">
                        {semanticsComparison.summary.energyDeltaPct !== null
                          ? `${semanticsComparison.summary.energyDeltaPct >= 0 ? '+' : ''}${semanticsComparison.summary.energyDeltaPct.toFixed(2)}%`
                          : '—'}
                      </div>
                    </div>
                    <div className="bg-slate-900/80 border border-slate-800 rounded p-2">
                      <div className="text-slate-500">Max |B − A|</div>
                      <div className="text-slate-200 font-bold">
                        {semanticsComparison.summary.maxSampleAbsDiff.toFixed(4)}
                      </div>
                    </div>
                  </div>

                  <EdcDecayCanvas
                    timesSec={semanticsComparison.causalSnapshot.curves.edcTimesSec}
                    edcDbL={semanticsComparison.causalSnapshot.curves.edcDbL}
                    overlayTimesSec={semanticsComparison.legacySnapshot.curves.edcTimesSec}
                    overlayEdcDb={semanticsComparison.legacySnapshot.curves.edcDbL}
                  />

                  <SpectrumCanvas
                    freqHz={semanticsComparison.causalSnapshot.curves.plotFreqHz}
                    magDbL={semanticsComparison.causalSnapshot.curves.plotMagDbL}
                    overlayFreqHz={semanticsComparison.legacySnapshot.curves.plotFreqHz}
                    overlayMagDb={semanticsComparison.legacySnapshot.curves.plotMagDbL}
                  />

                  <table className="w-full text-[10px] font-mono border-collapse">
                    <thead>
                      <tr className="text-slate-400 border-b border-slate-800 text-left">
                        <th className="py-1">Metric</th>
                        <th>Legacy (A)</th>
                        <th>Causal (B)</th>
                        <th>Delta</th>
                      </tr>
                    </thead>
                    <tbody>
                      {semanticsComparison.abComparison.deltas.map((d) => (
                        <tr key={d.label} className="border-b border-slate-800/40">
                          <td className="py-1 text-slate-300">{d.label}</td>
                          <td>{fmtNum(d.a, 2, d.unit ? ` ${d.unit}` : '')}</td>
                          <td>{fmtNum(d.b, 2, d.unit ? ` ${d.unit}` : '')}</td>
                          <td className={d.deltaAbs === null ? 'text-slate-500' : d.deltaAbs >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                            {d.deltaAbs === null
                              ? '—'
                              : `${d.deltaAbs >= 0 ? '+' : ''}${d.deltaAbs.toFixed(2)}${d.deltaPct !== null ? ` (${d.deltaPct >= 0 ? '+' : ''}${d.deltaPct.toFixed(1)}%)` : ''}`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {snapshots.length < 2 && !semanticsComparison ? (
                <div className="py-8 text-center text-slate-400 space-y-2">
                  <GitCompare className="mx-auto text-slate-600" size={24} />
                  <p>Save at least 2 snapshots (from Overview) or click "Legacy × Causal" above to compare engines quantitatively.</p>
                </div>
              ) : snapshots.length >= 2 ? (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1 text-[11px]">
                      <span className="text-amber-400 font-semibold block">Baseline (A)</span>
                      <select
                        value={compareAId || snapshots[1]?.id || ''}
                        onChange={(e) => setCompareAId(e.target.value)}
                        className="w-full bg-slate-950 border border-slate-700 rounded p-1.5 text-slate-200"
                      >
                        {snapshots.map((s) => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1 text-[11px]">
                      <span className="text-blue-400 font-semibold block">Candidate (B)</span>
                      <select
                        value={compareBId || snapshots[0]?.id || ''}
                        onChange={(e) => setCompareBId(e.target.value)}
                        className="w-full bg-slate-950 border border-slate-700 rounded p-1.5 text-slate-200"
                      >
                        {snapshots.map((s) => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {comparison && (
                    <div className="space-y-3">
                      {comparison.compatibilityWarnings.length > 0 && (
                        <div className="bg-amber-950/30 border border-amber-800/50 rounded p-2 text-[10px] text-amber-200 space-y-0.5">
                          <div className="font-semibold">
                            Compatibility Warnings {comparison.exploratoryOnly ? '(Exploratory Comparison Only)' : ''}
                          </div>
                          {comparison.compatibilityWarnings.map((w, i) => <div key={i}>• {w}</div>)}
                        </div>
                      )}

                      <EdcDecayCanvas
                        timesSec={comparison.snapshotB.curves.edcTimesSec}
                        edcDbL={comparison.snapshotB.curves.edcDbL}
                        overlayTimesSec={comparison.snapshotA.curves.edcTimesSec}
                        overlayEdcDb={comparison.snapshotA.curves.edcDbL}
                      />

                      <SpectrumCanvas
                        freqHz={comparison.snapshotB.curves.plotFreqHz}
                        magDbL={comparison.snapshotB.curves.plotMagDbL}
                        overlayFreqHz={comparison.snapshotA.curves.plotFreqHz}
                        overlayMagDb={comparison.snapshotA.curves.plotMagDbL}
                      />

                      <table className="w-full text-[10px] font-mono border-collapse">
                        <thead>
                          <tr className="text-slate-400 border-b border-slate-800 text-left">
                            <th className="py-1">Metric</th>
                            <th>A</th>
                            <th>B</th>
                            <th>Delta</th>
                          </tr>
                        </thead>
                        <tbody>
                          {comparison.deltas.map((d) => (
                            <tr key={d.label} className="border-b border-slate-800/40">
                              <td className="py-1 text-slate-300">{d.label}</td>
                              <td>{fmtNum(d.a, 2, d.unit ? ` ${d.unit}` : '')}</td>
                              <td>{fmtNum(d.b, 2, d.unit ? ` ${d.unit}` : '')}</td>
                              <td className={d.deltaAbs === null ? 'text-slate-500' : d.deltaAbs >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                {d.deltaAbs === null
                                  ? '—'
                                  : `${d.deltaAbs >= 0 ? '+' : ''}${d.deltaAbs.toFixed(2)}${d.deltaPct !== null ? ` (${d.deltaPct >= 0 ? '+' : ''}${d.deltaPct.toFixed(1)}%)` : ''}`}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              ) : null}

              {snapshots.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-slate-800">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400">Saved Snapshots</div>
                  {snapshots.map((s) => {
                    const reproducible = isReproducibleSnapshot(s);
                    const isCausalSnap = s.provenance.temporalSemantics === 'causal_topological_v1';
                    return (
                      <div key={s.id} className="flex items-center justify-between bg-slate-950/60 border border-slate-800 rounded px-2.5 py-1.5 text-[11px]">
                        <div>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-slate-200">{s.name}</span>
                            <span
                              className={`text-[9px] font-mono px-1.5 py-0.2 rounded border ${
                                isCausalSnap
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                  : 'bg-slate-800 text-slate-300 border-slate-700'
                              }`}
                            >
                              {isCausalSnap ? 'CAUSAL v1' : 'LEGACY'}
                            </span>
                            <span
                              className={`text-[9px] font-mono px-1.5 py-0.2 rounded border ${
                                reproducible
                                  ? 'bg-blue-500/10 text-blue-300 border-blue-500/30'
                                  : 'bg-slate-800 text-slate-400 border-slate-700'
                              }`}
                            >
                              {reproducible ? (s.compiledIR ? 'v2 + IR' : 'v2 Reproducible') : 'Summary Only'}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-500 font-mono">
                            sig {s.graphSignature.slice(0, 8)} • T20 {fmtSec(s.summary.t20L)} • {s.system.classification}
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          {reproducible && (
                            <button
                              onClick={() => handleRerunSnapshot(s)}
                              data-testid={`rerun-snapshot-${s.id}`}
                              className="px-1.5 py-1 text-[10px] font-mono bg-slate-800 hover:bg-slate-700 text-blue-300 border border-slate-700 rounded flex items-center gap-1"
                              title="Re-execute snapshot in isolation without modifying the active editor graph"
                            >
                              <RotateCw size={11} />
                              <span>Re-run</span>
                            </button>
                          )}
                          <button
                            onClick={() => removeSnapshot(s.id)}
                            className="p-1 text-slate-500 hover:text-rose-400"
                            title="Delete snapshot"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB: M3.5 LISTENING QUALIFICATION */}
          {activeTab === 'listening' && (
            <ListeningQualificationTab onNotice={(msg) => setExportNotice(msg)} />
          )}
        </div>
      </div>
    </>
  );
}

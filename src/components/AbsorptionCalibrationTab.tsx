import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Square,
  Wrench,
} from 'lucide-react';
import {
  AbsorptionCalibrationResult,
  AbsorptionFilterTopology,
  AbsorptionMode,
  AbsorptionTargetSpec,
  analyzeAbsorptionStability,
  CalibrationMode,
  computeAbsorptionResourceEstimate,
  DECAY_PROFILE_LIBRARY,
  designFdnAbsorption,
  evaluateFdnAbsorptionCurves,
  evaluateTargetRt60AtFreq,
  STANDARD_ABSORPTION_LOG_FREQS_HZ,
} from '../dsp/absorption';
import {
  FdnCandidateEvaluation,
  FdnDesignerSpec,
  generateFdnCandidateVisualGraph,
} from '../dsp/fdn/designer/fdnDesigner';
import { resolveStereoFdnLayout } from '../dsp/fdn/topology/stereoFdnLayout';
import { compileVisualGraph } from '../dsp/compiler';
import { createCausalExecutor } from '../dsp/executor';
import { LabExperimentWorkerClient } from '../workers/labExperimentClient';

interface AbsorptionCalibrationTabProps {
  spec: FdnDesignerSpec;
  candidate: FdnCandidateEvaluation | null;
  workerClient: LabExperimentWorkerClient | null;
  onUpdateSpec: (patch: Partial<FdnDesignerSpec>) => void;
  onEvaluateSpec: (nextSpec: FdnDesignerSpec, message?: string) => void;
  onInsertToGraph: () => void;
  onNotice: (notice: { kind: 'ok' | 'warn' | 'err'; text: string }) => void;
}

const LINE_COLORS = [
  '#22d3ee',
  '#34d399',
  '#60a5fa',
  '#a78bfa',
  '#f472b6',
  '#fbbf24',
  '#fb7185',
  '#94a3b8',
];

function triggerJsonDownload(obj: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function fmtSec(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'N/A';
  return `${v.toFixed(3)}s`;
}

export function AbsorptionCalibrationTab({
  spec,
  candidate,
  workerClient,
  onUpdateSpec,
  onEvaluateSpec,
  onInsertToGraph,
  onNotice,
}: AbsorptionCalibrationTabProps) {
  const [controlView, setControlView] = useState<'musical' | 'advanced'>('musical');
  const [selectedProfileId, setSelectedProfileId] = useState<string>('warm_chamber');
  const [calMode, setCalMode] = useState<CalibrationMode>('dualBand');
  const [calRunning, setCalRunning] = useState(false);
  const [calProgress, setCalProgress] = useState<{ done: number; total: number; label?: string }>({
    done: 0,
    total: 0,
  });
  const [calResult, setCalResult] = useState<AbsorptionCalibrationResult | null>(null);
  const [calInWorker, setCalInWorker] = useState<boolean | null>(null);

  // Audition comparison controls
  const [auditionMode, setAuditionMode] = useState<'stereo_wet' | 'mono_sum' | 'level_matched'>('stereo_wet');
  const [isAuditioning, setIsAuditioning] = useState(false);
  const [auditionAudioCtx, setAuditionAudioCtx] = useState<AudioContext | null>(null);
  const [activeAuditionSrc, setActiveAuditionSrc] = useState<AudioBufferSourceNode | null>(null);

  const activeMode: AbsorptionMode = spec.absorptionMode ?? 'DUAL_BAND_RT60';
  const activeTopology: AbsorptionFilterTopology = spec.absorptionTopology ?? 'firstOrderShelf';
  const activeRt60 = spec.rt60Sec ?? 2.2;
  const activeHfRatio = spec.hfDecayRatio ?? 0.55;
  const activeLfRatio = spec.lfDecayRatio ?? 1.1;
  const activeLfHz = spec.lfCrossoverHz ?? 250;
  const activeHfHz = spec.hfCrossoverHz ?? 3500;
  const activeSizeScale = spec.sizeScale ?? 1.0;

  const targetSpec: AbsorptionTargetSpec = useMemo(
    () => ({
      mode: activeMode,
      topology: activeTopology,
      rt60Sec: activeRt60,
      hfDecayRatio: activeHfRatio,
      lfDecayRatio: activeLfRatio,
      lfCrossoverHz: activeLfHz,
      hfCrossoverHz: activeHfHz,
    }),
    [activeMode, activeTopology, activeRt60, activeHfRatio, activeLfRatio, activeLfHz, activeHfHz],
  );

  const analysisBundle = useMemo(() => {
    try {
      const layout = resolveStereoFdnLayout(
        {
          dimension: spec.dimension,
          matrixFamily: spec.matrixFamily,
          sparseMode: spec.sparseMode,
          injectionFamily: spec.injectionFamily,
          extractionFamily: spec.extractionFamily,
          coupling: spec.coupling,
          delayStrategy: spec.delayStrategy,
          minDelayMs: spec.minDelayMs,
          maxDelayMs: spec.maxDelayMs,
          sizeScale: activeSizeScale,
          seed: spec.seed,
          customDelaysMs: spec.customDelaysMs,
          matrixA: spec.customMatrixA ?? undefined,
          matrixB: spec.customMatrixB ?? undefined,
          matrixC: spec.customMatrixC ?? undefined,
          matrixD: spec.customMatrixD ?? undefined,
          absorptionMode: activeMode,
          absorptionTopology: activeTopology,
          rt60Sec: activeRt60,
          hfDecayRatio: activeHfRatio,
          lfDecayRatio: activeLfRatio,
          lfCrossoverHz: activeLfHz,
          hfCrossoverHz: activeHfHz,
        },
        spec.sampleRate,
        spec.memoryProfile ?? 'compact',
      );
      const design = designFdnAbsorption(layout.effectiveDelaysSamples, spec.sampleRate, targetSpec);
      const stability = analyzeAbsorptionStability(layout.matrixA, design, {
        gridPoints: 72,
        isFreezeActive: Boolean(spec.freeze),
      });
      const curves = evaluateFdnAbsorptionCurves(design, STANDARD_ABSORPTION_LOG_FREQS_HZ);
      const resources = computeAbsorptionResourceEstimate(activeMode, activeTopology, layout.dimension);
      return { ok: true as const, layout, design, stability, curves, resources };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    spec,
    activeSizeScale,
    activeMode,
    activeTopology,
    activeRt60,
    activeHfRatio,
    activeLfRatio,
    activeLfHz,
    activeHfHz,
    targetSpec,
  ]);

  const applyProfile = (profileId: string) => {
    setSelectedProfileId(profileId);
    const prof = DECAY_PROFILE_LIBRARY.find((p) => p.id === profileId);
    if (!prof) return;
    const patch: Partial<FdnDesignerSpec> = {
      absorptionMode: prof.mode,
      absorptionTopology: prof.topology,
      rt60Sec: prof.rt60Sec,
      hfDecayRatio: prof.hfDecayRatio,
      lfDecayRatio: prof.lfDecayRatio,
      lfCrossoverHz: prof.lfCrossoverHz,
      hfCrossoverHz: prof.hfCrossoverHz,
    };
    onUpdateSpec(patch);
    if (prof.mode === 'BROADBAND_RT60') setCalMode('broadband');
    else if (prof.mode === 'DUAL_BAND_RT60') setCalMode('dualBand');
    else if (prof.mode === 'THREE_BAND_RT60') setCalMode('threeBand');
    onNotice({
      kind: 'ok',
      text: `Loaded decay profile "${prof.name}" (${prof.mode}, T60=${prof.rt60Sec}s, HF=${prof.hfDecayRatio}x).`,
    });
  };

  const runWorkerCalibration = async (measureOnly: boolean) => {
    if (!workerClient) return;
    const evalSpec: FdnDesignerSpec = {
      ...spec,
      absorptionMode: activeMode === 'LEGACY_SCALAR_DAMPING' ? 'BROADBAND_RT60' : activeMode,
      absorptionTopology: activeTopology,
      rt60Sec: activeRt60,
      hfDecayRatio: activeHfRatio,
      lfDecayRatio: activeLfRatio,
      lfCrossoverHz: activeLfHz,
      hfCrossoverHz: activeHfHz,
      sizeScale: activeSizeScale,
    };
    setCalRunning(true);
    setCalProgress({ done: 0, total: measureOnly ? 1 : 6, label: 'Launching Calibration Worker...' });
    try {
      const { result, meta } = await workerClient.runAbsorptionCalibration(
        evalSpec,
        {
          calibrationMode:
            evalSpec.absorptionMode === 'THREE_BAND_RT60'
              ? 'threeBand'
              : evalSpec.absorptionMode === 'DUAL_BAND_RT60'
                ? 'dualBand'
                : calMode,
          measureOnly,
          maxIterations: measureOnly ? 1 : 6,
          timeoutMs: 10000,
          maxCaptureSec: 7.5,
        },
        (p) => setCalProgress({ done: p.completed, total: p.total, label: p.label }),
      );
      setCalResult(result);
      setCalInWorker(meta.executedInWorker);
      onNotice({
        kind: result.status === 'INVALID' ? 'err' : result.status === 'CALIBRATED' ? 'ok' : 'warn',
        text: `${measureOnly ? 'Measurement' : 'Calibration'} finished: ${result.status} (${result.iterationCount} iters, ${result.elapsedMs} ms, ${meta.executedInWorker ? 'Web Worker' : 'fallback'}).`,
      });
    } catch (err: any) {
      if (err?.message === 'WORKER_REQUEST_CANCELLED') {
        onNotice({ kind: 'warn', text: 'Calibration cancelled immediately (Web Worker terminated).' });
      } else {
        onNotice({ kind: 'err', text: err?.message || 'Calibration failed.' });
      }
    } finally {
      setCalRunning(false);
    }
  };

  const handleCancelCalibration = () => {
    workerClient?.cancelActive();
    setCalRunning(false);
  };

  const handleApplyCalibratedParams = () => {
    if (!calResult) return;
    const cs = calResult.calibratedSpec;
    const nextSpec: FdnDesignerSpec = {
      ...spec,
      absorptionMode: cs.mode,
      absorptionTopology: cs.topology,
      rt60Sec: cs.rt60Sec,
      hfDecayRatio: cs.hfDecayRatio,
      lfDecayRatio: cs.lfDecayRatio,
      lfCrossoverHz: cs.lfCrossoverHz,
      hfCrossoverHz: cs.hfCrossoverHz,
    };
    onUpdateSpec({
      absorptionMode: cs.mode,
      absorptionTopology: cs.topology,
      rt60Sec: cs.rt60Sec,
      hfDecayRatio: cs.hfDecayRatio,
      lfDecayRatio: cs.lfDecayRatio,
      lfCrossoverHz: cs.lfCrossoverHz,
      hfCrossoverHz: cs.hfCrossoverHz,
    });
    onEvaluateSpec(
      nextSpec,
      `Applied calibrated parameters (T60=${cs.rt60Sec.toFixed(3)}s, HF=${cs.hfDecayRatio.toFixed(3)}x, LF=${cs.lfDecayRatio.toFixed(3)}x). Click Insert to push to canvas.`,
    );
  };

  const handleAudition = async () => {
    if (isAuditioning) {
      try {
        activeAuditionSrc?.stop();
      } catch {
        // ignore
      }
      setActiveAuditionSrc(null);
      setIsAuditioning(false);
      return;
    }
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) {
        onNotice({ kind: 'warn', text: 'Web Audio API unavailable in this environment.' });
        return;
      }
      const evalSpec: FdnDesignerSpec = {
        ...spec,
        absorptionMode: activeMode,
        absorptionTopology: activeTopology,
        rt60Sec: activeRt60,
        hfDecayRatio: activeHfRatio,
        lfDecayRatio: activeLfRatio,
        lfCrossoverHz: activeLfHz,
        hfCrossoverHz: activeHfHz,
        sizeScale: activeSizeScale,
        dryMix: 0,
        wetMix: 1,
      };
      const { nodes, edges } = generateFdnCandidateVisualGraph(evalSpec, { includeLimiter: true });
      const compiled = compileVisualGraph(nodes, edges, {}, {
        sampleRate: evalSpec.sampleRate,
        memoryProfile: evalSpec.memoryProfile ?? 'compact',
        temporalSemantics: 'causal_topological_v1',
      });
      if (!compiled.ok || !compiled.ir) {
        onNotice({ kind: 'err', text: 'Failed to compile candidate for absorption audition.' });
        return;
      }
      const exec = createCausalExecutor();
      exec.prepare(compiled.ir, { enableParamSmoothing: false });
      const len = Math.round(evalSpec.sampleRate * Math.min(3.5, Math.max(1.5, activeRt60 * 0.9)));
      const inL = new Float32Array(len);
      const inR = new Float32Array(len);
      inL[0] = Math.SQRT1_2;
      inR[0] = Math.SQRT1_2;
      const outL = new Float32Array(len);
      const outR = new Float32Array(len);
      exec.processBlock(inL, inR, outL, outR, len);
      exec.dispose();

      const ctx = auditionAudioCtx ?? new AudioCtx({ sampleRate: evalSpec.sampleRate });
      if (!auditionAudioCtx) setAuditionAudioCtx(ctx);
      if (ctx.state === 'suspended') await ctx.resume();

      const buf = ctx.createBuffer(2, len, evalSpec.sampleRate);
      let pk = 0;
      let sumSq = 0;
      for (let i = 0; i < len; i++) {
        const l = auditionMode === 'mono_sum' ? (outL[i] + outR[i]) * 0.5 : outL[i];
        const r = auditionMode === 'mono_sum' ? l : outR[i];
        pk = Math.max(pk, Math.abs(l), Math.abs(r));
        sumSq += l * l + r * r;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, 2 * len));
      const scale =
        auditionMode === 'level_matched'
          ? Math.min(pk > 1e-6 ? 0.85 / pk : 1.0, rms > 1e-6 ? 0.14 / rms : 1.0)
          : pk > 1e-6
            ? 0.72 / pk
            : 1.0;

      const ch0 = buf.getChannelData(0);
      const ch1 = buf.getChannelData(1);
      for (let i = 0; i < len; i++) {
        const l = auditionMode === 'mono_sum' ? (outL[i] + outR[i]) * 0.5 : outL[i];
        const r = auditionMode === 'mono_sum' ? l : outR[i];
        ch0[i] = l * scale;
        ch1[i] = r * scale;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.onended = () => setIsAuditioning(false);
      setActiveAuditionSrc(src);
      setIsAuditioning(true);
      src.start();
    } catch (err: any) {
      setIsAuditioning(false);
      onNotice({ kind: 'err', text: err?.message || 'Audition playback failed.' });
    }
  };

  // SVG plot helper coordinates for RT60(f) and |H_i(f)|
  const plotW = 680;
  const plotH = 195;
  const padL = 44;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const innerW = plotW - padL - padR;
  const innerH = plotH - padT - padB;
  const fMin = 63;
  const fMax = Math.min(16000, spec.sampleRate * 0.45);
  const logMin = Math.log10(fMin);
  const logMax = Math.log10(fMax);
  const mapX = (f: number) => {
    const clamped = Math.max(fMin, Math.min(fMax, f));
    return padL + ((Math.log10(clamped) - logMin) / (logMax - logMin)) * innerW;
  };

  const rt60PlotData = useMemo(() => {
    const freqs = STANDARD_ABSORPTION_LOG_FREQS_HZ.filter((f) => f >= fMin && f <= fMax);
    const targetPts = freqs.map((f) => ({
      f,
      rt: evaluateTargetRt60AtFreq(targetSpec, f, spec.sampleRate),
    }));
    const measPts = calResult?.afterBands ?? [];
    let yMax = Math.max(activeRt60 * 1.35, 1.0);
    for (const p of targetPts) yMax = Math.max(yMax, p.rt * 1.15);
    for (const b of measPts) {
      if (b.measuredRt60Sec !== null) yMax = Math.max(yMax, b.measuredRt60Sec * 1.15);
    }
    yMax = Math.min(65, Math.ceil(yMax * 4) / 4);
    const mapY = (rt: number) => padT + innerH - (Math.max(0, Math.min(yMax, rt)) / yMax) * innerH;
    const targetPath = targetPts
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${mapX(p.f).toFixed(1)} ${mapY(p.rt).toFixed(1)}`)
      .join(' ');
    return { freqs, targetPts, measPts, yMax, mapY, targetPath };
  }, [targetSpec, spec.sampleRate, calResult, activeRt60, fMax]);

  const perLineDbPlotData = useMemo(() => {
    if (!analysisBundle.ok) return null;
    const { curves } = analysisBundle;
    let minDb = -6;
    for (const row of curves.perLineMagDb) {
      for (const db of row) {
        if (Number.isFinite(db) && db < minDb) minDb = db;
      }
    }
    minDb = Math.max(-42, Math.floor(minDb / 3) * 3 - 3);
    const maxDb = 1.5;
    const mapDbY = (db: number) => {
      const clamped = Math.max(minDb, Math.min(maxDb, db));
      return padT + innerH - ((clamped - minDb) / (maxDb - minDb)) * innerH;
    };
    const paths = curves.perLineMagDb.map((row) =>
      row
        .map((db, idx) => {
          const f = curves.frequenciesHz[idx];
          return `${idx === 0 ? 'M' : 'L'} ${mapX(f).toFixed(1)} ${mapDbY(db).toFixed(1)}`;
        })
        .join(' '),
    );
    return { minDb, maxDb, mapDbY, paths };
  }, [analysisBundle]);

  const selectedProfile = DECAY_PROFILE_LIBRARY.find((p) => p.id === selectedProfileId);

  return (
    <div data-testid="absorption-calibration-tab" className="space-y-4">
      {/* Section 1: Controls & Decay Profile Library */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-sm p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sliders size={14} className="text-cyan-400" />
            <span className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-200">
              Internal Loop Absorption &amp; RT60 Calibration
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              data-testid="absorption-view-musical"
              onClick={() => setControlView('musical')}
              className={`px-2 py-1 text-[11px] font-mono rounded-sm border cursor-pointer ${
                controlView === 'musical'
                  ? 'bg-cyan-950 border-cyan-500 text-cyan-200'
                  : 'bg-slate-950 border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
            >
              Musical
            </button>
            <button
              data-testid="absorption-view-advanced"
              onClick={() => setControlView('advanced')}
              className={`px-2 py-1 text-[11px] font-mono rounded-sm border cursor-pointer ${
                controlView === 'advanced'
                  ? 'bg-cyan-950 border-cyan-500 text-cyan-200'
                  : 'bg-slate-950 border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
            >
              Advanced
            </button>
          </div>
        </div>

        {/* Scientific clarity banner: Loop Absorption vs Post-Output EQ */}
        <div className="text-[11px] text-slate-300 bg-slate-950/80 border border-slate-800/90 rounded-sm px-3 py-2 leading-relaxed">
          <span className="font-mono text-cyan-300 uppercase">Loop Absorption H_i(z)</span> acts{' '}
          <span className="text-slate-100 font-medium">inside</span> each mono delay line (
          <code className="font-mono text-cyan-200">g_i = 10^(-3·D_i/T60)</code> from effective delay{' '}
          <code className="font-mono text-cyan-200">m_i</code>, never buffer capacity), shaping the
          frequency-dependent decay slope <code className="font-mono">T60(f)</code>—distinct from
          post-output Tone EQ which only filters the final wet output.
        </div>

        {/* Decay Profile Library */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <div>
            <label className="block text-[10px] font-mono uppercase tracking-wider text-slate-400 mb-1">
              Decay Profile Library
            </label>
            <select
              data-testid="absorption-profile-select"
              value={selectedProfileId}
              onChange={(e) => applyProfile(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2.5 py-1.5 text-xs font-mono text-slate-200"
            >
              <optgroup label="Musical Profiles">
                {DECAY_PROFILE_LIBRARY.filter((p) => p.category === 'musical_profile').map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} — T60 {p.rt60Sec}s ({p.mode})
                  </option>
                ))}
              </optgroup>
              <optgroup label="Material Abstractions (Simplified Musical Models)">
                {DECAY_PROFILE_LIBRARY.filter((p) => p.category === 'material_abstraction').map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} — T60 {p.rt60Sec}s ({p.mode})
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
          {selectedProfile && (
            <div className="text-[11px] bg-slate-950/60 border border-slate-800 rounded-sm px-2.5 py-1.5 text-slate-400">
              <div className="font-mono text-[10px] uppercase text-slate-300">
                {selectedProfile.category === 'material_abstraction'
                  ? 'Material Abstraction Notice'
                  : 'Profile Note'}
              </div>
              <div className="leading-snug mt-0.5">{selectedProfile.scientificNote}</div>
            </div>
          )}
        </div>

        {/* Musical vs Advanced Parameter Controls */}
        {controlView === 'musical' ? (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-1">
            <div>
              <div className="flex justify-between text-[11px] font-mono mb-1">
                <span className="text-slate-400">Decay (RT60)</span>
                <span className="text-cyan-300 tabular-nums">{activeRt60.toFixed(2)} s</span>
              </div>
              <input
                data-testid="absorption-rt60-slider"
                type="range"
                min="0.2"
                max="15"
                step="0.05"
                value={Math.min(15, activeRt60)}
                onChange={(e) =>
                  onUpdateSpec({
                    absorptionMode:
                      activeMode === 'LEGACY_SCALAR_DAMPING' ? 'DUAL_BAND_RT60' : activeMode,
                    rt60Sec: parseFloat(e.target.value),
                  })
                }
                className="w-full accent-cyan-500"
              />
            </div>
            <div>
              <div className="flex justify-between text-[11px] font-mono mb-1">
                <span className="text-slate-400">Damping (HF)</span>
                <span className="text-cyan-300 tabular-nums">{activeHfRatio.toFixed(2)}×</span>
              </div>
              <input
                data-testid="absorption-hf-slider"
                type="range"
                min="0.1"
                max="1.5"
                step="0.02"
                value={activeHfRatio}
                onChange={(e) =>
                  onUpdateSpec({
                    absorptionMode:
                      activeMode === 'LEGACY_SCALAR_DAMPING' || activeMode === 'BROADBAND_RT60'
                        ? 'DUAL_BAND_RT60'
                        : activeMode,
                    hfDecayRatio: parseFloat(e.target.value),
                  })
                }
                className="w-full accent-cyan-500"
              />
            </div>
            <div>
              <div className="flex justify-between text-[11px] font-mono mb-1">
                <span className="text-slate-400">Bass (LF)</span>
                <span className="text-cyan-300 tabular-nums">{activeLfRatio.toFixed(2)}×</span>
              </div>
              <input
                data-testid="absorption-lf-slider"
                type="range"
                min="0.25"
                max="2.0"
                step="0.02"
                value={activeLfRatio}
                onChange={(e) =>
                  onUpdateSpec({
                    absorptionMode: 'THREE_BAND_RT60',
                    lfDecayRatio: parseFloat(e.target.value),
                  })
                }
                className="w-full accent-cyan-500"
              />
            </div>
            <div>
              <div className="flex justify-between text-[11px] font-mono mb-1">
                <span className="text-slate-400">Size Scale</span>
                <span className="text-cyan-300 tabular-nums">{activeSizeScale.toFixed(2)}×</span>
              </div>
              <input
                data-testid="absorption-size-slider"
                type="range"
                min="0.5"
                max="2.0"
                step="0.05"
                value={activeSizeScale}
                onChange={(e) => onUpdateSpec({ sizeScale: parseFloat(e.target.value) })}
                className="w-full accent-cyan-500"
              />
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 pt-1 text-xs font-mono">
            <div>
              <label className="block text-[10px] uppercase text-slate-400 mb-1">Absorption Mode</label>
              <select
                data-testid="absorption-mode-select"
                value={activeMode}
                onChange={(e) => {
                  const m = e.target.value as AbsorptionMode;
                  onUpdateSpec({ absorptionMode: m });
                  if (m === 'BROADBAND_RT60') setCalMode('broadband');
                  else if (m === 'DUAL_BAND_RT60') setCalMode('dualBand');
                  else if (m === 'THREE_BAND_RT60') setCalMode('threeBand');
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px]"
              >
                <option value="LEGACY_SCALAR_DAMPING">Legacy Scalar (M3.2)</option>
                <option value="BROADBAND_RT60">Broadband RT60</option>
                <option value="DUAL_BAND_RT60">Dual-Band RT60</option>
                <option value="THREE_BAND_RT60">Three-Band RT60</option>
              </select>
            </div>
            <div>
              <label className="block text-[10px] uppercase text-slate-400 mb-1">Filter Topology</label>
              <select
                data-testid="absorption-topology-select"
                value={activeTopology}
                onChange={(e) =>
                  onUpdateSpec({ absorptionTopology: e.target.value as AbsorptionFilterTopology })
                }
                className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px]"
              >
                <option value="firstOrderShelf">1st-Order Shelf (Exact DC/Nyq)</option>
                <option value="biquadShelf">2nd-Order Biquad Shelf</option>
                <option value="onePole">1-Pole Lowpass</option>
              </select>
            </div>
            <div>
              <label className="block text-[10px] uppercase text-slate-400 mb-1">RT60 Mid (s)</label>
              <input
                type="number"
                min="0.05"
                max="60"
                step="0.05"
                value={activeRt60}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) onUpdateSpec({ rt60Sec: v });
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px] tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase text-slate-400 mb-1">Size Scale</label>
              <input
                type="number"
                min="0.25"
                max="3.0"
                step="0.05"
                value={activeSizeScale}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) onUpdateSpec({ sizeScale: v });
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px] tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase text-slate-400 mb-1">HF Decay Ratio</label>
              <input
                type="number"
                min="0.05"
                max="2.0"
                step="0.02"
                value={activeHfRatio}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) onUpdateSpec({ hfDecayRatio: v });
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px] tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase text-slate-400 mb-1">LF Decay Ratio</label>
              <input
                type="number"
                min="0.1"
                max="2.5"
                step="0.02"
                value={activeLfRatio}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) onUpdateSpec({ lfDecayRatio: v });
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px] tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase text-slate-400 mb-1">LF Crossover (Hz)</label>
              <input
                type="number"
                min="40"
                max="2000"
                step="10"
                value={activeLfHz}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) onUpdateSpec({ lfCrossoverHz: v });
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px] tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase text-slate-400 mb-1">HF Crossover (Hz)</label>
              <input
                type="number"
                min="500"
                max="16000"
                step="100"
                value={activeHfHz}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) onUpdateSpec({ hfCrossoverHz: v });
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px] tabular-nums"
              />
            </div>
          </div>
        )}

        {/* Audition Comparison & Action Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
          <div className="flex items-center gap-1.5 text-[11px] font-mono">
            <span className="text-slate-400 uppercase text-[10px]">Audition:</span>
            {(
              [
                { id: 'stereo_wet', label: 'Stereo Wet' },
                { id: 'level_matched', label: 'Level-Matched' },
                { id: 'mono_sum', label: 'Mono Sum' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                onClick={() => setAuditionMode(m.id)}
                className={`px-2 py-1 rounded-sm border cursor-pointer ${
                  auditionMode === m.id
                    ? 'bg-slate-800 border-cyan-500/70 text-cyan-200'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              data-testid="absorption-audition-btn"
              onClick={handleAudition}
              className="flex items-center gap-1 px-2.5 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-sm cursor-pointer"
            >
              {isAuditioning ? (
                <Square size={12} className="text-rose-400" />
              ) : (
                <Play size={12} className="text-emerald-400" />
              )}
              <span>{isAuditioning ? 'Stop' : 'Audition IR'}</span>
            </button>
            <button
              data-testid="absorption-reanalyze-btn"
              onClick={() =>
                onEvaluateSpec({
                  ...spec,
                  absorptionMode: activeMode,
                  absorptionTopology: activeTopology,
                  rt60Sec: activeRt60,
                  hfDecayRatio: activeHfRatio,
                  lfDecayRatio: activeLfRatio,
                  lfCrossoverHz: activeLfHz,
                  hfCrossoverHz: activeHfHz,
                  sizeScale: activeSizeScale,
                })
              }
              className="px-2.5 py-1.5 text-xs font-medium bg-cyan-600 hover:bg-cyan-500 text-slate-950 rounded-sm cursor-pointer"
            >
              Evaluate Design
            </button>
            <button
              onClick={onInsertToGraph}
              className="px-2.5 py-1.5 text-xs bg-emerald-950/70 hover:bg-emerald-900/70 border border-emerald-600/60 text-emerald-200 rounded-sm cursor-pointer"
            >
              Push to Canvas
            </button>
          </div>
        </div>
      </div>

      {/* Section 2: Target vs Measured RT60(f) Log-Frequency SVG Plot */}
      <div
        data-testid="absorption-rt60-plot"
        className="bg-slate-900/80 border border-slate-800 rounded-sm p-3.5 space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-200">
            Target vs Measured RT60(f) Curve (Log-Frequency)
          </div>
          <div className="flex items-center gap-3 text-[10px] font-mono text-slate-400">
            <span className="flex items-center gap-1">
              <span className="inline-block w-3 h-0.5 bg-cyan-400" /> Target RT60(f)
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block w-2 h-2 rounded-full bg-emerald-400" /> Valid Measured Band
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block w-2 h-2 border border-amber-400" /> Excluded / Filter-Limited
            </span>
          </div>
        </div>

        <svg viewBox={`0 0 ${plotW} ${plotH}`} className="w-full h-auto bg-slate-950 border border-slate-800 rounded-sm">
          {/* Horizontal grid lines */}
          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const val = rt60PlotData.yMax * frac;
            const y = rt60PlotData.mapY(val);
            return (
              <g key={frac}>
                <line x1={padL} y1={y} x2={plotW - padR} y2={y} stroke="#1e293b" strokeWidth="1" />
                <text x={padL - 6} y={y + 3} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="monospace">
                  {val.toFixed(1)}s
                </text>
              </g>
            );
          })}
          {/* Vertical octave frequency grid lines */}
          {[125, 250, 500, 1000, 2000, 4000, 8000].map((f) => {
            const x = mapX(f);
            return (
              <g key={f}>
                <line x1={x} y1={padT} x2={x} y2={plotH - padB} stroke="#1e293b" strokeWidth="1" />
                <text x={x} y={plotH - 8} textAnchor="middle" fill="#64748b" fontSize="9" fontFamily="monospace">
                  {f >= 1000 ? `${f / 1000}k` : f}
                </text>
              </g>
            );
          })}
          {/* Analytical target RT60(f) curve */}
          <path d={rt60PlotData.targetPath} fill="none" stroke="#22d3ee" strokeWidth="2" strokeDasharray="5 3" />

          {/* Measured octave points (from calibration/measurement run) */}
          {rt60PlotData.measPts.map((pt) => {
            if (pt.measuredRt60Sec === null) return null;
            const x = mapX(pt.centerFreqHz);
            const y = rt60PlotData.mapY(pt.measuredRt60Sec);
            return pt.validForCalibration ? (
              <g key={pt.centerFreqHz}>
                <circle cx={x} cy={y} r="4.5" fill="#10b981" stroke="#022c22" strokeWidth="1.2" />
                <text x={x} y={y - 8} textAnchor="middle" fill="#6ee7b7" fontSize="9" fontFamily="monospace">
                  {pt.measuredRt60Sec.toFixed(2)}s
                </text>
              </g>
            ) : (
              <g key={pt.centerFreqHz}>
                <rect
                  x={x - 3.5}
                  y={y - 3.5}
                  width="7"
                  height="7"
                  fill="none"
                  stroke="#fbbf24"
                  strokeWidth="1.5"
                />
                <text x={x} y={y - 8} textAnchor="middle" fill="#fcd34d" fontSize="8" fontFamily="monospace">
                  {pt.measuredRt60Sec.toFixed(2)}s*
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Section 3: Per-Line Attenuation |H_i(f)| (dB) Plot & Effective Delay Table */}
      {analysisBundle.ok && perLineDbPlotData ? (
        <div
          data-testid="absorption-perline-plot"
          className="bg-slate-900/80 border border-slate-800 rounded-sm p-3.5 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-200">
              Per-Line Filter Response |H_i(e^jω)| (dB) — {analysisBundle.design.dimension} Mono Lines
            </div>
            <div className="text-[10px] font-mono text-slate-400">
              Longer lines receive proportionally deeper per-loop attenuation for uniform decay rate
            </div>
          </div>

          <svg viewBox={`0 0 ${plotW} ${plotH}`} className="w-full h-auto bg-slate-950 border border-slate-800 rounded-sm">
            {[0, -6, -12, -18, -24, -36]
              .filter((db) => db >= perLineDbPlotData.minDb && db <= perLineDbPlotData.maxDb)
              .map((db) => {
                const y = perLineDbPlotData.mapDbY(db);
                return (
                  <g key={db}>
                    <line
                      x1={padL}
                      y1={y}
                      x2={plotW - padR}
                      y2={y}
                      stroke={db === 0 ? '#475569' : '#1e293b'}
                      strokeWidth={db === 0 ? '1.2' : '1'}
                    />
                    <text x={padL - 6} y={y + 3} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="monospace">
                      {db}dB
                    </text>
                  </g>
                );
              })}
            {[125, 250, 500, 1000, 2000, 4000, 8000].map((f) => {
              const x = mapX(f);
              return (
                <g key={f}>
                  <line x1={x} y1={padT} x2={x} y2={plotH - padB} stroke="#1e293b" strokeWidth="1" />
                  <text x={x} y={plotH - 8} textAnchor="middle" fill="#64748b" fontSize="9" fontFamily="monospace">
                    {f >= 1000 ? `${f / 1000}k` : f}
                  </text>
                </g>
              );
            })}
            {perLineDbPlotData.paths.map((d, idx) => (
              <path
                key={idx}
                d={d}
                fill="none"
                stroke={LINE_COLORS[idx % LINE_COLORS.length]}
                strokeWidth="1.5"
                opacity="0.9"
              />
            ))}
          </svg>

          {/* Per-line effective delay vs capacity & coefficient audit table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-[11px] tabular-nums">
              <thead className="text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-1 pr-2">Line</th>
                  <th className="py-1 pr-2">Eff. m_i</th>
                  <th className="py-1 pr-2">Cap</th>
                  <th className="py-1 pr-2">D_i (ms)</th>
                  <th className="py-1 pr-2">|H(DC)|</th>
                  <th className="py-1 pr-2">|H(Nyq)|</th>
                  <th className="py-1 pr-2">Max |H|</th>
                  <th className="py-1">Max |p|</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {analysisBundle.design.lines.map((line, i) => (
                  <tr key={i}>
                    <td className="py-1 pr-2 flex items-center gap-1.5">
                      <span
                        className="inline-block w-2 h-2 rounded-full"
                        style={{ backgroundColor: LINE_COLORS[i % LINE_COLORS.length] }}
                      />
                      <span>L{i}</span>
                    </td>
                    <td className="py-1 pr-2 text-cyan-200">{line.effectiveDelaySamples}</td>
                    <td className="py-1 pr-2 text-slate-400">{analysisBundle.layout.capacitiesSamples[i]}</td>
                    <td className="py-1 pr-2">{(line.effectiveDelaySec * 1000).toFixed(2)}</td>
                    <td className="py-1 pr-2">{line.actualGainDc.toFixed(5)}</td>
                    <td className="py-1 pr-2">{line.actualGainNyq.toFixed(5)}</td>
                    <td className="py-1 pr-2">{line.peakMagnitude.toFixed(5)}</td>
                    <td className="py-1">{line.maxPoleRadius.toFixed(5)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-rose-950/40 border border-rose-700/60 rounded-sm p-3 text-xs font-mono text-rose-200">
          Layout/Absorption validation error: {!analysisBundle.ok ? analysisBundle.error : 'Unknown error'}
        </div>
      )}

      {/* Section 4: Stability Inspector, Freeze Policy & Analytical Resource Planning */}
      {analysisBundle.ok && (
        <div
          data-testid="absorption-stability-card"
          className="bg-slate-900/80 border border-slate-800 rounded-sm p-3.5 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-mono font-semibold uppercase tracking-wider text-slate-200">
              {analysisBundle.stability.isGuaranteedPassive ? (
                <ShieldCheck size={14} className="text-emerald-400" />
              ) : (
                <ShieldAlert size={14} className="text-rose-400" />
              )}
              <span>Stability Inspector &amp; Freeze Eligibility Policy</span>
            </div>
            <span
              className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded-sm border ${
                analysisBundle.stability.isGuaranteedPassive
                  ? 'bg-emerald-950/60 border-emerald-700 text-emerald-300'
                  : 'bg-rose-950/60 border-rose-700 text-rose-300'
              }`}
            >
              {analysisBundle.stability.stabilityClass}
            </span>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px] font-mono tabular-nums">
            <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
              <div className="text-[10px] text-slate-400 uppercase">σ_max(A)</div>
              <div className="text-slate-100 mt-0.5">{analysisBundle.stability.sigmaMaxA.toFixed(5)}</div>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
              <div className="text-[10px] text-slate-400 uppercase">σ_max(A)·max|H_i|</div>
              <div className="text-slate-100 mt-0.5">
                {analysisBundle.stability.sufficientDissipationBound.toFixed(5)}
              </div>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
              <div className="text-[10px] text-slate-400 uppercase">sup_f ‖A·H(f)‖₂</div>
              <div className="text-slate-100 mt-0.5">
                {analysisBundle.stability.maxFrequencyLoopNorm2.toFixed(5)}
              </div>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
              <div className="text-[10px] text-slate-400 uppercase">Freeze Policy</div>
              <div
                className={`mt-0.5 ${
                  analysisBundle.stability.freezeEligibility === 'FREEZE_SUPPORTED'
                    ? 'text-emerald-300'
                    : 'text-rose-300'
                }`}
              >
                {analysisBundle.stability.freezeEligibility}
              </div>
            </div>
          </div>

          <div className="text-[11px] font-mono text-slate-400 bg-slate-950/70 border border-slate-800/80 rounded-sm px-2.5 py-1.5">
            {analysisBundle.stability.freezePolicyReason}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400 pt-1 border-t border-slate-800/80">
            <span>
              Absorption RAM overhead: <strong className="text-slate-200">{analysisBundle.resources.totalAbsorptionOverheadBytes} B</strong>
            </span>
            <span>
              Ops/sample: <strong className="text-slate-200">{analysisBundle.resources.opsPerSampleAbsorption.totalFlopsPerSample} FLOPs</strong> (0 transcendentals in steady loop)
            </span>
            <span>
              Total FDN Mono Delay RAM:{' '}
              <strong className="text-cyan-300">
                {(analysisBundle.layout.monoDelayBytes / 1024).toFixed(2)} KiB
              </strong>
            </span>
          </div>
        </div>
      )}

      {/* Section 5: Off-Main-Thread Calibration Inspector */}
      <div
        data-testid="absorption-calibration-card"
        className="bg-slate-900/80 border border-slate-800 rounded-sm p-3.5 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-mono font-semibold uppercase tracking-wider text-slate-200">
            <Wrench size={14} className="text-cyan-400" />
            <span>Off-Main-Thread RT60 Calibration Inspector</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              data-testid="absorption-measure-btn"
              disabled={calRunning}
              onClick={() => runWorkerCalibration(true)}
              className="px-2.5 py-1.5 text-xs font-mono bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700 text-slate-200 rounded-sm cursor-pointer"
            >
              Measure Only
            </button>
            <button
              data-testid="absorption-calibrate-btn"
              disabled={calRunning}
              onClick={() => runWorkerCalibration(false)}
              className="px-2.5 py-1.5 text-xs font-mono font-semibold bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-slate-950 rounded-sm cursor-pointer"
            >
              Calibrate (Worker)
            </button>
            {calRunning && (
              <button
                data-testid="absorption-cancel-btn"
                onClick={handleCancelCalibration}
                className="px-2.5 py-1.5 text-xs font-mono bg-rose-950 hover:bg-rose-900 border border-rose-600 text-rose-200 rounded-sm cursor-pointer"
              >
                Cancel
              </button>
            )}
            {calResult && (
              <>
                <button
                  data-testid="absorption-apply-calibrated-btn"
                  onClick={handleApplyCalibratedParams}
                  className="px-2.5 py-1.5 text-xs font-mono bg-emerald-950 hover:bg-emerald-900 border border-emerald-600 text-emerald-200 rounded-sm cursor-pointer"
                >
                  Apply Calibrated
                </button>
                <button
                  onClick={() => triggerJsonDownload(calResult, `candles_m3_3_calibration_${spec.id}.json`)}
                  className="flex items-center gap-1 px-2 py-1.5 text-xs font-mono bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-sm cursor-pointer"
                >
                  <Download size={12} />
                  <span>JSON</span>
                </button>
              </>
            )}
          </div>
        </div>

        {calRunning && (
          <div
            data-testid="absorption-calibration-progress"
            className="bg-slate-950 border border-cyan-800/60 rounded-sm px-3 py-2 text-[11px] font-mono text-cyan-200 flex items-center justify-between"
          >
            <span className="flex items-center gap-2">
              <Activity size={13} className="animate-pulse text-cyan-400" />
              <span>{calProgress.label || 'Running off-main-thread calibration...'}</span>
            </span>
            <span className="tabular-nums">
              {calProgress.done}/{calProgress.total}
            </span>
          </div>
        )}

        {calResult && (
          <div data-testid="absorption-calibration-results" className="space-y-2.5">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px] font-mono tabular-nums">
              <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
                <div className="text-[10px] text-slate-400 uppercase">Status</div>
                <div className="mt-0.5 flex items-center gap-1">
                  {calResult.status === 'CALIBRATED' ? (
                    <CheckCircle2 size={12} className="text-emerald-400" />
                  ) : (
                    <AlertTriangle size={12} className="text-amber-400" />
                  )}
                  <span className="text-slate-100">{calResult.status}</span>
                </div>
              </div>
              <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
                <div className="text-[10px] text-slate-400 uppercase">Broadband (Before → After)</div>
                <div className="text-slate-100 mt-0.5">
                  {fmtSec(calResult.beforeBroadbandRt60Sec)} → {fmtSec(calResult.afterBroadbandRt60Sec)}
                </div>
              </div>
              <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
                <div className="text-[10px] text-slate-400 uppercase">RMS Log Err</div>
                <div className="text-slate-100 mt-0.5">
                  {calResult.beforeRmsLogError?.toFixed(4) ?? 'N/A'} →{' '}
                  <span className="text-emerald-300">
                    {calResult.afterRmsLogError?.toFixed(4) ?? 'N/A'}
                  </span>
                </div>
              </div>
              <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
                <div className="text-[10px] text-slate-400 uppercase">Execution</div>
                <div className="text-slate-100 mt-0.5">
                  {calResult.iterationCount} iters · {calResult.elapsedMs}ms{' '}
                  {calInWorker ? '(Worker)' : '(Fallback)'}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left font-mono text-[11px] tabular-nums">
                <thead className="text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-1 pr-2">Band</th>
                    <th className="py-1 pr-2">Target</th>
                    <th className="py-1 pr-2">Before</th>
                    <th className="py-1 pr-2">After</th>
                    <th className="py-1 pr-2">Err %</th>
                    <th className="py-1 pr-2">Metric</th>
                    <th className="py-1">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {calResult.afterBands.map((b, idx) => {
                    const before = calResult.beforeBands[idx];
                    return (
                      <tr key={b.centerFreqHz}>
                        <td className="py-1 pr-2 text-slate-200">{b.centerFreqHz} Hz</td>
                        <td className="py-1 pr-2 text-cyan-300">{fmtSec(b.targetRt60Sec)}</td>
                        <td className="py-1 pr-2 text-slate-400">{fmtSec(before?.measuredRt60Sec)}</td>
                        <td className="py-1 pr-2 text-slate-100">{fmtSec(b.measuredRt60Sec)}</td>
                        <td
                          className={`py-1 pr-2 ${
                            b.relativeErrorPct !== null && Math.abs(b.relativeErrorPct) <= 8
                              ? 'text-emerald-300'
                              : 'text-amber-300'
                          }`}
                        >
                          {b.relativeErrorPct !== null
                            ? `${b.relativeErrorPct >= 0 ? '+' : ''}${b.relativeErrorPct.toFixed(1)}%`
                            : 'N/A'}
                        </td>
                        <td className="py-1 pr-2 text-slate-400">{b.metricUsed}</td>
                        <td className="py-1">
                          <span
                            className={
                              b.validForCalibration ? 'text-emerald-400' : 'text-amber-400'
                            }
                          >
                            {b.validForCalibration ? b.status : `${b.status} (excl.)`}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Explicit baseline candidate info */}
      {candidate && (
        <div className="text-[10px] font-mono text-slate-500 flex justify-between">
          <span>Active Designer Candidate: {candidate.label}</span>
          <span>Multichannel Decay: Stereo-Energy T30 = {fmtSec(candidate.decay.t30StereoEnergySec ?? candidate.decay.t30Sec)}</span>
        </div>
      )}
    </div>
  );
}

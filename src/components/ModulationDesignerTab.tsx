import React, { useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Cpu,
  Download,
  Play,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Square,
  Waves,
} from 'lucide-react';
import {
  classifyPitchRegime,
  estimateModulationResources,
  generateModulationTrajectoryPreview,
  getMusicalCharacterDefaults,
  ModulationModeName,
  ModulationPhaseModeName,
  ModulationSafetyPolicyName,
  MusicalModulationCharacter,
  SmoothRandomCurveName,
} from '../dsp/modulation';
import type { FractionalDelayInterpolator } from '../dsp/primitives/fractionalDelay';
import { resolveStereoFdnLayout } from '../dsp/fdn/topology/stereoFdnLayout';
import {
  FdnCandidateEvaluation,
  FdnDesignerSpec,
  generateFdnCandidateVisualGraph,
} from '../dsp/fdn/designer/fdnDesigner';
import { compileVisualGraph } from '../dsp/compiler';
import { createCausalExecutor } from '../dsp/executor';
import {
  LabExperimentWorkerClient,
  ModulationAnalyzeResult,
  ModulationSweepResult,
} from '../workers/labExperimentClient';

interface ModulationDesignerTabProps {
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

function fmtBytes(b: number): string {
  if (b >= 1024) return `${(b / 1024).toFixed(2)} KiB`;
  return `${b} B`;
}

function fmtNum(v: number | null | undefined, digits = 3, unit = ''): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'N/A';
  return `${v.toFixed(digits)}${unit}`;
}

function triggerJsonDownload(obj: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ModulationDesignerTab({
  spec,
  candidate,
  workerClient,
  onUpdateSpec,
  onEvaluateSpec,
  onInsertToGraph,
  onNotice,
}: ModulationDesignerTabProps) {
  const [controlView, setControlView] = useState<'musical' | 'advanced'>('musical');
  const [character, setCharacter] = useState<MusicalModulationCharacter>(
    spec.modulationEnabled ? 'subtle' : 'static',
  );

  // Worker LTV analysis & bounded sweep state
  const [analyzeRunning, setAnalyzeRunning] = useState(false);
  const [sweepRunning, setSweepRunning] = useState(false);
  const [workerProgress, setWorkerProgress] = useState<{ done: number; total: number; label?: string }>({
    done: 0,
    total: 0,
  });
  const [analyzeResult, setAnalyzeResult] = useState<ModulationAnalyzeResult | null>(null);
  const [sweepResult, setSweepResult] = useState<ModulationSweepResult | null>(null);
  const [executedInWorker, setExecutedInWorker] = useState<boolean | null>(null);

  // A/B Audition (Static vs Modulated)
  const [auditionTarget, setAuditionTarget] = useState<'modulated' | 'static'>('modulated');
  const [auditionMonitor, setAuditionMonitor] = useState<'stereo_wet' | 'mono_sum'>('stereo_wet');
  const [isAuditioning, setIsAuditioning] = useState(false);
  const auditionCtxRef = useRef<AudioContext | null>(null);
  const auditionSrcRef = useRef<AudioBufferSourceNode | null>(null);

  const modEnabled = Boolean(spec.modulationEnabled);
  const modMode: ModulationModeName = spec.modulationMode ?? (modEnabled ? 'multiRateSine' : 'none');
  const modDepthMs = spec.modDepthMs ?? (modEnabled ? 0.35 : 0);
  const modRateHz = spec.modRateHz ?? 0.38;
  const modRateSpread = spec.modRateSpread ?? 0.28;
  const modPhaseMode: ModulationPhaseModeName = spec.modPhaseMode ?? 'quadrature';
  const modSeed = spec.modSeed ?? 3401;
  const modInterp: FractionalDelayInterpolator = spec.modInterpolation ?? 'cubic';
  const modSafety: ModulationSafetyPolicyName = spec.modulationSafetyPolicy ?? 'balancedMusical';
  const modCurve: SmoothRandomCurveName = spec.modSmoothCurve ?? 'smoothstep';
  const fullLineMask = (1 << spec.dimension) - 1;
  const modLineMask =
    typeof spec.modLineMask === 'number' && spec.modLineMask > 0
      ? spec.modLineMask & fullLineMask
      : fullLineMask;
  const memProfile = spec.memoryProfile ?? 'compact';

  // Deterministic live layout, modulation plan, trajectory preview, and analytical resources
  const liveBundle = useMemo(() => {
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
          sizeScale: spec.sizeScale ?? 1.0,
          seed: spec.seed,
          customDelaysMs: spec.customDelaysMs,
          matrixA: spec.customMatrixA ?? undefined,
          matrixB: spec.customMatrixB ?? undefined,
          matrixC: spec.customMatrixC ?? undefined,
          matrixD: spec.customMatrixD ?? undefined,
          absorptionMode: spec.absorptionMode ?? 'THREE_BAND_RT60',
          absorptionTopology: spec.absorptionTopology ?? 'firstOrderShelf',
          rt60Sec: spec.rt60Sec ?? 2.4,
          hfDecayRatio: spec.hfDecayRatio ?? 0.5,
          lfDecayRatio: spec.lfDecayRatio ?? 1.05,
          lfCrossoverHz: spec.lfCrossoverHz ?? 240,
          hfCrossoverHz: spec.hfCrossoverHz ?? 3200,
          modulationEnabled: modEnabled,
          modulationMode: modMode,
          modDepthMs,
          modRateHz,
          modRateSpread,
          modPhaseMode,
          modSeed,
          modInterpolation: modInterp,
          modulationSafetyPolicy: modSafety,
          modLineMask,
          modSmoothCurve: modCurve,
        },
        spec.sampleRate,
        memProfile,
      );
      const plan = layout.modulationPlan;
      const trajectory = generateModulationTrajectoryPreview(plan, 4.0, 240);
      const resources = estimateModulationResources(plan, memProfile);
      const pitchRegime = classifyPitchRegime(plan.estimatedPeakPitchCents);
      return { ok: true as const, layout, plan, trajectory, resources, pitchRegime };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }, [
    spec,
    modEnabled,
    modMode,
    modDepthMs,
    modRateHz,
    modRateSpread,
    modPhaseMode,
    modSeed,
    modInterp,
    modSafety,
    modLineMask,
    modCurve,
    memProfile,
  ]);

  const applyCharacter = (char: MusicalModulationCharacter) => {
    setCharacter(char);
    const defaults = getMusicalCharacterDefaults(char);
    onUpdateSpec({
      modulationEnabled: defaults.enabled,
      modulationMode: defaults.mode,
      modDepthMs: defaults.depthMs,
      modRateHz: defaults.rateHz,
      modRateSpread: defaults.rateSpread,
      modPhaseMode: defaults.phaseMode,
      modInterpolation: defaults.interpolation,
      modLineMask: 0,
    });
    onNotice({
      kind: 'ok',
      text: `Loaded "${char}" modulation character (${defaults.mode}, depth=${defaults.depthMs} ms, rate=${defaults.rateHz} Hz, ${defaults.interpolation}).`,
    });
  };

  const toggleLineMaskBit = (lineIndex: number) => {
    const bit = 1 << lineIndex;
    const nextMask = (modLineMask ^ bit) & fullLineMask;
    // Prevent empty mask (at least 1 line if enabled)
    if (nextMask === 0) {
      onNotice({ kind: 'warn', text: 'At least one FDN line must remain active when modulation is enabled.' });
      return;
    }
    onUpdateSpec({ modLineMask: nextMask === fullLineMask ? 0 : nextMask });
  };

  const buildActiveSpec = (): FdnDesignerSpec => ({
    ...spec,
    modulationEnabled: modEnabled,
    modulationMode: modMode,
    modDepthMs,
    modRateHz,
    modRateSpread,
    modPhaseMode,
    modSeed,
    modInterpolation: modInterp,
    modulationSafetyPolicy: modSafety,
    modLineMask: modLineMask === fullLineMask ? 0 : modLineMask,
    modSmoothCurve: modCurve,
  });

  const handleRunAnalyze = async () => {
    if (!workerClient) return;
    setAnalyzeRunning(true);
    setWorkerProgress({ done: 0, total: 3, label: 'Launching LTV Analysis Worker...' });
    try {
      const targetSpec = buildActiveSpec();
      const { result, meta } = await workerClient.runModulationAnalyze(
        targetSpec,
        { ensembleSize: 4, frequenciesHz: [220, 440, 1000, 2000] },
        (p) => setWorkerProgress({ done: p.completed, total: p.total, label: p.label }),
      );
      setAnalyzeResult(result);
      setExecutedInWorker(meta.executedInWorker);
      onNotice({
        kind: 'ok',
        text: `LTV Analysis complete (${result.elapsedMs} ms, ${meta.executedInWorker ? 'Web Worker' : 'headless'}): spectral persistence ${fmtNum(result.modulatedEnsemble.spectralPersistence.persistenceReductionVsStaticDb, 2, ' dB')} vs static.`,
      });
    } catch (err: any) {
      if (err?.message === 'WORKER_REQUEST_CANCELLED') {
        onNotice({ kind: 'warn', text: 'LTV modulation analysis cancelled immediately.' });
      } else {
        onNotice({ kind: 'err', text: err?.message || 'LTV modulation analysis failed.' });
      }
    } finally {
      setAnalyzeRunning(false);
    }
  };

  const handleRunSweep = async () => {
    if (!workerClient) return;
    setSweepRunning(true);
    setWorkerProgress({ done: 0, total: 12, label: 'Launching Modulation Sweep Worker...' });
    try {
      const targetSpec = buildActiveSpec();
      const { result, meta } = await workerClient.runModulationSweep(
        {
          baseSpec: targetSpec,
          modes: ['multiRateSine', 'smoothRandom'],
          depthsMs: [0.25, 0.45, 0.85],
          ratesHz: [0.35, 0.7],
          interpolators: ['linear', 'cubic'],
          maxPoints: 12,
        },
        (p) => setWorkerProgress({ done: p.completed, total: p.total, label: p.label }),
      );
      setSweepResult(result);
      setExecutedInWorker(meta.executedInWorker);
      const paretoCount = result.entries.filter((e) => e.isParetoOptimal).length;
      onNotice({
        kind: result.cancelled ? 'warn' : 'ok',
        text: `Modulation Sweep complete: ${result.completedCount}/${result.totalPlanned} candidates, ${paretoCount} Pareto-optimal (${result.elapsedMs} ms, ${meta.executedInWorker ? 'Web Worker' : 'headless'}).`,
      });
    } catch (err: any) {
      if (err?.message === 'WORKER_REQUEST_CANCELLED') {
        onNotice({ kind: 'warn', text: 'Modulation sweep cancelled immediately (worker terminated).' });
      } else {
        onNotice({ kind: 'err', text: err?.message || 'Modulation sweep failed.' });
      }
    } finally {
      setSweepRunning(false);
    }
  };

  const handleCancelWorker = () => {
    workerClient?.cancelActive();
    setAnalyzeRunning(false);
    setSweepRunning(false);
  };

  const handleAudition = async (which: 'modulated' | 'static') => {
    setAuditionTarget(which);
    if (isAuditioning) {
      try {
        auditionSrcRef.current?.stop();
      } catch {
        // ignore
      }
      auditionSrcRef.current = null;
      setIsAuditioning(false);
      return;
    }
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) {
        onNotice({ kind: 'warn', text: 'Web Audio API unavailable in this environment.' });
        return;
      }
      const activeSpec = buildActiveSpec();
      const evalSpec: FdnDesignerSpec =
        which === 'static'
          ? { ...activeSpec, modulationEnabled: false, modulationMode: 'none', modDepthMs: 0, dryMix: 0, wetMix: 1 }
          : { ...activeSpec, dryMix: 0, wetMix: 1 };

      const { nodes, edges } = generateFdnCandidateVisualGraph(evalSpec, { includeLimiter: true });
      const compiled = compileVisualGraph(nodes, edges, {}, {
        sampleRate: evalSpec.sampleRate,
        memoryProfile: memProfile,
        temporalSemantics: 'causal_topological_v1',
      });
      if (!compiled.ok || !compiled.ir) {
        onNotice({ kind: 'err', text: 'Failed to compile candidate for modulation audition.' });
        return;
      }
      const exec = createCausalExecutor();
      exec.prepare(compiled.ir, { enableParamSmoothing: false });
      const len = Math.round(evalSpec.sampleRate * 2.0);
      const inL = new Float32Array(len);
      const inR = new Float32Array(len);
      // Short plucked chord excitation (220/330/440 Hz burst + impulse) reveals pitch & metallic tail cleanly
      inL[0] = 0.6;
      inR[0] = 0.6;
      const burstLen = Math.min(len, Math.round(evalSpec.sampleRate * 0.14));
      for (let i = 0; i < burstLen; i++) {
        const env = Math.exp(-i / (evalSpec.sampleRate * 0.035));
        const t = i / evalSpec.sampleRate;
        const sig =
          0.18 *
          env *
          (Math.sin(2 * Math.PI * 220 * t) +
            0.7 * Math.sin(2 * Math.PI * 330 * t) +
            0.5 * Math.sin(2 * Math.PI * 440 * t));
        inL[i] += sig;
        inR[i] += sig;
      }
      const outL = new Float32Array(len);
      const outR = new Float32Array(len);
      exec.processBlock(inL, inR, outL, outR, len);
      exec.dispose();

      if (!auditionCtxRef.current) {
        auditionCtxRef.current = new AudioCtx({ sampleRate: evalSpec.sampleRate });
      }
      const ctx = auditionCtxRef.current;
      if (ctx.state === 'suspended') await ctx.resume();

      const buf = ctx.createBuffer(2, len, evalSpec.sampleRate);
      let sumSq = 0;
      let pk = 0;
      for (let i = 0; i < len; i++) {
        const l = auditionMonitor === 'mono_sum' ? (outL[i] + outR[i]) * 0.5 : outL[i];
        const r = auditionMonitor === 'mono_sum' ? l : outR[i];
        sumSq += l * l + r * r;
        pk = Math.max(pk, Math.abs(l), Math.abs(r));
      }
      const rms = Math.sqrt(sumSq / Math.max(1, 2 * len));
      const scale = Math.min(pk > 1e-6 ? 0.8 / pk : 1.0, rms > 1e-6 ? 0.14 / rms : 1.0);
      const ch0 = buf.getChannelData(0);
      const ch1 = buf.getChannelData(1);
      for (let i = 0; i < len; i++) {
        const l = auditionMonitor === 'mono_sum' ? (outL[i] + outR[i]) * 0.5 : outL[i];
        const r = auditionMonitor === 'mono_sum' ? l : outR[i];
        ch0[i] = l * scale;
        ch1[i] = r * scale;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.onended = () => setIsAuditioning(false);
      auditionSrcRef.current = src;
      setIsAuditioning(true);
      src.start();
    } catch (err: any) {
      setIsAuditioning(false);
      onNotice({ kind: 'err', text: err?.message || 'Audition playback failed.' });
    }
  };

  // Trajectory SVG coordinates
  const plotW = 680;
  const plotH = 175;
  const padL = 44;
  const padR = 14;
  const padT = 14;
  const padB = 24;
  const innerW = plotW - padL - padR;
  const innerH = plotH - padT - padB;

  const trajectoryPlot = useMemo(() => {
    if (!liveBundle.ok) return null;
    const tr = liveBundle.trajectory;
    const maxAbs = Math.max(
      0.1,
      ...tr.perLineStats.map((s) => Math.max(Math.abs(s.minDeltaMs), Math.abs(s.maxDeltaMs))),
    );
    const yBound = Math.ceil(maxAbs * 1.15 * 20) / 20;
    const mapX = (t: number) => padL + (t / Math.max(0.1, tr.durationSec)) * innerW;
    const mapY = (dMs: number) => padT + innerH * 0.5 - (dMs / yBound) * (innerH * 0.48);
    const paths = tr.perLineDeltaMs.map((series) =>
      series
        .map((v, idx) => `${idx === 0 ? 'M' : 'L'} ${mapX(tr.timeSec[idx] ?? 0).toFixed(1)} ${mapY(v).toFixed(1)}`)
        .join(' '),
    );
    return { yBound, mapX, mapY, paths };
  }, [liveBundle]);

  const anyWorkerBusy = analyzeRunning || sweepRunning;

  return (
    <div data-testid="modulation-designer-tab" className="space-y-4">
      {/* Section 1: Modulation Controls (Musical & Advanced) */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-sm p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity size={14} className="text-cyan-400" />
            <span className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-200">
              Internal FDN Delay Modulation &amp; Fractional Delay
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              data-testid="mod-view-musical"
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
              data-testid="mod-view-advanced"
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

        {/* Experimental All-Pass Warning Banner */}
        {modInterp === 'allpassExperimental' && (
          <div
            data-testid="mod-allpass-experimental-banner"
            className="bg-amber-950/40 border border-amber-600/70 rounded-sm px-3 py-2 text-[11px] font-mono text-amber-200 flex items-start gap-2"
          >
            <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
            <div>
              <strong className="text-amber-300">ALLPASS_FRACTIONAL_DELAY_EXPERIMENTAL</strong> — 1st-order Thiran
              all-pass fractional delay is stateful and NOT proven LTV energy-passive under modulation. Lossless Freeze
              is automatically rejected (<span className="text-rose-300">MODULATED_FREEZE_REJECTED</span>). Use{' '}
              <span className="text-cyan-300">cubic</span> or <span className="text-cyan-300">linear</span> for
              production presets.
            </div>
          </div>
        )}

        {/* Musical Character Selector */}
        <div className="grid grid-cols-4 gap-1.5">
          {(
            [
              { id: 'static', label: 'Static', sub: '0 ms · LTI' },
              { id: 'subtle', label: 'Subtle', sub: '0.35 ms · Sine' },
              { id: 'organic', label: 'Organic', sub: '0.65 ms · Drift' },
              { id: 'creative', label: 'Creative', sub: '1.80 ms · Chorus' },
            ] as const
          ).map((c) => (
            <button
              key={c.id}
              data-testid={`mod-char-${c.id}`}
              onClick={() => applyCharacter(c.id)}
              className={`px-2 py-1.5 rounded-sm border text-left transition-colors cursor-pointer ${
                character === c.id
                  ? 'bg-cyan-950/80 border-cyan-500 text-cyan-200'
                  : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
              }`}
            >
              <div className="text-xs font-mono font-semibold">{c.label}</div>
              <div className="text-[10px] font-mono text-slate-400">{c.sub}</div>
            </button>
          ))}
        </div>

        {/* Musical vs Advanced Parameter Controls */}
        {controlView === 'musical' ? (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-1">
            <div>
              <div className="flex justify-between text-[11px] font-mono mb-1">
                <span className="text-slate-400">Depth (ms)</span>
                <span className="text-cyan-300 tabular-nums">{modDepthMs.toFixed(2)} ms</span>
              </div>
              <input
                data-testid="mod-depth-slider"
                type="range"
                min="0"
                max={memProfile === 'compact' ? '4.0' : '6.0'}
                step="0.05"
                value={modDepthMs}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  onUpdateSpec({
                    modulationEnabled: v > 0,
                    modulationMode: v > 0 ? (modMode === 'none' ? 'multiRateSine' : modMode) : 'none',
                    modDepthMs: v,
                  });
                }}
                className="w-full accent-cyan-500"
              />
            </div>
            <div>
              <div className="flex justify-between text-[11px] font-mono mb-1">
                <span className="text-slate-400">Rate (Hz)</span>
                <span className="text-cyan-300 tabular-nums">{modRateHz.toFixed(2)} Hz</span>
              </div>
              <input
                data-testid="mod-rate-slider"
                type="range"
                min="0.05"
                max="4.0"
                step="0.02"
                value={modRateHz}
                onChange={(e) => onUpdateSpec({ modRateHz: parseFloat(e.target.value) })}
                className="w-full accent-cyan-500"
              />
            </div>
            <div>
              <div className="flex justify-between text-[11px] font-mono mb-1">
                <span className="text-slate-400">Rate Spread</span>
                <span className="text-cyan-300 tabular-nums">{(modRateSpread * 100).toFixed(0)}%</span>
              </div>
              <input
                data-testid="mod-spread-slider"
                type="range"
                min="0"
                max="0.85"
                step="0.02"
                value={modRateSpread}
                onChange={(e) => onUpdateSpec({ modRateSpread: parseFloat(e.target.value) })}
                className="w-full accent-cyan-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-mono text-slate-400 mb-1">Interpolator</label>
              <select
                data-testid="mod-interp-select"
                value={modInterp}
                onChange={(e) =>
                  onUpdateSpec({ modInterpolation: e.target.value as FractionalDelayInterpolator })
                }
                className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px] font-mono text-slate-200"
              >
                <option value="cubic">Cubic (Catmull-Rom 4pt)</option>
                <option value="linear">Linear (2pt Eco)</option>
                <option value="integer">Integer (Zero-Frac)</option>
                <option value="allpassExperimental">All-Pass Thiran (Experimental)</option>
              </select>
            </div>
          </div>
        ) : (
          <div className="space-y-3 pt-1">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 text-xs font-mono">
              <div>
                <label className="block text-[10px] uppercase text-slate-400 mb-1">Generator Mode</label>
                <select
                  data-testid="mod-mode-select"
                  value={modMode}
                  onChange={(e) => {
                    const m = e.target.value as ModulationModeName;
                    onUpdateSpec({
                      modulationEnabled: m !== 'none',
                      modulationMode: m,
                      modDepthMs: m !== 'none' && modDepthMs <= 0 ? 0.35 : modDepthMs,
                    });
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px]"
                >
                  <option value="none">None (Static Bit-Exact)</option>
                  <option value="sine">Single-Rate LUT Sine</option>
                  <option value="multiRateSine">Multi-Rate LUT Sine</option>
                  <option value="smoothRandom">Smooth Random (Aperiodic)</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] uppercase text-slate-400 mb-1">Interpolator</label>
                <select
                  data-testid="mod-interp-select"
                  value={modInterp}
                  onChange={(e) =>
                    onUpdateSpec({ modInterpolation: e.target.value as FractionalDelayInterpolator })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px]"
                >
                  <option value="cubic">Cubic (Catmull-Rom)</option>
                  <option value="linear">Linear (2pt)</option>
                  <option value="integer">Integer</option>
                  <option value="allpassExperimental">All-Pass Thiran (Exp.)</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] uppercase text-slate-400 mb-1">Phase Distribution</label>
                <select
                  data-testid="mod-phase-select"
                  value={modPhaseMode}
                  onChange={(e) =>
                    onUpdateSpec({ modPhaseMode: e.target.value as ModulationPhaseModeName })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px]"
                >
                  <option value="quadrature">Quadrature (Balanced)</option>
                  <option value="uniformSpread">Uniform Spread</option>
                  <option value="alternating">Alternating (0 / π)</option>
                  <option value="independentSeeded">Independent Seeded</option>
                  <option value="rateSpread">Rate-Spread Offset</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] uppercase text-slate-400 mb-1">Smooth Curve</label>
                <select
                  value={modCurve}
                  onChange={(e) => onUpdateSpec({ modSmoothCurve: e.target.value as SmoothRandomCurveName })}
                  className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px]"
                >
                  <option value="smoothstep">C1 Smoothstep</option>
                  <option value="raisedCosine">Raised Cosine</option>
                  <option value="cubicHermite">C2 Quintic Hermite</option>
                  <option value="linear">Linear Ramp</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] uppercase text-slate-400 mb-1">Depth (ms)</label>
                <input
                  type="number"
                  min="0"
                  max="8"
                  step="0.05"
                  value={modDepthMs}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    if (Number.isFinite(v)) {
                      onUpdateSpec({ modulationEnabled: v > 0 && modMode !== 'none', modDepthMs: Math.max(0, v) });
                    }
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px] tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[10px] uppercase text-slate-400 mb-1">Base Rate (Hz)</label>
                <input
                  type="number"
                  min="0.02"
                  max="12"
                  step="0.05"
                  value={modRateHz}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    if (Number.isFinite(v)) onUpdateSpec({ modRateHz: Math.max(0.02, Math.min(12, v)) });
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px] tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[10px] uppercase text-slate-400 mb-1">Safety Policy</label>
                <select
                  value={modSafety}
                  onChange={(e) =>
                    onUpdateSpec({ modulationSafetyPolicy: e.target.value as ModulationSafetyPolicyName })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px]"
                >
                  <option value="strictConservative">Strict Conservative (≤2 ms)</option>
                  <option value="balancedMusical">Balanced Musical (≤4 ms)</option>
                  <option value="experimental">Experimental</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] uppercase text-slate-400 mb-1">PRNG Seed</label>
                <input
                  type="number"
                  min="1"
                  max="999999"
                  step="1"
                  value={modSeed}
                  onChange={(e) => {
                    const v = parseInt(e.target.value, 10);
                    if (Number.isFinite(v) && v >= 1) onUpdateSpec({ modSeed: v });
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 text-[11px] tabular-nums"
                />
              </div>
            </div>

            {/* Selective Line Modulation Mask */}
            <div className="flex flex-wrap items-center gap-3 pt-1.5 border-t border-slate-800/80 text-[11px] font-mono">
              <span className="text-slate-400 uppercase text-[10px]">Selective Lines:</span>
              {Array.from({ length: spec.dimension }).map((_, i) => {
                const active = ((modLineMask >> i) & 1) === 1;
                return (
                  <label key={i} className="flex items-center gap-1 cursor-pointer text-slate-200">
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => toggleLineMaskBit(i)}
                      className="accent-cyan-500"
                    />
                    <span style={{ color: LINE_COLORS[i % LINE_COLORS.length] }}>L{i}</span>
                  </label>
                );
              })}
              <span className="ml-auto text-slate-400">
                Profile:{' '}
                <select
                  value={memProfile}
                  onChange={(e) => onUpdateSpec({ memoryProfile: e.target.value as 'compact' | 'flexible' })}
                  className="bg-slate-950 border border-slate-700 rounded-sm px-1.5 py-0.5 text-[11px] text-slate-200"
                >
                  <option value="compact">Compact</option>
                  <option value="flexible">Flexible</option>
                </select>
              </span>
            </div>
          </div>
        )}

        {/* Action & A/B Audition Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800">
          <div className="flex items-center gap-1.5 text-[11px] font-mono">
            <span className="text-slate-400 uppercase text-[10px]">A/B Audition:</span>
            <button
              data-testid="mod-audition-static-btn"
              onClick={() => handleAudition('static')}
              className={`flex items-center gap-1 px-2 py-1 rounded-sm border cursor-pointer ${
                isAuditioning && auditionTarget === 'static'
                  ? 'bg-rose-950 border-rose-600 text-rose-200'
                  : 'bg-slate-950 border-slate-700 text-slate-300 hover:bg-slate-800'
              }`}
            >
              {isAuditioning && auditionTarget === 'static' ? <Square size={11} /> : <Play size={11} />}
              <span>Static</span>
            </button>
            <button
              data-testid="mod-audition-modulated-btn"
              onClick={() => handleAudition('modulated')}
              className={`flex items-center gap-1 px-2 py-1 rounded-sm border cursor-pointer ${
                isAuditioning && auditionTarget === 'modulated'
                  ? 'bg-rose-950 border-rose-600 text-rose-200'
                  : 'bg-slate-800 border-cyan-600/60 text-cyan-200 hover:bg-slate-700'
              }`}
            >
              {isAuditioning && auditionTarget === 'modulated' ? <Square size={11} /> : <Play size={11} />}
              <span>Modulated</span>
            </button>
            <button
              onClick={() => setAuditionMonitor((m) => (m === 'stereo_wet' ? 'mono_sum' : 'stereo_wet'))}
              className="px-2 py-1 rounded-sm border border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200 cursor-pointer"
            >
              {auditionMonitor === 'stereo_wet' ? 'Stereo' : 'Mono Sum'}
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              data-testid="mod-evaluate-btn"
              onClick={() =>
                onEvaluateSpec(
                  buildActiveSpec(),
                  `Evaluated modulated candidate (${modEnabled ? `${modMode} ${modDepthMs.toFixed(2)}ms` : 'static bit-exact'}).`,
                )
              }
              className="px-2.5 py-1.5 text-xs font-medium bg-cyan-600 hover:bg-cyan-500 text-slate-950 rounded-sm cursor-pointer"
            >
              Evaluate
            </button>
            <button
              data-testid="mod-apply-canvas-btn"
              onClick={onInsertToGraph}
              className="px-2.5 py-1.5 text-xs bg-emerald-950/70 hover:bg-emerald-900/70 border border-emerald-600/60 text-emerald-200 rounded-sm cursor-pointer"
            >
              Apply to Canvas
            </button>
          </div>
        </div>
      </div>

      {/* Section 2: Deterministic Trajectory Inspector (THEORETICAL PREVIEW) */}
      {liveBundle.ok && trajectoryPlot && (
        <div
          data-testid="mod-trajectory-inspector"
          className="bg-slate-900/80 border border-slate-800 rounded-sm p-3.5 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Waves size={14} className="text-cyan-400" />
              <span className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-200">
                Delay Excursion Trajectories Δm_i(t) (ms)
              </span>
              <span
                data-testid="mod-trajectory-source-badge"
                className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded-sm border border-cyan-700/60 bg-cyan-950/60 text-cyan-300"
              >
                THEORETICAL PREVIEW
              </span>
            </div>
            <div className="flex items-center gap-3 text-[11px] font-mono text-slate-400 tabular-nums">
              <span>
                ΣΔm RMS: <strong className="text-slate-200">{liveBundle.trajectory.excursionSumRmsMs.toFixed(3)} ms</strong>
              </span>
              <span>
                Max |r_ij|: <strong className="text-slate-200">{liveBundle.trajectory.maxPairwiseCorrelation.toFixed(3)}</strong>
              </span>
            </div>
          </div>

          <svg viewBox={`0 0 ${plotW} ${plotH}`} className="w-full h-auto bg-slate-950 border border-slate-800 rounded-sm">
            {[-1, -0.5, 0, 0.5, 1].map((frac) => {
              const val = frac * trajectoryPlot.yBound;
              const y = trajectoryPlot.mapY(val);
              return (
                <g key={frac}>
                  <line
                    x1={padL}
                    y1={y}
                    x2={plotW - padR}
                    y2={y}
                    stroke={frac === 0 ? '#475569' : '#1e293b'}
                    strokeWidth={frac === 0 ? '1.2' : '1'}
                  />
                  <text x={padL - 6} y={y + 3} textAnchor="end" fill="#64748b" fontSize="9" fontFamily="monospace">
                    {val >= 0 ? `+${val.toFixed(2)}` : val.toFixed(2)}
                  </text>
                </g>
              );
            })}
            {[0, 1, 2, 3, 4].map((t) => {
              const x = trajectoryPlot.mapX(t);
              return (
                <g key={t}>
                  <line x1={x} y1={padT} x2={x} y2={plotH - padB} stroke="#1e293b" strokeWidth="1" />
                  <text x={x} y={plotH - 7} textAnchor="middle" fill="#64748b" fontSize="9" fontFamily="monospace">
                    {t}s
                  </text>
                </g>
              );
            })}
            {trajectoryPlot.paths.map((d, idx) => (
              <path
                key={idx}
                d={d}
                fill="none"
                stroke={LINE_COLORS[idx % LINE_COLORS.length]}
                strokeWidth="1.5"
                opacity={liveBundle.plan.lines[idx]?.active ? '0.92' : '0.25'}
              />
            ))}
          </svg>

          {/* Per-line excursion & pitch summary table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-[11px] tabular-nums">
              <thead className="text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-1 pr-2">Line</th>
                  <th className="py-1 pr-2">m_i (smp)</th>
                  <th className="py-1 pr-2">Cap</th>
                  <th className="py-1 pr-2">Rate (Hz)</th>
                  <th className="py-1 pr-2">Depth (ms)</th>
                  <th className="py-1 pr-2">Peak Vel</th>
                  <th className="py-1">Peak Pitch</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {liveBundle.plan.lines.map((line, i) => {
                  const st = liveBundle.trajectory.perLineStats[i];
                  return (
                    <tr key={i}>
                      <td className="py-1 pr-2 flex items-center gap-1.5">
                        <span
                          className="inline-block w-2 h-2 rounded-full"
                          style={{ backgroundColor: LINE_COLORS[i % LINE_COLORS.length] }}
                        />
                        <span>L{i}</span>
                      </td>
                      <td className="py-1 pr-2 text-cyan-200">{liveBundle.plan.nominalDelaysSamples[i]}</td>
                      <td className="py-1 pr-2 text-slate-400">{liveBundle.plan.capacitiesSamples[i]}</td>
                      <td className="py-1 pr-2">{line.active ? line.rateHz.toFixed(3) : 'static'}</td>
                      <td className="py-1 pr-2">{line.active ? line.depthMs.toFixed(2) : '0.00'}</td>
                      <td className="py-1 pr-2">{st ? st.peakVelocity.toExponential(2) : '0'}</td>
                      <td className="py-1">{st ? `${st.peakPitchCents.toFixed(2)} ¢` : '0.00 ¢'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Section 3: Pitch, Safety & Analytical Resource Breakdown */}
      {liveBundle.ok && (
        <div
          data-testid="mod-resources-safety-card"
          className="bg-slate-900/80 border border-slate-800 rounded-sm p-3.5 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-mono font-semibold uppercase tracking-wider text-slate-200">
              {liveBundle.plan.causallyValid && !liveBundle.plan.isExperimental ? (
                <ShieldCheck size={14} className="text-emerald-400" />
              ) : (
                <ShieldAlert size={14} className="text-amber-400" />
              )}
              <span>Pitch Regime, Freeze Safety &amp; Analytical Resource Budget</span>
            </div>
            <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-sm border border-slate-700 bg-slate-950 text-cyan-300">
              {liveBundle.plan.isStaticBitExact ? 'STATIC BIT-EXACT (LTI)' : `LTV · ${liveBundle.plan.mode}`}
            </span>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px] font-mono tabular-nums">
            <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
              <div className="text-[10px] text-slate-400 uppercase">Peak Pitch Shift</div>
              <div
                className={`mt-0.5 font-semibold ${
                  liveBundle.plan.estimatedPeakPitchCents > 15 ? 'text-amber-300' : 'text-emerald-300'
                }`}
              >
                {liveBundle.plan.estimatedPeakPitchCents.toFixed(2)} cents
              </div>
              <div className="text-[10px] text-slate-400">{liveBundle.pitchRegime}</div>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
              <div className="text-[10px] text-slate-400 uppercase">Total Delay RAM</div>
              <div className="text-cyan-300 font-semibold mt-0.5">
                {fmtBytes(liveBundle.resources.totalDelayBufferBytes)}
              </div>
              <div className="text-[10px] text-slate-400">
                +{fmtBytes(liveBundle.resources.headroomBytes)} headroom
              </div>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
              <div className="text-[10px] text-slate-400 uppercase">Mod Overhead</div>
              <div className="text-slate-100 font-semibold mt-0.5">
                +{fmtBytes(liveBundle.resources.totalModulationOverheadBytes)}
              </div>
              <div className="text-[10px] text-slate-400">
                +{liveBundle.resources.opsPerSample.totalModulationFlops} FLOPs/smp (0 trig)
              </div>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
              <div className="text-[10px] text-slate-400 uppercase">Freeze Policy</div>
              <div
                className={`mt-0.5 font-semibold ${
                  liveBundle.plan.freezePolicy === 'STATIC_SAFE_FREEZE' ? 'text-emerald-300' : 'text-rose-300'
                }`}
              >
                {liveBundle.plan.freezePolicy}
              </div>
              <div className="text-[10px] text-slate-400">
                {liveBundle.plan.activeLineCount}/{liveBundle.plan.dimension} active lines
              </div>
            </div>
          </div>

          {liveBundle.plan.warnings.length > 0 && (
            <div className="bg-amber-950/30 border border-amber-700/50 rounded-sm p-2 text-[11px] font-mono text-amber-200 space-y-1">
              {liveBundle.plan.warnings.map((w, idx) => (
                <div key={idx}>• {w}</div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Section 4: Off-Main-Thread LTV Acoustic Lab & Bounded Sweep */}
      <div
        data-testid="mod-worker-lab-card"
        className="bg-slate-900/80 border border-slate-800 rounded-sm p-3.5 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles size={14} className="text-cyan-400" />
            <span className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-200">
              Off-Main-Thread LTV Acoustic Lab &amp; Modulation Sweep
            </span>
            {executedInWorker !== null && (
              <span
                data-testid="mod-worker-badge"
                className="text-[10px] font-mono px-1.5 py-0.5 rounded-sm border border-cyan-700/60 bg-cyan-950/60 text-cyan-300"
              >
                {executedInWorker ? 'WEB WORKER' : 'HEADLESS'}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {anyWorkerBusy ? (
              <button
                data-testid="mod-cancel-worker-btn"
                onClick={handleCancelWorker}
                className="px-2.5 py-1.5 text-xs font-mono bg-rose-950 border border-rose-600/70 text-rose-200 rounded-sm cursor-pointer"
              >
                Cancel ({workerProgress.done}/{workerProgress.total})
              </button>
            ) : (
              <>
                <button
                  data-testid="mod-run-analyze-btn"
                  onClick={handleRunAnalyze}
                  className="px-2.5 py-1.5 text-xs font-mono bg-cyan-600 hover:bg-cyan-500 text-slate-950 font-semibold rounded-sm cursor-pointer"
                >
                  Run LTV Analysis
                </button>
                <button
                  data-testid="mod-run-sweep-btn"
                  onClick={handleRunSweep}
                  className="px-2.5 py-1.5 text-xs font-mono bg-indigo-600 hover:bg-indigo-500 text-white rounded-sm cursor-pointer"
                >
                  Run Sweep (12 pts)
                </button>
              </>
            )}
          </div>
        </div>

        {anyWorkerBusy && (
          <div className="space-y-1">
            <div className="h-1.5 bg-slate-800 rounded-sm overflow-hidden">
              <div
                className="h-full bg-cyan-400 transition-all"
                style={{
                  width: `${workerProgress.total > 0 ? Math.min(100, (workerProgress.done / workerProgress.total) * 100) : 15}%`,
                }}
              />
            </div>
            <div className="text-[11px] font-mono text-slate-400">{workerProgress.label}</div>
          </div>
        )}

        {/* LTV Analysis Results */}
        {analyzeResult && (
          <div data-testid="mod-analyze-results" className="space-y-3 pt-1 border-t border-slate-800">
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
              <span>
                Ensemble IR (4 phases) + Sustained-Tone Sideband Battery ({analyzeResult.elapsedMs} ms)
              </span>
              <button
                onClick={() => triggerJsonDownload(analyzeResult, 'candles_m3_4_ltv_analysis.json')}
                className="flex items-center gap-1 px-2 py-0.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-sm cursor-pointer"
              >
                <Download size={11} /> JSON
              </button>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px] font-mono tabular-nums">
              <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
                <div className="text-[10px] text-slate-400 uppercase">Ensemble T30 (Static → Mod)</div>
                <div className="text-slate-100 mt-0.5">
                  {fmtNum(analyzeResult.staticEnsemble.t30Stats.mean, 2, 's')} →{' '}
                  <strong className="text-cyan-300">
                    {fmtNum(analyzeResult.modulatedEnsemble.t30Stats.mean, 2, 's')}
                  </strong>
                </div>
              </div>
              <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
                <div className="text-[10px] text-slate-400 uppercase">Spectral Persistence Δ</div>
                <div className="text-emerald-300 font-semibold mt-0.5">
                  {fmtNum(analyzeResult.modulatedEnsemble.spectralPersistence.persistenceReductionVsStaticDb, 2, ' dB')}
                </div>
                <div className="text-[10px] text-slate-400">
                  Frame corr: {fmtNum(analyzeResult.modulatedEnsemble.spectralPersistence.frameToFrameSpectralCorr, 3)}
                </div>
              </div>
              <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
                <div className="text-[10px] text-slate-400 uppercase">Stereo Motion / Mono Drop</div>
                <div className="text-slate-100 mt-0.5">
                  σ(IACC) {fmtNum(analyzeResult.modulatedEnsemble.stereoMotion.correlationStd, 3)}
                </div>
                <div className="text-[10px] text-slate-400">
                  Worst mono: {fmtNum(analyzeResult.modulatedEnsemble.stereoMotion.worstMonoDropDb, 2, ' dB')}
                </div>
              </div>
              <div className="bg-slate-950 border border-slate-800 rounded-sm p-2">
                <div className="text-[10px] text-slate-400 uppercase">Sustained-Tone Sidebands</div>
                <div className="text-cyan-300 font-semibold mt-0.5">
                  {fmtNum(analyzeResult.sustainedToneBattery.meanExcessSidebandDb, 2, ' dB')}
                </div>
                <div className="text-[10px] text-slate-400">
                  Max spread: {analyzeResult.sustainedToneBattery.maxPeakDriftCents.toFixed(2)} ¢
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left font-mono text-[11px] tabular-nums">
                <thead className="text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-1 pr-2">Tone (Hz)</th>
                    <th className="py-1 pr-2">Sideband Ratio (dB)</th>
                    <th className="py-1 pr-2">Static Ref (dB)</th>
                    <th className="py-1 pr-2">Δ Sideband (dB)</th>
                    <th className="py-1">Spread (Hz)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {analyzeResult.sustainedToneBattery.entries.map((t) => (
                    <tr key={t.freqHz}>
                      <td className="py-1 pr-2 text-cyan-200">{t.freqHz} Hz</td>
                      <td className="py-1 pr-2">{t.modulated.sidebandToCarrierDb.toFixed(2)}</td>
                      <td className="py-1 pr-2 text-slate-400">
                        {fmtNum(t.staticRef?.sidebandToCarrierDb, 2)}
                      </td>
                      <td className="py-1 pr-2 text-amber-200">
                        {t.excessSidebandRatioDb !== null
                          ? `${t.excessSidebandRatioDb >= 0 ? '+' : ''}${t.excessSidebandRatioDb.toFixed(2)}`
                          : 'N/A'}
                      </td>
                      <td className="py-1">{t.modulated.spectralSpreadHz.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Bounded Modulation Sweep Results */}
        {sweepResult && (
          <div data-testid="mod-sweep-results" className="space-y-2 pt-2 border-t border-slate-800">
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
              <span>
                Sweep: {sweepResult.completedCount}/{sweepResult.totalPlanned} candidates ·{' '}
                {sweepResult.entries.filter((e) => e.isParetoOptimal).length} Pareto-optimal · {sweepResult.elapsedMs} ms
              </span>
              <button
                onClick={() => triggerJsonDownload(sweepResult, 'candles_m3_4_modulation_sweep.json')}
                className="flex items-center gap-1 px-2 py-0.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-sm cursor-pointer"
              >
                <Download size={11} /> JSON
              </button>
            </div>
            <div className="overflow-x-auto">
              <table data-testid="mod-sweep-table" className="w-full text-left font-mono text-[11px] tabular-nums">
                <thead className="text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-1 pr-2">Mode / Interp</th>
                    <th className="py-1 pr-2">Depth</th>
                    <th className="py-1 pr-2">Rate</th>
                    <th className="py-1 pr-2">Pitch ¢</th>
                    <th className="py-1 pr-2">Persist Δ</th>
                    <th className="py-1 pr-2">RAM</th>
                    <th className="py-1 pr-2">Pareto</th>
                    <th className="py-1">Load</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {sweepResult.entries.map((entry) => (
                    <tr key={entry.id}>
                      <td className="py-1 pr-2 text-slate-200">
                        {entry.mode} / {entry.interpolation}
                      </td>
                      <td className="py-1 pr-2">{entry.depthMs.toFixed(2)} ms</td>
                      <td className="py-1 pr-2">{entry.rateHz.toFixed(2)} Hz</td>
                      <td className="py-1 pr-2">{entry.analyticalPeakPitchCents.toFixed(2)}</td>
                      <td className="py-1 pr-2 text-emerald-300">
                        {fmtNum(entry.persistenceReductionDb, 2, ' dB')}
                      </td>
                      <td className="py-1 pr-2">{fmtBytes(entry.totalDelayRamBytes)}</td>
                      <td className="py-1 pr-2">
                        {entry.isParetoOptimal ? (
                          <span className="text-cyan-300 font-semibold">PARETO</span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="py-1">
                        <button
                          onClick={() => {
                            onUpdateSpec({
                              modulationEnabled: true,
                              modulationMode: entry.mode,
                              modDepthMs: entry.depthMs,
                              modRateHz: entry.rateHz,
                              modInterpolation: entry.interpolation,
                            });
                            onNotice({
                              kind: 'ok',
                              text: `Loaded sweep point: ${entry.mode} (${entry.depthMs} ms @ ${entry.rateHz} Hz, ${entry.interpolation}).`,
                            });
                          }}
                          className="px-2 py-0.5 bg-cyan-950 border border-cyan-700 text-cyan-200 rounded-sm cursor-pointer"
                        >
                          Load
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="text-[10px] font-mono text-slate-500 flex items-center gap-1.5 pt-1">
          <Cpu size={11} className="text-slate-500" />
          <span>
            Candidate: {candidate?.label ?? spec.label} · Listening status: LISTENING_QUALIFICATION_PENDING
          </span>
        </div>
      </div>
    </div>
  );
}

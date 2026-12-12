import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  SlidersHorizontal,
  Play,
  Square,
  Download,
  Camera,
  GitCompare,
  PlusCircle,
  Layers,
  Activity,
  Cpu,
  AlertTriangle,
  CheckCircle2,
  BookmarkPlus,
} from 'lucide-react';
import { useStore } from '../store';
import {
  DEFAULT_DESIGNER_SPEC,
  DiffusionCandidateEvaluation,
  DiffusionDesignerSpec,
  DiffusionTopologyFamily,
  EqualMemoryComparisonReport,
  evaluateDiffusionCandidate,
  exportSweepToCsv,
  exportSweepToJson,
  ParameterSweepResult,
} from '../dsp/diffusion/diffusionDesigner';
import { DelayDistributionStrategy } from '../dsp/diffusion/delayDistribution';
import { CoefficientPattern } from '../dsp/diffusion/coefficientPatterns';
import { createAnalysisSnapshot, runAcousticAnalysis } from '../dsp/analysis';
import { MacroDef } from '../utils/macroUtils';
import { LabExperimentWorkerClient } from '../workers/labExperimentClient';

type DesignerTab = 'generator' | 'equalMemory' | 'sweep';

function triggerDownload(content: string, mime: string, filename: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function fmtBytes(b: number): string {
  if (b >= 1024) return `${(b / 1024).toFixed(2)} KiB`;
  return `${b} B`;
}

export function DiffusionDesignerPanel() {
  const isOpen = useStore((s) => s.isDiffusionDesignerOpen);
  const setOpen = useStore((s) => s.setDiffusionDesignerOpen);
  const setAnalysisOpen = useStore((s) => s.setAnalysisOpen);
  const addAnalysisSnapshot = useStore((s) => s.addAnalysisSnapshot);
  const insertDiffusionSubgraph = useStore((s) => s.insertDiffusionSubgraph);
  const setMacros = useStore((s) => s.setMacros);
  const macros = useStore((s) => s.macros);

  const [activeTab, setActiveTab] = useState<DesignerTab>('generator');
  const [spec, setSpec] = useState<DiffusionDesignerSpec>(DEFAULT_DESIGNER_SPEC);
  const [candidate, setCandidate] = useState<DiffusionCandidateEvaluation | null>(null);
  const [eqReport, setEqReport] = useState<EqualMemoryComparisonReport | null>(null);
  const [selectedBudgetKiB, setSelectedBudgetKiB] = useState<number>(32);

  // Off-main-thread Web Worker client (M3.2.0-C)
  const workerClientRef = useRef<LabExperimentWorkerClient | null>(null);
  const [eqRunning, setEqRunning] = useState(false);
  const [eqProgress, setEqProgress] = useState<{ done: number; total: number; label?: string }>({ done: 0, total: 0 });
  const [sweepRunning, setSweepRunning] = useState(false);
  const [sweepProgress, setSweepProgress] = useState<{ done: number; total: number; label?: string }>({ done: 0, total: 0 });
  const [sweepResult, setSweepResult] = useState<ParameterSweepResult | null>(null);
  const [sweepMaxPoints, setSweepMaxPoints] = useState<number>(18);
  const [lastExecutedInWorker, setLastExecutedInWorker] = useState<boolean | null>(null);

  // Audition playback state
  const [isAuditioning, setIsAuditioning] = useState(false);
  const auditionCtxRef = useRef<AudioContext | null>(null);
  const auditionSrcRef = useRef<AudioBufferSourceNode | null>(null);

  // Feedback banner
  const [notice, setNotice] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);

  useEffect(() => {
    workerClientRef.current = new LabExperimentWorkerClient();
    return () => {
      workerClientRef.current?.dispose();
      workerClientRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (isOpen && !candidate) {
      const ev = evaluateDiffusionCandidate(spec, { irDurationSec: 0.6, includeRenderedIr: true });
      setCandidate(ev);
    }
  }, [isOpen, candidate, spec]);

  useEffect(() => {
    if (!isOpen && isAuditioning) {
      stopAudition();
    }
  }, [isOpen, isAuditioning]);

  const stopAudition = () => {
    try {
      auditionSrcRef.current?.stop();
    } catch {
      // ignore if already stopped
    }
    auditionSrcRef.current = null;
    setIsAuditioning(false);
  };

  const handleGenerate = (overrideSpec?: DiffusionDesignerSpec) => {
    const targetSpec = overrideSpec ?? spec;
    const ev = evaluateDiffusionCandidate(targetSpec, { irDurationSec: 0.6, includeRenderedIr: true });
    setCandidate(ev);
    setNotice({
      kind: ev.compiledOk ? 'ok' : 'err',
      text: ev.compiledOk
        ? `Generated isolated causal candidate "${ev.label}" (${ev.systemClass}, delay RAM ${fmtBytes(ev.memory.delayBufferBytes)}). Main graph untouched.`
        : `Candidate failed causal compilation: ${ev.compileError}`,
    });
  };

  const handleAudition = async () => {
    if (isAuditioning) {
      stopAudition();
      return;
    }
    const target = candidate ?? evaluateDiffusionCandidate(spec, { irDurationSec: 0.6, includeRenderedIr: true });
    if (!target.renderedIr) {
      setNotice({ kind: 'warn', text: 'Generate a valid candidate before auditioning.' });
      return;
    }
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) {
        setNotice({ kind: 'warn', text: 'Web Audio API unavailable in this environment.' });
        return;
      }
      if (!auditionCtxRef.current) {
        auditionCtxRef.current = new AudioCtx({ sampleRate: target.renderedIr.sampleRate });
      }
      const ctx = auditionCtxRef.current;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const { channelL, channelR, sampleRate } = target.renderedIr;
      const buf = ctx.createBuffer(2, channelL.length, sampleRate);
      // Normalize peak gently to -3 dBFS for safe auditioning
      let pk = 0;
      for (let i = 0; i < channelL.length; i++) {
        pk = Math.max(pk, Math.abs(channelL[i]), Math.abs(channelR[i]));
      }
      const scale = pk > 1e-6 ? 0.7 / pk : 1.0;
      const outL = buf.getChannelData(0);
      const outR = buf.getChannelData(1);
      for (let i = 0; i < channelL.length; i++) {
        outL[i] = channelL[i] * scale;
        outR[i] = channelR[i] * scale;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.onended = () => setIsAuditioning(false);
      auditionSrcRef.current = src;
      setIsAuditioning(true);
      src.start();
      setNotice({ kind: 'ok', text: `Auditioning impulse response for "${target.label}" (peak normalized to -3 dBFS).` });
    } catch (err: any) {
      setIsAuditioning(false);
      setNotice({ kind: 'err', text: err?.message || 'Audition playback failed.' });
    }
  };

  const buildSnapshotForCandidate = (ev: DiffusionCandidateEvaluation) => {
    const analysisRes = runAcousticAnalysis(
      { nodes: ev.visualGraph.nodes, edges: ev.visualGraph.edges, macros: {} },
      {
        sampleRate: ev.spec.sampleRate,
        durationSec: 1.0,
        blockSize: 128,
        channelMode: 'dual-mono',
        limiterMode: 'off',
        memoryProfile: 'flexible',
        temporalSemantics: 'causal_topological_v1',
        excitation: { kind: 'unitImpulse', amplitude: 1.0 },
        computeOctaveBands: true,
        computeEchoDensity: true,
        computeSpectral: true,
      },
    );
    return createAnalysisSnapshot(
      analysisRes,
      `DiffLab: ${ev.label}`,
      { kind: 'reproducible' },
    );
  };

  const handleSaveSnapshot = (openAnalysisForAB = false) => {
    const target = candidate;
    if (!target || !target.compiledOk) {
      setNotice({ kind: 'warn', text: 'Generate a valid candidate first.' });
      return;
    }
    try {
      const snap = buildSnapshotForCandidate(target);
      addAnalysisSnapshot(snap);
      if (openAnalysisForAB) {
        setOpen(false);
        setAnalysisOpen(true);
      } else {
        setNotice({
          kind: 'ok',
          text: `Saved reproducible causal snapshot "${snap.name}" to Acoustic Lab (${target.systemClass}).`,
        });
      }
    } catch (err: any) {
      setNotice({ kind: 'err', text: err?.message || 'Failed to create analysis snapshot.' });
    }
  };

  const handleInsertIntoGraph = () => {
    if (!candidate || !candidate.compiledOk) {
      setNotice({ kind: 'warn', text: 'Generate a valid candidate before inserting into the graph.' });
      return;
    }
    insertDiffusionSubgraph(
      candidate.insertableSubgraph.nodes as any,
      candidate.insertableSubgraph.edges as any,
      true,
    );
    setNotice({
      kind: 'ok',
      text: `Inserted ${candidate.insertableSubgraph.nodes.length} causal diffusion node(s) into canvas and ensured Engine = Causal v1. Undo (Ctrl+Z) reverts cleanly.`,
    });
  };

  const handleSaveAsMacro = () => {
    if (!candidate || !candidate.compiledOk) {
      setNotice({ kind: 'warn', text: 'Generate a valid candidate before saving as a macro.' });
      return;
    }
    const macroId = `macro_diff_${Date.now()}`;
    const macroName = `Diff: ${candidate.spec.family} (${candidate.spec.stages}st)`;
    const sub = candidate.insertableSubgraph;
    const macroInId = `${macroId}_in`;
    const macroOutId = `${macroId}_out`;

    const macroDef: MacroDef = {
      id: macroId,
      name: macroName,
      inPorts: [{ id: 'in-1', internalNodeId: macroInId, internalHandle: 'out' }],
      outPorts: [{ id: 'out-1', internalNodeId: macroOutId, internalHandle: 'in-1' }],
      nodes: [
        {
          id: macroInId,
          type: 'macroIn',
          position: { x: 40, y: 180 },
          data: { label: 'IN', portIndex: 1, params: {} },
        },
        ...JSON.parse(JSON.stringify(sub.nodes)),
        {
          id: macroOutId,
          type: 'macroOut',
          position: { x: 260 + sub.nodes.length * 210, y: 180 },
          data: { label: 'OUT', portIndex: 1, params: {} },
        },
      ],
      edges: [
        { id: `${macroId}_e_in`, source: macroInId, target: sub.entryNodeId, sourceHandle: 'out', targetHandle: 'in-1' },
        ...JSON.parse(JSON.stringify(sub.edges)),
        { id: `${macroId}_e_out`, source: sub.exitNodeId, target: macroOutId, sourceHandle: 'out', targetHandle: 'in-1' },
      ],
    };

    try {
      const existingRaw = localStorage.getItem('reverb_user_macros');
      const existing: MacroDef[] = existingRaw ? JSON.parse(existingRaw) : [];
      const updated = Array.isArray(existing) ? [...existing, macroDef] : [macroDef];
      localStorage.setItem('reverb_user_macros', JSON.stringify(updated));
    } catch {
      // Ignore storage quota errors in restricted contexts
    }
    setMacros({ ...macros, [macroId]: macroDef });
    setNotice({
      kind: 'ok',
      text: `Saved "${macroName}" to your User Macro Library (accessible via Add Node -> Saved Macros).`,
    });
  };

  const handleRunEqualMemory = async () => {
    const client = workerClientRef.current;
    if (!client) return;
    if (eqRunning) {
      client.cancelActive();
      setEqRunning(false);
      setNotice({ kind: 'warn', text: 'Equal-Memory Worker run cancelled cleanly.' });
      return;
    }
    setEqRunning(true);
    setEqProgress({ done: 0, total: 5, label: 'Starting Worker...' });
    try {
      const { report, meta } = await client.runDiffusionEqualMemory(
        [8, 16, 32, 64, 128],
        spec.sampleRate,
        (p) => setEqProgress({ done: p.completed, total: p.total, label: p.label }),
      );
      setEqReport(report);
      setLastExecutedInWorker(meta.executedInWorker);
      setNotice({
        kind: 'ok',
        text: `Completed Equal-Memory benchmark across 8 / 16 / 32 / 64 / 128 KiB at ${spec.sampleRate} Hz (${meta.executedInWorker ? 'Web Worker' : 'headless fallback'}).`,
      });
    } catch (err: any) {
      if (err?.message === 'WORKER_REQUEST_CANCELLED') {
        setNotice({ kind: 'warn', text: 'Equal-Memory benchmark cancelled.' });
      } else {
        setNotice({ kind: 'err', text: err?.message || 'Equal-Memory Worker failed.' });
      }
    } finally {
      setEqRunning(false);
    }
  };

  const handleRunSweep = async () => {
    const client = workerClientRef.current;
    if (!client) return;
    if (sweepRunning) {
      client.cancelActive();
      setSweepRunning(false);
      setNotice({ kind: 'warn', text: 'Parameter sweep cancelled cleanly in Web Worker.' });
      return;
    }
    setSweepRunning(true);
    setSweepProgress({ done: 0, total: sweepMaxPoints, label: 'Launching Worker...' });
    try {
      const { result: res, meta } = await client.runDiffusionSweep(
        {
          family: spec.family,
          sampleRate: spec.sampleRate,
          strategies: ['linear', 'geometric', 'primeOriented', 'decorrelated'],
          stagesList: spec.family === 'nested' ? [2, 3] : [3, 4, 6],
          baseGains: [0.55, 0.68, 0.78],
          minDelayMs: spec.minDelayMs,
          maxDelayMs: spec.maxDelayMs,
          pattern: spec.pattern,
          stereoSpread: spec.stereoSpread,
          rotationDeg: spec.rotationDeg,
          modRateHz: spec.modRateHz,
          modDepthMs: spec.modDepthMs,
          seed: spec.seed,
          maxPoints: sweepMaxPoints,
          irDurationSec: 0.45,
        },
        (p) => setSweepProgress({ done: p.completed, total: p.total, label: p.label }),
      );
      setSweepResult(res);
      setLastExecutedInWorker(meta.executedInWorker);
      setNotice({
        kind: res.cancelled ? 'warn' : 'ok',
        text: res.cancelled
          ? `Sweep cancelled after ${res.completedCount}/${res.totalPlanned} candidates (${res.pareto.paretoFront.length} Pareto-optimal).`
          : `Sweep finished in ${meta.executedInWorker ? 'Web Worker' : 'fallback'}: ${res.completedCount} candidates in ${res.elapsedMs} ms — ${res.pareto.paretoFront.length} non-dominated Pareto candidates.`,
      });
    } catch (err: any) {
      if (err?.message === 'WORKER_REQUEST_CANCELLED') {
        setNotice({ kind: 'warn', text: 'Sweep cancelled immediately via Web Worker termination.' });
      } else {
        setNotice({ kind: 'err', text: err?.message || 'Sweep Worker failed.' });
      }
    } finally {
      setSweepRunning(false);
    }
  };

  const eqEntriesForBudget = useMemo(() => {
    if (!eqReport) return [];
    return eqReport.entries.filter((e) => e.budgetKiB === selectedBudgetKiB);
  }, [eqReport, selectedBudgetKiB]);

  const paretoIdsForSweep = useMemo(() => {
    return new Set(sweepResult?.pareto.paretoFront.map((p) => p.id) ?? []);
  }, [sweepResult]);

  if (!isOpen) return null;

  return (
    <>
      <div
        className="fixed inset-0 bg-slate-950/70 z-40 transition-opacity"
        onClick={() => setOpen(false)}
      />
      <div
        data-testid="diffusion-designer-panel"
        className="fixed inset-x-0 bottom-0 sm:top-0 sm:left-auto sm:right-0 sm:w-[700px] sm:h-full bg-slate-950 border-t sm:border-t-0 sm:border-l border-slate-800 shadow-2xl z-50 flex flex-col max-h-[90vh] sm:max-h-full"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 bg-slate-900/90">
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal size={18} className="text-indigo-400" />
            <div>
              <h2 className="text-sm font-bold text-slate-100 tracking-tight">
                Diffusion Designer & Echo Density Lab
              </h2>
              <p className="text-[11px] font-mono text-slate-400">
                Causal v1 · Non-Destructive Candidate Sandbox · Equal-Memory & Pareto
              </p>
            </div>
          </div>
          <button
            onClick={() => setOpen(false)}
            className="p-1.5 text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
            title="Close Diffusion Designer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center border-b border-slate-800 bg-slate-900/60 px-4 gap-1">
          {(
            [
              { id: 'generator', label: 'Generator & Metrics' },
              { id: 'equalMemory', label: 'Equal-Memory Lab' },
              { id: 'sweep', label: 'Parameter Sweep & Pareto' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              data-testid={`diffusion-tab-${tab.id}`}
              onClick={() => {
                setActiveTab(tab.id);
                if (tab.id === 'equalMemory' && !eqReport) {
                  handleRunEqualMemory();
                }
              }}
              className={`px-3 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
                activeTab === tab.id
                  ? 'border-indigo-400 text-indigo-300'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Notice banner */}
        {notice && (
          <div
            className={`mx-4 mt-3 px-3 py-2 rounded-md border text-xs flex items-start gap-2 ${
              notice.kind === 'err'
                ? 'bg-rose-950/50 border-rose-700/60 text-rose-200'
                : notice.kind === 'warn'
                  ? 'bg-amber-950/50 border-amber-700/60 text-amber-200'
                  : 'bg-emerald-950/40 border-emerald-700/50 text-emerald-200'
            }`}
          >
            {notice.kind === 'ok' ? (
              <CheckCircle2 size={14} className="shrink-0 mt-0.5 text-emerald-400" />
            ) : (
              <AlertTriangle size={14} className="shrink-0 mt-0.5" />
            )}
            <span className="leading-snug">{notice.text}</span>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
          {activeTab === 'generator' && (
            <>
              {/* Configuration Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 bg-slate-900/70 border border-slate-800 rounded-lg p-3">
                <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                  <span className="font-semibold text-slate-300">Topology Family</span>
                  <select
                    data-testid="diffusion-family-select"
                    value={spec.family}
                    onChange={(e) =>
                      setSpec((s) => ({ ...s, family: e.target.value as DiffusionTopologyFamily }))
                    }
                    className="bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-xs text-slate-100 font-mono"
                  >
                    <option value="cascade">Cascade All-Pass</option>
                    <option value="nested">Nested All-Pass (2/3L)</option>
                    <option value="modulated">Modulated All-Pass (LTV)</option>
                    <option value="stereoCascade">Stereo Cross-Diffused</option>
                    <option value="hybrid">Hybrid (Cascade+Nested+Mod)</option>
                  </select>
                </label>

                <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                  <span className="font-semibold text-slate-300">Delay Distribution</span>
                  <select
                    value={spec.strategy}
                    onChange={(e) =>
                      setSpec((s) => ({
                        ...s,
                        strategy: e.target.value as Exclude<DelayDistributionStrategy, 'custom'>,
                      }))
                    }
                    className="bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-xs text-slate-100 font-mono"
                  >
                    <option value="linear">Linear</option>
                    <option value="geometric">Geometric</option>
                    <option value="primeOriented">Prime-Oriented</option>
                    <option value="seededRandom">Seeded Random</option>
                    <option value="decorrelated">Decorrelated (GCD-Min)</option>
                  </select>
                </label>

                <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                  <span className="font-semibold text-slate-300">Coefficient Pattern</span>
                  <select
                    value={spec.pattern}
                    onChange={(e) =>
                      setSpec((s) => ({
                        ...s,
                        pattern: e.target.value as Exclude<CoefficientPattern, 'custom'>,
                      }))
                    }
                    className="bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-xs text-slate-100 font-mono"
                  >
                    <option value="allPositive">All Positive (+g)</option>
                    <option value="allNegative">All Negative (-g)</option>
                    <option value="alternating">Alternating (+g/-g)</option>
                    <option value="decaying">Decaying</option>
                    <option value="rising">Rising</option>
                  </select>
                </label>

                {spec.family === 'nested' ? (
                  <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                    <span className="font-semibold text-slate-300">Nesting Levels</span>
                    <select
                      value={spec.levels}
                      onChange={(e) => setSpec((s) => ({ ...s, levels: Number(e.target.value) === 3 ? 3 : 2 }))}
                      className="bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-xs text-slate-100 font-mono"
                    >
                      <option value={2}>2 Levels (Outer + Inner)</option>
                      <option value={3}>3 Levels (Outer + Mid + Inner)</option>
                    </select>
                  </label>
                ) : (
                  <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                    <span className="font-semibold text-slate-300">Stages: {spec.stages}</span>
                    <input
                      type="range"
                      min={2}
                      max={spec.family === 'modulated' ? 4 : 8}
                      step={1}
                      value={spec.stages}
                      onChange={(e) => setSpec((s) => ({ ...s, stages: Number(e.target.value) }))}
                      className="accent-indigo-500"
                    />
                  </label>
                )}

                <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                  <span className="font-semibold text-slate-300">Min Delay (ms)</span>
                  <input
                    type="number"
                    min={0.5}
                    max={40}
                    step={0.1}
                    value={spec.minDelayMs}
                    onChange={(e) => setSpec((s) => ({ ...s, minDelayMs: Math.max(0.5, Number(e.target.value)) }))}
                    className="bg-slate-950 border border-slate-700 rounded px-2 py-1 text-xs text-slate-100 font-mono tabular-nums"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                  <span className="font-semibold text-slate-300">Max Delay (ms)</span>
                  <input
                    type="number"
                    min={1.0}
                    max={90}
                    step={0.1}
                    value={spec.maxDelayMs}
                    onChange={(e) =>
                      setSpec((s) => ({
                        ...s,
                        maxDelayMs: Math.max(s.minDelayMs + 0.5, Number(e.target.value)),
                      }))
                    }
                    className="bg-slate-950 border border-slate-700 rounded px-2 py-1 text-xs text-slate-100 font-mono tabular-nums"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                  <span className="font-semibold text-slate-300">
                    Base Gain g: {spec.baseGain.toFixed(2)}
                  </span>
                  <input
                    type="range"
                    min={-0.92}
                    max={0.92}
                    step={0.01}
                    value={spec.baseGain}
                    onChange={(e) => setSpec((s) => ({ ...s, baseGain: Number(e.target.value) }))}
                    className="accent-indigo-500"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                  <span className="font-semibold text-slate-300">
                    Stereo Spread: {((spec.stereoSpread ?? 0) * 100).toFixed(0)}%
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={spec.stereoSpread ?? 0}
                    onChange={(e) => setSpec((s) => ({ ...s, stereoSpread: Number(e.target.value) }))}
                    className="accent-indigo-500"
                  />
                </label>

                <label className="flex flex-col gap-1 text-[11px] text-slate-400">
                  <span className="font-semibold text-slate-300">Sample Rate</span>
                  <select
                    value={spec.sampleRate}
                    onChange={(e) => setSpec((s) => ({ ...s, sampleRate: Number(e.target.value) }))}
                    className="bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-xs text-slate-100 font-mono"
                  >
                    <option value={44100}>44.1 kHz</option>
                    <option value={48000}>48.0 kHz</option>
                    <option value={96000}>96.0 kHz</option>
                  </select>
                </label>
              </div>

              {/* Explicit Action Bar */}
              <div className="flex flex-wrap gap-1.5">
                <button
                  data-testid="diffusion-generate-btn"
                  onClick={() => handleGenerate()}
                  className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-md flex items-center gap-1.5 cursor-pointer"
                >
                  <Cpu size={13} /> Generate
                </button>
                <button
                  data-testid="diffusion-analyze-btn"
                  onClick={() => handleSaveSnapshot(true)}
                  className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer"
                >
                  <Activity size={13} className="text-emerald-400" /> Analyze
                </button>
                <button
                  data-testid="diffusion-audition-btn"
                  onClick={handleAudition}
                  className={`px-2.5 py-1.5 border text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer ${
                    isAuditioning
                      ? 'bg-rose-950/60 border-rose-600 text-rose-200'
                      : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                  }`}
                >
                  {isAuditioning ? <Square size={12} /> : <Play size={12} className="text-cyan-400" />}
                  {isAuditioning ? 'Stop' : 'Audition'}
                </button>
                <button
                  data-testid="diffusion-compare-ab-btn"
                  onClick={() => handleSaveSnapshot(true)}
                  className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer"
                >
                  <GitCompare size={13} className="text-amber-400" /> Compare A/B
                </button>
                <button
                  data-testid="diffusion-save-snapshot-btn"
                  onClick={() => handleSaveSnapshot(false)}
                  className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer"
                >
                  <Camera size={13} className="text-blue-400" /> Save Snapshot
                </button>
                <button
                  data-testid="diffusion-insert-graph-btn"
                  onClick={handleInsertIntoGraph}
                  className="px-2.5 py-1.5 bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold rounded-md flex items-center gap-1.5 cursor-pointer"
                >
                  <PlusCircle size={13} /> Insert into Graph
                </button>
                <button
                  data-testid="diffusion-save-macro-btn"
                  onClick={handleSaveAsMacro}
                  className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer"
                >
                  <BookmarkPlus size={13} className="text-purple-400" /> Save as Macro
                </button>
              </div>

              {/* Candidate Evaluation Telemetry */}
              {candidate && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div className="bg-slate-900 border border-slate-800 rounded-md p-2.5">
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">Mixing Time (Guarded)</div>
                      <div className="text-base font-mono font-bold text-slate-100 tabular-nums mt-0.5">
                        {candidate.mixingTime.valid && candidate.mixingTimeMs !== null
                          ? `${candidate.mixingTimeMs.toFixed(1)} ms`
                          : 'N/A'}
                      </div>
                      <div className="text-[10px] font-mono text-slate-400 truncate">
                        {candidate.mixingTime.valid
                          ? `NED≥0.90 ×3`
                          : candidate.mixingTime.invalidReason ?? 'Unmixed'}
                      </div>
                    </div>

                    <div className="bg-slate-900 border border-slate-800 rounded-md p-2.5">
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">NED Mean (50 / 100 / Late)</div>
                      <div className="text-sm font-mono font-bold text-emerald-300 tabular-nums mt-0.5">
                        {candidate.mixingTime.meanNed0to50ms?.toFixed(2) ?? '—'} /{' '}
                        {candidate.earlyNed100ms !== null ? candidate.earlyNed100ms.toFixed(2) : '—'} /{' '}
                        {candidate.meanLateNed !== null ? candidate.meanLateNed.toFixed(2) : '—'}
                      </div>
                      <div className="text-[10px] font-mono text-slate-400">
                        Inst 50/100: {candidate.mixingTime.instantNed50ms?.toFixed(2) ?? '—'} /{' '}
                        {candidate.mixingTime.instantNed100ms?.toFixed(2) ?? '—'} · Peak {candidate.mixingTime.peakNed.toFixed(2)}
                      </div>
                    </div>

                    <div className="bg-slate-900 border border-slate-800 rounded-md p-2.5">
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">Coloration & Crest</div>
                      <div className="text-sm font-mono font-bold text-amber-300 tabular-nums mt-0.5">
                        AC {candidate.coloration.periodicityIndex.toFixed(3)} ·{' '}
                        {candidate.crestFactorDb !== null ? `${candidate.crestFactorDb.toFixed(1)} dB` : '—'}
                      </div>
                      <div className="text-[10px] font-mono text-slate-400">
                        {candidate.systemClass} · FFT {candidate.coloration.dftSize}
                        {candidate.coloration.isTruncated ? ' (trunc)' : ' (full)'}
                      </div>
                    </div>

                    <div className="bg-slate-900 border border-slate-800 rounded-md p-2.5">
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">Stereo & IACC</div>
                      <div className="text-sm font-mono font-bold text-cyan-300 tabular-nums mt-0.5">
                        IACC {candidate.stereo.lateIacc.toFixed(3)}
                      </div>
                      <div className="text-[10px] font-mono text-slate-400">
                        Mono drop: {candidate.stereo.monoSumDropDb.toFixed(2)} dB
                      </div>
                    </div>
                  </div>

                  {/* Honest Memory Breakdown */}
                  <div className="bg-slate-900/80 border border-slate-800 rounded-lg p-3">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                        <Layers size={14} className="text-indigo-400" />
                        Exact Causal Plan Memory Breakdown ({candidate.spec.sampleRate} Hz)
                      </span>
                      <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                        Total Delay L/R: {candidate.totalDelayMsL.toFixed(2)} / {candidate.totalDelayMsR.toFixed(2)} ms
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-mono tabular-nums">
                      <div className="bg-slate-950 border border-slate-800 rounded p-2">
                        <div className="text-[10px] text-slate-500">Delay RAM</div>
                        <div className="text-emerald-300 font-bold">{fmtBytes(candidate.memory.delayBufferBytes)}</div>
                      </div>
                      <div className="bg-slate-950 border border-slate-800 rounded p-2">
                        <div className="text-[10px] text-slate-500">Scalar State</div>
                        <div className="text-slate-200">{fmtBytes(candidate.memory.scalarStateBytes)}</div>
                      </div>
                      <div className="bg-slate-950 border border-slate-800 rounded p-2">
                        <div className="text-[10px] text-slate-500">Signals+Params</div>
                        <div className="text-slate-200">
                          {fmtBytes(candidate.memory.signalStorageBytes + candidate.memory.parameterStorageBytes)}
                        </div>
                      </div>
                      <div className="bg-slate-950 border border-slate-800 rounded p-2">
                        <div className="text-[10px] text-slate-500">Scratch (128)</div>
                        <div className="text-slate-200">{fmtBytes(candidate.memory.scratchBlock128Bytes)}</div>
                      </div>
                      <div className="bg-slate-950 border border-slate-800 rounded p-2">
                        <div className="text-[10px] text-slate-500">Total Resident</div>
                        <div className="text-indigo-300 font-bold">{fmtBytes(candidate.memory.totalWithScratchBytes)}</div>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

          {activeTab === 'equalMemory' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900/70 border border-slate-800 rounded-lg p-3">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-slate-400 mr-1">Delay Budget:</span>
                  {[8, 16, 32, 64, 128].map((b) => (
                    <button
                      key={b}
                      onClick={() => setSelectedBudgetKiB(b)}
                      className={`px-2.5 py-1 text-xs font-mono rounded border cursor-pointer ${
                        selectedBudgetKiB === b
                          ? 'bg-indigo-600 border-indigo-500 text-white'
                          : 'bg-slate-950 border-slate-700 text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      {b} KiB
                    </button>
                  ))}
                </div>
                <button
                  data-testid="diffusion-eqmem-run-btn"
                  onClick={handleRunEqualMemory}
                  className={`px-3 py-1 border text-xs rounded cursor-pointer ${
                    eqRunning
                      ? 'bg-rose-600 hover:bg-rose-500 border-rose-500 text-white'
                      : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
                  }`}
                >
                  {eqRunning ? `Cancel (${eqProgress.done}/${eqProgress.total})` : `Re-run @ ${spec.sampleRate} Hz`}
                </button>
              </div>
              {lastExecutedInWorker !== null && (
                <div className="text-[10px] font-mono text-slate-500" data-testid="diffusion-worker-mode">
                  Execution backend: {lastExecutedInWorker ? 'Dedicated Web Worker (off main thread)' : 'Headless fallback'}
                </div>
              )}

              <div className="text-[11px] text-slate-400 leading-relaxed">
                Compares topologies strictly against <strong className="text-slate-200">delay-line RAM budget</strong>{' '}
                while reporting non-delay state/scratch overhead separately. Candidates whose physical minimum delays
                exceed the budget are marked <span className="text-rose-400 font-mono">INFEASIBLE</span> rather than
                silently downsized.
              </div>

              <div className="overflow-x-auto border border-slate-800 rounded-lg">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead className="bg-slate-900 text-[10px] uppercase text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="px-2.5 py-2">Topology</th>
                      <th className="px-2 py-2">Status</th>
                      <th className="px-2 py-2 text-right">Delay RAM</th>
                      <th className="px-2 py-2 text-right">Overhead</th>
                      <th className="px-2 py-2 text-right">Mix (ms)</th>
                      <th className="px-2 py-2 text-right">NED100</th>
                      <th className="px-2 py-2 text-right">Late NED</th>
                      <th className="px-2 py-2 text-right">AC</th>
                      <th className="px-2 py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {eqEntriesForBudget.map((row) => (
                      <tr key={`${row.budgetKiB}_${row.topologyId}`} className="hover:bg-slate-900/50">
                        <td className="px-2.5 py-2 font-sans text-slate-200">
                          <div className="font-medium">{row.topologyLabel}</div>
                          <div className="text-[10px] font-mono text-slate-500">
                            {row.systemClass} · {row.opsPerSample} ops/smp
                          </div>
                        </td>
                        <td className="px-2 py-2">
                          {row.feasible ? (
                            <span className="text-emerald-400 font-semibold">OK</span>
                          ) : (
                            <span className="text-rose-400 font-semibold" title={row.infeasibleReason ?? ''}>
                              INFEASIBLE
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-2 text-right text-slate-200">{fmtBytes(row.delayBufferBytes)}</td>
                        <td className="px-2 py-2 text-right text-slate-400">{fmtBytes(row.nonDelayOverheadBytes)}</td>
                        <td className="px-2 py-2 text-right text-slate-200">
                          {row.mixingTimeMs !== null ? row.mixingTimeMs.toFixed(1) : '—'}
                        </td>
                        <td className="px-2 py-2 text-right text-emerald-300">
                          {row.earlyNed100ms !== null ? row.earlyNed100ms.toFixed(3) : '—'}
                        </td>
                        <td className="px-2 py-2 text-right text-cyan-300">
                          {row.meanLateNed !== null ? row.meanLateNed.toFixed(3) : '—'}
                        </td>
                        <td className="px-2 py-2 text-right text-amber-300">
                          {row.periodicityIndex !== null ? row.periodicityIndex.toFixed(3) : '—'}
                        </td>
                        <td className="px-2 py-2 text-right">
                          <button
                            disabled={!row.feasible}
                            onClick={() => {
                              setSpec(row.spec);
                              handleGenerate(row.spec);
                              setActiveTab('generator');
                            }}
                            className="px-2 py-1 bg-slate-800 hover:bg-indigo-600 disabled:opacity-40 text-[10px] font-sans text-slate-100 rounded cursor-pointer"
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

          {activeTab === 'sweep' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900/70 border border-slate-800 rounded-lg p-3">
                <div className="flex items-center gap-3 text-xs">
                  <span className="text-slate-400">
                    Family: <strong className="text-slate-100 font-mono">{spec.family}</strong>
                  </span>
                  <label className="flex items-center gap-1.5 text-slate-400">
                    Max Points:
                    <select
                      value={sweepMaxPoints}
                      onChange={(e) => setSweepMaxPoints(Number(e.target.value))}
                      className="bg-slate-950 border border-slate-700 rounded px-2 py-1 text-xs font-mono text-slate-100"
                    >
                      <option value={12}>12</option>
                      <option value={18}>18</option>
                      <option value={24}>24</option>
                      <option value={36}>36</option>
                    </select>
                  </label>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    data-testid="diffusion-sweep-run-btn"
                    onClick={handleRunSweep}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                      sweepRunning
                        ? 'bg-rose-600 hover:bg-rose-500 text-white'
                        : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                    }`}
                  >
                    {sweepRunning ? 'Cancel Sweep' : 'Run Bounded Sweep'}
                  </button>
                  {sweepResult && (
                    <>
                      <button
                        onClick={() =>
                          triggerDownload(
                            exportSweepToJson(sweepResult),
                            'application/json',
                            `candles_diffusion_sweep_${spec.family}.json`,
                          )
                        }
                        className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 rounded-md flex items-center gap-1 cursor-pointer"
                      >
                        <Download size={12} /> JSON
                      </button>
                      <button
                        onClick={() =>
                          triggerDownload(
                            exportSweepToCsv(sweepResult),
                            'text/csv',
                            `candles_diffusion_sweep_${spec.family}.csv`,
                          )
                        }
                        className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 rounded-md flex items-center gap-1 cursor-pointer"
                      >
                        <Download size={12} /> CSV
                      </button>
                    </>
                  )}
                </div>
              </div>

              {sweepRunning && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px] font-mono text-slate-400">
                    <span>Evaluating causal candidates...</span>
                    <span>
                      {sweepProgress.done} / {sweepProgress.total}
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-800 rounded overflow-hidden">
                    <div
                      className="h-full bg-indigo-500 transition-all"
                      style={{
                        width: `${sweepProgress.total > 0 ? (sweepProgress.done / sweepProgress.total) * 100 : 0}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {sweepResult && (
                <div className="overflow-x-auto border border-slate-800 rounded-lg">
                  <table className="w-full text-left text-xs font-mono tabular-nums">
                    <thead className="bg-slate-900 text-[10px] uppercase text-slate-400 border-b border-slate-800">
                      <tr>
                        <th className="px-2.5 py-2">Candidate</th>
                        <th className="px-2 py-2">Pareto</th>
                        <th className="px-2 py-2 text-right">Delay RAM</th>
                        <th className="px-2 py-2 text-right">Mix (ms)</th>
                        <th className="px-2 py-2 text-right">NED100</th>
                        <th className="px-2 py-2 text-right">Late NED</th>
                        <th className="px-2 py-2 text-right">AC</th>
                        <th className="px-2 py-2 text-right">Load</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {sweepResult.candidates.map((c) => {
                        const isPareto = paretoIdsForSweep.has(c.id);
                        return (
                          <tr
                            key={c.id}
                            className={isPareto ? 'bg-indigo-950/30 hover:bg-indigo-950/50' : 'hover:bg-slate-900/50'}
                          >
                            <td className="px-2.5 py-1.5 text-slate-200">{c.label}</td>
                            <td className="px-2 py-1.5">
                              {isPareto ? (
                                <span className="text-indigo-300 font-bold">FRONT</span>
                              ) : (
                                <span className="text-slate-600">dom</span>
                              )}
                            </td>
                            <td className="px-2 py-1.5 text-right text-slate-300">
                              {fmtBytes(c.memory.delayBufferBytes)}
                            </td>
                            <td className="px-2 py-1.5 text-right text-slate-200">
                              {c.mixingTimeMs !== null ? c.mixingTimeMs.toFixed(1) : '—'}
                            </td>
                            <td className="px-2 py-1.5 text-right text-emerald-300">
                              {c.earlyNed100ms !== null ? c.earlyNed100ms.toFixed(3) : '—'}
                            </td>
                            <td className="px-2 py-1.5 text-right text-cyan-300">
                              {c.meanLateNed !== null ? c.meanLateNed.toFixed(3) : '—'}
                            </td>
                            <td className="px-2 py-1.5 text-right text-amber-300">
                              {c.colorationPeriodicity !== null ? c.colorationPeriodicity.toFixed(3) : '—'}
                            </td>
                            <td className="px-2 py-1.5 text-right">
                              <button
                                onClick={() => {
                                  setSpec(c.spec);
                                  handleGenerate(c.spec);
                                  setActiveTab('generator');
                                }}
                                className="px-2 py-0.5 bg-slate-800 hover:bg-indigo-600 text-[10px] font-sans text-slate-100 rounded cursor-pointer"
                              >
                                Select
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
